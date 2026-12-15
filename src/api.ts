import type {
  AccountSummaryResponse,
  NotificationItem,
  SectionsResponse,
  TransactionItem,
  UserProfile,
} from './types';

export const COOKIE_SESSION_TOKEN = '__cookie_session__';

async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  token?: string | null,
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token && token !== COOKIE_SESSION_TOKEN) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });

  const data = (await response.json().catch(() => ({}))) as {
    error?: string;
  } & T;

  if (!response.ok) {
    throw new Error(data.error || 'تعذر إتمام الطلب، يرجى المحاولة لاحقاً');
  }

  return data;
}

export function requestRegisterCode(payload: {
  username: string;
  email: string;
  password: string;
}) {
  return requestJson<{message: string}>('/api/auth/register/request-code', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function verifyRegisterCode(payload: {email: string; code: string}) {
  return requestJson<{token: string; user: UserProfile}>(
    '/api/auth/register/verify',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export function loginAccount(payload: {identifier: string; password: string}) {
  return requestJson<{token: string; user: UserProfile}>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function logoutAccount(token?: string | null) {
  return requestJson<{ok: boolean}>(
    '/api/auth/logout',
    {method: 'POST'},
    token,
  );
}

export function fetchCurrentSession() {
  return requestJson<{user: UserProfile}>('/api/auth/me', {method: 'GET'});
}

export function requestPasswordReset(email: string) {
  return requestJson<{message: string}>('/api/auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify({email}),
  });
}

export function confirmPasswordReset(payload: {
  email: string;
  code: string;
  newPassword: string;
}) {
  return requestJson<{message: string}>('/api/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchAccountSummary(token: string) {
  return requestJson<AccountSummaryResponse>(
    '/api/account/summary',
    {method: 'GET'},
    token,
  );
}

export function depositSyp(token: string, amount: number) {
  return requestJson<{
    balanceSyp: number;
    transaction: TransactionItem;
    notification: NotificationItem;
  }>(
    '/api/wallet/deposit',
    {
      method: 'POST',
      body: JSON.stringify({amount}),
    },
    token,
  );
}

export function markNotificationRead(token: string, id: number) {
  return requestJson<{ok: boolean}>(
    `/api/notifications/${id}/read`,
    {method: 'PATCH'},
    token,
  );
}

export function fetchStoreSections(token: string) {
  return requestJson<SectionsResponse>(
    '/api/sections',
    {method: 'GET'},
    token,
  );
}
