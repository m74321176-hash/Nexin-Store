import type {
  AccountSummaryResponse,
  AdminDepositsResponse,
  AdminMerchantAccountResponse,
  AdminNewsTickerResponse,
  AdminOrdersResponse,
  AdminProfitMarginResponse,
  AdminStatusResponse,
  AdminSyncStatusResponse,
  AdminUsersResponse,
  AdminVerifyDepositResponse,
  CreateOrderResponse,
  DepositItem,
  NewsTickerSettings,
  PaymentMethodsResponse,
  ProfitMarginSettings,
  SectionProductsResponse,
  SectionsResponse,
  SyncOrdersResponse,
  UserProfile,
} from './types';

export const COOKIE_SESSION_TOKEN = '__cookie_session__';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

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
    throw new ApiError(
      data.error || 'تعذر إتمام الطلب، يرجى المحاولة لاحقاً',
      response.status,
    );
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

export function requestAccountDeleteCode(token: string, username: string) {
  return requestJson<{message: string}>(
    '/api/account/delete/request-code',
    {
      method: 'POST',
      body: JSON.stringify({username}),
    },
    token,
  );
}

export function confirmAccountDelete(
  token: string,
  payload: {username: string; code: string},
) {
  return requestJson<{ok: boolean; message: string}>(
    '/api/account/delete/confirm',
    {
      method: 'POST',
      body: JSON.stringify(payload),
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

export function fetchPublicNews() {
  return requestJson<{settings: NewsTickerSettings}>('/api/news', {
    method: 'GET',
  });
}

export function fetchSectionProducts(token: string, sectionId: string) {
  return requestJson<SectionProductsResponse>(
    `/api/sections/${encodeURIComponent(sectionId)}/products`,
    {method: 'GET'},
    token,
  );
}

export function createOrder(
  token: string,
  payload: {
    productId: number;
    qty: number;
    dynamicFields: Record<string, string>;
  },
) {
  return requestJson<CreateOrderResponse>(
    '/api/orders',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    token,
  );
}

export function syncProcessingOrders(token: string) {
  return requestJson<SyncOrdersResponse>(
    '/api/orders/sync-processing',
    {method: 'POST'},
    token,
  );
}

export function fetchPaymentMethods(token: string) {
  return requestJson<PaymentMethodsResponse>(
    '/api/deposit/payment-methods',
    {method: 'GET'},
    token,
  );
}

export function fetchUserDeposits(token: string) {
  return requestJson<{deposits: DepositItem[]}>(
    '/api/deposits',
    {method: 'GET'},
    token,
  );
}

export function createDeposit(
  token: string,
  payload: {methodId: string; amount: number; txId: string},
) {
  return requestJson<{message: string; deposit: DepositItem}>(
    '/api/deposits',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    token,
  );
}

function adminHeaders(adminToken?: string | null): HeadersInit | undefined {
  return adminToken ? {'X-Admin-Token': adminToken} : undefined;
}

export function fetchAdminStatus(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminStatusResponse>(
    '/api/admin/status',
    {
      method: 'GET',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function claimAdminPin(pin: string, authToken?: string | null) {
  return requestJson<{ok: boolean; adminToken?: string}>(
    '/api/admin/claim',
    {
      method: 'POST',
      body: JSON.stringify({pin}),
    },
    authToken,
  );
}

export function loginAdmin(pin: string, authToken?: string | null) {
  return requestJson<{ok: boolean; adminToken?: string}>(
    '/api/admin/login',
    {
      method: 'POST',
      body: JSON.stringify({pin}),
    },
    authToken,
  );
}

export function logoutAdmin(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{ok: boolean}>(
    '/api/admin/logout',
    {
      method: 'POST',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function fetchAdminDeposits(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminDepositsResponse>(
    '/api/admin/deposits',
    {
      method: 'GET',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function verifyAdminDeposit(
  depositId: number,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminVerifyDepositResponse>(
    `/api/admin/deposits/${depositId}/verify`,
    {
      method: 'POST',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function fetchAdminUsers(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminUsersResponse>(
    '/api/admin/users',
    {
      method: 'GET',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function fetchAdminOrders(
  searchQuery?: string,
  authToken?: string | null,
  adminToken?: string | null,
) {
  const trimmed = searchQuery?.trim() ?? '';
  const url = trimmed
    ? `/api/admin/orders?q=${encodeURIComponent(trimmed)}`
    : '/api/admin/orders';
  return requestJson<AdminOrdersResponse>(
    url,
    {
      method: 'GET',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function fetchAdminMerchantAccount(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminMerchantAccountResponse>(
    '/api/admin/merchant-account',
    {
      method: 'GET',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function fetchAdminSyncStatus(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminSyncStatusResponse>(
    '/api/admin/sync',
    {
      method: 'GET',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function updateAdminSyncSettings(
  intervalMinutes: number,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminSyncStatusResponse>(
    '/api/admin/sync/settings',
    {
      method: 'PATCH',
      headers: adminHeaders(adminToken),
      body: JSON.stringify({intervalMinutes}),
    },
    authToken,
  );
}

export function runAdminSyncNow(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminSyncStatusResponse>(
    '/api/admin/sync/run',
    {
      method: 'POST',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function fetchAdminProfitMargin(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminProfitMarginResponse>(
    '/api/admin/profit-margin',
    {
      method: 'GET',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function updateAdminProfitMargin(
  payload: Pick<ProfitMarginSettings, 'mode' | 'fixedPercent' | 'tiers'>,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminProfitMarginResponse>(
    '/api/admin/profit-margin',
    {
      method: 'PUT',
      headers: adminHeaders(adminToken),
      body: JSON.stringify(payload),
    },
    authToken,
  );
}

export function fetchAdminNews(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminNewsTickerResponse>(
    '/api/admin/news',
    {
      method: 'GET',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function updateAdminNews(
  payload: Pick<NewsTickerSettings, 'enabled' | 'speedPxPerSec' | 'items'>,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminNewsTickerResponse>(
    '/api/admin/news',
    {
      method: 'PUT',
      headers: adminHeaders(adminToken),
      body: JSON.stringify(payload),
    },
    authToken,
  );
}

export function adjustAdminUserBalance(
  userId: number,
  payload: {operation: 'add' | 'deduct'; amount: number; note?: string},
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{ok: boolean; balanceSyp: number; message: string}>(
    `/api/admin/users/${userId}/balance`,
    {
      method: 'POST',
      headers: adminHeaders(adminToken),
      body: JSON.stringify(payload),
    },
    authToken,
  );
}

export function sendAdminUserNotification(
  userId: number,
  payload: {title: string; body: string},
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{ok: boolean; message: string}>(
    `/api/admin/users/${userId}/notify`,
    {
      method: 'POST',
      headers: adminHeaders(adminToken),
      body: JSON.stringify(payload),
    },
    authToken,
  );
}

export function setAdminUserBan(
  userId: number,
  banned: boolean,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{ok: boolean; isBanned: boolean; message: string}>(
    `/api/admin/users/${userId}/ban`,
    {
      method: 'PATCH',
      headers: adminHeaders(adminToken),
      body: JSON.stringify({banned}),
    },
    authToken,
  );
}

export function updateAdminUserPassword(
  userId: number,
  newPassword: string,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{ok: boolean; message: string}>(
    `/api/admin/users/${userId}/password`,
    {
      method: 'PATCH',
      headers: adminHeaders(adminToken),
      body: JSON.stringify({newPassword}),
    },
    authToken,
  );
}

export function updateAdminUserPhone(
  userId: number,
  phone: string,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{ok: boolean; phone: string; message: string}>(
    `/api/admin/users/${userId}/phone`,
    {
      method: 'PATCH',
      headers: adminHeaders(adminToken),
      body: JSON.stringify({phone}),
    },
    authToken,
  );
}

export function updateAdminUserUsername(
  userId: number,
  username: string,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{ok: boolean; username: string; message: string}>(
    `/api/admin/users/${userId}/username`,
    {
      method: 'PATCH',
      headers: adminHeaders(adminToken),
      body: JSON.stringify({username}),
    },
    authToken,
  );
}

export function updateAdminUserEmail(
  userId: number,
  email: string,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{ok: boolean; email: string; message: string}>(
    `/api/admin/users/${userId}/email`,
    {
      method: 'PATCH',
      headers: adminHeaders(adminToken),
      body: JSON.stringify({email}),
    },
    authToken,
  );
}

export function deleteAdminUser(
  userId: number,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{ok: boolean; message: string}>(
    `/api/admin/users/${userId}`,
    {
      method: 'DELETE',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}
