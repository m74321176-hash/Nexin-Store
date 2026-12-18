import crypto from 'node:crypto';
import type {PoolClient} from 'pg';
import {roundSypAmount} from '../format.ts';
import {
  recordTypedNotification,
  resetLowBalanceFlagIfAboveThreshold,
  type PendingFcmDispatch,
} from './fcm.ts';

export type DepositApprovalPolicy = 'manual' | 'hybrid' | 'automatic';

export type DepositLifecycleStatus =
  | 'pending'
  | 'processing'
  | 'awaiting_verification'
  | 'verified'
  | 'awaiting_admin_approval'
  | 'approved'
  | 'rejected'
  | 'verification_failed';

export type DepositWebhookStatus =
  | 'not_received'
  | 'received_approved'
  | 'received_rejected'
  | 'received_pending'
  | 'invalid_signature'
  | 'amount_mismatch'
  | 'conflict';

export type DepositApiVerificationStatus =
  | 'not_checked'
  | 'pending'
  | 'processing'
  | 'approved'
  | 'rejected'
  | 'not_found'
  | 'failed'
  | 'timeout'
  | 'mismatch'
  | 'conflict';

export type DepositExternalStatus =
  | 'pending'
  | 'processing'
  | 'verified'
  | 'rejected'
  | 'failed'
  | 'conflict';

export type DepositAdminReviewStatus =
  | 'not_required'
  | 'pending_review'
  | 'approved'
  | 'rejected'
  | 'override_approved';

export type DepositFinancialStatus =
  | 'uncredited'
  | 'credited'
  | 'rejected_no_credit';

export type DepositPermissionKey =
  | 'deposit.verify'
  | 'deposit.approve'
  | 'deposit.reject'
  | 'deposit.override'
  | 'deposit.settings'
  | 'deposit.financial_correction';

export interface DepositAdminPermissions {
  canVerify: boolean;
  canApprove: boolean;
  canReject: boolean;
  canOverride: boolean;
  canManageSettings: boolean;
  canFinancialCorrection: boolean;
}

export interface DepositVerificationSettings {
  approvalPolicy: DepositApprovalPolicy;
  webhookTimeoutMinutes: number;
  autoRetryEnabled: boolean;
  retryDelaysMinutes: number[];
  usdExchangeRate: number | null;
  apiTimeoutMs: number;
  adminPermissions: DepositAdminPermissions;
  updatedAt?: string | null;
}

export const DEPOSIT_VERIFICATION_SETTING_KEY = 'deposit_verification_settings';

export const DEFAULT_DEPOSIT_ADMIN_PERMISSIONS: DepositAdminPermissions = {
  canVerify: true,
  canApprove: true,
  canReject: true,
  canOverride: true,
  canManageSettings: true,
  canFinancialCorrection: true,
};

export const DEFAULT_DEPOSIT_VERIFICATION_SETTINGS: DepositVerificationSettings = {
  approvalPolicy: 'automatic',
  webhookTimeoutMinutes: 2,
  autoRetryEnabled: true,
  retryDelaysMinutes: [2, 5, 15, 30],
  usdExchangeRate: null,
  apiTimeoutMs: 15_000,
  adminPermissions: {...DEFAULT_DEPOSIT_ADMIN_PERMISSIONS},
  updatedAt: null,
};

export interface QueryableClient {
  query: (
    text: string,
    params?: unknown[],
  ) => Promise<{rows: Record<string, unknown>[]; rowCount?: number | null}>;
}

export interface DepositServiceDeps {
  query: (
    text: string,
    params?: unknown[],
  ) => Promise<{rows: Record<string, unknown>[]; rowCount?: number | null}>;
  withTransaction: <T>(fn: (client: QueryableClient) => Promise<T>) => Promise<T>;
  getScConfig: () => {baseUrl: string; apiKey: string};
  getWebhookSecret: () => string;
  fetchFn?: typeof fetch;
  now?: () => Date;
  onFcmDispatch?: (dispatch: PendingFcmDispatch) => void;
}

export interface DepositActor {
  userId?: number | null;
  email?: string | null;
}

export class DepositOperationError extends Error {
  statusCode: number;
  code: string;
  constructor(statusCode: number, message: string, code = 'DEPOSIT_ERROR') {
    super(message);
    this.name = 'DepositOperationError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function generateLocalDepositOrderNumber(): string {
  const ts = Date.now().toString().slice(-6);
  const rand = crypto.randomInt(1000, 9999);
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `NSD-${ts}${rand}-${suffix}`;
}

export function normalizeDepositVerificationSettings(
  raw: unknown,
): DepositVerificationSettings {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_DEPOSIT_VERIFICATION_SETTINGS,
      retryDelaysMinutes: [...DEFAULT_DEPOSIT_VERIFICATION_SETTINGS.retryDelaysMinutes],
      adminPermissions: {...DEFAULT_DEPOSIT_ADMIN_PERMISSIONS},
    };
  }
  const obj = raw as Record<string, unknown>;
  const policy: DepositApprovalPolicy =
    obj.approvalPolicy === 'automatic' ||
    obj.approvalPolicy === 'hybrid' ||
    obj.approvalPolicy === 'manual'
      ? obj.approvalPolicy
      : 'automatic';

  const rawTimeout = Number(obj.webhookTimeoutMinutes ?? 2);
  const webhookTimeoutMinutes =
    Number.isFinite(rawTimeout) && rawTimeout >= 1 && rawTimeout <= 1440
      ? Math.round(rawTimeout)
      : 2;

  const autoRetryEnabled =
    typeof obj.autoRetryEnabled === 'boolean' ? obj.autoRetryEnabled : true;

  const rawDelays = Array.isArray(obj.retryDelaysMinutes)
    ? obj.retryDelaysMinutes
    : DEFAULT_DEPOSIT_VERIFICATION_SETTINGS.retryDelaysMinutes;
  const retryDelaysMinutes = rawDelays
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v >= 1 && v <= 10080)
    .map((v) => Math.round(v))
    .slice(0, 10);
  const finalDelays =
    retryDelaysMinutes.length > 0
      ? retryDelaysMinutes
      : [...DEFAULT_DEPOSIT_VERIFICATION_SETTINGS.retryDelaysMinutes];

  const rawUsdRate =
    obj.usdExchangeRate === null ||
    obj.usdExchangeRate === undefined ||
    obj.usdExchangeRate === ''
      ? null
      : Number(obj.usdExchangeRate);
  const usdExchangeRate =
    rawUsdRate !== null && Number.isFinite(rawUsdRate) && rawUsdRate > 0
      ? roundSypAmount(rawUsdRate, 6)
      : null;

  const rawApiTimeout = Number(obj.apiTimeoutMs ?? 15_000);
  const apiTimeoutMs =
    Number.isFinite(rawApiTimeout) && rawApiTimeout >= 1000 && rawApiTimeout <= 60_000
      ? Math.round(rawApiTimeout)
      : 15_000;

  const rawPerms =
    obj.adminPermissions && typeof obj.adminPermissions === 'object'
      ? (obj.adminPermissions as Record<string, unknown>)
      : {};

  const adminPermissions: DepositAdminPermissions = {
    canVerify:
      typeof rawPerms.canVerify === 'boolean' ? rawPerms.canVerify : true,
    canApprove:
      typeof rawPerms.canApprove === 'boolean' ? rawPerms.canApprove : true,
    canReject:
      typeof rawPerms.canReject === 'boolean' ? rawPerms.canReject : true,
    canOverride:
      typeof rawPerms.canOverride === 'boolean' ? rawPerms.canOverride : true,
    canManageSettings:
      typeof rawPerms.canManageSettings === 'boolean'
        ? rawPerms.canManageSettings
        : true,
    canFinancialCorrection:
      typeof rawPerms.canFinancialCorrection === 'boolean'
        ? rawPerms.canFinancialCorrection
        : true,
  };

  return {
    approvalPolicy: policy,
    webhookTimeoutMinutes,
    autoRetryEnabled,
    retryDelaysMinutes: finalDelays,
    usdExchangeRate,
    apiTimeoutMs,
    adminPermissions,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : null,
  };
}

export function hasDepositPermission(
  settings: DepositVerificationSettings,
  permission: DepositPermissionKey,
): boolean {
  const p = settings.adminPermissions;
  switch (permission) {
    case 'deposit.verify':
      return p.canVerify;
    case 'deposit.approve':
      return p.canApprove;
    case 'deposit.reject':
      return p.canReject;
    case 'deposit.override':
      return p.canOverride;
    case 'deposit.settings':
      return p.canManageSettings;
    case 'deposit.financial_correction':
      return p.canFinancialCorrection;
  }
}

export function computeDepositCurrencyAmounts(params: {
  amount: number;
  currency: string;
  upstreamRate: number | null;
  settingsUsdExchangeRate: number | null;
  methodCachedRate?: number | null;
}): {
  originalAmount: number;
  originalCurrency: string;
  addedBalance: number;
  addedCurrency: string;
  appliedExchangeRate: number | null;
  creditAmountSyp: number;
} {
  const originalAmount = roundSypAmount(params.amount, 10);
  const originalCurrency = String(params.currency || 'SYP')
    .trim()
    .toUpperCase();

  if (!Number.isFinite(originalAmount) || originalAmount <= 0) {
    throw new DepositOperationError(400, 'قيمة الإيداع غير صالحة', 'INVALID_AMOUNT');
  }

  // SYP: exact amount, no conversion, no rounding, no exchange rate
  if (originalCurrency === 'SYP') {
    return {
      originalAmount,
      originalCurrency: 'SYP',
      addedBalance: originalAmount,
      addedCurrency: 'SYP',
      appliedExchangeRate: null,
      creditAmountSyp: originalAmount,
    };
  }

  // USD: convert using configured USD deposit rate, falling back to SC-STORE method/deposit rate
  if (originalCurrency === 'USD') {
    const effectiveUsdRate =
      params.settingsUsdExchangeRate !== null &&
      Number.isFinite(params.settingsUsdExchangeRate) &&
      params.settingsUsdExchangeRate > 0
        ? params.settingsUsdExchangeRate
        : params.upstreamRate !== null &&
            Number.isFinite(params.upstreamRate) &&
            params.upstreamRate > 0
          ? params.upstreamRate
          : params.methodCachedRate !== undefined &&
              params.methodCachedRate !== null &&
              Number.isFinite(params.methodCachedRate) &&
              params.methodCachedRate > 0
            ? params.methodCachedRate
            : null;

    if (!effectiveUsdRate || effectiveUsdRate <= 0) {
      throw new DepositOperationError(
        400,
        'سعر صرف إيداعات الدولار غير محدد. يرجى ضبط سعر الصرف أو التأكد من طريقة الدفع.',
        'MISSING_USD_RATE',
      );
    }

    const converted = roundSypAmount(originalAmount * effectiveUsdRate, 10);
    return {
      originalAmount,
      originalCurrency: 'USD',
      addedBalance: converted,
      addedCurrency: 'SYP',
      appliedExchangeRate: effectiveUsdRate,
      creditAmountSyp: converted,
    };
  }

  // USDT and other currencies: do NOT apply USD exchange rate automatically.
  // Preserve existing SC-STORE method rate behavior if provided; otherwise keep original currency/amount.
  const methodRate =
    params.upstreamRate !== null &&
    Number.isFinite(params.upstreamRate) &&
    params.upstreamRate > 0
      ? params.upstreamRate
      : params.methodCachedRate !== undefined &&
          params.methodCachedRate !== null &&
          Number.isFinite(params.methodCachedRate) &&
          params.methodCachedRate > 0
        ? params.methodCachedRate
        : null;

  if (methodRate && methodRate > 0) {
    const converted = roundSypAmount(originalAmount * methodRate, 10);
    return {
      originalAmount,
      originalCurrency,
      addedBalance: converted,
      addedCurrency: 'SYP',
      appliedExchangeRate: methodRate,
      creditAmountSyp: converted,
    };
  }

  return {
    originalAmount,
    originalCurrency,
    addedBalance: originalAmount,
    addedCurrency: originalCurrency,
    appliedExchangeRate: null,
    creditAmountSyp: originalAmount,
  };
}

const SENSITIVE_KEY_PATTERN =
  /secret|api[_-]?key|token|password|authorization|signature|cookie|private[_-]?key/i;

export function sanitizeAuditDetails(
  input: unknown,
  depth = 0,
): Record<string, unknown> {
  if (depth > 4) return {truncated: true};
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return input === undefined || input === null ? {} : {value: String(input)};
  }
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = '[REDACTED]';
      continue;
    }
    if (val === null || val === undefined) {
      out[key] = null;
    } else if (typeof val === 'string') {
      out[key] = val.length > 500 ? `${val.slice(0, 500)}…` : val;
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      out[key] = val;
    } else if (Array.isArray(val)) {
      out[key] = val.slice(0, 20).map((item) =>
        typeof item === 'object' && item !== null
          ? sanitizeAuditDetails(item, depth + 1)
          : item,
      );
    } else if (typeof val === 'object') {
      out[key] = sanitizeAuditDetails(val, depth + 1);
    }
  }
  return out;
}

export function verifyWebhookHmacSignature(params: {
  rawBody: Buffer;
  signatureHeader: string;
  secret: string;
}): boolean {
  const secret = params.secret.trim();
  const sig = params.signatureHeader.trim();
  if (!secret || !sig || !params.rawBody || params.rawBody.length === 0) {
    return false;
  }

  const normalizedHex = sig.replace(/^sha256=/i, '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedHex)) {
    return false;
  }

  const providedDigest = Buffer.from(normalizedHex, 'hex');
  const expectedDigest = crypto
    .createHmac('sha256', secret)
    .update(params.rawBody)
    .digest();

  if (providedDigest.length !== expectedDigest.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

export function normalizeUpstreamDepositResult(rawStatus: unknown):
  | 'approved'
  | 'rejected'
  | 'pending'
  | 'processing'
  | 'not_found'
  | 'unknown' {
  const val = typeof rawStatus === 'string' ? rawStatus.trim().toLowerCase() : '';
  if (val === 'approved' || val === 'completed' || val === 'success') {
    return 'approved';
  }
  if (
    val === 'rejected' ||
    val === 'unapproved' ||
    val === 'declined' ||
    val === 'cancelled' ||
    val === 'canceled' ||
    val === 'failed'
  ) {
    return 'rejected';
  }
  if (val === 'processing' || val === 'in_progress') {
    return 'processing';
  }
  if (val === 'pending' || val === 'waiting') {
    return 'pending';
  }
  if (val === 'error_not_found' || val === 'not_found') {
    return 'not_found';
  }
  return 'unknown';
}

export function normalizeLifecycleStatus(raw: unknown): DepositLifecycleStatus {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  switch (val) {
    case 'pending':
    case 'processing':
    case 'awaiting_verification':
    case 'verified':
    case 'awaiting_admin_approval':
    case 'approved':
    case 'rejected':
    case 'verification_failed':
      return val;
    case 'unapproved':
    case 'error_not_found':
      return 'rejected';
    default:
      return 'pending';
  }
}

export function mapHybridDepositRow(row: Record<string, unknown>) {
  const id = Number(row.id);
  const depositId = Number(row.deposit_id);
  const originalAmount = Number(row.original_amount ?? row.amount ?? 0);
  const originalCurrency = String(
    row.original_currency ?? row.currency ?? 'SYP',
  ).toUpperCase();
  const creditAmountSyp = Number(row.credit_amount_syp ?? 0);
  const addedBalance = Number(row.added_balance ?? creditAmountSyp);
  const addedCurrency = String(row.added_currency ?? 'SYP').toUpperCase();
  const appliedExchangeRate =
    row.applied_exchange_rate !== null && row.applied_exchange_rate !== undefined
      ? Number(row.applied_exchange_rate)
      : row.rate !== null && row.rate !== undefined
        ? Number(row.rate)
        : null;

  return {
    id,
    localOrderNumber:
      typeof row.local_order_number === 'string' &&
      row.local_order_number.trim().length > 0
        ? row.local_order_number.trim()
        : `NSD-${String(id).padStart(6, '0')}`,
    depositId,
    depositNumber: String(row.deposit_number ?? `#${depositId}`),
    methodId: String(row.method_id ?? ''),
    methodName: String(row.method_name ?? ''),
    currency: originalCurrency,
    amount: originalAmount,
    originalAmount,
    originalCurrency,
    creditAmountSyp,
    addedBalance,
    addedCurrency,
    appliedExchangeRate,
    feesEnabled: Boolean(row.fees_enabled),
    feePercent: Number(row.fee_percent ?? 0),
    rate: row.rate !== null && row.rate !== undefined ? Number(row.rate) : null,
    netAmount: Number(row.net_amount ?? originalAmount),
    txId: String(row.tx_id ?? ''),
    status: normalizeLifecycleStatus(row.status),
    statusMessage: String(row.status_message ?? ''),
    webhookStatus: String(
      row.webhook_status ?? 'not_received',
    ) as DepositWebhookStatus,
    webhookReceivedAt: row.webhook_received_at
      ? new Date(String(row.webhook_received_at)).toISOString()
      : null,
    webhookEventId:
      typeof row.webhook_event_id === 'string' ? row.webhook_event_id : null,
    apiVerificationStatus: String(
      row.api_verification_status ?? 'not_checked',
    ) as DepositApiVerificationStatus,
    apiVerifiedAt: row.api_verified_at
      ? new Date(String(row.api_verified_at)).toISOString()
      : null,
    apiLastError: String(row.api_last_error ?? ''),
    externalStatus: String(
      row.external_status ?? 'pending',
    ) as DepositExternalStatus,
    adminReviewStatus: String(
      row.admin_review_status ?? 'pending_review',
    ) as DepositAdminReviewStatus,
    financialStatus: String(
      row.financial_status ?? (row.credited ? 'credited' : 'uncredited'),
    ) as DepositFinancialStatus,
    verificationAttempts: Number(row.verification_attempts ?? 0),
    nextRetryAt: row.next_retry_at
      ? new Date(String(row.next_retry_at)).toISOString()
      : null,
    webhookDeadlineAt: row.webhook_deadline_at
      ? new Date(String(row.webhook_deadline_at)).toISOString()
      : null,
    needsAttention: Boolean(row.needs_attention),
    conflictReason: String(row.conflict_reason ?? ''),
    reviewedByUserId:
      row.reviewed_by_user_id !== null && row.reviewed_by_user_id !== undefined
        ? Number(row.reviewed_by_user_id)
        : null,
    reviewedByEmail:
      typeof row.reviewed_by_email === 'string' ? row.reviewed_by_email : null,
    reviewedAt: row.reviewed_at
      ? new Date(String(row.reviewed_at)).toISOString()
      : null,
    rejectionReason: String(row.rejection_reason ?? ''),
    overrideJustification: String(row.override_justification ?? ''),
    isAdminOverride: Boolean(row.is_admin_override),
    credited: Boolean(row.credited),
    creditedAt: row.credited_at
      ? new Date(String(row.credited_at)).toISOString()
      : null,
    lastCheckedAt: row.last_checked_at
      ? new Date(String(row.last_checked_at)).toISOString()
      : null,
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: row.updated_at
      ? new Date(String(row.updated_at)).toISOString()
      : new Date(String(row.created_at)).toISOString(),
  };
}

export function mapHybridAdminDepositRow(row: Record<string, unknown>) {
  return {
    ...mapHybridDepositRow(row),
    userId: Number(row.user_id),
    username: String(row.username ?? ''),
    userEmail: String(row.user_email ?? ''),
    userBalanceSyp: Number(row.user_balance_syp ?? 0),
  };
}

export function mapAuditLogRow(row: Record<string, unknown>) {
  return {
    id: Number(row.id),
    depositLocalId:
      row.deposit_local_id !== null && row.deposit_local_id !== undefined
        ? Number(row.deposit_local_id)
        : null,
    depositId:
      row.deposit_id !== null && row.deposit_id !== undefined
        ? Number(row.deposit_id)
        : null,
    eventType: String(row.event_type ?? ''),
    actorType: String(row.actor_type ?? 'system'),
    actorId:
      row.actor_id !== null && row.actor_id !== undefined
        ? Number(row.actor_id)
        : null,
    actorEmail: typeof row.actor_email === 'string' ? row.actor_email : null,
    summary: String(row.summary ?? ''),
    details:
      row.details && typeof row.details === 'object'
        ? (row.details as Record<string, unknown>)
        : {},
    createdAt: new Date(String(row.created_at)).toISOString(),
  };
}

export class DepositVerificationService {
  private readonly deps: DepositServiceDeps;
  private readonly depositLocks = new Map<number, Promise<unknown>>();
  private cachedSettings: DepositVerificationSettings | null = null;

  constructor(deps: DepositServiceDeps) {
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  private getFetch(): typeof fetch {
    return this.deps.fetchFn ?? fetch;
  }

  private async withDepositLock<T>(
    depositId: number,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = this.depositLocks.get(depositId) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(() => fn());
    const marker = run.catch(() => undefined);
    this.depositLocks.set(depositId, marker);
    try {
      return await run;
    } finally {
      if (this.depositLocks.get(depositId) === marker) {
        this.depositLocks.delete(depositId);
      }
    }
  }

  async getSettings(
    client?: QueryableClient,
  ): Promise<DepositVerificationSettings> {
    if (!client && this.cachedSettings) {
      return this.cachedSettings;
    }
    try {
      const target = client ?? this.deps;
      const res = await target.query(
        `SELECT value, updated_at FROM app_settings WHERE key = $1 LIMIT 1`,
        [DEPOSIT_VERIFICATION_SETTING_KEY],
      );
      if (res.rows.length > 0) {
        const parsed = JSON.parse(String(res.rows[0].value)) as Record<
          string,
          unknown
        >;
        const normalized = normalizeDepositVerificationSettings({
          ...parsed,
          updatedAt: res.rows[0].updated_at
            ? new Date(String(res.rows[0].updated_at)).toISOString()
            : parsed?.updatedAt ?? null,
        });
        if (!client) this.cachedSettings = normalized;
        return normalized;
      }
    } catch {
      // Fallback to default settings if DB is unreachable or not seeded
    }
    const fallback = normalizeDepositVerificationSettings(null);
    if (!client) this.cachedSettings = fallback;
    return fallback;
  }

  async updateSettings(
    input: Partial<DepositVerificationSettings>,
    actor?: DepositActor,
  ): Promise<DepositVerificationSettings> {
    const current = await this.getSettings();
    if (!hasDepositPermission(current, 'deposit.settings')) {
      throw new DepositOperationError(
        403,
        'ليس لديك صلاحية تعديل إعدادات التحقق من الإيداعات.',
        'PERMISSION_DENIED',
      );
    }
    const merged = normalizeDepositVerificationSettings({
      ...current,
      ...input,
      adminPermissions: {
        ...current.adminPermissions,
        ...(input.adminPermissions ?? {}),
      },
      updatedAt: this.now().toISOString(),
    });

    await this.deps.query(
      `
      INSERT INTO app_settings (key, value, updated_at)
      VALUES ($1, $2, $3)
      ON CONFLICT (key) DO UPDATE SET
        value = EXCLUDED.value,
        updated_at = EXCLUDED.updated_at
      `,
      [DEPOSIT_VERIFICATION_SETTING_KEY, JSON.stringify(merged), this.now()],
    );
    this.cachedSettings = merged;

    await this.appendAuditLog(this.deps, {
      depositLocalId: null,
      depositId: null,
      eventType: 'deposit_settings_updated',
      actorType: 'admin',
      actorId: actor?.userId ?? null,
      actorEmail: actor?.email ?? null,
      summary: `تحديث سياسة الإيداعات إلى (${merged.approvalPolicy})`,
      details: {
        approvalPolicy: merged.approvalPolicy,
        webhookTimeoutMinutes: merged.webhookTimeoutMinutes,
        autoRetryEnabled: merged.autoRetryEnabled,
        retryDelaysMinutes: merged.retryDelaysMinutes,
        usdExchangeRate: merged.usdExchangeRate,
      },
    }).catch(() => {});

    return merged;
  }

  async appendAuditLog(
    db: QueryableClient,
    entry: {
      depositLocalId: number | null;
      depositId: number | null;
      eventType: string;
      actorType: 'user' | 'webhook' | 'scheduler' | 'admin' | 'system';
      actorId?: number | null;
      actorEmail?: string | null;
      summary: string;
      details?: Record<string, unknown>;
    },
  ): Promise<void> {
    const cleanDetails = sanitizeAuditDetails(entry.details ?? {});
    await db.query(
      `
      INSERT INTO deposit_audit_logs (
        deposit_local_id,
        deposit_id,
        event_type,
        actor_type,
        actor_id,
        actor_email,
        summary,
        details,
        created_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
      `,
      [
        entry.depositLocalId,
        entry.depositId,
        entry.eventType,
        entry.actorType,
        entry.actorId ?? null,
        entry.actorEmail ?? null,
        entry.summary,
        JSON.stringify(cleanDetails),
        this.now(),
      ],
    );
  }

  async getDepositAuditLogs(depositId: number) {
    const res = await this.deps.query(
      `
      SELECT *
      FROM deposit_audit_logs
      WHERE deposit_id = $1
      ORDER BY created_at ASC, id ASC
      `,
      [depositId],
    );
    return res.rows.map((row) => mapAuditLogRow(row));
  }

  async createLocalDeposit(params: {
    userId: number;
    depositId: number;
    depositNumber: string;
    methodId: string;
    methodName: string;
    currency: string;
    amount: number;
    feesEnabled: boolean;
    feePercent: number;
    rate: number | null;
    methodCachedRate?: number | null;
    netAmount: number;
    txId: string;
    upstreamMessage?: string;
    upstreamCreatedAt?: Date;
  }) {
    const settings = await this.getSettings();
    const amounts = computeDepositCurrencyAmounts({
      amount: params.amount,
      currency: params.currency,
      upstreamRate: params.rate,
      settingsUsdExchangeRate: settings.usdExchangeRate,
      methodCachedRate: params.methodCachedRate,
    });

    const localOrderNumber = generateLocalDepositOrderNumber();
    const now = this.now();
    const webhookDeadlineAt = new Date(
      now.getTime() + settings.webhookTimeoutMinutes * 60_000,
    );
    const firstRetryDelayMin = settings.retryDelaysMinutes[0] ?? 2;
    const nextRetryAt = settings.autoRetryEnabled
      ? new Date(now.getTime() + firstRetryDelayMin * 60_000)
      : null;
    const initialReviewStatus: DepositAdminReviewStatus =
      settings.approvalPolicy === 'automatic'
        ? 'not_required'
        : 'pending_review';

    const saved = await this.deps.withTransaction(async (client) => {
      const inserted = await client.query(
        `
        INSERT INTO deposits (
          deposit_id,
          deposit_number,
          local_order_number,
          user_id,
          method_id,
          method_name,
          currency,
          amount,
          credit_amount_syp,
          original_amount,
          original_currency,
          added_balance,
          added_currency,
          applied_exchange_rate,
          fees_enabled,
          fee_percent,
          rate,
          net_amount,
          tx_id,
          tx_id_normalized,
          status,
          status_message,
          webhook_status,
          api_verification_status,
          external_status,
          admin_review_status,
          financial_status,
          verification_attempts,
          next_retry_at,
          webhook_deadline_at,
          needs_attention,
          credited,
          upstream_created_at,
          created_at,
          updated_at
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9,
          $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
          'pending', $21, 'not_received', 'not_checked', 'pending',
          $22, 'uncredited', 0, $23, $24, FALSE, FALSE, $25, $26, $26
        )
        RETURNING *
        `,
        [
          params.depositId,
          params.depositNumber,
          localOrderNumber,
          params.userId,
          params.methodId,
          params.methodName,
          amounts.originalCurrency,
          amounts.originalAmount,
          amounts.creditAmountSyp,
          amounts.originalAmount,
          amounts.originalCurrency,
          amounts.addedBalance,
          amounts.addedCurrency,
          amounts.appliedExchangeRate,
          params.feesEnabled,
          params.feePercent,
          params.rate,
          params.netAmount,
          params.txId,
          params.txId.toLowerCase(),
          params.upstreamMessage ?? '',
          initialReviewStatus,
          nextRetryAt,
          webhookDeadlineAt,
          params.upstreamCreatedAt ?? now,
          now,
        ],
      );

      const row = inserted.rows[0];
      const localId = Number(row.id);

      await this.appendAuditLog(client, {
        depositLocalId: localId,
        depositId: params.depositId,
        eventType: 'deposit_created',
        actorType: 'user',
        actorId: params.userId,
        summary: `إنشاء طلب إيداع محلي ${localOrderNumber} مرتبط بمعرّف SC-STORE #${params.depositId}`,
        details: {
          localOrderNumber,
          depositId: params.depositId,
          depositNumber: params.depositNumber,
          methodId: params.methodId,
          originalAmount: amounts.originalAmount,
          originalCurrency: amounts.originalCurrency,
          addedBalance: amounts.addedBalance,
          addedCurrency: amounts.addedCurrency,
          appliedExchangeRate: amounts.appliedExchangeRate,
          approvalPolicy: settings.approvalPolicy,
        },
      });

      await client.query(
        `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`,
        [
          params.userId,
          `تم استلام طلب الإيداع ${params.depositNumber}`,
          `طلب الإيداع (${localOrderNumber}) بقيمة ${amounts.addedBalance.toLocaleString('en-US')} ${amounts.addedCurrency} بانتظار التحقق.`,
        ],
      );

      return mapHybridDepositRow(row);
    });

    return saved;
  }

  private async creditDepositAtomically(
    client: QueryableClient,
    lockedRow: Record<string, unknown>,
    params: {
      adminReviewStatus: DepositAdminReviewStatus;
      statusMessage: string;
      actorType: 'webhook' | 'scheduler' | 'admin' | 'system';
      actor?: DepositActor;
      isOverride?: boolean;
      overrideJustification?: string;
      extraSetSql?: string;
      extraParams?: unknown[];
    },
  ): Promise<{
    creditedNow: boolean;
    alreadyCredited: boolean;
    pendingDispatch: PendingFcmDispatch | null;
  }> {
    const depositId = Number(lockedRow.deposit_id);
    const localId = Number(lockedRow.id);
    const userId = Number(lockedRow.user_id);
    const depositNumber = String(lockedRow.deposit_number ?? `#${depositId}`);
    const addedBalance = roundSypAmount(
      Number(lockedRow.added_balance ?? lockedRow.credit_amount_syp ?? 0),
      10,
    );
    const addedCurrency = String(lockedRow.added_currency ?? 'SYP').toUpperCase();
    const appliedExchangeRate =
      lockedRow.applied_exchange_rate !== null &&
      lockedRow.applied_exchange_rate !== undefined
        ? Number(lockedRow.applied_exchange_rate)
        : null;

    if (Boolean(lockedRow.credited)) {
      return {
        creditedNow: false,
        alreadyCredited: true,
        pendingDispatch: null,
      };
    }

    if (!Number.isFinite(addedBalance) || addedBalance <= 0) {
      throw new DepositOperationError(
        400,
        'قيمة الرصيد المضاف غير صالحة ولا يمكن إضافتها',
        'INVALID_CREDIT_AMOUNT',
      );
    }

    const now = this.now();
    const claimRes = await client.query(
      `
      UPDATE deposits
      SET status = 'approved',
          status_message = $1,
          admin_review_status = $2,
          financial_status = 'credited',
          credited = TRUE,
          credited_at = $3,
          next_retry_at = NULL,
          needs_attention = FALSE,
          is_admin_override = COALESCE($4, is_admin_override),
          override_justification = CASE WHEN $5 <> '' THEN $5 ELSE override_justification END,
          reviewed_by_user_id = COALESCE($6, reviewed_by_user_id),
          reviewed_by_email = COALESCE($7, reviewed_by_email),
          reviewed_at = CASE WHEN $6 IS NOT NULL OR $7 IS NOT NULL THEN $3 ELSE reviewed_at END,
          updated_at = $3
      WHERE deposit_id = $8 AND credited = FALSE
      RETURNING *
      `,
      [
        params.statusMessage,
        params.adminReviewStatus,
        now,
        params.isOverride ?? null,
        params.overrideJustification ?? '',
        params.actor?.userId ?? null,
        params.actor?.email ?? null,
        depositId,
      ],
    );

    if (claimRes.rows.length !== 1) {
      return {
        creditedNow: false,
        alreadyCredited: true,
        pendingDispatch: null,
      };
    }

    const creditedUserRes = await client.query(
      `UPDATE users SET balance_syp = balance_syp + $1 WHERE id = $2 RETURNING balance_syp`,
      [addedBalance, userId],
    );
    const updatedUserBalance = roundSypAmount(
      Number(creditedUserRes.rows[0]?.balance_syp ?? 0),
      10,
    );

    await resetLowBalanceFlagIfAboveThreshold(
      client as unknown as PoolClient,
      userId,
      updatedUserBalance,
    );

    await client.query(
      `INSERT INTO transactions (user_id, amount_syp, type, note) VALUES ($1, $2, 'deposit', $3)`,
      [
        userId,
        addedBalance,
        params.isOverride
          ? `إيداع مقبول (تجاوز إداري) ${depositNumber}`
          : `إيداع مقبول ${depositNumber}`,
      ],
    );

    await this.appendAuditLog(client, {
      depositLocalId: localId,
      depositId,
      eventType: 'balance_credited',
      actorType: params.actorType,
      actorId: params.actor?.userId ?? null,
      actorEmail: params.actor?.email ?? null,
      summary: `تمت إضافة ${addedBalance.toLocaleString('en-US')} ${addedCurrency} إلى رصيد المستخدم`,
      details: {
        originalAmount: Number(lockedRow.original_amount ?? lockedRow.amount ?? 0),
        originalCurrency: String(
          lockedRow.original_currency ?? lockedRow.currency ?? 'SYP',
        ),
        addedBalance,
        addedCurrency,
        appliedExchangeRate,
        isAdminOverride: Boolean(params.isOverride),
      },
    });

    const notifTitle = `تم قبول الإيداع ${depositNumber}`;
    const notifBody = `تمت إضافة ${addedBalance.toLocaleString('en-US')} ${addedCurrency} إلى رصيدك بنجاح.`;
    const recorded = await recordTypedNotification(
      client as unknown as PoolClient,
      {
        userId,
        type: 'deposit_success',
        title: notifTitle,
        body: notifBody,
        eventKey: `deposit_success:${depositId}`,
      },
    );

    const pendingDispatch: PendingFcmDispatch | null = recorded.inserted
      ? {
          userId,
          type: 'deposit_success',
          title: notifTitle,
          body: notifBody,
          notificationId: recorded.notificationId ?? undefined,
          route: 'deposit-history',
          data: {
            depositId: String(depositId),
            depositNumber,
          },
        }
      : null;

    return {
      creditedNow: true,
      alreadyCredited: false,
      pendingDispatch,
    };
  }

  private async fetchAdminDepositJoined(
    client: QueryableClient,
    depositId: number,
  ) {
    const res = await client.query(
      `
      SELECT d.*, u.username, u.email AS user_email, u.balance_syp AS user_balance_syp
      FROM deposits d
      JOIN users u ON u.id = d.user_id
      WHERE d.deposit_id = $1
      LIMIT 1
      `,
      [depositId],
    );
    if (res.rows.length === 0) return null;
    return mapHybridAdminDepositRow(res.rows[0]);
  }

  async handleWebhook(params: {
    rawBody: Buffer;
    signatureHeader: string;
    body: unknown;
  }): Promise<{
    ok: boolean;
    statusCode: number;
    outcome: string;
    duplicate?: boolean;
    deposit?: ReturnType<typeof mapHybridAdminDepositRow> | null;
    message: string;
  }> {
    const secret = this.deps.getWebhookSecret().trim();
    if (!secret) {
      throw new DepositOperationError(
        503,
        'SC_WEBHOOK_SECRET غير مضبوط في إعدادات الخادم',
        'WEBHOOK_SECRET_NOT_CONFIGURED',
      );
    }

    const sigValid = verifyWebhookHmacSignature({
      rawBody: params.rawBody,
      signatureHeader: params.signatureHeader,
      secret,
    });

    const payloadObj =
      params.body && typeof params.body === 'object'
        ? (params.body as Record<string, unknown>)
        : {};
    const dataObj =
      payloadObj.data && typeof payloadObj.data === 'object'
        ? (payloadObj.data as Record<string, unknown>)
        : payloadObj.deposit && typeof payloadObj.deposit === 'object'
          ? (payloadObj.deposit as Record<string, unknown>)
          : {};

    const rawDepositId =
      payloadObj.deposit_id ??
      payloadObj.depositId ??
      dataObj.deposit_id ??
      dataObj.depositId ??
      dataObj.id;
    const parsedDepositId = Number(rawDepositId);
    const hasValidDepositId =
      Number.isSafeInteger(parsedDepositId) && parsedDepositId > 0;

    if (!sigValid) {
      if (hasValidDepositId) {
        await this.deps
          .query(
            `
            UPDATE deposits
            SET webhook_status = CASE WHEN credited = FALSE AND status NOT IN ('approved', 'rejected') THEN 'invalid_signature' ELSE webhook_status END,
                needs_attention = CASE WHEN credited = FALSE THEN TRUE ELSE needs_attention END,
                updated_at = $1
            WHERE deposit_id = $2
            `,
            [this.now(), parsedDepositId],
          )
          .catch(() => {});
        await this.appendAuditLog(this.deps, {
          depositLocalId: null,
          depositId: parsedDepositId,
          eventType: 'webhook_signature_failed',
          actorType: 'webhook',
          summary: 'رفض إشعار Webhook بسبب توقيع HMAC-SHA256 غير صالح',
          details: {signatureValid: false},
        }).catch(() => {});
      }
      throw new DepositOperationError(
        401,
        'توقيع Webhook غير صالح',
        'INVALID_SIGNATURE',
      );
    }

    const eventType = String(
      payloadObj.event ?? payloadObj.type ?? '',
    ).trim();
    const normalizedEventLower = eventType.toLowerCase();
    const isTestWebhook =
      payloadObj.test === true ||
      normalizedEventLower === 'test' ||
      normalizedEventLower === 'ping' ||
      normalizedEventLower === 'webhook.test' ||
      normalizedEventLower === 'webhook_test' ||
      normalizedEventLower === 'deposit.test';
    if (isTestWebhook) {
      return {
        ok: true,
        statusCode: 200,
        outcome: 'webhook_test_succeeded',
        duplicate: false,
        deposit: null,
        message:
          'تم التحقق من توقيع HMAC-SHA256 واستقبال إشعار الاختبار بنجاح.',
      };
    }

    const eventId = String(
      payloadObj.event_id ?? payloadObj.eventId ?? payloadObj.id ?? '',
    ).trim();
    if (!eventType || !eventId || !hasValidDepositId) {
      throw new DepositOperationError(
        400,
        'بيانات Webhook ناقصة: event و event_id و deposit_id مطلوبة',
        'INVALID_WEBHOOK_PAYLOAD',
      );
    }

    const rawStatus =
      payloadObj.status ??
      dataObj.status ??
      (eventType.toLowerCase().includes('approved')
        ? 'approved'
        : eventType.toLowerCase().includes('rejected')
          ? 'rejected'
          : eventType.toLowerCase().includes('processing')
            ? 'processing'
            : 'pending');
    const normalizedOutcome = normalizeUpstreamDepositResult(rawStatus);
    const webhookMessage = String(
      payloadObj.message ??
        payloadObj.reason ??
        dataObj.message ??
        dataObj.reason ??
        '',
    ).trim();

    const incomingAmountRaw = payloadObj.amount ?? dataObj.amount;
    const incomingAmount =
      incomingAmountRaw !== undefined && incomingAmountRaw !== null
        ? Number(incomingAmountRaw)
        : null;
    const incomingCurrencyRaw = payloadObj.currency ?? dataObj.currency;
    const incomingCurrency =
      typeof incomingCurrencyRaw === 'string' && incomingCurrencyRaw.trim()
        ? incomingCurrencyRaw.trim().toUpperCase()
        : null;

    const rawTimestamp =
      payloadObj.timestamp ??
      payloadObj.occurred_at ??
      payloadObj.created_at ??
      dataObj.updatedAt ??
      dataObj.updated_at;
    const eventTimestamp =
      typeof rawTimestamp === 'string' || typeof rawTimestamp === 'number'
        ? new Date(rawTimestamp)
        : null;
    const validEventTimestamp =
      eventTimestamp && !Number.isNaN(eventTimestamp.getTime())
        ? eventTimestamp
        : null;

    const payloadHash = crypto
      .createHash('sha256')
      .update(params.rawBody)
      .digest('hex');

    const result = await this.withDepositLock(parsedDepositId, async () => {
      return await this.deps.withTransaction(async (client) => {
        const settings = await this.getSettings(client);
        const now = this.now();

        const eventInsert = await client.query(
          `
          INSERT INTO deposit_webhook_events (
            event_id, deposit_id, event_type, raw_status, payload_hash, signature_valid, outcome, received_at
          )
          VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7)
          ON CONFLICT (event_id) DO NOTHING
          RETURNING event_id
          `,
          [
            eventId,
            parsedDepositId,
            eventType,
            String(rawStatus ?? ''),
            payloadHash,
            normalizedOutcome,
            now,
          ],
        );

        if (eventInsert.rows.length === 0) {
          return {
            ok: true,
            statusCode: 200,
            outcome: 'duplicate_event_ignored',
            duplicate: true,
            deposit: await this.fetchAdminDepositJoined(client, parsedDepositId),
            pendingDispatch: null as PendingFcmDispatch | null,
            message: 'تم استلام هذا الحدث مسبقاً وتجاهله بأمان (Idempotency).',
          };
        }

        const lockedRes = await client.query(
          `SELECT * FROM deposits WHERE deposit_id = $1 FOR UPDATE`,
          [parsedDepositId],
        );

        if (lockedRes.rows.length === 0) {
          return {
            ok: false,
            statusCode: 404,
            outcome: 'deposit_not_found',
            duplicate: false,
            deposit: null,
            pendingDispatch: null as PendingFcmDispatch | null,
            message: 'طلب الإيداع غير موجود محلياً.',
          };
        }

        const current = lockedRes.rows[0];
        const localId = Number(current.id);
        const sanitizedPayload = sanitizeAuditDetails(payloadObj);

        await this.appendAuditLog(client, {
          depositLocalId: localId,
          depositId: parsedDepositId,
          eventType: 'webhook_received',
          actorType: 'webhook',
          summary: `وصول إشعار Webhook (${eventType}) بحالة ${normalizedOutcome} — التوقيع صالح`,
          details: {
            eventId,
            eventType,
            rawStatus: String(rawStatus ?? ''),
            signatureValid: true,
            payload: sanitizedPayload,
          },
        });

        // Finality guard: never mutate already credited/approved or finally rejected deposits
        const currentStatus = normalizeLifecycleStatus(current.status);
        const isFinalApproved = Boolean(current.credited) && currentStatus === 'approved';
        const isFinalRejected = currentStatus === 'rejected';

        if (isFinalApproved || isFinalRejected) {
          const isConflictingLateEvent =
            (isFinalApproved && normalizedOutcome === 'rejected') ||
            (isFinalRejected && normalizedOutcome === 'approved');

          await client.query(
            `
            UPDATE deposits
            SET webhook_status = CASE WHEN webhook_status = 'not_received' THEN $1 ELSE webhook_status END,
                webhook_received_at = COALESCE(webhook_received_at, $2),
                webhook_event_id = COALESCE(webhook_event_id, $3),
                webhook_payload = COALESCE(webhook_payload, $4::jsonb),
                needs_attention = CASE WHEN $5 THEN TRUE ELSE needs_attention END,
                conflict_reason = CASE WHEN $5 AND conflict_reason = '' THEN $6 ELSE conflict_reason END,
                updated_at = $2
            WHERE deposit_id = $7
            `,
            [
              normalizedOutcome === 'approved'
                ? 'received_approved'
                : normalizedOutcome === 'rejected'
                  ? 'received_rejected'
                  : 'received_pending',
              now,
              eventId,
              JSON.stringify(sanitizedPayload),
              isConflictingLateEvent,
              isConflictingLateEvent
                ? `وصل إشعار Webhook متأخر (${normalizedOutcome}) بعد حسم الطلب نهائياً (${currentStatus})`
                : '',
              parsedDepositId,
            ],
          );

          await this.appendAuditLog(client, {
            depositLocalId: localId,
            depositId: parsedDepositId,
            eventType: isConflictingLateEvent
              ? 'webhook_late_conflict_blocked'
              : 'webhook_merged_after_final',
            actorType: 'webhook',
            summary: isConflictingLateEvent
              ? `تم حظر تغيير حالة طلب نهائي (${currentStatus}) عبر Webhook (${normalizedOutcome})`
              : `دمج إشعار Webhook (${normalizedOutcome}) مع طلب محسوم مسبقاً دون تكرار الرصيد`,
            details: {eventId, currentStatus, incomingOutcome: normalizedOutcome},
          });

          return {
            ok: true,
            statusCode: 200,
            outcome: isConflictingLateEvent
              ? 'final_state_conflict_blocked'
              : 'merged_with_final_state',
            duplicate: false,
            deposit: await this.fetchAdminDepositJoined(client, parsedDepositId),
            pendingDispatch: null as PendingFcmDispatch | null,
            message: 'الطلب محسوم نهائياً مسبقاً — لم يتم تعديل الرصيد.',
          };
        }

        // Stale timestamp guard: do not let an older terminal event overwrite a newer confirmed state
        const confirmedAt = current.api_verified_at
          ? new Date(String(current.api_verified_at))
          : current.last_upstream_timestamp
            ? new Date(String(current.last_upstream_timestamp))
            : null;
        if (
          validEventTimestamp &&
          confirmedAt &&
          validEventTimestamp.getTime() < confirmedAt.getTime() &&
          String(current.external_status) !== 'pending'
        ) {
          await this.appendAuditLog(client, {
            depositLocalId: localId,
            depositId: parsedDepositId,
            eventType: 'webhook_stale_event_ignored',
            actorType: 'webhook',
            summary: `تجاهل حدث Webhook قديم أقدم من الحالة المؤكدة حالياً`,
            details: {
              eventId,
              eventTimestamp: validEventTimestamp.toISOString(),
              confirmedAt: confirmedAt.toISOString(),
            },
          });
          return {
            ok: true,
            statusCode: 200,
            outcome: 'stale_event_ignored',
            duplicate: false,
            deposit: await this.fetchAdminDepositJoined(client, parsedDepositId),
            pendingDispatch: null as PendingFcmDispatch | null,
            message: 'تم تجاهل حدث قديم أقدم من الحالة المؤكدة حالياً.',
          };
        }

        // Amount & Currency Verification
        const expectedAmount = Number(current.original_amount ?? current.amount);
        const expectedCurrency = String(
          current.original_currency ?? current.currency ?? 'SYP',
        ).toUpperCase();
        const amountMismatch =
          incomingAmount !== null &&
          (!Number.isFinite(incomingAmount) ||
            Math.abs(incomingAmount - expectedAmount) > 0.0001);
        const currencyMismatch =
          incomingCurrency !== null && incomingCurrency !== expectedCurrency;

        if (amountMismatch || currencyMismatch) {
          const mismatchMsg = `تعارض في بيانات الإيداع عبر Webhook: المتوقع ${expectedAmount} ${expectedCurrency}، الوارد ${incomingAmount ?? '?'} ${incomingCurrency ?? '?'}`;
          await client.query(
            `
            UPDATE deposits
            SET webhook_status = 'amount_mismatch',
                webhook_received_at = $1,
                webhook_event_id = $2,
                webhook_payload = $3::jsonb,
                external_status = 'conflict',
                status = 'verification_failed',
                status_message = $4,
                conflict_reason = $4,
                needs_attention = TRUE,
                next_retry_at = NULL,
                updated_at = $1
            WHERE deposit_id = $5
            `,
            [
              now,
              eventId,
              JSON.stringify(sanitizedPayload),
              mismatchMsg,
              parsedDepositId,
            ],
          );

          await this.appendAuditLog(client, {
            depositLocalId: localId,
            depositId: parsedDepositId,
            eventType: 'webhook_amount_currency_mismatch',
            actorType: 'webhook',
            summary: mismatchMsg,
            details: {
              expectedAmount,
              expectedCurrency,
              incomingAmount,
              incomingCurrency,
            },
          });

          return {
            ok: true,
            statusCode: 200,
            outcome: 'amount_currency_mismatch',
            duplicate: false,
            deposit: await this.fetchAdminDepositJoined(client, parsedDepositId),
            pendingDispatch: null as PendingFcmDispatch | null,
            message: mismatchMsg,
          };
        }

        // Conflict detection with prior API Verification
        const priorApiStatus = String(current.api_verification_status ?? 'not_checked');
        const hasApiWebhookConflict =
          (priorApiStatus === 'approved' && normalizedOutcome === 'rejected') ||
          (priorApiStatus === 'rejected' && normalizedOutcome === 'approved');

        if (hasApiWebhookConflict) {
          const conflictMsg = `تعارض بين نتيجة API (${priorApiStatus}) ونتيجة Webhook (${normalizedOutcome}) — يتطلب مراجعة إدارية`;
          await client.query(
            `
            UPDATE deposits
            SET webhook_status = 'conflict',
                webhook_received_at = $1,
                webhook_event_id = $2,
                webhook_payload = $3::jsonb,
                external_status = 'conflict',
                status = 'verification_failed',
                status_message = $4,
                conflict_reason = $4,
                needs_attention = TRUE,
                next_retry_at = NULL,
                updated_at = $1
            WHERE deposit_id = $5
            `,
            [
              now,
              eventId,
              JSON.stringify(sanitizedPayload),
              conflictMsg,
              parsedDepositId,
            ],
          );

          await this.appendAuditLog(client, {
            depositLocalId: localId,
            depositId: parsedDepositId,
            eventType: 'verification_conflict',
            actorType: 'webhook',
            summary: conflictMsg,
            details: {priorApiStatus, webhookOutcome: normalizedOutcome, eventId},
          });

          return {
            ok: true,
            statusCode: 200,
            outcome: 'conflict_requires_review',
            duplicate: false,
            deposit: await this.fetchAdminDepositJoined(client, parsedDepositId),
            pendingDispatch: null as PendingFcmDispatch | null,
            message: conflictMsg,
          };
        }

        if (normalizedOutcome === 'approved') {
          await client.query(
            `
            UPDATE deposits
            SET webhook_status = 'received_approved',
                webhook_received_at = $1,
                webhook_event_id = $2,
                webhook_payload = $3::jsonb,
                external_status = 'verified',
                last_upstream_timestamp = COALESCE($4, last_upstream_timestamp),
                last_checked_at = $1,
                next_retry_at = NULL,
                updated_at = $1
            WHERE deposit_id = $5
            `,
            [
              now,
              eventId,
              JSON.stringify(sanitizedPayload),
              validEventTimestamp,
              parsedDepositId,
            ],
          );

          if (settings.approvalPolicy === 'automatic') {
            const creditOutcome = await this.creditDepositAtomically(
              client,
              current,
              {
                adminReviewStatus: 'not_required',
                statusMessage:
                  webhookMessage ||
                  'تم تأكيد الإيداع عبر Webhook وإضافة الرصيد تلقائياً',
                actorType: 'webhook',
              },
            );

            return {
              ok: true,
              statusCode: 200,
              outcome: creditOutcome.creditedNow
                ? 'approved_and_credited'
                : 'already_credited',
              duplicate: false,
              deposit: await this.fetchAdminDepositJoined(client, parsedDepositId),
              pendingDispatch: creditOutcome.pendingDispatch,
              message: 'تم تأكيد الإيداع عبر Webhook وإضافة الرصيد تلقائياً.',
            };
          }

          await client.query(
            `
            UPDATE deposits
            SET status = 'awaiting_admin_approval',
                admin_review_status = 'pending_review',
                status_message = $1,
                needs_attention = TRUE,
                updated_at = $2
            WHERE deposit_id = $3
            `,
            [
              webhookMessage ||
                'أكد SC - STORE نجاح الإيداع عبر Webhook — بانتظار موافقة الأدمن لإضافة الرصيد',
              now,
              parsedDepositId,
            ],
          );

          await this.appendAuditLog(client, {
            depositLocalId: localId,
            depositId: parsedDepositId,
            eventType: 'awaiting_admin_approval',
            actorType: 'webhook',
            summary: `تأكيد نجاح الإيداع عبر Webhook وتحويله لانتظار موافقة الأدمن (${settings.approvalPolicy})`,
            details: {policy: settings.approvalPolicy, eventId},
          });

          return {
            ok: true,
            statusCode: 200,
            outcome: 'verified_awaiting_admin_approval',
            duplicate: false,
            deposit: await this.fetchAdminDepositJoined(client, parsedDepositId),
            pendingDispatch: null as PendingFcmDispatch | null,
            message: 'تم تأكيد الإيداع عبر Webhook وينتظر موافقة الأدمن.',
          };
        }

        if (normalizedOutcome === 'rejected') {
          const reason =
            webhookMessage || 'تم رفض طلب الإيداع من قِبل SC - STORE عبر Webhook.';
          await client.query(
            `
            UPDATE deposits
            SET webhook_status = 'received_rejected',
                webhook_received_at = $1,
                webhook_event_id = $2,
                webhook_payload = $3::jsonb,
                external_status = 'rejected',
                status = 'rejected',
                financial_status = 'rejected_no_credit',
                status_message = $4,
                rejection_reason = CASE WHEN rejection_reason = '' THEN $4 ELSE rejection_reason END,
                last_upstream_timestamp = COALESCE($5, last_upstream_timestamp),
                last_checked_at = $1,
                next_retry_at = NULL,
                needs_attention = FALSE,
                updated_at = $1
            WHERE deposit_id = $6
            `,
            [
              now,
              eventId,
              JSON.stringify(sanitizedPayload),
              reason,
              validEventTimestamp,
              parsedDepositId,
            ],
          );

          const notifTitle = `تم رفض طلب الإيداع ${current.deposit_number}`;
          const recorded = await recordTypedNotification(
            client as unknown as PoolClient,
            {
              userId: Number(current.user_id),
              type: 'deposit_failed',
              title: notifTitle,
              body: reason,
              eventKey: `deposit_failed:${parsedDepositId}`,
            },
          );
          const pendingDispatch: PendingFcmDispatch | null = recorded.inserted
            ? {
                userId: Number(current.user_id),
                type: 'deposit_failed',
                title: notifTitle,
                body: reason,
                notificationId: recorded.notificationId ?? undefined,
                route: 'deposit-history',
                data: {
                  depositId: String(parsedDepositId),
                  depositNumber: String(current.deposit_number),
                },
              }
            : null;

          return {
            ok: true,
            statusCode: 200,
            outcome: 'rejected_by_webhook',
            duplicate: false,
            deposit: await this.fetchAdminDepositJoined(client, parsedDepositId),
            pendingDispatch,
            message: 'تم تسجيل رفض SC - STORE عبر Webhook دون إضافة رصيد.',
          };
        }

        // Non-terminal status (pending / processing)
        const nextStatus: DepositLifecycleStatus =
          normalizedOutcome === 'processing' ? 'processing' : 'pending';
        await client.query(
          `
          UPDATE deposits
          SET webhook_status = 'received_pending',
              webhook_received_at = $1,
              webhook_event_id = $2,
              webhook_payload = $3::jsonb,
              external_status = $4,
              status = $5,
              status_message = COALESCE(NULLIF($6, ''), status_message),
              last_checked_at = $1,
              updated_at = $1
          WHERE deposit_id = $7
          `,
          [
            now,
            eventId,
            JSON.stringify(sanitizedPayload),
            nextStatus,
            nextStatus,
            webhookMessage,
            parsedDepositId,
          ],
        );

        return {
          ok: true,
          statusCode: 200,
          outcome: `non_terminal_${nextStatus}`,
          duplicate: false,
          deposit: await this.fetchAdminDepositJoined(client, parsedDepositId),
          pendingDispatch: null as PendingFcmDispatch | null,
          message: 'تم استلام إشعار غير نهائي للطلب وما زال قيد المعالجة.',
        };
      });
    });

    if (result.pendingDispatch && this.deps.onFcmDispatch) {
      this.deps.onFcmDispatch(result.pendingDispatch);
    }

    const {pendingDispatch: _omit, ...response} = result;
    return response;
  }

  async verifyDepositViaApi(
    depositId: number,
    options: {
      trigger:
        | 'admin_manual'
        | 'scheduled_retry'
        | 'admin_approve_precheck'
        | 'instant_sync';
      actor?: DepositActor;
    },
  ): Promise<{
    deposit: ReturnType<typeof mapHybridAdminDepositRow>;
    upstreamStatus: string;
    message: string;
    creditedNow: boolean;
    alreadyCredited: boolean;
    verificationSucceeded: boolean;
  }> {
    if (!Number.isSafeInteger(depositId) || depositId <= 0) {
      throw new DepositOperationError(400, 'رقم طلب الإيداع غير صالح', 'INVALID_ID');
    }

    const settings = await this.getSettings();
    if (
      options.trigger === 'admin_manual' &&
      !hasDepositPermission(settings, 'deposit.verify')
    ) {
      throw new DepositOperationError(
        403,
        'ليس لديك صلاحية التحقق عبر API.',
        'PERMISSION_DENIED',
      );
    }

    const {baseUrl, apiKey} = this.deps.getScConfig();
    if (!apiKey) {
      throw new DepositOperationError(
        503,
        'خدمة التحقق غير مضبوطة بعد. يرجى ضبط SC_API في متغيرات البيئة.',
        'SC_API_NOT_CONFIGURED',
      );
    }

    const result = await this.withDepositLock(depositId, async () => {
      const preCheck = await this.deps.query(
        `SELECT * FROM deposits WHERE deposit_id = $1 LIMIT 1`,
        [depositId],
      );
      if (preCheck.rows.length === 0) {
        throw new DepositOperationError(404, 'طلب الإيداع غير موجود', 'NOT_FOUND');
      }

      const fetchFn = this.getFetch();
      let upstreamRes: globalThis.Response | null = null;
      let rawText = '';
      let networkErrorMsg = '';
      let isTimeout = false;

      try {
        upstreamRes = await fetchFn(`${baseUrl}/deposits/${depositId}`, {
          method: 'GET',
          headers: {
            'X-Api-Key': apiKey,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(settings.apiTimeoutMs),
        });
        rawText = await upstreamRes.text().catch(() => '');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error';
        isTimeout =
          (err instanceof Error &&
            (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
          /timeout|timed out|abort/i.test(msg);
        networkErrorMsg = isTimeout
          ? 'انتهت مهلة الاتصال بـ SC - STORE API (Timeout).'
          : `تعذر الاتصال بـ SC - STORE API: ${msg}`;
      }

      let payload: Record<string, unknown> = {};
      let jsonParseError = false;
      if (rawText) {
        try {
          const parsed = JSON.parse(rawText);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            payload = parsed as Record<string, unknown>;
          } else {
            jsonParseError = true;
          }
        } catch {
          jsonParseError = true;
        }
      }

      const payloadDeposit =
        payload.deposit && typeof payload.deposit === 'object'
          ? (payload.deposit as Record<string, unknown>)
          : {};

      const isHttpError =
        !upstreamRes ||
        networkErrorMsg.length > 0 ||
        jsonParseError ||
        (upstreamRes.status >= 500) ||
        (!upstreamRes.ok && upstreamRes.status !== 404);

      const upstreamMessage =
        typeof payload.message === 'string' && payload.message.trim()
          ? payload.message.trim()
          : typeof payloadDeposit.message === 'string' &&
              payloadDeposit.message.trim()
            ? payloadDeposit.message.trim()
            : '';

      const rawUpstreamStatus =
        upstreamRes?.status === 404
          ? 'error_not_found'
          : payloadDeposit.status ??
            payload.status ??
            (payload.error === true ? 'failed' : '');
      const normalizedUpstream = isHttpError
        ? 'failed'
        : normalizeUpstreamDepositResult(rawUpstreamStatus);

      const sanitizedResponse = sanitizeAuditDetails({
        httpStatus: upstreamRes?.status ?? null,
        error: payload.error ?? null,
        status: payload.status ?? payloadDeposit.status ?? null,
        message: upstreamMessage || null,
        deposit: Object.keys(payloadDeposit).length > 0 ? payloadDeposit : undefined,
      });

      return await this.deps.withTransaction(async (client) => {
        const lockedRes = await client.query(
          `SELECT * FROM deposits WHERE deposit_id = $1 FOR UPDATE`,
          [depositId],
        );
        if (lockedRes.rows.length === 0) {
          throw new DepositOperationError(404, 'طلب الإيداع غير موجود', 'NOT_FOUND');
        }
        const current = lockedRes.rows[0];
        const localId = Number(current.id);
        const now = this.now();
        const isInstantSync = options.trigger === 'instant_sync';
        const prevAttempts = Number(current.verification_attempts ?? 0);
        const nextAttemptCount = isInstantSync ? prevAttempts : prevAttempts + 1;
        const maxAttempts = settings.retryDelaysMinutes.length;

        const currentStatus = normalizeLifecycleStatus(current.status);
        const isFinalApproved = Boolean(current.credited) && currentStatus === 'approved';
        const isFinalRejected = currentStatus === 'rejected';

        // Helper to compute next retry timestamp
        const computeNextRetryAt = (): Date | null => {
          if (!settings.autoRetryEnabled || nextAttemptCount >= maxAttempts) {
            return null;
          }
          const delayMin =
            settings.retryDelaysMinutes[nextAttemptCount] ??
            settings.retryDelaysMinutes[settings.retryDelaysMinutes.length - 1] ??
            30;
          const createdMs = new Date(String(current.created_at)).getTime();
          const targetMs = Math.max(
            now.getTime() + 10_000,
            createdMs + delayMin * 60_000,
          );
          return new Date(targetMs);
        };

        // Case 1: API Network Error / Timeout / 5xx / Payload Error
        if (
          isHttpError ||
          normalizedUpstream === 'unknown' ||
          (payload.error === true && normalizedUpstream !== 'not_found')
        ) {
          const failureReason =
            networkErrorMsg ||
            upstreamMessage ||
            (jsonParseError
              ? 'استجابة غير صالحة من SC - STORE API.'
              : `خطأ من SC - STORE API (HTTP ${upstreamRes?.status ?? 0}).`);
          const apiStatus: DepositApiVerificationStatus = isTimeout
            ? 'timeout'
            : 'failed';

          // On background/instant sync, ignore transient network errors without failing deposit or burning attempts
          if (isInstantSync) {
            await client.query(
              `UPDATE deposits SET last_checked_at = $1, updated_at = $1 WHERE deposit_id = $2`,
              [now, depositId],
            );
            const updated = await this.fetchAdminDepositJoined(client, depositId);
            return {
              deposit: updated!,
              upstreamStatus: apiStatus,
              message: failureReason,
              creditedNow: false,
              alreadyCredited: Boolean(current.credited),
              verificationSucceeded: false,
              pendingDispatch: null as PendingFcmDispatch | null,
            };
          }

          const nextRetry =
            isFinalApproved || isFinalRejected ? null : computeNextRetryAt();
          const exhausted =
            !isFinalApproved && !isFinalRejected && nextRetry === null;

          if (!isFinalApproved && !isFinalRejected) {
            await client.query(
              `
              UPDATE deposits
              SET api_verification_status = $1,
                  api_last_error = $2,
                  api_last_response = $3::jsonb,
                  external_status = CASE WHEN external_status = 'verified' THEN external_status ELSE 'failed' END,
                  status = CASE WHEN status IN ('approved', 'rejected', 'awaiting_admin_approval') THEN status ELSE 'verification_failed' END,
                  status_message = $2,
                  verification_attempts = $4,
                  next_retry_at = $5,
                  needs_attention = TRUE,
                  last_checked_at = $6,
                  updated_at = $6
              WHERE deposit_id = $7
              `,
              [
                apiStatus,
                failureReason,
                JSON.stringify(sanitizedResponse),
                nextAttemptCount,
                nextRetry,
                now,
                depositId,
              ],
            );
          } else {
            await client.query(
              `
              UPDATE deposits
              SET api_verification_status = $1,
                  api_last_error = $2,
                  api_last_response = $3::jsonb,
                  verification_attempts = $4,
                  last_checked_at = $5,
                  updated_at = $5
              WHERE deposit_id = $6
              `,
              [
                apiStatus,
                failureReason,
                JSON.stringify(sanitizedResponse),
                nextAttemptCount,
                now,
                depositId,
              ],
            );
          }

          await this.appendAuditLog(client, {
            depositLocalId: localId,
            depositId,
            eventType: isTimeout ? 'api_verify_timeout' : 'api_verify_failed',
            actorType:
              options.trigger === 'scheduled_retry' ? 'scheduler' : 'admin',
            actorId: options.actor?.userId ?? null,
            actorEmail: options.actor?.email ?? null,
            summary: `${failureReason} (المحاولة ${nextAttemptCount})`,
            details: {
              trigger: options.trigger,
              attempt: nextAttemptCount,
              exhausted,
              response: sanitizedResponse,
            },
          });

          if (exhausted) {
            await this.appendAuditLog(client, {
              depositLocalId: localId,
              depositId,
              eventType: 'retry_exhausted',
              actorType: 'scheduler',
              summary: `انتهت محاولات التحقق التلقائية (${nextAttemptCount}) — يتطلب مراجعة يدوية من الأدمن`,
              details: {attempts: nextAttemptCount},
            });
          }

          const updated = await this.fetchAdminDepositJoined(client, depositId);
          return {
            deposit: updated!,
            upstreamStatus: apiStatus,
            message: failureReason,
            creditedNow: false,
            alreadyCredited: Boolean(current.credited),
            verificationSucceeded: false,
            pendingDispatch: null as PendingFcmDispatch | null,
          };
        }

        // Case 2: Not Found
        if (normalizedUpstream === 'not_found') {
          const msg =
            upstreamMessage ||
            'لم يتم العثور على طلب الإيداع في SC - STORE (Not Found).';
          const ageMs = now.getTime() - new Date(String(current.created_at)).getTime();
          if (isInstantSync && ageMs < 15_000) {
            await client.query(
              `UPDATE deposits SET last_checked_at = $1, updated_at = $1 WHERE deposit_id = $2`,
              [now, depositId],
            );
            const updated = await this.fetchAdminDepositJoined(client, depositId);
            return {
              deposit: updated!,
              upstreamStatus: 'pending',
              message: msg,
              creditedNow: false,
              alreadyCredited: Boolean(current.credited),
              verificationSucceeded: false,
              pendingDispatch: null as PendingFcmDispatch | null,
            };
          }
          const nextRetry =
            isFinalApproved || isFinalRejected ? null : computeNextRetryAt();

          if (!isFinalApproved && !isFinalRejected) {
            await client.query(
              `
              UPDATE deposits
              SET api_verification_status = 'not_found',
                  api_verified_at = $1,
                  api_last_error = $2,
                  api_last_response = $3::jsonb,
                  external_status = CASE WHEN external_status = 'verified' THEN external_status ELSE 'failed' END,
                  status = CASE WHEN status IN ('approved', 'rejected', 'awaiting_admin_approval') THEN status ELSE 'verification_failed' END,
                  status_message = $2,
                  verification_attempts = $4,
                  next_retry_at = $5,
                  needs_attention = TRUE,
                  last_checked_at = $1,
                  updated_at = $1
              WHERE deposit_id = $6
              `,
              [
                now,
                msg,
                JSON.stringify(sanitizedResponse),
                nextAttemptCount,
                nextRetry,
                depositId,
              ],
            );
          }

          await this.appendAuditLog(client, {
            depositLocalId: localId,
            depositId,
            eventType: 'api_verify_not_found',
            actorType:
              options.trigger === 'scheduled_retry' || isInstantSync
                ? 'scheduler'
                : 'admin',
            actorId: options.actor?.userId ?? null,
            actorEmail: options.actor?.email ?? null,
            summary: msg,
            details: {trigger: options.trigger, attempt: nextAttemptCount},
          });

          const updated = await this.fetchAdminDepositJoined(client, depositId);
          return {
            deposit: updated!,
            upstreamStatus: 'not_found',
            message: msg,
            creditedNow: false,
            alreadyCredited: Boolean(current.credited),
            verificationSucceeded: false,
            pendingDispatch: null as PendingFcmDispatch | null,
          };
        }

        // Case 3: Validate depositId, amount, and currency match from payloadDeposit
        const returnedDepositIdRaw =
          payloadDeposit.depositId ?? payloadDeposit.id ?? payload.depositId;
        const returnedDepositId =
          returnedDepositIdRaw !== undefined && returnedDepositIdRaw !== null
            ? Number(returnedDepositIdRaw)
            : depositId;
        const returnedAmount =
          payloadDeposit.amount !== undefined && payloadDeposit.amount !== null
            ? Number(payloadDeposit.amount)
            : null;
        const returnedCurrency =
          typeof payloadDeposit.currency === 'string' &&
          payloadDeposit.currency.trim()
            ? payloadDeposit.currency.trim().toUpperCase()
            : null;

        const expectedAmount = Number(current.original_amount ?? current.amount);
        const expectedCurrency = String(
          current.original_currency ?? current.currency ?? 'SYP',
        ).toUpperCase();

        const idMismatch = returnedDepositId !== depositId;
        const amountMismatch =
          returnedAmount !== null &&
          (!Number.isFinite(returnedAmount) ||
            Math.abs(returnedAmount - expectedAmount) > 0.0001);
        const currencyMismatch =
          returnedCurrency !== null && returnedCurrency !== expectedCurrency;

        if (idMismatch || amountMismatch || currencyMismatch) {
          const mismatchMsg = `تعارض في البيانات المسترجعة من API: متوقع (${depositId}, ${expectedAmount} ${expectedCurrency})، مستلم (${returnedDepositId}, ${returnedAmount ?? '?'} ${returnedCurrency ?? '?'})`;
          if (!isFinalApproved && !isFinalRejected) {
            await client.query(
              `
              UPDATE deposits
              SET api_verification_status = 'mismatch',
                  api_verified_at = $1,
                  api_last_error = $2,
                  api_last_response = $3::jsonb,
                  external_status = 'conflict',
                  status = 'verification_failed',
                  status_message = $2,
                  conflict_reason = $2,
                  verification_attempts = $4,
                  next_retry_at = NULL,
                  needs_attention = TRUE,
                  last_checked_at = $1,
                  updated_at = $1
              WHERE deposit_id = $5
              `,
              [
                now,
                mismatchMsg,
                JSON.stringify(sanitizedResponse),
                nextAttemptCount,
                depositId,
              ],
            );
          }

          await this.appendAuditLog(client, {
            depositLocalId: localId,
            depositId,
            eventType: 'api_verify_mismatch',
            actorType:
              options.trigger === 'scheduled_retry' ? 'scheduler' : 'admin',
            actorId: options.actor?.userId ?? null,
            actorEmail: options.actor?.email ?? null,
            summary: mismatchMsg,
            details: {
              expected: {depositId, expectedAmount, expectedCurrency},
              returned: {returnedDepositId, returnedAmount, returnedCurrency},
            },
          });

          const updated = await this.fetchAdminDepositJoined(client, depositId);
          return {
            deposit: updated!,
            upstreamStatus: 'mismatch',
            message: mismatchMsg,
            creditedNow: false,
            alreadyCredited: Boolean(current.credited),
            verificationSucceeded: false,
            pendingDispatch: null as PendingFcmDispatch | null,
          };
        }

        // Case 4: Conflict detection between Webhook and API
        const webhookStatus = String(current.webhook_status ?? 'not_received');
        const hasWebhookApiConflict =
          (webhookStatus === 'received_rejected' &&
            normalizedUpstream === 'approved') ||
          (webhookStatus === 'received_approved' &&
            normalizedUpstream === 'rejected');

        if (hasWebhookApiConflict) {
          const conflictMsg = `تعارض بين Webhook (${webhookStatus}) ونتيجة API (${normalizedUpstream}) — يتطلب مراجعة إدارية`;
          if (!isFinalApproved && !isFinalRejected) {
            await client.query(
              `
              UPDATE deposits
              SET api_verification_status = 'conflict',
                  api_verified_at = $1,
                  api_last_error = $2,
                  api_last_response = $3::jsonb,
                  external_status = 'conflict',
                  status = 'verification_failed',
                  status_message = $2,
                  conflict_reason = $2,
                  verification_attempts = $4,
                  next_retry_at = NULL,
                  needs_attention = TRUE,
                  last_checked_at = $1,
                  updated_at = $1
              WHERE deposit_id = $5
              `,
              [
                now,
                conflictMsg,
                JSON.stringify(sanitizedResponse),
                nextAttemptCount,
                depositId,
              ],
            );
          }

          await this.appendAuditLog(client, {
            depositLocalId: localId,
            depositId,
            eventType: 'verification_conflict',
            actorType:
              options.trigger === 'scheduled_retry' ? 'scheduler' : 'admin',
            actorId: options.actor?.userId ?? null,
            actorEmail: options.actor?.email ?? null,
            summary: conflictMsg,
            details: {webhookStatus, apiResult: normalizedUpstream},
          });

          const updated = await this.fetchAdminDepositJoined(client, depositId);
          return {
            deposit: updated!,
            upstreamStatus: 'conflict',
            message: conflictMsg,
            creditedNow: false,
            alreadyCredited: Boolean(current.credited),
            verificationSucceeded: false,
            pendingDispatch: null as PendingFcmDispatch | null,
          };
        }

        // Case 5: If deposit is already final, merge verification status without modifying financial state
        if (isFinalApproved || isFinalRejected) {
          await client.query(
            `
            UPDATE deposits
            SET api_verification_status = $1,
                api_verified_at = $2,
                api_last_error = '',
                api_last_response = $3::jsonb,
                verification_attempts = $4,
                last_checked_at = $2,
                updated_at = $2
            WHERE deposit_id = $5
            `,
            [
              normalizedUpstream,
              now,
              JSON.stringify(sanitizedResponse),
              nextAttemptCount,
              depositId,
            ],
          );

          await this.appendAuditLog(client, {
            depositLocalId: localId,
            depositId,
            eventType: 'api_verify_after_final',
            actorType:
              options.trigger === 'scheduled_retry' ? 'scheduler' : 'admin',
            actorId: options.actor?.userId ?? null,
            actorEmail: options.actor?.email ?? null,
            summary: `فحص API (${normalizedUpstream}) لطلب محسوم مسبقاً (${currentStatus}) — لم يتغير الرصيد`,
            details: {trigger: options.trigger, response: sanitizedResponse},
          });

          const updated = await this.fetchAdminDepositJoined(client, depositId);
          return {
            deposit: updated!,
            upstreamStatus: normalizedUpstream,
            message: isFinalApproved
              ? `تمت إضافة الطلب ${current.deposit_number} مسبقاً ولا يمكن تكرار الإضافة.`
              : `الطلب ${current.deposit_number} مرفوض نهائياً مسبقاً.`,
            creditedNow: false,
            alreadyCredited: Boolean(current.credited),
            verificationSucceeded: normalizedUpstream === 'approved',
            pendingDispatch: null as PendingFcmDispatch | null,
          };
        }

        // Case 6: API returned Approved
        if (normalizedUpstream === 'approved') {
          await client.query(
            `
            UPDATE deposits
            SET api_verification_status = 'approved',
                api_verified_at = $1,
                api_last_error = '',
                api_last_response = $2::jsonb,
                external_status = 'verified',
                verification_attempts = $3,
                next_retry_at = NULL,
                last_checked_at = $1,
                updated_at = $1
            WHERE deposit_id = $4
            `,
            [
              now,
              JSON.stringify(sanitizedResponse),
              nextAttemptCount,
              depositId,
            ],
          );

          await this.appendAuditLog(client, {
            depositLocalId: localId,
            depositId,
            eventType: 'api_verify_approved',
            actorType:
              options.trigger === 'scheduled_retry' || isInstantSync
                ? 'scheduler'
                : 'admin',
            actorId: options.actor?.userId ?? null,
            actorEmail: options.actor?.email ?? null,
            summary: isInstantSync
              ? `تأكيد نجاح الإيداع فورياً عبر SC - STORE API`
              : `تأكيد نجاح الإيداع عبر SC - STORE API (المحاولة ${nextAttemptCount})`,
            details: {
              trigger: options.trigger,
              policy: settings.approvalPolicy,
              response: sanitizedResponse,
            },
          });

          if (
            settings.approvalPolicy === 'automatic' &&
            options.trigger !== 'admin_approve_precheck'
          ) {
            const creditOutcome = await this.creditDepositAtomically(
              client,
              current,
              {
                adminReviewStatus: 'not_required',
                statusMessage:
                  upstreamMessage ||
                  'تم تأكيد الإيداع عبر SC - STORE API وإضافة الرصيد تلقائياً',
                actorType:
                  options.trigger === 'scheduled_retry' || isInstantSync
                    ? 'scheduler'
                    : 'admin',
                actor: options.actor,
              },
            );
            const updated = await this.fetchAdminDepositJoined(client, depositId);
            return {
              deposit: updated!,
              upstreamStatus: 'approved',
              message: creditOutcome.creditedNow
                ? `تم التحقق: الطلب ${current.deposit_number} مقبول، وتمت إضافة ${Number(updated!.addedBalance).toLocaleString('en-US')} ${updated!.addedCurrency} إلى رصيد المستخدم.`
                : `تمت إضافة الطلب ${current.deposit_number} مسبقاً.`,
              creditedNow: creditOutcome.creditedNow,
              alreadyCredited: creditOutcome.alreadyCredited,
              verificationSucceeded: true,
              pendingDispatch: creditOutcome.pendingDispatch,
            };
          }

          // Manual or Hybrid policy (or precheck before admin approve)
          await client.query(
            `
            UPDATE deposits
            SET status = 'awaiting_admin_approval',
                admin_review_status = 'pending_review',
                status_message = $1,
                needs_attention = TRUE,
                updated_at = $2
            WHERE deposit_id = $3
            `,
            [
              upstreamMessage ||
                'تم التحقق عبر API: أكد SC - STORE نجاح الإيداع — بانتظار موافقة الأدمن',
              now,
              depositId,
            ],
          );

          const updated = await this.fetchAdminDepositJoined(client, depositId);
          return {
            deposit: updated!,
            upstreamStatus: 'approved',
            message: `تم التحقق بنجاح: الطلب ${current.deposit_number} مؤكد من SC - STORE وينتظر موافقة الأدمن.`,
            creditedNow: false,
            alreadyCredited: false,
            verificationSucceeded: true,
            pendingDispatch: null as PendingFcmDispatch | null,
          };
        }

        // Case 7: API returned Rejected
        if (normalizedUpstream === 'rejected') {
          const rejectMsg =
            upstreamMessage || 'مرفوضة من SC - STORE ولم تتم إضافة أي رصيد.';
          await client.query(
            `
            UPDATE deposits
            SET api_verification_status = 'rejected',
                api_verified_at = $1,
                api_last_error = '',
                api_last_response = $2::jsonb,
                external_status = 'rejected',
                status = 'rejected',
                financial_status = 'rejected_no_credit',
                status_message = $3,
                rejection_reason = CASE WHEN rejection_reason = '' THEN $3 ELSE rejection_reason END,
                verification_attempts = $4,
                next_retry_at = NULL,
                needs_attention = FALSE,
                last_checked_at = $1,
                updated_at = $1
            WHERE deposit_id = $5
            `,
            [
              now,
              JSON.stringify(sanitizedResponse),
              rejectMsg,
              nextAttemptCount,
              depositId,
            ],
          );

          await this.appendAuditLog(client, {
            depositLocalId: localId,
            depositId,
            eventType: 'api_verify_rejected',
            actorType:
              options.trigger === 'scheduled_retry' || isInstantSync
                ? 'scheduler'
                : 'admin',
            actorId: options.actor?.userId ?? null,
            actorEmail: options.actor?.email ?? null,
            summary: `رفض طلب الإيداع عبر SC - STORE API: ${rejectMsg}`,
            details: {trigger: options.trigger, response: sanitizedResponse},
          });

          const notifTitle = `تم رفض طلب الإيداع ${current.deposit_number}`;
          const recorded = await recordTypedNotification(
            client as unknown as PoolClient,
            {
              userId: Number(current.user_id),
              type: 'deposit_failed',
              title: notifTitle,
              body: rejectMsg,
              eventKey: `deposit_failed:${depositId}`,
            },
          );
          const pendingDispatch: PendingFcmDispatch | null = recorded.inserted
            ? {
                userId: Number(current.user_id),
                type: 'deposit_failed',
                title: notifTitle,
                body: rejectMsg,
                notificationId: recorded.notificationId ?? undefined,
                route: 'deposit-history',
                data: {
                  depositId: String(depositId),
                  depositNumber: String(current.deposit_number),
                },
              }
            : null;

          const updated = await this.fetchAdminDepositJoined(client, depositId);
          return {
            deposit: updated!,
            upstreamStatus: 'rejected',
            message: `تم التحقق: الطلب ${current.deposit_number} مرفوض ولم تتم إضافة أي رصيد.`,
            creditedNow: false,
            alreadyCredited: false,
            verificationSucceeded: false,
            pendingDispatch,
          };
        }

        // Case 8: Pending or Processing
        const nextStatus: DepositLifecycleStatus =
          normalizedUpstream === 'processing'
            ? 'processing'
            : currentStatus === 'awaiting_verification'
              ? 'awaiting_verification'
              : 'pending';
        const nextRetry = isInstantSync
          ? (current.next_retry_at ? new Date(String(current.next_retry_at)) : null)
          : computeNextRetryAt();
        const exhausted = !isInstantSync && nextRetry === null;

        await client.query(
          `
          UPDATE deposits
          SET api_verification_status = $1,
              api_verified_at = $2,
              api_last_error = '',
              api_last_response = $3::jsonb,
              external_status = CASE WHEN external_status = 'verified' THEN external_status ELSE $4 END,
              status = CASE WHEN status IN ('approved', 'rejected', 'awaiting_admin_approval') THEN status ELSE $5 END,
              status_message = $6,
              verification_attempts = $7,
              next_retry_at = $8,
              needs_attention = CASE WHEN $9 THEN TRUE ELSE needs_attention END,
              last_checked_at = $2,
              updated_at = $2
          WHERE deposit_id = $10
          `,
          [
            normalizedUpstream,
            now,
            JSON.stringify(sanitizedResponse),
            normalizedUpstream,
            nextStatus,
            upstreamMessage ||
              (normalizedUpstream === 'processing'
                ? 'طلب الإيداع قيد المعالجة لدى SC - STORE.'
                : 'طلب الإيداع ما زال قيد الانتظار لدى SC - STORE.'),
            nextAttemptCount,
            nextRetry,
            exhausted,
            depositId,
          ],
        );

        if (!isInstantSync || nextStatus !== currentStatus) {
          await this.appendAuditLog(client, {
            depositLocalId: localId,
            depositId,
            eventType: 'api_verify_non_terminal',
            actorType:
              options.trigger === 'scheduled_retry' || isInstantSync
                ? 'scheduler'
                : 'admin',
            actorId: options.actor?.userId ?? null,
            actorEmail: options.actor?.email ?? null,
            summary: isInstantSync
              ? `تحديث فوري للحالة من SC - STORE API: ${normalizedUpstream}`
              : `نتيجة فحص API: ${normalizedUpstream} (المحاولة ${nextAttemptCount})`,
            details: {
              trigger: options.trigger,
              nextRetryAt: nextRetry ? nextRetry.toISOString() : null,
              exhausted,
            },
          });
        }

        const updated = await this.fetchAdminDepositJoined(client, depositId);
        return {
          deposit: updated!,
          upstreamStatus: normalizedUpstream,
          message:
            normalizedUpstream === 'processing'
              ? `الطلب ${current.deposit_number} قيد المعالجة لدى SC - STORE.`
              : `الطلب ${current.deposit_number} ما زال قيد الانتظار.`,
          creditedNow: false,
          alreadyCredited: false,
          verificationSucceeded: false,
          pendingDispatch: null as PendingFcmDispatch | null,
        };
      });
    });

    if (result.pendingDispatch && this.deps.onFcmDispatch) {
      this.deps.onFcmDispatch(result.pendingDispatch);
    }

    const {pendingDispatch: _omit, ...response} = result;
    return response;
  }

  async approveDepositByAdmin(
    depositId: number,
    admin: DepositActor,
    options?: {
      override?: boolean;
      overrideJustification?: string;
    },
  ): Promise<{
    deposit: ReturnType<typeof mapHybridAdminDepositRow>;
    message: string;
    creditedNow: boolean;
    alreadyCredited: boolean;
    wasOverride: boolean;
  }> {
    if (!Number.isSafeInteger(depositId) || depositId <= 0) {
      throw new DepositOperationError(400, 'رقم طلب الإيداع غير صالح', 'INVALID_ID');
    }

    const settings = await this.getSettings();
    if (!hasDepositPermission(settings, 'deposit.approve')) {
      throw new DepositOperationError(
        403,
        'ليس لديك صلاحية قبول طلبات الإيداع.',
        'PERMISSION_DENIED',
      );
    }

    const wantOverride = Boolean(options?.override);
    const justification = String(options?.overrideJustification ?? '').trim();
    if (wantOverride) {
      if (!hasDepositPermission(settings, 'deposit.override')) {
        throw new DepositOperationError(
          403,
          'ليس لديك صلاحية التجاوز الإداري للاعتماد دون تحقق.',
          'OVERRIDE_PERMISSION_DENIED',
        );
      }
      if (justification.length < 5) {
        throw new DepositOperationError(
          400,
          'يرجى إدخال مبرر واضح للتجاوز الإداري (5 محارف على الأقل).',
          'OVERRIDE_JUSTIFICATION_REQUIRED',
        );
      }
    }

    // Check current state before deciding whether live API verification is needed
    const initialRes = await this.deps.query(
      `SELECT status, credited, external_status FROM deposits WHERE deposit_id = $1 LIMIT 1`,
      [depositId],
    );
    if (initialRes.rows.length === 0) {
      throw new DepositOperationError(404, 'طلب الإيداع غير موجود', 'NOT_FOUND');
    }

    const initial = initialRes.rows[0];
    const initialStatus = normalizeLifecycleStatus(initial.status);
    if (Boolean(initial.credited) && initialStatus === 'approved') {
      throw new DepositOperationError(
        409,
        'تم قبول هذا الطلب وإضافة رصيده مسبقاً — لا يمكن تعديله أو تكرار الإضافة.',
        'FINAL_STATE_LOCKED',
      );
    }
    if (initialStatus === 'rejected') {
      throw new DepositOperationError(
        409,
        'هذا الطلب مرفوض نهائياً ولا يمكن قبوله إلا عبر آلية التصحيح المالي المستقلة.',
        'FINAL_STATE_LOCKED',
      );
    }

    // If not yet verified externally and NOT an admin override, perform mandatory live API verification first!
    if (String(initial.external_status) !== 'verified' && !wantOverride) {
      const precheck = await this.verifyDepositViaApi(depositId, {
        trigger: 'admin_approve_precheck',
        actor: admin,
      });
      if (!precheck.verificationSucceeded) {
        throw new DepositOperationError(
          422,
          `تعذر القبول لأن SC - STORE لم يؤكد نجاح الإيداع (${precheck.upstreamStatus}): ${precheck.message}`,
          'VERIFICATION_REQUIRED',
        );
      }
    }

    const outcome = await this.withDepositLock(depositId, async () => {
      return await this.deps.withTransaction(async (client) => {
        const lockedRes = await client.query(
          `SELECT * FROM deposits WHERE deposit_id = $1 FOR UPDATE`,
          [depositId],
        );
        if (lockedRes.rows.length === 0) {
          throw new DepositOperationError(404, 'طلب الإيداع غير موجود', 'NOT_FOUND');
        }
        const current = lockedRes.rows[0];
        const currentStatus = normalizeLifecycleStatus(current.status);

        if (Boolean(current.credited) && currentStatus === 'approved') {
          throw new DepositOperationError(
            409,
            'تم قبول هذا الطلب وإضافة رصيده مسبقاً.',
            'FINAL_STATE_LOCKED',
          );
        }
        if (currentStatus === 'rejected') {
          throw new DepositOperationError(
            409,
            'هذا الطلب مرفوض نهائياً ولا يمكن قبوله.',
            'FINAL_STATE_LOCKED',
          );
        }

        const isExternallyVerified = String(current.external_status) === 'verified';
        if (!isExternallyVerified && !wantOverride) {
          throw new DepositOperationError(
            422,
            'لا يمكن إضافة الرصيد قبل تأكيد نجاح الإيداع من SC - STORE أو استخدام صلاحية التجاوز الإداري.',
            'VERIFICATION_REQUIRED',
          );
        }

        const localId = Number(current.id);
        await this.appendAuditLog(client, {
          depositLocalId: localId,
          depositId,
          eventType: wantOverride ? 'admin_override_approved' : 'admin_approved',
          actorType: 'admin',
          actorId: admin.userId ?? null,
          actorEmail: admin.email ?? null,
          summary: wantOverride
            ? `اعتماد يدوي استثنائي (تجاوز إداري) بواسطة ${admin.email || 'الأدمن'}`
            : `اعتماد طلب الإيداع بواسطة ${admin.email || 'الأدمن'}`,
          details: wantOverride
            ? {override: true, justification}
            : {override: false, externalStatus: current.external_status},
        });

        const creditOutcome = await this.creditDepositAtomically(client, current, {
          adminReviewStatus: wantOverride ? 'override_approved' : 'approved',
          statusMessage: wantOverride
            ? `مقبولة (تجاوز إداري): ${justification}`
            : 'تمت مراجعة الطلب وقبوله من قِبل الإدارة وإضافة الرصيد',
          actorType: 'admin',
          actor: admin,
          isOverride: wantOverride,
          overrideJustification: wantOverride ? justification : '',
        });

        const updated = await this.fetchAdminDepositJoined(client, depositId);
        return {
          deposit: updated!,
          creditedNow: creditOutcome.creditedNow,
          alreadyCredited: creditOutcome.alreadyCredited,
          wasOverride: wantOverride,
          pendingDispatch: creditOutcome.pendingDispatch,
          message: creditOutcome.creditedNow
            ? `تم قبول الطلب ${current.deposit_number} وإضافة ${Number(updated!.addedBalance).toLocaleString('en-US')} ${updated!.addedCurrency} بنجاح.`
            : `تم قبول الطلب مسبقاً.`,
        };
      });
    });

    if (outcome.pendingDispatch && this.deps.onFcmDispatch) {
      this.deps.onFcmDispatch(outcome.pendingDispatch);
    }

    const {pendingDispatch: _omit, ...response} = outcome;
    return response;
  }

  async rejectDepositByAdmin(
    depositId: number,
    admin: DepositActor,
    reasonInput: string,
  ): Promise<{
    deposit: ReturnType<typeof mapHybridAdminDepositRow>;
    message: string;
  }> {
    if (!Number.isSafeInteger(depositId) || depositId <= 0) {
      throw new DepositOperationError(400, 'رقم طلب الإيداع غير صالح', 'INVALID_ID');
    }

    const settings = await this.getSettings();
    if (!hasDepositPermission(settings, 'deposit.reject')) {
      throw new DepositOperationError(
        403,
        'ليس لديك صلاحية رفض طلبات الإيداع.',
        'PERMISSION_DENIED',
      );
    }

    const reason = reasonInput.trim();
    if (reason.length < 3) {
      throw new DepositOperationError(
        400,
        'يرجى إدخال سبب الرفض (3 محارف على الأقل).',
        'REJECTION_REASON_REQUIRED',
      );
    }

    const outcome = await this.withDepositLock(depositId, async () => {
      return await this.deps.withTransaction(async (client) => {
        const lockedRes = await client.query(
          `SELECT * FROM deposits WHERE deposit_id = $1 FOR UPDATE`,
          [depositId],
        );
        if (lockedRes.rows.length === 0) {
          throw new DepositOperationError(404, 'طلب الإيداع غير موجود', 'NOT_FOUND');
        }
        const current = lockedRes.rows[0];
        const currentStatus = normalizeLifecycleStatus(current.status);

        if (Boolean(current.credited) || currentStatus === 'approved') {
          throw new DepositOperationError(
            409,
            'لا يمكن رفض طلب تمت الموافقة عليه وإضافة رصيده نهائياً — استخدم آلية التصحيح المالي المستقلة.',
            'FINAL_STATE_LOCKED',
          );
        }
        if (currentStatus === 'rejected') {
          throw new DepositOperationError(
            409,
            'تم رفض هذا الطلب مسبقاً.',
            'FINAL_STATE_LOCKED',
          );
        }

        const now = this.now();
        const localId = Number(current.id);
        await client.query(
          `
          UPDATE deposits
          SET status = 'rejected',
              admin_review_status = 'rejected',
              financial_status = 'rejected_no_credit',
              status_message = $1,
              rejection_reason = $1,
              reviewed_by_user_id = $2,
              reviewed_by_email = $3,
              reviewed_at = $4,
              next_retry_at = NULL,
              needs_attention = FALSE,
              updated_at = $4
          WHERE deposit_id = $5
          `,
          [
            reason,
            admin.userId ?? null,
            admin.email ?? null,
            now,
            depositId,
          ],
        );

        await this.appendAuditLog(client, {
          depositLocalId: localId,
          depositId,
          eventType: 'admin_rejected',
          actorType: 'admin',
          actorId: admin.userId ?? null,
          actorEmail: admin.email ?? null,
          summary: `رفض الطلب بواسطة ${admin.email || 'الأدمن'}: ${reason}`,
          details: {reason},
        });

        const notifTitle = `تم رفض طلب الإيداع ${current.deposit_number}`;
        const recorded = await recordTypedNotification(
          client as unknown as PoolClient,
          {
            userId: Number(current.user_id),
            type: 'deposit_failed',
            title: notifTitle,
            body: reason,
            eventKey: `deposit_failed:${depositId}`,
          },
        );
        const pendingDispatch: PendingFcmDispatch | null = recorded.inserted
          ? {
              userId: Number(current.user_id),
              type: 'deposit_failed',
              title: notifTitle,
              body: reason,
              notificationId: recorded.notificationId ?? undefined,
              route: 'deposit-history',
              data: {
                depositId: String(depositId),
                depositNumber: String(current.deposit_number),
              },
            }
          : null;

        const updated = await this.fetchAdminDepositJoined(client, depositId);
        return {
          deposit: updated!,
          pendingDispatch,
          message: `تم رفض طلب الإيداع ${current.deposit_number} ولم تتم إضافة أي رصيد.`,
        };
      });
    });

    if (outcome.pendingDispatch && this.deps.onFcmDispatch) {
      this.deps.onFcmDispatch(outcome.pendingDispatch);
    }

    const {pendingDispatch: _omit, ...response} = outcome;
    return response;
  }

  async applyFinancialCorrection(
    depositId: number,
    admin: DepositActor,
    params: {
      action: 'reverse_credit_and_reject' | 'reopen_to_pending_review';
      reason: string;
    },
  ): Promise<{
    deposit: ReturnType<typeof mapHybridAdminDepositRow>;
    message: string;
  }> {
    const settings = await this.getSettings();
    if (!hasDepositPermission(settings, 'deposit.financial_correction')) {
      throw new DepositOperationError(
        403,
        'ليس لديك صلاحية تنفيذ التصحيح المالي.',
        'PERMISSION_DENIED',
      );
    }
    const reason = params.reason.trim();
    if (reason.length < 10) {
      throw new DepositOperationError(
        400,
        'يتطلب التصحيح المالي مبرراً تفصيلياً (10 محارف على الأقل).',
        'CORRECTION_REASON_REQUIRED',
      );
    }

    return await this.withDepositLock(depositId, async () => {
      return await this.deps.withTransaction(async (client) => {
        const lockedRes = await client.query(
          `SELECT * FROM deposits WHERE deposit_id = $1 FOR UPDATE`,
          [depositId],
        );
        if (lockedRes.rows.length === 0) {
          throw new DepositOperationError(404, 'طلب الإيداع غير موجود', 'NOT_FOUND');
        }
        const current = lockedRes.rows[0];
        const localId = Number(current.id);
        const userId = Number(current.user_id);
        const now = this.now();

        if (params.action === 'reverse_credit_and_reject') {
          if (!Boolean(current.credited)) {
            throw new DepositOperationError(
              400,
              'هذا الطلب غير مضاف مالياً لعكس رصيده.',
              'NOT_CREDITED',
            );
          }
          const amountToDebit = roundSypAmount(
            Number(current.added_balance ?? current.credit_amount_syp ?? 0),
            10,
          );
          const userRes = await client.query(
            `SELECT balance_syp FROM users WHERE id = $1 FOR UPDATE`,
            [userId],
          );
          const currentBalance = roundSypAmount(
            Number(userRes.rows[0]?.balance_syp ?? 0),
            10,
          );
          if (currentBalance < amountToDebit) {
            throw new DepositOperationError(
              409,
              'رصيد المستخدم الحالي أقل من قيمة الإيداع ولا يمكن عكس الرصيد تلقائياً.',
              'INSUFFICIENT_BALANCE_FOR_REVERSAL',
            );
          }

          await client.query(
            `UPDATE users SET balance_syp = balance_syp - $1 WHERE id = $2`,
            [amountToDebit, userId],
          );
          await client.query(
            `INSERT INTO transactions (user_id, amount_syp, type, note) VALUES ($1, $2, 'adjustment', $3)`,
            [
              userId,
              -amountToDebit,
              `تصحيح مالي — عكس إيداع ${current.deposit_number}: ${reason}`,
            ],
          );
          await client.query(
            `
            UPDATE deposits
            SET status = 'rejected',
                admin_review_status = 'rejected',
                financial_status = 'rejected_no_credit',
                credited = FALSE,
                status_message = $1,
                rejection_reason = $1,
                reviewed_by_user_id = $2,
                reviewed_by_email = $3,
                reviewed_at = $4,
                updated_at = $4
            WHERE deposit_id = $5
            `,
            [
              `تصحيح مالي: ${reason}`,
              admin.userId ?? null,
              admin.email ?? null,
              now,
              depositId,
            ],
          );

          await this.appendAuditLog(client, {
            depositLocalId: localId,
            depositId,
            eventType: 'admin_financial_correction',
            actorType: 'admin',
            actorId: admin.userId ?? null,
            actorEmail: admin.email ?? null,
            summary: `تصحيح مالي: عكس ${amountToDebit.toLocaleString('en-US')} ورفض الطلب`,
            details: {action: params.action, amountToDebit, reason},
          });

          const updated = await this.fetchAdminDepositJoined(client, depositId);
          return {
            deposit: updated!,
            message: 'تم تنفيذ التصحيح المالي وعكس الرصيد بنجاح.',
          };
        }

        // reopen_to_pending_review (only when uncredited rejected deposit needs re-review)
        if (Boolean(current.credited)) {
          throw new DepositOperationError(
            409,
            'لا يمكن إعادة فتح طلب مضاف رصيده إلا بعكس الرصيد أولاً.',
            'CREDITED_DEPOSIT_LOCKED',
          );
        }

        await client.query(
          `
          UPDATE deposits
          SET status = 'awaiting_verification',
              admin_review_status = 'pending_review',
              financial_status = 'uncredited',
              status_message = $1,
              needs_attention = TRUE,
              reviewed_by_user_id = $2,
              reviewed_by_email = $3,
              reviewed_at = $4,
              updated_at = $4
          WHERE deposit_id = $5
          `,
          [
            `إعادة فتح للمراجعة عبر التصحيح المالي: ${reason}`,
            admin.userId ?? null,
            admin.email ?? null,
            now,
            depositId,
          ],
        );

        await this.appendAuditLog(client, {
          depositLocalId: localId,
          depositId,
          eventType: 'admin_financial_correction',
          actorType: 'admin',
          actorId: admin.userId ?? null,
          actorEmail: admin.email ?? null,
          summary: `تصحيح مالي: إعادة فتح الطلب للمراجعة`,
          details: {action: params.action, reason},
        });

        const updated = await this.fetchAdminDepositJoined(client, depositId);
        return {
          deposit: updated!,
          message: 'تمت إعادة فتح الطلب للمراجعة بنجاح.',
        };
      });
    });
  }

  async runScheduledMonitoringTick(): Promise<{
    markedAwaitingVerification: number;
    retriedDepositIds: number[];
  }> {
    const now = this.now();
    const settings = await this.getSettings();
    let markedAwaitingVerification = 0;

    // 1. Flag delayed deposits whose webhook deadline has passed
    const overdueRes = await this.deps.query(
      `
      UPDATE deposits
      SET status = 'awaiting_verification',
          needs_attention = TRUE,
          status_message = CASE
            WHEN status_message = '' THEN 'تأخر وصول إشعار Webhook — بانتظار التحقق عبر API'
            ELSE status_message
          END,
          updated_at = $1
      WHERE credited = FALSE
        AND status IN ('pending', 'processing')
        AND webhook_status = 'not_received'
        AND webhook_deadline_at IS NOT NULL
        AND webhook_deadline_at <= $1
      RETURNING id, deposit_id
      `,
      [now],
    );

    markedAwaitingVerification = overdueRes.rows.length;
    for (const row of overdueRes.rows) {
      await this.appendAuditLog(this.deps, {
        depositLocalId: Number(row.id),
        depositId: Number(row.deposit_id),
        eventType: 'webhook_delayed_flagged',
        actorType: 'scheduler',
        summary: 'تجاوز طلب الإيداع مهلة انتظار Webhook وتم تصنيفه كـ Awaiting Verification',
        details: {webhookTimeoutMinutes: settings.webhookTimeoutMinutes},
      }).catch(() => {});
    }

    // 2. Run scheduled API checks for due deposits (bounded batch)
    const retriedDepositIds: number[] = [];
    if (!settings.autoRetryEnabled) {
      return {markedAwaitingVerification, retriedDepositIds};
    }

    const {apiKey} = this.deps.getScConfig();
    if (!apiKey) {
      return {markedAwaitingVerification, retriedDepositIds};
    }

    const maxAttempts = settings.retryDelaysMinutes.length;
    const dueRes = await this.deps.query(
      `
      SELECT deposit_id
      FROM deposits
      WHERE credited = FALSE
        AND status IN ('pending', 'processing', 'awaiting_verification', 'verification_failed')
        AND webhook_status = 'not_received'
        AND verification_attempts < $1
        AND next_retry_at IS NOT NULL
        AND next_retry_at <= $2
      ORDER BY next_retry_at ASC
      LIMIT 10
      `,
      [maxAttempts, now],
    );

    for (const row of dueRes.rows) {
      const depId = Number(row.deposit_id);
      if (!Number.isSafeInteger(depId) || depId <= 0) continue;
      try {
        await this.verifyDepositViaApi(depId, {trigger: 'scheduled_retry'});
        retriedDepositIds.push(depId);
      } catch (err) {
        console.warn(`Scheduled deposit verify failed for ${depId}:`, err);
      }
    }

    return {markedAwaitingVerification, retriedDepositIds};
  }

  async syncOpenDepositsNow(options?: {
    userId?: number;
    maxDeposits?: number;
    minCheckAgeMs?: number;
    maxAgeMinutes?: number;
  }): Promise<{
    checkedDepositIds: number[];
    updatedDepositIds: number[];
  }> {
    const {apiKey} = this.deps.getScConfig();
    if (!apiKey) {
      return {checkedDepositIds: [], updatedDepositIds: []};
    }

    const now = this.now();
    const minCheckAgeMs = Math.max(0, options?.minCheckAgeMs ?? 2_000);
    const cutoffCheck = new Date(now.getTime() - minCheckAgeMs);
    const maxDeposits = Math.min(25, Math.max(1, options?.maxDeposits ?? 10));

    const whereClauses: string[] = [
      `credited = FALSE`,
      `status IN ('pending', 'processing', 'awaiting_verification')`,
      `webhook_status = 'not_received'`,
    ];
    const params: unknown[] = [];

    if (options?.userId && Number.isSafeInteger(options.userId)) {
      params.push(options.userId);
      whereClauses.push(`user_id = $${params.length}`);
    }

    if (minCheckAgeMs > 0) {
      params.push(cutoffCheck);
      whereClauses.push(
        `(last_checked_at IS NULL OR last_checked_at <= $${params.length})`,
      );
    }

    if (options?.maxAgeMinutes && options.maxAgeMinutes > 0) {
      const minCreatedAt = new Date(
        now.getTime() - options.maxAgeMinutes * 60_000,
      );
      params.push(minCreatedAt);
      whereClauses.push(`created_at >= $${params.length}`);
    }

    params.push(maxDeposits);
    const limitIdx = params.length;

    const openRes = await this.deps.query(
      `
      SELECT deposit_id, status
      FROM deposits
      WHERE ${whereClauses.join(' AND ')}
      ORDER BY created_at DESC
      LIMIT $${limitIdx}
      `,
      params,
    );

    const targets = openRes.rows
      .map((r) => ({
        depositId: Number(r.deposit_id),
        prevStatus: String(r.status ?? ''),
      }))
      .filter((t) => Number.isSafeInteger(t.depositId) && t.depositId > 0);

    if (targets.length === 0) {
      return {checkedDepositIds: [], updatedDepositIds: []};
    }

    const checkedDepositIds: number[] = [];
    const updatedDepositIds: number[] = [];

    // Process in bounded concurrent batches of 5 for sub-second updates
    for (let i = 0; i < targets.length; i += 5) {
      const batch = targets.slice(i, i + 5);
      await Promise.all(
        batch.map(async (item) => {
          try {
            const res = await this.verifyDepositViaApi(item.depositId, {
              trigger: 'instant_sync',
            });
            checkedDepositIds.push(item.depositId);
            if (res.deposit.status !== item.prevStatus || res.creditedNow) {
              updatedDepositIds.push(item.depositId);
            }
          } catch (err) {
            console.warn(`Instant deposit sync failed for ${item.depositId}:`, err);
          }
        }),
      );
    }

    return {checkedDepositIds, updatedDepositIds};
  }
}
