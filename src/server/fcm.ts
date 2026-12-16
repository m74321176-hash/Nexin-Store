import {cert, getApps, initializeApp, type ServiceAccount} from 'firebase-admin/app';
import {getMessaging, type Messaging} from 'firebase-admin/messaging';
import type {Pool, PoolClient} from 'pg';
import {getDb} from './db.ts';

export type DbQueryable = Pool | PoolClient;

export const NOTIFICATION_TYPES = [
  'deposit_success',
  'deposit_failed',
  'order_completed',
  'order_rejected',
  'public_broadcast',
  'private_alert',
  'low_balance',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface UserNotificationPreferences {
  depositSuccess: boolean;
  depositFailed: boolean;
  orderCompleted: boolean;
  orderRejected: boolean;
  publicBroadcast: boolean;
  privateAlert: boolean;
  lowBalance: boolean;
  lowBalanceThresholdSyp: number;
  updatedAt: string | null;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: UserNotificationPreferences = {
  depositSuccess: true,
  depositFailed: true,
  orderCompleted: false,
  orderRejected: false,
  publicBroadcast: false,
  privateAlert: false,
  lowBalance: false,
  lowBalanceThresholdSyp: 0,
  updatedAt: null,
};

export interface PendingFcmDispatch {
  userId: number;
  type: NotificationType;
  title: string;
  body: string;
  notificationId?: number;
  route?: string;
  data?: Record<string, string>;
}

const PREF_COLUMN_BY_TYPE: Record<NotificationType, string> = {
  deposit_success: 'deposit_success',
  deposit_failed: 'deposit_failed',
  order_completed: 'order_completed',
  order_rejected: 'order_rejected',
  public_broadcast: 'public_broadcast',
  private_alert: 'private_alert',
  low_balance: 'low_balance',
};

const ROUTE_BY_TYPE: Record<NotificationType, string> = {
  deposit_success: 'deposit-history',
  deposit_failed: 'deposit-history',
  order_completed: 'orders',
  order_rejected: 'orders',
  public_broadcast: 'notifications',
  private_alert: 'notifications',
  low_balance: 'deposit',
};

let cachedMessaging: Messaging | null | undefined;
let missingConfigWarned = false;

function parseServiceAccountFromEnv(): ServiceAccount | null {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) {
    return null;
  }

  let jsonString = raw;
  if (!jsonString.startsWith('{')) {
    try {
      jsonString = Buffer.from(raw, 'base64').toString('utf8').trim();
    } catch {
      return null;
    }
  }

  try {
    const parsed = JSON.parse(jsonString) as Record<string, unknown>;
    const projectId =
      typeof parsed.project_id === 'string'
        ? parsed.project_id.trim()
        : typeof parsed.projectId === 'string'
          ? parsed.projectId.trim()
          : '';
    const clientEmail =
      typeof parsed.client_email === 'string'
        ? parsed.client_email.trim()
        : typeof parsed.clientEmail === 'string'
          ? parsed.clientEmail.trim()
          : '';
    const privateKeyRaw =
      typeof parsed.private_key === 'string'
        ? parsed.private_key
        : typeof parsed.privateKey === 'string'
          ? parsed.privateKey
          : '';

    if (!projectId || !clientEmail || !privateKeyRaw) {
      return null;
    }

    return {
      projectId,
      clientEmail,
      privateKey: privateKeyRaw.replace(/\\n/g, '\n'),
    };
  } catch {
    return null;
  }
}

export function getFirebaseMessagingClient(): Messaging | null {
  if (cachedMessaging !== undefined) {
    return cachedMessaging;
  }

  const serviceAccount = parseServiceAccountFromEnv();
  if (!serviceAccount) {
    if (!missingConfigWarned) {
      missingConfigWarned = true;
      console.warn(
        'FCM disabled: FIREBASE_SERVICE_ACCOUNT_JSON is missing or invalid.',
      );
    }
    cachedMessaging = null;
    return null;
  }

  try {
    const app =
      getApps().length > 0
        ? getApps()[0]
        : initializeApp({
            credential: cert(serviceAccount),
            projectId: serviceAccount.projectId,
          });
    cachedMessaging = getMessaging(app);
    return cachedMessaging;
  } catch (err) {
    console.error('Failed to initialize Firebase Admin SDK:', err);
    cachedMessaging = null;
    return null;
  }
}

export function isFcmConfigured(): boolean {
  return Boolean(parseServiceAccountFromEnv());
}

export function isPreferenceEnabledForType(
  prefs: UserNotificationPreferences,
  type: NotificationType,
): boolean {
  switch (type) {
    case 'deposit_success':
      return prefs.depositSuccess;
    case 'deposit_failed':
      return prefs.depositFailed;
    case 'order_completed':
      return prefs.orderCompleted;
    case 'order_rejected':
      return prefs.orderRejected;
    case 'public_broadcast':
      return prefs.publicBroadcast;
    case 'private_alert':
      return prefs.privateAlert;
    case 'low_balance':
      return prefs.lowBalance;
  }
}

export function mapPreferencesRow(
  row?: Record<string, unknown> | null,
): UserNotificationPreferences {
  if (!row) {
    return {...DEFAULT_NOTIFICATION_PREFERENCES};
  }

  const rawThreshold = Number(row.low_balance_threshold_syp ?? 0);
  const threshold =
    Number.isFinite(rawThreshold) && rawThreshold >= 0
      ? Math.round(rawThreshold * 100) / 100
      : 0;

  return {
    depositSuccess:
      row.deposit_success === undefined ? true : Boolean(row.deposit_success),
    depositFailed:
      row.deposit_failed === undefined ? true : Boolean(row.deposit_failed),
    orderCompleted: Boolean(row.order_completed),
    orderRejected: Boolean(row.order_rejected),
    publicBroadcast: Boolean(row.public_broadcast),
    privateAlert: Boolean(row.private_alert),
    lowBalance: Boolean(row.low_balance),
    lowBalanceThresholdSyp: threshold,
    updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : null,
  };
}

export async function getUserNotificationPreferences(
  db: DbQueryable,
  userId: number,
): Promise<UserNotificationPreferences> {
  const res = await db.query(
    `SELECT * FROM user_notification_preferences WHERE user_id = $1 LIMIT 1`,
    [userId],
  );
  return mapPreferencesRow(res.rows[0] ?? null);
}

export async function upsertUserNotificationPreferences(
  db: DbQueryable,
  userId: number,
  input: Omit<UserNotificationPreferences, 'updatedAt'>,
  currentBalanceSyp?: number,
): Promise<UserNotificationPreferences> {
  const cleanThreshold =
    Number.isFinite(input.lowBalanceThresholdSyp) &&
    input.lowBalanceThresholdSyp >= 0
      ? Math.round(input.lowBalanceThresholdSyp * 100) / 100
      : 0;

  const shouldResetLowBalanceFlag =
    !input.lowBalance ||
    cleanThreshold <= 0 ||
    (typeof currentBalanceSyp === 'number' &&
      Number.isFinite(currentBalanceSyp) &&
      currentBalanceSyp > cleanThreshold);

  const res = await db.query(
    `
    INSERT INTO user_notification_preferences (
      user_id,
      deposit_success,
      deposit_failed,
      order_completed,
      order_rejected,
      public_broadcast,
      private_alert,
      low_balance,
      low_balance_threshold_syp,
      low_balance_notified,
      updated_at
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, NOW())
    ON CONFLICT (user_id) DO UPDATE SET
      deposit_success = EXCLUDED.deposit_success,
      deposit_failed = EXCLUDED.deposit_failed,
      order_completed = EXCLUDED.order_completed,
      order_rejected = EXCLUDED.order_rejected,
      public_broadcast = EXCLUDED.public_broadcast,
      private_alert = EXCLUDED.private_alert,
      low_balance = EXCLUDED.low_balance,
      low_balance_threshold_syp = EXCLUDED.low_balance_threshold_syp,
      low_balance_notified = CASE
        WHEN $10::boolean THEN FALSE
        WHEN user_notification_preferences.low_balance_threshold_syp <> EXCLUDED.low_balance_threshold_syp
          AND COALESCE($11::double precision, 0) > EXCLUDED.low_balance_threshold_syp THEN FALSE
        WHEN NOT user_notification_preferences.low_balance AND EXCLUDED.low_balance THEN FALSE
        ELSE user_notification_preferences.low_balance_notified
      END,
      updated_at = NOW()
    RETURNING *
    `,
    [
      userId,
      Boolean(input.depositSuccess),
      Boolean(input.depositFailed),
      Boolean(input.orderCompleted),
      Boolean(input.orderRejected),
      Boolean(input.publicBroadcast),
      Boolean(input.privateAlert),
      Boolean(input.lowBalance),
      cleanThreshold,
      shouldResetLowBalanceFlag,
      currentBalanceSyp ?? null,
    ],
  );

  return mapPreferencesRow(res.rows[0]);
}

export async function recordTypedNotification(
  db: DbQueryable,
  params: {
    userId: number;
    type: NotificationType;
    title: string;
    body: string;
    eventKey?: string | null;
  },
): Promise<{inserted: boolean; notificationId: number | null}> {
  const cleanEventKey =
    typeof params.eventKey === 'string' && params.eventKey.trim().length > 0
      ? params.eventKey.trim()
      : null;

  const res = cleanEventKey
    ? await db.query(
        `
        INSERT INTO notifications (user_id, type, title, body, event_key)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (user_id, event_key) WHERE event_key IS NOT NULL DO NOTHING
        RETURNING id
        `,
        [params.userId, params.type, params.title, params.body, cleanEventKey],
      )
    : await db.query(
        `
        INSERT INTO notifications (user_id, type, title, body)
        VALUES ($1, $2, $3, $4)
        RETURNING id
        `,
        [params.userId, params.type, params.title, params.body],
      );

  if (res.rows.length === 0) {
    return {inserted: false, notificationId: null};
  }
  return {inserted: true, notificationId: Number(res.rows[0].id)};
}

export async function resetLowBalanceFlagIfAboveThreshold(
  db: DbQueryable,
  userId: number,
  currentBalanceSyp: number,
): Promise<void> {
  if (!Number.isFinite(currentBalanceSyp)) return;
  await db.query(
    `
    UPDATE user_notification_preferences
    SET low_balance_notified = FALSE,
        updated_at = NOW()
    WHERE user_id = $1
      AND low_balance_notified = TRUE
      AND (low_balance_threshold_syp <= 0 OR $2 > low_balance_threshold_syp)
    `,
    [userId, currentBalanceSyp],
  );
}

function formatSypPlain(amount: number): string {
  return Number(amount).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

export async function checkAndRecordLowBalanceAlert(
  client: PoolClient,
  params: {
    userId: number;
    previousBalanceSyp: number;
    newBalanceSyp: number;
    dedupeContext?: string;
  },
): Promise<PendingFcmDispatch | null> {
  const {userId, previousBalanceSyp, newBalanceSyp} = params;
  if (
    !Number.isFinite(previousBalanceSyp) ||
    !Number.isFinite(newBalanceSyp) ||
    newBalanceSyp >= previousBalanceSyp
  ) {
    return null;
  }

  await client.query(
    `
    INSERT INTO user_notification_preferences (user_id)
    VALUES ($1)
    ON CONFLICT (user_id) DO NOTHING
    `,
    [userId],
  );

  const prefRes = await client.query(
    `
    SELECT low_balance, low_balance_threshold_syp, low_balance_notified
    FROM user_notification_preferences
    WHERE user_id = $1
    FOR UPDATE
    `,
    [userId],
  );

  if (prefRes.rows.length === 0) {
    return null;
  }

  const row = prefRes.rows[0];
  const enabled = Boolean(row.low_balance);
  const threshold = Number(row.low_balance_threshold_syp ?? 0);
  const alreadyNotified = Boolean(row.low_balance_notified);

  if (
    !enabled ||
    !Number.isFinite(threshold) ||
    threshold <= 0 ||
    newBalanceSyp > threshold ||
    alreadyNotified
  ) {
    return null;
  }

  await client.query(
    `
    UPDATE user_notification_preferences
    SET low_balance_notified = TRUE,
        updated_at = NOW()
    WHERE user_id = $1
    `,
    [userId],
  );

  const title = 'تنبيه: انخفاض رصيد حسابك';
  const body = `انخفض رصيدك الحالي إلى ${formatSypPlain(newBalanceSyp)} SYP (الحد التنبيهي: ${formatSypPlain(threshold)} SYP).`;
  const eventKey = params.dedupeContext
    ? `low_balance:${params.dedupeContext}`
    : `low_balance:${userId}:${Date.now()}`;

  const recorded = await recordTypedNotification(client, {
    userId,
    type: 'low_balance',
    title,
    body,
    eventKey,
  });

  if (!recorded.inserted) {
    return null;
  }

  return {
    userId,
    type: 'low_balance',
    title,
    body,
    notificationId: recorded.notificationId ?? undefined,
    route: 'deposit',
    data: {
      balanceSyp: String(newBalanceSyp),
      thresholdSyp: String(threshold),
    },
  };
}

function isPermanentInvalidTokenError(code?: string): boolean {
  return (
    code === 'messaging/registration-token-not-registered' ||
    code === 'messaging/invalid-registration-token'
  );
}

async function deactivateInvalidTokens(tokens: string[]): Promise<void> {
  if (tokens.length === 0) return;
  try {
    const db = await getDb();
    await db.query(
      `DELETE FROM user_fcm_tokens WHERE token = ANY($1::text[])`,
      [tokens],
    );
  } catch (err) {
    console.warn('Failed to prune invalid FCM tokens:', err);
  }
}

async function sendMulticastDataMessage(
  tokens: string[],
  payload: {
    type: NotificationType;
    title: string;
    body: string;
    notificationId?: number;
    route?: string;
    data?: Record<string, string>;
  },
): Promise<{sentCount: number; failedCount: number; skippedReason?: string}> {
  const uniqueTokens = Array.from(
    new Set(tokens.map((t) => t.trim()).filter((t) => t.length >= 20)),
  );
  if (uniqueTokens.length === 0) {
    return {sentCount: 0, failedCount: 0, skippedReason: 'no_tokens'};
  }

  const messaging = getFirebaseMessagingClient();
  if (!messaging) {
    return {sentCount: 0, failedCount: 0, skippedReason: 'fcm_not_configured'};
  }

  const route = payload.route?.trim() || ROUTE_BY_TYPE[payload.type];
  const baseData: Record<string, string> = {
    type: payload.type,
    title: payload.title,
    body: payload.body,
    route,
    ...(payload.notificationId ? {notificationId: String(payload.notificationId)} : {}),
    ...(payload.data ?? {}),
  };

  let sentCount = 0;
  let failedCount = 0;
  const invalidTokens: string[] = [];

  for (let i = 0; i < uniqueTokens.length; i += 500) {
    const batch = uniqueTokens.slice(i, i + 500);
    try {
      const response = await messaging.sendEachForMulticast({
        tokens: batch,
        data: baseData,
        android: {
          priority: 'high',
          ttl: 86_400 * 1000,
        },
      });
      sentCount += response.successCount;
      failedCount += response.failureCount;
      response.responses.forEach((resp, idx) => {
        if (!resp.success && isPermanentInvalidTokenError(resp.error?.code)) {
          invalidTokens.push(batch[idx]);
        }
      });
    } catch (err) {
      failedCount += batch.length;
      console.error('FCM sendEachForMulticast failed:', err);
    }
  }

  if (invalidTokens.length > 0) {
    await deactivateInvalidTokens(invalidTokens);
  }

  return {sentCount, failedCount};
}

export async function dispatchUserFcmNotification(
  payload: PendingFcmDispatch,
): Promise<{sentCount: number; failedCount: number; skippedReason?: string}> {
  try {
    const db = await getDb();
    const prefs = await getUserNotificationPreferences(db, payload.userId);
    if (!isPreferenceEnabledForType(prefs, payload.type)) {
      return {sentCount: 0, failedCount: 0, skippedReason: 'preference_disabled'};
    }

    const tokensRes = await db.query(
      `
      SELECT token
      FROM user_fcm_tokens
      WHERE user_id = $1 AND is_active = TRUE
      `,
      [payload.userId],
    );
    const tokens = tokensRes.rows.map((r) => String(r.token));
    return await sendMulticastDataMessage(tokens, payload);
  } catch (err) {
    console.error('dispatchUserFcmNotification error:', err);
    return {sentCount: 0, failedCount: 0, skippedReason: 'dispatch_error'};
  }
}

export async function dispatchPendingFcmNotifications(
  items: PendingFcmDispatch[],
): Promise<void> {
  if (items.length === 0) return;
  await Promise.allSettled(items.map((item) => dispatchUserFcmNotification(item)));
}

export async function dispatchBroadcastFcmNotifications(params: {
  userIds: number[];
  title: string;
  body: string;
  broadcastId: string;
}): Promise<{sentCount: number; failedCount: number; skippedReason?: string}> {
  if (params.userIds.length === 0) {
    return {sentCount: 0, failedCount: 0, skippedReason: 'no_recipients'};
  }

  try {
    const db = await getDb();
    const tokensRes = await db.query(
      `
      SELECT t.token
      FROM user_fcm_tokens t
      LEFT JOIN user_notification_preferences p ON p.user_id = t.user_id
      WHERE t.user_id = ANY($1::int[])
        AND t.is_active = TRUE
        AND COALESCE(p.public_broadcast, FALSE) = TRUE
      `,
      [params.userIds],
    );

    const tokens = tokensRes.rows.map((r) => String(r.token));
    return await sendMulticastDataMessage(tokens, {
      type: 'public_broadcast',
      title: params.title,
      body: params.body,
      route: 'notifications',
      data: {
        broadcastId: params.broadcastId,
      },
    });
  } catch (err) {
    console.error('dispatchBroadcastFcmNotifications error:', err);
    return {sentCount: 0, failedCount: 0, skippedReason: 'dispatch_error'};
  }
}

export function getPreferenceColumnForType(type: NotificationType): string {
  return PREF_COLUMN_BY_TYPE[type];
}
