import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import http from 'http';
import path from 'path';
import type {NextFunction, Request, Response} from 'express';
import {
  DatabaseNotConfiguredError,
  ensureDatabaseSchema,
  getDb,
  withTransaction,
  type SchemaVerificationResult,
} from './src/server/db.ts';
import {
  SupportChatHub,
  type SupportAuthenticatedUser,
} from './src/server/supportChat.ts';
import {
  GOOGLE_AUTHORIZE_URL,
  clearGoogleStateNonceCookie,
  consumeGoogleOAuthState,
  createGoogleOAuthState,
  exchangeGoogleCodeForProfile,
  extractGoogleStateNonceCookie,
  getGoogleOAuthConfig,
  GoogleNativeVerifyError,
  getGoogleRedirectUri,
  renderGoogleOAuthCallbackHtml,
  setGoogleStateNonceCookie,
  verifyGoogleNativeIdToken,
  type GoogleOAuthIntent,
} from './src/server/googleOAuth.ts';
import {
  checkAndRecordLowBalanceAlert,
  dispatchBroadcastFcmNotifications,
  dispatchPendingFcmNotifications,
  dispatchUserFcmNotification,
  getUserNotificationPreferences,
  recordTypedNotification,
  resetLowBalanceFlagIfAboveThreshold,
  upsertUserNotificationPreferences,
  type PendingFcmDispatch,
} from './src/server/fcm.ts';
import {
  applyProfitMargin,
  resolveProfitMarginForPrice,
} from './src/format.ts';
import {
  DepositOperationError,
  DepositVerificationService,
  mapHybridAdminDepositRow,
  mapHybridDepositRow,
  type QueryableClient,
} from './src/server/depositVerification.ts';
import type {
  AdminBroadcastAudience,
  AdminBroadcastItem,
  MaintenanceSettings,
  NewsTickerItem,
  NewsTickerSettings,
  ProfitMarginMode,
  ProfitMarginSettings,
  ProfitMarginTier,
} from './src/types.ts';

interface AuthenticatedUser {
  id: number;
  username: string;
  email: string;
  phone: string;
  balanceSyp: number;
  isAdmin: boolean;
  hasGoogle: boolean;
  hasPassword: boolean;
  googleEmail: string | null;
  authProvider: 'email' | 'google' | 'both';
  usernameRequired: boolean;
  createdAt: string;
}

interface AuthedRequest extends Request {
  user?: AuthenticatedUser;
  tokenHash?: string;
}

interface AdminAuthedRequest extends AuthedRequest {
  adminTokenHash?: string;
}

class EmailServiceNotConfiguredError extends Error {
  constructor() {
    super('RESEND_API_KEY is not configured');
    this.name = 'EmailServiceNotConfiguredError';
  }
}

class EmailDeliveryError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'EmailDeliveryError';
    this.statusCode = statusCode;
  }
}

const USERNAME_REGEX = /^[a-zA-Z0-9_.-]{3,30}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^[0-9+\-\s()]{0,24}$/;
const SIX_DIGIT_CODE_REGEX = /^\d{6}$/;
const MAX_CODE_ATTEMPTS = 5;
const SESSION_DAYS = 30;
const SESSION_TTL_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;
const SESSION_RENEW_THRESHOLD_MS = 15 * 24 * 60 * 60 * 1000;
const ADMIN_SESSION_HOURS = 12;
const ADMIN_SESSION_TTL_MS = ADMIN_SESSION_HOURS * 60 * 60 * 1000;
const ADMIN_SESSION_RENEW_THRESHOLD_MS = 4 * 60 * 60 * 1000;
const ADMIN_PIN_MIN_LENGTH = 6;
const ACCESS_TOKEN_DAYS = 1;
const ACCESS_TOKEN_TTL_MS = ACCESS_TOKEN_DAYS * 24 * 60 * 60 * 1000;
const ACCESS_TOKEN_MAX_AGE_SECONDS = ACCESS_TOKEN_DAYS * 24 * 60 * 60;
const REFRESH_TOKEN_DAYS = 30;
const REFRESH_TOKEN_TTL_MS = REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000;
const REFRESH_TOKEN_MAX_AGE_SECONDS = REFRESH_TOKEN_DAYS * 24 * 60 * 60;
const REFRESH_TOKEN_RENEW_THRESHOLD_MS = 15 * 24 * 60 * 60 * 1000;
const REFRESH_GRACE_WINDOW_MS = 15 * 1000;
const SESSION_COOKIE_NAME = 'nexin_session';
const REFRESH_COOKIE_NAME = 'nexin_refresh_session';
const ADMIN_COOKIE_NAME = 'nexin_admin_session';
const EPHEMERAL_TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32);
const inFlightDepositTxIds = new Set<string>();
const PRIMARY_FROM_ADDRESS = 'Nexin-Store <no-reply@nexin-store.top>';
const TESTING_FALLBACK_FROM_ADDRESS = 'Nexin-Store <onboarding@resend.dev>';

const ADMIN_PIN_MAX_ATTEMPTS = 5;
const ADMIN_PIN_LOCK_MS = 10 * 60 * 1000;
const PASSWORD_VERIFY_MAX_ATTEMPTS = 5;
const PASSWORD_VERIFY_LOCK_MS = 10 * 60 * 1000;

interface AttemptLockEntry {
  count: number;
  lockedUntil: number;
}

async function getPersistedLockState(key: string): Promise<AttemptLockEntry | null> {
  const db = await getDb();
  const res = await db.query(`SELECT value FROM app_settings WHERE key = $1 LIMIT 1`, [key]);
  if (res.rows.length === 0) return null;
  try {
    const parsed = JSON.parse(String(res.rows[0].value ?? '{}')) as Partial<AttemptLockEntry>;
    const count = Number(parsed.count ?? 0);
    const lockedUntil = Number(parsed.lockedUntil ?? 0);
    if (!Number.isFinite(count) || !Number.isFinite(lockedUntil)) return null;
    if (lockedUntil > 0 && lockedUntil <= Date.now()) {
      await db.query(`DELETE FROM app_settings WHERE key = $1`, [key]).catch(() => {});
      return null;
    }
    return {count, lockedUntil};
  } catch {
    return null;
  }
}

async function recordPersistedFailedAttempt(
  key: string,
  maxAttempts: number,
  lockMs: number,
): Promise<AttemptLockEntry> {
  const now = Date.now();
  return withTransaction(async (client) => {
    const res = await client.query(
      `SELECT value FROM app_settings WHERE key = $1 LIMIT 1 FOR UPDATE`,
      [key],
    );
    let prevCount = 0;
    if (res.rows.length > 0) {
      try {
        const parsed = JSON.parse(String(res.rows[0].value ?? '{}')) as Partial<AttemptLockEntry>;
        const lockedUntil = Number(parsed.lockedUntil ?? 0);
        const count = Number(parsed.count ?? 0);
        if (Number.isFinite(count) && Number.isFinite(lockedUntil) && lockedUntil <= now) {
          prevCount = lockedUntil > 0 ? 0 : count;
        }
      } catch {
        prevCount = 0;
      }
    }
    const nextCount = prevCount + 1;
    const nextEntry: AttemptLockEntry = {
      count: nextCount,
      lockedUntil: nextCount >= maxAttempts ? now + lockMs : 0,
    };
    await client.query(
      `
      INSERT INTO app_settings (key, value, updated_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
      `,
      [key, JSON.stringify(nextEntry)],
    );
    return nextEntry;
  });
}

async function clearPersistedLockState(key: string): Promise<void> {
  const db = await getDb();
  await db.query(`DELETE FROM app_settings WHERE key = $1`, [key]).catch(() => {});
}

function stripWrappingQuotes(raw: string): string {
  return raw.replace(/^["']+|["']+$/g, '').trim();
}

function getResendApiKey(): string {
  const raw = process.env.RESEND_API_KEY?.trim() ?? '';
  if (!raw) return '';
  const unquoted = stripWrappingQuotes(raw);
  return unquoted.replace(/^Bearer\s+/i, '').trim();
}

function getConfiguredAdminEmail(): string {
  const raw = process.env.ADMIN_EMAIL?.trim() ?? '';
  if (!raw) return '';
  return stripWrappingQuotes(raw).toLowerCase();
}

function isUserAdminEmail(email: string | null | undefined): boolean {
  const configured = getConfiguredAdminEmail();
  if (!configured || !email) return false;
  const normalized = email.trim().toLowerCase();
  const a = Buffer.from(normalized, 'utf8');
  const b = Buffer.from(configured, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function getScConfig(): {baseUrl: string; apiKey: string} {
  const rawUrl = process.env.SC_URL?.trim() || 'https://www.sc-store.top/api/v1';
  const baseUrl = stripWrappingQuotes(rawUrl).replace(/\/+$/, '');
  const rawKey = process.env.SC_API?.trim() ?? '';
  const apiKey = stripWrappingQuotes(rawKey)
    .replace(/^Bearer\s+/i, '')
    .trim();
  return {baseUrl, apiKey};
}

const depositVerificationService = new DepositVerificationService({
  query: async (text, params) => {
    const db = await getDb();
    return await db.query(text, params);
  },
  withTransaction: async <T>(fn: (client: QueryableClient) => Promise<T>) => {
    return await withTransaction(async (client) => fn(client));
  },
  getScConfig,
  onFcmDispatch: (dispatch) => {
    void dispatchUserFcmNotification(dispatch);
  },
});

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

let warnedMissingEncryptionKey = false;
function getTokenEncryptionKey(): Buffer {
  const configured =
    process.env.TOKEN_ENCRYPTION_KEY?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    '';
  if (configured) {
    return crypto
      .createHash('sha256')
      .update(stripWrappingQuotes(configured), 'utf8')
      .digest();
  }
  if (
    !warnedMissingEncryptionKey &&
    (process.env.NODE_ENV === 'production' ||
      process.env.npm_lifecycle_event === 'start')
  ) {
    warnedMissingEncryptionKey = true;
    console.warn(
      '[Security Warning] Neither TOKEN_ENCRYPTION_KEY nor SESSION_SECRET is configured; using an ephemeral in-memory key (sessions will reset on restart).',
    );
  }
  return EPHEMERAL_TOKEN_ENCRYPTION_KEY;
}

interface EncryptedLoginTokenPayload {
  v: 1;
  typ: 'access' | 'refresh';
  uid: number;
  jti: string;
  exp: number;
}

function encryptLoginToken(payload: EncryptedLoginTokenPayload): string {
  const key = getTokenEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `enc.v1.${iv.toString('base64url')}.${authTag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

function decryptLoginToken(
  rawToken: string,
  expectedType: 'access' | 'refresh',
): EncryptedLoginTokenPayload | null {
  if (!rawToken || !rawToken.startsWith('enc.v1.')) return null;
  const parts = rawToken.split('.');
  if (parts.length !== 5) return null;
  const [, , ivB64, tagB64, dataB64] = parts;
  if (!ivB64 || !tagB64 || !dataB64) return null;

  try {
    const iv = Buffer.from(ivB64, 'base64url');
    const authTag = Buffer.from(tagB64, 'base64url');
    const ciphertext = Buffer.from(dataB64, 'base64url');
    if (iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) {
      return null;
    }
    const key = getTokenEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    const parsed = JSON.parse(
      decrypted.toString('utf8'),
    ) as Partial<EncryptedLoginTokenPayload>;

    if (
      parsed.v !== 1 ||
      parsed.typ !== expectedType ||
      typeof parsed.uid !== 'number' ||
      !Number.isSafeInteger(parsed.uid) ||
      parsed.uid <= 0 ||
      typeof parsed.jti !== 'string' ||
      parsed.jti.length < 16 ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp) ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }

    return parsed as EncryptedLoginTokenPayload;
  } catch {
    return null;
  }
}

function constantTimeHashEquals(hashA: string, hashB: string): boolean {
  const bufA = Buffer.from(hashA, 'hex');
  const bufB = Buffer.from(hashB, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function generateSixDigitCode(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

const NS_ORDER_ALPHANUM =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function generateNsOrderNumber(): string {
  const numericPart = `${Date.now().toString().slice(-6)}${crypto.randomInt(10, 100)}`;
  let alphaPart = '';
  for (let i = 0; i < 11; i += 1) {
    alphaPart += NS_ORDER_ALPHANUM[crypto.randomInt(0, NS_ORDER_ALPHANUM.length)];
  }
  return `NS-${numericPart}${alphaPart}`;
}

function roundSypAmount(value: number, decimals = 10): number {
  if (!Number.isFinite(value)) return 0;
  const fixed = Number(value.toFixed(decimals));
  return Object.is(fixed, -0) ? 0 : fixed;
}

function formatSypAmount(value: number): string {
  const normalized = roundSypAmount(value, 10);
  if (!Number.isFinite(normalized) || normalized === 0) {
    return '0';
  }
  return normalized.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 10,
  });
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

function extractAllNamedCookiesFromHeader(
  cookieHeader: string | undefined,
  cookieName: string,
): string[] {
  if (!cookieHeader) return [];
  const results: string[] = [];
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (name !== cookieName) continue;
    const rawValue = part.slice(idx + 1).trim();
    if (!rawValue) continue;
    try {
      const decoded = decodeURIComponent(rawValue).trim();
      if (decoded.length > 0) results.push(decoded);
    } catch {
      if (rawValue.length > 0) results.push(rawValue);
    }
  }
  return results;
}

function extractNamedCookieFromHeader(
  cookieHeader: string | undefined,
  cookieName: string,
): string | null {
  const values = extractAllNamedCookiesFromHeader(cookieHeader, cookieName);
  if (values.length === 0) return null;
  if (values.length === 1) return values[0];

  if (cookieName === SESSION_COOKIE_NAME || cookieName === REFRESH_COOKIE_NAME) {
    const expectedType =
      cookieName === SESSION_COOKIE_NAME ? 'access' : 'refresh';
    let bestToken: string | null = null;
    let bestExp = -1;
    for (const candidate of values) {
      const decoded = decryptLoginToken(candidate, expectedType);
      if (decoded && decoded.exp > bestExp) {
        bestExp = decoded.exp;
        bestToken = candidate;
      }
    }
    if (bestToken) return bestToken;
  }

  return values[0];
}

function extractNamedCookieToken(req: Request, cookieName: string): string | null {
  return extractNamedCookieFromHeader(req.headers.cookie, cookieName);
}

function extractCookieToken(req: Request): string | null {
  return extractNamedCookieToken(req, SESSION_COOKIE_NAME);
}

function extractSessionToken(req: Request): {
  token: string;
  source: 'bearer' | 'cookie';
} | null {
  const bearer = extractBearerToken(req);
  if (bearer) {
    return {token: bearer, source: 'bearer'};
  }
  const cookieToken = extractCookieToken(req);
  if (cookieToken) {
    return {token: cookieToken, source: 'cookie'};
  }
  return null;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return forwardedProto === 'https';
}

function setNamedCookie(
  req: Request,
  res: Response,
  cookieName: string,
  rawToken: string,
  maxAgeSeconds = SESSION_DAYS * 24 * 60 * 60,
  options?: {partitioned?: boolean},
): void {
  const attrs = [
    `${cookieName}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    attrs.push('Secure', 'SameSite=None');
    if (options?.partitioned !== false) {
      attrs.push('Partitioned');
    }
  } else {
    attrs.push('SameSite=Lax');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

function clearNamedCookie(
  req: Request,
  res: Response,
  cookieName: string,
): void {
  const attrs = [
    `${cookieName}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    res.append(
      'Set-Cookie',
      [...attrs, 'Secure', 'SameSite=None'].join('; '),
    );
    res.append(
      'Set-Cookie',
      [...attrs, 'Secure', 'SameSite=None', 'Partitioned'].join('; '),
    );
  } else {
    res.append('Set-Cookie', [...attrs, 'SameSite=Lax'].join('; '));
  }
}

function setAuthCookies(
  req: Request,
  res: Response,
  tokens: {accessToken: string; refreshToken: string},
  options?: {partitioned?: boolean},
): void {
  setNamedCookie(
    req,
    res,
    SESSION_COOKIE_NAME,
    tokens.accessToken,
    ACCESS_TOKEN_MAX_AGE_SECONDS,
    options,
  );
  setNamedCookie(
    req,
    res,
    REFRESH_COOKIE_NAME,
    tokens.refreshToken,
    REFRESH_TOKEN_MAX_AGE_SECONDS,
    options,
  );
}

function clearSessionCookie(req: Request, res: Response): void {
  clearNamedCookie(req, res, SESSION_COOKIE_NAME);
  clearNamedCookie(req, res, REFRESH_COOKIE_NAME);
}

interface QueryableDb {
  query: (text: string, params?: unknown[]) => Promise<{rows: Record<string, unknown>[]}>;
}

async function createEncryptedSessionPair(
  dbClient: QueryableDb,
  userId: number,
  options?: {familyId?: string; refreshExpiresAt?: Date},
): Promise<{
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
  refreshTokenId: number;
  refreshTokenHash: string;
  accessTokenHash: string;
}> {
  const familyId = options?.familyId ?? crypto.randomBytes(16).toString('hex');
  const refreshExpiresAt =
    options?.refreshExpiresAt ?? new Date(Date.now() + REFRESH_TOKEN_TTL_MS);
  const refreshJti = crypto.randomBytes(32).toString('hex');
  const refreshTokenHash = hashToken(refreshJti);
  const encryptedRefreshToken = encryptLoginToken({
    v: 1,
    typ: 'refresh',
    uid: userId,
    jti: refreshJti,
    exp: refreshExpiresAt.getTime(),
  });

  const refreshInsert = await dbClient.query(
    `
    INSERT INTO refresh_tokens (token_hash, encrypted_token, user_id, family_id, expires_at)
    VALUES ($1, $2, $3, $4, $5)
    RETURNING id
    `,
    [refreshTokenHash, encryptedRefreshToken, userId, familyId, refreshExpiresAt],
  );
  const refreshTokenId = Number(refreshInsert.rows[0].id);

  const accessExpiresAt = new Date(Date.now() + ACCESS_TOKEN_TTL_MS);
  const accessJti = crypto.randomBytes(32).toString('hex');
  const accessTokenHash = hashToken(accessJti);
  const encryptedAccessToken = encryptLoginToken({
    v: 1,
    typ: 'access',
    uid: userId,
    jti: accessJti,
    exp: accessExpiresAt.getTime(),
  });

  await dbClient.query(
    `
    INSERT INTO sessions (token_hash, encrypted_token, refresh_token_id, user_id, expires_at)
    VALUES ($1, $2, $3, $4, $5)
    `,
    [accessTokenHash, encryptedAccessToken, refreshTokenId, userId, accessExpiresAt],
  );

  return {
    accessToken: encryptedAccessToken,
    refreshToken: encryptedRefreshToken,
    accessExpiresAt,
    refreshExpiresAt,
    refreshTokenId,
    refreshTokenHash,
    accessTokenHash,
  };
}

async function revokeUserAuthTokens(
  dbClient: QueryableDb,
  userId: number,
): Promise<void> {
  await dbClient.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
  await dbClient.query(`DELETE FROM refresh_tokens WHERE user_id = $1`, [
    userId,
  ]);
}

function hasValidCookieMutationOrigin(req: Request): boolean {
  const expectedHost = String(
    req.headers['x-forwarded-host'] ?? req.headers.host ?? '',
  )
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (!expectedHost) return false;

  const originHeader = String(req.headers.origin ?? '').trim();
  if (originHeader) {
    try {
      return new URL(originHeader).host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
  }

  const refererHeader = String(req.headers.referer ?? '').trim();
  if (refererHeader) {
    try {
      return new URL(refererHeader).host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
  }

  const requestedWith = String(req.headers['x-requested-with'] ?? '')
    .trim()
    .toLowerCase();
  return requestedWith === 'xmlhttprequest' || requestedWith === 'nexinstore';
}

function deriveAuthFlags(row: {
  google_sub?: unknown;
  google_email?: unknown;
  password_enabled?: unknown;
  has_password_hash?: unknown;
  password_hash?: unknown;
}): {
  hasGoogle: boolean;
  hasPassword: boolean;
  googleEmail: string | null;
  authProvider: 'email' | 'google' | 'both';
} {
  const hasGoogle =
    typeof row.google_sub === 'string' && row.google_sub.trim().length > 0;
  const passwordEnabledFlag =
    row.password_enabled === undefined || row.password_enabled === null
      ? true
      : Boolean(row.password_enabled);
  const hasHash =
    row.has_password_hash !== undefined && row.has_password_hash !== null
      ? Boolean(row.has_password_hash)
      : row.password_hash !== undefined && row.password_hash !== null
        ? String(row.password_hash).length > 0
        : true;
  const hasPassword = passwordEnabledFlag && hasHash;
  const googleEmail =
    typeof row.google_email === 'string' && row.google_email.trim().length > 0
      ? row.google_email.trim()
      : null;
  const authProvider: 'email' | 'google' | 'both' =
    hasGoogle && hasPassword ? 'both' : hasGoogle ? 'google' : 'email';
  return {hasGoogle, hasPassword, googleEmail, authProvider};
}

function mapUserRow(row: {
  id: number;
  username: string;
  email: string;
  phone?: string | null;
  balance_syp: string | number;
  google_sub?: string | null;
  google_email?: string | null;
  password_enabled?: boolean | null;
  has_password_hash?: boolean | null;
  password_hash?: string | null;
  username_required?: boolean | null;
  created_at: Date | string;
}): AuthenticatedUser {
  const {hasGoogle, hasPassword, googleEmail, authProvider} =
    deriveAuthFlags(row);
  return {
    id: Number(row.id),
    username: row.username,
    email: row.email,
    phone: typeof row.phone === 'string' ? row.phone : '',
    balanceSyp: Number(row.balance_syp),
    isAdmin: isUserAdminEmail(row.email),
    hasGoogle,
    hasPassword,
    googleEmail,
    authProvider,
    usernameRequired: Boolean(row.username_required),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function mapAdminUserRow(row: Record<string, unknown>) {
  const email = String(row.email ?? '');
  const {hasGoogle, hasPassword, googleEmail, authProvider} =
    deriveAuthFlags(row);
  return {
    id: Number(row.id),
    username: String(row.username ?? ''),
    email,
    phone: typeof row.phone === 'string' ? row.phone : '',
    balanceSyp: Number(row.balance_syp ?? 0),
    isBanned: Boolean(row.is_banned),
    bannedAt: row.banned_at
      ? new Date(String(row.banned_at)).toISOString()
      : null,
    isAdmin: isUserAdminEmail(email),
    hasGoogle,
    hasPassword,
    googleEmail,
    authProvider,
    usernameRequired: Boolean(row.username_required),
    depositsCount: Number(row.deposits_count ?? 0),
    approvedDepositsSyp: Number(row.approved_deposits_syp ?? 0),
    ordersCount: Number(row.orders_count ?? 0),
    createdAt: new Date(String(row.created_at)).toISOString(),
  };
}

function sanitizeHttpUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

function normalizeOrderStatus(
  raw: unknown,
): 'processing' | 'completed' | 'rejected' {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (
    val === 'completed' ||
    val === 'complete' ||
    val === 'success' ||
    val === 'delivered' ||
    val === 'approved' ||
    val === 'done' ||
    val === 'مكتمل' ||
    val === 'مكتملة'
  ) {
    return 'completed';
  }
  if (
    val === 'rejected' ||
    val === 'declined' ||
    val === 'failed' ||
    val === 'fail' ||
    val === 'cancelled' ||
    val === 'canceled' ||
    val === 'cancel' ||
    val === 'refunded' ||
    val === 'refund' ||
    val === 'returned' ||
    val === 'expired' ||
    val === 'error' ||
    val === 'مرفوض' ||
    val === 'مرفوضة' ||
    val === 'ملغي' ||
    val === 'ملغى' ||
    val === 'فشل'
  ) {
    return 'rejected';
  }
  return 'processing';
}

function parseDynamicFields(rawFields: unknown): Record<string, string> {
  const dynamicFields: Record<string, string> = {};
  if (rawFields && typeof rawFields === 'object' && !Array.isArray(rawFields)) {
    for (const [k, v] of Object.entries(rawFields as Record<string, unknown>)) {
      if (v !== null && v !== undefined) {
        dynamicFields[k] = String(v);
      }
    }
  }
  return dynamicFields;
}

function mapOrderRow(row: Record<string, unknown>) {
  return {
    id: Number(row.id),
    orderNumber: String(row.ns_order_number ?? ''),
    title: String(row.title ?? ''),
    serviceName: String(row.service_name ?? ''),
    packageName: String(row.package_name ?? ''),
    productId:
      row.product_id !== null && row.product_id !== undefined
        ? Number(row.product_id)
        : null,
    sectionId: String(row.section_id ?? ''),
    qty: Number(row.qty ?? 1),
    amountSyp: Number(row.amount_syp ?? 0),
    status: normalizeOrderStatus(row.status),
    refunded: Boolean(row.refunded),
    digitalCode:
      typeof row.digital_code === 'string' && row.digital_code.trim().length > 0
        ? row.digital_code.trim()
        : null,
    dynamicFields: parseDynamicFields(row.dynamic_fields),
    createdAt: new Date(String(row.created_at)).toISOString(),
  };
}

function mapAdminOrderRow(row: Record<string, unknown>) {
  return {
    id: Number(row.id),
    nsOrderNumber: String(row.ns_order_number ?? ''),
    scOrderNumber: String(row.order_number ?? ''),
    title: String(row.title ?? ''),
    serviceName: String(row.service_name ?? ''),
    packageName: String(row.package_name ?? ''),
    productId:
      row.product_id !== null && row.product_id !== undefined
        ? Number(row.product_id)
        : null,
    sectionId: String(row.section_id ?? ''),
    qty: Number(row.qty ?? 1),
    amountSyp: Number(row.amount_syp ?? 0),
    status: normalizeOrderStatus(row.status),
    digitalCode:
      typeof row.digital_code === 'string' && row.digital_code.trim().length > 0
        ? row.digital_code.trim()
        : null,
    dynamicFields: parseDynamicFields(row.dynamic_fields),
    refunded: Boolean(row.refunded),
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: row.updated_at
      ? new Date(String(row.updated_at)).toISOString()
      : new Date(String(row.created_at)).toISOString(),
    userId: Number(row.user_id),
    username: String(row.username ?? ''),
    userEmail: String(row.user_email ?? ''),
    userPhone: String(row.user_phone ?? ''),
    userBalanceSyp: Number(row.user_balance_syp ?? 0),
    userIsBanned: Boolean(row.user_is_banned),
    userCreatedAt: row.user_created_at
      ? new Date(String(row.user_created_at)).toISOString()
      : '',
  };
}

async function getAdminPinState(): Promise<{
  envPin: string;
  claimedHash: string | null;
  needsSetup: boolean;
}> {
  const rawEnvPin =
    process.env.ADMIN_PIN?.trim() || process.env.ADMIN_PASSCODE?.trim() || '';
  const envPin = rawEnvPin ? stripWrappingQuotes(rawEnvPin) : '';
  if (envPin) {
    return {envPin, claimedHash: null, needsSetup: false};
  }
  const db = await getDb();
  const res = await db.query(
    `
    SELECT key, value
    FROM app_settings
    WHERE key IN ('admin_pin_hash', 'admin_passcode_hash')
    ORDER BY CASE WHEN key = 'admin_pin_hash' THEN 0 ELSE 1 END
    LIMIT 1
    `,
  );
  const claimedHash =
    res.rows.length > 0 ? String(res.rows[0].value ?? '') : null;
  return {
    envPin: '',
    claimedHash: claimedHash || null,
    needsSetup: !claimedHash,
  };
}

function extractAdminToken(req: Request): {
  token: string;
  source: 'header' | 'cookie';
} | null {
  const headerVal = String(req.headers['x-admin-token'] ?? '').trim();
  if (headerVal.length > 0) {
    return {token: headerVal, source: 'header'};
  }
  const cookieToken = extractNamedCookieToken(req, ADMIN_COOKIE_NAME);
  if (cookieToken) {
    return {token: cookieToken, source: 'cookie'};
  }
  return null;
}

async function resolveAuthenticatedUserSession(
  req: Request,
  res: Response,
): Promise<{
  user: AuthenticatedUser;
  tokenHash: string;
  source: 'bearer' | 'cookie';
} | null> {
  const extracted = extractSessionToken(req);
  if (!extracted) return null;

  const decoded = decryptLoginToken(extracted.token, 'access');
  if (!decoded) {
    if (extracted.source === 'cookie') {
      clearNamedCookie(req, res, SESSION_COOKIE_NAME);
    }
    return null;
  }

  const tokenHash = hashToken(decoded.jti);
  const db = await getDb();
  const result = await db.query(
    `
    SELECT u.id, u.username, u.email, u.phone, u.balance_syp, u.is_banned, u.created_at,
           u.google_sub, u.google_email, u.password_enabled,
           (COALESCE(u.password_hash, '') <> '') AS has_password_hash,
           u.username_required,
           s.expires_at, s.encrypted_token, rt.revoked_at AS refresh_revoked_at, rt.expires_at AS refresh_expires_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN refresh_tokens rt ON rt.id = s.refresh_token_id
    WHERE s.token_hash = $1 AND s.user_id = $2 AND s.expires_at > NOW()
    LIMIT 1
    `,
    [tokenHash, decoded.uid],
  );

  if (result.rows.length === 0) {
    if (extracted.source === 'cookie') {
      clearNamedCookie(req, res, SESSION_COOKIE_NAME);
    }
    return null;
  }

  const row = result.rows[0];
  if (
    !row.encrypted_token ||
    row.refresh_revoked_at !== null ||
    (row.refresh_expires_at &&
      new Date(row.refresh_expires_at).getTime() <= Date.now())
  ) {
    if (extracted.source === 'cookie') {
      clearNamedCookie(req, res, SESSION_COOKIE_NAME);
    }
    return null;
  }

  if (Boolean(row.is_banned)) {
    await revokeUserAuthTokens(db, Number(row.id)).catch(() => {});
    if (extracted.source === 'cookie') {
      clearSessionCookie(req, res);
    }
    return null;
  }

  return {
    user: mapUserRow(row as Parameters<typeof mapUserRow>[0]),
    tokenHash,
    source: extracted.source,
  };
}

async function verifyUserAccessToken(
  rawToken: string,
): Promise<SupportAuthenticatedUser | null> {
  const decoded = decryptLoginToken(rawToken, 'access');
  if (!decoded) return null;
  const tokenHash = hashToken(decoded.jti);
  const db = await getDb();
  const result = await db.query(
    `
    SELECT u.id, u.username, u.email, u.phone, u.balance_syp, u.is_banned, u.created_at,
           u.google_sub, u.google_email, u.password_enabled,
           (COALESCE(u.password_hash, '') <> '') AS has_password_hash,
           u.username_required,
           s.expires_at, s.encrypted_token, rt.revoked_at AS refresh_revoked_at, rt.expires_at AS refresh_expires_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN refresh_tokens rt ON rt.id = s.refresh_token_id
    WHERE s.token_hash = $1 AND s.user_id = $2 AND s.expires_at > NOW()
    LIMIT 1
    `,
    [tokenHash, decoded.uid],
  );
  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  if (
    !row.encrypted_token ||
    row.refresh_revoked_at !== null ||
    (row.refresh_expires_at &&
      new Date(row.refresh_expires_at).getTime() <= Date.now())
  ) {
    return null;
  }
  if (Boolean(row.is_banned)) {
    await revokeUserAuthTokens(db, Number(row.id)).catch(() => {});
    return null;
  }
  if (Boolean(row.username_required)) {
    return null;
  }
  return mapUserRow(row as Parameters<typeof mapUserRow>[0]);
}

async function verifyAdminPinToken(
  rawAdminToken: string,
  user: SupportAuthenticatedUser,
): Promise<boolean> {
  if (!isUserAdminEmail(user.email)) return false;
  const trimmed = rawAdminToken.trim();
  if (!trimmed) return false;
  const tokenHash = hashToken(trimmed);
  const db = await getDb();
  const result = await db.query(
    `SELECT token_hash FROM admin_sessions WHERE token_hash = $1 AND expires_at > NOW() LIMIT 1`,
    [tokenHash],
  );
  return result.rows.length > 0;
}

async function requireAdminUser(
  req: AdminAuthedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const method = req.method.toUpperCase();
    const isMutation =
      method === 'POST' ||
      method === 'PUT' ||
      method === 'PATCH' ||
      method === 'DELETE';

    const resolved = await resolveAuthenticatedUserSession(req, res);
    if (!resolved) {
      res.status(401).json({
        error: 'يرجى تسجيل الدخول بحساب الإدارة أولاً للوصول إلى لوحة التحكم.',
      });
      return;
    }

    if (
      resolved.source === 'cookie' &&
      isMutation &&
      !hasValidCookieMutationOrigin(req)
    ) {
      res.status(403).json({error: 'طلب غير مصرح به'});
      return;
    }

    if (!isUserAdminEmail(resolved.user.email)) {
      clearNamedCookie(req, res, ADMIN_COOKIE_NAME);
      res.status(403).json({
        error: 'غير مصرح بالوصول — هذه اللوحة مخصصة لحساب الإدارة المعيّن فقط.',
      });
      return;
    }

    req.user = resolved.user;
    req.tokenHash = resolved.tokenHash;
    next();
  } catch (err) {
    next(err);
  }
}

async function requireAdminAuth(
  req: AdminAuthedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const method = req.method.toUpperCase();
    const isMutation =
      method === 'POST' ||
      method === 'PUT' ||
      method === 'PATCH' ||
      method === 'DELETE';

    const resolved = await resolveAuthenticatedUserSession(req, res);
    if (!resolved) {
      res.status(401).json({
        error: 'يرجى تسجيل الدخول بحساب الإدارة أولاً للوصول إلى لوحة التحكم.',
      });
      return;
    }

    if (
      resolved.source === 'cookie' &&
      isMutation &&
      !hasValidCookieMutationOrigin(req)
    ) {
      res.status(403).json({error: 'طلب غير مصرح به'});
      return;
    }

    if (!isUserAdminEmail(resolved.user.email)) {
      clearNamedCookie(req, res, ADMIN_COOKIE_NAME);
      res.status(403).json({
        error: 'غير مصرح بالوصول — هذه اللوحة مخصصة لحساب الإدارة المعيّن فقط.',
      });
      return;
    }

    req.user = resolved.user;
    req.tokenHash = resolved.tokenHash;

    const extractedAdmin = extractAdminToken(req);
    if (!extractedAdmin) {
      res.status(401).json({error: 'يرجى إدخال رمز PIN للوصول إلى لوحة التحكم'});
      return;
    }

    if (
      extractedAdmin.source === 'cookie' &&
      isMutation &&
      !hasValidCookieMutationOrigin(req)
    ) {
      res.status(403).json({error: 'طلب غير مصرح به'});
      return;
    }

    const tokenHash = hashToken(extractedAdmin.token);
    const db = await getDb();
    const result = await db.query(
      `SELECT token_hash, expires_at FROM admin_sessions WHERE token_hash = $1 AND user_id = $2 AND expires_at > NOW() LIMIT 1`,
      [tokenHash, req.user!.id],
    );

    if (result.rows.length === 0) {
      if (extractedAdmin.source === 'cookie') {
        clearNamedCookie(req, res, ADMIN_COOKIE_NAME);
      }
      res.status(401).json({error: 'انتهت جلسة لوحة التحكم، يرجى إدخال رمز PIN مجدداً'});
      return;
    }

    const expiresAtMs = new Date(result.rows[0].expires_at).getTime();
    if (
      Number.isFinite(expiresAtMs) &&
      expiresAtMs - Date.now() < ADMIN_SESSION_RENEW_THRESHOLD_MS
    ) {
      const nextExpiresAt = new Date(Date.now() + ADMIN_SESSION_TTL_MS);
      await db
        .query(`UPDATE admin_sessions SET expires_at = $1 WHERE token_hash = $2 AND user_id = $3`, [
          nextExpiresAt,
          tokenHash,
          req.user!.id,
        ])
        .catch(() => {});
      if (extractedAdmin.source === 'cookie') {
        setNamedCookie(req, res, ADMIN_COOKIE_NAME, extractedAdmin.token);
      }
    }

    req.adminTokenHash = tokenHash;
    next();
  } catch (err) {
    next(err);
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildCodeEmailHtml(params: {
  heading: string;
  intro: string;
  code: string;
  expiryText: string;
}): string {
  const safeHeading = escapeHtml(params.heading);
  const safeIntro = escapeHtml(params.intro);
  const safeCode = escapeHtml(params.code);
  const safeExpiryText = escapeHtml(params.expiryText);
  return `
    <div dir="rtl" style="font-family: 'Segoe UI', Tahoma, Arial, sans-serif; background-color: #fcfbf8; padding: 32px 16px; color: #161410;">
      <div style="max-width: 480px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e3d7b8; border-radius: 16px; padding: 28px;">
        <div style="font-size: 20px; font-weight: 700; color: #161410; margin-bottom: 16px;">
          Nexin<span style="color: #9a6f1a;">-Store</span>
        </div>
        <h2 style="font-size: 17px; margin: 0 0 10px 0; color: #161410;">${safeHeading}</h2>
        <p style="font-size: 14px; line-height: 1.7; color: #655942; margin: 0 0 20px 0;">${safeIntro}</p>
        <div dir="ltr" style="background-color: #faf7ef; border: 1px solid #e3d7b8; border-radius: 12px; padding: 16px; text-align: center; font-size: 28px; font-weight: 700; letter-spacing: 6px; color: #9a6f1a; margin-bottom: 18px;">
          ${safeCode}
        </div>
        <p style="font-size: 12px; color: #655942; margin: 0;">${safeExpiryText}</p>
      </div>
    </div>
  `;
}

interface ResendApiResult {
  ok: boolean;
  status: number;
  id?: string;
  errorName?: string;
  errorMessage?: string;
  rawDetails?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryDelayMs(retryAfterHeader: string | null, attempt: number): number {
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(Math.max(seconds * 1000, 300), 3000);
    }
  }
  return 600 * attempt;
}

async function postEmailToResend(params: {
  apiKey: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey: string;
}): Promise<ResendApiResult> {
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${params.apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': params.idempotencyKey,
        },
        body: JSON.stringify({
          from: params.from,
          to: [params.to],
          subject: params.subject,
          text: params.text,
          html: params.html,
        }),
        signal: AbortSignal.timeout(15_000),
      });

      const rawDetails = await response.text().catch(() => '');
      let parsed: {id?: unknown; name?: unknown; message?: unknown} | null = null;
      if (rawDetails) {
        try {
          parsed = JSON.parse(rawDetails) as {
            id?: unknown;
            name?: unknown;
            message?: unknown;
          };
        } catch {
          parsed = null;
        }
      }

      if (response.ok) {
        return {
          ok: true,
          status: response.status,
          id: typeof parsed?.id === 'string' ? parsed.id : undefined,
        };
      }

      const errorName = typeof parsed?.name === 'string' ? parsed.name : '';
      const errorMessage =
        typeof parsed?.message === 'string' ? parsed.message : '';
      const isQuotaExceeded = /quota|daily|monthly/i.test(errorMessage);
      const isTransient =
        (response.status === 429 && !isQuotaExceeded) ||
        response.status >= 500;

      if (isTransient && attempt < maxAttempts) {
        const delayMs = parseRetryDelayMs(
          response.headers.get('retry-after'),
          attempt,
        );
        await sleep(delayMs);
        continue;
      }

      return {
        ok: false,
        status: response.status,
        errorName,
        errorMessage,
        rawDetails,
      };
    } catch (err) {
      if (attempt < maxAttempts) {
        await sleep(600 * attempt);
        continue;
      }
      console.error('Resend network error:', err);
      return {
        ok: false,
        status: 504,
        errorName: 'network_error',
        errorMessage: err instanceof Error ? err.message : 'Network error',
      };
    }
  }

  return {ok: false, status: 502};
}

function mapResendErrorToArabic(result: ResendApiResult): EmailDeliveryError {
  const msg = (result.errorMessage ?? '').toLowerCase();
  const name = (result.errorName ?? '').toLowerCase();

  if (
    result.status === 401 ||
    name === 'invalid_api_key' ||
    name === 'missing_api_key' ||
    msg.includes('api key')
  ) {
    return new EmailDeliveryError(
      'مفتاح Resend API غير صالح. يرجى التحقق من RESEND_API_KEY في متغيرات البيئة.',
      502,
    );
  }

  if (result.status === 403 && (msg.includes('not verified') || msg.includes('verify your domain'))) {
    return new EmailDeliveryError(
      'نطاق الإرسال nexin-store.top غير موثّق بعد في حساب Resend. يرجى توثيق النطاق من لوحة Resend ليتم الإرسال لجميع المستخدمين.',
      502,
    );
  }

  if (result.status === 403 && (msg.includes('testing emails') || msg.includes('own email'))) {
    return new EmailDeliveryError(
      'نطاق الإرسال nexin-store.top غير موثّق بعد في حساب Resend، ولا يمكن الإرسال لعناوين أخرى حتى إتمام التوثيق.',
      502,
    );
  }

  if (result.status === 422 || name === 'validation_error') {
    return new EmailDeliveryError(
      'تعذر إرسال البريد لأن عنوان البريد الإلكتروني المدخل غير مقبول من خدمة Resend.',
      400,
    );
  }

  if (result.status === 429) {
    if (msg.includes('quota') || msg.includes('daily') || msg.includes('monthly')) {
      return new EmailDeliveryError(
        'تم تجاوز حد الإرسال اليومي أو الشهري المسموح به في حساب Resend.',
        503,
      );
    }
    return new EmailDeliveryError(
      'تم إرسال طلبات كثيرة خلال وقت قصير، يرجى الانتظار لحظات ثم المحاولة مجدداً.',
      429,
    );
  }

  if (result.status >= 500) {
    return new EmailDeliveryError(
      'تعذر الاتصال بخدمة البريد Resend حالياً، يرجى المحاولة بعد قليل.',
      502,
    );
  }

  return new EmailDeliveryError(
    'تعذر إرسال رمز التحقق عبر Resend. تأكد من صلاحية المفتاح وإعدادات المرسل.',
    502,
  );
}

async function sendResendEmail(payload: {
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey?: string;
}): Promise<void> {
  const apiKey = getResendApiKey();
  if (!apiKey) {
    throw new EmailServiceNotConfiguredError();
  }

  const baseKey = payload.idempotencyKey ?? crypto.randomUUID();
  const primaryResult = await postEmailToResend({
    apiKey,
    from: PRIMARY_FROM_ADDRESS,
    to: payload.to,
    subject: payload.subject,
    text: payload.text,
    html: payload.html,
    idempotencyKey: baseKey,
  });

  if (primaryResult.ok) {
    return;
  }

  console.error(
    'Resend API primary send error:',
    primaryResult.status,
    primaryResult.errorName,
    primaryResult.errorMessage || primaryResult.rawDetails,
  );

  const primaryMsg = (primaryResult.errorMessage ?? '').toLowerCase();
  const isDomainUnverified =
    primaryResult.status === 403 &&
    (primaryMsg.includes('not verified') ||
      primaryMsg.includes('verify your domain') ||
      (primaryMsg.includes('domain') && !primaryMsg.includes('testing emails')));

  if (isDomainUnverified) {
    const fallbackResult = await postEmailToResend({
      apiKey,
      from: TESTING_FALLBACK_FROM_ADDRESS,
      to: payload.to,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
      idempotencyKey: `${baseKey}-fallback`,
    });

    if (fallbackResult.ok) {
      return;
    }

    console.error(
      'Resend API fallback send error:',
      fallbackResult.status,
      fallbackResult.errorName,
      fallbackResult.errorMessage || fallbackResult.rawDetails,
    );
    throw mapResendErrorToArabic(fallbackResult);
  }

  throw mapResendErrorToArabic(primaryResult);
}

const USERNAME_GATE_ALLOWED_PATHS = new Set([
  '/api/auth/me',
  '/api/auth/logout',
  '/api/auth/refresh',
  '/api/account/username',
]);

async function requireAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const extracted = extractSessionToken(req);
    if (!extracted) {
      res.status(401).json({error: 'يرجى تسجيل الدخول أولاً'});
      return;
    }

    const method = req.method.toUpperCase();
    if (
      extracted.source === 'cookie' &&
      (method === 'POST' ||
        method === 'PUT' ||
        method === 'PATCH' ||
        method === 'DELETE') &&
      !hasValidCookieMutationOrigin(req)
    ) {
      res.status(403).json({error: 'طلب غير مصرح به'});
      return;
    }

    const decoded = decryptLoginToken(extracted.token, 'access');
    if (!decoded) {
      if (extracted.source === 'cookie') {
        clearNamedCookie(req, res, SESSION_COOKIE_NAME);
      }
      res.status(401).json({error: 'انتهت صلاحية التوكن، يرجى التحديث أو تسجيل الدخول'});
      return;
    }

    const tokenHash = hashToken(decoded.jti);
    const db = await getDb();
    const result = await db.query(
      `
      SELECT u.id, u.username, u.email, u.phone, u.balance_syp, u.is_banned, u.created_at,
             u.google_sub, u.google_email, u.password_enabled,
             (COALESCE(u.password_hash, '') <> '') AS has_password_hash,
             u.username_required,
             s.expires_at, s.encrypted_token, rt.revoked_at AS refresh_revoked_at, rt.expires_at AS refresh_expires_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      LEFT JOIN refresh_tokens rt ON rt.id = s.refresh_token_id
      WHERE s.token_hash = $1 AND s.user_id = $2 AND s.expires_at > NOW()
      LIMIT 1
      `,
      [tokenHash, decoded.uid],
    );

    if (result.rows.length === 0) {
      if (extracted.source === 'cookie') {
        clearNamedCookie(req, res, SESSION_COOKIE_NAME);
      }
      res.status(401).json({error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول'});
      return;
    }

    const row = result.rows[0];
    if (
      !row.encrypted_token ||
      row.refresh_revoked_at !== null ||
      (row.refresh_expires_at &&
        new Date(row.refresh_expires_at).getTime() <= Date.now())
    ) {
      if (extracted.source === 'cookie') {
        clearNamedCookie(req, res, SESSION_COOKIE_NAME);
      }
      res.status(401).json({error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول'});
      return;
    }

    if (Boolean(row.is_banned)) {
      await revokeUserAuthTokens(db, Number(row.id)).catch(() => {});
      if (extracted.source === 'cookie') {
        clearSessionCookie(req, res);
      }
      res.status(403).json({error: 'تم حظر هذا الحساب من قبل الإدارة.'});
      return;
    }

    const mappedUser = mapUserRow(row as Parameters<typeof mapUserRow>[0]);
    const maintenance = await getMaintenanceSettings();
    if (maintenance.enabled && !isUserAdminEmail(mappedUser.email)) {
      res.status(503).json({
        error: maintenance.message,
        maintenance: true,
        maintenanceMessage: maintenance.message,
      });
      return;
    }

    if (
      mappedUser.usernameRequired &&
      !USERNAME_GATE_ALLOWED_PATHS.has(req.path)
    ) {
      res.status(403).json({
        error: 'يرجى تعيين اسم مستخدم لحسابك أولاً للمتابعة إلى المتجر.',
        code: 'USERNAME_REQUIRED',
      });
      return;
    }

    req.user = mappedUser;
    req.tokenHash = tokenHash;
    next();
  } catch (err) {
    next(err);
  }
}

class ScUpstreamError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'ScUpstreamError';
    this.statusCode = statusCode;
  }
}

const DEFAULT_CATALOG_SYNC_INTERVAL_MINUTES = 60;
const MIN_CATALOG_SYNC_INTERVAL_MINUTES = 1;
const MAX_CATALOG_SYNC_INTERVAL_MINUTES = 10080;
const CATALOG_SYNC_INTERVAL_SETTING_KEY = 'catalog_sync_interval_minutes';
const CATALOG_SYNC_STATE_SETTING_KEY = 'catalog_sync_state';
const PROFIT_MARGIN_SETTING_KEY = 'profit_margin_settings';
const CATALOG_CACHE_SECTIONS_KEY = 'sections';
const CATALOG_CACHE_PAYMENT_METHODS_KEY = 'payment-methods';
const CATALOG_CACHE_SECTION_PRODUCTS_PREFIX = 'section-products:';
const NEWS_TICKER_SETTING_KEY = 'news_ticker_settings';
const MAINTENANCE_SETTING_KEY = 'maintenance_settings';
const BROADCAST_HISTORY_SETTING_KEY = 'admin_broadcast_history';
const DEFAULT_MAINTENANCE_MESSAGE =
  'الخدمة قيد الصيانة حالياً لتطوير وتحسين الخدمات، يرجى المحاولة بعد قليل.';
const LEGACY_DEFAULT_MAINTENANCE_MESSAGE =
  'الموقع قيد الصيانة حالياً لتطوير وتحسين الخدمات، يرجى المحاولة بعد قليل.';

const MIN_NEWS_TICKER_SPEED = 15;
const MAX_NEWS_TICKER_SPEED = 250;
const DEFAULT_NEWS_TICKER_SPEED = 75;

const DEFAULT_PROFIT_MARGIN_SETTINGS: ProfitMarginSettings = {
  mode: 'fixed',
  fixedPercent: 0,
  tiers: [{id: 'tier-1', minPrice: 0, maxPrice: 1000, percent: 15}],
  updatedAt: null,
};

const DEFAULT_NEWS_TICKER_SETTINGS: NewsTickerSettings = {
  enabled: true,
  speedPxPerSec: DEFAULT_NEWS_TICKER_SPEED,
  items: [
    {
      id: 'news-1',
      text: 'أهلاً بكم في متجر Nexin-Store — شحن فوري وآمن لجميع الألعاب والتطبيقات والبطاقات الرقمية.',
      isActive: true,
    },
  ],
  updatedAt: null,
};

const DEFAULT_MAINTENANCE_SETTINGS: MaintenanceSettings = {
  enabled: false,
  message: DEFAULT_MAINTENANCE_MESSAGE,
  updatedAt: null,
};

let memoryProfitMarginSettings: ProfitMarginSettings | null = null;
let memoryNewsTickerSettings: NewsTickerSettings | null = null;
let memoryMaintenanceSettings: MaintenanceSettings | null = null;
let closeNonAdminSupportSockets: (() => void) | null = null;

function normalizeMaintenanceSettings(raw: unknown): MaintenanceSettings {
  if (!raw || typeof raw !== 'object') {
    return {...DEFAULT_MAINTENANCE_SETTINGS};
  }
  const obj = raw as Record<string, unknown>;
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : false;
  const rawMessage =
    typeof obj.message === 'string'
      ? obj.message.replace(/\s+/g, ' ').trim().slice(0, 500)
      : '';
  return {
    enabled,
    message:
      !rawMessage || rawMessage === LEGACY_DEFAULT_MAINTENANCE_MESSAGE
        ? DEFAULT_MAINTENANCE_MESSAGE
        : rawMessage,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : null,
  };
}

async function getMaintenanceSettings(): Promise<MaintenanceSettings> {
  if (memoryMaintenanceSettings) {
    return memoryMaintenanceSettings;
  }
  try {
    const db = await getDb();
    const res = await db.query(
      `SELECT value, updated_at FROM app_settings WHERE key = $1 LIMIT 1`,
      [MAINTENANCE_SETTING_KEY],
    );
    if (res.rows.length > 0) {
      const parsed = JSON.parse(String(res.rows[0].value)) as Record<
        string,
        unknown
      >;
      const normalized = normalizeMaintenanceSettings({
        ...parsed,
        updatedAt: res.rows[0].updated_at
          ? new Date(String(res.rows[0].updated_at)).toISOString()
          : parsed?.updatedAt ?? null,
      });
      memoryMaintenanceSettings = normalized;
      return normalized;
    }
    const fallback = {...DEFAULT_MAINTENANCE_SETTINGS};
    memoryMaintenanceSettings = fallback;
    return fallback;
  } catch (err) {
    if (!(err instanceof DatabaseNotConfiguredError)) {
      console.warn('Failed to read maintenance settings from DB:', err);
    }
    return {...DEFAULT_MAINTENANCE_SETTINGS};
  }
}

function normalizeBroadcastHistory(raw: unknown): AdminBroadcastItem[] {
  if (!Array.isArray(raw)) return [];
  const items: AdminBroadcastItem[] = [];
  for (let i = 0; i < raw.length && items.length < 20; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    const body = typeof obj.body === 'string' ? obj.body.trim() : '';
    if (!title || !body) continue;
    const audience: AdminBroadcastAudience =
      obj.audience === 'all' ? 'all' : 'active';
    const recipientsCount = Number(obj.recipientsCount ?? 0);
    items.push({
      id:
        typeof obj.id === 'string' && obj.id.trim()
          ? obj.id.trim().slice(0, 64)
          : `bc-${i + 1}`,
      title: title.slice(0, 140),
      body: body.slice(0, 1000),
      audience,
      recipientsCount:
        Number.isFinite(recipientsCount) && recipientsCount >= 0
          ? Math.round(recipientsCount)
          : 0,
      createdAt:
        typeof obj.createdAt === 'string'
          ? obj.createdAt
          : new Date().toISOString(),
    });
  }
  return items;
}

async function getBroadcastHistory(): Promise<AdminBroadcastItem[]> {
  try {
    const db = await getDb();
    const res = await db.query(
      `SELECT value FROM app_settings WHERE key = $1 LIMIT 1`,
      [BROADCAST_HISTORY_SETTING_KEY],
    );
    if (res.rows.length === 0) return [];
    return normalizeBroadcastHistory(JSON.parse(String(res.rows[0].value)));
  } catch {
    return [];
  }
}

function cloneDefaultNewsTickerSettings(): NewsTickerSettings {
  return {
    ...DEFAULT_NEWS_TICKER_SETTINGS,
    items: DEFAULT_NEWS_TICKER_SETTINGS.items.map((item) => ({...item})),
  };
}

function normalizeNewsTickerSettings(raw: unknown): NewsTickerSettings {
  if (!raw || typeof raw !== 'object') {
    return cloneDefaultNewsTickerSettings();
  }
  const obj = raw as Record<string, unknown>;
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : true;
  const rawSpeed = Number(obj.speedPxPerSec ?? DEFAULT_NEWS_TICKER_SPEED);
  const speedPxPerSec =
    Number.isFinite(rawSpeed) &&
    rawSpeed >= MIN_NEWS_TICKER_SPEED &&
    rawSpeed <= MAX_NEWS_TICKER_SPEED
      ? Math.round(rawSpeed)
      : DEFAULT_NEWS_TICKER_SPEED;

  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const normalizedItems: NewsTickerItem[] = [];
  for (let i = 0; i < rawItems.length && normalizedItems.length < 50; i += 1) {
    const entry = rawItems[i];
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const text =
      typeof item.text === 'string'
        ? item.text.replace(/\s+/g, ' ').trim().slice(0, 300)
        : '';
    if (!text) continue;
    const id =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim().slice(0, 64)
        : `news-${i + 1}`;
    const isActive =
      typeof item.isActive === 'boolean' ? item.isActive : true;
    normalizedItems.push({id, text, isActive});
  }

  return {
    enabled,
    speedPxPerSec,
    items: normalizedItems,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : null,
  };
}

async function getNewsTickerSettings(): Promise<NewsTickerSettings> {
  if (memoryNewsTickerSettings) {
    return memoryNewsTickerSettings;
  }
  try {
    const db = await getDb();
    const res = await db.query(
      `SELECT value, updated_at FROM app_settings WHERE key = $1 LIMIT 1`,
      [NEWS_TICKER_SETTING_KEY],
    );
    if (res.rows.length > 0) {
      const parsed = JSON.parse(String(res.rows[0].value)) as Record<
        string,
        unknown
      >;
      const normalized = normalizeNewsTickerSettings({
        ...parsed,
        updatedAt: res.rows[0].updated_at
          ? new Date(String(res.rows[0].updated_at)).toISOString()
          : parsed?.updatedAt ?? null,
      });
      memoryNewsTickerSettings = normalized;
      return normalized;
    }
    const fallback = cloneDefaultNewsTickerSettings();
    memoryNewsTickerSettings = fallback;
    return fallback;
  } catch (err) {
    if (!(err instanceof DatabaseNotConfiguredError)) {
      console.warn('Failed to read news ticker settings from DB:', err);
    }
    return cloneDefaultNewsTickerSettings();
  }
}

function sortProfitMarginTiers(tiers: ProfitMarginTier[]): ProfitMarginTier[] {
  return [...tiers].sort((a, b) => {
    if (a.minPrice !== b.minPrice) return a.minPrice - b.minPrice;
    const aMax = a.maxPrice ?? Number.POSITIVE_INFINITY;
    const bMax = b.maxPrice ?? Number.POSITIVE_INFINITY;
    return aMax - bMax;
  });
}

function normalizeProfitMarginSettings(raw: unknown): ProfitMarginSettings {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_PROFIT_MARGIN_SETTINGS,
      tiers: DEFAULT_PROFIT_MARGIN_SETTINGS.tiers.map((t) => ({...t})),
    };
  }
  const obj = raw as Record<string, unknown>;
  const mode: ProfitMarginMode = obj.mode === 'tiered' ? 'tiered' : 'fixed';
  const rawFixed = Number(obj.fixedPercent ?? 0);
  const fixedPercent =
    Number.isFinite(rawFixed) && rawFixed >= 0 && rawFixed <= 10000
      ? roundSypAmount(rawFixed, 6)
      : 0;

  const rawTiers = Array.isArray(obj.tiers) ? obj.tiers : [];
  const normalizedTiers: ProfitMarginTier[] = [];
  for (let i = 0; i < rawTiers.length; i += 1) {
    const item = rawTiers[i];
    if (!item || typeof item !== 'object') continue;
    const t = item as Record<string, unknown>;
    const minPrice = Number(t.minPrice);
    const hasMax =
      t.maxPrice !== null && t.maxPrice !== undefined && t.maxPrice !== '';
    const maxPrice = hasMax ? Number(t.maxPrice) : null;
    const percent = Number(t.percent);
    if (!Number.isFinite(minPrice) || minPrice < 0) continue;
    if (maxPrice !== null && (!Number.isFinite(maxPrice) || maxPrice < minPrice)) {
      continue;
    }
    if (!Number.isFinite(percent) || percent < 0 || percent > 10000) continue;

    const id =
      typeof t.id === 'string' && t.id.trim()
        ? t.id.trim().slice(0, 64)
        : `tier-${i + 1}`;

    normalizedTiers.push({
      id,
      minPrice: roundSypAmount(minPrice, 10),
      maxPrice: maxPrice !== null ? roundSypAmount(maxPrice, 10) : null,
      percent: roundSypAmount(percent, 6),
    });
  }

  return {
    mode,
    fixedPercent,
    tiers: sortProfitMarginTiers(normalizedTiers),
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : null,
  };
}

async function getProfitMarginSettings(): Promise<ProfitMarginSettings> {
  if (memoryProfitMarginSettings) {
    return memoryProfitMarginSettings;
  }
  try {
    const db = await getDb();
    const res = await db.query(
      `SELECT value, updated_at FROM app_settings WHERE key = $1 LIMIT 1`,
      [PROFIT_MARGIN_SETTING_KEY],
    );
    if (res.rows.length > 0) {
      const parsed = JSON.parse(String(res.rows[0].value)) as Record<
        string,
        unknown
      >;
      const normalized = normalizeProfitMarginSettings({
        ...parsed,
        updatedAt: res.rows[0].updated_at
          ? new Date(String(res.rows[0].updated_at)).toISOString()
          : parsed?.updatedAt ?? null,
      });
      memoryProfitMarginSettings = normalized;
      return normalized;
    }
    const fallback: ProfitMarginSettings = {
      ...DEFAULT_PROFIT_MARGIN_SETTINGS,
      tiers: DEFAULT_PROFIT_MARGIN_SETTINGS.tiers.map((t) => ({...t})),
    };
    memoryProfitMarginSettings = fallback;
    return fallback;
  } catch (err) {
    if (!(err instanceof DatabaseNotConfiguredError)) {
      console.warn('Failed to read profit margin settings from DB:', err);
    }
    return {
      ...DEFAULT_PROFIT_MARGIN_SETTINGS,
      tiers: DEFAULT_PROFIT_MARGIN_SETTINGS.tiers.map((t) => ({...t})),
    };
  }
}

function applyProfitMarginToSectionProductsPayload(
  payload: CachedSectionProductsPayload,
  settings: ProfitMarginSettings,
): CachedSectionProductsPayload {
  const products = payload.products.map((prod) => {
    const supplierPrice = Number(prod.price ?? 0);
    return {
      ...prod,
      price: applyProfitMargin(supplierPrice, settings),
    };
  });

  const groupedProducts = payload.groupedProducts.map((group) => {
    const packages = group.packages.map((pkg) => {
      const supplierPrice = Number(pkg.price ?? 0);
      return {
        ...pkg,
        price: applyProfitMargin(supplierPrice, settings),
      };
    });
    const prices = packages
      .map((p) => Number(p.price ?? 0))
      .filter((p) => Number.isFinite(p) && p > 0);
    return {
      ...group,
      minPrice: prices.length > 0 ? Math.min(...prices) : 0,
      packages,
    };
  });

  return {
    ...payload,
    products,
    groupedProducts,
  };
}

interface CatalogSyncCounts {
  sections: number;
  products: number;
  packages: number;
  paymentMethods: number;
  failedSections: number;
}

interface CatalogSyncState {
  lastSyncAt: string | null;
  lastStatus: 'idle' | 'success' | 'partial' | 'error';
  lastError: string | null;
  lastReason: 'startup' | 'scheduled' | 'manual' | null;
  durationMs: number | null;
  counts: CatalogSyncCounts;
}

interface CachedSectionsPayload {
  error: false;
  count: number;
  catalogRevision?: number;
  updatedAt?: string;
  sections: Array<{
    id: string;
    name: string;
    title: string;
    order: number;
    status: string;
    productsCount: number;
    availableProductsCount: number;
    unavailableProductsCount: number;
    groupsCount: number;
  }>;
}

const PRODUCT_ICON_PIPELINE_VERSION = 2;
const SC_MTN_FALLBACK_WEBP_SHA256 =
  'f7175c483f9c695ba91ba299a1279a57ec4000d4e2b86b2ffdf5153170fa2486';
const SC_GENERIC_SVG_PLACEHOLDER_SHA256 =
  '17e6f0367fd0ae6c475fa0e57d247c12eb5ab852ac4180ec3a120d145926c871';

interface CachedSectionProductsPayload {
  error: false;
  iconPipelineVersion?: number;
  catalogRevision?: number;
  updatedAt?: string;
  section: {
    id: string;
    name: string;
    title: string;
    order: number;
    status: string;
    productsCount: number;
    availableProductsCount: number;
    unavailableProductsCount: number;
    groupsCount: number;
  };
  count: number;
  availableCount: number;
  unavailableCount: number;
  products: Array<Record<string, unknown>>;
  groupedProducts: Array<{
    groupId: string;
    gameId: number | null;
    sectionId: string;
    sectionName: string;
    name: string;
    imageUrl: string;
    chargingMethod: string;
    dynamicFields: Array<{
      name: string;
      label: string;
      placeholder?: string;
      required: boolean;
      type?: string;
    }>;
    packagesCount: number;
    availablePackagesCount: number;
    unavailablePackagesCount: number;
    minPrice: number;
    packages: Array<Record<string, unknown>>;
  }>;
}

interface CachedPaymentMethodsPayload {
  error: false;
  count: number;
  paymentMethods: Array<Record<string, unknown>>;
}

let memorySectionsCache: CachedSectionsPayload | null = null;
const memorySectionProductsCache = new Map<
  string,
  CachedSectionProductsPayload
>();
let memoryPaymentMethodsCache: CachedPaymentMethodsPayload | null = null;

let configuredSyncIntervalMinutes = DEFAULT_CATALOG_SYNC_INTERVAL_MINUTES;
let nextCatalogSyncAtMs: number | null = null;
let catalogSyncTimer: ReturnType<typeof setTimeout> | null = null;
let activeCatalogSyncPromise: Promise<CatalogSyncState> | null = null;
let memorySyncState: CatalogSyncState = {
  lastSyncAt: null,
  lastStatus: 'idle',
  lastError: null,
  lastReason: null,
  durationMs: null,
  counts: {
    sections: 0,
    products: 0,
    packages: 0,
    paymentMethods: 0,
    failedSections: 0,
  },
};

function clampSyncIntervalMinutes(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_CATALOG_SYNC_INTERVAL_MINUTES;
  const rounded = Math.trunc(num);
  return Math.max(
    MIN_CATALOG_SYNC_INTERVAL_MINUTES,
    Math.min(MAX_CATALOG_SYNC_INTERVAL_MINUTES, rounded),
  );
}

async function readCatalogCache<T>(cacheKey: string): Promise<T | null> {
  try {
    const db = await getDb();
    const res = await db.query(
      `SELECT payload FROM catalog_cache WHERE cache_key = $1 LIMIT 1`,
      [cacheKey],
    );
    if (res.rows.length === 0) return null;
    const payload = res.rows[0].payload;
    if (!payload || typeof payload !== 'object') return null;
    return payload as T;
  } catch (err) {
    if (!(err instanceof DatabaseNotConfiguredError)) {
      console.warn(`Failed to read catalog_cache (${cacheKey}):`, err);
    }
    return null;
  }
}

async function writeCatalogCache(cacheKey: string, payload: unknown): Promise<void> {
  try {
    const db = await getDb();
    await db.query(
      `
      INSERT INTO catalog_cache (cache_key, payload, updated_at)
      VALUES ($1, $2::jsonb, NOW())
      ON CONFLICT (cache_key) DO UPDATE SET
        payload = EXCLUDED.payload,
        updated_at = NOW()
      `,
      [cacheKey, JSON.stringify(payload)],
    );
  } catch (err) {
    if (!(err instanceof DatabaseNotConfiguredError)) {
      console.warn(`Failed to write catalog_cache (${cacheKey}):`, err);
    }
  }
}

async function readCatalogSyncSettingsFromDb(): Promise<{
  intervalMinutes: number;
  state: CatalogSyncState;
}> {
  try {
    const db = await getDb();
    const res = await db.query(
      `SELECT key, value FROM app_settings WHERE key = ANY($1::text[])`,
      [[CATALOG_SYNC_INTERVAL_SETTING_KEY, CATALOG_SYNC_STATE_SETTING_KEY]],
    );
    let intervalMinutes = DEFAULT_CATALOG_SYNC_INTERVAL_MINUTES;
    let state: CatalogSyncState = {...memorySyncState};

    for (const row of res.rows) {
      if (row.key === CATALOG_SYNC_INTERVAL_SETTING_KEY) {
        intervalMinutes = clampSyncIntervalMinutes(row.value);
      } else if (row.key === CATALOG_SYNC_STATE_SETTING_KEY) {
        try {
          const parsed = JSON.parse(String(row.value)) as Partial<CatalogSyncState>;
          if (parsed && typeof parsed === 'object') {
            state = {
              lastSyncAt:
                typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : null,
              lastStatus:
                parsed.lastStatus === 'success' ||
                parsed.lastStatus === 'partial' ||
                parsed.lastStatus === 'error'
                  ? parsed.lastStatus
                  : 'idle',
              lastError:
                typeof parsed.lastError === 'string' ? parsed.lastError : null,
              lastReason:
                parsed.lastReason === 'startup' ||
                parsed.lastReason === 'scheduled' ||
                parsed.lastReason === 'manual'
                  ? parsed.lastReason
                  : null,
              durationMs:
                typeof parsed.durationMs === 'number' &&
                Number.isFinite(parsed.durationMs)
                  ? parsed.durationMs
                  : null,
              counts: {
                sections: Number(parsed.counts?.sections ?? 0) || 0,
                products: Number(parsed.counts?.products ?? 0) || 0,
                packages: Number(parsed.counts?.packages ?? 0) || 0,
                paymentMethods: Number(parsed.counts?.paymentMethods ?? 0) || 0,
                failedSections: Number(parsed.counts?.failedSections ?? 0) || 0,
              },
            };
          }
        } catch {
          // Ignore malformed JSON state
        }
      }
    }

    return {intervalMinutes, state};
  } catch (err) {
    if (!(err instanceof DatabaseNotConfiguredError)) {
      console.warn('Failed to read catalog sync settings from DB:', err);
    }
    return {
      intervalMinutes: configuredSyncIntervalMinutes,
      state: memorySyncState,
    };
  }
}

async function persistCatalogSyncState(state: CatalogSyncState): Promise<void> {
  memorySyncState = state;
  try {
    const db = await getDb();
    await db.query(
      `
      INSERT INTO app_settings (key, value, updated_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT (key) DO UPDATE SET
        value = EXCLUDED.value,
        updated_at = NOW()
      `,
      [CATALOG_SYNC_STATE_SETTING_KEY, JSON.stringify(state)],
    );
  } catch (err) {
    if (!(err instanceof DatabaseNotConfiguredError)) {
      console.warn('Failed to persist catalog sync state:', err);
    }
  }
}

async function fetchAndCacheSectionsFromSc(): Promise<CachedSectionsPayload> {
  const {baseUrl, apiKey} = getScConfig();
  if (!apiKey) {
    throw new ScUpstreamError(
      503,
      'خدمة الأقسام غير مضبوطة بعد. يرجى ضبط SC_API في متغيرات البيئة.',
    );
  }

  const upstreamRes = await fetch(`${baseUrl}/sections`, {
    method: 'GET',
    headers: {
      'X-Api-Key': apiKey,
      Accept: 'application/json',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });

  if (!upstreamRes.ok) {
    const bodyText = await upstreamRes.text().catch(() => '');
    console.error('SC sections API error:', upstreamRes.status, bodyText);
    if (upstreamRes.status === 401 || upstreamRes.status === 403) {
      throw new ScUpstreamError(
        502,
        'تعذر التحقق من مفتاح SC_API لدى مزود الأقسام.',
      );
    }
    throw new ScUpstreamError(
      502,
      'تعذر جلب الأقسام المتاحة حالياً، يرجى المحاولة لاحقاً.',
    );
  }

  const payload = (await upstreamRes.json()) as {
    error?: boolean;
    catalogRevision?: number;
    updatedAt?: string;
    sections?: Array<Record<string, unknown>>;
  };

  if (payload?.error || !Array.isArray(payload?.sections)) {
    throw new ScUpstreamError(502, 'استجابة غير متوقعة من خدمة الأقسام.');
  }

  const activeSections = payload.sections
    .filter((item) => {
      if (!item || typeof item !== 'object') return false;
      const status =
        typeof item.status === 'string' ? item.status.trim().toLowerCase() : '';
      const isHidden =
        item.hidden === true ||
        item.isHidden === true ||
        item.is_hidden === true ||
        item.disabled === true ||
        item.isDisabled === true ||
        item.visible === false ||
        item.isVisible === false;
      return status === 'active' && !isHidden;
    })
    .map((item) => ({
      id: String(item.id ?? ''),
      name: String(item.name ?? item.title ?? ''),
      title: String(item.title ?? item.name ?? ''),
      order: Number(item.order ?? 0),
      status: String(item.status ?? 'active'),
      productsCount: Number(item.productsCount ?? 0),
      availableProductsCount: Number(item.availableProductsCount ?? 0),
      unavailableProductsCount: Number(item.unavailableProductsCount ?? 0),
      groupsCount: Number(item.groupsCount ?? 0),
    }))
    .filter((item) => item.id.length > 0)
    .sort((a, b) => a.order - b.order);

  const responsePayload: CachedSectionsPayload = {
    error: false,
    count: activeSections.length,
    catalogRevision: payload.catalogRevision,
    updatedAt: payload.updatedAt,
    sections: activeSections,
  };

  memorySectionsCache = responsePayload;
  await writeCatalogCache(CATALOG_CACHE_SECTIONS_KEY, responsePayload);
  return responsePayload;
}

async function fetchAndCacheSectionProductsFromSc(
  sectionId: string,
): Promise<CachedSectionProductsPayload> {
  const {baseUrl, apiKey} = getScConfig();
  if (!apiKey) {
    throw new ScUpstreamError(
      503,
      'خدمة المنتجات غير مضبوطة بعد. يرجى ضبط SC_API في متغيرات البيئة.',
    );
  }

  let upstreamRes = await fetch(
    `${baseUrl}/sections/${encodeURIComponent(sectionId)}/products`,
    {
      method: 'GET',
      headers: {
        'X-Api-Key': apiKey,
        Accept: 'application/json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    },
  );

  if (upstreamRes.status === 404) {
    upstreamRes = await fetch(
      `${baseUrl}/products?sectionId=${encodeURIComponent(sectionId)}`,
      {
        method: 'GET',
        headers: {
          'X-Api-Key': apiKey,
          Accept: 'application/json',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      },
    );
  }

  if (!upstreamRes.ok) {
    const bodyText = await upstreamRes.text().catch(() => '');
    console.error(
      'SC section products API error:',
      upstreamRes.status,
      bodyText,
    );
    if (upstreamRes.status === 401 || upstreamRes.status === 403) {
      throw new ScUpstreamError(
        502,
        'تعذر التحقق من مفتاح SC_API لدى مزود المنتجات.',
      );
    }
    throw new ScUpstreamError(
      502,
      'تعذر جلب منتجات هذا القسم حالياً، يرجى المحاولة لاحقاً.',
    );
  }

  const payload = (await upstreamRes.json()) as {
    error?: boolean;
    catalogRevision?: number;
    updatedAt?: string;
    section?: Record<string, unknown>;
    count?: number;
    availableCount?: number;
    unavailableCount?: number;
    products?: Array<Record<string, unknown>>;
  };

  if (payload?.error || !Array.isArray(payload?.products)) {
    throw new ScUpstreamError(502, 'استجابة غير متوقعة من خدمة المنتجات.');
  }

  const baseOrigin = (() => {
    try {
      return new URL(baseUrl).origin;
    } catch {
      return '';
    }
  })();

  function normalizeLookupName(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    return raw.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function normalizeLooseLookupName(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    return raw
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isScIconEndpointUrl(urlStr: string): boolean {
    if (!urlStr) return false;
    if (urlStr.startsWith('/api/product-icon?')) {
      try {
        const inner = new URL(urlStr, 'http://localhost').searchParams.get('url') || '';
        return /\/api\/icons\//i.test(new URL(inner).pathname);
      } catch {
        return false;
      }
    }
    try {
      const parsed = new URL(urlStr);
      return Boolean(
        baseOrigin &&
          parsed.origin === baseOrigin &&
          /^\/api\/icons\//i.test(parsed.pathname),
      );
    } catch {
      return false;
    }
  }

  function normalizeCandidateImageUrl(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';

    let resolved = '';
    if (trimmed.startsWith('/') && baseOrigin) {
      resolved = sanitizeHttpUrl(`${baseOrigin}${trimmed}`);
    } else {
      resolved = sanitizeHttpUrl(trimmed);
    }
    if (!resolved) return '';

    try {
      const parsed = new URL(resolved);
      if (baseOrigin && parsed.origin === baseOrigin) {
        return `/api/product-icon?url=${encodeURIComponent(resolved)}`;
      }
    } catch {
      // Keep sanitized URL if parsing fails
    }
    return resolved;
  }

  interface StorefrontImagesMap {
    byProductId: Map<number, string>;
    byGameName: Map<string, string>;
    byGameNameLoose: Map<string, string>;
    byPkgName: Map<string, string | null>;
  }

  async function fetchStorefrontImagesMap(): Promise<StorefrontImagesMap> {
    const empty: StorefrontImagesMap = {
      byProductId: new Map(),
      byGameName: new Map(),
      byGameNameLoose: new Map(),
      byPkgName: new Map(),
    };
    if (!baseOrigin) return empty;

    const candidateSections = Array.from(
      new Set([
        sectionId,
        ...(sectionId === 'games' ? ['game-charge'] : []),
        ...(sectionId === 'apps' ? ['app-charge'] : []),
      ]),
    );

    for (const candidateSec of candidateSections) {
      try {
        const sfRes = await fetch(
          `${baseOrigin}/api/sections/${encodeURIComponent(candidateSec)}/products`,
          {
            method: 'GET',
            headers: {Accept: 'application/json'},
            signal: AbortSignal.timeout(10_000),
          },
        );
        if (!sfRes.ok) continue;
        const sfJson = (await sfRes.json().catch(() => null)) as {
          apps?: Array<Record<string, unknown>>;
          products?: Array<Record<string, unknown>>;
          games?: Array<Record<string, unknown>>;
        } | null;
        if (!sfJson || typeof sfJson !== 'object') continue;

        const list = Array.isArray(sfJson.apps)
          ? sfJson.apps
          : Array.isArray(sfJson.products)
            ? sfJson.products
            : Array.isArray(sfJson.games)
              ? sfJson.games
              : [];
        if (list.length === 0) continue;

        for (const entry of list) {
          if (!entry || typeof entry !== 'object') continue;
          const appImg = normalizeCandidateImageUrl(
            entry.image ??
              entry.imageUrl ??
              entry.image_url ??
              entry.icon ??
              entry.icon_url ??
              entry.thumbnail ??
              entry.logo,
          );
          const appGameName = String(
            entry.gameName ?? entry.game_name ?? entry.name ?? '',
          );
          if (appImg) {
            const normGame = normalizeLookupName(appGameName);
            const looseGame = normalizeLooseLookupName(appGameName);
            if (normGame && !empty.byGameName.has(normGame)) {
              empty.byGameName.set(normGame, appImg);
            }
            if (looseGame && !empty.byGameNameLoose.has(looseGame)) {
              empty.byGameNameLoose.set(looseGame, appImg);
            }
          }

          const pkgs = Array.isArray(entry.packages) ? entry.packages : [];
          for (const pkg of pkgs) {
            if (!pkg || typeof pkg !== 'object') continue;
            const p = pkg as Record<string, unknown>;
            const pkgImg =
              normalizeCandidateImageUrl(
                p.image ??
                  p.imageUrl ??
                  p.image_url ??
                  p.icon ??
                  p.icon_url ??
                  p.thumbnail ??
                  p.logo,
              ) || appImg;
            if (!pkgImg) continue;

            const pid = Number(
              p.supplierProductId ?? p.supplier_product_id ?? p.id ?? 0,
            );
            if (Number.isSafeInteger(pid) && pid > 0 && !empty.byProductId.has(pid)) {
              empty.byProductId.set(pid, pkgImg);
            }

            const pGameName = normalizeLookupName(
              p.gameName ?? p.game_name ?? appGameName,
            );
            const pGameLoose = normalizeLooseLookupName(
              p.gameName ?? p.game_name ?? appGameName,
            );
            if (pGameName && !empty.byGameName.has(pGameName)) {
              empty.byGameName.set(pGameName, pkgImg);
            }
            if (pGameLoose && !empty.byGameNameLoose.has(pGameLoose)) {
              empty.byGameNameLoose.set(pGameLoose, pkgImg);
            }

            const pName = normalizeLookupName(p.name);
            if (pName) {
              const existingPkgImg = empty.byPkgName.get(pName);
              if (existingPkgImg === undefined) {
                empty.byPkgName.set(pName, pkgImg);
              } else if (existingPkgImg !== pkgImg) {
                empty.byPkgName.set(pName, null);
              }
            }
          }
        }

        if (
          empty.byProductId.size > 0 ||
          empty.byGameName.size > 0 ||
          empty.byPkgName.size > 0
        ) {
          break;
        }
      } catch {
        // Ignore storefront lookup errors and fall back to partner API image fields
      }
    }

    return empty;
  }

  const storefrontImages = await fetchStorefrontImagesMap();

  function resolveProductImageUrl(
    raw: unknown,
    productId: number,
    gameName: string,
    productName: string,
  ): string {
    const directUrl = normalizeCandidateImageUrl(raw);
    const byPkgMatch = storefrontImages.byPkgName.get(
      normalizeLookupName(productName),
    );
    const storefrontUrl =
      (Number.isSafeInteger(productId) && productId > 0
        ? storefrontImages.byProductId.get(productId)
        : undefined) ??
      storefrontImages.byGameName.get(normalizeLookupName(gameName)) ??
      storefrontImages.byGameName.get(normalizeLookupName(productName)) ??
      (typeof byPkgMatch === 'string' ? byPkgMatch : undefined) ??
      storefrontImages.byGameNameLoose.get(normalizeLooseLookupName(gameName)) ??
      storefrontImages.byGameNameLoose.get(normalizeLooseLookupName(productName)) ??
      '';

    if (storefrontUrl && !isScIconEndpointUrl(storefrontUrl)) {
      return storefrontUrl;
    }

    if (directUrl && !isScIconEndpointUrl(directUrl)) {
      return directUrl;
    }

    if (storefrontUrl) {
      return storefrontUrl;
    }

    return directUrl;
  }

  const rawSection =
    payload.section && typeof payload.section === 'object'
      ? payload.section
      : {};

  const normalizedSection = {
    id: String(rawSection.id ?? sectionId),
    name: String(rawSection.name ?? rawSection.title ?? sectionId),
    title: String(rawSection.title ?? rawSection.name ?? sectionId),
    order: Number(rawSection.order ?? 0),
    status: String(rawSection.status ?? 'active'),
    productsCount: Number(rawSection.productsCount ?? payload.products.length),
    availableProductsCount: Number(
      rawSection.availableProductsCount ?? payload.availableCount ?? 0,
    ),
    unavailableProductsCount: Number(
      rawSection.unavailableProductsCount ?? payload.unavailableCount ?? 0,
    ),
    groupsCount: Number(rawSection.groupsCount ?? 0),
  };

  const stoppedStatuses = new Set([
    'unavailable',
    'stopped',
    'paused',
    'disabled',
    'inactive',
    'offline',
    'off',
    'false',
    '0',
  ]);

  const normalizedProducts = payload.products
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item && typeof item === 'object'),
    )
    .map((item) => {
      const rawGameId = item.game_id ?? item.gameId;
      const parsedGameId =
        rawGameId !== null &&
        rawGameId !== undefined &&
        rawGameId !== '' &&
        Number.isFinite(Number(rawGameId))
          ? Number(rawGameId)
          : null;

      const rawIsActive = item.is_active ?? item.isActive;
      const hasIsActive =
        rawIsActive !== undefined &&
        rawIsActive !== null &&
        rawIsActive !== '';
      const isActiveVal = Number(
        hasIsActive ? rawIsActive : item.available ? 1 : 0,
      );
      const availabilityRaw =
        typeof item.availability === 'string'
          ? item.availability.trim().toLowerCase()
          : '';
      const statusRaw =
        typeof item.status === 'string' ? item.status.trim().toLowerCase() : '';

      const explicitlyStopped =
        (hasIsActive && isActiveVal === 0) ||
        stoppedStatuses.has(availabilityRaw) ||
        stoppedStatuses.has(statusRaw) ||
        item.available === false ||
        item.stopped === true ||
        item.isStopped === true ||
        item.is_stopped === true ||
        item.paused === true;

      const isAvailable =
        !explicitlyStopped &&
        (typeof item.available === 'boolean'
          ? item.available
          : availabilityRaw === 'available' || isActiveVal === 1);

      const rawDynamicFields = Array.isArray(item.dynamicFields)
        ? item.dynamicFields
        : Array.isArray(item.dynamic_fields)
          ? item.dynamic_fields
          : [];

      const dynamicFields = rawDynamicFields
        .filter(
          (field): field is Record<string, unknown> =>
            Boolean(field && typeof field === 'object'),
        )
        .map((field) => ({
          name: String(field.name ?? ''),
          label: String(field.label ?? field.name ?? ''),
          placeholder:
            typeof field.placeholder === 'string'
              ? field.placeholder
              : undefined,
          required: Boolean(field.required ?? false),
          type: typeof field.type === 'string' ? field.type : undefined,
        }))
        .filter((field) => field.name.length > 0);

      const productName = String(item.name ?? '');
      const gameName = String(
        item.gameName ?? item.game_name ?? productName,
      );

      const parsedMinQty = Math.max(
        1,
        Math.trunc(Number(item.minQty ?? item.min_qty ?? 1) || 1),
      );
      const parsedMaxQty = Math.max(
        parsedMinQty,
        Math.trunc(
          Number(item.maxQty ?? item.max_qty ?? parsedMinQty) || parsedMinQty,
        ),
      );

      const itemSectionId = String(item.sectionId ?? normalizedSection.id);
      const parsedProductId = Number(item.id ?? 0);

      return {
        id: parsedProductId,
        gameId: parsedGameId,
        sectionId: itemSectionId,
        sectionName: String(item.sectionName ?? normalizedSection.name),
        gameName,
        name: productName,
        price: roundSypAmount(Number(item.price ?? 0), 10),
        available: isAvailable,
        availability: isAvailable ? 'available' : 'unavailable',
        availabilityLabel: isAvailable ? 'متوفر' : 'متوقف حالياً',
        isActive: Number.isFinite(isActiveVal) ? isActiveVal : 0,
        isAmount: Boolean(item.isAmount ?? item.is_amount ?? false),
        minQty: parsedMinQty,
        maxQty: parsedMaxQty,
        imageUrl: resolveProductImageUrl(
          item.image_url ??
            item.imageUrl ??
            item.icon ??
            item.icon_url ??
            item.image ??
            item.gameImage ??
            item.game_image ??
            item.thumbnail ??
            item.logo,
          parsedProductId,
          gameName,
          productName,
        ),
        chargingMethod: String(
          item.chargingMethod ?? item.charging_method ?? '',
        ),
        dynamicFields,
      };
    })
    .filter((item) => Number.isFinite(item.id) && item.id > 0);

  const groupMap = new Map<
    string,
    {
      groupId: string;
      gameId: number | null;
      sectionId: string;
      sectionName: string;
      name: string;
      imageUrl: string;
      chargingMethod: string;
      dynamicFields: Array<{
        name: string;
        label: string;
        placeholder?: string;
        required: boolean;
        type?: string;
      }>;
      packages: typeof normalizedProducts;
    }
  >();

  for (const pkg of normalizedProducts) {
    const groupKey =
      pkg.gameId !== null
        ? `game:${pkg.gameId}`
        : `name:${pkg.gameName.trim().toLowerCase() || String(pkg.id)}`;

    let group = groupMap.get(groupKey);
    if (!group) {
      group = {
        groupId: groupKey,
        gameId: pkg.gameId,
        sectionId: pkg.sectionId,
        sectionName: pkg.sectionName,
        name: pkg.gameName || pkg.name,
        imageUrl: pkg.imageUrl,
        chargingMethod: pkg.chargingMethod,
        dynamicFields: pkg.dynamicFields,
        packages: [],
      };
      groupMap.set(groupKey, group);
    } else {
      if (
        pkg.imageUrl &&
        (!group.imageUrl ||
          (isScIconEndpointUrl(group.imageUrl) && !isScIconEndpointUrl(pkg.imageUrl)))
      ) {
        group.imageUrl = pkg.imageUrl;
      }
      if (!group.chargingMethod && pkg.chargingMethod) {
        group.chargingMethod = pkg.chargingMethod;
      }
      if (group.dynamicFields.length === 0 && pkg.dynamicFields.length > 0) {
        group.dynamicFields = pkg.dynamicFields;
      }
    }

    group.packages.push(pkg);
  }

  const groupedProducts = Array.from(groupMap.values()).map((group) => {
    const enrichedPackages = group.packages
      .map((pkg) => ({
        ...pkg,
        imageUrl:
          pkg.imageUrl && !isScIconEndpointUrl(pkg.imageUrl)
            ? pkg.imageUrl
            : group.imageUrl || pkg.imageUrl,
        chargingMethod: pkg.chargingMethod || group.chargingMethod,
        dynamicFields:
          pkg.dynamicFields.length > 0
            ? pkg.dynamicFields
            : group.dynamicFields,
      }))
      .sort((a, b) => {
        if (a.available !== b.available) return a.available ? -1 : 1;
        if (a.price !== b.price) return a.price - b.price;
        return a.id - b.id;
      });

    const availablePackagesCount = enrichedPackages.filter(
      (p) => p.available,
    ).length;
    const prices = enrichedPackages
      .map((p) => p.price)
      .filter((p) => Number.isFinite(p) && p > 0);

    return {
      groupId: group.groupId,
      gameId: group.gameId,
      sectionId: group.sectionId,
      sectionName: group.sectionName,
      name: group.name,
      imageUrl: group.imageUrl,
      chargingMethod: group.chargingMethod,
      dynamicFields: group.dynamicFields,
      packagesCount: enrichedPackages.length,
      availablePackagesCount,
      unavailablePackagesCount:
        enrichedPackages.length - availablePackagesCount,
      minPrice: prices.length > 0 ? Math.min(...prices) : 0,
      packages: enrichedPackages,
    };
  });

  if (normalizedProducts.length > 0) {
    const allPackagesToSave = groupedProducts.flatMap((g) => g.packages);
    const revision =
      typeof payload.catalogRevision === 'number' &&
      Number.isFinite(payload.catalogRevision)
        ? payload.catalogRevision
        : null;

    await withTransaction(async (client) => {
      const productIds = allPackagesToSave.map((p) => p.id);
      await client.query(
        `DELETE FROM section_product_packages WHERE section_id = $1 AND NOT (product_id = ANY($2::bigint[]))`,
        [normalizedSection.id, productIds],
      );

      for (const pkg of allPackagesToSave) {
        await client.query(
          `
          INSERT INTO section_product_packages (
            section_id, product_id, game_id, game_name, package_name,
            price, available, availability, availability_label, is_active,
            is_amount, min_qty, max_qty, image_url, charging_method,
            dynamic_fields, catalog_revision, raw_payload, updated_at
          )
          VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9, $10,
            $11, $12, $13, $14, $15,
            $16::jsonb, $17, $18::jsonb, NOW()
          )
          ON CONFLICT (product_id) DO UPDATE SET
            section_id = EXCLUDED.section_id,
            game_id = EXCLUDED.game_id,
            game_name = EXCLUDED.game_name,
            package_name = EXCLUDED.package_name,
            price = EXCLUDED.price,
            available = EXCLUDED.available,
            availability = EXCLUDED.availability,
            availability_label = EXCLUDED.availability_label,
            is_active = EXCLUDED.is_active,
            is_amount = EXCLUDED.is_amount,
            min_qty = EXCLUDED.min_qty,
            max_qty = EXCLUDED.max_qty,
            image_url = EXCLUDED.image_url,
            charging_method = EXCLUDED.charging_method,
            dynamic_fields = EXCLUDED.dynamic_fields,
            catalog_revision = EXCLUDED.catalog_revision,
            raw_payload = EXCLUDED.raw_payload,
            updated_at = NOW()
          `,
          [
            pkg.sectionId,
            pkg.id,
            pkg.gameId,
            pkg.gameName,
            pkg.name,
            pkg.price,
            pkg.available,
            pkg.availability,
            pkg.availabilityLabel,
            pkg.isActive,
            pkg.isAmount,
            pkg.minQty,
            pkg.maxQty,
            pkg.imageUrl,
            pkg.chargingMethod,
            JSON.stringify(pkg.dynamicFields),
            revision,
            JSON.stringify(pkg),
          ],
        );
      }
    }).catch((dbErr) => {
      if (!(dbErr instanceof DatabaseNotConfiguredError)) {
        console.warn('Failed to persist section product packages:', dbErr);
      }
    });
  }

  const availableCount = normalizedProducts.filter((p) => p.available).length;
  const responsePayload: CachedSectionProductsPayload = {
    error: false,
    iconPipelineVersion: PRODUCT_ICON_PIPELINE_VERSION,
    catalogRevision: payload.catalogRevision,
    updatedAt: payload.updatedAt,
    section: {
      ...normalizedSection,
      groupsCount: normalizedSection.groupsCount || groupedProducts.length,
    },
    count: normalizedProducts.length,
    availableCount,
    unavailableCount: normalizedProducts.length - availableCount,
    products: normalizedProducts,
    groupedProducts,
  };

  memorySectionProductsCache.set(sectionId, responsePayload);
  await writeCatalogCache(
    `${CATALOG_CACHE_SECTION_PRODUCTS_PREFIX}${sectionId}`,
    responsePayload,
  );
  return responsePayload;
}

async function fetchAndCachePaymentMethodsFromSc(): Promise<CachedPaymentMethodsPayload> {
  const {baseUrl, apiKey} = getScConfig();
  if (!apiKey) {
    throw new ScUpstreamError(
      503,
      'خدمة طرق الإيداع غير مضبوطة بعد. يرجى ضبط SC_API في متغيرات البيئة.',
    );
  }

  const upstreamRes = await fetch(`${baseUrl}/payment-methods`, {
    method: 'GET',
    headers: {
      'X-Api-Key': apiKey,
      Accept: 'application/json',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });

  if (!upstreamRes.ok) {
    const bodyText = await upstreamRes.text().catch(() => '');
    console.error(
      'SC payment-methods API error:',
      upstreamRes.status,
      bodyText,
    );
    if (upstreamRes.status === 401 || upstreamRes.status === 403) {
      throw new ScUpstreamError(
        502,
        'تعذر التحقق من مفتاح SC_API لدى مزود طرق الدفع.',
      );
    }
    throw new ScUpstreamError(
      502,
      'تعذر جلب طرق الإيداع المتاحة حالياً، يرجى المحاولة لاحقاً.',
    );
  }

  const payload = (await upstreamRes.json()) as {
    error?: boolean;
    paymentMethods?: Array<Record<string, unknown>>;
  };

  if (payload?.error || !Array.isArray(payload?.paymentMethods)) {
    throw new ScUpstreamError(502, 'استجابة غير متوقعة من خدمة طرق الإيداع.');
  }

  const methods = payload.paymentMethods
    .filter((item) => {
      if (!item || typeof item !== 'object') return false;
      const status =
        typeof item.status === 'string' ? item.status.trim().toLowerCase() : '';
      if (status && status !== 'active' && status !== 'enabled') {
        return false;
      }
      if (
        item.enabled === false ||
        item.disabled === true ||
        item.hidden === true
      ) {
        return false;
      }
      return true;
    })
    .map((item) => {
      const rawFields = Array.isArray(item.depositFields)
        ? item.depositFields
        : [];
      const depositFields = rawFields
        .filter(
          (f): f is Record<string, unknown> =>
            Boolean(f && typeof f === 'object'),
        )
        .map((f) => ({
          name: String(f.name ?? ''),
          label: String(f.label ?? f.name ?? ''),
          labelEn: typeof f.labelEn === 'string' ? f.labelEn : undefined,
          type: String(f.type ?? 'string'),
          required: Boolean(f.required ?? true),
          currency: typeof f.currency === 'string' ? f.currency : undefined,
          min:
            typeof f.min === 'number' && Number.isFinite(f.min)
              ? f.min
              : undefined,
          max:
            typeof f.max === 'number' && Number.isFinite(f.max)
              ? f.max
              : undefined,
          minLength:
            typeof f.minLength === 'number' && Number.isFinite(f.minLength)
              ? f.minLength
              : undefined,
          maxLength:
            typeof f.maxLength === 'number' && Number.isFinite(f.maxLength)
              ? f.maxLength
              : undefined,
        }));

      return {
        id: String(item.id ?? ''),
        name: String(item.name ?? ''),
        nameAr: String(item.nameAr ?? item.name ?? ''),
        currency: String(item.currency ?? 'SYP').toUpperCase(),
        icon: sanitizeHttpUrl(item.icon),
        minAmount: Number(item.minAmount ?? 0),
        maxAmount: Number(item.maxAmount ?? 0),
        feesEnabled: Boolean(item.feesEnabled),
        feePercent: Number(item.feePercent ?? 0),
        rate:
          item.rate !== null &&
          item.rate !== undefined &&
          Number.isFinite(Number(item.rate))
            ? Number(item.rate)
            : null,
        paymentAddress: String(item.paymentAddress ?? ''),
        detailsText: String(item.detailsText ?? ''),
        depositFields,
      };
    })
    .filter((m) => m.id.length > 0);

  const responsePayload: CachedPaymentMethodsPayload = {
    error: false,
    count: methods.length,
    paymentMethods: methods,
  };

  memoryPaymentMethodsCache = responsePayload;
  await writeCatalogCache(CATALOG_CACHE_PAYMENT_METHODS_KEY, responsePayload);
  return responsePayload;
}

async function getCachedSectionsFirst(): Promise<CachedSectionsPayload> {
  if (memorySectionsCache) {
    return memorySectionsCache;
  }
  const dbCached = await readCatalogCache<CachedSectionsPayload>(
    CATALOG_CACHE_SECTIONS_KEY,
  );
  if (dbCached && Array.isArray(dbCached.sections)) {
    memorySectionsCache = dbCached;
    return dbCached;
  }
  return await fetchAndCacheSectionsFromSc();
}

async function getCachedSectionProductsFirst(
  sectionId: string,
): Promise<CachedSectionProductsPayload> {
  const mem = memorySectionProductsCache.get(sectionId);
  if (mem && mem.iconPipelineVersion === PRODUCT_ICON_PIPELINE_VERSION) {
    return mem;
  }
  const dbCached = await readCatalogCache<CachedSectionProductsPayload>(
    `${CATALOG_CACHE_SECTION_PRODUCTS_PREFIX}${sectionId}`,
  );
  if (
    dbCached &&
    Array.isArray(dbCached.products) &&
    dbCached.iconPipelineVersion === PRODUCT_ICON_PIPELINE_VERSION
  ) {
    memorySectionProductsCache.set(sectionId, dbCached);
    return dbCached;
  }
  return await fetchAndCacheSectionProductsFromSc(sectionId);
}

async function getCachedPaymentMethodsFirst(): Promise<CachedPaymentMethodsPayload> {
  if (memoryPaymentMethodsCache) {
    return memoryPaymentMethodsCache;
  }
  const dbCached = await readCatalogCache<CachedPaymentMethodsPayload>(
    CATALOG_CACHE_PAYMENT_METHODS_KEY,
  );
  if (dbCached && Array.isArray(dbCached.paymentMethods)) {
    memoryPaymentMethodsCache = dbCached;
    return dbCached;
  }
  return await fetchAndCachePaymentMethodsFromSc();
}

function scheduleNextCatalogSync(delayMs?: number): void {
  if (catalogSyncTimer) {
    clearTimeout(catalogSyncTimer);
    catalogSyncTimer = null;
  }
  const intervalMs =
    clampSyncIntervalMinutes(configuredSyncIntervalMinutes) * 60_000;
  const effectiveDelay = Math.max(1_000, delayMs ?? intervalMs);
  nextCatalogSyncAtMs = Date.now() + effectiveDelay;
  catalogSyncTimer = setTimeout(() => {
    catalogSyncTimer = null;
    void runFullCatalogSync('scheduled');
  }, effectiveDelay);
  if (typeof catalogSyncTimer.unref === 'function') {
    catalogSyncTimer.unref();
  }
}

async function runFullCatalogSync(
  reason: 'startup' | 'scheduled' | 'manual',
): Promise<CatalogSyncState> {
  if (activeCatalogSyncPromise) {
    return activeCatalogSyncPromise;
  }

  activeCatalogSyncPromise = (async () => {
    const startedAt = Date.now();
    const errors: string[] = [];
    let sectionsCount = 0;
    let productsCount = 0;
    let packagesCount = 0;
    let paymentMethodsCount = 0;
    let failedSections = 0;

    try {
      const {apiKey} = getScConfig();
      if (!apiKey) {
        throw new ScUpstreamError(
          503,
          'مفتاح SC_API غير مضبوط في متغيرات البيئة.',
        );
      }

      let syncedSectionIds: string[] = [];
      try {
        const sectionsPayload = await fetchAndCacheSectionsFromSc();
        sectionsCount = sectionsPayload.sections.length;
        syncedSectionIds = sectionsPayload.sections.map((s) => s.id);
      } catch (secErr) {
        errors.push(
          secErr instanceof Error ? secErr.message : 'تعذر مزامنة الأقسام',
        );
        if (memorySectionsCache) {
          sectionsCount = memorySectionsCache.sections.length;
          syncedSectionIds = memorySectionsCache.sections.map((s) => s.id);
        }
      }

      if (syncedSectionIds.length > 0) {
        const concurrency = 3;
        let cursor = 0;
        const workers = Array.from(
          {length: Math.min(concurrency, syncedSectionIds.length)},
          async () => {
            while (cursor < syncedSectionIds.length) {
              const idx = cursor;
              cursor += 1;
              const secId = syncedSectionIds[idx];
              try {
                const secProducts =
                  await fetchAndCacheSectionProductsFromSc(secId);
                productsCount += secProducts.groupedProducts.length;
                packagesCount += secProducts.products.length;
              } catch (prodErr) {
                failedSections += 1;
                const existing = memorySectionProductsCache.get(secId);
                if (existing) {
                  productsCount += existing.groupedProducts.length;
                  packagesCount += existing.products.length;
                }
                console.warn(
                  `Catalog sync failed for section ${secId}:`,
                  prodErr,
                );
              }
            }
          },
        );
        await Promise.all(workers);

        if (failedSections > 0) {
          errors.push(`تعذر تحديث ${failedSections} قسم من المنتجات`);
        }

        // Clean up section-products cache entries for removed sections when sections sync succeeded
        if (failedSections === 0) {
          const activeSet = new Set(syncedSectionIds);
          for (const cachedKey of Array.from(memorySectionProductsCache.keys())) {
            if (!activeSet.has(cachedKey)) {
              memorySectionProductsCache.delete(cachedKey);
            }
          }
          const cacheKeys = syncedSectionIds.map(
            (id) => `${CATALOG_CACHE_SECTION_PRODUCTS_PREFIX}${id}`,
          );
          try {
            const db = await getDb();
            await db.query(
              `
              DELETE FROM catalog_cache
              WHERE cache_key LIKE $1 AND NOT (cache_key = ANY($2::text[]))
              `,
              [`${CATALOG_CACHE_SECTION_PRODUCTS_PREFIX}%`, cacheKeys],
            );
          } catch {
            // Ignore cleanup failure
          }
        }
      }

      try {
        const pmPayload = await fetchAndCachePaymentMethodsFromSc();
        paymentMethodsCount = pmPayload.paymentMethods.length;
      } catch (pmErr) {
        errors.push(
          pmErr instanceof Error ? pmErr.message : 'تعذر مزامنة طرق الدفع',
        );
        if (memoryPaymentMethodsCache) {
          paymentMethodsCount = memoryPaymentMethodsCache.paymentMethods.length;
        }
      }

      const lastStatus: CatalogSyncState['lastStatus'] =
        errors.length === 0
          ? 'success'
          : sectionsCount > 0 || paymentMethodsCount > 0 || packagesCount > 0
            ? 'partial'
            : 'error';

      const nextState: CatalogSyncState = {
        lastSyncAt: new Date().toISOString(),
        lastStatus,
        lastError: errors.length > 0 ? errors.join(' · ') : null,
        lastReason: reason,
        durationMs: Date.now() - startedAt,
        counts: {
          sections: sectionsCount,
          products: productsCount,
          packages: packagesCount,
          paymentMethods: paymentMethodsCount,
          failedSections,
        },
      };

      await persistCatalogSyncState(nextState);
      return nextState;
    } catch (err) {
      console.error('Catalog background sync error:', err);
      const nextState: CatalogSyncState = {
        lastSyncAt: new Date().toISOString(),
        lastStatus: 'error',
        lastError: 'فشلت عملية المزامنة في الخلفية، يرجى مراجعة سجلات الخادم.',
        lastReason: reason,
        durationMs: Date.now() - startedAt,
        counts: memorySyncState.counts,
      };
      await persistCatalogSyncState(nextState);
      return nextState;
    } finally {
      activeCatalogSyncPromise = null;
      scheduleNextCatalogSync();
    }
  })();

  return activeCatalogSyncPromise;
}

async function getAdminSyncStatusPayload() {
  const {intervalMinutes, state} = await readCatalogSyncSettingsFromDb();
  configuredSyncIntervalMinutes = intervalMinutes;
  if (state.lastSyncAt) {
    memorySyncState = state;
  }

  let cachedSectionsCount = state.counts.sections;
  let cachedProductsCount = state.counts.products;
  let cachedPackagesCount = state.counts.packages;
  let cachedPaymentMethodsCount = state.counts.paymentMethods;

  try {
    const db = await getDb();
    const [secRes, pmRes, prodRowsRes] = await Promise.all([
      db.query(
        `SELECT payload FROM catalog_cache WHERE cache_key = $1 LIMIT 1`,
        [CATALOG_CACHE_SECTIONS_KEY],
      ),
      db.query(
        `SELECT payload FROM catalog_cache WHERE cache_key = $1 LIMIT 1`,
        [CATALOG_CACHE_PAYMENT_METHODS_KEY],
      ),
      db.query(
        `SELECT payload FROM catalog_cache WHERE cache_key LIKE $1`,
        [`${CATALOG_CACHE_SECTION_PRODUCTS_PREFIX}%`],
      ),
    ]);

    if (secRes.rows.length > 0) {
      const secPayload = secRes.rows[0].payload as CachedSectionsPayload;
      if (Array.isArray(secPayload?.sections)) {
        cachedSectionsCount = secPayload.sections.length;
      }
    }
    if (pmRes.rows.length > 0) {
      const pmPayload = pmRes.rows[0].payload as CachedPaymentMethodsPayload;
      if (Array.isArray(pmPayload?.paymentMethods)) {
        cachedPaymentMethodsCount = pmPayload.paymentMethods.length;
      }
    }
    if (prodRowsRes.rows.length > 0) {
      let totalGroups = 0;
      let totalPackages = 0;
      for (const row of prodRowsRes.rows) {
        const sp = row.payload as CachedSectionProductsPayload;
        if (Array.isArray(sp?.groupedProducts)) {
          totalGroups += sp.groupedProducts.length;
        }
        if (Array.isArray(sp?.products)) {
          totalPackages += sp.products.length;
        }
      }
      cachedProductsCount = totalGroups;
      cachedPackagesCount = totalPackages;
    }
  } catch {
    // Fallback to state.counts
  }

  return {
    intervalMinutes: configuredSyncIntervalMinutes,
    syncInProgress: Boolean(activeCatalogSyncPromise),
    nextSyncAt:
      nextCatalogSyncAtMs !== null
        ? new Date(nextCatalogSyncAtMs).toISOString()
        : null,
    state: {
      ...state,
      counts: {
        sections: cachedSectionsCount,
        products: cachedProductsCount,
        packages: cachedPackagesCount,
        paymentMethods: cachedPaymentMethodsCount,
        failedSections: state.counts.failedSections,
      },
    },
  };
}

function startCatalogSyncScheduler(): void {
  void (async () => {
    try {
      const {intervalMinutes, state} = await readCatalogSyncSettingsFromDb();
      configuredSyncIntervalMinutes = intervalMinutes;
      memorySyncState = state;
      await Promise.all([
        getProfitMarginSettings().catch(() => {}),
        getNewsTickerSettings().catch(() => {}),
        getMaintenanceSettings().catch(() => {}),
      ]);

      // Pre-warm memory caches from PostgreSQL immediately on boot
      const [cachedSections, cachedPaymentMethods] = await Promise.all([
        readCatalogCache<CachedSectionsPayload>(CATALOG_CACHE_SECTIONS_KEY),
        readCatalogCache<CachedPaymentMethodsPayload>(
          CATALOG_CACHE_PAYMENT_METHODS_KEY,
        ),
      ]);
      if (cachedSections && Array.isArray(cachedSections.sections)) {
        memorySectionsCache = cachedSections;
      }
      if (
        cachedPaymentMethods &&
        Array.isArray(cachedPaymentMethods.paymentMethods)
      ) {
        memoryPaymentMethodsCache = cachedPaymentMethods;
      }
      let hasStaleSectionIcons = false;
      try {
        const db = await getDb();
        const sectionRows = await db.query(
          `SELECT cache_key, payload FROM catalog_cache WHERE cache_key LIKE $1`,
          [`${CATALOG_CACHE_SECTION_PRODUCTS_PREFIX}%`],
        );
        for (const row of sectionRows.rows) {
          const secId = String(row.cache_key).slice(
            CATALOG_CACHE_SECTION_PRODUCTS_PREFIX.length,
          );
          const payload = row.payload as CachedSectionProductsPayload;
          if (secId && payload && Array.isArray(payload.products)) {
            if (payload.iconPipelineVersion !== PRODUCT_ICON_PIPELINE_VERSION) {
              hasStaleSectionIcons = true;
            } else {
              memorySectionProductsCache.set(secId, payload);
            }
          }
        }
      } catch {
        // Ignore warm-up failure
      }

      const intervalMs = intervalMinutes * 60_000;
      const lastSyncMs = state.lastSyncAt
        ? new Date(state.lastSyncAt).getTime()
        : 0;
      const elapsedMs = Number.isFinite(lastSyncMs) && lastSyncMs > 0
        ? Date.now() - lastSyncMs
        : Number.POSITIVE_INFINITY;

      const cacheMissing =
        !memorySectionsCache ||
        !memoryPaymentMethodsCache ||
        memorySectionProductsCache.size === 0 ||
        hasStaleSectionIcons;

      if (cacheMissing || elapsedMs >= intervalMs) {
        scheduleNextCatalogSync(1_500);
      } else {
        scheduleNextCatalogSync(Math.max(5_000, intervalMs - elapsedMs));
      }
    } catch (err) {
      console.warn('Failed to initialize catalog sync scheduler:', err);
      scheduleNextCatalogSync(5_000);
    }
  })();
}

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;
  const distDir = path.resolve(import.meta.dirname, 'dist');
  let schemaStatus: SchemaVerificationResult | null = null;

  if (process.env.DATABASE_URL?.trim()) {
    try {
      schemaStatus = await ensureDatabaseSchema();
      console.log(
        `Database schema verified (${schemaStatus.tablesCount} tables; created tables: ${schemaStatus.missingTablesCreated.length}, created columns: ${schemaStatus.missingColumnsCreated.length})`,
      );
    } catch (err) {
      console.warn('Initial database schema verification deferred:', err);
    }
  }

  const isProdRuntime =
    process.env.NODE_ENV === 'production' ||
    process.env.npm_lifecycle_event === 'start';

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.locals.cspNonce = crypto.randomBytes(16).toString('base64');
    next();
  });
  app.use(
    helmet({
      // Allow embedding inside preview iframe and Google OAuth popup window.opener communication
      frameguard: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: {policy: 'same-origin'},
      referrerPolicy: {policy: 'strict-origin-when-cross-origin'},
      hsts: isProdRuntime
        ? {maxAge: 15_552_000, includeSubDomains: true}
        : false,
      contentSecurityPolicy: isProdRuntime
        ? {
            useDefaults: false,
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: [
                "'self'",
                'https://accounts.google.com',
                (_req, res) => `'nonce-${String((res as Response).locals.cspNonce ?? '')}'`,
              ],
              styleSrc: [
                "'self'",
                "'unsafe-inline'",
                'https://fonts.googleapis.com',
              ],
              fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
              imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
              connectSrc: [
                "'self'",
                'wss:',
                'ws:',
                'https://accounts.google.com',
                'https://oauth2.googleapis.com',
              ],
              objectSrc: ["'none'"],
              baseUri: ["'self'"],
              formAction: ["'self'", 'https://accounts.google.com'],
            },
          }
        : false,
    }),
  );

  app.use(
    express.json({
      limit: '64kb',
      verify: (req, _res, buf) => {
        (req as Request & {rawBody?: Buffer}).rawBody = buf;
      },
    }),
  );

  const createLimiter = (windowMs: number, max: number, message: string, skip?: (req: Request) => boolean) =>
    rateLimit({
      windowMs,
      max,
      standardHeaders: true,
      legacyHeaders: false,
      skip,
      message: {error: message},
    });

  app.use(
    '/api',
    createLimiter(
      60_000,
      300,
      'تم تجاوز الحد المسموح للطلبات، يرجى المحاولة بعد قليل.',
      (req) => req.path === '/health' || req.path === '/product-icon',
    ),
  );
  app.use(
    '/api/auth/login',
    createLimiter(
      15 * 60_000,
      15,
      'تم تجاوز عدد محاولات تسجيل الدخول، يرجى الانتظار قليلاً والمحاولة مجدداً.',
    ),
  );
  app.use(
    ['/api/auth/register/request-code', '/api/auth/forgot-password'],
    createLimiter(
      15 * 60_000,
      5,
      'تم تجاوز عدد طلبات إرسال الرموز، يرجى الانتظار 15 دقيقة والمحاولة مجدداً.',
    ),
  );
  app.use(
    ['/api/auth/register/verify', '/api/auth/reset-password', '/api/auth/refresh'],
    createLimiter(
      15 * 60_000,
      25,
      'تم تجاوز عدد المحاولات المسموح به، يرجى الانتظار قليلاً.',
    ),
  );
  app.use(
    ['/api/admin/login', '/api/admin/claim'],
    createLimiter(
      15 * 60_000,
      10,
      'تم تجاوز عدد محاولات الوصول للوحة التحكم، يرجى الانتظار 15 دقيقة.',
    ),
  );
  app.use(
    [
      '/api/auth/google/native',
      '/api/auth/google/native/session',
      '/api/auth/google/native/link',
      '/api/auth/google/url',
    ],
    createLimiter(
      15 * 60_000,
      25,
      'تم تجاوز عدد محاولات تسجيل الدخول عبر Google، يرجى الانتظار قليلاً.',
    ),
  );
  app.use(
    ['/api/account/password/change', '/api/account/password/enable'],
    createLimiter(
      15 * 60_000,
      10,
      'تم تجاوز عدد محاولات تعديل كلمة المرور، يرجى الانتظار 15 دقيقة.',
    ),
  );
  app.use(
    '/api/account/password/request-enable-code',
    createLimiter(
      15 * 60_000,
      5,
      'تم تجاوز عدد طلبات إرسال رمز التفعيل، يرجى الانتظار 15 دقيقة.',
    ),
  );
  app.use('/api/orders', (req, res, next) => {
    if (req.method === 'POST') return ordersPostLimiter(req, res, next);
    return next();
  });
  const ordersPostLimiter = createLimiter(
    60_000,
    20,
    'تم إرسال عدد كبير من طلبات الشراء، يرجى الانتظار دقيقة.',
  );
  const depositsPostLimiter = createLimiter(
    60_000,
    15,
    'تم إرسال عدد كبير من طلبات الإيداع، يرجى الانتظار دقيقة.',
  );
  app.use('/api/deposits', (req, res, next) => {
    if (req.method === 'POST') return depositsPostLimiter(req, res, next);
    return next();
  });
  const supportPostLimiter = createLimiter(
    60_000,
    30,
    'تم إرسال عدد كبير من الرسائل، يرجى الانتظار قليلاً.',
  );
  app.use('/api/support/messages', (req, res, next) => {
    if (req.method === 'POST') return supportPostLimiter(req, res, next);
    return next();
  });

  app.get('/api/health', async (_req, res) => {
    if (!schemaStatus && process.env.DATABASE_URL?.trim()) {
      try {
        schemaStatus = await ensureDatabaseSchema();
      } catch {
        // Keep null if unavailable
      }
    }
    res.json({
      ok: true,
      dbConfigured: Boolean(process.env.DATABASE_URL?.trim()),
      schemaVerified: Boolean(schemaStatus?.verified),
      tablesCount: schemaStatus?.tablesCount ?? 0,
      createdTablesCount: schemaStatus?.missingTablesCreated.length ?? 0,
      createdColumnsCount: schemaStatus?.missingColumnsCreated.length ?? 0,
      emailConfigured: Boolean(getResendApiKey()),
      scConfigured: Boolean(getScConfig().apiKey),
    });
  });

  app.get('/api/maintenance', async (_req, res, next) => {
    try {
      const settings = await getMaintenanceSettings();
      res.setHeader('Cache-Control', 'no-store');
      res.json({settings});
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/news', async (req, res, next) => {
    try {
      const maintenance = await getMaintenanceSettings();
      if (maintenance.enabled) {
        const resolved = await resolveAuthenticatedUserSession(req, res).catch(
          () => null,
        );
        if (!resolved || !isUserAdminEmail(resolved.user.email)) {
          res.status(503).json({
            error: maintenance.message,
            maintenance: true,
            maintenanceMessage: maintenance.message,
          });
          return;
        }
      }
      const settings = await getNewsTickerSettings();
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        settings: {
          enabled: settings.enabled,
          speedPxPerSec: settings.speedPxPerSec,
          items: settings.items.filter((item) => item.isActive),
          updatedAt: settings.updatedAt ?? null,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/sections', requireAuth, async (_req: AuthedRequest, res, next) => {
    try {
      const cached = await getCachedSectionsFirst();
      res.json(cached);
    } catch (err) {
      if (err instanceof ScUpstreamError) {
        res.status(err.statusCode).json({error: err.message});
        return;
      }
      console.error('Failed to fetch SC sections:', err);
      next(err);
    }
  });

  app.get('/api/product-icon', async (req, res) => {
    try {
      const maintenance = await getMaintenanceSettings();
      if (maintenance.enabled) {
        const resolved = await resolveAuthenticatedUserSession(req, res).catch(
          () => null,
        );
        if (!resolved || !isUserAdminEmail(resolved.user.email)) {
          res.status(503).end();
          return;
        }
      }
      const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
      if (!rawUrl || rawUrl.length > 1000) {
        res.status(400).end();
        return;
      }

      const {baseUrl, apiKey} = getScConfig();
      if (!baseUrl) {
        res.status(404).end();
        return;
      }

      let baseOrigin = '';
      let parsed: URL;
      try {
        baseOrigin = new URL(baseUrl).origin;
        parsed = new URL(rawUrl);
      } catch {
        res.status(400).end();
        return;
      }

      if (
        (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
        parsed.origin !== baseOrigin
      ) {
        res.status(403).end();
        return;
      }

      const headers: Record<string, string> = {
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*,*/*',
      };
      if (apiKey) {
        headers['X-Api-Key'] = apiKey;
      }

      const upstreamRes = await fetch(parsed.toString(), {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(12_000),
      });

      if (!upstreamRes.ok) {
        res.status(upstreamRes.status === 404 ? 404 : 502).end();
        return;
      }

      const ALLOWED_ICON_MIME_TYPES = new Set([
        'image/png',
        'image/jpeg',
        'image/jpg',
        'image/webp',
        'image/avif',
        'image/gif',
        'image/x-icon',
        'image/vnd.microsoft.icon',
        'image/svg+xml',
      ]);
      const contentType = (upstreamRes.headers.get('content-type') || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (!ALLOWED_ICON_MIME_TYPES.has(contentType)) {
        res.status(404).end();
        return;
      }

      const arrayBuffer = await upstreamRes.arrayBuffer();
      const buf = Buffer.from(arrayBuffer);
      if (buf.length === 0 || buf.length > 10 * 1024 * 1024) {
        res.status(404).end();
        return;
      }

      if (/^\/api\/icons\//i.test(parsed.pathname)) {
        const bufHash = crypto.createHash('sha256').update(buf).digest('hex');
        if (
          (bufHash === SC_MTN_FALLBACK_WEBP_SHA256 &&
            !/^\/api\/icons\/mtn/i.test(parsed.pathname)) ||
          bufHash === SC_GENERIC_SVG_PLACEHOLDER_SHA256
        ) {
          res.status(404).end();
          return;
        }
      }

      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.send(buf);
    } catch {
      res.status(502).end();
    }
  });

  app.get(
    '/api/sections/:sectionId/products',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const sectionId = String(req.params.sectionId ?? '').trim();
        if (!sectionId || sectionId.length > 120) {
          res.status(400).json({error: 'معرّف القسم غير صالح'});
          return;
        }

        const cached = await getCachedSectionProductsFirst(sectionId);
        const profitSettings = await getProfitMarginSettings();
        res.json(applyProfitMarginToSectionProductsPayload(cached, profitSettings));
      } catch (err) {
        if (err instanceof ScUpstreamError) {
          res.status(err.statusCode).json({error: err.message});
          return;
        }
        console.error('Failed to fetch SC section products:', err);
        next(err);
      }
    },
  );

  app.post('/api/orders', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const body =
        req.body && typeof req.body === 'object'
          ? (req.body as Record<string, unknown>)
          : {};

      const productId = Number(body.productId);
      const qtyRaw = body.qty === undefined ? 1 : Number(body.qty);
      const rawDynamicFields =
        body.dynamicFields &&
        typeof body.dynamicFields === 'object' &&
        !Array.isArray(body.dynamicFields)
          ? (body.dynamicFields as Record<string, unknown>)
          : {};

      if (!Number.isSafeInteger(productId) || productId <= 0) {
        res.status(400).json({error: 'معرّف الباقة غير صالح'});
        return;
      }

      if (!Number.isSafeInteger(qtyRaw) || qtyRaw <= 0) {
        res.status(400).json({error: 'الكمية المطلوبة غير صالحة'});
        return;
      }

      const {baseUrl, apiKey} = getScConfig();
      if (!apiKey) {
        res.status(503).json({
          error: 'خدمة تنفيذ الطلبات غير مضبوطة بعد. يرجى ضبط SC_API في متغيرات البيئة.',
        });
        return;
      }

      const db = await getDb();
      const pkgRes = await db.query(
        `
        SELECT
          product_id, section_id, game_id, game_name, package_name,
          price, available, is_active, min_qty, max_qty, dynamic_fields
        FROM section_product_packages
        WHERE product_id = $1
        LIMIT 1
        `,
        [productId],
      );

      if (pkgRes.rows.length === 0) {
        res.status(404).json({
          error: 'بيانات هذه الباقة غير محفوظة بعد، يرجى فتح القسم وتحديثه أولاً.',
        });
        return;
      }

      const pkgRow = pkgRes.rows[0];
      const isAvailable =
        Boolean(pkgRow.available) && Number(pkgRow.is_active ?? 1) === 1;
      if (!isAvailable) {
        res.status(400).json({error: 'هذه الباقة غير متوفرة للشحن حالياً'});
        return;
      }

      const minQty = Math.max(1, Number(pkgRow.min_qty ?? 1));
      const maxQty = Math.max(minQty, Number(pkgRow.max_qty ?? 1));
      if (qtyRaw < minQty || qtyRaw > maxQty) {
        res.status(400).json({
          error: `الكمية المسموحة لهذه الباقة هي من ${minQty} إلى ${maxQty}`,
        });
        return;
      }

      const expectedFields = Array.isArray(pkgRow.dynamic_fields)
        ? (pkgRow.dynamic_fields as Array<{
            name?: unknown;
            label?: unknown;
            required?: unknown;
          }>)
        : [];

      const cleanDynamicFields: Record<string, string> = {};
      for (const field of expectedFields) {
        const fieldName = String(field.name ?? '').trim();
        if (!fieldName) continue;
        const fieldLabel = String(field.label ?? fieldName);
        const val =
          rawDynamicFields[fieldName] !== undefined &&
          rawDynamicFields[fieldName] !== null
            ? String(rawDynamicFields[fieldName]).trim()
            : '';
        if (Boolean(field.required) && val.length === 0) {
          res.status(400).json({
            error: `يرجى إدخال ${fieldLabel}`,
          });
          return;
        }
        if (val.length > 200) {
          res.status(400).json({
            error: `قيمة ${fieldLabel} طويلة جداً`,
          });
          return;
        }
        if (val.length > 0) {
          cleanDynamicFields[fieldName] = val;
        }
      }

      // Preserve any extra non-empty dynamic fields if schema had none explicitly listed
      if (expectedFields.length === 0) {
        for (const [k, v] of Object.entries(rawDynamicFields)) {
          const key = k.trim();
          const val = v !== null && v !== undefined ? String(v).trim() : '';
          if (key && val && val.length <= 200) {
            cleanDynamicFields[key] = val;
          }
        }
      }

      const supplierUnitPrice = roundSypAmount(Number(pkgRow.price ?? 0), 10);
      const profitSettings = await getProfitMarginSettings();
      const resolvedMargin = resolveProfitMarginForPrice(
        supplierUnitPrice,
        profitSettings,
      );
      const unitPrice = applyProfitMargin(supplierUnitPrice, profitSettings);
      const totalCostSyp = roundSypAmount(unitPrice * qtyRaw, 10);
      const supplierTotalSyp = roundSypAmount(supplierUnitPrice * qtyRaw, 10);
      const profitSyp = roundSypAmount(
        Math.max(0, totalCostSyp - supplierTotalSyp),
        10,
      );
      const profitPercent = roundSypAmount(resolvedMargin.percent, 4);
      const profitMode = profitSettings.mode;
      if (!Number.isFinite(totalCostSyp) || totalCostSyp <= 0) {
        res.status(400).json({error: 'سعر الباقة غير صالح'});
        return;
      }

      const userId = req.user!.id;

      // Verify user balance & reserve amount atomically before upstream order call
      const reserveResult = await withTransaction(async (client) => {
        const userLock = await client.query(
          `SELECT id, balance_syp, is_banned FROM users WHERE id = $1 FOR UPDATE`,
          [userId],
        );
        if (userLock.rows.length === 0) {
          return {ok: false as const, status: 401, error: 'الحساب غير موجود'};
        }
        if (Boolean(userLock.rows[0].is_banned)) {
          return {
            ok: false as const,
            status: 403,
            error: 'هذا الحساب محظور ولا يمكنه إجراء طلبات',
          };
        }
        const currentBalance = roundSypAmount(
          Number(userLock.rows[0].balance_syp ?? 0),
          10,
        );
        if (currentBalance < totalCostSyp) {
          return {
            ok: false as const,
            status: 400,
            error: `رصيدك الحالي (${formatSypAmount(currentBalance)} SYP) غير كافٍ لإتمام هذا الطلب (${formatSypAmount(totalCostSyp)} SYP).`,
          };
        }

        const deducted = await client.query(
          `UPDATE users SET balance_syp = balance_syp - $1 WHERE id = $2 AND balance_syp >= $1 RETURNING balance_syp`,
          [totalCostSyp, userId],
        );
        if (deducted.rows.length === 0) {
          return {
            ok: false as const,
            status: 400,
            error: `رصيدك الحالي غير كافٍ لإتمام هذا الطلب (${formatSypAmount(totalCostSyp)} SYP).`,
          };
        }
        return {
          ok: true as const,
          balanceAfterReserve: roundSypAmount(
            Number(deducted.rows[0].balance_syp ?? 0),
            10,
          ),
        };
      });

      if (!reserveResult.ok) {
        res.status(reserveResult.status).json({error: reserveResult.error});
        return;
      }

      async function refundReservedBalance(): Promise<void> {
        await withTransaction(async (client) => {
          await client.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [
            userId,
          ]);
          await client.query(
            `UPDATE users SET balance_syp = balance_syp + $1 WHERE id = $2`,
            [totalCostSyp, userId],
          );
        }).catch((refundErr) => {
          console.error('CRITICAL: Failed to refund reserved order balance:', refundErr);
        });
      }

      let upstreamRes: globalThis.Response;
      try {
        upstreamRes = await fetch(`${baseUrl}/orders`, {
          method: 'POST',
          headers: {
            'X-Api-Key': apiKey,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            productId,
            qty: qtyRaw,
            dynamicFields: cleanDynamicFields,
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        });
      } catch (fetchErr) {
        const errCode =
          (fetchErr as {code?: string; cause?: {code?: string}})?.code ??
          (fetchErr as {cause?: {code?: string}})?.cause?.code ??
          '';
        const isDefinitiveUnreachable =
          errCode === 'ECONNREFUSED' ||
          errCode === 'ENOTFOUND' ||
          errCode === 'EAI_AGAIN';

        console.error('SC create order network error:', fetchErr);
        if (isDefinitiveUnreachable) {
          await refundReservedBalance();
          res.status(502).json({
            error: 'تعذر الاتصال بمزود تنفيذ الطلبات، لم يتم خصم الرصيد.',
          });
          return;
        }

        // Ambiguous timeout/reset: do NOT auto-refund because upstream may have accepted the order.
        const fallbackServiceName = String(pkgRow.game_name ?? '').trim();
        const fallbackPackageName = String(pkgRow.package_name ?? '').trim();
        const fallbackTitle =
          fallbackServiceName && fallbackPackageName && fallbackServiceName !== fallbackPackageName
            ? `${fallbackServiceName} — ${fallbackPackageName}`
            : fallbackPackageName || fallbackServiceName;
        let pendingOrderNumber = '';
        await withTransaction(async (client) => {
          let nsOrderNumber = generateNsOrderNumber();
          for (let attempt = 0; attempt < 5; attempt += 1) {
            const dupCheck = await client.query(
              `SELECT 1 FROM orders WHERE ns_order_number = $1 LIMIT 1`,
              [nsOrderNumber],
            );
            if (dupCheck.rows.length === 0) break;
            nsOrderNumber = generateNsOrderNumber();
          }
          pendingOrderNumber = nsOrderNumber;
          await client.query(
            `
            INSERT INTO orders (
              user_id, order_number, ns_order_number, title, service_name, package_name,
              product_id, section_id, qty, amount_syp,
              supplier_total_syp, profit_syp, profit_percent, profit_mode,
              status, dynamic_fields, digital_code, refunded
            )
            VALUES ($1, '', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'processing', $14::jsonb, NULL, FALSE)
            `,
            [
              userId,
              nsOrderNumber,
              fallbackTitle,
              fallbackServiceName,
              fallbackPackageName,
              productId,
              String(pkgRow.section_id ?? ''),
              qtyRaw,
              totalCostSyp,
              supplierTotalSyp,
              profitSyp,
              profitPercent,
              profitMode,
              JSON.stringify({...cleanDynamicFields, _reconciliation: 'upstream_timeout'}),
            ],
          );
          await client.query(
            `INSERT INTO transactions (user_id, amount_syp, type, note) VALUES ($1, $2, 'order', $3)`,
            [userId, -totalCostSyp, `طلب بانتظار التحقق (${nsOrderNumber})`],
          );
        }).catch((saveErr) => {
          console.error(
            `CRITICAL: Order timeout reconciliation record failed (userId=${userId}, productId=${productId}, totalCostSyp=${totalCostSyp}):`,
            saveErr,
          );
        });

        res.status(504).json({
          error: pendingOrderNumber
            ? `انتهت مهلة استجابة المزود. تم تسجيل الطلب (${pendingOrderNumber}) قيد التحقق لدى الإدارة لتجنب التكرار أو الخصم المزدوج.`
            : 'انتهت مهلة استجابة المزود. جارٍ مراجعة الطلب ومطابقته مع المزود لتجنب الخصم المزدوج.',
        });
        return;
      }

      const payload = (await upstreamRes.json().catch(() => ({}))) as {
        error?: boolean;
        message?: string;
        order?: {
          orderId?: string;
          status?: string;
          product?: string;
          productId?: number;
          category?: string;
          qty?: number;
          price?: number;
          newBalance?: number;
          code?: string | null;
        };
      };

      if (
        !upstreamRes.ok ||
        payload?.error ||
        !payload?.order ||
        !payload.order.orderId
      ) {
        await refundReservedBalance();
        if (payload?.message) {
          console.warn('SC create order rejected:', upstreamRes.status, payload.message);
        }
        const safeErrMsg =
          upstreamRes.status >= 400 && upstreamRes.status < 500
            ? 'تعذر قبول الطلب من المزود، يرجى التأكد من البيانات المدخلة. لم يتم خصم الرصيد.'
            : 'تعذر إرسال الطلب لدى المزود، لم يتم خصم الرصيد.';
        res
          .status(upstreamRes.status >= 400 && upstreamRes.status < 500 ? 400 : 502)
          .json({error: safeErrMsg});
        return;
      }

      const upstreamOrder = payload.order;
      const scOrderNumber = String(upstreamOrder.orderId).trim();
      const initialStatus = normalizeOrderStatus(
        upstreamOrder.status ?? 'processing',
      );
      const digitalCode =
        typeof upstreamOrder.code === 'string' && upstreamOrder.code.trim().length > 0
          ? upstreamOrder.code.trim()
          : null;

      const serviceName = String(pkgRow.game_name ?? '').trim();
      const packageName = String(
        upstreamOrder.product ?? pkgRow.package_name ?? '',
      ).trim();
      const title =
        serviceName && packageName && serviceName !== packageName
          ? `${serviceName} — ${packageName}`
          : packageName || serviceName;

      let finalized: {
        order: ReturnType<typeof mapOrderRow>;
        balanceSyp: number;
        isImmediatelyRejected: boolean;
        pendingDispatches: PendingFcmDispatch[];
      };
      try {
        finalized = await withTransaction(async (client) => {
          const isImmediatelyRejected = initialStatus === 'rejected';
          let finalBalance = reserveResult.balanceAfterReserve;
          const pendingDispatches: PendingFcmDispatch[] = [];

          if (isImmediatelyRejected) {
            await client.query(
              `SELECT id FROM users WHERE id = $1 FOR UPDATE`,
              [userId],
            );
            const refundedRes = await client.query(
              `UPDATE users SET balance_syp = balance_syp + $1 WHERE id = $2 RETURNING balance_syp`,
              [totalCostSyp, userId],
            );
            finalBalance = roundSypAmount(
              Number(refundedRes.rows[0].balance_syp ?? finalBalance),
              10,
            );
          }

          let nsOrderNumber = generateNsOrderNumber();
          for (let attempt = 0; attempt < 5; attempt += 1) {
            const dupCheck = await client.query(
              `SELECT 1 FROM orders WHERE ns_order_number = $1 LIMIT 1`,
              [nsOrderNumber],
            );
            if (dupCheck.rows.length === 0) break;
            nsOrderNumber = generateNsOrderNumber();
          }

          const insertedOrder = await client.query(
            `
            INSERT INTO orders (
              user_id, order_number, ns_order_number, title, service_name, package_name,
              product_id, section_id, qty, amount_syp,
              supplier_total_syp, profit_syp, profit_percent, profit_mode,
              status, dynamic_fields, digital_code, refunded
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17, $18)
            RETURNING *
            `,
            [
              userId,
              scOrderNumber,
              nsOrderNumber,
              title,
              serviceName,
              packageName,
              productId,
              String(pkgRow.section_id ?? ''),
              qtyRaw,
              totalCostSyp,
              supplierTotalSyp,
              profitSyp,
              profitPercent,
              profitMode,
              initialStatus,
              JSON.stringify(cleanDynamicFields),
              digitalCode,
              isImmediatelyRejected,
            ],
          );

          const mappedOrder = mapOrderRow(insertedOrder.rows[0]);
          const orderId = Number(insertedOrder.rows[0].id);

          await client.query(
            `
            INSERT INTO transactions (user_id, amount_syp, type, note)
            VALUES ($1, $2, 'order', $3)
            `,
            [userId, -totalCostSyp, `طلب ${title} (${nsOrderNumber})`],
          );

          if (isImmediatelyRejected) {
            await client.query(
              `
              INSERT INTO transactions (user_id, amount_syp, type, note)
              VALUES ($1, $2, 'refund', $3)
              `,
              [userId, totalCostSyp, `استرجاع رصيد طلب مرفوض (${nsOrderNumber})`],
            );
            const notifTitle = 'تم رفض الطلب وإرجاع الرصيد';
            const notifBody = `تم رفض طلب ${title} (${nsOrderNumber}) وإرجاع مبلغ ${formatSypAmount(totalCostSyp)} SYP إلى رصيدك.`;
            const recorded = await recordTypedNotification(client, {
              userId,
              type: 'order_rejected',
              title: notifTitle,
              body: notifBody,
              eventKey: `order_rejected:${orderId}`,
            });
            if (recorded.inserted) {
              pendingDispatches.push({
                userId,
                type: 'order_rejected',
                title: notifTitle,
                body: notifBody,
                notificationId: recorded.notificationId ?? undefined,
                route: 'orders',
                data: {orderId: String(orderId), orderNumber: nsOrderNumber},
              });
            }
            await resetLowBalanceFlagIfAboveThreshold(client, userId, finalBalance);
          } else {
            if (initialStatus === 'completed') {
              const notifTitle = 'اكتمل تنفيذ الطلب';
              const notifBody = digitalCode
                ? `اكتمل طلب ${title} (${nsOrderNumber}) وتم تسليم الكود الرقمي.`
                : `تم تنفيذ طلب ${title} (${nsOrderNumber}) بنجاح.`;
              const recorded = await recordTypedNotification(client, {
                userId,
                type: 'order_completed',
                title: notifTitle,
                body: notifBody,
                eventKey: `order_completed:${orderId}`,
              });
              if (recorded.inserted) {
                pendingDispatches.push({
                  userId,
                  type: 'order_completed',
                  title: notifTitle,
                  body: notifBody,
                  notificationId: recorded.notificationId ?? undefined,
                  route: 'orders',
                  data: {orderId: String(orderId), orderNumber: nsOrderNumber},
                });
              }
            }

            const previousBalanceSyp = roundSypAmount(
              finalBalance + totalCostSyp,
              10,
            );
            const lowBalanceAlert = await checkAndRecordLowBalanceAlert(client, {
              userId,
              previousBalanceSyp,
              newBalanceSyp: finalBalance,
              dedupeContext: `order:${orderId}`,
            });
            if (lowBalanceAlert) {
              pendingDispatches.push(lowBalanceAlert);
            }
          }

          return {
            order: mappedOrder,
            balanceSyp: finalBalance,
            isImmediatelyRejected,
            pendingDispatches,
          };
        });
      } catch (persistErr) {
        // Upstream already accepted & created scOrderNumber: NEVER blindly refund here!
        console.error(
          `CRITICAL: Upstream order succeeded (${scOrderNumber}) for userId=${userId}, totalCostSyp=${totalCostSyp} but local DB finalization failed:`,
          persistErr,
        );
        res.status(503).json({
          error:
            'تم إرسال الطلب إلى المزود بنجاح وجارٍ تثبيت سجله وتحديث رصيدك. يرجى عدم إعادة المحاولة ومراجعة سجل الطلبات بعد قليل.',
        });
        return;
      }

      if (finalized.pendingDispatches.length > 0) {
        void dispatchPendingFcmNotifications(finalized.pendingDispatches);
      }

      res.status(201).json({
        message: finalized.isImmediatelyRejected
          ? `تم رفض طلب ${packageName} (${finalized.order.orderNumber}) من المزود وتم إرجاع المبلغ إلى رصيدك`
          : `تم استلام طلب ${packageName} برقم ${finalized.order.orderNumber} وإرساله للتنفيذ بنجاح`,
        order: finalized.order,
        balanceSyp: finalized.balanceSyp,
      });
    } catch (err) {
      console.error('Failed to create order:', err);
      next(err);
    }
  });

  app.post(
    '/api/orders/sync-processing',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const db = await getDb();
        const userId = req.user!.id;

        const processingRes = await db.query(
          `
          SELECT id, order_number, title, amount_syp, status, digital_code, refunded
          FROM orders
          WHERE user_id = $1 AND status = 'processing' AND order_number <> ''
          ORDER BY created_at DESC
          `,
          [userId],
        );

        let updatedCount = 0;
        let refundedCount = 0;
        const processingRows = processingRes.rows;
        const checkedCount = processingRows.length;

        const upstreamMap = new Map<
          string,
          {status: 'processing' | 'completed' | 'rejected'; code: string | null}
        >();

        if (checkedCount > 0) {
          const {baseUrl, apiKey} = getScConfig();
          if (apiKey) {
            const orderIds = processingRows
              .map((r) => String(r.order_number ?? '').trim())
              .filter(Boolean);

            const chunks: string[][] = [];
            for (let i = 0; i < orderIds.length; i += 30) {
              chunks.push(orderIds.slice(i, i + 30));
            }

            for (const chunk of chunks) {
              const joinedIds = chunk.map(encodeURIComponent).join(',');
              try {
                const upstreamRes = await fetch(
                  `${baseUrl}/orders/${joinedIds}`,
                  {
                    method: 'GET',
                    headers: {
                      'X-Api-Key': apiKey,
                      Accept: 'application/json',
                    },
                    redirect: 'error',
                    signal: AbortSignal.timeout(15_000),
                  },
                );

                if (!upstreamRes.ok) {
                  continue;
                }

                const payload = (await upstreamRes.json().catch(() => ({}))) as {
                  error?: boolean;
                  order?: Record<string, unknown>;
                  orders?: Array<Record<string, unknown>>;
                };

                if (payload?.error) continue;

                const list = Array.isArray(payload.orders)
                  ? payload.orders
                  : payload.order && typeof payload.order === 'object'
                    ? [payload.order]
                    : [];

                for (const item of list) {
                  if (!item || typeof item !== 'object') {
                    continue;
                  }
                  const oid = String(item.orderId ?? '').trim();
                  if (!oid) continue;
                  const hasExplicitStatus =
                    typeof item.status === 'string' &&
                    item.status.trim().length > 0;
                  if (item.error === true && !hasExplicitStatus) {
                    continue;
                  }
                  const nextStatus = normalizeOrderStatus(item.status);
                  const nextCode =
                    typeof item.code === 'string' && item.code.trim().length > 0
                      ? item.code.trim()
                      : null;
                  upstreamMap.set(oid.toLowerCase(), {
                    status: nextStatus,
                    code: nextCode,
                  });
                }
              } catch (syncErr) {
                console.warn('Order status check chunk failed:', syncErr);
              }
            }
          }
        }

        const pendingOrderDispatches: PendingFcmDispatch[] = [];
        await withTransaction(async (client) => {
          if (upstreamMap.size > 0) {
            for (const [scOrderLower, info] of upstreamMap.entries()) {
              const lockedRes = await client.query(
                `
                SELECT id, ns_order_number, title, amount_syp, status, digital_code, refunded
                FROM orders
                WHERE user_id = $1 AND LOWER(order_number) = $2
                FOR UPDATE
                `,
                [userId, scOrderLower],
              );

              for (const row of lockedRes.rows) {
                const currentStatus = normalizeOrderStatus(row.status);
                if (currentStatus !== 'processing') continue;

                const displayOrderNumber =
                  String(row.ns_order_number ?? '').trim() || `#${row.id}`;

                const currentCode =
                  typeof row.digital_code === 'string' &&
                  row.digital_code.trim().length > 0
                    ? row.digital_code.trim()
                    : null;

                if (
                  info.status === 'processing' &&
                  (!info.code || info.code === currentCode)
                ) {
                  continue;
                }

                const shouldRefund =
                  info.status === 'rejected' && !Boolean(row.refunded);
                const amountSyp = roundSypAmount(
                  Number(row.amount_syp ?? 0),
                  10,
                );

                await client.query(
                  `
                  UPDATE orders
                  SET
                    status = $1,
                    digital_code = COALESCE($2, digital_code),
                    refunded = CASE WHEN $3 THEN TRUE ELSE refunded END,
                    updated_at = NOW()
                  WHERE id = $4
                  `,
                  [info.status, info.code, shouldRefund, row.id],
                );

                if (shouldRefund && amountSyp > 0) {
                  await client.query(
                    `SELECT id FROM users WHERE id = $1 FOR UPDATE`,
                    [userId],
                  );
                  const refundedUserRes = await client.query(
                    `UPDATE users SET balance_syp = balance_syp + $1 WHERE id = $2 RETURNING balance_syp`,
                    [amountSyp, userId],
                  );
                  await resetLowBalanceFlagIfAboveThreshold(
                    client,
                    userId,
                    roundSypAmount(
                      Number(refundedUserRes.rows[0]?.balance_syp ?? 0),
                      10,
                    ),
                  );
                  await client.query(
                    `
                    INSERT INTO transactions (user_id, amount_syp, type, note)
                    VALUES ($1, $2, 'refund', $3)
                    `,
                    [
                      userId,
                      amountSyp,
                      `استرجاع رصيد طلب مرفوض (${displayOrderNumber})`,
                    ],
                  );
                  const notifTitle = 'تم رفض الطلب وإرجاع الرصيد';
                  const notifBody = `تم رفض طلب ${row.title} (${displayOrderNumber}) وإرجاع مبلغ ${formatSypAmount(amountSyp)} SYP إلى رصيدك.`;
                  const recorded = await recordTypedNotification(client, {
                    userId,
                    type: 'order_rejected',
                    title: notifTitle,
                    body: notifBody,
                    eventKey: `order_rejected:${row.id}`,
                  });
                  if (recorded.inserted) {
                    pendingOrderDispatches.push({
                      userId,
                      type: 'order_rejected',
                      title: notifTitle,
                      body: notifBody,
                      notificationId: recorded.notificationId ?? undefined,
                      route: 'orders',
                      data: {
                        orderId: String(row.id),
                        orderNumber: displayOrderNumber,
                      },
                    });
                  }
                  refundedCount += 1;
                } else if (info.status === 'completed') {
                  const notifTitle = 'اكتمل تنفيذ الطلب';
                  const notifBody = info.code
                    ? `اكتمل طلب ${row.title} (${displayOrderNumber}) وتم تسليم الكود الرقمي.`
                    : `تم تنفيذ طلب ${row.title} (${displayOrderNumber}) بنجاح.`;
                  const recorded = await recordTypedNotification(client, {
                    userId,
                    type: 'order_completed',
                    title: notifTitle,
                    body: notifBody,
                    eventKey: `order_completed:${row.id}`,
                  });
                  if (recorded.inserted) {
                    pendingOrderDispatches.push({
                      userId,
                      type: 'order_completed',
                      title: notifTitle,
                      body: notifBody,
                      notificationId: recorded.notificationId ?? undefined,
                      route: 'orders',
                      data: {
                        orderId: String(row.id),
                        orderNumber: displayOrderNumber,
                      },
                    });
                  }
                }

                updatedCount += 1;
              }
            }
          }

          // Safety net: ensure any rejected order not yet marked refunded is atomically refunded once
          const unrefundedRes = await client.query(
            `
            SELECT id, ns_order_number, title, amount_syp
            FROM orders
            WHERE user_id = $1 AND status = 'rejected' AND refunded = FALSE AND amount_syp > 0
            FOR UPDATE
            `,
            [userId],
          );

          for (const row of unrefundedRes.rows) {
            const amountSyp = roundSypAmount(Number(row.amount_syp ?? 0), 10);
            if (amountSyp <= 0) continue;
            const displayOrderNumber =
              String(row.ns_order_number ?? '').trim() || `#${row.id}`;

            await client.query(
              `UPDATE orders SET refunded = TRUE, updated_at = NOW() WHERE id = $1`,
              [row.id],
            );
            await client.query(
              `SELECT id FROM users WHERE id = $1 FOR UPDATE`,
              [userId],
            );
            const refundedUserRes = await client.query(
              `UPDATE users SET balance_syp = balance_syp + $1 WHERE id = $2 RETURNING balance_syp`,
              [amountSyp, userId],
            );
            await resetLowBalanceFlagIfAboveThreshold(
              client,
              userId,
              roundSypAmount(
                Number(refundedUserRes.rows[0]?.balance_syp ?? 0),
                10,
              ),
            );
            await client.query(
              `
              INSERT INTO transactions (user_id, amount_syp, type, note)
              VALUES ($1, $2, 'refund', $3)
              `,
              [
                userId,
                amountSyp,
                `استرجاع رصيد طلب مرفوض (${displayOrderNumber})`,
              ],
            );
            const notifTitle = 'تم رفض الطلب وإرجاع الرصيد';
            const notifBody = `تم رفض طلب ${row.title} (${displayOrderNumber}) وإرجاع مبلغ ${formatSypAmount(amountSyp)} SYP إلى رصيدك.`;
            const recorded = await recordTypedNotification(client, {
              userId,
              type: 'order_rejected',
              title: notifTitle,
              body: notifBody,
              eventKey: `order_rejected:${row.id}`,
            });
            if (recorded.inserted) {
              pendingOrderDispatches.push({
                userId,
                type: 'order_rejected',
                title: notifTitle,
                body: notifBody,
                notificationId: recorded.notificationId ?? undefined,
                route: 'orders',
                data: {
                  orderId: String(row.id),
                  orderNumber: displayOrderNumber,
                },
              });
            }
            refundedCount += 1;
            updatedCount += 1;
          }
        });

        if (pendingOrderDispatches.length > 0) {
          void dispatchPendingFcmNotifications(pendingOrderDispatches);
        }

        const [ordersRes, userRes] = await Promise.all([
          db.query(
            `SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
            [userId],
          ),
          db.query(`SELECT balance_syp FROM users WHERE id = $1 LIMIT 1`, [
            userId,
          ]),
        ]);

        const latestBalance =
          userRes.rows.length > 0
            ? roundSypAmount(
                Number(userRes.rows[0].balance_syp ?? req.user!.balanceSyp),
                10,
              )
            : roundSypAmount(req.user!.balanceSyp, 10);

        res.json({
          checkedCount,
          updatedCount,
          refundedCount,
          balanceSyp: latestBalance,
          orders: ordersRes.rows.map((r) => mapOrderRow(r)),
        });
      } catch (err) {
        console.error('Failed to sync processing orders:', err);
        next(err);
      }
    },
  );

  app.get(
    '/api/deposit/payment-methods',
    requireAuth,
    async (_req: AuthedRequest, res, next) => {
      try {
        const [cached, depositSettings] = await Promise.all([
          getCachedPaymentMethodsFirst(),
          depositVerificationService.getSettings(),
        ]);
        res.json({
          ...cached,
          usdExchangeRate: depositSettings.usdExchangeRate,
        });
      } catch (err) {
        if (err instanceof ScUpstreamError) {
          res.status(err.statusCode).json({error: err.message});
          return;
        }
        console.error('Failed to fetch SC payment methods:', err);
        next(err);
      }
    },
  );

  app.get(
    '/api/deposits',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const db = await getDb();
        const [result, userRes] = await Promise.all([
          db.query(
            `
            SELECT *
            FROM deposits
            WHERE user_id = $1
            ORDER BY created_at DESC
            LIMIT 50
            `,
            [req.user!.id],
          ),
          db.query(`SELECT balance_syp FROM users WHERE id = $1 LIMIT 1`, [
            req.user!.id,
          ]),
        ]);

        const balanceSyp =
          userRes.rows.length > 0
            ? Number(userRes.rows[0].balance_syp ?? 0)
            : req.user!.balanceSyp;

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          deposits: result.rows.map((row) => mapHybridDepositRow(row)),
          balanceSyp,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/deposits',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      const methodId =
        typeof req.body?.methodId === 'string' ? req.body.methodId.trim() : '';
      const rawAmount = Number(req.body?.amount);
      const txId =
        typeof req.body?.txId === 'string' ? req.body.txId.trim() : '';
      const txIdNormalized = txId.toLowerCase();

      if (!methodId || methodId.length > 100) {
        res.status(400).json({error: 'يرجى اختيار طريقة إيداع صالحة'});
        return;
      }
      if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount > 1_000_000_000) {
        res.status(400).json({error: 'يرجى إدخال مبلغ إيداع صحيح'});
        return;
      }
      if (txId.length < 3 || txId.length > 120) {
        res.status(400).json({
          error: 'رقم العملية يجب أن يكون بين 3 و120 محرفاً',
        });
        return;
      }

      if (inFlightDepositTxIds.has(txIdNormalized)) {
        res.status(409).json({
          error: 'يتم معالجة رقم العملية هذا حالياً، يرجى الانتظار وعدم التكرار.',
        });
        return;
      }

      inFlightDepositTxIds.add(txIdNormalized);
      try {
        const {baseUrl, apiKey} = getScConfig();
        if (!apiKey) {
          res.status(503).json({
            error: 'خدمة الإيداع غير مضبوطة بعد. يرجى ضبط SC_API في متغيرات البيئة.',
          });
          return;
        }

        const db = await getDb();
        const existingTx = await db.query(
          `SELECT deposit_id FROM deposits WHERE tx_id_normalized = $1 LIMIT 1`,
          [txIdNormalized],
        );

        if (existingTx.rows.length > 0) {
          res.status(409).json({
            error: 'رقم العملية هذا مستخدم ومضاف مسبقاً، لا يمكن تكرار نفس العملية مرتين.',
          });
          return;
        }

        const cachedMethods = await getCachedPaymentMethodsFirst().catch(
          () => null,
        );
        const matchedCachedMethod = cachedMethods?.paymentMethods.find(
          (m) => m.id === methodId,
        );
        if (
          cachedMethods &&
          Array.isArray(cachedMethods.paymentMethods) &&
          cachedMethods.paymentMethods.length > 0 &&
          !matchedCachedMethod
        ) {
          res.status(400).json({error: 'طريقة الإيداع المختارة غير متاحة أو غير صالحة'});
          return;
        }

        const upstreamRes = await fetch(`${baseUrl}/deposits`, {
          method: 'POST',
          headers: {
            'X-Api-Key': apiKey,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            methodId,
            amount: rawAmount,
            txId,
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        });

        const rawText = await upstreamRes.text().catch(() => '');
        let payload: {
          error?: boolean;
          message?: string;
          deposit?: Record<string, unknown>;
        } = {};
        if (rawText) {
          try {
            payload = JSON.parse(rawText);
          } catch {
            payload = {};
          }
        }

        if (!upstreamRes.ok || payload?.error || !payload?.deposit) {
          if (payload?.message) {
            console.warn('SC create deposit rejected:', upstreamRes.status, payload.message);
          }
          const safeMsg =
            upstreamRes.status >= 400 && upstreamRes.status < 500
              ? 'تعذر إرسال طلب الإيداع، يرجى التأكد من البيانات ورقم العملية.'
              : 'تعذر الاتصال بمزود الإيداع حالياً، يرجى المحاولة لاحقاً.';
          const status =
            upstreamRes.status >= 400 && upstreamRes.status < 500
              ? upstreamRes.status
              : 502;
          res.status(status).json({error: safeMsg});
          return;
        }

        const d = payload.deposit;
        const depositId = Number(d.depositId ?? d.id);
        if (!Number.isSafeInteger(depositId) || depositId <= 0) {
          res.status(502).json({
            error: 'استجابة غير صالحة من مزود الإيداع (معرف الطلب مفقود).',
          });
          return;
        }

        const rawUpstreamAmount =
          d.amount !== undefined && d.amount !== null ? Number(d.amount) : NaN;
        if (!Number.isFinite(rawUpstreamAmount) || rawUpstreamAmount <= 0) {
          res.status(502).json({
            error: 'استجابة غير صالحة من مزود الإيداع (المبلغ غير صالح أو مفقود).',
          });
          return;
        }

        const rawUpstreamCurrency =
          typeof d.currency === 'string' && d.currency.trim()
            ? d.currency.trim().toUpperCase()
            : '';
        const currency =
          rawUpstreamCurrency ||
          (typeof matchedCachedMethod?.currency === 'string' &&
          matchedCachedMethod.currency.trim()
            ? matchedCachedMethod.currency.trim().toUpperCase()
            : '');
        if (!currency) {
          res.status(502).json({
            error: 'استجابة غير صالحة من مزود الإيداع (العملة مفقودة).',
          });
          return;
        }

        const depositNumber = String(d.depositNumber ?? `#${depositId}`);
        const confirmedMethodId = String(d.methodId ?? methodId);
        const methodName = String(
          d.method ?? matchedCachedMethod?.name ?? confirmedMethodId,
        );
        const confirmedAmount = rawUpstreamAmount;
        const feesEnabled = Boolean(d.feesEnabled);
        const feePercent = Number(d.feePercent ?? 0);
        const rate =
          d.rate !== null && d.rate !== undefined && Number(d.rate) > 0
            ? Number(d.rate)
            : null;
        const netAmount =
          d.netAmount !== undefined &&
          d.netAmount !== null &&
          Number.isFinite(Number(d.netAmount)) &&
          Number(d.netAmount) > 0
            ? Number(d.netAmount)
            : confirmedAmount;
        const confirmedTxId = String(d.txId ?? txId).trim();
        const upstreamCreatedAt = d.createdAt
          ? new Date(String(d.createdAt))
          : new Date();

        const savedDeposit = await depositVerificationService.createLocalDeposit({
          userId: req.user!.id,
          depositId,
          depositNumber,
          methodId: confirmedMethodId,
          methodName,
          currency,
          amount: confirmedAmount,
          feesEnabled,
          feePercent,
          rate,
          methodCachedRate:
            matchedCachedMethod?.rate !== null &&
            matchedCachedMethod?.rate !== undefined &&
            Number(matchedCachedMethod.rate) > 0
              ? Number(matchedCachedMethod.rate)
              : null,
          netAmount,
          txId: confirmedTxId,
          upstreamMessage:
            typeof payload.message === 'string' ? payload.message : '',
          upstreamCreatedAt: Number.isNaN(upstreamCreatedAt.getTime())
            ? new Date()
            : upstreamCreatedAt,
        });

        res.status(201).json({
          message: `تم إرسال طلب الإيداع بنجاح — رقم الإيداع ${depositNumber}`,
          deposit: savedDeposit,
        });
      } catch (err) {
        if (err instanceof DepositOperationError) {
          res.status(err.statusCode).json({error: err.message, code: err.code});
          return;
        }
        const pgCode = (err as {code?: string})?.code;
        if (pgCode === '23505') {
          res.status(409).json({
            error: 'رقم العملية أو رقم الإيداع مسجل مسبقاً، لا يمكن تكرار نفس العملية مرتين.',
          });
          return;
        }
        next(err);
      } finally {
        inFlightDepositTxIds.delete(txIdNormalized);
      }
    },
  );

  app.get(
    '/api/admin/status',
    requireAdminUser,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        res.setHeader('Cache-Control', 'no-store');
        const state = await getAdminPinState();
        let authenticated = false;

        const extractedAdmin = extractAdminToken(req);
        if (extractedAdmin) {
          const db = await getDb();
          const sessionRes = await db.query(
            `SELECT 1 FROM admin_sessions WHERE token_hash = $1 AND expires_at > NOW() LIMIT 1`,
            [hashToken(extractedAdmin.token)],
          );
          authenticated = sessionRes.rows.length > 0;
          if (!authenticated && extractedAdmin.source === 'cookie') {
            clearNamedCookie(req, res, ADMIN_COOKIE_NAME);
          }
        }

        res.json({
          authorized: true,
          requiresUserLogin: false,
          adminConfigured: true,
          needsSetup: state.needsSetup,
          authenticated,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post('/api/admin/claim', requireAdminUser, async (req: AdminAuthedRequest, res, next) => {
    try {
      if (!hasValidCookieMutationOrigin(req)) {
        res.status(403).json({error: 'طلب غير مصرح به'});
        return;
      }

      const state = await getAdminPinState();
      if (!state.needsSetup) {
        res.status(409).json({
          error: 'رمز PIN للوحة التحكم مضبوط بالفعل.',
        });
        return;
      }

      const rawPin =
        typeof req.body?.pin === 'string'
          ? req.body.pin.trim()
          : typeof req.body?.passcode === 'string'
            ? req.body.passcode.trim()
            : '';
      if (rawPin.length < ADMIN_PIN_MIN_LENGTH || rawPin.length > 32) {
        res.status(400).json({
          error: `رمز PIN للوحة التحكم يجب أن يكون بين ${ADMIN_PIN_MIN_LENGTH} و32 محرفاً.`,
        });
        return;
      }

      const pinHash = hashPassword(rawPin);
      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashToken(rawToken);
      const expiresAt = new Date(Date.now() + ADMIN_SESSION_TTL_MS);

      const claimed = await withTransaction(async (client) => {
        const existingRes = await client.query(
          `SELECT 1 FROM app_settings WHERE key IN ('admin_pin_hash', 'admin_passcode_hash') LIMIT 1`,
        );
        if (existingRes.rows.length > 0) {
          return false;
        }

        const inserted = await client.query(
          `
          INSERT INTO app_settings (key, value)
          VALUES ('admin_pin_hash', $1)
          ON CONFLICT (key) DO NOTHING
          RETURNING key
          `,
          [pinHash],
        );

        if (inserted.rows.length === 0) {
          return false;
        }

        await client.query(
          `INSERT INTO admin_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
          [tokenHash, req.user!.id, expiresAt],
        );
        return true;
      });

      if (!claimed) {
        res.status(409).json({error: 'تم إعداد رمز PIN للوحة التحكم مسبقاً.'});
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      setNamedCookie(req, res, ADMIN_COOKIE_NAME, rawToken);
      res.status(201).json({ok: true, adminToken: rawToken});
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/login', requireAdminUser, async (req: AdminAuthedRequest, res, next) => {
    try {
      if (!hasValidCookieMutationOrigin(req)) {
        res.status(403).json({error: 'طلب غير مصرح به'});
        return;
      }

      const userId = req.user!.id;
      const lockKey = `admin_pin_attempts:${userId}`;
      const now = Date.now();
      const attemptInfo = await getPersistedLockState(lockKey);
      if (attemptInfo && attemptInfo.lockedUntil > now) {
        res.status(429).json({
          error:
            'تم تجاوز عدد محاولات إدخال رمز PIN، يرجى الانتظار 10 دقائق والمحاولة مجدداً.',
        });
        return;
      }

      const rawPin =
        typeof req.body?.pin === 'string'
          ? req.body.pin.trim()
          : typeof req.body?.passcode === 'string'
            ? req.body.passcode.trim()
            : '';
      if (!rawPin) {
        res.status(400).json({error: 'يرجى إدخال رمز PIN للوحة التحكم'});
        return;
      }

      const state = await getAdminPinState();
      if (state.needsSetup) {
        res.status(409).json({error: 'يرجى تعيين رمز PIN للوحة التحكم أولاً.'});
        return;
      }

      let valid = false;
      if (state.envPin) {
        valid = constantTimeHashEquals(
          hashToken(rawPin),
          hashToken(state.envPin),
        );
      } else if (state.claimedHash) {
        valid = verifyPassword(rawPin, state.claimedHash);
      }

      if (!valid) {
        await recordPersistedFailedAttempt(
          lockKey,
          ADMIN_PIN_MAX_ATTEMPTS,
          ADMIN_PIN_LOCK_MS,
        );
        res.status(401).json({error: 'رمز PIN غير صحيح'});
        return;
      }

      await clearPersistedLockState(lockKey);

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashToken(rawToken);
      const expiresAt = new Date(Date.now() + ADMIN_SESSION_TTL_MS);

      const db = await getDb();
      await db.query(`DELETE FROM admin_sessions WHERE expires_at <= NOW()`);
      await db.query(
        `INSERT INTO admin_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
        [tokenHash, userId, expiresAt],
      );

      res.setHeader('Cache-Control', 'no-store');
      setNamedCookie(req, res, ADMIN_COOKIE_NAME, rawToken);
      res.json({ok: true, adminToken: rawToken});
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/logout', async (req, res, next) => {
    try {
      const headerAdminToken = String(req.headers['x-admin-token'] ?? '').trim();
      const cookieAdminToken = extractNamedCookieToken(req, ADMIN_COOKIE_NAME);

      if (!headerAdminToken && cookieAdminToken && !hasValidCookieMutationOrigin(req)) {
        res.status(403).json({error: 'طلب غير مصرح به'});
        return;
      }

      const tokenHashes = Array.from(
        new Set(
          [headerAdminToken, cookieAdminToken]
            .filter((t): t is string => Boolean(t))
            .map((t) => hashToken(t)),
        ),
      );

      if (tokenHashes.length > 0) {
        const db = await getDb();
        await db.query(
          `DELETE FROM admin_sessions WHERE token_hash = ANY($1::text[])`,
          [tokenHashes],
        );
      }

      res.setHeader('Cache-Control', 'no-store');
      clearNamedCookie(req, res, ADMIN_COOKIE_NAME);
      res.json({ok: true});
    } catch (err) {
      next(err);
    }
  });

  app.get(
    '/api/admin/deposits',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const db = await getDb();
        const statusFilter =
          typeof req.query.status === 'string'
            ? req.query.status.trim().toLowerCase()
            : '';
        const currencyFilter =
          typeof req.query.currency === 'string'
            ? req.query.currency.trim().toUpperCase()
            : '';
        const searchFilter =
          typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
        const dateFrom =
          typeof req.query.dateFrom === 'string'
            ? req.query.dateFrom.trim()
            : '';
        const dateTo =
          typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';

        const [allResult, settings] = await Promise.all([
          db.query(
            `
            SELECT
              d.*,
              u.username,
              u.email AS user_email,
              u.balance_syp AS user_balance_syp
            FROM deposits d
            JOIN users u ON u.id = d.user_id
            ORDER BY
              CASE
                WHEN d.needs_attention = TRUE THEN 0
                WHEN d.status IN ('awaiting_admin_approval', 'awaiting_verification', 'verification_failed', 'pending', 'processing', 'verified') THEN 1
                ELSE 2
              END,
              d.created_at DESC
            LIMIT 500
            `,
          ),
          depositVerificationService.getSettings(),
        ]);

        const allDeposits = allResult.rows.map((row) =>
          mapHybridAdminDepositRow(row),
        );

        const counts = {
          total: allDeposits.length,
          pending: allDeposits.filter(
            (d) =>
              d.status === 'pending' ||
              d.status === 'processing' ||
              d.status === 'awaiting_verification',
          ).length,
          awaitingVerification: allDeposits.filter(
            (d) => d.status === 'awaiting_verification',
          ).length,
          awaitingAdminApproval: allDeposits.filter(
            (d) =>
              d.status === 'awaiting_admin_approval' || d.status === 'verified',
          ).length,
          verificationFailed: allDeposits.filter(
            (d) => d.status === 'verification_failed',
          ).length,
          needsAttention: allDeposits.filter((d) => d.needsAttention).length,
          approved: allDeposits.filter((d) => d.status === 'approved').length,
          rejected: allDeposits.filter((d) => d.status === 'rejected').length,
          totalApprovedSyp: allDeposits
            .filter((d) => d.status === 'approved' && d.credited)
            .reduce((sum, d) => sum + d.addedBalance, 0),
        };

        const fromMs = dateFrom ? new Date(dateFrom).getTime() : NaN;
        const toMs = dateTo
          ? new Date(`${dateTo}T23:59:59.999Z`).getTime()
          : NaN;

        const filteredDeposits = allDeposits.filter((d) => {
          if (statusFilter && statusFilter !== 'all') {
            if (statusFilter === 'needs_attention') {
              if (!d.needsAttention) return false;
            } else if (statusFilter === 'pending_all') {
              if (
                !['pending', 'processing', 'awaiting_verification', 'verified', 'awaiting_admin_approval'].includes(
                  d.status,
                )
              ) {
                return false;
              }
            } else if (d.status !== statusFilter) {
              return false;
            }
          }
          if (currencyFilter && currencyFilter !== 'ALL') {
            if (d.originalCurrency.toUpperCase() !== currencyFilter) {
              return false;
            }
          }
          if (searchFilter) {
            const haystack = [
              d.localOrderNumber,
              String(d.depositId),
              d.depositNumber,
              d.txId,
              d.username,
              d.userEmail,
              d.methodName,
            ]
              .join(' ')
              .toLowerCase();
            if (!haystack.includes(searchFilter)) return false;
          }
          if (Number.isFinite(fromMs)) {
            const createdMs = new Date(d.createdAt).getTime();
            if (createdMs < fromMs) return false;
          }
          if (Number.isFinite(toMs)) {
            const createdMs = new Date(d.createdAt).getTime();
            if (createdMs > toMs) return false;
          }
          return true;
        });

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          deposits: filteredDeposits,
          counts,
          settings,
          integrationStatus: {
            scApiConfigured: Boolean(getScConfig().apiKey),
            scApiBaseUrl: getScConfig().baseUrl,
          },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/admin/deposits/:depositId/verify',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const depositId = Number(req.params.depositId);
        const outcome = await depositVerificationService.verifyDepositViaApi(
          depositId,
          {
            trigger: 'admin_manual',
            actor: {
              userId: req.user?.id ?? null,
              email: req.user?.email ?? null,
            },
          },
        );
        res.setHeader('Cache-Control', 'no-store');
        res.json(outcome);
      } catch (err) {
        if (err instanceof DepositOperationError) {
          res.status(err.statusCode).json({error: err.message, code: err.code});
          return;
        }
        console.error('Admin deposit verify failed:', err);
        next(err);
      }
    },
  );

  app.post(
    '/api/admin/deposits/:depositId/approve',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const depositId = Number(req.params.depositId);
        const override = Boolean(req.body?.override);
        const overrideJustification =
          typeof req.body?.overrideJustification === 'string'
            ? req.body.overrideJustification
            : '';
        const outcome = await depositVerificationService.approveDepositByAdmin(
          depositId,
          {
            userId: req.user?.id ?? null,
            email: req.user?.email ?? null,
          },
          {override, overrideJustification},
        );
        res.setHeader('Cache-Control', 'no-store');
        res.json(outcome);
      } catch (err) {
        if (err instanceof DepositOperationError) {
          res.status(err.statusCode).json({error: err.message, code: err.code});
          return;
        }
        console.error('Admin deposit approve failed:', err);
        next(err);
      }
    },
  );

  app.post(
    '/api/admin/deposits/:depositId/reject',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const depositId = Number(req.params.depositId);
        const reason =
          typeof req.body?.reason === 'string' ? req.body.reason : '';
        const outcome = await depositVerificationService.rejectDepositByAdmin(
          depositId,
          {
            userId: req.user?.id ?? null,
            email: req.user?.email ?? null,
          },
          reason,
        );
        res.setHeader('Cache-Control', 'no-store');
        res.json(outcome);
      } catch (err) {
        if (err instanceof DepositOperationError) {
          res.status(err.statusCode).json({error: err.message, code: err.code});
          return;
        }
        console.error('Admin deposit reject failed:', err);
        next(err);
      }
    },
  );

  app.post(
    '/api/admin/deposits/:depositId/financial-correction',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const depositId = Number(req.params.depositId);
        const action =
          req.body?.action === 'reverse_credit_and_reject' ||
          req.body?.action === 'reopen_to_pending_review'
            ? req.body.action
            : null;
        if (!action) {
          res.status(400).json({error: 'نوع التصحيح المالي غير صالح'});
          return;
        }
        const reason =
          typeof req.body?.reason === 'string' ? req.body.reason : '';
        const outcome =
          await depositVerificationService.applyFinancialCorrection(
            depositId,
            {
              userId: req.user?.id ?? null,
              email: req.user?.email ?? null,
            },
            {action, reason},
          );
        res.setHeader('Cache-Control', 'no-store');
        res.json(outcome);
      } catch (err) {
        if (err instanceof DepositOperationError) {
          res.status(err.statusCode).json({error: err.message, code: err.code});
          return;
        }
        console.error('Admin deposit financial correction failed:', err);
        next(err);
      }
    },
  );

  app.get(
    '/api/admin/deposits/:depositId/audit',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const depositId = Number(req.params.depositId);
        if (!Number.isSafeInteger(depositId) || depositId <= 0) {
          res.status(400).json({error: 'رقم طلب الإيداع غير صالح'});
          return;
        }
        const db = await getDb();
        const existsRes = await db.query(
          `SELECT deposit_id FROM deposits WHERE deposit_id = $1 LIMIT 1`,
          [depositId],
        );
        if (existsRes.rows.length === 0) {
          res.status(404).json({error: 'طلب الإيداع غير موجود'});
          return;
        }
        const logs =
          await depositVerificationService.getDepositAuditLogs(depositId);
        res.setHeader('Cache-Control', 'no-store');
        res.json({logs});
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/admin/deposit-settings',
    requireAdminAuth,
    async (_req: AdminAuthedRequest, res, next) => {
      try {
        const settings = await depositVerificationService.getSettings();
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          settings,
          integrationStatus: {
            scApiConfigured: Boolean(getScConfig().apiKey),
            scApiBaseUrl: getScConfig().baseUrl,
          },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.put(
    '/api/admin/deposit-settings',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const settings = await depositVerificationService.updateSettings(
          req.body ?? {},
          {
            userId: req.user?.id ?? null,
            email: req.user?.email ?? null,
          },
        );
        res.setHeader('Cache-Control', 'no-store');
        res.json({settings});
      } catch (err) {
        if (err instanceof DepositOperationError) {
          res.status(err.statusCode).json({error: err.message, code: err.code});
          return;
        }
        next(err);
      }
    },
  );

  app.post(
    '/api/admin/deposit-settings/test-connection',
    requireAdminAuth,
    async (_req: AdminAuthedRequest, res, next) => {
      try {
        const settings = await depositVerificationService.getSettings();
        if (!settings.adminPermissions.canManageSettings) {
          res.status(403).json({
            error: 'صلاحية إدارة إعدادات الإيداع غير مفعلة لهذا المشرف.',
          });
          return;
        }

        const {baseUrl, apiKey} = getScConfig();

        // Live SC-STORE API test (/me)
        let scApiCheck: {
          ok: boolean;
          statusCode: number | null;
          message: string;
          merchantEmail?: string | null;
        };
        if (!apiKey) {
          scApiCheck = {
            ok: false,
            statusCode: null,
            message: 'متغير البيئة SC_API غير مضبوط في الخادم.',
          };
        } else {
          try {
            const scRes = await fetch(`${baseUrl}/me`, {
              method: 'GET',
              headers: {
                'X-Api-Key': apiKey,
                Accept: 'application/json',
              },
              redirect: 'error',
              signal: AbortSignal.timeout(10_000),
            });
            const scBody = (await scRes.json().catch(() => ({}))) as {
              error?: boolean;
              message?: string;
              user?: {email?: string};
            };
            const ok = scRes.ok && !scBody.error && Boolean(scBody.user);
            if (!ok && scBody.message) {
              console.warn('[AdminTestConnection] SC upstream message:', scBody.message);
            }
            scApiCheck = {
              ok,
              statusCode: scRes.status,
              merchantEmail:
                typeof scBody.user?.email === 'string'
                  ? scBody.user.email
                  : null,
              message: ok
                ? 'تم الاتصال بـ SC - STORE API بنجاح والتحقق من مفتاح SC_API.'
                : `استجاب SC - STORE API بالحالة HTTP ${scRes.status}`,
            };
          } catch (err) {
            console.error('[AdminTestConnection] SC connection error:', err);
            scApiCheck = {
              ok: false,
              statusCode: null,
              message: 'تعذر الاتصال بـ SC - STORE API، يرجى التحقق من الشبكة والإعدادات.',
            };
          }
        }

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          checkedAt: new Date().toISOString(),
          scApiConfigured: Boolean(apiKey),
          scApiCheck,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/admin/orders',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
        const db = await getDb();

        const baseSelect = `
          SELECT
            o.*,
            u.username,
            u.email AS user_email,
            u.phone AS user_phone,
            u.balance_syp AS user_balance_syp,
            u.is_banned AS user_is_banned,
            u.created_at AS user_created_at
          FROM orders o
          JOIN users u ON u.id = o.user_id
        `;

        const result =
          rawQuery.length > 0
            ? await db.query(
                `
                ${baseSelect}
                WHERE
                  o.ns_order_number ILIKE $1 ESCAPE '\\'
                  OR o.order_number ILIKE $1 ESCAPE '\\'
                ORDER BY o.created_at DESC, o.id DESC
                LIMIT 50
                `,
                [`%${rawQuery.replace(/[%_\\]/g, '\\$&')}%`],
              )
            : await db.query(
                `
                ${baseSelect}
                ORDER BY o.created_at DESC, o.id DESC
                LIMIT 15
                `,
              );

        const orders = result.rows.map((row) => mapAdminOrderRow(row));
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          orders,
          query: rawQuery,
          isSearch: rawQuery.length > 0,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/admin/merchant-account',
    requireAdminAuth,
    async (_req: AdminAuthedRequest, res, next) => {
      try {
        const {baseUrl, apiKey} = getScConfig();
        if (!apiKey) {
          res.status(503).json({
            error: 'خدمة الحساب التجاري غير مضبوطة بعد. يرجى ضبط SC_API في متغيرات البيئة.',
          });
          return;
        }

        const upstreamRes = await fetch(`${baseUrl}/me`, {
          method: 'GET',
          headers: {
            'X-Api-Key': apiKey,
            Accept: 'application/json',
          },
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        });

        const payload = (await upstreamRes.json().catch(() => ({}))) as {
          error?: boolean;
          message?: string;
          user?: Record<string, unknown>;
        };

        if (!upstreamRes.ok || payload?.error || !payload?.user) {
          if (upstreamRes.status === 401 || upstreamRes.status === 403) {
            res.status(502).json({
              error: 'تعذر التحقق من مفتاح SC_API لدى مزود الحساب التجاري.',
            });
            return;
          }
          if (typeof payload?.message === 'string' && payload.message.trim()) {
            console.warn('[AdminMerchantAccount] SC upstream error:', payload.message.trim());
          }
          res.status(502).json({
            error: 'تعذر جلب بيانات الحساب التجاري حالياً.',
          });
          return;
        }

        const rawUser = payload.user;
        const parseBool = (val: unknown): boolean =>
          val === true ||
          val === 1 ||
          (typeof val === 'string' && val.trim().toLowerCase() === 'true');
        const parseNum = (val: unknown): number => {
          const cleaned =
            typeof val === 'string' ? val.replace(/,/g, '').trim() : val;
          const num = Number(cleaned ?? 0);
          return Number.isFinite(num) ? num : 0;
        };

        const user = {
          name: String(rawUser.name ?? '').trim(),
          email: String(rawUser.email ?? '').trim(),
          balance: roundSypAmount(parseNum(rawUser.balance), 10),
          emailVerified: parseBool(
            rawUser.emailVerified ?? rawUser.email_verified,
          ),
          identityVerified: parseBool(
            rawUser.identityVerified ?? rawUser.identity_verified,
          ),
          totalCompletedOrders: Math.max(
            0,
            Math.trunc(
              parseNum(
                rawUser.total_completed_orders ??
                  rawUser.totalCompletedOrders,
              ),
            ),
          ),
          totalSpending: roundSypAmount(
            parseNum(rawUser.total_spending ?? rawUser.totalSpending),
            10,
          ),
        };

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          error: false,
          user,
          fetchedAt: new Date().toISOString(),
        });
      } catch (err) {
        console.error('Failed to fetch SC merchant account (/me):', err);
        next(err);
      }
    },
  );

  app.get(
    '/api/admin/sync',
    requireAdminAuth,
    async (_req: AdminAuthedRequest, res, next) => {
      try {
        const status = await getAdminSyncStatusPayload();
        res.setHeader('Cache-Control', 'no-store');
        res.json(status);
      } catch (err) {
        next(err);
      }
    },
  );

  app.patch(
    '/api/admin/sync/settings',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const rawInterval = Number(req.body?.intervalMinutes);
        if (
          !Number.isFinite(rawInterval) ||
          !Number.isInteger(rawInterval) ||
          rawInterval < MIN_CATALOG_SYNC_INTERVAL_MINUTES ||
          rawInterval > MAX_CATALOG_SYNC_INTERVAL_MINUTES
        ) {
          res.status(400).json({
            error: `يرجى إدخال مدة صحيحة بالدقائق (من ${MIN_CATALOG_SYNC_INTERVAL_MINUTES} إلى ${MAX_CATALOG_SYNC_INTERVAL_MINUTES} دقيقة)`,
          });
          return;
        }

        const db = await getDb();
        await db.query(
          `
          INSERT INTO app_settings (key, value, updated_at)
          VALUES ($1, $2, NOW())
          ON CONFLICT (key) DO UPDATE SET
            value = EXCLUDED.value,
            updated_at = NOW()
          `,
          [CATALOG_SYNC_INTERVAL_SETTING_KEY, String(rawInterval)],
        );

        configuredSyncIntervalMinutes = rawInterval;
        const lastSyncMs = memorySyncState.lastSyncAt
          ? new Date(memorySyncState.lastSyncAt).getTime()
          : 0;
        const elapsedMs =
          Number.isFinite(lastSyncMs) && lastSyncMs > 0
            ? Date.now() - lastSyncMs
            : 0;
        const intervalMs = rawInterval * 60_000;
        const remainingMs =
          lastSyncMs > 0 ? Math.max(5_000, intervalMs - elapsedMs) : intervalMs;
        scheduleNextCatalogSync(remainingMs);

        const status = await getAdminSyncStatusPayload();
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ...status,
          message: `تم حفظ مدة المزامنة التلقائية (كل ${rawInterval} دقيقة).`,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/admin/sync/run',
    requireAdminAuth,
    async (_req: AdminAuthedRequest, res, next) => {
      try {
        const finalState = await runFullCatalogSync('manual');
        const status = await getAdminSyncStatusPayload();
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ...status,
          message:
            finalState.lastStatus === 'success'
              ? 'تمت مزامنة الأقسام والمنتجات وطرق الدفع بنجاح.'
              : finalState.lastStatus === 'partial'
                ? 'تمت المزامنة بشكل جزئي مع تعذر تحديث بعض العناصر.'
                : finalState.lastError || 'تعذرت المزامنة الحالية.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  async function loadAdminEarningsSummary(client: QueryableClient) {
    const ordersAgg = await client.query(
      `
      SELECT
        COALESCE(SUM(profit_syp), 0) AS total_profit_syp,
        COALESCE(SUM(CASE WHEN status = 'processing' THEN profit_syp ELSE 0 END), 0) AS pending_profit_syp,
        COUNT(*) FILTER (WHERE profit_syp > 0)::int AS profitable_orders_count
      FROM orders
      WHERE refunded = FALSE AND status <> 'rejected'
      `,
    );
    const withdrawalsAgg = await client.query(
      `
      SELECT COALESCE(SUM(amount_syp), 0) AS total_withdrawn_syp
      FROM profit_withdrawals
      `,
    );
    const withdrawalsList = await client.query(
      `
      SELECT id, amount_syp, created_at
      FROM profit_withdrawals
      ORDER BY created_at DESC, id DESC
      LIMIT 500
      `,
    );

    const totalProfitSyp = roundSypAmount(
      Number(ordersAgg.rows[0]?.total_profit_syp ?? 0),
      10,
    );
    const pendingProfitSyp = roundSypAmount(
      Number(ordersAgg.rows[0]?.pending_profit_syp ?? 0),
      10,
    );
    const profitableOrdersCount = Math.max(
      0,
      Number(ordersAgg.rows[0]?.profitable_orders_count ?? 0),
    );
    const totalWithdrawnSyp = roundSypAmount(
      Number(withdrawalsAgg.rows[0]?.total_withdrawn_syp ?? 0),
      10,
    );
    const availableProfitSyp = roundSypAmount(
      Math.max(0, totalProfitSyp - totalWithdrawnSyp),
      10,
    );

    return {
      totalProfitSyp,
      totalWithdrawnSyp,
      availableProfitSyp,
      profitableOrdersCount,
      pendingProfitSyp,
      withdrawals: withdrawalsList.rows.map((row) => ({
        id: Number(row.id),
        amountSyp: roundSypAmount(Number(row.amount_syp ?? 0), 10),
        createdAt:
          row.created_at instanceof Date
            ? row.created_at.toISOString()
            : String(row.created_at ?? ''),
      })),
    };
  }

  app.get(
    '/api/admin/earnings',
    requireAdminAuth,
    async (_req: AdminAuthedRequest, res, next) => {
      try {
        const db = await getDb();
        const summary = await loadAdminEarningsSummary(db);
        res.setHeader('Cache-Control', 'no-store');
        res.json(summary);
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/admin/earnings/withdraw',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const body =
          req.body && typeof req.body === 'object'
            ? (req.body as Record<string, unknown>)
            : {};
        const rawAmount =
          typeof body.amount === 'number'
            ? body.amount
            : typeof body.amount === 'string' && body.amount.trim() !== ''
              ? Number(body.amount.trim())
              : Number.NaN;
        const amountSyp = roundSypAmount(rawAmount, 10);
        if (!Number.isFinite(rawAmount) || !Number.isFinite(amountSyp) || amountSyp <= 0) {
          res.status(400).json({error: 'يرجى إدخال مبلغ سحب صالح أكبر من صفر.'});
          return;
        }

        const result = await withTransaction(async (client) => {
          await client.query(`SELECT pg_advisory_xact_lock(928374651)`);
          const ordersAgg = await client.query(
            `
            SELECT COALESCE(SUM(profit_syp), 0) AS total_profit_syp
            FROM orders
            WHERE refunded = FALSE AND status <> 'rejected'
            `,
          );
          const withdrawalsAgg = await client.query(
            `
            SELECT COALESCE(SUM(amount_syp), 0) AS total_withdrawn_syp
            FROM profit_withdrawals
            `,
          );
          const totalProfitSyp = roundSypAmount(
            Number(ordersAgg.rows[0]?.total_profit_syp ?? 0),
            10,
          );
          const totalWithdrawnSyp = roundSypAmount(
            Number(withdrawalsAgg.rows[0]?.total_withdrawn_syp ?? 0),
            10,
          );
          const availableProfitSyp = roundSypAmount(
            Math.max(0, totalProfitSyp - totalWithdrawnSyp),
            10,
          );

          if (amountSyp > availableProfitSyp) {
            return {
              ok: false as const,
              error: `المبلغ المطلوب يتجاوز الربح المتاح للسحب (${formatSypAmount(availableProfitSyp)} SYP).`,
            };
          }

          await client.query(
            `
            INSERT INTO profit_withdrawals (amount_syp)
            VALUES ($1)
            `,
            [amountSyp],
          );

          const summary = await loadAdminEarningsSummary(client);
          return {ok: true as const, summary};
        });

        res.setHeader('Cache-Control', 'no-store');
        if (!result.ok) {
          res.status(400).json({error: result.error});
          return;
        }

        res.json({
          ...result.summary,
          message: `تم سحب مبلغ ${formatSypAmount(amountSyp)} SYP من الأرباح بنجاح.`,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/admin/profit-margin',
    requireAdminAuth,
    async (_req: AdminAuthedRequest, res, next) => {
      try {
        const settings = await getProfitMarginSettings();
        res.setHeader('Cache-Control', 'no-store');
        res.json({settings});
      } catch (err) {
        next(err);
      }
    },
  );

  app.put(
    '/api/admin/profit-margin',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const body =
          req.body && typeof req.body === 'object'
            ? (req.body as Record<string, unknown>)
            : {};

        const mode =
          body.mode === 'fixed' || body.mode === 'tiered' ? body.mode : null;
        if (!mode) {
          res.status(400).json({
            error: 'وضع نسبة الربح غير صالح (ثابتة أو شرائح أسعار).',
          });
          return;
        }

        const rawFixedPercent = Number(body.fixedPercent ?? 0);
        if (
          !Number.isFinite(rawFixedPercent) ||
          rawFixedPercent < 0 ||
          rawFixedPercent > 10000
        ) {
          res.status(400).json({
            error: 'يرجى إدخال نسبة ربح موحدة صالحة بين 0 و 10000%.',
          });
          return;
        }

        if (!Array.isArray(body.tiers)) {
          res.status(400).json({error: 'قائمة شرائح الأسعار غير صالحة.'});
          return;
        }

        if (body.tiers.length > 100) {
          res.status(400).json({
            error: 'الحد الأقصى لعدد شرائح الأسعار هو 100 شريحة.',
          });
          return;
        }

        const validatedTiers: ProfitMarginTier[] = [];
        for (let i = 0; i < body.tiers.length; i += 1) {
          const item = body.tiers[i];
          if (!item || typeof item !== 'object') {
            res.status(400).json({
              error: `بيانات الشريحة رقم ${i + 1} غير صالحة.`,
            });
            return;
          }
          const t = item as Record<string, unknown>;
          const minPrice = Number(t.minPrice);
          const hasMax =
            t.maxPrice !== null &&
            t.maxPrice !== undefined &&
            t.maxPrice !== '';
          const maxPrice = hasMax ? Number(t.maxPrice) : null;
          const percent = Number(t.percent);

          if (!Number.isFinite(minPrice) || minPrice < 0) {
            res.status(400).json({
              error: `الحد الأدنى للسعر في الشريحة رقم ${i + 1} يجب أن يكون 0 أو أكثر.`,
            });
            return;
          }
          if (
            maxPrice !== null &&
            (!Number.isFinite(maxPrice) || maxPrice < minPrice)
          ) {
            res.status(400).json({
              error: `الحد الأعلى للسعر في الشريحة رقم ${i + 1} يجب أن يكون أكبر من أو يساوي الحد الأدنى.`,
            });
            return;
          }
          if (!Number.isFinite(percent) || percent < 0 || percent > 10000) {
            res.status(400).json({
              error: `نسبة الربح في الشريحة رقم ${i + 1} يجب أن تكون بين 0 و 10000%.`,
            });
            return;
          }

          const tierId =
            typeof t.id === 'string' && t.id.trim()
              ? t.id.trim().slice(0, 64)
              : `tier-${crypto.randomUUID().slice(0, 8)}`;

          validatedTiers.push({
            id: tierId,
            minPrice: roundSypAmount(minPrice, 10),
            maxPrice: maxPrice !== null ? roundSypAmount(maxPrice, 10) : null,
            percent: roundSypAmount(percent, 6),
          });
        }

        if (mode === 'tiered' && validatedTiers.length === 0) {
          res.status(400).json({
            error: 'يرجى إضافة شريحة سعر واحدة على الأقل عند اختيار نظام الشرائح.',
          });
          return;
        }

        const nowIso = new Date().toISOString();
        const nextSettings: ProfitMarginSettings = {
          mode,
          fixedPercent: roundSypAmount(rawFixedPercent, 6),
          tiers: sortProfitMarginTiers(validatedTiers),
          updatedAt: nowIso,
        };

        const db = await getDb();
        await db.query(
          `
          INSERT INTO app_settings (key, value, updated_at)
          VALUES ($1, $2, NOW())
          ON CONFLICT (key) DO UPDATE SET
            value = EXCLUDED.value,
            updated_at = NOW()
          `,
          [PROFIT_MARGIN_SETTING_KEY, JSON.stringify(nextSettings)],
        );

        memoryProfitMarginSettings = nextSettings;

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          settings: nextSettings,
          message:
            mode === 'fixed'
              ? `تم حفظ نسبة الربح الثابتة (${nextSettings.fixedPercent}%) وتطبيقها على المتجر بنجاح.`
              : `تم حفظ ${nextSettings.tiers.length} شريحة أسعار وتطبيقها على المتجر بنجاح.`,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/admin/news',
    requireAdminAuth,
    async (_req: AdminAuthedRequest, res, next) => {
      try {
        const settings = await getNewsTickerSettings();
        res.setHeader('Cache-Control', 'no-store');
        res.json({settings});
      } catch (err) {
        next(err);
      }
    },
  );

  app.put(
    '/api/admin/news',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const body =
          req.body && typeof req.body === 'object'
            ? (req.body as Record<string, unknown>)
            : {};

        if (typeof body.enabled !== 'boolean') {
          res.status(400).json({error: 'حالة تفعيل شريط الأخبار غير صالحة.'});
          return;
        }

        const rawSpeed = Number(body.speedPxPerSec);
        if (
          !Number.isFinite(rawSpeed) ||
          rawSpeed < MIN_NEWS_TICKER_SPEED ||
          rawSpeed > MAX_NEWS_TICKER_SPEED
        ) {
          res.status(400).json({
            error: `سرعة شريط الأخبار يجب أن تكون بين ${MIN_NEWS_TICKER_SPEED} و ${MAX_NEWS_TICKER_SPEED}.`,
          });
          return;
        }

        if (!Array.isArray(body.items)) {
          res.status(400).json({error: 'قائمة الأخبار غير صالحة.'});
          return;
        }

        if (body.items.length > 50) {
          res.status(400).json({
            error: 'الحد الأقصى لعدد الأخبار في الشريط هو 50 خبراً.',
          });
          return;
        }

        const validatedItems: NewsTickerItem[] = [];
        for (let i = 0; i < body.items.length; i += 1) {
          const entry = body.items[i];
          if (!entry || typeof entry !== 'object') {
            res.status(400).json({
              error: `بيانات الخبر رقم ${i + 1} غير صالحة.`,
            });
            return;
          }
          const item = entry as Record<string, unknown>;
          const text =
            typeof item.text === 'string'
              ? item.text.replace(/\s+/g, ' ').trim()
              : '';
          if (!text) {
            res.status(400).json({
              error: `نص الخبر رقم ${i + 1} لا يمكن أن يكون فارغاً.`,
            });
            return;
          }
          if (text.length > 300) {
            res.status(400).json({
              error: `نص الخبر رقم ${i + 1} يجب ألا يتجاوز 300 حرف.`,
            });
            return;
          }

          const id =
            typeof item.id === 'string' && item.id.trim()
              ? item.id.trim().slice(0, 64)
              : `news-${crypto.randomUUID().slice(0, 8)}`;
          const isActive =
            typeof item.isActive === 'boolean' ? item.isActive : true;

          validatedItems.push({id, text, isActive});
        }

        const nowIso = new Date().toISOString();
        const nextSettings: NewsTickerSettings = {
          enabled: body.enabled,
          speedPxPerSec: Math.round(rawSpeed),
          items: validatedItems,
          updatedAt: nowIso,
        };

        const db = await getDb();
        await db.query(
          `
          INSERT INTO app_settings (key, value, updated_at)
          VALUES ($1, $2, NOW())
          ON CONFLICT (key) DO UPDATE SET
            value = EXCLUDED.value,
            updated_at = NOW()
          `,
          [NEWS_TICKER_SETTING_KEY, JSON.stringify(nextSettings)],
        );

        memoryNewsTickerSettings = nextSettings;

        const activeCount = nextSettings.items.filter((i) => i.isActive).length;
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          settings: nextSettings,
          message: nextSettings.enabled
            ? `تم حفظ إعدادات شريط الأخبار (${activeCount} خبر فعّال بسرعة ${nextSettings.speedPxPerSec}).`
            : 'تم حفظ الإعدادات وإيقاف عرض شريط الأخبار مؤقتاً.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/admin/maintenance',
    requireAdminAuth,
    async (_req: AdminAuthedRequest, res, next) => {
      try {
        const settings = await getMaintenanceSettings();
        res.setHeader('Cache-Control', 'no-store');
        res.json({settings});
      } catch (err) {
        next(err);
      }
    },
  );

  app.put(
    '/api/admin/maintenance',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const body =
          req.body && typeof req.body === 'object'
            ? (req.body as Record<string, unknown>)
            : {};

        if (typeof body.enabled !== 'boolean') {
          res.status(400).json({error: 'حالة وضع الصيانة غير صالحة.'});
          return;
        }

        const rawMessage =
          typeof body.message === 'string'
            ? body.message.replace(/\s+/g, ' ').trim()
            : '';

        if (body.enabled && !rawMessage) {
          res.status(400).json({
            error: 'يرجى كتابة رسالة الصيانة التي ستظهر للزوار والمستخدمين.',
          });
          return;
        }

        if (rawMessage.length > 500) {
          res.status(400).json({
            error: 'رسالة الصيانة يجب ألا تتجاوز 500 حرف.',
          });
          return;
        }

        const nowIso = new Date().toISOString();
        const nextSettings: MaintenanceSettings = {
          enabled: body.enabled,
          message: rawMessage || DEFAULT_MAINTENANCE_MESSAGE,
          updatedAt: nowIso,
        };

        const db = await getDb();
        await db.query(
          `
          INSERT INTO app_settings (key, value, updated_at)
          VALUES ($1, $2, NOW())
          ON CONFLICT (key) DO UPDATE SET
            value = EXCLUDED.value,
            updated_at = NOW()
          `,
          [MAINTENANCE_SETTING_KEY, JSON.stringify(nextSettings)],
        );

        memoryMaintenanceSettings = nextSettings;
        if (nextSettings.enabled && closeNonAdminSupportSockets) {
          closeNonAdminSupportSockets();
        }

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          settings: nextSettings,
          message: nextSettings.enabled
            ? 'تم تفعيل وضع الصيانة: الموقع مغلق للجميع ومتاح لحساب الإدارة فقط.'
            : 'تم إيقاف وضع الصيانة وعاد الموقع متاحاً للجميع.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/admin/broadcasts',
    requireAdminAuth,
    async (_req: AdminAuthedRequest, res, next) => {
      try {
        const history = await getBroadcastHistory();
        res.setHeader('Cache-Control', 'no-store');
        res.json({history});
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/admin/broadcasts',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const title =
          typeof req.body?.title === 'string' ? req.body.title.trim() : '';
        const body =
          typeof req.body?.body === 'string' ? req.body.body.trim() : '';
        const audience: AdminBroadcastAudience =
          req.body?.audience === 'all' ? 'all' : 'active';

        if (!title || title.length > 140) {
          res.status(400).json({
            error: 'يرجى إدخال عنوان الإذاعة (بحد أقصى 140 حرفاً).',
          });
          return;
        }

        if (!body || body.length > 1000) {
          res.status(400).json({
            error: 'يرجى إدخال نص الإذاعة (بحد أقصى 1000 حرف).',
          });
          return;
        }

        const broadcastId = `bc-${crypto.randomUUID().slice(0, 8)}`;
        const outcome = await withTransaction(async (client) => {
          const inserted = await client.query(
            `
            INSERT INTO notifications (user_id, type, title, body, event_key)
            SELECT id, 'public_broadcast', $1, $2, $3
            FROM users
            WHERE ($4::boolean OR NOT is_banned)
            ON CONFLICT (user_id, event_key) WHERE event_key IS NOT NULL DO NOTHING
            RETURNING user_id
            `,
            [title, body, `broadcast:${broadcastId}`, audience === 'all'],
          );

          const recipientUserIds = inserted.rows.map((r) => Number(r.user_id));
          const recipientsCount = recipientUserIds.length;
          const existingRes = await client.query(
            `SELECT value FROM app_settings WHERE key = $1 LIMIT 1 FOR UPDATE`,
            [BROADCAST_HISTORY_SETTING_KEY],
          );
          const currentHistory =
            existingRes.rows.length > 0
              ? normalizeBroadcastHistory(
                  JSON.parse(String(existingRes.rows[0].value)),
                )
              : [];

          const item: AdminBroadcastItem = {
            id: broadcastId,
            title,
            body,
            audience,
            recipientsCount,
            createdAt: new Date().toISOString(),
          };

          const nextHistory = [item, ...currentHistory].slice(0, 20);
          await client.query(
            `
            INSERT INTO app_settings (key, value, updated_at)
            VALUES ($1, $2, NOW())
            ON CONFLICT (key) DO UPDATE SET
              value = EXCLUDED.value,
              updated_at = NOW()
            `,
            [BROADCAST_HISTORY_SETTING_KEY, JSON.stringify(nextHistory)],
          );

          return {item, history: nextHistory, recipientUserIds};
        });

        if (outcome.recipientUserIds.length > 0) {
          void dispatchBroadcastFcmNotifications({
            userIds: outcome.recipientUserIds,
            title,
            body,
            broadcastId: outcome.item.id,
          });
        }

        res.setHeader('Cache-Control', 'no-store');
        res.status(201).json({
          item: outcome.item,
          history: outcome.history,
          message:
            outcome.item.recipientsCount > 0
              ? `تم إرسال الإذاعة العامة بنجاح إلى ${outcome.item.recipientsCount.toLocaleString('en-US')} مستخدم.`
              : 'تم حفظ الإذاعة العامة (لا يوجد مستخدمون مطابقون حالياً).',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.delete(
    '/api/admin/notifications',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const outcome = await withTransaction(async (client) => {
          const result = await client.query(
            `
            WITH deleted AS (
              DELETE FROM notifications
              RETURNING user_id
            )
            SELECT
              COUNT(*)::int AS deleted_count,
              COUNT(DISTINCT user_id)::int AS affected_users
            FROM deleted
            `,
          );

          const existingHistoryRes = await client.query(
            `SELECT value FROM app_settings WHERE key = $1 LIMIT 1 FOR UPDATE`,
            [BROADCAST_HISTORY_SETTING_KEY],
          );

          let clearedBroadcasts = 0;
          if (existingHistoryRes.rows.length > 0) {
            try {
              const parsed = JSON.parse(
                String(existingHistoryRes.rows[0].value),
              );
              clearedBroadcasts = normalizeBroadcastHistory(parsed).length;
            } catch {
              clearedBroadcasts = 0;
            }
            await client.query(`DELETE FROM app_settings WHERE key = $1`, [
              BROADCAST_HISTORY_SETTING_KEY,
            ]);
          }

          return {
            deletedCount: Number(result.rows[0]?.deleted_count ?? 0),
            affectedUsers: Number(result.rows[0]?.affected_users ?? 0),
            clearedBroadcasts,
          };
        });

        const {deletedCount, affectedUsers, clearedBroadcasts} = outcome;

        console.info(
          `[admin] notifications_cleared adminUserId=${req.user!.id} deletedCount=${deletedCount} affectedUsers=${affectedUsers} clearedBroadcasts=${clearedBroadcasts}`,
        );

        let message: string;
        if (deletedCount > 0 && clearedBroadcasts > 0) {
          message = `تم حذف ${deletedCount.toLocaleString('en-US')} إشعار من حسابات ${affectedUsers.toLocaleString('en-US')} مستخدم، ومسح ${clearedBroadcasts.toLocaleString('en-US')} إذاعة من سجل لوحة التحكم نهائياً.`;
        } else if (deletedCount > 0) {
          message = `تم حذف ${deletedCount.toLocaleString('en-US')} إشعار من حسابات ${affectedUsers.toLocaleString('en-US')} مستخدم بشكل نهائي.`;
        } else if (clearedBroadcasts > 0) {
          message = `تم مسح ${clearedBroadcasts.toLocaleString('en-US')} إذاعة من سجل لوحة التحكم بشكل نهائي (لا توجد إشعارات حالية لدى المستخدمين).`;
        } else {
          message =
            'لا توجد إشعارات لدى المستخدمين أو في سجل لوحة التحكم لحذفها حالياً.';
        }

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ok: true,
          deletedCount,
          affectedUsers,
          clearedBroadcasts,
          history: [],
          message,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/admin/users',
    requireAdminAuth,
    async (_req: AdminAuthedRequest, res, next) => {
      try {
        const db = await getDb();
        const result = await db.query(
          `
          SELECT
            u.id,
            u.username,
            u.email,
            u.phone,
            u.balance_syp,
            u.is_banned,
            u.banned_at,
            u.google_sub,
            u.google_email,
            u.password_enabled,
            (COALESCE(u.password_hash, '') <> '') AS has_password_hash,
            u.username_required,
            u.created_at,
            COALESCE(dep.deposits_count, 0) AS deposits_count,
            COALESCE(dep.approved_deposits_syp, 0) AS approved_deposits_syp,
            COALESCE(ord.orders_count, 0) AS orders_count
          FROM users u
          LEFT JOIN (
            SELECT
              user_id,
              COUNT(*)::int AS deposits_count,
              COALESCE(SUM(CASE WHEN status = 'approved' AND credited THEN COALESCE(added_balance, credit_amount_syp) ELSE 0 END), 0)::numeric AS approved_deposits_syp
            FROM deposits
            GROUP BY user_id
          ) dep ON dep.user_id = u.id
          LEFT JOIN (
            SELECT user_id, COUNT(*)::int AS orders_count
            FROM orders
            GROUP BY user_id
          ) ord ON ord.user_id = u.id
          ORDER BY u.created_at DESC, u.id DESC
          `,
        );

        const users = result.rows.map((row) => mapAdminUserRow(row));
        const counts = {
          total: users.length,
          active: users.filter((u) => !u.isBanned).length,
          banned: users.filter((u) => u.isBanned).length,
          totalBalanceSyp: roundSypAmount(
            users.reduce((sum, u) => sum + u.balanceSyp, 0),
            10,
          ),
        };

        res.setHeader('Cache-Control', 'no-store');
        res.json({users, counts});
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/admin/users/:id/balance',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const targetId = Number(req.params.id);
        if (!Number.isSafeInteger(targetId) || targetId <= 0) {
          res.status(400).json({error: 'معرّف المستخدم غير صالح'});
          return;
        }

        const operation =
          req.body?.operation === 'add' || req.body?.operation === 'deduct'
            ? req.body.operation
            : null;
        const rawAmount = Number(req.body?.amount);
        const amount = roundSypAmount(rawAmount, 10);
        const noteRaw =
          typeof req.body?.note === 'string' ? req.body.note.trim() : '';

        if (!operation) {
          res.status(400).json({error: 'نوع العملية غير صالح (إضافة أو خصم)'});
          return;
        }

        if (!Number.isFinite(rawAmount) || !Number.isFinite(amount) || amount <= 0) {
          res.status(400).json({
            error: 'يرجى إدخال مبلغ صحيح أكبر من الصفر بالليرة السورية',
          });
          return;
        }

        if (noteRaw.length > 200) {
          res.status(400).json({error: 'الملاحظة طويلة جداً (الحد الأقصى 200 حرف)'});
          return;
        }

        const outcome = await withTransaction(async (client) => {
          const userRes = await client.query(
            `SELECT id, balance_syp FROM users WHERE id = $1 FOR UPDATE`,
            [targetId],
          );
          if (userRes.rows.length === 0) {
            return {status: 'not_found' as const};
          }

          const currentBalance = roundSypAmount(
            Number(userRes.rows[0].balance_syp),
            10,
          );
          if (operation === 'deduct' && currentBalance < amount) {
            return {status: 'insufficient' as const};
          }

          const delta = operation === 'add' ? amount : -amount;
          const updated = await client.query(
            `UPDATE users SET balance_syp = balance_syp + $1 WHERE id = $2 RETURNING *`,
            [delta, targetId],
          );

          const note =
            noteRaw ||
            (operation === 'add'
              ? 'إضافة رصيد من لوحة التحكم'
              : 'خصم رصيد من لوحة التحكم');

          await client.query(
            `INSERT INTO transactions (user_id, amount_syp, type, note) VALUES ($1, $2, $3, $4)`,
            [
              targetId,
              delta,
              operation === 'add' ? 'admin_credit' : 'admin_debit',
              note,
            ],
          );

          const pendingDispatches: PendingFcmDispatch[] = [];
          const notifTitle =
            operation === 'add'
              ? 'تمت إضافة رصيد إلى حسابك'
              : 'تم خصم رصيد من حسابك';
          const notifBody =
            operation === 'add'
              ? `تمت إضافة ${formatSypAmount(amount)} SYP إلى رصيدك (${note}).`
              : `تم خصم ${formatSypAmount(amount)} SYP من رصيدك (${note}).`;

          const recordedAlert = await recordTypedNotification(client, {
            userId: targetId,
            type: 'private_alert',
            title: notifTitle,
            body: notifBody,
            eventKey: `private_alert:${crypto.randomUUID()}`,
          });
          if (recordedAlert.inserted) {
            pendingDispatches.push({
              userId: targetId,
              type: 'private_alert',
              title: notifTitle,
              body: notifBody,
              notificationId: recordedAlert.notificationId ?? undefined,
              route: 'notifications',
            });
          }

          const newBalance = roundSypAmount(Number(updated.rows[0].balance_syp), 10);
          if (operation === 'add') {
            await resetLowBalanceFlagIfAboveThreshold(client, targetId, newBalance);
          } else {
            const lowBalanceAlert = await checkAndRecordLowBalanceAlert(client, {
              userId: targetId,
              previousBalanceSyp: currentBalance,
              newBalanceSyp: newBalance,
              dedupeContext: `admin_deduct:${targetId}:${crypto.randomUUID()}`,
            });
            if (lowBalanceAlert) {
              pendingDispatches.push(lowBalanceAlert);
            }
          }

          return {
            status: 'ok' as const,
            balanceSyp: newBalance,
            pendingDispatches,
          };
        });

        if (outcome.status === 'not_found') {
          res.status(404).json({error: 'المستخدم غير موجود'});
          return;
        }
        if (outcome.status === 'insufficient') {
          res.status(400).json({
            error: 'رصيد المستخدم الحالي أقل من المبلغ المطلوب خصمه',
          });
          return;
        }

        if (outcome.pendingDispatches.length > 0) {
          void dispatchPendingFcmNotifications(outcome.pendingDispatches);
        }

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ok: true,
          balanceSyp: outcome.balanceSyp,
          message:
            operation === 'add'
              ? `تمت إضافة ${formatSypAmount(amount)} SYP إلى رصيد المستخدم.`
              : `تم خصم ${formatSypAmount(amount)} SYP من رصيد المستخدم.`,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/admin/users/:id/notify',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const targetId = Number(req.params.id);
        if (!Number.isSafeInteger(targetId) || targetId <= 0) {
          res.status(400).json({error: 'معرّف المستخدم غير صالح'});
          return;
        }

        const title =
          typeof req.body?.title === 'string' ? req.body.title.trim() : '';
        const body =
          typeof req.body?.body === 'string' ? req.body.body.trim() : '';

        if (!title || title.length > 140) {
          res.status(400).json({
            error: 'يرجى إدخال عنوان التنبيه (بحد أقصى 140 حرفاً)',
          });
          return;
        }

        if (!body || body.length > 1000) {
          res.status(400).json({
            error: 'يرجى إدخال نص التنبيه (بحد أقصى 1000 حرف)',
          });
          return;
        }

        const db = await getDb();
        const exists = await db.query(
          `SELECT id FROM users WHERE id = $1 LIMIT 1`,
          [targetId],
        );
        if (exists.rows.length === 0) {
          res.status(404).json({error: 'المستخدم غير موجود'});
          return;
        }

        const recorded = await recordTypedNotification(db, {
          userId: targetId,
          type: 'private_alert',
          title,
          body,
          eventKey: `private_alert:${crypto.randomUUID()}`,
        });

        if (recorded.inserted) {
          void dispatchUserFcmNotification({
            userId: targetId,
            type: 'private_alert',
            title,
            body,
            notificationId: recorded.notificationId ?? undefined,
            route: 'notifications',
          });
        }

        res.setHeader('Cache-Control', 'no-store');
        res.status(201).json({
          ok: true,
          message: 'تم إرسال التنبيه إلى المستخدم بنجاح.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.patch(
    '/api/admin/users/:id/ban',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const targetId = Number(req.params.id);
        if (!Number.isSafeInteger(targetId) || targetId <= 0) {
          res.status(400).json({error: 'معرّف المستخدم غير صالح'});
          return;
        }

        if (typeof req.body?.banned !== 'boolean') {
          res.status(400).json({error: 'قيمة حالة الحظر غير صالحة'});
          return;
        }
        const banned = req.body.banned;

        const db = await getDb();
        const targetRes = await db.query(
          `SELECT id, email FROM users WHERE id = $1 LIMIT 1`,
          [targetId],
        );
        if (targetRes.rows.length === 0) {
          res.status(404).json({error: 'المستخدم غير موجود'});
          return;
        }

        const target = targetRes.rows[0];
        if (
          banned &&
          (Number(target.id) === req.user!.id ||
            isUserAdminEmail(String(target.email)))
        ) {
          res.status(400).json({
            error: 'لا يمكن حظر حساب الإدارة الرئيسي.',
          });
          return;
        }

        await withTransaction(async (client) => {
          await client.query(
            `
            UPDATE users
            SET is_banned = $1,
                banned_at = CASE WHEN $1 THEN NOW() ELSE NULL END
            WHERE id = $2
            `,
            [banned, targetId],
          );

          if (banned) {
            await revokeUserAuthTokens(client, targetId);
          }
        });

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ok: true,
          isBanned: banned,
          message: banned
            ? 'تم حظر المستخدم وإنهاء جلساته النشطة.'
            : 'تم فك الحظر عن حساب المستخدم بنجاح.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.patch(
    '/api/admin/users/:id/password',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const targetId = Number(req.params.id);
        if (!Number.isSafeInteger(targetId) || targetId <= 0) {
          res.status(400).json({error: 'معرّف المستخدم غير صالح'});
          return;
        }

        const newPassword =
          typeof req.body?.newPassword === 'string'
            ? req.body.newPassword
            : '';
        if (newPassword.length < 8 || newPassword.length > 128) {
          res.status(400).json({
            error: 'كلمة المرور الجديدة يجب أن تكون بين 8 و128 محرفاً',
          });
          return;
        }

        const db = await getDb();
        const exists = await db.query(
          `SELECT id FROM users WHERE id = $1 LIMIT 1`,
          [targetId],
        );
        if (exists.rows.length === 0) {
          res.status(404).json({error: 'المستخدم غير موجود'});
          return;
        }

        const passwordHash = hashPassword(newPassword);
        await withTransaction(async (client) => {
          await client.query(
            `UPDATE users SET password_hash = $1, password_enabled = TRUE WHERE id = $2`,
            [passwordHash, targetId],
          );
          if (targetId !== req.user!.id) {
            await revokeUserAuthTokens(client, targetId);
          } else {
            await client.query(`DELETE FROM admin_sessions WHERE user_id = $1`, [
              targetId,
            ]);
            if (req.tokenHash) {
              await client.query(
                `DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2`,
                [targetId, req.tokenHash],
              );
              await client.query(
                `
                UPDATE refresh_tokens
                SET revoked_at = NOW()
                WHERE user_id = $1
                  AND revoked_at IS NULL
                  AND id NOT IN (
                    SELECT refresh_token_id
                    FROM sessions
                    WHERE token_hash = $2 AND refresh_token_id IS NOT NULL
                  )
                `,
                [targetId, req.tokenHash],
              );
            }
          }
          await client.query(
            `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`,
            [
              targetId,
              'تحديث كلمة المرور',
              'تم تعيين أو تغيير كلمة مرور حسابك من قبل إدارة المتجر.',
            ],
          );
        });

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ok: true,
          message: 'تم تحديث كلمة المرور وتفعيل الدخول بالبريد وكلمة المرور بنجاح.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/admin/users/:id/enable-password',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const targetId = Number(req.params.id);
        if (!Number.isSafeInteger(targetId) || targetId <= 0) {
          res.status(400).json({error: 'معرّف المستخدم غير صالح'});
          return;
        }

        const newPassword =
          typeof req.body?.newPassword === 'string'
            ? req.body.newPassword
            : '';
        if (newPassword.length < 8 || newPassword.length > 128) {
          res.status(400).json({
            error: 'كلمة المرور الجديدة يجب أن تكون بين 8 و128 محرفاً',
          });
          return;
        }

        const db = await getDb();
        const exists = await db.query(
          `SELECT id FROM users WHERE id = $1 LIMIT 1`,
          [targetId],
        );
        if (exists.rows.length === 0) {
          res.status(404).json({error: 'المستخدم غير موجود'});
          return;
        }

        const passwordHash = hashPassword(newPassword);
        await withTransaction(async (client) => {
          await client.query(
            `UPDATE users SET password_hash = $1, password_enabled = TRUE WHERE id = $2`,
            [passwordHash, targetId],
          );
          await client.query(
            `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`,
            [
              targetId,
              'تم تفعيل الدخول بالبريد وكلمة المرور',
              'تم تعيين كلمة مرور وتفعيل الدخول بالبريد الإلكتروني لحسابك من قبل الإدارة.',
            ],
          );
        });

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ok: true,
          message: 'تم تعيين كلمة المرور وتفعيل تسجيل الدخول بالبريد الإلكتروني بنجاح.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.delete(
    '/api/admin/users/:id/google-link',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const targetId = Number(req.params.id);
        if (!Number.isSafeInteger(targetId) || targetId <= 0) {
          res.status(400).json({error: 'معرّف المستخدم غير صالح'});
          return;
        }

        const outcome = await withTransaction(async (client) => {
          const userRes = await client.query(
            `
            SELECT id, google_sub, password_enabled,
                   (COALESCE(password_hash, '') <> '') AS has_password_hash
            FROM users
            WHERE id = $1
            LIMIT 1
            FOR UPDATE
            `,
            [targetId],
          );
          if (userRes.rows.length === 0) {
            return {status: 'not_found' as const};
          }
          const row = userRes.rows[0];
          if (!row.google_sub) {
            return {status: 'not_linked' as const};
          }
          if (!Boolean(row.password_enabled) || !Boolean(row.has_password_hash)) {
            return {status: 'last_method' as const};
          }

          await client.query(
            `
            UPDATE users
            SET google_sub = NULL,
                google_email = NULL,
                google_linked_at = NULL
            WHERE id = $1
            `,
            [targetId],
          );
          await client.query(
            `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`,
            [
              targetId,
              'إلغاء ربط حساب Google',
              'تم إلغاء ربط حساب Google من حسابك من قبل الإدارة. يمكنك تسجيل الدخول بالبريد وكلمة المرور.',
            ],
          );
          return {status: 'ok' as const};
        });

        if (outcome.status === 'not_found') {
          res.status(404).json({error: 'المستخدم غير موجود'});
          return;
        }
        if (outcome.status === 'not_linked') {
          res.status(400).json({error: 'هذا الحساب غير مرتبط بـ Google حالياً'});
          return;
        }
        if (outcome.status === 'last_method') {
          res.status(400).json({
            error:
              'لا يمكن إلغاء ربط Google لأن المستخدم لا يملك كلمة مرور مفعّلة. فعّل الدخول بالبريد وكلمة المرور أولاً.',
          });
          return;
        }

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ok: true,
          message: 'تم إلغاء ربط حساب Google عن المستخدم بنجاح.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.delete(
    '/api/admin/users/:id/password-login',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const targetId = Number(req.params.id);
        if (!Number.isSafeInteger(targetId) || targetId <= 0) {
          res.status(400).json({error: 'معرّف المستخدم غير صالح'});
          return;
        }

        const outcome = await withTransaction(async (client) => {
          const userRes = await client.query(
            `
            SELECT id, email, google_sub, password_enabled,
                   (COALESCE(password_hash, '') <> '') AS has_password_hash
            FROM users
            WHERE id = $1
            LIMIT 1
            FOR UPDATE
            `,
            [targetId],
          );
          if (userRes.rows.length === 0) {
            return {status: 'not_found' as const};
          }
          const row = userRes.rows[0];
          if (
            Number(row.id) === req.user!.id ||
            isUserAdminEmail(String(row.email))
          ) {
            return {status: 'protected_admin' as const};
          }
          if (!Boolean(row.password_enabled) || !Boolean(row.has_password_hash)) {
            return {status: 'already_disabled' as const};
          }
          if (!row.google_sub) {
            return {status: 'no_google' as const};
          }

          await client.query(
            `UPDATE users SET password_hash = '', password_enabled = FALSE WHERE id = $1`,
            [targetId],
          );
          if (targetId !== req.user!.id) {
            await revokeUserAuthTokens(client, targetId);
          }
          await client.query(
            `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`,
            [
              targetId,
              'تعطيل الدخول بكلمة المرور',
              'تم إلغاء ربط تسجيل الدخول بالبريد وكلمة المرور من قبل الإدارة. يمكنك تسجيل الدخول عبر Google.',
            ],
          );
          return {status: 'ok' as const};
        });

        if (outcome.status === 'not_found') {
          res.status(404).json({error: 'المستخدم غير موجود'});
          return;
        }
        if (outcome.status === 'protected_admin') {
          res.status(400).json({
            error: 'لا يمكن إلغاء ربط الدخول بكلمة المرور لحساب الإدارة الرئيسي.',
          });
          return;
        }
        if (outcome.status === 'already_disabled') {
          res.status(400).json({
            error: 'الدخول بالبريد وكلمة المرور معطّل بالفعل لهذا الحساب.',
          });
          return;
        }
        if (outcome.status === 'no_google') {
          res.status(400).json({
            error:
              'لا يمكن إلغاء ربط الدخول بالبريد وكلمة المرور لأن الحساب غير مرتبط بـ Google.',
          });
          return;
        }

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ok: true,
          message: 'تم إلغاء ربط تسجيل الدخول بالبريد وكلمة المرور بنجاح.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.patch(
    '/api/admin/users/:id/phone',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const targetId = Number(req.params.id);
        if (!Number.isSafeInteger(targetId) || targetId <= 0) {
          res.status(400).json({error: 'معرّف المستخدم غير صالح'});
          return;
        }

        const phone =
          typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
        if (!PHONE_REGEX.test(phone)) {
          res.status(400).json({
            error: 'صيغة رقم الهاتف غير صالحة (أرقام و + فقط بحد أقصى 24 محرفاً)',
          });
          return;
        }
        if (phone.length > 0 && phone.replace(/\D/g, '').length < 6) {
          res.status(400).json({
            error: 'رقم الهاتف يجب أن يحتوي على 6 أرقام على الأقل أو يترك فارغاً لمسحه',
          });
          return;
        }

        const db = await getDb();
        const updated = await db.query(
          `UPDATE users SET phone = $1 WHERE id = $2 RETURNING id, phone`,
          [phone, targetId],
        );
        if (updated.rows.length === 0) {
          res.status(404).json({error: 'المستخدم غير موجود'});
          return;
        }

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ok: true,
          phone: String(updated.rows[0].phone ?? ''),
          message: phone
            ? 'تم تحديث رقم الهاتف بنجاح.'
            : 'تم مسح رقم الهاتف بنجاح.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.patch(
    '/api/admin/users/:id/username',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const targetId = Number(req.params.id);
        if (!Number.isSafeInteger(targetId) || targetId <= 0) {
          res.status(400).json({error: 'معرّف المستخدم غير صالح'});
          return;
        }

        const username =
          typeof req.body?.username === 'string'
            ? req.body.username.trim()
            : '';
        if (!USERNAME_REGEX.test(username)) {
          res.status(400).json({
            error:
              'اسم المستخدم يجب أن يكون بين 3 و30 حرفاً (أحرف إنجليزية، أرقام، أو _ . - فقط)',
          });
          return;
        }

        const usernameLower = username.toLowerCase();
        const db = await getDb();
        const conflict = await db.query(
          `SELECT id FROM users WHERE username_lower = $1 AND id <> $2 LIMIT 1`,
          [usernameLower, targetId],
        );
        if (conflict.rows.length > 0) {
          res.status(409).json({error: 'اسم المستخدم مستخدم لحساب آخر بالفعل'});
          return;
        }

        const updated = await db.query(
          `UPDATE users SET username = $1, username_lower = $2, username_required = FALSE WHERE id = $3 RETURNING id, username`,
          [username, usernameLower, targetId],
        );
        if (updated.rows.length === 0) {
          res.status(404).json({error: 'المستخدم غير موجود'});
          return;
        }

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ok: true,
          username: String(updated.rows[0].username),
          message: 'تم تغيير اسم المستخدم بنجاح.',
        });
      } catch (err) {
        const pgCode = (err as {code?: string})?.code;
        if (pgCode === '23505') {
          res.status(409).json({error: 'اسم المستخدم مستخدم لحساب آخر بالفعل'});
          return;
        }
        next(err);
      }
    },
  );

  app.patch(
    '/api/admin/users/:id/email',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const targetId = Number(req.params.id);
        if (!Number.isSafeInteger(targetId) || targetId <= 0) {
          res.status(400).json({error: 'معرّف المستخدم غير صالح'});
          return;
        }

        const email =
          typeof req.body?.email === 'string'
            ? req.body.email.trim().toLowerCase()
            : '';
        if (!EMAIL_REGEX.test(email) || email.length > 254) {
          res.status(400).json({error: 'يرجى إدخال بريد إلكتروني صحيح'});
          return;
        }

        const db = await getDb();
        const targetRes = await db.query(
          `SELECT id, email FROM users WHERE id = $1 LIMIT 1`,
          [targetId],
        );
        if (targetRes.rows.length === 0) {
          res.status(404).json({error: 'المستخدم غير موجود'});
          return;
        }

        const target = targetRes.rows[0];
        if (
          Number(target.id) === req.user!.id ||
          isUserAdminEmail(String(target.email))
        ) {
          res.status(400).json({
            error:
              'لا يمكن تغيير البريد الإلكتروني لحساب الإدارة الرئيسي حفاظاً على صلاحية الدخول.',
          });
          return;
        }

        const conflict = await db.query(
          `SELECT id FROM users WHERE email = $1 AND id <> $2 LIMIT 1`,
          [email, targetId],
        );
        if (conflict.rows.length > 0) {
          res.status(409).json({error: 'البريد الإلكتروني مسجل لحساب آخر بالفعل'});
          return;
        }

        await db.query(`UPDATE users SET email = $1 WHERE id = $2`, [
          email,
          targetId,
        ]);

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ok: true,
          email,
          message: 'تم تغيير البريد الإلكتروني بنجاح.',
        });
      } catch (err) {
        const pgCode = (err as {code?: string})?.code;
        if (pgCode === '23505') {
          res.status(409).json({error: 'البريد الإلكتروني مسجل لحساب آخر بالفعل'});
          return;
        }
        next(err);
      }
    },
  );

  app.delete(
    '/api/admin/users/:id',
    requireAdminAuth,
    async (req: AdminAuthedRequest, res, next) => {
      try {
        const targetId = Number(req.params.id);
        if (!Number.isSafeInteger(targetId) || targetId <= 0) {
          res.status(400).json({error: 'معرّف المستخدم غير صالح'});
          return;
        }

        const db = await getDb();
        const targetRes = await db.query(
          `SELECT id, email FROM users WHERE id = $1 LIMIT 1`,
          [targetId],
        );
        if (targetRes.rows.length === 0) {
          res.status(404).json({error: 'المستخدم غير موجود'});
          return;
        }

        const target = targetRes.rows[0];
        if (
          Number(target.id) === req.user!.id ||
          isUserAdminEmail(String(target.email))
        ) {
          res.status(400).json({
            error: 'لا يمكن حذف حساب الإدارة الرئيسي.',
          });
          return;
        }

        await db.query(`DELETE FROM users WHERE id = $1`, [targetId]);

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ok: true,
          message: 'تم حذف حساب المستخدم وجميع سجلاته المرتبطة بشكل نهائي.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post('/api/auth/register/request-code', async (req, res, next) => {
    try {
      const maintenance = await getMaintenanceSettings();
      if (maintenance.enabled) {
        res.status(503).json({
          error: maintenance.message,
          maintenance: true,
          maintenanceMessage: maintenance.message,
        });
        return;
      }
      const username =
        typeof req.body?.username === 'string' ? req.body.username.trim() : '';
      const email =
        typeof req.body?.email === 'string'
          ? req.body.email.trim().toLowerCase()
          : '';
      const password =
        typeof req.body?.password === 'string' ? req.body.password : '';

      if (!USERNAME_REGEX.test(username)) {
        res.status(400).json({
          error:
            'اسم المستخدم يجب أن يكون بين 3 و30 حرفاً (أحرف إنجليزية، أرقام، أو _ . - فقط)',
        });
        return;
      }

      if (!EMAIL_REGEX.test(email) || email.length > 254) {
        res.status(400).json({error: 'يرجى إدخال بريد إلكتروني صحيح'});
        return;
      }

      if (password.length < 8 || password.length > 128) {
        res.status(400).json({
          error: 'كلمة المرور يجب أن تكون 8 أحرف على الأقل',
        });
        return;
      }

      if (!getResendApiKey()) {
        throw new EmailServiceNotConfiguredError();
      }

      const usernameLower = username.toLowerCase();
      const db = await getDb();

      const existing = await db.query(
        `SELECT username_lower, email FROM users WHERE username_lower = $1 OR email = $2 LIMIT 1`,
        [usernameLower, email],
      );

      if (existing.rows.length > 0) {
        res.status(409).json({error: 'اسم المستخدم أو البريد الإلكتروني مسجل مسبقاً'});
        return;
      }

      const code = generateSixDigitCode();
      const codeHash = hashToken(code);
      const passwordHash = hashPassword(password);
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

      const pendingId = await withTransaction(async (client) => {
        await client.query(
          `UPDATE email_verification_codes SET used_at = NOW() WHERE email = $1 AND used_at IS NULL`,
          [email],
        );

        const inserted = await client.query(
          `
          INSERT INTO email_verification_codes
            (email, username, username_lower, password_hash, code_hash, expires_at)
          VALUES ($1, $2, $3, $4, $5, $6)
          RETURNING id
          `,
          [email, username, usernameLower, passwordHash, codeHash, expiresAt],
        );
        return Number(inserted.rows[0].id);
      });

      try {
        await sendResendEmail({
          to: email,
          subject: 'رمز التحقق من البريد الإلكتروني - Nexin-Store',
          text: `مرحباً ${username}، رمز التحقق الخاص بإنشاء حسابك في Nexin-Store هو: ${code} (صالح لمدة 10 دقائق).`,
          html: buildCodeEmailHtml({
            heading: 'تأكيد البريد الإلكتروني',
            intro: `مرحباً ${username}، أدخل رمز التحقق التالي لإتمام إنشاء حسابك:`,
            code,
            expiryText: 'هذا الرمز صالح لمدة 10 دقائق فقط.',
          }),
          idempotencyKey: `register-${pendingId}`,
        });
      } catch (mailErr) {
        await db
          .query(`DELETE FROM email_verification_codes WHERE id = $1`, [pendingId])
          .catch(() => {});
        throw mailErr;
      }

      res.json({
        message: 'تم إرسال رمز التحقق المكون من 6 أرقام إلى بريدك الإلكتروني.',
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/register/verify', async (req, res, next) => {
    try {
      const maintenance = await getMaintenanceSettings();
      if (maintenance.enabled) {
        res.status(503).json({
          error: maintenance.message,
          maintenance: true,
          maintenanceMessage: maintenance.message,
        });
        return;
      }
      const email =
        typeof req.body?.email === 'string'
          ? req.body.email.trim().toLowerCase()
          : '';
      const code =
        typeof req.body?.code === 'string' ? req.body.code.trim() : '';

      if (!EMAIL_REGEX.test(email)) {
        res.status(400).json({error: 'يرجى إدخال بريد إلكتروني صحيح'});
        return;
      }

      if (!SIX_DIGIT_CODE_REGEX.test(code)) {
        res.status(400).json({error: 'يرجى إدخال رمز التحقق المكون من 6 أرقام'});
        return;
      }

      const providedCodeHash = hashToken(code);

      const outcome = await withTransaction(async (client) => {
        const pendingRes = await client.query(
          `
          SELECT id, username, username_lower, email, password_hash, code_hash, attempts
          FROM email_verification_codes
          WHERE email = $1
            AND used_at IS NULL
            AND expires_at > NOW()
          ORDER BY created_at DESC
          LIMIT 1
          FOR UPDATE
          `,
          [email],
        );

        if (pendingRes.rows.length === 0) {
          return {status: 'expired' as const};
        }

        const pending = pendingRes.rows[0];
        const attempts = Number(pending.attempts);

        if (attempts >= MAX_CODE_ATTEMPTS) {
          await client.query(
            `UPDATE email_verification_codes SET used_at = NOW() WHERE id = $1`,
            [pending.id],
          );
          return {status: 'too_many_attempts' as const};
        }

        if (!constantTimeHashEquals(providedCodeHash, pending.code_hash)) {
          await client.query(
            `UPDATE email_verification_codes SET attempts = attempts + 1 WHERE id = $1`,
            [pending.id],
          );
          return {status: 'invalid_code' as const};
        }

        const existing = await client.query(
          `SELECT username_lower, email FROM users WHERE username_lower = $1 OR email = $2 LIMIT 1`,
          [pending.username_lower, pending.email],
        );

        if (existing.rows.length > 0) {
          const match = existing.rows[0];
          return {
            status: 'conflict' as const,
            message:
              match.username_lower === pending.username_lower
                ? 'اسم المستخدم مستخدم بالفعل، يرجى اختيار اسم آخر'
                : 'البريد الإلكتروني مسجل مسبقاً',
          };
        }

        await client.query(
          `UPDATE email_verification_codes SET used_at = NOW() WHERE id = $1`,
          [pending.id],
        );

        const insertedUser = await client.query(
          `
          INSERT INTO users (username, username_lower, email, password_hash, password_enabled, username_required, balance_syp)
          VALUES ($1, $2, $3, $4, TRUE, FALSE, 0)
          RETURNING id, username, email, phone, balance_syp,
                    google_sub, google_email, password_enabled,
                    (COALESCE(password_hash, '') <> '') AS has_password_hash,
                    username_required, created_at
          `,
          [
            pending.username,
            pending.username_lower,
            pending.email,
            pending.password_hash,
          ],
        );

        const createdUser = mapUserRow(insertedUser.rows[0]);

        const tokens = await createEncryptedSessionPair(client, createdUser.id);

        await client.query(
          `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`,
          [
            createdUser.id,
            'مرحباً بك في Nexin-Store',
            'تم تأكيد بريدك الإلكتروني وإنشاء حسابك بنجاح.',
          ],
        );

        return {status: 'ok' as const, user: createdUser, tokens};
      });

      if (outcome.status === 'expired') {
        res.status(400).json({error: 'رمز التحقق منتهي الصلاحية، يرجى طلب رمز جديد'});
        return;
      }
      if (outcome.status === 'too_many_attempts') {
        res.status(429).json({
          error: 'تم تجاوز عدد المحاولات المسموح به، يرجى طلب رمز تحقق جديد',
        });
        return;
      }
      if (outcome.status === 'invalid_code') {
        res.status(400).json({error: 'رمز التحقق غير صحيح'});
        return;
      }
      if (outcome.status === 'conflict') {
        res.status(409).json({error: outcome.message});
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      setAuthCookies(req, res, outcome.tokens);
      res.status(201).json({
        token: outcome.tokens.accessToken,
        accessToken: outcome.tokens.accessToken,
        refreshToken: outcome.tokens.refreshToken,
        expiresIn: ACCESS_TOKEN_MAX_AGE_SECONDS,
        refreshExpiresIn: REFRESH_TOKEN_MAX_AGE_SECONDS,
        user: outcome.user,
      });
    } catch (err) {
      const pgCode = (err as {code?: string; constraint?: string})?.code;
      const constraint = (err as {constraint?: string})?.constraint ?? '';
      if (pgCode === '23505') {
        const message = constraint.includes('username')
          ? 'اسم المستخدم مستخدم بالفعل'
          : 'البريد الإلكتروني مسجل مسبقاً';
        res.status(409).json({error: message});
        return;
      }
      next(err);
    }
  });

  app.post('/api/auth/login', async (req, res, next) => {
    try {
      const identifier =
        typeof req.body?.identifier === 'string'
          ? req.body.identifier.trim().toLowerCase()
          : '';
      const password =
        typeof req.body?.password === 'string' ? req.body.password : '';

      if (!identifier || !password) {
        res.status(400).json({
          error: 'يرجى إدخال اسم المستخدم أو البريد الإلكتروني وكلمة المرور',
        });
        return;
      }

      const db = await getDb();
      const result = await db.query(
        `
        SELECT id, username, email, phone, password_hash, password_enabled,
               google_sub, google_email, username_required,
               balance_syp, is_banned, created_at
        FROM users
        WHERE username_lower = $1 OR email = $1
        LIMIT 1
        `,
        [identifier],
      );

      if (result.rows.length === 0) {
        crypto.scryptSync(password, 'dummy_salt_nexin_store', 64);
        res.status(401).json({error: 'بيانات الدخول غير صحيحة'});
        return;
      }

      const row = result.rows[0];
      if (!Boolean(row.password_enabled) || !row.password_hash) {
        crypto.scryptSync(password, 'dummy_salt_nexin_store', 64);
        res.status(401).json({error: 'بيانات الدخول غير صحيحة'});
        return;
      }

      if (!verifyPassword(password, row.password_hash)) {
        res.status(401).json({error: 'بيانات الدخول غير صحيحة'});
        return;
      }

      if (Boolean(row.is_banned)) {
        res.status(403).json({
          error: 'تم حظر هذا الحساب من قبل الإدارة، لا يمكن تسجيل الدخول.',
        });
        return;
      }

      const maintenance = await getMaintenanceSettings();
      if (maintenance.enabled && !isUserAdminEmail(String(row.email))) {
        res.status(503).json({
          error: maintenance.message,
          maintenance: true,
          maintenanceMessage: maintenance.message,
        });
        return;
      }

      const tokens = await withTransaction(async (client) => {
        await client.query(
          `DELETE FROM sessions WHERE user_id = $1 AND expires_at <= NOW()`,
          [row.id],
        );
        await client.query(
          `DELETE FROM refresh_tokens WHERE user_id = $1 AND expires_at <= NOW()`,
          [row.id],
        );
        return createEncryptedSessionPair(client, Number(row.id));
      });

      res.setHeader('Cache-Control', 'no-store');
      setAuthCookies(req, res, tokens);
      res.json({
        token: tokens.accessToken,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresIn: ACCESS_TOKEN_MAX_AGE_SECONDS,
        refreshExpiresIn: REFRESH_TOKEN_MAX_AGE_SECONDS,
        user: mapUserRow(row as Parameters<typeof mapUserRow>[0]),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/refresh', async (req, res, next) => {
    try {
      const bodyToken =
        typeof req.body?.refreshToken === 'string'
          ? req.body.refreshToken.trim()
          : '';
      const cookieRefreshToken = extractNamedCookieToken(
        req,
        REFRESH_COOKIE_NAME,
      );
      const rawRefreshToken = bodyToken || cookieRefreshToken || '';
      const usedCookie = !bodyToken && Boolean(cookieRefreshToken);

      if (usedCookie && !hasValidCookieMutationOrigin(req)) {
        res.status(403).json({error: 'طلب غير مصرح به'});
        return;
      }

      if (!rawRefreshToken) {
        clearSessionCookie(req, res);
        res.status(401).json({error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول'});
        return;
      }

      const decoded = decryptLoginToken(rawRefreshToken, 'refresh');
      if (!decoded) {
        clearSessionCookie(req, res);
        res.status(401).json({error: 'رمز التحديث غير صالح أو منتهي الصلاحية'});
        return;
      }

      const refreshHash = hashToken(decoded.jti);

      const outcome = await withTransaction(async (client) => {
        const tokenRes = await client.query(
          `
          SELECT rt.id AS refresh_id, rt.user_id, rt.family_id, rt.encrypted_token,
                 rt.revoked_at, rt.replaced_by_hash, rt.expires_at,
                 u.id AS u_id, u.username, u.email, u.phone, u.balance_syp, u.is_banned,
                 u.google_sub, u.google_email, u.password_enabled,
                 (COALESCE(u.password_hash, '') <> '') AS has_password_hash,
                 u.username_required, u.created_at
          FROM refresh_tokens rt
          JOIN users u ON u.id = rt.user_id
          WHERE rt.token_hash = $1 AND rt.user_id = $2
          LIMIT 1
          FOR UPDATE OF rt
          `,
          [refreshHash, decoded.uid],
        );

        if (tokenRes.rows.length === 0) {
          return {status: 'invalid' as const};
        }

        const row = tokenRes.rows[0];
        if (!row.encrypted_token) {
          return {status: 'invalid' as const};
        }

        if (row.revoked_at !== null) {
          const revokedAtMs = new Date(String(row.revoked_at)).getTime();
          const replacedByHash =
            typeof row.replaced_by_hash === 'string'
              ? row.replaced_by_hash.trim()
              : '';
          if (
            replacedByHash &&
            Number.isFinite(revokedAtMs) &&
            Date.now() - revokedAtMs <= REFRESH_GRACE_WINDOW_MS &&
            !Boolean(row.is_banned)
          ) {
            const maintenance = await getMaintenanceSettings();
            if (maintenance.enabled && !isUserAdminEmail(String(row.email))) {
              return {
                status: 'maintenance' as const,
                message: maintenance.message,
              };
            }
            const replacementRes = await client.query(
              `
              SELECT rt.encrypted_token AS refresh_encrypted_token,
                     rt.revoked_at AS refresh_revoked_at,
                     rt.expires_at AS refresh_expires_at,
                     s.encrypted_token AS access_encrypted_token,
                     s.expires_at AS access_expires_at
              FROM refresh_tokens rt
              LEFT JOIN sessions s ON s.refresh_token_id = rt.id
              WHERE rt.token_hash = $1 AND rt.user_id = $2
              ORDER BY s.created_at DESC
              LIMIT 1
              `,
              [replacedByHash, Number(row.user_id)],
            );
            const rep = replacementRes.rows[0];
            if (
              rep &&
              rep.refresh_revoked_at === null &&
              typeof rep.refresh_encrypted_token === 'string' &&
              typeof rep.access_encrypted_token === 'string' &&
              new Date(String(rep.refresh_expires_at)).getTime() > Date.now() &&
              new Date(String(rep.access_expires_at)).getTime() > Date.now() &&
              decryptLoginToken(rep.refresh_encrypted_token, 'refresh') &&
              decryptLoginToken(rep.access_encrypted_token, 'access')
            ) {
              return {
                status: 'ok' as const,
                tokens: {
                  accessToken: rep.access_encrypted_token,
                  refreshToken: rep.refresh_encrypted_token,
                },
                user: mapUserRow({
                  id: Number(row.u_id),
                  username: String(row.username),
                  email: String(row.email),
                  phone: typeof row.phone === 'string' ? row.phone : '',
                  balance_syp: row.balance_syp as string | number,
                  google_sub:
                    typeof row.google_sub === 'string' ? row.google_sub : null,
                  google_email:
                    typeof row.google_email === 'string'
                      ? row.google_email
                      : null,
                  password_enabled: Boolean(row.password_enabled),
                  has_password_hash: Boolean(row.has_password_hash),
                  username_required: Boolean(row.username_required),
                  created_at: row.created_at as Date | string,
                }),
              };
            }
          }

          await client.query(
            `UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = $1 AND revoked_at IS NULL`,
            [row.family_id],
          );
          await client.query(
            `
            DELETE FROM sessions
            WHERE refresh_token_id IN (SELECT id FROM refresh_tokens WHERE family_id = $1)
            `,
            [row.family_id],
          );
          return {status: 'revoked' as const};
        }

        const refreshExpiresAtMs = new Date(String(row.expires_at)).getTime();
        if (!Number.isFinite(refreshExpiresAtMs) || refreshExpiresAtMs <= Date.now()) {
          return {status: 'expired' as const};
        }

        if (Boolean(row.is_banned)) {
          await revokeUserAuthTokens(client, Number(row.user_id));
          return {status: 'banned' as const};
        }

        const maintenance = await getMaintenanceSettings();
        if (maintenance.enabled && !isUserAdminEmail(String(row.email))) {
          return {
            status: 'maintenance' as const,
            message: maintenance.message,
          };
        }

        const nextRefreshExpiresAt =
          refreshExpiresAtMs - Date.now() < REFRESH_TOKEN_RENEW_THRESHOLD_MS
            ? new Date(Date.now() + REFRESH_TOKEN_TTL_MS)
            : new Date(refreshExpiresAtMs);

        const nextTokens = await createEncryptedSessionPair(
          client,
          Number(row.user_id),
          {
            familyId: String(row.family_id),
            refreshExpiresAt: nextRefreshExpiresAt,
          },
        );

        await client.query(
          `
          UPDATE refresh_tokens
          SET revoked_at = NOW(),
              last_used_at = NOW(),
              replaced_by_hash = $1
          WHERE id = $2
          `,
          [nextTokens.refreshTokenHash, row.refresh_id],
        );

        await client.query(
          `DELETE FROM sessions WHERE refresh_token_id = $1`,
          [row.refresh_id],
        );

        return {
          status: 'ok' as const,
          tokens: nextTokens,
          user: mapUserRow({
            id: Number(row.u_id),
            username: String(row.username),
            email: String(row.email),
            phone: typeof row.phone === 'string' ? row.phone : '',
            balance_syp: row.balance_syp as string | number,
            google_sub:
              typeof row.google_sub === 'string' ? row.google_sub : null,
            google_email:
              typeof row.google_email === 'string' ? row.google_email : null,
            password_enabled: Boolean(row.password_enabled),
            has_password_hash: Boolean(row.has_password_hash),
            username_required: Boolean(row.username_required),
            created_at: row.created_at as Date | string,
          }),
        };
      });

      if (outcome.status === 'maintenance') {
        res.status(503).json({
          error: outcome.message,
          maintenance: true,
          maintenanceMessage: outcome.message,
        });
        return;
      }

      if (outcome.status === 'banned') {
        clearSessionCookie(req, res);
        res.status(403).json({
          error: 'تم حظر هذا الحساب من قبل الإدارة، لا يمكن تجديد الجلسة.',
        });
        return;
      }

      if (outcome.status !== 'ok') {
        clearSessionCookie(req, res);
        res.status(401).json({
          error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً',
        });
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      setAuthCookies(req, res, outcome.tokens);
      res.json({
        token: outcome.tokens.accessToken,
        accessToken: outcome.tokens.accessToken,
        refreshToken: outcome.tokens.refreshToken,
        expiresIn: ACCESS_TOKEN_MAX_AGE_SECONDS,
        refreshExpiresIn: REFRESH_TOKEN_MAX_AGE_SECONDS,
        user: outcome.user,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/logout', async (req, res, next) => {
    try {
      const bearerToken = extractBearerToken(req);
      const cookieToken = extractCookieToken(req);
      const bodyRefreshToken =
        typeof req.body?.refreshToken === 'string'
          ? req.body.refreshToken.trim()
          : '';
      const cookieRefreshToken = extractNamedCookieToken(
        req,
        REFRESH_COOKIE_NAME,
      );
      const adminHeaderToken = String(req.headers['x-admin-token'] ?? '').trim();
      const adminCookieToken = extractNamedCookieToken(req, ADMIN_COOKIE_NAME);

      const fcmToken =
        typeof req.body?.fcmToken === 'string' ? req.body.fcmToken.trim() : '';
      const deviceId =
        typeof req.body?.deviceId === 'string' ? req.body.deviceId.trim() : '';

      if (
        !bearerToken &&
        (cookieToken || cookieRefreshToken || adminCookieToken || fcmToken) &&
        !hasValidCookieMutationOrigin(req)
      ) {
        res.status(403).json({error: 'طلب غير مصرح به'});
        return;
      }

      const accessTokenHashes = Array.from(
        new Set(
          [bearerToken, cookieToken]
            .filter((t): t is string => Boolean(t))
            .map((t) => {
              const decoded = decryptLoginToken(t, 'access');
              return decoded ? hashToken(decoded.jti) : hashToken(t);
            }),
        ),
      );

      const refreshTokenHashes = Array.from(
        new Set(
          [bodyRefreshToken, cookieRefreshToken]
            .filter((t): t is string => Boolean(t))
            .map((t) => {
              const decoded = decryptLoginToken(t, 'refresh');
              return decoded ? hashToken(decoded.jti) : hashToken(t);
            }),
        ),
      );

      const adminTokenHashes = Array.from(
        new Set(
          [adminHeaderToken, adminCookieToken]
            .filter((t): t is string => Boolean(t))
            .map((t) => hashToken(t)),
        ),
      );

      let resolvedLogoutUserId: number | null = null;

      if (
        accessTokenHashes.length > 0 ||
        refreshTokenHashes.length > 0 ||
        adminTokenHashes.length > 0
      ) {
        const db = await getDb();
        if (accessTokenHashes.length > 0) {
          const ownerRes = await db.query(
            `SELECT user_id FROM sessions WHERE token_hash = ANY($1::text[]) LIMIT 1`,
            [accessTokenHashes],
          );
          if (ownerRes.rows.length > 0) {
            resolvedLogoutUserId = Number(ownerRes.rows[0].user_id);
          }
          await db.query(
            `
            UPDATE refresh_tokens
            SET revoked_at = COALESCE(revoked_at, NOW())
            WHERE id IN (
              SELECT refresh_token_id FROM sessions
              WHERE token_hash = ANY($1::text[]) AND refresh_token_id IS NOT NULL
            )
            `,
            [accessTokenHashes],
          );
          await db.query(`DELETE FROM sessions WHERE token_hash = ANY($1::text[])`, [
            accessTokenHashes,
          ]);
        }
        if (refreshTokenHashes.length > 0) {
          if (resolvedLogoutUserId === null) {
            const ownerRes = await db.query(
              `SELECT user_id FROM refresh_tokens WHERE token_hash = ANY($1::text[]) LIMIT 1`,
              [refreshTokenHashes],
            );
            if (ownerRes.rows.length > 0) {
              resolvedLogoutUserId = Number(ownerRes.rows[0].user_id);
            }
          }
          await db.query(
            `
            DELETE FROM sessions
            WHERE refresh_token_id IN (
              SELECT id FROM refresh_tokens WHERE token_hash = ANY($1::text[])
            )
            `,
            [refreshTokenHashes],
          );
          await db.query(
            `
            UPDATE refresh_tokens
            SET revoked_at = COALESCE(revoked_at, NOW())
            WHERE token_hash = ANY($1::text[])
            `,
            [refreshTokenHashes],
          );
        }
        if (adminTokenHashes.length > 0) {
          await db.query(
            `DELETE FROM admin_sessions WHERE token_hash = ANY($1::text[])`,
            [adminTokenHashes],
          );
        }
      }

      if (fcmToken.length >= 20 && fcmToken.length <= 512) {
        const db = await getDb();
        if (resolvedLogoutUserId !== null) {
          await db
            .query(
              `DELETE FROM user_fcm_tokens WHERE token = $1 AND user_id = $2`,
              [fcmToken, resolvedLogoutUserId],
            )
            .catch(() => {});
        } else if (fcmToken.length >= 64 && deviceId.length >= 8 && deviceId.length <= 160) {
          await db
            .query(
              `DELETE FROM user_fcm_tokens WHERE token = $1 AND device_id = $2`,
              [fcmToken, deviceId],
            )
            .catch(() => {});
        }
      }

      res.setHeader('Cache-Control', 'no-store');
      clearSessionCookie(req, res);
      clearNamedCookie(req, res, ADMIN_COOKIE_NAME);
      res.json({ok: true});
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({user: req.user});
  });

  app.get('/api/auth/google/url', async (req, res, next) => {
    try {
      const {clientId, clientSecret} = getGoogleOAuthConfig();
      if (!clientId || !clientSecret) {
        res.status(500).json({
          error:
            'تسجيل الدخول عبر Google غير مفعّل بعد. يرجى ضبط GOOGLE_CLIENT_ID و GOOGLE_CLIENT_SECRET في إعدادات الخادم.',
        });
        return;
      }

      const rawIntent =
        typeof req.query['intent'] === 'string'
          ? req.query['intent'].trim().toLowerCase()
          : 'login';
      const intent: GoogleOAuthIntent =
        rawIntent === 'link' ? 'link' : 'login';

      let linkUserId: number | null = null;
      if (intent === 'link') {
        const session = await resolveAuthenticatedUserSession(req, res);
        if (!session) {
          res.status(401).json({error: 'يرجى تسجيل الدخول أولاً'});
          return;
        }
        if (session.user.usernameRequired) {
          res.status(403).json({
            error: 'يرجى تعيين اسم مستخدم لحسابك أولاً للمتابعة إلى المتجر.',
            code: 'USERNAME_REQUIRED',
          });
          return;
        }
        if (session.user.hasGoogle) {
          res.status(400).json({
            error: 'هذا الحساب مرتبط بالفعل بحساب Google.',
          });
          return;
        }
        linkUserId = session.user.id;
      }

      const redirectUri = getGoogleRedirectUri(req, '/auth/callback');
      const {state, cookieNonce, codeChallenge, oidcNonce} =
        createGoogleOAuthState({
          intent,
          linkUserId,
          redirectUri,
        });

      setGoogleStateNonceCookie(req, res, cookieNonce);

      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid email profile',
        state,
        nonce: oidcNonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        prompt: 'select_account',
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json({url: `${GOOGLE_AUTHORIZE_URL}?${params.toString()}`});
    } catch (err) {
      next(err);
    }
  });

  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const errorParam =
      typeof req.query['error'] === 'string' ? req.query['error'].trim() : '';
    const code =
      typeof req.query['code'] === 'string' ? req.query['code'].trim() : '';
    const state =
      typeof req.query['state'] === 'string' ? req.query['state'].trim() : '';
    const cookieNonce = extractGoogleStateNonceCookie(req);

    clearGoogleStateNonceCookie(req, res);

    const scriptNonce =
      typeof res.locals.cspNonce === 'string' ? res.locals.cspNonce : undefined;

    if (errorParam) {
      const friendlyError =
        errorParam === 'access_denied'
          ? 'تم إلغاء عملية المصادقة عبر Google.'
          : 'تعذر إتمام المصادقة عبر Google.';
      res
        .status(400)
        .type('html')
        .send(
          renderGoogleOAuthCallbackHtml(false, {
            errorMessage: friendlyError,
            intent: 'login',
            scriptNonce,
          }),
        );
      return;
    }

    const pendingState = consumeGoogleOAuthState(state, cookieNonce);
    if (!code || !pendingState) {
      res
        .status(400)
        .type('html')
        .send(
          renderGoogleOAuthCallbackHtml(false, {
            errorMessage:
              'انتهت صلاحية جلسة التحقق أو أن الرابط غير صالح، يرجى المحاولة مجدداً.',
            intent: 'login',
            scriptNonce,
          }),
        );
      return;
    }

    const intent = pendingState.intent;
    try {
      const {clientId, clientSecret} = getGoogleOAuthConfig();
      if (!clientId || !clientSecret) {
        throw new Error('إعدادات Google OAuth غير مكتملة على الخادم');
      }

      const profile = await exchangeGoogleCodeForProfile({
        code,
        redirectUri: pendingState.redirectUri,
        codeVerifier: pendingState.codeVerifier,
        expectedNonce: pendingState.oidcNonce,
        clientId,
        clientSecret,
      });

      const maintenance = await getMaintenanceSettings();

      if (intent === 'link') {
        const targetUserId = pendingState.linkUserId;
        if (!targetUserId) {
          throw new Error('جلسة ربط الحساب غير صالحة');
        }

        const linkOutcome = await withTransaction(async (client) => {
          const userRes = await client.query(
            `
            SELECT id, email, is_banned, google_sub
            FROM users
            WHERE id = $1
            LIMIT 1
            FOR UPDATE
            `,
            [targetUserId],
          );
          if (userRes.rows.length === 0) {
            return {
              status: 'error' as const,
              message: 'الحساب المستهدف غير موجود.',
            };
          }

          const targetRow = userRes.rows[0];
          if (Boolean(targetRow.is_banned)) {
            return {
              status: 'error' as const,
              message: 'تم حظر هذا الحساب من قبل الإدارة.',
            };
          }

          if (
            maintenance.enabled &&
            !isUserAdminEmail(String(targetRow.email))
          ) {
            return {
              status: 'error' as const,
              message: maintenance.message,
            };
          }

          if (
            typeof targetRow.google_sub === 'string' &&
            targetRow.google_sub.trim().length > 0 &&
            targetRow.google_sub.trim() !== profile.sub
          ) {
            return {
              status: 'error' as const,
              message: 'هذا الحساب مرتبط بالفعل بحساب Google آخر.',
            };
          }

          const subConflict = await client.query(
            `SELECT id FROM users WHERE google_sub = $1 AND id <> $2 LIMIT 1`,
            [profile.sub, targetUserId],
          );
          if (subConflict.rows.length > 0) {
            return {
              status: 'error' as const,
              message: 'حساب Google هذا مرتبط بحساب مستخدم آخر بالفعل.',
            };
          }

          const emailConflict = await client.query(
            `SELECT id FROM users WHERE email = $1 AND id <> $2 LIMIT 1`,
            [profile.email, targetUserId],
          );
          if (emailConflict.rows.length > 0) {
            return {
              status: 'error' as const,
              message:
                'البريد الإلكتروني لحساب Google هذا مسجل لحساب مستخدم آخر بالفعل.',
            };
          }

          await client.query(
            `
            UPDATE users
            SET google_sub = $1,
                google_email = $2,
                google_linked_at = COALESCE(google_linked_at, NOW())
            WHERE id = $3
            `,
            [profile.sub, profile.email, targetUserId],
          );

          await client.query(
            `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`,
            [
              targetUserId,
              'تم ربط حساب Google بنجاح',
              `تم ربط حسابك ببريد Google (${profile.email}) بنجاح.`,
            ],
          );

          return {status: 'ok' as const};
        });

        if (linkOutcome.status !== 'ok') {
          res
            .status(400)
            .type('html')
            .send(
              renderGoogleOAuthCallbackHtml(false, {
                errorMessage: linkOutcome.message,
                intent: 'link',
                scriptNonce,
              }),
            );
          return;
        }

        res.setHeader('Cache-Control', 'no-store');
        res
          .status(200)
          .type('html')
          .send(renderGoogleOAuthCallbackHtml(true, {intent: 'link', scriptNonce}));
        return;
      }

      const loginOutcome = await withTransaction(async (client) => {
        const existingRes = await client.query(
          `
          SELECT id, username, email, phone, password_hash, password_enabled,
                 google_sub, google_email, username_required,
                 balance_syp, is_banned, created_at
          FROM users
          WHERE google_sub = $1 OR email = $2
          ORDER BY CASE WHEN google_sub = $1 THEN 0 ELSE 1 END
          LIMIT 1
          FOR UPDATE
          `,
          [profile.sub, profile.email],
        );

        let userId: number;

        if (existingRes.rows.length > 0) {
          const existing = existingRes.rows[0];
          if (Boolean(existing.is_banned)) {
            return {
              status: 'error' as const,
              message: 'تم حظر هذا الحساب من قبل الإدارة، لا يمكن تسجيل الدخول.',
            };
          }

          if (
            maintenance.enabled &&
            !isUserAdminEmail(String(existing.email))
          ) {
            return {
              status: 'error' as const,
              message: maintenance.message,
            };
          }

          userId = Number(existing.id);

          if (!existing.google_sub) {
            await client.query(
              `
              UPDATE users
              SET google_sub = $1,
                  google_email = $2,
                  google_linked_at = NOW()
              WHERE id = $3
              `,
              [profile.sub, profile.email, userId],
            );
          } else if (existing.google_email !== profile.email) {
            await client.query(
              `UPDATE users SET google_email = $1 WHERE id = $2`,
              [profile.email, userId],
            );
          }
        } else {
          if (maintenance.enabled && !isUserAdminEmail(profile.email)) {
            return {
              status: 'error' as const,
              message: maintenance.message,
            };
          }

          let tempUsername = `pending_${crypto.randomBytes(6).toString('hex')}`;
          const dupCheck = await client.query(
            `SELECT id FROM users WHERE username_lower = $1 LIMIT 1`,
            [tempUsername.toLowerCase()],
          );
          if (dupCheck.rows.length > 0) {
            tempUsername = `pending_${crypto.randomBytes(8).toString('hex')}`;
          }

          const inserted = await client.query(
            `
            INSERT INTO users
              (username, username_lower, email, password_hash, password_enabled,
               google_sub, google_email, google_linked_at, username_required, balance_syp)
            VALUES ($1, $2, $3, '', FALSE, $4, $5, NOW(), TRUE, 0)
            RETURNING id
            `,
            [
              tempUsername,
              tempUsername.toLowerCase(),
              profile.email,
              profile.sub,
              profile.email,
            ],
          );
          userId = Number(inserted.rows[0].id);

          await client.query(
            `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`,
            [
              userId,
              'مرحباً بك في Nexin-Store',
              'تم إنشاء حسابك عبر Google بنجاح. يرجى تعيين اسم مستخدم لإكمال تفعيل حسابك.',
            ],
          );
        }

        await client.query(
          `DELETE FROM sessions WHERE user_id = $1 AND expires_at <= NOW()`,
          [userId],
        );
        await client.query(
          `DELETE FROM refresh_tokens WHERE user_id = $1 AND expires_at <= NOW()`,
          [userId],
        );
        const tokens = await createEncryptedSessionPair(client, userId);
        return {status: 'ok' as const, tokens};
      });

      if (loginOutcome.status !== 'ok') {
        res
          .status(403)
          .type('html')
          .send(
            renderGoogleOAuthCallbackHtml(false, {
              errorMessage: loginOutcome.message,
              intent: 'login',
              scriptNonce,
            }),
          );
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      setAuthCookies(req, res, loginOutcome.tokens, {partitioned: false});
      res
        .status(200)
        .type('html')
        .send(renderGoogleOAuthCallbackHtml(true, {intent: 'login', scriptNonce}));
    } catch (err) {
      console.error('Google OAuth callback error:', err);
      res
        .status(500)
        .type('html')
        .send(
          renderGoogleOAuthCallbackHtml(false, {
            errorMessage: 'تعذر إتمام تسجيل الدخول عبر Google، يرجى المحاولة مجدداً.',
            intent,
            scriptNonce,
          }),
        );
    }
  });

  app.get('/api/auth/google/client-config', (_req, res) => {
    const {clientId} = getGoogleOAuthConfig();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      configured: Boolean(clientId),
      webClientId: clientId || '',
    });
  });

  app.post('/api/auth/google/native', async (req, res, next) => {
    try {
      const {clientId} = getGoogleOAuthConfig();
      if (!clientId) {
        console.warn('[GoogleNativeAuth] stage=native_verify code=GOOGLE_CONFIG_MISSING');
        res.status(500).json({
          code: 'GOOGLE_CONFIG_MISSING',
          error:
            'تسجيل الدخول عبر Google غير مفعّل بعد. يرجى ضبط GOOGLE_CLIENT_ID في إعدادات الخادم.',
        });
        return;
      }

      const idToken =
        typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
      const expectedNonce =
        typeof req.body?.nonce === 'string' && req.body.nonce.trim().length > 0
          ? req.body.nonce.trim()
          : undefined;

      if (!idToken || idToken.length > 8192 || idToken.split('.').length !== 3) {
        console.warn('[GoogleNativeAuth] stage=native_verify code=MALFORMED_ID_TOKEN');
        res.status(400).json({
          code: 'MALFORMED_ID_TOKEN',
          error: 'رمز هوية Google غير صالح.',
        });
        return;
      }

      if (!expectedNonce || expectedNonce.length < 16 || expectedNonce.length > 256) {
        console.warn('[GoogleNativeAuth] stage=native_verify code=NONCE_REQUIRED');
        res.status(400).json({
          code: 'NONCE_REQUIRED',
          error: 'رمز أمان الجلسة (nonce) مطلوب.',
        });
        return;
      }

      let profile;
      try {
        profile = await verifyGoogleNativeIdToken({
          idToken,
          clientId,
          expectedNonce,
        });
      } catch (verifyErr) {
        const errCode =
          verifyErr instanceof GoogleNativeVerifyError
            ? verifyErr.code
            : 'ID_TOKEN_VERIFY_FAILED';
        console.warn(`[GoogleNativeAuth] stage=native_verify code=${errCode}`);
        res.status(401).json({
          code: errCode,
          error:
            verifyErr instanceof Error && verifyErr.message
              ? verifyErr.message
              : 'فشل التحقق من هوية Google.',
        });
        return;
      }

      const maintenance = await getMaintenanceSettings();

      const outcome = await withTransaction(async (client) => {
        await client.query(
          `DELETE FROM native_auth_exchanges WHERE expires_at <= NOW()`,
        );

        const existingRes = await client.query(
          `
          SELECT id, username, email, phone, password_hash, password_enabled,
                 google_sub, google_email, username_required,
                 balance_syp, is_banned, created_at
          FROM users
          WHERE google_sub = $1 OR email = $2
          ORDER BY CASE WHEN google_sub = $1 THEN 0 ELSE 1 END
          LIMIT 1
          FOR UPDATE
          `,
          [profile.sub, profile.email],
        );

        let userId: number;
        let usernameRequired = false;

        if (existingRes.rows.length > 0) {
          const existing = existingRes.rows[0];
          if (Boolean(existing.is_banned)) {
            return {
              status: 'banned' as const,
              message:
                'تم حظر هذا الحساب من قبل الإدارة، لا يمكن تسجيل الدخول.',
            };
          }

          if (
            maintenance.enabled &&
            !isUserAdminEmail(String(existing.email))
          ) {
            return {
              status: 'maintenance' as const,
              message: maintenance.message,
            };
          }

          userId = Number(existing.id);
          usernameRequired = Boolean(existing.username_required);

          if (!existing.google_sub) {
            await client.query(
              `
              UPDATE users
              SET google_sub = $1,
                  google_email = $2,
                  google_linked_at = NOW()
              WHERE id = $3
              `,
              [profile.sub, profile.email, userId],
            );
          } else if (existing.google_email !== profile.email) {
            await client.query(
              `UPDATE users SET google_email = $1 WHERE id = $2`,
              [profile.email, userId],
            );
          }
        } else {
          if (maintenance.enabled && !isUserAdminEmail(profile.email)) {
            return {
              status: 'maintenance' as const,
              message: maintenance.message,
            };
          }

          let tempUsername = `pending_${crypto.randomBytes(6).toString('hex')}`;
          const dupCheck = await client.query(
            `SELECT id FROM users WHERE username_lower = $1 LIMIT 1`,
            [tempUsername.toLowerCase()],
          );
          if (dupCheck.rows.length > 0) {
            tempUsername = `pending_${crypto.randomBytes(8).toString('hex')}`;
          }

          const inserted = await client.query(
            `
            INSERT INTO users
              (username, username_lower, email, password_hash, password_enabled,
               google_sub, google_email, google_linked_at, username_required, balance_syp)
            VALUES ($1, $2, $3, '', FALSE, $4, $5, NOW(), TRUE, 0)
            RETURNING id
            `,
            [
              tempUsername,
              tempUsername.toLowerCase(),
              profile.email,
              profile.sub,
              profile.email,
            ],
          );
          userId = Number(inserted.rows[0].id);
          usernameRequired = true;

          await client.query(
            `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`,
            [
              userId,
              'مرحباً بك في Nexin-Store',
              'تم إنشاء حسابك عبر Google بنجاح. يرجى تعيين اسم مستخدم لإكمال تفعيل حسابك.',
            ],
          );
        }

        const exchangeCode = crypto.randomBytes(32).toString('base64url');
        const codeHash = hashToken(exchangeCode);
        const expiresAt = new Date(Date.now() + 60 * 1000);

        await client.query(
          `
          INSERT INTO native_auth_exchanges (code_hash, user_id, intent, expires_at)
          VALUES ($1, $2, 'session', $3)
          `,
          [codeHash, userId, expiresAt],
        );

        return {
          status: 'ok' as const,
          exchangeCode,
          usernameRequired,
        };
      });

      if (outcome.status === 'banned') {
        res.status(403).json({error: outcome.message});
        return;
      }
      if (outcome.status === 'maintenance') {
        res.status(503).json({
          error: outcome.message,
          maintenance: true,
          maintenanceMessage: outcome.message,
        });
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        exchangeCode: outcome.exchangeCode,
        usernameRequired: outcome.usernameRequired,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/google/native/session', async (req, res, next) => {
    try {
      if (!hasValidCookieMutationOrigin(req)) {
        console.warn('[GoogleNativeAuth] stage=native_session code=ORIGIN_FORBIDDEN');
        res.status(403).json({code: 'ORIGIN_FORBIDDEN', error: 'طلب غير مصرح به'});
        return;
      }

      const exchangeCode =
        typeof req.body?.exchangeCode === 'string'
          ? req.body.exchangeCode.trim()
          : '';
      if (!exchangeCode || exchangeCode.length < 32 || exchangeCode.length > 256) {
        console.warn('[GoogleNativeAuth] stage=native_session code=EXCHANGE_FORMAT_INVALID');
        res.status(400).json({
          code: 'EXCHANGE_FORMAT_INVALID',
          error: 'رمز جلسة الدخول غير صالح.',
        });
        return;
      }

      const codeHash = hashToken(exchangeCode);
      const maintenance = await getMaintenanceSettings();

      const outcome = await withTransaction(async (client) => {
        const consumed = await client.query(
          `
          UPDATE native_auth_exchanges
          SET consumed_at = NOW()
          WHERE code_hash = $1
            AND intent = 'session'
            AND consumed_at IS NULL
            AND expires_at > NOW()
          RETURNING user_id
          `,
          [codeHash],
        );

        if (consumed.rows.length === 0) {
          return {status: 'invalid' as const};
        }

        const userId = Number(consumed.rows[0].user_id);
        const userRes = await client.query(
          `
          SELECT id, username, email, phone, balance_syp, is_banned, created_at,
                 google_sub, google_email, password_enabled,
                 (COALESCE(password_hash, '') <> '') AS has_password_hash,
                 username_required
          FROM users
          WHERE id = $1
          LIMIT 1
          FOR UPDATE
          `,
          [userId],
        );

        if (userRes.rows.length === 0) {
          return {status: 'invalid' as const};
        }

        const userRow = userRes.rows[0];
        if (Boolean(userRow.is_banned)) {
          return {
            status: 'banned' as const,
            message: 'تم حظر هذا الحساب من قبل الإدارة، لا يمكن تسجيل الدخول.',
          };
        }

        if (
          maintenance.enabled &&
          !isUserAdminEmail(String(userRow.email))
        ) {
          return {
            status: 'maintenance' as const,
            message: maintenance.message,
          };
        }

        await client.query(
          `DELETE FROM sessions WHERE user_id = $1 AND expires_at <= NOW()`,
          [userId],
        );
        await client.query(
          `DELETE FROM refresh_tokens WHERE user_id = $1 AND expires_at <= NOW()`,
          [userId],
        );
        const tokens = await createEncryptedSessionPair(client, userId);

        return {
          status: 'ok' as const,
          tokens,
          user: mapUserRow(userRow as Parameters<typeof mapUserRow>[0]),
        };
      });

      if (outcome.status === 'invalid') {
        console.warn('[GoogleNativeAuth] stage=native_session code=EXCHANGE_CODE_INVALID');
        res.status(401).json({
          code: 'EXCHANGE_CODE_INVALID',
          error: 'انتهت صلاحية رمز تسجيل الدخول أو تم استخدامه مسبقاً.',
        });
        return;
      }
      if (outcome.status === 'banned') {
        console.warn('[GoogleNativeAuth] stage=native_session code=USER_BANNED');
        res.status(403).json({code: 'USER_BANNED', error: outcome.message});
        return;
      }
      if (outcome.status === 'maintenance') {
        console.warn('[GoogleNativeAuth] stage=native_session code=MAINTENANCE_ACTIVE');
        res.status(503).json({
          code: 'MAINTENANCE_ACTIVE',
          error: outcome.message,
          maintenance: true,
          maintenanceMessage: outcome.message,
        });
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      setAuthCookies(req, res, outcome.tokens, {partitioned: false});
      res.json({
        ok: true,
        user: outcome.user,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post(
    '/api/auth/google/native/link-challenge',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const currentUser = req.user!;
        if (currentUser.hasGoogle) {
          res.status(400).json({
            error: 'هذا الحساب مرتبط بالفعل بحساب Google.',
          });
          return;
        }

        const linkTicket = crypto.randomBytes(32).toString('base64url');
        const codeHash = hashToken(linkTicket);
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

        const db = await getDb();
        await db.query(
          `DELETE FROM native_auth_exchanges WHERE expires_at <= NOW()`,
        );
        await db.query(
          `
          INSERT INTO native_auth_exchanges (code_hash, user_id, intent, expires_at)
          VALUES ($1, $2, 'link', $3)
          `,
          [codeHash, currentUser.id, expiresAt],
        );

        res.setHeader('Cache-Control', 'no-store');
        res.json({linkTicket});
      } catch (err) {
        next(err);
      }
    },
  );

  app.post('/api/auth/google/native/link', async (req, res, next) => {
    try {
      const {clientId} = getGoogleOAuthConfig();
      if (!clientId) {
        res.status(500).json({
          error:
            'تسجيل الدخول عبر Google غير مفعّل بعد. يرجى ضبط GOOGLE_CLIENT_ID في إعدادات الخادم.',
        });
        return;
      }

      const idToken =
        typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
      const linkTicket =
        typeof req.body?.linkTicket === 'string'
          ? req.body.linkTicket.trim()
          : '';
      const expectedNonce =
        typeof req.body?.nonce === 'string' && req.body.nonce.trim().length > 0
          ? req.body.nonce.trim()
          : undefined;

      if (!idToken || idToken.length > 8192 || idToken.split('.').length !== 3) {
        res.status(400).json({error: 'رمز هوية Google غير صالح.'});
        return;
      }
      if (!linkTicket || linkTicket.length < 32 || linkTicket.length > 256) {
        res.status(400).json({error: 'جلسة ربط الحساب غير صالحة.'});
        return;
      }
      if (!expectedNonce || expectedNonce.length < 16 || expectedNonce.length > 256) {
        res.status(400).json({error: 'رمز أمان الجلسة (nonce) مطلوب.'});
        return;
      }

      let profile;
      try {
        profile = await verifyGoogleNativeIdToken({
          idToken,
          clientId,
          expectedNonce,
        });
      } catch (verifyErr) {
        const errCode =
          verifyErr instanceof GoogleNativeVerifyError
            ? verifyErr.code
            : 'ID_TOKEN_VERIFY_FAILED';
        console.warn(`[GoogleNativeAuth] stage=native_link code=${errCode}`);
        res.status(401).json({
          code: errCode,
          error:
            verifyErr instanceof Error && verifyErr.message
              ? verifyErr.message
              : 'فشل التحقق من هوية Google.',
        });
        return;
      }

      const codeHash = hashToken(linkTicket);
      const maintenance = await getMaintenanceSettings();

      const linkOutcome = await withTransaction(async (client) => {
        const consumed = await client.query(
          `
          UPDATE native_auth_exchanges
          SET consumed_at = NOW()
          WHERE code_hash = $1
            AND intent = 'link'
            AND consumed_at IS NULL
            AND expires_at > NOW()
          RETURNING user_id
          `,
          [codeHash],
        );

        if (consumed.rows.length === 0) {
          return {
            status: 'unauthorized' as const,
            message: 'انتهت صلاحية جلسة ربط الحساب، يرجى المحاولة مجدداً.',
          };
        }

        const targetUserId = Number(consumed.rows[0].user_id);
        const userRes = await client.query(
          `
          SELECT id, email, is_banned, google_sub, username_required
          FROM users
          WHERE id = $1
          LIMIT 1
          FOR UPDATE
          `,
          [targetUserId],
        );
        if (userRes.rows.length === 0) {
          return {
            status: 'error' as const,
            message: 'الحساب المستهدف غير موجود.',
          };
        }

        const targetRow = userRes.rows[0];
        if (Boolean(targetRow.is_banned)) {
          return {
            status: 'error' as const,
            message: 'تم حظر هذا الحساب من قبل الإدارة.',
          };
        }

        if (Boolean(targetRow.username_required)) {
          return {
            status: 'error' as const,
            message: 'يرجى تعيين اسم مستخدم لحسابك أولاً.',
          };
        }

        if (
          maintenance.enabled &&
          !isUserAdminEmail(String(targetRow.email))
        ) {
          return {
            status: 'maintenance' as const,
            message: maintenance.message,
          };
        }

        if (
          typeof targetRow.google_sub === 'string' &&
          targetRow.google_sub.trim().length > 0 &&
          targetRow.google_sub.trim() !== profile.sub
        ) {
          return {
            status: 'error' as const,
            message: 'هذا الحساب مرتبط بالفعل بحساب Google آخر.',
          };
        }

        const subConflict = await client.query(
          `SELECT id FROM users WHERE google_sub = $1 AND id <> $2 LIMIT 1`,
          [profile.sub, targetUserId],
        );
        if (subConflict.rows.length > 0) {
          return {
            status: 'error' as const,
            message: 'حساب Google هذا مرتبط بحساب مستخدم آخر بالفعل.',
          };
        }

        const emailConflict = await client.query(
          `SELECT id FROM users WHERE email = $1 AND id <> $2 LIMIT 1`,
          [profile.email, targetUserId],
        );
        if (emailConflict.rows.length > 0) {
          return {
            status: 'error' as const,
            message:
              'البريد الإلكتروني لحساب Google هذا مسجل لحساب مستخدم آخر بالفعل.',
          };
        }

        await client.query(
          `
          UPDATE users
          SET google_sub = $1,
              google_email = $2,
              google_linked_at = COALESCE(google_linked_at, NOW())
          WHERE id = $3
          `,
          [profile.sub, profile.email, targetUserId],
        );

        await client.query(
          `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`,
          [
            targetUserId,
            'تم ربط حساب Google بنجاح',
            `تم ربط حسابك ببريد Google (${profile.email}) بنجاح.`,
          ],
        );

        return {status: 'ok' as const};
      });

      if (linkOutcome.status === 'unauthorized') {
        res.status(401).json({error: linkOutcome.message});
        return;
      }
      if (linkOutcome.status === 'maintenance') {
        res.status(503).json({
          error: linkOutcome.message,
          maintenance: true,
          maintenanceMessage: linkOutcome.message,
        });
        return;
      }
      if (linkOutcome.status !== 'ok') {
        res.status(400).json({error: linkOutcome.message});
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      res.json({ok: true});
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/forgot-password', async (req, res, next) => {
    try {
      const maintenance = await getMaintenanceSettings();
      if (maintenance.enabled) {
        res.status(503).json({
          error: maintenance.message,
          maintenance: true,
          maintenanceMessage: maintenance.message,
        });
        return;
      }
      const email =
        typeof req.body?.email === 'string'
          ? req.body.email.trim().toLowerCase()
          : '';

      if (!EMAIL_REGEX.test(email)) {
        res.status(400).json({error: 'يرجى إدخال بريد إلكتروني صحيح'});
        return;
      }

      if (!getResendApiKey()) {
        throw new EmailServiceNotConfiguredError();
      }

      const db = await getDb();
      const userResult = await db.query(
        `
        SELECT id, username, email, password_enabled,
               (COALESCE(password_hash, '') <> '') AS has_password_hash
        FROM users
        WHERE email = $1
        LIMIT 1
        `,
        [email],
      );

      if (
        userResult.rows.length > 0 &&
        Boolean(userResult.rows[0].password_enabled) &&
        Boolean(userResult.rows[0].has_password_hash)
      ) {
        const userRow = userResult.rows[0];
        const resetCode = generateSixDigitCode();
        const codeHash = hashToken(resetCode);
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

        const tokenId = await withTransaction(async (client) => {
          await client.query(
            `UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL`,
            [userRow.id],
          );
          const inserted = await client.query(
            `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3) RETURNING id`,
            [userRow.id, codeHash, expiresAt],
          );
          return Number(inserted.rows[0].id);
        });

        try {
          await sendResendEmail({
            to: userRow.email,
            subject: 'رمز استعادة كلمة المرور - Nexin-Store',
            text: `مرحباً ${userRow.username}، رمز استعادة كلمة المرور الخاص بك في Nexin-Store هو: ${resetCode} (صالح لمدة 10 دقائق).`,
            html: buildCodeEmailHtml({
              heading: 'استعادة كلمة المرور',
              intro: `مرحباً ${userRow.username}، استخدم الرمز التالي لإعادة تعيين كلمة المرور لحسابك:`,
              code: resetCode,
              expiryText: 'هذا الرمز صالح لمدة 10 دقائق فقط.',
            }),
            idempotencyKey: `reset-${tokenId}`,
          });
        } catch (mailErr) {
          await db
            .query(`DELETE FROM password_reset_tokens WHERE id = $1`, [tokenId])
            .catch(() => {});
          throw mailErr;
        }
      }

      res.json({
        message:
          'إذا كان البريد الإلكتروني مسجلاً لدينا، تم إرسال رمز الاستعادة المكون من 6 أرقام إليه.',
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/reset-password', async (req, res, next) => {
    try {
      const maintenance = await getMaintenanceSettings();
      if (maintenance.enabled) {
        res.status(503).json({
          error: maintenance.message,
          maintenance: true,
          maintenanceMessage: maintenance.message,
        });
        return;
      }
      const email =
        typeof req.body?.email === 'string'
          ? req.body.email.trim().toLowerCase()
          : '';
      const code =
        typeof req.body?.code === 'string' ? req.body.code.trim() : '';
      const newPassword =
        typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

      if (!EMAIL_REGEX.test(email)) {
        res.status(400).json({error: 'يرجى إدخال بريد إلكتروني صحيح'});
        return;
      }

      if (!SIX_DIGIT_CODE_REGEX.test(code)) {
        res.status(400).json({error: 'يرجى إدخال رمز الاستعادة المكون من 6 أرقام'});
        return;
      }

      if (newPassword.length < 8 || newPassword.length > 128) {
        res.status(400).json({
          error: 'كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل',
        });
        return;
      }

      const providedCodeHash = hashToken(code);
      const newPasswordHash = hashPassword(newPassword);

      const outcome = await withTransaction(async (client) => {
        const tokenRes = await client.query(
          `
          SELECT prt.id AS token_id, prt.token_hash, prt.attempts, u.id AS user_id
          FROM password_reset_tokens prt
          JOIN users u ON u.id = prt.user_id
          WHERE u.email = $1
            AND u.password_enabled = TRUE
            AND prt.used_at IS NULL
            AND prt.expires_at > NOW()
          ORDER BY prt.created_at DESC
          LIMIT 1
          FOR UPDATE OF prt
          `,
          [email],
        );

        if (tokenRes.rows.length === 0) {
          return 'invalid' as const;
        }

        const row = tokenRes.rows[0];
        if (Number(row.attempts) >= MAX_CODE_ATTEMPTS) {
          await client.query(
            `UPDATE password_reset_tokens SET used_at = NOW() WHERE id = $1`,
            [row.token_id],
          );
          return 'too_many_attempts' as const;
        }

        if (!constantTimeHashEquals(providedCodeHash, row.token_hash)) {
          await client.query(
            `UPDATE password_reset_tokens SET attempts = attempts + 1 WHERE id = $1`,
            [row.token_id],
          );
          return 'invalid' as const;
        }

        await client.query(
          `UPDATE password_reset_tokens SET used_at = NOW() WHERE id = $1`,
          [row.token_id],
        );
        await client.query(
          `UPDATE users SET password_hash = $1 WHERE id = $2`,
          [newPasswordHash, row.user_id],
        );
        await revokeUserAuthTokens(client, Number(row.user_id));

        return 'ok' as const;
      });

      if (outcome === 'too_many_attempts') {
        res.status(429).json({
          error: 'تم تجاوز عدد المحاولات المسموح به، يرجى طلب رمز استعادة جديد',
        });
        return;
      }

      if (outcome === 'invalid') {
        res.status(400).json({error: 'رمز الاستعادة غير صحيح أو منتهي الصلاحية'});
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      clearSessionCookie(req, res);
      res.json({
        message: 'تم تحديث كلمة المرور بنجاح، يمكنك تسجيل الدخول الآن.',
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/account/summary', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const db = await getDb();
      const userId = req.user!.id;

      const [txRes, ordersRes, notifRes] = await Promise.all([
        db.query(
          `SELECT id, amount_syp, type, note, created_at FROM transactions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
          [userId],
        ),
        db.query(
          `SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
          [userId],
        ),
        db.query(
          `SELECT id, type, title, body, is_read, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
          [userId],
        ),
      ]);

      res.json({
        user: req.user,
        transactions: txRes.rows.map((r) => ({
          id: Number(r.id),
          amountSyp: Number(r.amount_syp),
          type: r.type,
          note: r.note,
          createdAt: new Date(r.created_at).toISOString(),
        })),
        orders: ordersRes.rows.map((r) => mapOrderRow(r)),
        notifications: notifRes.rows.map((r) => ({
          id: Number(r.id),
          type: String(r.type ?? 'general'),
          title: r.title,
          body: r.body,
          isRead: Boolean(r.is_read),
          createdAt: new Date(r.created_at).toISOString(),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post(
    '/api/account/username',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const currentUser = req.user!;
        if (!currentUser.usernameRequired) {
          res.status(400).json({
            error: 'تم تعيين اسم المستخدم لهذا الحساب مسبقاً.',
          });
          return;
        }

        const username =
          typeof req.body?.username === 'string'
            ? req.body.username.trim()
            : '';
        if (!USERNAME_REGEX.test(username)) {
          res.status(400).json({
            error:
              'اسم المستخدم يجب أن يكون بين 3 و30 حرفاً (أحرف إنجليزية، أرقام، أو _ . - فقط)',
          });
          return;
        }

        const usernameLower = username.toLowerCase();
        const outcome = await withTransaction(async (client) => {
          const conflict = await client.query(
            `SELECT id FROM users WHERE username_lower = $1 AND id <> $2 LIMIT 1`,
            [usernameLower, currentUser.id],
          );
          if (conflict.rows.length > 0) {
            return {status: 'conflict' as const};
          }

          const updated = await client.query(
            `
            UPDATE users
            SET username = $1,
                username_lower = $2,
                username_required = FALSE
            WHERE id = $3
            RETURNING id, username, email, phone, balance_syp,
                      google_sub, google_email, password_enabled,
                      (COALESCE(password_hash, '') <> '') AS has_password_hash,
                      username_required, created_at
            `,
            [username, usernameLower, currentUser.id],
          );
          if (updated.rows.length === 0) {
            return {status: 'not_found' as const};
          }

          return {
            status: 'ok' as const,
            user: mapUserRow(updated.rows[0] as Parameters<typeof mapUserRow>[0]),
          };
        });

        if (outcome.status === 'conflict') {
          res.status(409).json({
            error: 'اسم المستخدم مستخدم بالفعل، يرجى اختيار اسم آخر.',
          });
          return;
        }
        if (outcome.status === 'not_found') {
          res.status(404).json({error: 'الحساب غير موجود'});
          return;
        }

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          user: outcome.user,
          message: 'تم حفظ اسم المستخدم بنجاح، أهلاً بك في Nexin-Store!',
        });
      } catch (err) {
        const pgCode = (err as {code?: string})?.code;
        if (pgCode === '23505') {
          res.status(409).json({
            error: 'اسم المستخدم مستخدم بالفعل، يرجى اختيار اسم آخر.',
          });
          return;
        }
        next(err);
      }
    },
  );

  app.post(
    '/api/account/password/request-enable-code',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const currentUser = req.user!;
        if (currentUser.hasPassword) {
          res.status(400).json({
            error:
              'الدخول بكلمة المرور مفعّل بالفعل، يمكنك استخدام خيار تغيير كلمة المرور.',
          });
          return;
        }

        if (!getResendApiKey()) {
          throw new EmailServiceNotConfiguredError();
        }

        const db = await getDb();
        const recentRes = await db.query(
          `
          SELECT id
          FROM password_change_tokens
          WHERE user_id = $1
            AND used_at IS NULL
            AND created_at > NOW() - INTERVAL '45 seconds'
          LIMIT 1
          `,
          [currentUser.id],
        );
        if (recentRes.rows.length > 0) {
          res.status(429).json({
            error:
              'تم إرسال رمز التحقق مؤخراً، يرجى الانتظار 45 ثانية قبل طلب رمز جديد.',
          });
          return;
        }

        const code = generateSixDigitCode();
        const codeHash = hashToken(code);
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

        const tokenId = await withTransaction(async (client) => {
          await client.query(
            `UPDATE password_change_tokens SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL`,
            [currentUser.id],
          );
          const inserted = await client.query(
            `INSERT INTO password_change_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3) RETURNING id`,
            [currentUser.id, codeHash, expiresAt],
          );
          return Number(inserted.rows[0].id);
        });

        try {
          await sendResendEmail({
            to: currentUser.email,
            subject: 'رمز تأكيد تفعيل كلمة المرور - Nexin-Store',
            text: `مرحباً ${currentUser.username}، رمز تأكيد تفعيل كلمة المرور لحسابك في Nexin-Store هو: ${code} (صالح لمدة 10 دقائق).`,
            html: buildCodeEmailHtml({
              heading: 'تأكيد تفعيل كلمة المرور',
              intro: `مرحباً ${currentUser.username}، أدخل الرمز التالي لتفعيل تسجيل الدخول بكلمة المرور لحسابك:`,
              code,
              expiryText:
                'هذا الرمز صالح لمدة 10 دقائق فقط. إذا لم تطلب تفعيل كلمة المرور فتجاهل هذه الرسالة.',
            }),
            idempotencyKey: `enable-password-${tokenId}`,
          });
        } catch (mailErr) {
          await db
            .query(`DELETE FROM password_change_tokens WHERE id = $1`, [tokenId])
            .catch(() => {});
          throw mailErr;
        }

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          message:
            'تم إرسال رمز التحقق المكون من 6 أرقام إلى بريدك الإلكتروني.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/account/password/enable',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const currentUser = req.user!;
        const newPassword =
          typeof req.body?.newPassword === 'string'
            ? req.body.newPassword
            : '';
        const code =
          typeof req.body?.code === 'string' ? req.body.code.trim() : '';

        if (!SIX_DIGIT_CODE_REGEX.test(code)) {
          res.status(400).json({
            error: 'يرجى إدخال رمز التحقق المكون من 6 أرقام المرسل إلى بريدك الإلكتروني.',
          });
          return;
        }

        if (newPassword.length < 8 || newPassword.length > 128) {
          res.status(400).json({
            error: 'كلمة المرور يجب أن تكون بين 8 و128 محرفاً.',
          });
          return;
        }

        const passwordHash = hashPassword(newPassword);
        const providedCodeHash = hashToken(code);
        const outcome = await withTransaction(async (client) => {
          const userRes = await client.query(
            `
            SELECT id, password_enabled,
                   (COALESCE(password_hash, '') <> '') AS has_password_hash
            FROM users
            WHERE id = $1
            LIMIT 1
            FOR UPDATE
            `,
            [currentUser.id],
          );
          if (userRes.rows.length === 0) {
            return {status: 'not_found' as const};
          }
          const row = userRes.rows[0];
          if (Boolean(row.password_enabled) && Boolean(row.has_password_hash)) {
            return {status: 'already_enabled' as const};
          }

          const tokenRes = await client.query(
            `
            SELECT id, token_hash, attempts
            FROM password_change_tokens
            WHERE user_id = $1
              AND used_at IS NULL
              AND expires_at > NOW()
            ORDER BY created_at DESC
            LIMIT 1
            FOR UPDATE
            `,
            [currentUser.id],
          );
          if (tokenRes.rows.length === 0) {
            return {status: 'invalid_code' as const};
          }
          const tokenRow = tokenRes.rows[0];
          if (Number(tokenRow.attempts) >= MAX_CODE_ATTEMPTS) {
            await client.query(
              `UPDATE password_change_tokens SET used_at = NOW() WHERE id = $1`,
              [tokenRow.id],
            );
            return {status: 'too_many_attempts' as const};
          }
          if (!constantTimeHashEquals(providedCodeHash, tokenRow.token_hash)) {
            await client.query(
              `UPDATE password_change_tokens SET attempts = attempts + 1 WHERE id = $1`,
              [tokenRow.id],
            );
            return {status: 'invalid_code' as const};
          }
          await client.query(
            `UPDATE password_change_tokens SET used_at = NOW() WHERE id = $1`,
            [tokenRow.id],
          );

          const updated = await client.query(
            `
            UPDATE users
            SET password_hash = $1,
                password_enabled = TRUE
            WHERE id = $2
            RETURNING id, username, email, phone, balance_syp,
                      google_sub, google_email, password_enabled,
                      (COALESCE(password_hash, '') <> '') AS has_password_hash,
                      username_required, created_at
            `,
            [passwordHash, currentUser.id],
          );

          await client.query(
            `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`,
            [
              currentUser.id,
              'تم تفعيل الدخول بالبريد وكلمة المرور',
              'أصبح بإمكانك الآن تسجيل الدخول باستخدام بريدك الإلكتروني أو اسم المستخدم وكلمة المرور.',
            ],
          );

          return {
            status: 'ok' as const,
            user: mapUserRow(updated.rows[0] as Parameters<typeof mapUserRow>[0]),
          };
        });

        if (outcome.status === 'not_found') {
          res.status(404).json({error: 'الحساب غير موجود'});
          return;
        }
        if (outcome.status === 'already_enabled') {
          res.status(400).json({
            error:
              'الدخول بكلمة المرور مفعّل بالفعل، يمكنك استخدام خيار تغيير كلمة المرور.',
          });
          return;
        }
        if (outcome.status === 'too_many_attempts') {
          res.status(429).json({
            error: 'تم تجاوز عدد المحاولات المسموح به، يرجى طلب رمز جديد.',
          });
          return;
        }
        if (outcome.status === 'invalid_code') {
          res.status(400).json({
            error: 'رمز التحقق غير صحيح أو منتهي الصلاحية.',
          });
          return;
        }

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          user: outcome.user,
          message:
            'تم تعيين كلمة المرور وتفعيل الدخول بالبريد الإلكتروني وكلمة المرور بنجاح.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/account/password/request-change-code',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const currentUser = req.user!;
        if (!currentUser.hasPassword) {
          res.status(400).json({
            error: 'يرجى تعيين كلمة مرور للحساب أولاً.',
          });
          return;
        }

        if (!getResendApiKey()) {
          throw new EmailServiceNotConfiguredError();
        }

        const db = await getDb();
        const recentRes = await db.query(
          `
          SELECT id
          FROM password_change_tokens
          WHERE user_id = $1
            AND used_at IS NULL
            AND created_at > NOW() - INTERVAL '45 seconds'
          LIMIT 1
          `,
          [currentUser.id],
        );
        if (recentRes.rows.length > 0) {
          res.status(429).json({
            error:
              'تم إرسال رمز التحقق مؤخراً، يرجى الانتظار 45 ثانية قبل طلب رمز جديد.',
          });
          return;
        }

        const code = generateSixDigitCode();
        const codeHash = hashToken(code);
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

        const tokenId = await withTransaction(async (client) => {
          await client.query(
            `UPDATE password_change_tokens SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL`,
            [currentUser.id],
          );
          const inserted = await client.query(
            `INSERT INTO password_change_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3) RETURNING id`,
            [currentUser.id, codeHash, expiresAt],
          );
          return Number(inserted.rows[0].id);
        });

        try {
          await sendResendEmail({
            to: currentUser.email,
            subject: 'رمز تأكيد تغيير كلمة المرور - Nexin-Store',
            text: `مرحباً ${currentUser.username}، رمز تأكيد تغيير كلمة المرور لحسابك في Nexin-Store هو: ${code} (صالح لمدة 10 دقائق).`,
            html: buildCodeEmailHtml({
              heading: 'تأكيد تغيير كلمة المرور',
              intro: `مرحباً ${currentUser.username}، أدخل الرمز التالي لإتمام تغيير كلمة المرور لحسابك:`,
              code,
              expiryText:
                'هذا الرمز صالح لمدة 10 دقائق فقط. إذا لم تطلب تغيير كلمة المرور فتجاهل هذه الرسالة.',
            }),
            idempotencyKey: `change-password-${tokenId}`,
          });
        } catch (mailErr) {
          await db
            .query(`DELETE FROM password_change_tokens WHERE id = $1`, [
              tokenId,
            ])
            .catch(() => {});
          throw mailErr;
        }

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          message:
            'تم إرسال رمز التحقق المكون من 6 أرقام إلى بريدك الإلكتروني.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/account/password/change',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const currentUser = req.user!;
        if (!currentUser.hasPassword) {
          res.status(400).json({
            error: 'يرجى تعيين كلمة مرور للحساب أولاً.',
          });
          return;
        }

        const currentPassword =
          typeof req.body?.currentPassword === 'string'
            ? req.body.currentPassword
            : '';
        const code =
          typeof req.body?.code === 'string' ? req.body.code.trim() : '';
        const newPassword =
          typeof req.body?.newPassword === 'string'
            ? req.body.newPassword
            : '';
        const explicitMethod =
          req.body?.method === 'current-password' ||
          req.body?.method === 'email-code'
            ? req.body.method
            : code
              ? 'email-code'
              : 'current-password';

        if (newPassword.length < 8 || newPassword.length > 128) {
          res.status(400).json({
            error: 'كلمة المرور الجديدة يجب أن تكون بين 8 و128 محرفاً.',
          });
          return;
        }

        if (explicitMethod === 'current-password') {
          if (!currentPassword) {
            res.status(400).json({
              error: 'يرجى إدخال كلمة المرور الحالية.',
            });
            return;
          }
        } else if (!SIX_DIGIT_CODE_REGEX.test(code)) {
          res.status(400).json({
            error: 'يرجى إدخال رمز التحقق المكون من 6 أرقام.',
          });
          return;
        }

        const pwLockKey = `password_change_attempts:${currentUser.id}`;
        if (explicitMethod === 'current-password') {
          const lockState = await getPersistedLockState(pwLockKey);
          if (lockState && lockState.lockedUntil > Date.now()) {
            res.status(429).json({
              error:
                'تم تجاوز عدد محاولات إدخال كلمة المرور الحالية، يرجى الانتظار 10 دقائق أو استخدام رمز البريد الإلكتروني.',
            });
            return;
          }
        }

        const newPasswordHash = hashPassword(newPassword);
        const providedCodeHash = code ? hashToken(code) : '';

        const outcome = await withTransaction(async (client) => {
          const userRes = await client.query(
            `
            SELECT id, password_hash, password_enabled
            FROM users
            WHERE id = $1
            LIMIT 1
            FOR UPDATE
            `,
            [currentUser.id],
          );
          if (userRes.rows.length === 0) {
            return {status: 'not_found' as const};
          }
          const userRow = userRes.rows[0];
          if (!Boolean(userRow.password_enabled) || !userRow.password_hash) {
            return {status: 'no_password' as const};
          }

          if (explicitMethod === 'current-password') {
            if (!verifyPassword(currentPassword, String(userRow.password_hash))) {
              return {status: 'wrong_password' as const};
            }
          } else {
            const tokenRes = await client.query(
              `
              SELECT id, token_hash, attempts
              FROM password_change_tokens
              WHERE user_id = $1
                AND used_at IS NULL
                AND expires_at > NOW()
              ORDER BY created_at DESC
              LIMIT 1
              FOR UPDATE
              `,
              [currentUser.id],
            );
            if (tokenRes.rows.length === 0) {
              return {status: 'invalid_code' as const};
            }
            const tokenRow = tokenRes.rows[0];
            if (Number(tokenRow.attempts) >= MAX_CODE_ATTEMPTS) {
              await client.query(
                `UPDATE password_change_tokens SET used_at = NOW() WHERE id = $1`,
                [tokenRow.id],
              );
              return {status: 'too_many_attempts' as const};
            }
            if (!constantTimeHashEquals(providedCodeHash, tokenRow.token_hash)) {
              await client.query(
                `UPDATE password_change_tokens SET attempts = attempts + 1 WHERE id = $1`,
                [tokenRow.id],
              );
              return {status: 'invalid_code' as const};
            }
            await client.query(
              `UPDATE password_change_tokens SET used_at = NOW() WHERE id = $1`,
              [tokenRow.id],
            );
          }

          await client.query(
            `UPDATE users SET password_hash = $1, password_enabled = TRUE WHERE id = $2`,
            [newPasswordHash, currentUser.id],
          );

          await client.query(
            `DELETE FROM admin_sessions WHERE user_id = $1`,
            [currentUser.id],
          );

          if (req.tokenHash) {
            await client.query(
              `DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2`,
              [currentUser.id, req.tokenHash],
            );
            await client.query(
              `
              UPDATE refresh_tokens
              SET revoked_at = NOW()
              WHERE user_id = $1
                AND revoked_at IS NULL
                AND id NOT IN (
                  SELECT refresh_token_id
                  FROM sessions
                  WHERE token_hash = $2 AND refresh_token_id IS NOT NULL
                )
              `,
              [currentUser.id, req.tokenHash],
            );
          }

          await client.query(
            `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`,
            [
              currentUser.id,
              'تم تغيير كلمة المرور',
              'تم تحديث كلمة مرور حسابك بنجاح.',
            ],
          );

          return {status: 'ok' as const};
        });

        if (outcome.status === 'not_found') {
          res.status(404).json({error: 'الحساب غير موجود'});
          return;
        }
        if (outcome.status === 'no_password') {
          res.status(400).json({error: 'يرجى تعيين كلمة مرور للحساب أولاً.'});
          return;
        }
        if (outcome.status === 'wrong_password') {
          await recordPersistedFailedAttempt(
            pwLockKey,
            PASSWORD_VERIFY_MAX_ATTEMPTS,
            PASSWORD_VERIFY_LOCK_MS,
          );
          res.status(400).json({error: 'كلمة المرور الحالية غير صحيحة.'});
          return;
        }
        if (outcome.status === 'ok' && explicitMethod === 'current-password') {
          await clearPersistedLockState(pwLockKey);
        }
        if (outcome.status === 'too_many_attempts') {
          res.status(429).json({
            error: 'تم تجاوز عدد المحاولات المسموح به، يرجى طلب رمز جديد.',
          });
          return;
        }
        if (outcome.status === 'invalid_code') {
          res.status(400).json({
            error: 'رمز التحقق غير صحيح أو منتهي الصلاحية.',
          });
          return;
        }

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ok: true,
          message: 'تم تغيير كلمة المرور بنجاح.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/account/delete/request-code',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const currentUser = req.user!;
        const username =
          typeof req.body?.username === 'string'
            ? req.body.username.trim()
            : '';

        if (
          !username ||
          username.toLowerCase() !== currentUser.username.toLowerCase()
        ) {
          res.status(400).json({
            error:
              'اسم المستخدم الذي أدخلته غير مطابق لاسم المستخدم الخاص بحسابك',
          });
          return;
        }

        if (!getResendApiKey()) {
          throw new EmailServiceNotConfiguredError();
        }

        const db = await getDb();
        const recentRes = await db.query(
          `
          SELECT id
          FROM account_deletion_tokens
          WHERE user_id = $1
            AND used_at IS NULL
            AND created_at > NOW() - INTERVAL '45 seconds'
          LIMIT 1
          `,
          [currentUser.id],
        );

        if (recentRes.rows.length > 0) {
          res.status(429).json({
            error:
              'تم إرسال رمز التأكيد مؤخراً، يرجى الانتظار 45 ثانية قبل طلب رمز جديد',
          });
          return;
        }

        const code = generateSixDigitCode();
        const codeHash = hashToken(code);
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

        const tokenId = await withTransaction(async (client) => {
          await client.query(
            `UPDATE account_deletion_tokens SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL`,
            [currentUser.id],
          );
          const inserted = await client.query(
            `INSERT INTO account_deletion_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3) RETURNING id`,
            [currentUser.id, codeHash, expiresAt],
          );
          return Number(inserted.rows[0].id);
        });

        try {
          await sendResendEmail({
            to: currentUser.email,
            subject: 'رمز تأكيد حذف الحساب نهائياً - Nexin-Store',
            text: `مرحباً ${currentUser.username}، رمز تأكيد حذف حسابك بشكل نهائي من Nexin-Store هو: ${code} (صالح لمدة 10 دقائق). إذا لم تطلب حذف حسابك فتجاهل هذه الرسالة.`,
            html: buildCodeEmailHtml({
              heading: 'تأكيد حذف الحساب نهائياً',
              intro: `مرحباً ${currentUser.username}، أدخل الرمز التالي لتأكيد حذف حسابك وجميع بياناتك وسجلاتك بشكل نهائي لا يمكن التراجع عنه:`,
              code,
              expiryText:
                'هذا الرمز صالح لمدة 10 دقائق فقط. إذا لم تطلب حذف حسابك فتجاهل هذه الرسالة.',
            }),
            idempotencyKey: `delete-account-${tokenId}`,
          });
        } catch (mailErr) {
          await db
            .query(`DELETE FROM account_deletion_tokens WHERE id = $1`, [
              tokenId,
            ])
            .catch(() => {});
          throw mailErr;
        }

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          message:
            'تم إرسال رمز التأكيد المكون من 6 أرقام إلى بريدك الإلكتروني.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/account/delete/confirm',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const currentUser = req.user!;
        const username =
          typeof req.body?.username === 'string'
            ? req.body.username.trim()
            : '';
        const code =
          typeof req.body?.code === 'string' ? req.body.code.trim() : '';

        if (
          !username ||
          username.toLowerCase() !== currentUser.username.toLowerCase()
        ) {
          res.status(400).json({
            error:
              'اسم المستخدم الذي أدخلته غير مطابق لاسم المستخدم الخاص بحسابك',
          });
          return;
        }

        if (!SIX_DIGIT_CODE_REGEX.test(code)) {
          res
            .status(400)
            .json({error: 'يرجى إدخال رمز التأكيد المكون من 6 أرقام'});
          return;
        }

        const providedCodeHash = hashToken(code);

        const outcome = await withTransaction(async (client) => {
          const tokenRes = await client.query(
            `
            SELECT id, token_hash, attempts
            FROM account_deletion_tokens
            WHERE user_id = $1
              AND used_at IS NULL
              AND expires_at > NOW()
            ORDER BY created_at DESC
            LIMIT 1
            FOR UPDATE
            `,
            [currentUser.id],
          );

          if (tokenRes.rows.length === 0) {
            return 'invalid' as const;
          }

          const row = tokenRes.rows[0];
          if (Number(row.attempts) >= MAX_CODE_ATTEMPTS) {
            await client.query(
              `UPDATE account_deletion_tokens SET used_at = NOW() WHERE id = $1`,
              [row.id],
            );
            return 'too_many_attempts' as const;
          }

          if (!constantTimeHashEquals(providedCodeHash, row.token_hash)) {
            await client.query(
              `UPDATE account_deletion_tokens SET attempts = attempts + 1 WHERE id = $1`,
              [row.id],
            );
            return 'invalid' as const;
          }

          await client.query(
            `UPDATE account_deletion_tokens SET used_at = NOW() WHERE id = $1`,
            [row.id],
          );
          await client.query(
            `UPDATE email_verification_codes SET used_at = NOW() WHERE email = $1 AND used_at IS NULL`,
            [currentUser.email],
          );
          await client.query(`DELETE FROM users WHERE id = $1`, [
            currentUser.id,
          ]);

          return 'ok' as const;
        });

        if (outcome === 'too_many_attempts') {
          res.status(429).json({
            error:
              'تم تجاوز عدد المحاولات المسموح به، يرجى طلب رمز تأكيد جديد',
          });
          return;
        }

        if (outcome === 'invalid') {
          res
            .status(400)
            .json({error: 'رمز التأكيد غير صحيح أو منتهي الصلاحية'});
          return;
        }

        if (isUserAdminEmail(currentUser.email)) {
          const adminHeaderToken = String(
            req.headers['x-admin-token'] ?? '',
          ).trim();
          const adminCookieToken = extractNamedCookieToken(
            req,
            ADMIN_COOKIE_NAME,
          );
          const adminHashes = Array.from(
            new Set(
              [adminHeaderToken, adminCookieToken]
                .filter((t): t is string => Boolean(t))
                .map((t) => hashToken(t)),
            ),
          );
          if (adminHashes.length > 0) {
            const db = await getDb();
            await db
              .query(
                `DELETE FROM admin_sessions WHERE token_hash = ANY($1::text[])`,
                [adminHashes],
              )
              .catch(() => {});
          }
        }

        res.setHeader('Cache-Control', 'no-store');
        clearSessionCookie(req, res);
        clearNamedCookie(req, res, ADMIN_COOKIE_NAME);
        res.json({
          ok: true,
          message: 'تم حذف حسابك وجميع بياناتك بشكل نهائي.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.patch(
    '/api/notifications/:id/read',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id <= 0) {
          res.status(400).json({error: 'معرّف الإشعار غير صالح'});
          return;
        }

        const db = await getDb();
        await db.query(
          `UPDATE notifications SET is_read = TRUE WHERE id = $1 AND user_id = $2`,
          [id, req.user!.id],
        );

        res.json({ok: true});
      } catch (err) {
        next(err);
      }
    },
  );

  app.delete(
    '/api/notifications',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const db = await getDb();
        const result = await db.query(
          `DELETE FROM notifications WHERE user_id = $1`,
          [req.user!.id],
        );

        res.setHeader('Cache-Control', 'no-store');
        res.json({ok: true, deletedCount: result.rowCount ?? 0});
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/notifications/fcm/register',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const token =
          typeof req.body?.token === 'string' ? req.body.token.trim() : '';
        const deviceId =
          typeof req.body?.deviceId === 'string'
            ? req.body.deviceId.trim().slice(0, 128)
            : '';
        const platform = 'android';
        const appVersion =
          typeof req.body?.appVersion === 'string'
            ? req.body.appVersion.trim().slice(0, 32)
            : '';

        if (token.length < 20 || token.length > 512) {
          res.status(400).json({error: 'رمز الإشعارات غير صالح.'});
          return;
        }

        const userId = req.user!.id;
        await withTransaction(async (client) => {
          if (deviceId.length > 0) {
            await client.query(
              `
              DELETE FROM user_fcm_tokens
              WHERE user_id = $1 AND device_id = $2 AND token <> $3
              `,
              [userId, deviceId, token],
            );
          }

          await client.query(
            `
            INSERT INTO user_fcm_tokens (
              user_id, token, device_id, platform, app_version, is_active, updated_at, last_seen_at
            )
            VALUES ($1, $2, $3, $4, $5, TRUE, NOW(), NOW())
            ON CONFLICT (token) DO UPDATE SET
              user_id = EXCLUDED.user_id,
              device_id = EXCLUDED.device_id,
              platform = EXCLUDED.platform,
              app_version = EXCLUDED.app_version,
              is_active = TRUE,
              updated_at = NOW(),
              last_seen_at = NOW()
            `,
            [userId, token, deviceId, platform, appVersion],
          );

          await client.query(
            `
            INSERT INTO user_notification_preferences (user_id)
            VALUES ($1)
            ON CONFLICT (user_id) DO NOTHING
            `,
            [userId],
          );
        });

        res.setHeader('Cache-Control', 'no-store');
        res.json({ok: true});
      } catch (err) {
        next(err);
      }
    },
  );

  app.post('/api/notifications/fcm/unregister', async (req, res, next) => {
    try {
      const token =
        typeof req.body?.token === 'string' ? req.body.token.trim() : '';
      const deviceId =
        typeof req.body?.deviceId === 'string'
          ? req.body.deviceId.trim().slice(0, 128)
          : '';

      const bearerToken = extractBearerToken(req);
      const cookieToken = extractCookieToken(req);
      if (!bearerToken && cookieToken && !hasValidCookieMutationOrigin(req)) {
        res.status(403).json({error: 'طلب غير مصرح به'});
        return;
      }

      const resolved = await resolveAuthenticatedUserSession(req, res).catch(
        () => null,
      );
      const db = await getDb();

      if (resolved?.user) {
        if (token.length >= 20 && token.length <= 512) {
          await db.query(
            `DELETE FROM user_fcm_tokens WHERE token = $1 AND user_id = $2`,
            [token, resolved.user.id],
          );
        } else if (deviceId.length > 0) {
          await db.query(
            `DELETE FROM user_fcm_tokens WHERE user_id = $1 AND device_id = $2`,
            [resolved.user.id, deviceId],
          );
        } else {
          res.status(400).json({error: 'رمز الجهاز غير صالح.'});
          return;
        }
      } else if (token.length >= 64 && token.length <= 512 && deviceId.length > 0) {
        await db.query(
          `DELETE FROM user_fcm_tokens WHERE token = $1 AND device_id = $2`,
          [token, deviceId],
        );
      } else {
        res.status(401).json({error: 'يرجى تسجيل الدخول لإلغاء ربط الجهاز.'});
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      res.json({ok: true});
    } catch (err) {
      next(err);
    }
  });

  app.get(
    '/api/notifications/preferences',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const db = await getDb();
        const preferences = await getUserNotificationPreferences(
          db,
          req.user!.id,
        );
        res.setHeader('Cache-Control', 'no-store');
        res.json({preferences});
      } catch (err) {
        next(err);
      }
    },
  );

  app.put(
    '/api/notifications/preferences',
    requireAuth,
    async (req: AuthedRequest, res, next) => {
      try {
        const body =
          req.body && typeof req.body === 'object'
            ? (req.body as Record<string, unknown>)
            : {};

        const booleanKeys = [
          'depositSuccess',
          'depositFailed',
          'orderCompleted',
          'orderRejected',
          'publicBroadcast',
          'privateAlert',
          'lowBalance',
        ] as const;

        for (const key of booleanKeys) {
          if (typeof body[key] !== 'boolean') {
            res.status(400).json({error: 'قيمة تفضيلات الإشعارات غير صالحة.'});
            return;
          }
        }

        const rawThreshold =
          body.lowBalanceThresholdSyp === undefined
            ? 0
            : Number(body.lowBalanceThresholdSyp);
        if (
          !Number.isFinite(rawThreshold) ||
          rawThreshold < 0 ||
          rawThreshold > 1_000_000_000
        ) {
          res.status(400).json({
            error: 'قيمة الحد الأدنى للرصيد غير صالحة.',
          });
          return;
        }

        const lowBalance = Boolean(body.lowBalance);
        const lowBalanceThresholdSyp =
          Math.round(rawThreshold * 100) / 100;

        if (lowBalance && lowBalanceThresholdSyp <= 0) {
          res.status(400).json({
            error:
              'يرجى إدخال حد أدنى للرصيد أكبر من الصفر لتفعيل تنبيه انخفاض الرصيد.',
          });
          return;
        }

        const db = await getDb();
        const preferences = await upsertUserNotificationPreferences(
          db,
          req.user!.id,
          {
            depositSuccess: Boolean(body.depositSuccess),
            depositFailed: Boolean(body.depositFailed),
            orderCompleted: Boolean(body.orderCompleted),
            orderRejected: Boolean(body.orderRejected),
            publicBroadcast: Boolean(body.publicBroadcast),
            privateAlert: Boolean(body.privateAlert),
            lowBalance,
            lowBalanceThresholdSyp,
          },
          req.user!.balanceSyp,
        );

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ok: true,
          preferences,
          message: 'تم حفظ تفضيلات الإشعارات بنجاح.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  const supportChatHub = new SupportChatHub({
    getDb,
    withTransaction,
    requireAuth: (req, res, next) => requireAuth(req as AuthedRequest, res, next),
    requireAdminAuth: (req, res, next) =>
      requireAdminAuth(req as AdminAuthedRequest, res, next),
    hasValidCookieMutationOrigin,
    extractAccessTokenFromUpgrade: (req) =>
      extractNamedCookieFromHeader(req.headers.cookie, SESSION_COOKIE_NAME),
    extractAdminTokenFromUpgrade: (req) =>
      extractNamedCookieFromHeader(req.headers.cookie, ADMIN_COOKIE_NAME),
    verifyUserAccessToken,
    verifyAdminPinToken,
    isMaintenanceEnabled: async () => (await getMaintenanceSettings()).enabled,
  });

  closeNonAdminSupportSockets = () => {
    supportChatHub.closeNonAdminUsersForMaintenance();
  };

  supportChatHub.registerRoutes(app);

  app.use('/api', (_req, res) => {
    res.status(404).json({error: 'المسار غير موجود'});
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const pgErr = err as {code?: string; message?: string} | null;
    const isDbConnectionError =
      err instanceof DatabaseNotConfiguredError ||
      (pgErr != null &&
        (pgErr.code === 'ECONNREFUSED' ||
          pgErr.code === 'ETIMEDOUT' ||
          pgErr.code === 'ENOTFOUND' ||
          pgErr.code === 'EAI_AGAIN' ||
          pgErr.code === 'ECONNRESET' ||
          pgErr.code === '08006' ||
          pgErr.code === '57P01' ||
          (typeof pgErr.message === 'string' &&
            (pgErr.message.includes('timeout exceeded when trying to connect') ||
              pgErr.message.includes('Connection terminated')))));
    if (isDbConnectionError) {
      res.status(503).json({
        error: 'قاعدة البيانات غير متصلة بعد. يرجى ضبط DATABASE_URL في متغيرات البيئة.',
      });
      return;
    }
    if (err instanceof EmailServiceNotConfiguredError) {
      res.status(503).json({
        error: 'خدمة إرسال البريد غير مضبوطة بعد. يرجى ضبط RESEND_API_KEY في متغيرات البيئة.',
      });
      return;
    }
    if (err instanceof EmailDeliveryError) {
      res.status(err.statusCode).json({
        error: err.message,
      });
      return;
    }
    console.error('Server error:', err);
    res.status(500).json({error: 'حدث خطأ في الخادم، يرجى المحاولة لاحقاً'});
  });

  // Block direct /admin URLs and redirect unknown non-asset page paths back to /
  app.use((req, res, next) => {
    const normalizedPath = (req.path || '/').replace(/\/{2,}/g, '/');

    if (/^\/admin(?:\/|\.|$)/i.test(normalizedPath)) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      if (req.method === 'GET' || req.method === 'HEAD') {
        res.redirect(302, '/');
      } else {
        res.status(404).end();
      }
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      const isRoot = normalizedPath === '/' || normalizedPath === '/index.html';
      const isAllowedAssetPrefix =
        normalizedPath.startsWith('/assets/') ||
        normalizedPath.startsWith('/src/') ||
        normalizedPath.startsWith('/@') ||
        normalizedPath.startsWith('/__') ||
        normalizedPath.startsWith('/node_modules/');
      const hasFileExtension = path.extname(normalizedPath).length > 0;

      if (!isRoot && !isAllowedAssetPrefix && !hasFileExtension) {
        res.setHeader('Cache-Control', 'no-store');
        res.redirect(302, '/');
        return;
      }
    }

    next();
  });

  const isDev =
    process.env.NODE_ENV !== 'production' &&
    process.env.npm_lifecycle_event !== 'start';

  if (isDev) {
    const {createServer} = await import('vite');
    const vite = await createServer({
      server: {middlewareMode: true, allowedHosts: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.use((req, res) => {
      if ((req.method === 'GET' || req.method === 'HEAD') && !path.extname(req.path)) {
        res.setHeader('Cache-Control', 'no-store');
        res.redirect(302, '/');
        return;
      }
      res.status(404).end();
    });
  }

  const httpServer = http.createServer(app);
  supportChatHub.attachToServer(httpServer);

  let depositMonitorRunning = false;
  const runDepositMonitorOnce = () => {
    if (depositMonitorRunning || !process.env.DATABASE_URL?.trim()) return;
    depositMonitorRunning = true;
    void depositVerificationService
      .runScheduledMonitoringTick()
      .catch((err) => {
        console.warn('Deposit monitoring tick failed:', err);
      })
      .finally(() => {
        depositMonitorRunning = false;
      });
  };

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Nexin-Store server listening on http://0.0.0.0:${port}`);
    startCatalogSyncScheduler();
    const initialTimer = setTimeout(runDepositMonitorOnce, 5_000);
    if (typeof initialTimer.unref === 'function') {
      initialTimer.unref();
    }
    const monitorInterval = setInterval(runDepositMonitorOnce, 30_000);
    if (typeof monitorInterval.unref === 'function') {
      monitorInterval.unref();
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
