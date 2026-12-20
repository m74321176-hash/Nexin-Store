import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeDepositCurrencyAmounts,
  computeNextApiCheckAt,
  DepositOperationError,
  DepositVerificationService,
  normalizeDepositVerificationSettings,
  sanitizeAuditDetails,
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
    const run = this.txChain
      .catch(() => undefined)
      .then(() => fn(this.getClient()));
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
      return {
        rows: found ? [{value: found.value, updated_at: found.updated_at}] : [],
      };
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

    // deposits INSERT
    if (sql.startsWith('INSERT INTO deposits')) {
      const depositId = Number(params[0]);
      const txNorm = String(params[19]);
      for (const existing of this.deposits.values()) {
        if (
          Number(existing.deposit_id) === depositId ||
          String(existing.tx_id_normalized) === txNorm
        ) {
          const err = new Error(
            'duplicate key value violates unique constraint',
          ) as Error & {code: string};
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
        api_verification_status: 'not_checked',
        api_verified_at: null,
        api_last_error: '',
        api_last_response: null,
        external_status: 'pending',
        admin_review_status: params[21],
        financial_status: 'uncredited',
        verification_attempts: 0,
        next_retry_at: params[22],
        needs_attention: false,
        conflict_reason: '',
        reviewed_by_user_id: null,
        reviewed_by_email: null,
        reviewed_at: null,
        rejection_reason: '',
        override_justification: '',
        is_admin_override: false,
        credited: false,
        credited_at: null,
        last_checked_at: null,
        upstream_created_at: params[23],
        created_at: params[24],
        updated_at: params[24],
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
      sql.startsWith(
        'SELECT status, credited, external_status FROM deposits WHERE deposit_id = $1',
      )
    ) {
      const depId = Number(params[0]);
      const dep = this.deposits.get(depId);
      return {rows: dep ? [{...dep}] : []};
    }

    if (
      sql.startsWith(
        'SELECT deposit_id, created_at, last_checked_at FROM deposits WHERE credited = FALSE',
      )
    ) {
      const open = Array.from(this.deposits.values()).filter(
        (d) =>
          !Boolean(d.credited) &&
          [
            'pending',
            'processing',
            'awaiting_verification',
            'verification_failed',
          ].includes(String(d.status)),
      );
      return {
        rows: open.map((d) => ({
          deposit_id: d.deposit_id,
          created_at: d.created_at,
          last_checked_at: d.last_checked_at,
        })),
      };
    }

    if (sql.startsWith('SELECT deposit_id FROM deposits WHERE credited = FALSE')) {
      const now = params[0] instanceof Date ? params[0].getTime() : Date.now();
      const due = Array.from(this.deposits.values())
        .filter((d) => {
          if (Boolean(d.credited)) return false;
          if (
            ![
              'pending',
              'processing',
              'awaiting_verification',
              'verification_failed',
            ].includes(String(d.status))
          ) {
            return false;
          }
          if (!d.next_retry_at) return false;
          return new Date(String(d.next_retry_at)).getTime() <= now;
        })
        .sort(
          (a, b) =>
            new Date(String(a.next_retry_at)).getTime() -
            new Date(String(b.next_retry_at)).getTime(),
        )
        .slice(0, 15);
      return {rows: due.map((d) => ({deposit_id: d.deposit_id}))};
    }

    // Reschedule UPDATE
    if (
      sql.startsWith(
        'UPDATE deposits SET next_retry_at = $1, updated_at = $2 WHERE deposit_id = $3',
      )
    ) {
      const [nextRetryAt, now, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.next_retry_at = nextRetryAt;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    if (
      sql.startsWith(
        "UPDATE deposits SET status = 'awaiting_admin_approval', admin_review_status = 'pending_review'",
      )
    ) {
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

    // creditDepositAtomically UPDATE
    if (
      sql.startsWith("UPDATE deposits SET status = 'approved', status_message = $1")
    ) {
      const [
        msg,
        reviewStatus,
        now,
        isOverride,
        justification,
        actorId,
        actorEmail,
        depId,
      ] = params;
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
      if (actorId !== null && actorId !== undefined)
        dep.reviewed_by_user_id = actorId;
      if (actorEmail !== null && actorEmail !== undefined)
        dep.reviewed_by_email = actorEmail;
      if (actorId !== null || actorEmail !== null) dep.reviewed_at = now;
      dep.updated_at = now;
      return {rows: [{...dep}], rowCount: 1};
    }

    // verifyDepositViaApi errors / not_found / mismatch / after_final / approved / rejected / non-terminal
    if (
      sql.startsWith(
        'UPDATE deposits SET api_verification_status = $1, api_last_error = $2, api_last_response = $3::jsonb, external_status =',
      )
    ) {
      const [apiStatus, errMsg, respJson, attempts, nextRetry, now, depId] =
        params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.api_verification_status = apiStatus;
      dep.api_last_error = errMsg;
      dep.api_last_response = JSON.parse(String(respJson));
      if (dep.external_status !== 'verified') dep.external_status = 'failed';
      if (
        !['approved', 'rejected', 'awaiting_admin_approval'].includes(
          String(dep.status),
        )
      ) {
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

    if (
      sql.startsWith(
        'UPDATE deposits SET api_verification_status = $1, api_last_error = $2, api_last_response = $3::jsonb, verification_attempts = $4',
      )
    ) {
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

    if (sql.startsWith("UPDATE deposits SET api_verification_status = 'not_found'")) {
      const [now, msg, respJson, attempts, nextRetry, depId] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.api_verification_status = 'not_found';
      dep.api_verified_at = now;
      dep.api_last_error = msg;
      dep.api_last_response = JSON.parse(String(respJson));
      if (dep.external_status !== 'verified') dep.external_status = 'failed';
      if (
        !['approved', 'rejected', 'awaiting_admin_approval'].includes(
          String(dep.status),
        )
      ) {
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

    if (sql.startsWith("UPDATE deposits SET api_verification_status = 'mismatch'")) {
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

    if (
      sql.startsWith(
        "UPDATE deposits SET api_verification_status = $1, api_verified_at = $2, api_last_error = '', api_last_response = $3::jsonb, verification_attempts = $4",
      )
    ) {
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

    if (sql.startsWith("UPDATE deposits SET api_verification_status = 'approved'")) {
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

    if (sql.startsWith("UPDATE deposits SET api_verification_status = 'rejected'")) {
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

    if (
      sql.startsWith(
        "UPDATE deposits SET api_verification_status = $1, api_verified_at = $2, api_last_error = '', api_last_response = $3::jsonb, external_status =",
      )
    ) {
      const [
        apiStatus,
        now,
        respJson,
        extStatus,
        nextStatus,
        msg,
        attempts,
        nextRetry,
        exhausted,
        depId,
      ] = params;
      const dep = this.deposits.get(Number(depId));
      if (!dep) return {rows: [], rowCount: 0};
      dep.api_verification_status = apiStatus;
      dep.api_verified_at = now;
      dep.api_last_error = '';
      dep.api_last_response = JSON.parse(String(respJson));
      if (dep.external_status !== 'verified') dep.external_status = extStatus;
      if (
        !['approved', 'rejected', 'awaiting_admin_approval'].includes(
          String(dep.status),
        )
      ) {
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

    if (
      sql.startsWith(
        "UPDATE deposits SET status = 'rejected', admin_review_status = 'rejected', financial_status = 'rejected_no_credit', status_message = $1",
      )
    ) {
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
    if (
      sql.startsWith(
        "UPDATE deposits SET status = 'rejected', admin_review_status = 'rejected', financial_status = 'rejected_no_credit', credited = FALSE",
      )
    ) {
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
    if (
      sql.startsWith(
        "UPDATE deposits SET status = 'awaiting_verification', admin_review_status = 'pending_review'",
      )
    ) {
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

    // users
    if (
      sql.startsWith('SELECT balance_syp FROM users WHERE id = $1') ||
      sql.startsWith('SELECT id FROM users WHERE id = $1')
    ) {
      const user = this.users.get(Number(params[0]));
      return {rows: user ? [{id: user.id, balance_syp: user.balance_syp}] : []};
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

    throw new Error(`Unhandled mock SQL query: ${sql}`);
  }
}

function createHarness(options?: {fetchFn?: typeof fetch; startTime?: Date}) {
  const db = new InMemoryDepositDb();
  let currentNow = options?.startTime ?? new Date('2026-12-17T10:00:00.000Z');
  const service = new DepositVerificationService({
    query: (sql, params) => db.getClient().query(sql, params),
    withTransaction: (fn) => db.withTransaction(fn),
    getScConfig: () => ({
      baseUrl: 'https://www.sc-store.top/api/v1',
      apiKey: 'sc_test_api_key_secret',
    }),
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
    getNow() {
      return currentNow;
    },
  };
}

function jsonResponse(status: number, body: unknown): globalThis.Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

test('1. Creating deposit sets pending local record, schedules first API check at +5m, without crediting balance', async () => {
  const {db, service, getNow} = createHarness();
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
  assert.ok(dep.nextRetryAt);
  assert.equal(
    new Date(dep.nextRetryAt!).getTime() - getNow().getTime(),
    5 * 60_000,
  );
});

test('2. API Verification handles Pending, Processing, HTTP 500, 404, Manual vs Hybrid vs Automatic approval', async () => {
  let nextResponse = () =>
    jsonResponse(200, {
      deposit: {depositId: 1002, status: 'pending', amount: 10000, currency: 'SYP'},
    });
  const {db, service} = createHarness({
    fetchFn: (async () => nextResponse()) as unknown as typeof fetch,
  });

  await service.createLocalDeposit({
    userId: 1,
    depositId: 1002,
    depositNumber: '#1002',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 10000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 10000,
    txId: 'TX-1002',
  });

  const rPending = await service.verifyDepositViaApi(1002, {trigger: 'admin_manual'});
  assert.equal(rPending.upstreamStatus, 'pending');
  assert.equal(rPending.deposit.status, 'pending');
  assert.equal(rPending.deposit.credited, false);

  nextResponse = () =>
    jsonResponse(200, {
      deposit: {depositId: 1002, status: 'processing', amount: 10000, currency: 'SYP'},
    });
  const rProc = await service.verifyDepositViaApi(1002, {trigger: 'admin_manual'});
  assert.equal(rProc.upstreamStatus, 'processing');
  assert.equal(rProc.deposit.status, 'processing');

  // HTTP 500 -> verification_failed, no financial change
  nextResponse = () => jsonResponse(500, {message: 'Internal error'});
  const rErr = await service.verifyDepositViaApi(1002, {trigger: 'admin_manual'});
  assert.equal(rErr.upstreamStatus, 'failed');
  assert.equal(rErr.deposit.status, 'verification_failed');
  assert.equal(rErr.deposit.credited, false);

  // HTTP 404 -> not_found, no financial change
  nextResponse = () => jsonResponse(404, {error: true, message: 'Not found'});
  const rNotFound = await service.verifyDepositViaApi(1002, {trigger: 'admin_manual'});
  assert.equal(rNotFound.upstreamStatus, 'not_found');
  assert.equal(rNotFound.deposit.apiVerificationStatus, 'not_found');
  assert.equal(rNotFound.deposit.credited, false);

  // Manual policy -> moves to awaiting_admin_approval, then admin approves
  await service.updateSettings({approvalPolicy: 'manual'});
  nextResponse = () =>
    jsonResponse(200, {
      deposit: {depositId: 1002, status: 'approved', amount: 10000, currency: 'SYP'},
    });
  const rManualApproved = await service.verifyDepositViaApi(1002, {
    trigger: 'admin_manual',
  });
  assert.equal(rManualApproved.verificationSucceeded, true);
  assert.equal(rManualApproved.deposit.status, 'awaiting_admin_approval');
  assert.equal(rManualApproved.deposit.credited, false);

  const finalApprove = await service.approveDepositByAdmin(1002, {
    userId: 99,
    email: 'admin@nexin.test',
  });
  assert.equal(finalApprove.creditedNow, true);
  assert.equal(db.users.get(1)!.balance_syp, 20_000);

  // Automatic policy -> verifyDepositViaApi credits automatically immediately
  await service.updateSettings({approvalPolicy: 'automatic'});
  await service.createLocalDeposit({
    userId: 1,
    depositId: 1003,
    depositNumber: '#1003',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 25000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 25000,
    txId: 'TX-1003',
  });
  nextResponse = () =>
    jsonResponse(200, {
      deposit: {depositId: 1003, status: 'approved', amount: 25000, currency: 'SYP'},
    });
  const rAuto = await service.verifyDepositViaApi(1003, {trigger: 'admin_manual'});
  assert.equal(rAuto.creditedNow, true);
  assert.equal(rAuto.deposit.status, 'approved');
  assert.equal(db.users.get(1)!.balance_syp, 45_000);
});

test('3. Two-phase API verification schedule runs every 5 min for 30 min, then every 15 min', async () => {
  let upstreamStatus = 'pending';
  let apiCalls = 0;
  const checkMinutes: number[] = [];
  const startTime = new Date('2026-12-17T10:00:00.000Z');

  const {db, service, advanceMinutes, getNow} = createHarness({
    startTime,
    fetchFn: (async () => {
      apiCalls += 1;
      checkMinutes.push(
        Math.round((getNow().getTime() - startTime.getTime()) / 60_000),
      );
      return jsonResponse(200, {
        deposit: {
          depositId: 1004,
          status: upstreamStatus,
          amount: 50000,
          currency: 'SYP',
        },
      });
    }) as unknown as typeof fetch,
  });

  const defaults = await service.getSettings();
  assert.equal(defaults.phase1IntervalMinutes, 5);
  assert.equal(defaults.phase1DurationMinutes, 30);
  assert.equal(defaults.phase2IntervalMinutes, 15);
  assert.equal(defaults.approvalPolicy, 'automatic');

  await service.createLocalDeposit({
    userId: 1,
    depositId: 1004,
    depositNumber: '#1004',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 50000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 50000,
    txId: 'TX-1004',
  });

  // Step minute by minute across 62 minutes
  for (let m = 1; m <= 62; m++) {
    advanceMinutes(1);
    if (m === 60) {
      upstreamStatus = 'approved';
    }
    await service.runScheduledMonitoringTick();
  }

  // Expected check minutes:
  // Phase 1 (every 5 min while elapsed < 30): 5, 10, 15, 20, 25, 30 (at m=30, elapsed=30 >= 30 so next jumps +15m!)
  // Phase 2 (every 15 min from m=30): 45, 60 (where it approves!)
  assert.deepEqual(checkMinutes, [5, 10, 15, 20, 25, 30, 45, 60]);
  assert.equal(apiCalls, 8);
  assert.equal(db.deposits.get(1004)!.status, 'approved');
  assert.equal(db.deposits.get(1004)!.credited, true);
  assert.equal(db.deposits.get(1004)!.next_retry_at, null);
  assert.equal(db.users.get(1)!.balance_syp, 60_000);
});

test('4. Updating schedule settings in control panel immediately reschedules open deposits', async () => {
  const startTime = new Date('2026-12-17T10:00:00.000Z');
  const checkMinutes: number[] = [];

  const {db, service, advanceMinutes, getNow} = createHarness({
    startTime,
    fetchFn: (async () => {
      checkMinutes.push(
        Math.round((getNow().getTime() - startTime.getTime()) / 60_000),
      );
      return jsonResponse(200, {
        deposit: {depositId: 1005, status: 'pending', amount: 30000, currency: 'SYP'},
      });
    }) as unknown as typeof fetch,
  });

  await service.createLocalDeposit({
    userId: 1,
    depositId: 1005,
    depositNumber: '#1005',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 30000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 30000,
    txId: 'TX-1005',
  });

  // Initially next check is +5m
  assert.equal(
    new Date(String(db.deposits.get(1005)!.next_retry_at)).getTime(),
    startTime.getTime() + 5 * 60_000,
  );

  // Admin changes schedule: every 2 min for 6 min, then every 10 min
  await service.updateSettings({
    phase1IntervalMinutes: 2,
    phase1DurationMinutes: 6,
    phase2IntervalMinutes: 10,
  });

  // Open deposit immediately rescheduled to +2m instead of +5m
  assert.equal(
    new Date(String(db.deposits.get(1005)!.next_retry_at)).getTime(),
    startTime.getTime() + 2 * 60_000,
  );

  for (let m = 1; m <= 17; m++) {
    advanceMinutes(1);
    await service.runScheduledMonitoringTick();
  }

  // At 2, 4, 6 (elapsed=6 >= 6 -> next +10m = 16)
  assert.deepEqual(checkMinutes, [2, 4, 6, 16]);
});

test('5. maxVerificationMinutes cutoff stops auto-checking cleanly and never auto-rejects on timeout', async () => {
  const {db, service, advanceMinutes} = createHarness({
    fetchFn: (async () => {
      throw new DOMException(
        'The operation was aborted due to timeout',
        'TimeoutError',
      );
    }) as unknown as typeof fetch,
  });

  await service.updateSettings({
    autoRetryEnabled: true,
    phase1IntervalMinutes: 3,
    phase1DurationMinutes: 6,
    phase2IntervalMinutes: 5,
    maxVerificationMinutes: 6,
  });

  await service.createLocalDeposit({
    userId: 1,
    depositId: 1006,
    depositNumber: '#1006',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 10000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 10000,
    txId: 'TX-1006',
  });

  // At 3 min: attempt 1 -> schedules next check at 6m (Wait: at elapsed=3 < 6, +3m -> 6m)
  advanceMinutes(3);
  await service.runScheduledMonitoringTick();
  assert.equal(db.deposits.get(1006)!.verification_attempts, 1);
  assert.ok(db.deposits.get(1006)!.next_retry_at);

  // At 6 min: elapsed >= maxVerificationMinutes (6) -> stops cleanly without auto-rejecting
  advanceMinutes(3);
  await service.runScheduledMonitoringTick();
  assert.equal(db.deposits.get(1006)!.verification_attempts, 2);
  assert.equal(db.deposits.get(1006)!.next_retry_at, null);
  assert.equal(db.deposits.get(1006)!.status, 'verification_failed');
  assert.notEqual(db.deposits.get(1006)!.status, 'rejected');
  assert.equal(db.deposits.get(1006)!.needs_attention, true);

  const logs = await service.getDepositAuditLogs(1006);
  assert.ok(logs.some((l) => l.eventType === 'retry_exhausted'));

  // Further ticks do not run infinite retries
  advanceMinutes(60);
  const extraTick = await service.runScheduledMonitoringTick();
  assert.equal(extraTick.retriedDepositIds.length, 0);
  assert.equal(db.deposits.get(1006)!.verification_attempts, 2);
});

test('6. Rejected via API marks rejected and never credits', async () => {
  const {db, service} = createHarness({
    fetchFn: (async () =>
      jsonResponse(200, {
        deposit: {
          depositId: 1007,
          status: 'rejected',
          amount: 20000,
          currency: 'SYP',
        },
        message: 'تحويل غير مكتمل',
      })) as unknown as typeof fetch,
  });

  await service.createLocalDeposit({
    userId: 1,
    depositId: 1007,
    depositNumber: '#1007',
    methodId: 'sham-syp',
    methodName: 'شام كاش',
    currency: 'SYP',
    amount: 20000,
    feesEnabled: false,
    feePercent: 0,
    rate: null,
    netAmount: 20000,
    txId: 'TX-1007',
  });

  const res = await service.verifyDepositViaApi(1007, {trigger: 'scheduled_retry'});
  assert.equal(res.upstreamStatus, 'rejected');
  assert.equal(res.deposit.status, 'rejected');
  assert.equal(res.deposit.credited, false);
  assert.equal(res.deposit.nextRetryAt, null);
  assert.equal(res.deposit.rejectionReason, 'تحويل غير مكتمل');
  assert.equal(db.users.get(1)!.balance_syp, 10_000);
});

test('7. Admin Approve without prior confirmation runs live API verification before crediting', async () => {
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

test('8. Admin Approve Override requires permission + mandatory justification and logs audit', async () => {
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

test('9. Race condition / concurrency between scheduled & manual API Verify never double-credits & rejects duplicate final ops', async () => {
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

  const [schedRes, manualRes] = await Promise.all([
    service.verifyDepositViaApi(1013, {trigger: 'scheduled_retry'}),
    service.verifyDepositViaApi(1013, {trigger: 'admin_manual'}),
  ]);

  assert.equal(db.users.get(1)!.balance_syp, 35_000);
  assert.equal(db.transactions.length, 1);
  assert.ok(schedRes.deposit.credited);
  assert.ok(manualRes.deposit.credited);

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

test('10. Amount mismatch in API response triggers verification_failed and never credits', async () => {
  const {db, service} = createHarness({
    fetchFn: (async () =>
      jsonResponse(200, {
        deposit: {depositId: 1016, status: 'approved', amount: 50000, currency: 'SYP'},
      })) as unknown as typeof fetch,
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

  const res = await service.verifyDepositViaApi(1016, {trigger: 'admin_manual'});
  assert.equal(res.upstreamStatus, 'mismatch');
  assert.equal(res.deposit.status, 'verification_failed');
  assert.equal(res.deposit.needsAttention, true);
  assert.equal(res.deposit.nextRetryAt, null);
  assert.equal(db.users.get(1)!.balance_syp, 10_000);
});

test('11. Currency & Exchange Rate Rules: SYP exact, USD uses USD rate, USDT ignores USD rate', () => {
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

test('12. Settings normalization and computeNextApiCheckAt edge cases', () => {
  const defaults = normalizeDepositVerificationSettings(null);
  assert.equal(defaults.phase1IntervalMinutes, 5);
  assert.equal(defaults.phase1DurationMinutes, 30);
  assert.equal(defaults.phase2IntervalMinutes, 15);
  assert.equal(defaults.maxVerificationMinutes, 1440);
  assert.equal(defaults.autoRetryEnabled, true);

  const created = new Date('2026-12-17T10:00:00.000Z');
  // Elapsed 29m < 30m -> Phase 1 (5m)
  const nextP1 = computeNextApiCheckAt({
    createdAt: created,
    now: new Date(created.getTime() + 29 * 60_000),
    settings: defaults,
  });
  assert.equal(nextP1?.getTime(), created.getTime() + 34 * 60_000);

  // Elapsed 30m >= 30m -> Phase 2 (15m)
  const nextP2 = computeNextApiCheckAt({
    createdAt: created,
    now: new Date(created.getTime() + 30 * 60_000),
    settings: defaults,
  });
  assert.equal(nextP2?.getTime(), created.getTime() + 45 * 60_000);

  // Disabled autoRetry -> null
  const disabledNext = computeNextApiCheckAt({
    createdAt: created,
    now: created,
    settings: {...defaults, autoRetryEnabled: false},
  });
  assert.equal(disabledNext, null);

  // maxVerificationMinutes = 0 -> unlimited
  const unlimitedNext = computeNextApiCheckAt({
    createdAt: created,
    now: new Date(created.getTime() + 10_000 * 60_000),
    settings: {...defaults, maxVerificationMinutes: 0},
  });
  assert.equal(unlimitedNext?.getTime(), created.getTime() + 10_015 * 60_000);
});

test('13. Audit details sanitizer redacts API keys and tokens', () => {
  const clean = sanitizeAuditDetails({
    apiKey: 'sc_live_secret_123',
    headers: {
      'X-Api-Key': 'secret_header',
      Authorization: 'Bearer jwt_token',
      Accept: 'application/json',
    },
    depositId: 1001,
  });

  assert.equal(clean.apiKey, '[REDACTED]');
  const headers = clean.headers as Record<string, unknown>;
  assert.equal(headers['X-Api-Key'], '[REDACTED]');
  assert.equal(headers.Authorization, '[REDACTED]');
  assert.equal(headers.Accept, 'application/json');
  assert.equal(clean.depositId, 1001);
});

test('14. Missing depositId, amount, or currency in API verification fails closed as mismatch', async () => {
  const scenarios: Array<Record<string, unknown>> = [
    {status: 'approved', amount: 15000, currency: 'SYP'}, // missing depositId
    {depositId: 1017, status: 'approved', currency: 'SYP'}, // missing amount
    {depositId: 1018, status: 'approved', amount: 15000}, // missing currency
  ];

  for (let i = 0; i < scenarios.length; i++) {
    const depId = 1017 + i;
    const payloadDeposit = scenarios[i];
    if (payloadDeposit.depositId !== undefined) {
      payloadDeposit.depositId = depId;
    }
    const {db, service} = createHarness({
      fetchFn: (async () =>
        jsonResponse(200, {deposit: payloadDeposit})) as unknown as typeof fetch,
    });

    await service.updateSettings({approvalPolicy: 'automatic'});
    await service.createLocalDeposit({
      userId: 1,
      depositId: depId,
      depositNumber: `#${depId}`,
      methodId: 'sham-syp',
      methodName: 'شام كاش',
      currency: 'SYP',
      amount: 15000,
      feesEnabled: false,
      feePercent: 0,
      rate: null,
      netAmount: 15000,
      txId: `TX-${depId}`,
    });

    const res = await service.verifyDepositViaApi(depId, {trigger: 'admin_manual'});
    assert.equal(res.upstreamStatus, 'mismatch');
    assert.equal(res.deposit.status, 'verification_failed');
    assert.equal(res.deposit.credited, false);
    assert.equal(db.users.get(1)!.balance_syp, 10_000);
  }
});
