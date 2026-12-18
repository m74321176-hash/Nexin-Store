import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  computeDepositCurrencyAmounts,
  DepositOperationError,
  DepositVerificationService,
  sanitizeAuditDetails,
  verifyWebhookHmacSignature,
  type QueryableClient,
} from '../src/server/depositVerification.ts';

interface MockUserRow {
  id: number;
  username: string;
  email: string;
  balance_syp: number;
}

class InMemoryDepositDb {
  users = new Map<number, MockUserRow>();
  deposits = new Map<number, Record<string, unknown>>(); // keyed by deposit_id
  webhookEvents = new Map<string, Record<string, unknown>>();
  auditLogs: Array<Record<string, unknown>> = [];
  notifications: Array<Record<string, unknown>> = [];
  transactions: Array<Record<string, unknown>> = [];
  appSettings = new Map<string, {value: string; updated_at: Date}>();
  private nextDepositLocalId = 1;
  private nextAuditId = 1;
  private nextNotifId = 1;
  private txChain: Promise<unknown> = Promise.resolve();

  constructor() {
    this.users.set(1, {
      id: 1,
      username: 'ahmad',
      email: 'ahmad@nexin.test',
      balance_syp: 10_000,
    });
  }

  getClient(): QueryableClient {
    return {
      query: async (text: string, params: unknown[] = []) =>
        this.executeQuery(text, params),
    };
  }

  async withTransaction<T>(
    fn: (client: QueryableClient) => Promise<T>,
  ): Promise<T> {
    const run = this.txChain.catch(() => undefined).then(() => fn(this.getClient()));
    this.txChain = run.catch(() => undefined);
    return await run;
  }

  private async executeQuery(
    rawSql: string,
    params: unknown[],
  ): Promise<{rows: Record<string, unknown>[]; rowCount?: number | null}> {
    const sql = rawSql.replace(/\s+/g, ' ').trim();

    // app_settings
    if (sql.startsWith('SELECT value, updated_at FROM app_settings')) {
      const key = String(params[0]);
      const found = this.appSettings.get(key);
      return {rows: found ? [{value: found.value, updated_at: found.updated_at}] : []};
    }

    if (sql.startsWith('INSERT INTO app_settings')) {
      const key = String(params[0]);
      const value = String(params[1]);
      const updated_at = params[2] instanceof Date ? params[2] : new Date();
      this.appSettings.set(key, {value, updated_at});
      return {rows: [], rowCount: 1};
    }

    // audit logs
    if (sql.startsWith('INSERT INTO deposit_audit_logs')) {
      const entry: Record<string, unknown> = {
        id: this.nextAuditId++,
        deposit_local_id: params[0] ?? null,
        deposit_id: params[1] ?? null,
        event_type: params[2],
        actor_type: params[3],
        actor_id: params[4] ?? null,
        actor_email: params[5] ?? null,
        summary: params[6],
        details: JSON.parse(String(params[7] ?? '{}')),
        created_at: params[8] instanceof Date ? params[8] : new Date(),
      };
      this.auditLogs.push(entry);
      return {rows: [entry], rowCount: 1};
    }

    if (sql.startsWith('SELECT * FROM deposit_audit_logs WHERE deposit_id = $1')) {
      const depId = Number(params[0]);
      const rows = this.auditLogs
        .filter((r) => Number(r.deposit_id) === depId)
        .sort((a, b) => Number(a.id) - Number(b.id));
      return {rows};
    }

    // deposit_webhook_events
    if (sql.startsWith('INSERT INTO deposit_webhook_events')) {
      const eventId = String(params[0]);
      if (this.webhookEvents.has(eventId)) {
        return {rows: [], rowCount: 0};
      }
      const ev = {
        event_id: eventId,
        deposit_id: Number(params[1]),
        event_type: String(params[2]),
        raw_status: String(params[3]),
        payload_hash: String(params[4]),
        signature_valid: true,
        outcome: String(params[5]),
        received_at: params[6] instanceof Date ? params[6] : new Date(),
      };
      this.webhookEvents.set(eventId, ev);
      return {rows: [{event_id: eventId}], rowCount: 1};
    }

    // deposits INSERT
    if (sql.startsWith('INSERT INTO deposits')) {
      const depositId = Number(params[0]);
      const txNorm = String(params[19]);
      for (const existing of this.deposits.values()) {
        if (
          Number(existing.deposit_id) === depositId ||
          String(existing.tx_id_normalized) === txNorm
        ) {
          const err = new Error('duplicate key value violates unique constraint') as Error & {
            code: string;
          };
          err.code = '23505';
          throw err;
        }
      }
      const row: Record<string, unknown> = {
        id: this.nextDepositLocalId++,
        deposit_id: depositId,
        deposit_number: params[1],
        local_order_number: params[2],
        user_id: Number(params[3]),
        method_id: params[4],
        method_name: params[5],
        currency: params[6],
        amount: params[7],
        credit_amount_syp: params[8],
        original_amount: params[9],
        original_currency: params[10],
        added_balance: params[11],
        added_currency: params[12],
        applied_exchange_rate: params[13],
        fees_enabled: Boolean(params[14]),
        fee_percent: Number(params[15]),
        rate: params[16],
        net_amount: params[17],
        tx_id: params[18],
        tx_id_normalized: txNorm,
        status: 'pending',
        status_message: params[20],
        webhook_status: 'not_received',
        webhook_received_at: null,
        webhook_event_id: null,
        webhook_payload: null,
        api_verification_status: 'not_checked',
        api_verified_at: null,
        api_last_error: '',
        api_last_response: null,
        external_status: 'pending',
        admin_review_status: params[21],
        financial_status: 'uncredited',
        verification_attempts: 0,
        next_retry_at: params[22],
        webhook_deadline_at: params[23],
        needs_attention: false,
        conflict_reason: '',
        reviewed_by_user_id: null,
        reviewed_by_email: null,
        reviewed_at: null,
        rejection_reason: '',
        override_justification: '',
        is_admin_override: false,
        last_upstream_timestamp: null,
        credited: false,
        credited_at: null,
        last_checked_at: null,
        upstream_created_at: params[24],
        created_at: params[25],
        updated_at: params[25],
      };
      this.deposits.set(depositId, row);
      return {rows: [{...row}], rowCount: 1};
    }

    // SELECT deposits
    if (sql.startsWith('SELECT d.*, u.username, u.email AS user_email')) {
      const depId = Number(params[0]);
      const dep = this.deposits.get(depId);
      if (!dep) return {rows: []};
      const user = this.users.get(Number(dep.user_id));
      return {
        rows: [
          {
            ...dep,
            username: user?.username ?? '',
            user_email: user?.email ?? '',
            user_balance_syp: user?.balance_syp ?? 0,
          },
        ],
      };
    }

    if (
      sql.startsWith('SELECT * FROM deposits WHERE deposit_id = $1') ||
      sql.startsWith('SELECT status, credited, external_status FROM deposits WHERE deposit_id = $1')
    ) {
      const depId = Number(params[0]);
      const dep = this.deposits.get(depId);
      return {rows: dep ? [{...dep}] : []};
    }

    if (sql.startsWith('SELECT deposit_id FROM deposits WHERE credited = FALSE')) {
      const maxAttempts = Number(params[0]);
      const now = params[1] instanceof Date ? params[1].getTime() : Date.now();
      const due = Array.from(this.deposits.values()).filter((d) => {
        if (Boolean(d.credited)) return false;
        if (
          !['pending', 'processing', 'awaiting_verification', 'verification_failed'].includes(
            String(d.status),
          )
        ) {
          return false;
        }
        if (String(d.webhook_status) !== 'not_received') return false;
        if (Number(d.verification_attempts) >= maxAttempts) return false;
        if (!d.next_retry_at) return false;
        return new Date(String(d.next_retry_at)).getTime() <= now;
      });
      return {rows: due.map((d) => ({deposit_id: d.deposit_id}))};
    }

    // UPDATE deposits cases
    if (sql.startsWith('UPDATE deposits SET webhook_status = CASE WHEN credited = FALSE')) {
      const now = params[0];
      const depId = Number(params[1]);
      const dep = this.deposits.get(depId);
      if (!dep) return {rows: [], rowCount: 0};
      if (!dep.credited && !['approved', 'rejected'].includes(String(dep.status))) {
        dep.webhook_status = 'invalid_signature';
      }
      if (!dep.credited) dep.needs_attention = true;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET webhook_status = CASE WHEN webhook_status = \'not_received\'')) {
      const [whStatus, now, eventId, payloadJson, isConflict, conflictReason, depId] =
        params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      if (dep.webhook_status === 'not_received') dep.webhook_status = whStatus;
      if (!dep.webhook_received_at) dep.webhook_received_at = now;
      if (!dep.webhook_event_id) dep.webhook_event_id = eventId;
      if (!dep.webhook_payload) dep.webhook_payload = JSON.parse(String(payloadJson));
      if (isConflict) {
        dep.needs_attention = true;
        if (dep.conflict_reason === '') dep.conflict_reason = conflictReason;
      }
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET webhook_status = \'amount_mismatch\'')) {
      const [now, eventId, payloadJson, msg, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.webhook_status = 'amount_mismatch';
      dep.webhook_received_at = now;
      dep.webhook_event_id = eventId;
      dep.webhook_payload = JSON.parse(String(payloadJson));
      dep.external_status = 'conflict';
      dep.status = 'verification_failed';
      dep.status_message = msg;
      dep.conflict_reason = msg;
      dep.needs_attention = true;
      dep.next_retry_at = null;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET webhook_status = \'conflict\'')) {
      const [now, eventId, payloadJson, msg, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.webhook_status = 'conflict';
      dep.webhook_received_at = now;
      dep.webhook_event_id = eventId;
      dep.webhook_payload = JSON.parse(String(payloadJson));
      dep.external_status = 'conflict';
      dep.status = 'verification_failed';
      dep.status_message = msg;
      dep.conflict_reason = msg;
      dep.needs_attention = true;
      dep.next_retry_at = null;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET webhook_status = \'received_approved\'')) {
      const [now, eventId, payloadJson, ts, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.webhook_status = 'received_approved';
      dep.webhook_received_at = now;
      dep.webhook_event_id = eventId;
      dep.webhook_payload = JSON.parse(String(payloadJson));
      dep.external_status = 'verified';
      if (ts) dep.last_upstream_timestamp = ts;
      dep.last_checked_at = now;
      dep.next_retry_at = null;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET status = \'awaiting_admin_approval\', admin_review_status = \'pending_review\'')) {
      const [msg, now, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.status = 'awaiting_admin_approval';
      dep.admin_review_status = 'pending_review';
      dep.status_message = msg;
      dep.needs_attention = true;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET webhook_status = \'received_rejected\'')) {
      const [now, eventId, payloadJson, reason, ts, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.webhook_status = 'received_rejected';
      dep.webhook_received_at = now;
      dep.webhook_event_id = eventId;
      dep.webhook_payload = JSON.parse(String(payloadJson));
      dep.external_status = 'rejected';
      dep.status = 'rejected';
      dep.financial_status = 'rejected_no_credit';
      dep.status_message = reason;
      if (dep.rejection_reason === '') dep.rejection_reason = reason;
      if (ts) dep.last_upstream_timestamp = ts;
      dep.last_checked_at = now;
      dep.next_retry_at = null;
      dep.needs_attention = false;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET webhook_status = \'received_pending\'')) {
      const [now, eventId, payloadJson, extStatus, nextStatus, msg, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.webhook_status = 'received_pending';
      dep.webhook_received_at = now;
      dep.webhook_event_id = eventId;
      dep.webhook_payload = JSON.parse(String(payloadJson));
      dep.external_status = extStatus;
      dep.status = nextStatus;
      if (msg) dep.status_message = msg;
      dep.last_checked_at = now;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    // creditDepositAtomically UPDATE
    if (sql.startsWith('UPDATE deposits SET status = \'approved\', status_message = $1')) {
      const [msg, reviewStatus, now, isOverride, justification, actorId, actorEmail, depId] =
        params;
      const dep = this.deposits.get(Number(depId));
      if (!dep || Boolean(dep.credited)) {
        return {rows: [], rowCount: 0};
      }
      dep.status = 'approved';
      dep.status_message = msg;
      dep.admin_review_status = reviewStatus;
      dep.financial_status = 'credited';
      dep.credited = true;
      dep.credited_at = now;
      dep.next_retry_at = null;
      dep.needs_attention = false;
      if (isOverride !== null && isOverride !== undefined) {
        dep.is_admin_override = Boolean(isOverride);
      }
      if (String(justification ?? '') !== '') {
        dep.override_justification = justification;
      }
      if (actorId !== null && actorId !== undefined) dep.reviewed_by_user_id = actorId;
      if (actorEmail !== null && actorEmail !== undefined) dep.reviewed_by_email = actorEmail;
      if (actorId !== null || actorEmail !== null) dep.reviewed_at = now;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    // verifyDepositViaApi errors / not_found / mismatch / conflict / after_final / approved / rejected / non-terminal
    if (sql.startsWith('UPDATE deposits SET api_verification_status = $1, api_last_error = $2, api_last_response = $3::jsonb, external_status =')) {
      const [apiStatus, errMsg, respJson, attempts, nextRetry, now, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.api_verification_status = apiStatus;
      dep.api_last_error = errMsg;
      dep.api_last_response = JSON.parse(String(respJson));
      if (dep.external_status !== 'verified') dep.external_status = 'failed';
      if (!['approved', 'rejected', 'awaiting_admin_approval'].includes(String(dep.status))) {
        dep.status = 'verification_failed';
      }
      dep.status_message = errMsg;
      dep.verification_attempts = attempts;
      dep.next_retry_at = nextRetry;
      dep.needs_attention = true;
      dep.last_checked_at = now;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET api_verification_status = $1, api_last_error = $2, api_last_response = $3::jsonb, verification_attempts = $4')) {
      const [apiStatus, errMsg, respJson, attempts, now, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.api_verification_status = apiStatus;
      dep.api_last_error = errMsg;
      dep.api_last_response = JSON.parse(String(respJson));
      dep.verification_attempts = attempts;
      dep.last_checked_at = now;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET api_verification_status = \'not_found\'')) {
      const [now, msg, respJson, attempts, nextRetry, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.api_verification_status = 'not_found';
      dep.api_verified_at = now;
      dep.api_last_error = msg;
      dep.api_last_response = JSON.parse(String(respJson));
      if (dep.external_status !== 'verified') dep.external_status = 'failed';
      if (!['approved', 'rejected', 'awaiting_admin_approval'].includes(String(dep.status))) {
        dep.status = 'verification_failed';
      }
      dep.status_message = msg;
      dep.verification_attempts = attempts;
      dep.next_retry_at = nextRetry;
      dep.needs_attention = true;
      dep.last_checked_at = now;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET api_verification_status = \'mismatch\'')) {
      const [now, msg, respJson, attempts, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.api_verification_status = 'mismatch';
      dep.api_verified_at = now;
      dep.api_last_error = msg;
      dep.api_last_response = JSON.parse(String(respJson));
      dep.external_status = 'conflict';
      dep.status = 'verification_failed';
      dep.status_message = msg;
      dep.conflict_reason = msg;
      dep.verification_attempts = attempts;
      dep.next_retry_at = null;
      dep.needs_attention = true;
      dep.last_checked_at = now;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET api_verification_status = \'conflict\'')) {
      const [now, msg, respJson, attempts, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.api_verification_status = 'conflict';
      dep.api_verified_at = now;
      dep.api_last_error = msg;
      dep.api_last_response = JSON.parse(String(respJson));
      dep.external_status = 'conflict';
      dep.status = 'verification_failed';
      dep.status_message = msg;
      dep.conflict_reason = msg;
      dep.verification_attempts = attempts;
      dep.next_retry_at = null;
      dep.needs_attention = true;
      dep.last_checked_at = now;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET api_verification_status = $1, api_verified_at = $2, api_last_error = \'\', api_last_response = $3::jsonb, verification_attempts = $4')) {
      const [apiStatus, now, respJson, attempts, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.api_verification_status = apiStatus;
      dep.api_verified_at = now;
      dep.api_last_error = '';
      dep.api_last_response = JSON.parse(String(respJson));
      dep.verification_attempts = attempts;
      dep.last_checked_at = now;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET api_verification_status = \'approved\'')) {
      const [now, respJson, attempts, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.api_verification_status = 'approved';
      dep.api_verified_at = now;
      dep.api_last_error = '';
      dep.api_last_response = JSON.parse(String(respJson));
      dep.external_status = 'verified';
      dep.verification_attempts = attempts;
      dep.next_retry_at = null;
      dep.last_checked_at = now;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET api_verification_status = \'rejected\'')) {
      const [now, respJson, rejectMsg, attempts, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.api_verification_status = 'rejected';
      dep.api_verified_at = now;
      dep.api_last_error = '';
      dep.api_last_response = JSON.parse(String(respJson));
      dep.external_status = 'rejected';
      dep.status = 'rejected';
      dep.financial_status = 'rejected_no_credit';
      dep.status_message = rejectMsg;
      if (dep.rejection_reason === '') dep.rejection_reason = rejectMsg;
      dep.verification_attempts = attempts;
      dep.next_retry_at = null;
      dep.needs_attention = false;
      dep.last_checked_at = now;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET api_verification_status = $1, api_verified_at = $2, api_last_error = \'\', api_last_response = $3::jsonb, external_status =')) {
      const [apiStatus, now, respJson, extStatus, nextStatus, msg, attempts, nextRetry, exhausted, depId] =
        params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.api_verification_status = apiStatus;
      dep.api_verified_at = now;
      dep.api_last_error = '';
      dep.api_last_response = JSON.parse(String(respJson));
      if (dep.external_status !== 'verified') dep.external_status = extStatus;
      if (!['approved', 'rejected', 'awaiting_admin_approval'].includes(String(dep.status))) {
        dep.status = nextStatus;
      }
      dep.status_message = msg;
      dep.verification_attempts = attempts;
      dep.next_retry_at = nextRetry;
      if (exhausted) dep.needs_attention = true;
      dep.last_checked_at = now;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE deposits SET status = \'rejected\', admin_review_status = \'rejected\', financial_status = \'rejected_no_credit\', status_message = $1')) {
      const [reason, adminId, adminEmail, now, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.status = 'rejected';
      dep.admin_review_status = 'rejected';
      dep.financial_status = 'rejected_no_credit';
      dep.status_message = reason;
      dep.rejection_reason = reason;
      dep.reviewed_by_user_id = adminId;
      dep.reviewed_by_email = adminEmail;
      dep.reviewed_at = now;
      dep.next_retry_at = null;
      dep.needs_attention = false;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    // financial correction reverse
    if (sql.startsWith('UPDATE deposits SET status = \'rejected\', admin_review_status = \'rejected\', financial_status = \'rejected_no_credit\', credited = FALSE')) {
      const [msg, adminId, adminEmail, now, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.status = 'rejected';
      dep.admin_review_status = 'rejected';
      dep.financial_status = 'rejected_no_credit';
      dep.credited = false;
      dep.status_message = msg;
      dep.rejection_reason = msg;
      dep.reviewed_by_user_id = adminId;
      dep.reviewed_by_email = adminEmail;
      dep.reviewed_at = now;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    // financial correction reopen
    if (sql.startsWith('UPDATE deposits SET status = \'awaiting_verification\', admin_review_status = \'pending_review\'')) {
      const [msg, adminId, adminEmail, now, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.status = 'awaiting_verification';
      dep.admin_review_status = 'pending_review';
      dep.financial_status = 'uncredited';
      dep.status_message = msg;
      dep.needs_attention = true;
      dep.reviewed_by_user_id = adminId;
      dep.reviewed_by_email = adminEmail;
      dep.reviewed_at = now;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    // monitoring tick overdue flag
    if (sql.startsWith('UPDATE deposits SET status = \'awaiting_verification\', needs_attention = TRUE')) {
      const now = params[0] instanceof Date ? params[0] : new Date();
      const updatedRows: Record<string, unknown>[] = [];
      for (const dep of this.deposits.values()) {
        if (
          !dep.credited &&
          ['pending', 'processing'].includes(String(dep.status)) &&
          dep.webhook_status === 'not_received' &&
          dep.webhook_deadline_at &&
          new Date(String(dep.webhook_deadline_at)).getTime() <= now.getTime()
        ) {
          dep.status = 'awaiting_verification';
          dep.needs_attention = true;
          if (!dep.status_message) {
            dep.status_message = 'تأخر وصول إشعار Webhook — بانتظار التحقق عبر API';
          }
          dep.updated_at = now;
          updatedRows.push({id: dep.id, deposit_id: dep.deposit_id});
        }
      }
      return {rows: updatedRows, rowCount: updatedRows.length};
    }

    // users
    if (sql.startsWith('SELECT balance_syp FROM users WHERE id = $1')) {
      const user = this.users.get(Number(params[0]));
      return {rows: user ? [{balance_syp: user.balance_syp}] : []};
    }

    if (sql.startsWith('UPDATE users SET balance_syp = balance_syp + $1')) {
      const user = this.users.get(Number(params[1]));
      if (!user) return {rows: []};
      user.balance_syp = Number((user.balance_syp + Number(params[0])).toFixed(2));
      return {rows: [{balance_syp: user.balance_syp}], rowCount: 1};
    }

    if (sql.startsWith('UPDATE users SET balance_syp = balance_syp - $1')) {
      const user = this.users.get(Number(params[1]));
      if (!user) return {rows: []};
      user.balance_syp = Number((user.balance_syp - Number(params[0])).toFixed(2));
      return {rows: [{balance_syp: user.balance_syp}], rowCount: 1};
    }

    // notifications & transactions & prefs
    if (sql.startsWith('INSERT INTO notifications')) {
      const eventKey = params[4] ? String(params[4]) : null;
      if (eventKey) {
        const exists = this.notifications.some(
          (n) =>
            Number(n.user_id) === Number(params[0]) && n.event_key === eventKey,
        );
        if (exists) return {rows: [], rowCount: 0};
      }
      const id = this.nextNotifId++;
      this.notifications.push({
        id,
        user_id: Number(params[0]),
        type: params.length > 3 ? params[1] : 'general',
        title: params.length > 3 ? params[2] : params[1],
        body: params.length > 3 ? params[3] : params[2],
        event_key: eventKey,
      });
      return {rows: [{id}], rowCount: 1};
    }

    if (sql.startsWith('INSERT INTO transactions')) {
      this.transactions.push({
        user_id: Number(params[0]),
        amount_syp: Number(params[1]),
        type: String(params[2] ?? ''),
        note: String(params[3] ?? ''),
      });
      return {rows: [], rowCount: 1};
    }

    if (sql.startsWith('UPDATE user_notification_preferences')) {
      return {rows: [], rowCount: 0};
    }

    if (sql.startsWith('UPDATE deposits SET last_checked_at = $1, updated_at = $1 WHERE deposit_id = $2')) {
      const row = this.deposits.get(Number(params[1]));
      if (row) {
        row.last_checked_at = new Date(params[0] as Date);
        row.updated_at = new Date(params[0] as Date);
      }
      return {rows: [], rowCount: row ? 1 : 0};
    }

    if (
      sql.startsWith('SELECT deposit_id, status FROM deposits WHERE credited = FALSE')
    ) {
      let rows = Array.from(this.deposits.values()).filter(
        (d) =>
          !d.credited &&
          ['pending', 'processing', 'awaiting_verification'].includes(
            String(d.status),
          ) &&
          d.webhook_status === 'not_received',
      );
      if (sql.includes('user_id = $1')) {
        const uid = Number(params[0]);
        rows = rows.filter((d) => Number(d.user_id) === uid);
      }
      rows.sort(
        (a, b) =>
          new Date(String(b.created_at)).getTime() -
          new Date(String(a.created_at)).getTime(),
      );
      return {
        rows: rows.map((r) => ({deposit_id: r.deposit_id, status: r.status})),
      };
    }

    throw new Error(`Unhandled mock SQL query: ${sql}`);
  }
}

const SECRET = 'test_webhook_secret_key_2026';

function signWebhookPayload(body: unknown, secret = SECRET): {
  rawBody: Buffer;
  signatureHeader: string;
} {
  const rawBody = Buffer.from(JSON.stringify(body), 'utf8');
  const hex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return {rawBody, signatureHeader: `sha256=${hex}`};
}

function createHarness(options?: {
  fetchFn?: typeof fetch;
  startTime?: Date;
}) {
  const db = new InMemoryDepositDb();
  let currentNow = options?.startTime ?? new Date('2026-12-17T10:00:00.000Z');
  const service = new DepositVerificationService({
    query: (sql, params) => db.getClient().query(sql, params),
    withTransaction: (fn) => db.withTransaction(fn),
    getScConfig: () => ({
      baseUrl: 'https://www.sc-store.top/api/v1',
      apiKey: 'sc_test_api_key_secret',
    }),
    getWebhookSecret: () => SECRET,
    fetchFn: options?.fetchFn,
    now: () => currentNow,
  });

  return {
    db,
    service,
    advanceMinutes(mins: number) {
      currentNow = new Date(currentNow.getTime() + mins * 60_000);
    },
    setNow(d: Date) {
      currentNow = d;
    },
  };
}

function jsonResponse(status: number, body: unknown): globalThis.Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

test('1. Creating deposit sets pending local record without crediting balance', async () => {
  const {db, service} = createHarness();
  const dep = await service.createLocalDeposit({
    userId: 1,
    depositId: 1001,
    depositNumber: '#1001',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 50000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 50000,
    txId: 'TX-1001',
  });

  assert.equal(dep.status, 'pending');
  assert.equal(dep.credited, false);
  assert.equal(dep.financialStatus, 'uncredited');
  assert.equal(dep.originalAmount, 50000);
  assert.equal(dep.addedBalance, 50000);
  assert.equal(dep.addedCurrency, 'SYP');
  assert.equal(db.users.get(1)!.balance_syp, 10_000);
});

test('2 & 3. Valid Webhook Approved in Manual vs Automatic policy', async () => {
  // Manual mode: verifies and waits for admin approval without crediting
  {
    const {db, service} = createHarness();
    await service.updateSettings({approvalPolicy: 'manual'});
    await service.createLocalDeposit({
      userId: 1,
      depositId: 1002,
      depositNumber: '#1002',
      methodId: 'sham-syp',
      methodName: 'شام كاش',
      currency: 'SYP',
      amount: 25000,
      feesEnabled: false,
      feePercent: 0,
      rate: null,
      netAmount: 25000,
      txId: 'TX-1002',
    });

    const payload = {
      event: 'deposit.approved',
      event_id: 'evt-1002',
      deposit_id: 1002,
      status: 'approved',
      amount: 25000,
      currency: 'SYP',
    };
    const signed = signWebhookPayload(payload);
    const res = await service.handleWebhook({...signed, body: payload});

    assert.equal(res.outcome, 'verified_awaiting_admin_approval');
    assert.equal(res.deposit?.status, 'awaiting_admin_approval');
    assert.equal(res.deposit?.webhookStatus, 'received_approved');
    assert.equal(res.deposit?.credited, false);
    assert.equal(db.users.get(1)!.balance_syp, 10_000);

    // Admin then approves -> credited once
    const approved = await service.approveDepositByAdmin(1002, {
      userId: 99,
      email: 'admin@nexin.test',
    });
    assert.equal(approved.creditedNow, true);
    assert.equal(approved.deposit.status, 'approved');
    assert.equal(db.users.get(1)!.balance_syp, 35_000);
  }

  // Automatic mode: Webhook Approved credits automatically
  {
    const {db, service} = createHarness();
    await service.updateSettings({approvalPolicy: 'automatic'});
    await service.createLocalDeposit({
      userId: 1,
      depositId: 1003,
      depositNumber: '#1003',
      methodId: 'sham-syp',
      methodName: 'شام كاش',
      currency: 'SYP',
      amount: 30000,
      feesEnabled: false,
      feePercent: 0,
      rate: null,
      netAmount: 30000,
      txId: 'TX-1003',
    });

    const payload = {
      event: 'deposit.approved',
      event_id: 'evt-1003',
      deposit_id: 1003,
      status: 'approved',
      amount: 30000,
      currency: 'SYP',
    };
    const signed = signWebhookPayload(payload);
    const res = await service.handleWebhook({...signed, body: payload});

    assert.equal(res.outcome, 'approved_and_credited');
    assert.equal(res.deposit?.status, 'approved');
    assert.equal(res.deposit?.credited, true);
    assert.equal(db.users.get(1)!.balance_syp, 40_000);
  }
});

test('4. Webhook Rejected sets rejected and does not credit', async () => {
  const {db, service} = createHarness();
  await service.createLocalDeposit({
    userId: 1,
    depositId: 1004,
    depositNumber: '#1004',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 20000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 20000,
    txId: 'TX-1004',
  });

  const payload = {
    event: 'deposit.rejected',
    event_id: 'evt-1004',
    deposit_id: 1004,
    status: 'rejected',
    amount: 20000,
    currency: 'SYP',
    reason: 'تحويل غير مكتمل',
  };
  const signed = signWebhookPayload(payload);
  const res = await service.handleWebhook({...signed, body: payload});

  assert.equal(res.outcome, 'rejected_by_webhook');
  assert.equal(res.deposit?.status, 'rejected');
  assert.equal(res.deposit?.credited, false);
  assert.equal(res.deposit?.rejectionReason, 'تحويل غير مكتمل');
  assert.equal(db.users.get(1)!.balance_syp, 10_000);
});

test('5. Invalid Webhook HMAC signature is rejected and never mutates balance', async () => {
  const {db, service} = createHarness();
  await service.createLocalDeposit({
    userId: 1,
    depositId: 1005,
    depositNumber: '#1005',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 15000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 15000,
    txId: 'TX-1005',
  });

  const payload = {
    event: 'deposit.approved',
    event_id: 'evt-1005',
    deposit_id: 1005,
    status: 'approved',
  };
  const signed = signWebhookPayload(payload, 'wrong_secret');
  await assert.rejects(
    service.handleWebhook({...signed, body: payload}),
    (err: unknown) =>
      err instanceof DepositOperationError &&
      err.statusCode === 401 &&
      err.code === 'INVALID_SIGNATURE',
  );
  assert.equal(db.deposits.get(1005)!.webhook_status, 'invalid_signature');
  assert.equal(db.users.get(1)!.balance_syp, 10_000);
});

test('6. Duplicate Webhook event_id is idempotent and never double-credits', async () => {
  const {db, service} = createHarness();
  await service.updateSettings({approvalPolicy: 'automatic'});
  await service.createLocalDeposit({
    userId: 1,
    depositId: 1006,
    depositNumber: '#1006',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 12000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 12000,
    txId: 'TX-1006',
  });

  const payload = {
    event: 'deposit.approved',
    event_id: 'evt-dup-1006',
    deposit_id: 1006,
    status: 'approved',
    amount: 12000,
    currency: 'SYP',
  };
  const signed = signWebhookPayload(payload);

  const first = await service.handleWebhook({...signed, body: payload});
  const second = await service.handleWebhook({...signed, body: payload});

  assert.equal(first.outcome, 'approved_and_credited');
  assert.equal(second.duplicate, true);
  assert.equal(second.outcome, 'duplicate_event_ignored');
  assert.equal(db.users.get(1)!.balance_syp, 22_000);
  assert.equal(db.transactions.length, 1);
});

test('7 & 8. Verify via API handles Pending, Processing, Approved, Rejected, Not Found, Timeout/Error', async () => {
  let nextResponse = () =>
    jsonResponse(200, {
      deposit: {depositId: 1007, status: 'pending', amount: 10000, currency: 'SYP'},
    });
  const {db, service} = createHarness({
    fetchFn: (async () => nextResponse()) as unknown as typeof fetch,
  });

  await service.createLocalDeposit({
    userId: 1,
    depositId: 1007,
    depositNumber: '#1007',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 10000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 10000,
    txId: 'TX-1007',
  });

  const rPending = await service.verifyDepositViaApi(1007, {trigger: 'admin_manual'});
  assert.equal(rPending.upstreamStatus, 'pending');
  assert.equal(rPending.deposit.status, 'pending');
  assert.equal(rPending.deposit.credited, false);

  nextResponse = () =>
    jsonResponse(200, {
      deposit: {depositId: 1007, status: 'processing', amount: 10000, currency: 'SYP'},
    });
  const rProc = await service.verifyDepositViaApi(1007, {trigger: 'admin_manual'});
  assert.equal(rProc.upstreamStatus, 'processing');
  assert.equal(rProc.deposit.status, 'processing');

  // HTTP 500 error -> verification_failed, no financial change
  nextResponse = () => jsonResponse(500, {message: 'Internal error'});
  const rErr = await service.verifyDepositViaApi(1007, {trigger: 'admin_manual'});
  assert.equal(rErr.upstreamStatus, 'failed');
  assert.equal(rErr.deposit.status, 'verification_failed');
  assert.equal(rErr.deposit.credited, false);

  // HTTP 404 -> not_found, no financial change
  nextResponse = () => jsonResponse(404, {error: true, message: 'Not found'});
  const rNotFound = await service.verifyDepositViaApi(1007, {trigger: 'admin_manual'});
  assert.equal(rNotFound.upstreamStatus, 'not_found');
  assert.equal(rNotFound.deposit.apiVerificationStatus, 'not_found');
  assert.equal(rNotFound.deposit.credited, false);

  // Finally Approved in Manual mode -> awaiting_admin_approval, then admin approves
  await service.updateSettings({approvalPolicy: 'manual'});
  nextResponse = () =>
    jsonResponse(200, {
      deposit: {depositId: 1007, status: 'approved', amount: 10000, currency: 'SYP'},
    });
  const rApproved = await service.verifyDepositViaApi(1007, {trigger: 'admin_manual'});
  assert.equal(rApproved.verificationSucceeded, true);
  assert.equal(rApproved.deposit.status, 'awaiting_admin_approval');
  assert.equal(rApproved.deposit.credited, false);

  const finalApprove = await service.approveDepositByAdmin(1007, {
    userId: 99,
    email: 'admin@nexin.test',
  });
  assert.equal(finalApprove.creditedNow, true);
  assert.equal(db.users.get(1)!.balance_syp, 20_000);
});

test('9. Admin Approve without prior confirmation runs live API verification before crediting', async () => {
  let apiCalls = 0;
  let apiStatus = 'pending';
  const {db, service} = createHarness({
    fetchFn: (async () => {
      apiCalls += 1;
      return jsonResponse(200, {
        deposit: {depositId: 1009, status: apiStatus, amount: 40000, currency: 'SYP'},
      });
    }) as unknown as typeof fetch,
  });

  await service.createLocalDeposit({
    userId: 1,
    depositId: 1009,
    depositNumber: '#1009',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 40000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 40000,
    txId: 'TX-1009',
  });

  // First try when upstream is still pending -> blocked with VERIFICATION_REQUIRED
  await assert.rejects(
    service.approveDepositByAdmin(1009, {userId: 99, email: 'admin@nexin.test'}),
    (err: unknown) =>
      err instanceof DepositOperationError && err.code === 'VERIFICATION_REQUIRED',
  );
  assert.equal(apiCalls, 1);
  assert.equal(db.users.get(1)!.balance_syp, 10_000);

  // Now upstream returns approved -> approve runs precheck and credits automatically
  apiStatus = 'approved';
  const approved = await service.approveDepositByAdmin(1009, {
    userId: 99,
    email: 'admin@nexin.test',
  });
  assert.equal(apiCalls, 2);
  assert.equal(approved.creditedNow, true);
  assert.equal(approved.deposit.status, 'approved');
  assert.equal(db.users.get(1)!.balance_syp, 50_000);
});

test('10. Admin Approve Override requires permission + mandatory justification and logs audit', async () => {
  const {db, service} = createHarness();
  await service.createLocalDeposit({
    userId: 1,
    depositId: 1010,
    depositNumber: '#1010',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 15000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 15000,
    txId: 'TX-1010',
  });

  await assert.rejects(
    service.approveDepositByAdmin(
      1010,
      {userId: 99, email: 'admin@nexin.test'},
      {override: true, overrideJustification: 'abc'},
    ),
    (err: unknown) =>
      err instanceof DepositOperationError &&
      err.code === 'OVERRIDE_JUSTIFICATION_REQUIRED',
  );

  // Disable override permission -> rejected with 403
  await service.updateSettings({
    adminPermissions: {
      canVerify: true,
      canApprove: true,
      canReject: true,
      canOverride: false,
      canManageSettings: true,
      canFinancialCorrection: true,
    },
  });
  await assert.rejects(
    service.approveDepositByAdmin(
      1010,
      {userId: 99, email: 'admin@nexin.test'},
      {override: true, overrideJustification: 'تأكيد بنكي يدوي موثق'},
    ),
    (err: unknown) =>
      err instanceof DepositOperationError &&
      err.code === 'OVERRIDE_PERMISSION_DENIED',
  );

  // Re-enable override permission -> succeeds & records override audit log
  await service.updateSettings({
    adminPermissions: {
      canVerify: true,
      canApprove: true,
      canReject: true,
      canOverride: true,
      canManageSettings: true,
      canFinancialCorrection: true,
    },
  });
  const res = await service.approveDepositByAdmin(
    1010,
    {userId: 99, email: 'admin@nexin.test'},
    {override: true, overrideJustification: 'تأكيد بنكي يدوي موثق'},
  );
  assert.equal(res.wasOverride, true);
  assert.equal(res.deposit.adminReviewStatus, 'override_approved');
  assert.equal(res.deposit.isAdminOverride, true);
  assert.equal(db.users.get(1)!.balance_syp, 25_000);

  const logs = await service.getDepositAuditLogs(1010);
  assert.ok(logs.some((l) => l.eventType === 'admin_override_approved'));
});

test('11. Delayed Webhook monitoring flags awaiting_verification and bounded retries succeed', async () => {
  let upstreamStatus = 'pending';
  const {db, service, advanceMinutes} = createHarness({
    fetchFn: (async () =>
      jsonResponse(200, {
        deposit: {
          depositId: 1011,
          status: upstreamStatus,
          amount: 50000,
          currency: 'SYP',
        },
      })) as unknown as typeof fetch,
  });

  await service.updateSettings({
    approvalPolicy: 'hybrid',
    webhookTimeoutMinutes: 2,
    autoRetryEnabled: true,
    retryDelaysMinutes: [2, 5, 15, 30],
  });

  await service.createLocalDeposit({
    userId: 1,
    depositId: 1011,
    depositNumber: '#1011',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 50000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 50000,
    txId: 'TX-1011',
  });

  // Before timeout: nothing flagged or retried
  const tickEarly = await service.runScheduledMonitoringTick();
  assert.equal(tickEarly.markedAwaitingVerification, 0);
  assert.equal(tickEarly.retriedDepositIds.length, 0);

  // Advance 3 minutes: webhook deadline & first retry (2m) are due
  advanceMinutes(3);
  const tick1 = await service.runScheduledMonitoringTick();
  assert.equal(tick1.markedAwaitingVerification, 1);
  assert.deepEqual(tick1.retriedDepositIds, [1011]);
  assert.equal(db.deposits.get(1011)!.status, 'awaiting_verification');
  assert.equal(db.deposits.get(1011)!.verification_attempts, 1);
  assert.equal(db.deposits.get(1011)!.credited, false);

  // Advance 5 minutes and upstream approves -> hybrid moves to awaiting_admin_approval
  upstreamStatus = 'approved';
  advanceMinutes(5);
  const tick2 = await service.runScheduledMonitoringTick();
  assert.deepEqual(tick2.retriedDepositIds, [1011]);
  assert.equal(db.deposits.get(1011)!.status, 'awaiting_admin_approval');
  assert.equal(db.deposits.get(1011)!.credited, false);
});

test('12. Retry schedule stops cleanly after max attempts and never auto-rejects on delay/timeout', async () => {
  const {db, service, advanceMinutes} = createHarness({
    fetchFn: (async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }) as unknown as typeof fetch,
  });

  await service.updateSettings({
    webhookTimeoutMinutes: 1,
    autoRetryEnabled: true,
    retryDelaysMinutes: [1, 2],
  });

  await service.createLocalDeposit({
    userId: 1,
    depositId: 1012,
    depositNumber: '#1012',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 10000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 10000,
    txId: 'TX-1012',
  });

  advanceMinutes(2);
  await service.runScheduledMonitoringTick();
  assert.equal(db.deposits.get(1012)!.verification_attempts, 1);

  advanceMinutes(3);
  await service.runScheduledMonitoringTick();
  assert.equal(db.deposits.get(1012)!.verification_attempts, 2);
  assert.equal(db.deposits.get(1012)!.next_retry_at, null);
  assert.equal(db.deposits.get(1012)!.status, 'verification_failed');
  assert.notEqual(db.deposits.get(1012)!.status, 'rejected');

  // Further ticks do NOT run infinite retries
  advanceMinutes(60);
  const extraTick = await service.runScheduledMonitoringTick();
  assert.equal(extraTick.retriedDepositIds.length, 0);
  assert.equal(db.deposits.get(1012)!.verification_attempts, 2);
});

test('13 & 14. Race condition / concurrency between Webhook and Admin/API Verify never double-credits & rejects duplicate final ops', async () => {
  const {db, service} = createHarness({
    fetchFn: (async () =>
      jsonResponse(200, {
        deposit: {depositId: 1013, status: 'approved', amount: 25000, currency: 'SYP'},
      })) as unknown as typeof fetch,
  });

  await service.updateSettings({approvalPolicy: 'automatic'});
  await service.createLocalDeposit({
    userId: 1,
    depositId: 1013,
    depositNumber: '#1013',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 25000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 25000,
    txId: 'TX-1013',
  });

  const payload = {
    event: 'deposit.approved',
    event_id: 'evt-race-1013',
    deposit_id: 1013,
    status: 'approved',
    amount: 25000,
    currency: 'SYP',
  };
  const signed = signWebhookPayload(payload);

  const [whRes, apiRes] = await Promise.all([
    service.handleWebhook({...signed, body: payload}),
    service.verifyDepositViaApi(1013, {trigger: 'admin_manual'}),
  ]);

  assert.equal(db.users.get(1)!.balance_syp, 35_000);
  assert.equal(db.transactions.length, 1);
  assert.ok(whRes.deposit?.credited);
  assert.ok(apiRes.deposit.credited);

  // Attempting admin reject or approve on finalized deposit is blocked unless using Financial Correction
  await assert.rejects(
    service.rejectDepositByAdmin(
      1013,
      {userId: 99, email: 'admin@nexin.test'},
      'محاولة رفض طلب مكتمل',
    ),
    (err: unknown) =>
      err instanceof DepositOperationError && err.code === 'FINAL_STATE_LOCKED',
  );
  await assert.rejects(
    service.approveDepositByAdmin(1013, {userId: 99, email: 'admin@nexin.test'}),
    (err: unknown) =>
      err instanceof DepositOperationError && err.code === 'FINAL_STATE_LOCKED',
  );

  // Financial Correction can reverse credit securely
  const reversed = await service.applyFinancialCorrection(
    1013,
    {userId: 99, email: 'admin@nexin.test'},
    {
      action: 'reverse_credit_and_reject',
      reason: 'إشعار بنكي مرتجع بعد الاعتماد',
    },
  );
  assert.equal(reversed.deposit.credited, false);
  assert.equal(reversed.deposit.status, 'rejected');
  assert.equal(db.users.get(1)!.balance_syp, 10_000);
});

test('15. Currency & Exchange Rate Rules: SYP exact, USD uses USD rate, USDT ignores USD rate', () => {
  // SYP: exact, no conversion, no exchange rate
  const syp = computeDepositCurrencyAmounts({
    amount: 75000,
    currency: 'SYP',
    upstreamRate: 12000,
    settingsUsdExchangeRate: 12500,
  });
  assert.equal(syp.originalAmount, 75000);
  assert.equal(syp.originalCurrency, 'SYP');
  assert.equal(syp.addedBalance, 75000);
  assert.equal(syp.addedCurrency, 'SYP');
  assert.equal(syp.appliedExchangeRate, null);

  // USD: converts using configured USD exchange rate
  const usd = computeDepositCurrencyAmounts({
    amount: 10,
    currency: 'USD',
    upstreamRate: 11500,
    settingsUsdExchangeRate: 12000,
  });
  assert.equal(usd.originalAmount, 10);
  assert.equal(usd.originalCurrency, 'USD');
  assert.equal(usd.addedBalance, 120000);
  assert.equal(usd.addedCurrency, 'SYP');
  assert.equal(usd.appliedExchangeRate, 12000);

  // USDT: NEVER applies USD exchange rate automatically
  const usdtNoRate = computeDepositCurrencyAmounts({
    amount: 25,
    currency: 'USDT',
    upstreamRate: null,
    settingsUsdExchangeRate: 12000,
  });
  assert.equal(usdtNoRate.originalAmount, 25);
  assert.equal(usdtNoRate.originalCurrency, 'USDT');
  assert.equal(usdtNoRate.addedBalance, 25);
  assert.equal(usdtNoRate.addedCurrency, 'USDT');
  assert.equal(usdtNoRate.appliedExchangeRate, null);
});

test('16. Amount mismatch & Webhook vs API conflict trigger verification_failed and never credit', async () => {
  const {db, service} = createHarness({
    fetchFn: (async (input: RequestInfo | URL) => {
      const idMatch = String(input).match(/\/deposits\/(\d+)/);
      const depId = idMatch ? Number(idMatch[1]) : 1016;
      return jsonResponse(200, {
        deposit: {depositId: depId, status: 'approved', amount: 100000, currency: 'SYP'},
      });
    }) as unknown as typeof fetch,
  });

  await service.updateSettings({approvalPolicy: 'automatic'});
  await service.createLocalDeposit({
    userId: 1,
    depositId: 1016,
    depositNumber: '#1016',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 100000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 100000,
    txId: 'TX-1016',
  });

  // Amount mismatch webhook
  const mismatchPayload = {
    event: 'deposit.approved',
    event_id: 'evt-mismatch-1016',
    deposit_id: 1016,
    status: 'approved',
    amount: 50000,
    currency: 'SYP',
  };
  const signedMismatch = signWebhookPayload(mismatchPayload);
  const mismatchRes = await service.handleWebhook({
    ...signedMismatch,
    body: mismatchPayload,
  });
  assert.equal(mismatchRes.outcome, 'amount_currency_mismatch');
  assert.equal(mismatchRes.deposit?.status, 'verification_failed');
  assert.equal(db.users.get(1)!.balance_syp, 10_000);

  // Conflict between Webhook rejected and API approved
  await service.createLocalDeposit({
    userId: 1,
    depositId: 1017,
    depositNumber: '#1017',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 100000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 100000,
    txId: 'TX-1017',
  });

  // API first says approved (manual policy) -> verified
  await service.updateSettings({approvalPolicy: 'manual'});
  await service.verifyDepositViaApi(1017, {trigger: 'admin_manual'});

  // Webhook then arrives saying rejected -> conflict flagged, requires review
  const conflictPayload = {
    event: 'deposit.rejected',
    event_id: 'evt-conflict-1017',
    deposit_id: 1017,
    status: 'rejected',
    amount: 100000,
    currency: 'SYP',
  };
  const signedConflict = signWebhookPayload(conflictPayload);
  const conflictRes = await service.handleWebhook({
    ...signedConflict,
    body: conflictPayload,
  });
  assert.equal(conflictRes.outcome, 'conflict_requires_review');
  assert.equal(conflictRes.deposit?.status, 'verification_failed');
  assert.equal(conflictRes.deposit?.needsAttention, true);
  assert.equal(db.users.get(1)!.balance_syp, 10_000);
});

test('17. Audit details sanitizer redacts API keys, webhook secrets, and tokens', () => {
  const clean = sanitizeAuditDetails({
    apiKey: 'sc_live_secret_123',
    webhookSecret: 'whsec_abc',
    headers: {
      'X-Api-Key': 'secret_header',
      Authorization: 'Bearer jwt_token',
      Accept: 'application/json',
    },
    depositId: 1001,
  });

  assert.equal(clean.apiKey, '[REDACTED]');
  assert.equal(clean.webhookSecret, '[REDACTED]');
  const headers = clean.headers as Record<string, unknown>;
  assert.equal(headers['X-Api-Key'], '[REDACTED]');
  assert.equal(headers.Authorization, '[REDACTED]');
  assert.equal(headers.Accept, 'application/json');
  assert.equal(clean.depositId, 1001);
});

test('18. HMAC helper verifies valid hex/sha256 signatures and rejects tampered bodies', () => {
  const rawBody = Buffer.from('{"event_id":"1","deposit_id":42}', 'utf8');
  const sig = crypto.createHmac('sha256', SECRET).update(rawBody).digest('hex');

  assert.equal(
    verifyWebhookHmacSignature({rawBody, signatureHeader: sig, secret: SECRET}),
    true,
  );
  assert.equal(
    verifyWebhookHmacSignature({
      rawBody,
      signatureHeader: `sha256=${sig}`,
      secret: SECRET,
    }),
    true,
  );
  assert.equal(
    verifyWebhookHmacSignature({
      rawBody: Buffer.from('{"event_id":"1","deposit_id":99}', 'utf8'),
      signatureHeader: `sha256=${sig}`,
      secret: SECRET,
    }),
    false,
  );
});

test('19. Signed webhook.test ping returns 200 without modifying balances; invalid signature rejects 401', async () => {
  const {db, service} = createHarness();
  const payload = {
    event: 'webhook.test',
    event_id: 'evt_ping_1',
    test: true,
    timestamp: '2026-12-18T00:00:00.000Z',
  };
  const signed = signWebhookPayload(payload);
  const okRes = await service.handleWebhook({...signed, body: payload});
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.outcome, 'webhook_test_succeeded');
  assert.equal(db.users.get(1)!.balance_syp, 10_000);

  await assert.rejects(
    () =>
      service.handleWebhook({
        rawBody: signed.rawBody,
        signatureHeader: '0'.repeat(64),
        body: payload,
      }),
    (err: unknown) =>
      err instanceof DepositOperationError && err.statusCode === 401,
  );
});

test('20. Instant sync approves/credits and rejects immediately without waiting for retry schedule or burning attempts', async () => {
  let upstreamStatus = 'pending';
  const {db, service} = createHarness({
    fetchFn: (async (input: RequestInfo | URL) => {
      const idMatch = String(input).match(/\/deposits\/(\d+)/);
      const depId = idMatch ? Number(idMatch[1]) : 1020;
      const amt = depId === 1021 ? 15000 : 30000;
      return jsonResponse(200, {
        deposit: {
          depositId: depId,
          status: upstreamStatus,
          amount: amt,
          currency: 'SYP',
        },
      });
    }) as unknown as typeof fetch,
  });

  // Default policy is now automatic
  const settings = await service.getSettings();
  assert.equal(settings.approvalPolicy, 'automatic');

  await service.createLocalDeposit({
    userId: 1,
    depositId: 1020,
    depositNumber: '#1020',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 30000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 30000,
    txId: 'TX-1020',
  });

  // While still pending in SC-STORE, instant sync checks immediately without burning attempts
  const s1 = await service.syncOpenDepositsNow({userId: 1, minCheckAgeMs: 0});
  assert.deepEqual(s1.checkedDepositIds, [1020]);
  assert.equal(db.deposits.get(1020)!.verification_attempts, 0);
  assert.equal(db.deposits.get(1020)!.status, 'pending');

  // As soon as SC-STORE approves, instant sync approves and credits immediately
  upstreamStatus = 'approved';
  const s2 = await service.syncOpenDepositsNow({userId: 1, minCheckAgeMs: 0});
  assert.deepEqual(s2.updatedDepositIds, [1020]);
  assert.equal(db.deposits.get(1020)!.status, 'approved');
  assert.equal(db.deposits.get(1020)!.credited, true);
  assert.equal(db.users.get(1)!.balance_syp, 40_000);

  // Instant rejection as soon as SC-STORE rejects
  await service.createLocalDeposit({
    userId: 1,
    depositId: 1021,
    depositNumber: '#1021',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 15000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 15000,
    txId: 'TX-1021',
  });
  upstreamStatus = 'rejected';
  const s3 = await service.syncOpenDepositsNow({userId: 1, minCheckAgeMs: 0});
  assert.deepEqual(s3.updatedDepositIds, [1021]);
  assert.equal(db.deposits.get(1021)!.status, 'rejected');
  assert.equal(db.deposits.get(1021)!.credited, false);
  assert.equal(db.users.get(1)!.balance_syp, 40_000);
});


