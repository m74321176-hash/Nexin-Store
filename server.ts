import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import path from 'path';
import type {NextFunction, Request, Response} from 'express';
import {
  DatabaseNotConfiguredError,
  getDb,
  withTransaction,
} from './src/server/db.ts';

interface AuthenticatedUser {
  id: number;
  username: string;
  email: string;
  balanceSyp: number;
  createdAt: string;
}

interface AuthedRequest extends Request {
  user?: AuthenticatedUser;
  tokenHash?: string;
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
const SIX_DIGIT_CODE_REGEX = /^\d{6}$/;
const MAX_CODE_ATTEMPTS = 5;
const SESSION_DAYS = 30;
const SESSION_TTL_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;
const SESSION_RENEW_THRESHOLD_MS = 15 * 24 * 60 * 60 * 1000;
const SESSION_COOKIE_NAME = 'nexin_session';
const PRIMARY_FROM_ADDRESS = 'Nexin-Store <no-reply@nexin-store.top>';
const TESTING_FALLBACK_FROM_ADDRESS = 'Nexin-Store <onboarding@resend.dev>';

function getResendApiKey(): string {
  const raw = process.env.RESEND_API_KEY?.trim() ?? '';
  if (!raw) return '';
  const unquoted = raw.replace(/^["']+|["']+$/g, '').trim();
  return unquoted.replace(/^Bearer\s+/i, '').trim();
}

function getScConfig(): {baseUrl: string; apiKey: string} {
  const rawUrl = process.env.SC_URL?.trim() || 'https://www.sc-store.top/api/v1';
  const baseUrl = rawUrl.replace(/^["']+|["']+$/g, '').trim().replace(/\/+$/, '');
  const rawKey = process.env.SC_API?.trim() ?? '';
  const apiKey = rawKey
    .replace(/^["']+|["']+$/g, '')
    .trim()
    .replace(/^Bearer\s+/i, '')
    .trim();
  return {baseUrl, apiKey};
}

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

function constantTimeHashEquals(hashA: string, hashB: string): boolean {
  const bufA = Buffer.from(hashA, 'hex');
  const bufB = Buffer.from(hashB, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function generateSixDigitCode(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

function extractCookieToken(req: Request): string | null {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    const rawValue = part.slice(idx + 1).trim();
    if (!rawValue) return null;
    try {
      const decoded = decodeURIComponent(rawValue).trim();
      return decoded.length > 0 ? decoded : null;
    } catch {
      return rawValue.length > 0 ? rawValue : null;
    }
  }
  return null;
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

function setSessionCookie(req: Request, res: Response, rawToken: string): void {
  const maxAgeSeconds = SESSION_DAYS * 24 * 60 * 60;
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

function hasValidCookieMutationOrigin(req: Request): boolean {
  const requestedWith = String(req.headers['x-requested-with'] ?? '').trim();
  if (requestedWith.length > 0) {
    return true;
  }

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

  return false;
}

function mapUserRow(row: {
  id: number;
  username: string;
  email: string;
  balance_syp: string | number;
  created_at: Date | string;
}): AuthenticatedUser {
  return {
    id: Number(row.id),
    username: row.username,
    email: row.email,
    balanceSyp: Number(row.balance_syp),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function buildCodeEmailHtml(params: {
  heading: string;
  intro: string;
  code: string;
  expiryText: string;
}): string {
  return `
    <div dir="rtl" style="font-family: 'Segoe UI', Tahoma, Arial, sans-serif; background-color: #fcfbf8; padding: 32px 16px; color: #161410;">
      <div style="max-width: 480px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e3d7b8; border-radius: 16px; padding: 28px;">
        <div style="font-size: 20px; font-weight: 700; color: #161410; margin-bottom: 16px;">
          Nexin<span style="color: #9a6f1a;">-Store</span>
        </div>
        <h2 style="font-size: 17px; margin: 0 0 10px 0; color: #161410;">${params.heading}</h2>
        <p style="font-size: 14px; line-height: 1.7; color: #655942; margin: 0 0 20px 0;">${params.intro}</p>
        <div dir="ltr" style="background-color: #faf7ef; border: 1px solid #e3d7b8; border-radius: 12px; padding: 16px; text-align: center; font-size: 28px; font-weight: 700; letter-spacing: 6px; color: #9a6f1a; margin-bottom: 18px;">
          ${params.code}
        </div>
        <p style="font-size: 12px; color: #655942; margin: 0;">${params.expiryText}</p>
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

    const tokenHash = hashToken(extracted.token);
    const db = await getDb();
    const result = await db.query(
      `
      SELECT u.id, u.username, u.email, u.balance_syp, u.created_at, s.expires_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > NOW()
      LIMIT 1
      `,
      [tokenHash],
    );

    if (result.rows.length === 0) {
      if (extracted.source === 'cookie') {
        clearSessionCookie(req, res);
      }
      res.status(401).json({error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول'});
      return;
    }

    const row = result.rows[0];
    const expiresAtMs = new Date(row.expires_at).getTime();
    if (
      Number.isFinite(expiresAtMs) &&
      expiresAtMs - Date.now() < SESSION_RENEW_THRESHOLD_MS
    ) {
      const nextExpiresAt = new Date(Date.now() + SESSION_TTL_MS);
      await db
        .query(`UPDATE sessions SET expires_at = $1 WHERE token_hash = $2`, [
          nextExpiresAt,
          tokenHash,
        ])
        .catch(() => {});
      if (extracted.source === 'cookie') {
        setSessionCookie(req, res, extracted.token);
      }
    }

    req.user = mapUserRow(row);
    req.tokenHash = tokenHash;
    next();
  } catch (err) {
    next(err);
  }
}

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;
  const distDir = path.resolve(import.meta.dirname, 'dist');

  app.set('trust proxy', 1);
  app.use(express.json({limit: '64kb'}));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      dbConfigured: Boolean(process.env.DATABASE_URL?.trim()),
      emailConfigured: Boolean(getResendApiKey()),
      scConfigured: Boolean(getScConfig().apiKey),
    });
  });

  app.get('/api/sections', requireAuth, async (_req: AuthedRequest, res, next) => {
    try {
      const {baseUrl, apiKey} = getScConfig();
      if (!apiKey) {
        res.status(503).json({
          error: 'خدمة الأقسام غير مضبوطة بعد. يرجى ضبط SC_API في متغيرات البيئة.',
        });
        return;
      }

      const upstreamRes = await fetch(`${baseUrl}/sections`, {
        method: 'GET',
        headers: {
          'X-Api-Key': apiKey,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(15_000),
      });

      if (!upstreamRes.ok) {
        const bodyText = await upstreamRes.text().catch(() => '');
        console.error('SC sections API error:', upstreamRes.status, bodyText);
        if (upstreamRes.status === 401 || upstreamRes.status === 403) {
          res.status(502).json({
            error: 'تعذر التحقق من مفتاح SC_API لدى مزود الأقسام.',
          });
          return;
        }
        res.status(502).json({
          error: 'تعذر جلب الأقسام المتاحة حالياً، يرجى المحاولة لاحقاً.',
        });
        return;
      }

      const payload = (await upstreamRes.json()) as {
        error?: boolean;
        catalogRevision?: number;
        updatedAt?: string;
        sections?: Array<Record<string, unknown>>;
      };

      if (payload?.error || !Array.isArray(payload?.sections)) {
        res.status(502).json({
          error: 'استجابة غير متوقعة من خدمة الأقسام.',
        });
        return;
      }

      const activeSections = payload.sections
        .filter((item) => {
          if (!item || typeof item !== 'object') return false;
          const status =
            typeof item.status === 'string'
              ? item.status.trim().toLowerCase()
              : '';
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
        .sort((a, b) => a.order - b.order);

      res.json({
        error: false,
        count: activeSections.length,
        catalogRevision: payload.catalogRevision,
        updatedAt: payload.updatedAt,
        sections: activeSections,
      });
    } catch (err) {
      console.error('Failed to fetch SC sections:', err);
      next(err);
    }
  });

  app.post('/api/auth/register/request-code', async (req, res, next) => {
    try {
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
        const match = existing.rows[0];
        if (match.username_lower === usernameLower) {
          res.status(409).json({error: 'اسم المستخدم مستخدم بالفعل، اختر اسماً آخر'});
          return;
        }
        res.status(409).json({error: 'البريد الإلكتروني مسجل مسبقاً'});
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
      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashToken(rawToken);
      const sessionExpiresAt = new Date(
        Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000,
      );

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
          INSERT INTO users (username, username_lower, email, password_hash, balance_syp)
          VALUES ($1, $2, $3, $4, 0)
          RETURNING id, username, email, balance_syp, created_at
          `,
          [
            pending.username,
            pending.username_lower,
            pending.email,
            pending.password_hash,
          ],
        );

        const createdUser = mapUserRow(insertedUser.rows[0]);

        await client.query(
          `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
          [tokenHash, createdUser.id, sessionExpiresAt],
        );

        await client.query(
          `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`,
          [
            createdUser.id,
            'مرحباً بك في Nexin-Store',
            'تم تأكيد بريدك الإلكتروني وإنشاء حسابك بنجاح.',
          ],
        );

        return {status: 'ok' as const, user: createdUser};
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
      setSessionCookie(req, res, rawToken);
      res.status(201).json({token: rawToken, user: outcome.user});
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
        SELECT id, username, email, password_hash, balance_syp, created_at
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
      if (!verifyPassword(password, row.password_hash)) {
        res.status(401).json({error: 'بيانات الدخول غير صحيحة'});
        return;
      }

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashToken(rawToken);
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

      await db.query(
        `DELETE FROM sessions WHERE user_id = $1 AND expires_at <= NOW()`,
        [row.id],
      );
      await db.query(
        `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
        [tokenHash, row.id, expiresAt],
      );

      res.setHeader('Cache-Control', 'no-store');
      setSessionCookie(req, res, rawToken);
      res.json({token: rawToken, user: mapUserRow(row)});
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/logout', async (req, res, next) => {
    try {
      const bearerToken = extractBearerToken(req);
      const cookieToken = extractCookieToken(req);

      if (!bearerToken && cookieToken && !hasValidCookieMutationOrigin(req)) {
        res.status(403).json({error: 'طلب غير مصرح به'});
        return;
      }

      const tokenHashes = Array.from(
        new Set(
          [bearerToken, cookieToken]
            .filter((t): t is string => Boolean(t))
            .map((t) => hashToken(t)),
        ),
      );

      if (tokenHashes.length > 0) {
        const db = await getDb();
        await db.query(`DELETE FROM sessions WHERE token_hash = ANY($1::text[])`, [
          tokenHashes,
        ]);
      }

      res.setHeader('Cache-Control', 'no-store');
      clearSessionCookie(req, res);
      res.json({ok: true});
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({user: req.user});
  });

  app.post('/api/auth/forgot-password', async (req, res, next) => {
    try {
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
        `SELECT id, username, email FROM users WHERE email = $1 LIMIT 1`,
        [email],
      );

      if (userResult.rows.length > 0) {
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
            AND prt.used_at IS NULL
            AND prt.expires_at > NOW()
          ORDER BY prt.created_at DESC
          LIMIT 1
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
        await client.query(`DELETE FROM sessions WHERE user_id = $1`, [
          row.user_id,
        ]);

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
          `SELECT id, title, amount_syp, status, created_at FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
          [userId],
        ),
        db.query(
          `SELECT id, title, body, is_read, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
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
        orders: ordersRes.rows.map((r) => ({
          id: Number(r.id),
          title: r.title,
          amountSyp: Number(r.amount_syp),
          status: r.status,
          createdAt: new Date(r.created_at).toISOString(),
        })),
        notifications: notifRes.rows.map((r) => ({
          id: Number(r.id),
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

  app.post('/api/wallet/deposit', requireAuth, async (req: AuthedRequest, res, next) => {
    try {
      const rawAmount = Number(req.body?.amount);
      if (
        !Number.isSafeInteger(rawAmount) ||
        rawAmount <= 0 ||
        rawAmount > 100_000_000
      ) {
        res.status(400).json({error: 'يرجى إدخال مبلغ إيداع صحيح بالليرة السورية'});
        return;
      }

      const userId = req.user!.id;

      const result = await withTransaction(async (client) => {
        const updatedUser = await client.query(
          `UPDATE users SET balance_syp = balance_syp + $1 WHERE id = $2 RETURNING balance_syp`,
          [rawAmount, userId],
        );

        const tx = await client.query(
          `INSERT INTO transactions (user_id, amount_syp, type, note) VALUES ($1, $2, 'deposit', 'إيداع رصيد') RETURNING id, amount_syp, type, note, created_at`,
          [userId, rawAmount],
        );

        const notif = await client.query(
          `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3) RETURNING id, title, body, is_read, created_at`,
          [
            userId,
            'تم شحن الرصيد',
            `تمت إضافة ${rawAmount.toLocaleString('en-US')} SYP إلى رصيدك.`,
          ],
        );

        return {
          balanceSyp: Number(updatedUser.rows[0].balance_syp),
          transaction: {
            id: Number(tx.rows[0].id),
            amountSyp: Number(tx.rows[0].amount_syp),
            type: tx.rows[0].type,
            note: tx.rows[0].note,
            createdAt: new Date(tx.rows[0].created_at).toISOString(),
          },
          notification: {
            id: Number(notif.rows[0].id),
            title: notif.rows[0].title,
            body: notif.rows[0].body,
            isRead: Boolean(notif.rows[0].is_read),
            createdAt: new Date(notif.rows[0].created_at).toISOString(),
          },
        };
      });

      res.json(result);
    } catch (err) {
      next(err);
    }
  });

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

  app.use('/api', (_req, res) => {
    res.status(404).json({error: 'المسار غير موجود'});
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DatabaseNotConfiguredError) {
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

  const isDev =
    process.env.NODE_ENV !== 'production' &&
    process.env.npm_lifecycle_event !== 'start';

  if (isDev) {
    const {createServer} = await import('vite');
    const vite = await createServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Nexin-Store server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
