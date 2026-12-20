import crypto from 'node:crypto';
import type {Request, Response} from 'express';
import {OAuth2Client} from 'google-auth-library';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;

export const GOOGLE_STATE_COOKIE_NAME = 'oauth_state_nonce';
export const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_USERINFO_URL =
  'https://openidconnect.googleapis.com/v1/userinfo';

export type GoogleOAuthIntent = 'login' | 'link';

export interface PendingGoogleOAuthState {
  nonceHash: string;
  codeVerifier: string;
  oidcNonce: string;
  intent: GoogleOAuthIntent;
  linkUserId: number | null;
  redirectUri: string;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __nexinGoogleOAuthStates?: Map<string, PendingGoogleOAuthState>;
};

const pendingStates = (globalStore.__nexinGoogleOAuthStates ??= new Map());

function stripWrappingQuotes(raw: string): string {
  return raw.replace(/^["']+|["']+$/g, '').trim();
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function base64UrlSha256(value: string): string {
  return crypto
    .createHash('sha256')
    .update(value, 'utf8')
    .digest('base64url');
}

export function getGoogleOAuthConfig(): {
  clientId: string;
  clientSecret: string;
} {
  const clientId = stripWrappingQuotes(
    process.env['GOOGLE_CLIENT_ID'] ?? '',
  );
  const clientSecret = stripWrappingQuotes(
    process.env['GOOGLE_CLIENT_SECRET'] ?? '',
  );
  return {clientId, clientSecret};
}

export function isGoogleOAuthHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return forwardedProto === 'https';
}

export function getGoogleRedirectUri(
  req?: Request,
  callbackPath = '/auth/callback',
): string {
  const explicit = stripWrappingQuotes(
    process.env['GOOGLE_REDIRECT_URI'] ?? '',
  );
  if (explicit) {
    return explicit;
  }

  if (req) {
    const rawHost = String(
      req.headers['x-forwarded-host'] ?? req.headers.host ?? '',
    )
      .split(',')[0]
      .trim()
      .toLowerCase();
    const hostWithoutPort = rawHost.split(':')[0];
    if (
      hostWithoutPort === 'nexin-store.top' ||
      hostWithoutPort === 'www.nexin-store.top'
    ) {
      return `https://${rawHost}${callbackPath}`;
    }
  }

  const configuredAppUrl = stripWrappingQuotes(
    process.env['APP_URL'] ?? '',
  ).replace(/\/+$/, '');
  if (configuredAppUrl) {
    return `${configuredAppUrl}${callbackPath}`;
  }

  const isProd = process.env['NODE_ENV'] === 'production';
  if (!isProd && req) {
    const rawHost = String(
      req.headers['x-forwarded-host'] ?? req.headers.host ?? '',
    )
      .split(',')[0]
      .trim();
    if (rawHost) {
      const proto = isGoogleOAuthHttpsRequest(req) ? 'https' : 'http';
      return `${proto}://${rawHost}${callbackPath}`;
    }
  }

  return isProd
    ? `https://nexin-store.top${callbackPath}`
    : `http://localhost:3000${callbackPath}`;
}

export function createGoogleOAuthState(params: {
  intent: GoogleOAuthIntent;
  linkUserId: number | null;
  redirectUri: string;
}): {
  state: string;
  cookieNonce: string;
  codeChallenge: string;
  oidcNonce: string;
} {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) {
      pendingStates.delete(key);
    }
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }

  const state = crypto.randomBytes(32).toString('hex');
  const cookieNonce = crypto.randomBytes(32).toString('hex');
  const codeVerifier = crypto.randomBytes(48).toString('base64url');
  const codeChallenge = base64UrlSha256(codeVerifier);
  const oidcNonce = crypto.randomBytes(24).toString('base64url');

  pendingStates.set(state, {
    nonceHash: sha256Hex(cookieNonce),
    codeVerifier,
    oidcNonce,
    intent: params.intent,
    linkUserId: params.linkUserId,
    redirectUri: params.redirectUri,
    expiresAt: now + STATE_TTL_MS,
  });

  return {state, cookieNonce, codeChallenge, oidcNonce};
}

export function consumeGoogleOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): PendingGoogleOAuthState | null {
  if (!incomingState || !cookieNonce) return null;
  const entry = pendingStates.get(incomingState);
  if (!entry) return null;
  pendingStates.delete(incomingState); // Single-use

  if (entry.expiresAt <= Date.now()) {
    return null;
  }

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (
    expectedBuf.length !== actualBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    return null;
  }

  return entry;
}

export function setGoogleStateNonceCookie(
  req: Request,
  res: Response,
  nonce: string,
): void {
  const attrs = [
    `${GOOGLE_STATE_COOKIE_NAME}=${encodeURIComponent(nonce)}`,
    'Path=/auth/callback',
    `Max-Age=${Math.floor(STATE_TTL_MS / 1000)}`,
    'HttpOnly',
  ];
  if (isGoogleOAuthHttpsRequest(req)) {
    attrs.push('Secure', 'SameSite=None');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

export function clearGoogleStateNonceCookie(req: Request, res: Response): void {
  const attrs = [
    `${GOOGLE_STATE_COOKIE_NAME}=`,
    'Path=/auth/callback',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
  ];
  if (isGoogleOAuthHttpsRequest(req)) {
    attrs.push('Secure', 'SameSite=None');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

export function extractGoogleStateNonceCookie(req: Request): string | undefined {
  const raw = req.headers.cookie;
  if (!raw) return undefined;
  const parts = raw.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    if (name === GOOGLE_STATE_COOKIE_NAME) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return undefined;
}

export interface VerifiedGoogleProfile {
  sub: string;
  email: string;
  name: string;
}

export async function exchangeGoogleCodeForProfile(params: {
  code: string;
  redirectUri: string;
  codeVerifier: string;
  expectedNonce: string;
  clientId: string;
  clientSecret: string;
}): Promise<VerifiedGoogleProfile> {
  const tokenResp = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: params.clientId,
      client_secret: params.clientSecret,
      code: params.code,
      redirect_uri: params.redirectUri,
      code_verifier: params.codeVerifier,
    }),
  });

  const tokenData = (await tokenResp.json().catch(() => ({}))) as {
    access_token?: string;
    id_token?: string;
    error?: string;
    error_description?: string;
  };

  if (!tokenResp.ok || !tokenData.access_token) {
    throw new Error(
      tokenData.error_description ||
        tokenData.error ||
        'تعذر التحقق من رمز المصادقة من Google',
    );
  }

  interface GoogleIdTokenClaims {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    aud?: string;
    iss?: string;
    nonce?: string;
  }

  let idTokenClaims: GoogleIdTokenClaims | null = null;

  if (typeof tokenData.id_token === 'string' && tokenData.id_token.trim()) {
    const client = getNativeOAuthClient(params.clientId);
    let ticket;
    try {
      ticket = await client.verifyIdToken({
        idToken: tokenData.id_token.trim(),
        audience: params.clientId,
      });
    } catch {
      throw new Error('فشل التحقق من توقيع رمز هوية Google');
    }

    const payload = ticket.getPayload();
    if (!payload) {
      throw new Error('تعذر قراءة بيانات رمز هوية Google');
    }
    idTokenClaims = {
      sub: payload.sub,
      email: payload.email,
      email_verified: payload.email_verified,
      aud: Array.isArray(payload.aud) ? payload.aud[0] : payload.aud,
      iss: payload.iss,
      nonce: payload.nonce,
    };

    const audMatches = Array.isArray(payload.aud)
      ? payload.aud.includes(params.clientId)
      : payload.aud === params.clientId;
    if (!audMatches) {
      throw new Error('معرّف تطبيق Google غير مطابق');
    }
    if (
      payload.iss !== 'https://accounts.google.com' &&
      payload.iss !== 'accounts.google.com'
    ) {
      throw new Error('مصدر رمز Google غير موثوق');
    }
    if (
      typeof payload.exp !== 'number' ||
      !Number.isFinite(payload.exp) ||
      payload.exp * 1000 <= Date.now()
    ) {
      throw new Error('انتهت صلاحية رمز هوية Google');
    }
    if (!payload.nonce || payload.nonce !== params.expectedNonce) {
      throw new Error('فشل التحقق من أمان الجلسة (nonce)');
    }
  }

  const userInfoResp = await fetch(GOOGLE_USERINFO_URL, {
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: 'application/json',
    },
  });

  const userInfo = (await userInfoResp.json().catch(() => ({}))) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };

  if (!userInfoResp.ok || !userInfo.sub || !userInfo.email) {
    throw new Error('تعذر جلب بيانات الحساب من Google');
  }

  if (idTokenClaims?.sub && idTokenClaims.sub !== userInfo.sub) {
    throw new Error('بيانات هوية Google غير متطابقة');
  }

  if (userInfo.email_verified !== true) {
    throw new Error('يجب أن يكون البريد الإلكتروني في حساب Google موثّقاً');
  }

  const normalizedEmail = userInfo.email.trim().toLowerCase();
  return {
    sub: userInfo.sub.trim(),
    email: normalizedEmail,
    name: typeof userInfo.name === 'string' ? userInfo.name.trim() : '',
  };
}

const nativeOAuthClientCache = new Map<string, OAuth2Client>();

function getNativeOAuthClient(clientId: string): OAuth2Client {
  let client = nativeOAuthClientCache.get(clientId);
  if (!client) {
    client = new OAuth2Client(clientId);
    nativeOAuthClientCache.set(clientId, client);
  }
  return client;
}

export class GoogleNativeVerifyError extends Error {
  code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'GoogleNativeVerifyError';
    this.code = code;
  }
}

export async function verifyGoogleNativeIdToken(params: {
  idToken: string;
  clientId: string;
  expectedNonce?: string;
}): Promise<VerifiedGoogleProfile> {
  const client = getNativeOAuthClient(params.clientId);

  let ticket;
  try {
    ticket = await client.verifyIdToken({
      idToken: params.idToken,
      audience: params.clientId,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message.toLowerCase() : '';
    if (rawMsg.includes('expired') || rawMsg.includes('too late')) {
      throw new GoogleNativeVerifyError(
        'انتهت صلاحية رمز التحقق من Google، يرجى المحاولة مجدداً.',
        'ID_TOKEN_EXPIRED',
      );
    }
    if (rawMsg.includes('audience') || rawMsg.includes('recipient')) {
      throw new GoogleNativeVerifyError(
        'معرّف تطبيق Google غير مطابق لإعدادات الخادم.',
        'AUDIENCE_MISMATCH',
      );
    }
    throw new GoogleNativeVerifyError(
      'تعذر التحقق من صحة هوية Google، يرجى المحاولة مجدداً.',
      'ID_TOKEN_INVALID',
    );
  }

  const payload = ticket.getPayload();
  if (!payload) {
    throw new GoogleNativeVerifyError(
      'تعذر قراءة بيانات هوية Google.',
      'ID_TOKEN_EMPTY_PAYLOAD',
    );
  }

  const audMatches = Array.isArray(payload.aud)
    ? payload.aud.includes(params.clientId)
    : payload.aud === params.clientId;
  if (!audMatches) {
    throw new GoogleNativeVerifyError(
      'معرّف تطبيق Google غير مطابق لإعدادات الخادم.',
      'AUDIENCE_MISMATCH',
    );
  }

  if (
    payload.iss !== 'https://accounts.google.com' &&
    payload.iss !== 'accounts.google.com'
  ) {
    throw new GoogleNativeVerifyError(
      'مصدر رمز Google غير موثوق.',
      'ISSUER_INVALID',
    );
  }

  if (
    typeof payload.exp !== 'number' ||
    !Number.isFinite(payload.exp) ||
    payload.exp * 1000 <= Date.now()
  ) {
    throw new GoogleNativeVerifyError(
      'انتهت صلاحية رمز التحقق من Google، يرجى المحاولة مجدداً.',
      'ID_TOKEN_EXPIRED',
    );
  }

  if (
    params.expectedNonce &&
    payload.nonce !== params.expectedNonce
  ) {
    throw new GoogleNativeVerifyError(
      'فشل التحقق من أمان الجلسة (nonce).',
      'NONCE_MISMATCH',
    );
  }

  if (!payload.sub || !payload.email) {
    throw new GoogleNativeVerifyError(
      'بيانات حساب Google غير مكتملة.',
      'CLAIMS_INCOMPLETE',
    );
  }

  if (payload.email_verified !== true) {
    throw new GoogleNativeVerifyError(
      'يجب أن يكون البريد الإلكتروني في حساب Google موثّقاً.',
      'EMAIL_UNVERIFIED',
    );
  }

  return {
    sub: payload.sub.trim(),
    email: payload.email.trim().toLowerCase(),
    name: typeof payload.name === 'string' ? payload.name.trim() : '',
  };
}

export function renderGoogleOAuthCallbackHtml(
  success: boolean,
  options?: {errorMessage?: string; intent?: GoogleOAuthIntent; scriptNonce?: string},
): string {
  const payload = success
    ? {
        type: 'OAUTH_AUTH_SUCCESS',
        intent: options?.intent ?? 'login',
      }
    : {
        type: 'OAUTH_AUTH_ERROR',
        intent: options?.intent ?? 'login',
        error: options?.errorMessage || 'تعذر إتمام تسجيل الدخول عبر Google',
      };
  const safeJson = JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const nonceAttr =
    options?.scriptNonce && /^[A-Za-z0-9+/=_-]+$/.test(options.scriptNonce)
      ? ` nonce="${options.scriptNonce}"`
      : '';
  const statusText = success
    ? 'تم التحقق عبر Google بنجاح. سيتم إغلاق هذه النافذة تلقائياً...'
    : options?.errorMessage || 'تعذر إتمام التحقق، يمكنك إغلاق هذه النافذة.';

  const safeStatusText = statusText
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  return `<!doctype html>
<html lang="ar" dir="rtl">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>التحقق عبر Google - Nexin-Store</title>
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        font-family: system-ui, -apple-system, sans-serif;
        background: #fcfbf8;
        color: #161410;
        padding: 24px;
        text-align: center;
      }
      .card {
        max-width: 380px;
        padding: 24px;
        border: 1px solid #e3d7b8;
        border-radius: 16px;
        background: #ffffff;
      }
      p { margin: 0; font-size: 14px; line-height: 1.7; }
    </style>
  </head>
  <body>
    <div class="card">
      <p>${safeStatusText}</p>
    </div>
    <script${nonceAttr}>
      (function () {
        var msg = ${safeJson};
        if (window.opener && !window.opener.closed) {
          try {
            window.opener.postMessage(msg, window.location.origin);
          } catch (e) {}
          window.close();
        } else {
          setTimeout(function () {
            window.location.href = '/';
          }, 900);
        }
      })();
    </script>
  </body>
</html>`;
}
