import type {
  AccountSummaryResponse,
  AdminApproveDepositResponse,
  AdminBroadcastAudience,
  AdminBroadcastHistoryResponse,
  AdminBroadcastItem,
  AdminDepositsResponse,
  AdminEarningsResponse,
  AdminMaintenanceResponse,
  AdminMerchantAccountResponse,
  AdminNewsTickerResponse,
  AdminOrdersResponse,
  AdminProfitMarginResponse,
  AdminRejectDepositResponse,
  AdminStatusResponse,
  AdminSupportConversationDetail,
  AdminSupportConversationSummary,
  AdminSyncStatusResponse,
  AdminUsersResponse,
  AdminVerifyDepositResponse,
  CreateOrderResponse,
  DepositAuditLogItem,
  DepositIntegrationStatus,
  DepositItem,
  DepositVerificationSettings,
  MaintenanceSettings,
  NewsTickerSettings,
  NotificationPreferences,
  PaymentMethodsResponse,
  ProfitMarginSettings,
  SectionProductsResponse,
  SectionsResponse,
  SupportConversation,
  SupportMessage,
  SyncOrdersResponse,
  UserProfile,
} from './types';

export const COOKIE_SESSION_TOKEN = '__cookie_session__';

export interface AuthSessionResponse {
  token: string;
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
  refreshExpiresIn?: number;
  user: UserProfile;
}

let inMemoryAccessToken: string | null = null;
let inMemoryRefreshToken: string | null = null;
let inFlightRefreshPromise: Promise<boolean> | null = null;

function setClientAuthTokens(
  accessToken?: string | null,
  refreshToken?: string | null,
): void {
  if (typeof accessToken === 'string' && accessToken.trim()) {
    inMemoryAccessToken = accessToken.trim();
  }
  if (typeof refreshToken === 'string' && refreshToken.trim()) {
    inMemoryRefreshToken = refreshToken.trim();
  }
}

export function clearClientAuthTokens(): void {
  inMemoryAccessToken = null;
  inMemoryRefreshToken = null;
}

export function getClientAuthAccessToken(): string | null {
  return inMemoryAccessToken;
}

export function getSupportWebSocketUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws/support`;
}

function shouldAttemptTokenRefresh(url: string, errorMessage?: string): boolean {
  if (
    url.startsWith('/api/auth/login') ||
    url.startsWith('/api/auth/refresh') ||
    url.startsWith('/api/auth/logout') ||
    url.startsWith('/api/notifications/fcm/unregister') ||
    url.startsWith('/api/auth/register/') ||
    url.startsWith('/api/auth/forgot-password') ||
    url.startsWith('/api/auth/reset-password') ||
    (url.startsWith('/api/auth/google/') &&
      !url.includes('intent=link') &&
      !url.startsWith('/api/auth/google/native/link-challenge')) ||
    url.startsWith('/api/admin/login') ||
    url.startsWith('/api/admin/claim') ||
    url.startsWith('/api/admin/logout') ||
    url === '/api/news' ||
    url === '/api/maintenance'
  ) {
    return false;
  }
  if (errorMessage && errorMessage.includes('PIN')) {
    return false;
  }
  return true;
}

export function refreshAuthSession(): Promise<boolean> {
  if (inFlightRefreshPromise) {
    return inFlightRefreshPromise;
  }

  inFlightRefreshPromise = (async () => {
    try {
      const headers = new Headers();
      headers.set('X-Requested-With', 'XMLHttpRequest');
      if (inMemoryRefreshToken) {
        headers.set('Content-Type', 'application/json');
      }

      const response = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: inMemoryRefreshToken
          ? JSON.stringify({refreshToken: inMemoryRefreshToken})
          : undefined,
      });

      const data = (await response.json().catch(() => ({}))) as Partial<
        AuthSessionResponse
      > & {error?: string};

      if (!response.ok) {
        clearClientAuthTokens();
        return false;
      }

      const nextAccess = data.accessToken ?? data.token;
      if (!nextAccess) {
        clearClientAuthTokens();
        return false;
      }

      setClientAuthTokens(nextAccess, data.refreshToken);
      return true;
    } catch {
      return false;
    } finally {
      inFlightRefreshPromise = null;
    }
  })();

  return inFlightRefreshPromise;
}

export class ApiError extends Error {
  status: number;
  maintenance?: boolean;
  code?: string;

  constructor(
    message: string,
    status: number,
    maintenance?: boolean,
    code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.maintenance = maintenance;
    this.code = code;
  }
}

async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  token?: string | null,
  isRetry = false,
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const effectiveToken =
    token !== undefined && token !== null
      ? inMemoryAccessToken || (token !== COOKIE_SESSION_TOKEN ? token : null)
      : url === '/api/auth/me'
        ? inMemoryAccessToken
        : null;

  if (effectiveToken && effectiveToken !== COOKIE_SESSION_TOKEN) {
    headers.set('Authorization', `Bearer ${effectiveToken}`);
  }

  const response = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });

  let parsedData: unknown = null;
  let parsedOk = response.status === 204;
  if (response.status !== 204) {
    try {
      parsedData = await response.json();
      parsedOk = parsedData !== null && typeof parsedData === 'object';
    } catch {
      parsedData = null;
      parsedOk = false;
    }
  }

  const data = (parsedOk && parsedData ? parsedData : {}) as {
    error?: string;
    code?: string;
    maintenance?: boolean;
    maintenanceMessage?: string;
  } & T;

  if (
    response.status === 401 &&
    !isRetry &&
    shouldAttemptTokenRefresh(url, data.error)
  ) {
    const refreshed = await refreshAuthSession();
    if (refreshed) {
      return requestJson<T>(
        url,
        options,
        inMemoryAccessToken ?? COOKIE_SESSION_TOKEN,
        true,
      );
    }
  }

  if (response.status === 503 && data.maintenance && typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('nexin:maintenance', {
        detail: {
          enabled: true,
          message: data.maintenanceMessage || data.error || '',
        },
      }),
    );
  }

  if (!response.ok) {
    throw new ApiError(
      data.error || 'تعذر إتمام الطلب، يرجى المحاولة لاحقاً',
      response.status,
      Boolean(data.maintenance),
      typeof data.code === 'string' ? data.code : undefined,
    );
  }

  if (!parsedOk) {
    throw new ApiError(
      'استجابة غير صالحة من الخادم، يرجى المحاولة لاحقاً',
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

export async function verifyRegisterCode(payload: {email: string; code: string}) {
  const data = await requestJson<AuthSessionResponse>(
    '/api/auth/register/verify',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  setClientAuthTokens(data.accessToken ?? data.token, data.refreshToken);
  return data;
}

export async function loginAccount(payload: {
  identifier: string;
  password: string;
}) {
  const data = await requestJson<AuthSessionResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  setClientAuthTokens(data.accessToken ?? data.token, data.refreshToken);
  return data;
}

export async function logoutAccount(
  token?: string | null,
  fcmToken?: string | null,
) {
  const refreshToken = inMemoryRefreshToken;
  const bodyObj: Record<string, string> = {};
  if (refreshToken) bodyObj.refreshToken = refreshToken;
  if (typeof fcmToken === 'string' && fcmToken.trim()) {
    bodyObj.fcmToken = fcmToken.trim();
  }
  const hasBody = Object.keys(bodyObj).length > 0;
  try {
    return await requestJson<{ok: boolean}>(
      '/api/auth/logout',
      {
        method: 'POST',
        body: hasBody ? JSON.stringify(bodyObj) : undefined,
      },
      token,
    );
  } finally {
    clearClientAuthTokens();
  }
}

export function getGoogleAuthUrl(
  intent: 'login' | 'link' = 'login',
  token?: string | null,
) {
  return requestJson<{url: string}>(
    `/api/auth/google/url?intent=${encodeURIComponent(intent)}`,
    {method: 'GET'},
    intent === 'link' ? token : undefined,
  );
}

export function exchangeNativeGoogleSession(exchangeCode: string) {
  return requestJson<{ok: boolean; user: UserProfile}>(
    '/api/auth/google/native/session',
    {
      method: 'POST',
      body: JSON.stringify({exchangeCode}),
    },
  );
}

export function requestGoogleNativeLinkChallenge(token?: string | null) {
  return requestJson<{linkTicket: string}>(
    '/api/auth/google/native/link-challenge',
    {method: 'POST'},
    token ?? COOKIE_SESSION_TOKEN,
  );
}

export function fetchCurrentSession() {
  return requestJson<{user: UserProfile}>(
    '/api/auth/me',
    {method: 'GET'},
    COOKIE_SESSION_TOKEN,
  );
}

export function completeGoogleUsername(token: string, username: string) {
  return requestJson<{user: UserProfile; message: string}>(
    '/api/account/username',
    {
      method: 'POST',
      body: JSON.stringify({username}),
    },
    token,
  );
}

export function requestPasswordEnableCode(token: string) {
  return requestJson<{message: string}>(
    '/api/account/password/request-enable-code',
    {method: 'POST'},
    token,
  );
}

export function enableAccountPassword(
  token: string,
  newPassword: string,
  code: string,
) {
  return requestJson<{user: UserProfile; message: string}>(
    '/api/account/password/enable',
    {
      method: 'POST',
      body: JSON.stringify({newPassword, code}),
    },
    token,
  );
}

export function requestPasswordChangeCode(token: string) {
  return requestJson<{message: string}>(
    '/api/account/password/request-change-code',
    {method: 'POST'},
    token,
  );
}

export function changeAccountPassword(
  token: string,
  payload:
    | {method: 'current-password'; currentPassword: string; newPassword: string}
    | {method: 'email-code'; code: string; newPassword: string},
) {
  return requestJson<{ok: boolean; message: string}>(
    '/api/account/password/change',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    token,
  );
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

export async function confirmAccountDelete(
  token: string,
  payload: {username: string; code: string},
) {
  const data = await requestJson<{ok: boolean; message: string}>(
    '/api/account/delete/confirm',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    token,
  );
  clearClientAuthTokens();
  return data;
}

export function markNotificationRead(token: string, id: number) {
  return requestJson<{ok: boolean}>(
    `/api/notifications/${id}/read`,
    {method: 'PATCH'},
    token,
  );
}

export function deleteAllNotifications(token: string) {
  return requestJson<{ok: boolean; deletedCount: number}>(
    '/api/notifications',
    {method: 'DELETE'},
    token,
  );
}

export function registerFcmToken(
  payload: {token: string; deviceId?: string; appVersion?: string},
  authToken?: string | null,
) {
  return requestJson<{ok: boolean}>(
    '/api/notifications/fcm/register',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    authToken ?? COOKIE_SESSION_TOKEN,
  );
}

export function unregisterFcmToken(
  payload: {token?: string; deviceId?: string},
  authToken?: string | null,
) {
  return requestJson<{ok: boolean}>(
    '/api/notifications/fcm/unregister',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    authToken,
  );
}

export function fetchNotificationPreferences(authToken: string) {
  return requestJson<{preferences: NotificationPreferences}>(
    '/api/notifications/preferences',
    {method: 'GET'},
    authToken,
  );
}

export function updateNotificationPreferences(
  payload: Omit<NotificationPreferences, 'updatedAt'>,
  authToken: string,
) {
  return requestJson<{
    ok: boolean;
    preferences: NotificationPreferences;
    message: string;
  }>(
    '/api/notifications/preferences',
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    },
    authToken,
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
  return requestJson<{settings: NewsTickerSettings}>(
    '/api/news',
    {
      method: 'GET',
    },
    inMemoryAccessToken,
  );
}

export function fetchPublicMaintenance() {
  return requestJson<{settings: MaintenanceSettings}>('/api/maintenance', {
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
  return requestJson<{deposits: DepositItem[]; balanceSyp?: number}>(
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
  filters?: {
    status?: string;
    currency?: string;
    q?: string;
    dateFrom?: string;
    dateTo?: string;
  },
) {
  const params = new URLSearchParams();
  if (filters?.status && filters.status !== 'all') {
    params.set('status', filters.status);
  }
  if (filters?.currency && filters.currency !== 'ALL') {
    params.set('currency', filters.currency);
  }
  if (filters?.q?.trim()) {
    params.set('q', filters.q.trim());
  }
  if (filters?.dateFrom) {
    params.set('dateFrom', filters.dateFrom);
  }
  if (filters?.dateTo) {
    params.set('dateTo', filters.dateTo);
  }
  const qs = params.toString();
  const url = qs ? `/api/admin/deposits?${qs}` : '/api/admin/deposits';
  return requestJson<AdminDepositsResponse>(
    url,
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

export function approveAdminDeposit(
  depositId: number,
  payload?: {override?: boolean; overrideJustification?: string},
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminApproveDepositResponse>(
    `/api/admin/deposits/${depositId}/approve`,
    {
      method: 'POST',
      headers: adminHeaders(adminToken),
      body: JSON.stringify(payload ?? {}),
    },
    authToken,
  );
}

export function rejectAdminDeposit(
  depositId: number,
  reason: string,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminRejectDepositResponse>(
    `/api/admin/deposits/${depositId}/reject`,
    {
      method: 'POST',
      headers: adminHeaders(adminToken),
      body: JSON.stringify({reason}),
    },
    authToken,
  );
}

export function applyAdminDepositFinancialCorrection(
  depositId: number,
  payload: {
    action: 'reverse_credit_and_reject' | 'reopen_to_pending_review';
    reason: string;
  },
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{deposit: AdminApproveDepositResponse['deposit']; message: string}>(
    `/api/admin/deposits/${depositId}/financial-correction`,
    {
      method: 'POST',
      headers: adminHeaders(adminToken),
      body: JSON.stringify(payload),
    },
    authToken,
  );
}

export function fetchAdminDepositAudit(
  depositId: number,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{logs: DepositAuditLogItem[]}>(
    `/api/admin/deposits/${depositId}/audit`,
    {
      method: 'GET',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function fetchAdminDepositSettings(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{
    settings: DepositVerificationSettings;
    integrationStatus: DepositIntegrationStatus;
  }>(
    '/api/admin/deposit-settings',
    {
      method: 'GET',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function updateAdminDepositSettings(
  payload: Partial<DepositVerificationSettings>,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{settings: DepositVerificationSettings}>(
    '/api/admin/deposit-settings',
    {
      method: 'PUT',
      headers: adminHeaders(adminToken),
      body: JSON.stringify(payload),
    },
    authToken,
  );
}

export function testAdminDepositConnection(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<import('./types').DepositConnectionTestResponse>(
    '/api/admin/deposit-settings/test-connection',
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

export function fetchAdminEarnings(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminEarningsResponse>(
    '/api/admin/earnings',
    {
      method: 'GET',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function withdrawAdminEarnings(
  amount: number,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminEarningsResponse>(
    '/api/admin/earnings/withdraw',
    {
      method: 'POST',
      headers: adminHeaders(adminToken),
      body: JSON.stringify({amount}),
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

export function fetchAdminMaintenance(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminMaintenanceResponse>(
    '/api/admin/maintenance',
    {
      method: 'GET',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function updateAdminMaintenance(
  payload: Pick<MaintenanceSettings, 'enabled' | 'message'>,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminMaintenanceResponse>(
    '/api/admin/maintenance',
    {
      method: 'PUT',
      headers: adminHeaders(adminToken),
      body: JSON.stringify(payload),
    },
    authToken,
  );
}

export function fetchAdminBroadcasts(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<AdminBroadcastHistoryResponse>(
    '/api/admin/broadcasts',
    {
      method: 'GET',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function sendAdminBroadcast(
  payload: {
    title: string;
    body: string;
    audience: AdminBroadcastAudience;
  },
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{
    item: AdminBroadcastItem;
    history: AdminBroadcastItem[];
    message: string;
  }>(
    '/api/admin/broadcasts',
    {
      method: 'POST',
      headers: adminHeaders(adminToken),
      body: JSON.stringify(payload),
    },
    authToken,
  );
}

export function deleteAllAdminNotifications(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{
    ok: boolean;
    deletedCount: number;
    affectedUsers: number;
    clearedBroadcasts: number;
    history: AdminBroadcastItem[];
    message: string;
  }>(
    '/api/admin/notifications',
    {
      method: 'DELETE',
      headers: adminHeaders(adminToken),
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

export function enableAdminUserPassword(
  userId: number,
  newPassword: string,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{ok: boolean; message: string}>(
    `/api/admin/users/${userId}/enable-password`,
    {
      method: 'POST',
      headers: adminHeaders(adminToken),
      body: JSON.stringify({newPassword}),
    },
    authToken,
  );
}

export function unlinkAdminUserGoogle(
  userId: number,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{ok: boolean; message: string}>(
    `/api/admin/users/${userId}/google-link`,
    {
      method: 'DELETE',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function disableAdminUserPassword(
  userId: number,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{ok: boolean; message: string}>(
    `/api/admin/users/${userId}/password-login`,
    {
      method: 'DELETE',
      headers: adminHeaders(adminToken),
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

export function fetchSupportConversation(token: string) {
  return requestJson<{conversation: SupportConversation | null}>(
    '/api/support/conversation',
    {method: 'GET'},
    token,
  );
}

export function ackEndedSupportConversation(
  token: string,
  conversationId: number,
) {
  return requestJson<{ok: boolean}>(
    `/api/support/conversation/${conversationId}/ack-ended`,
    {method: 'POST'},
    token,
  );
}

export function sendSupportMessage(token: string, body: string) {
  return requestJson<{
    conversation: SupportConversation;
    message: SupportMessage;
  }>(
    '/api/support/messages',
    {
      method: 'POST',
      body: JSON.stringify({body}),
    },
    token,
  );
}

export function deleteEndedSupportConversation(
  token: string,
  conversationId: number,
) {
  return requestJson<{ok: boolean; deleted: boolean}>(
    `/api/support/conversation/${conversationId}`,
    {method: 'DELETE'},
    token,
  );
}

export function cleanupEndedSupportConversationKeepalive(
  conversationId: number,
  token?: string | null,
): void {
  if (!Number.isSafeInteger(conversationId) || conversationId <= 0) return;
  try {
    const headers = new Headers();
    headers.set('X-Requested-With', 'XMLHttpRequest');
    const effectiveToken =
      inMemoryAccessToken ||
      (token && token !== COOKIE_SESSION_TOKEN ? token : null);
    if (effectiveToken) {
      headers.set('Authorization', `Bearer ${effectiveToken}`);
    }
    void fetch(`/api/support/conversation/${conversationId}/cleanup-ended`, {
      method: 'POST',
      headers,
      credentials: 'include',
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Ignore teardown errors when leaving page
  }
}

export function fetchAdminSupportConversations(
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{conversations: AdminSupportConversationSummary[]}>(
    '/api/admin/support/conversations',
    {
      method: 'GET',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function fetchAdminSupportConversation(
  conversationId: number,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{conversation: AdminSupportConversationDetail}>(
    `/api/admin/support/conversations/${conversationId}`,
    {
      method: 'GET',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

export function sendAdminSupportMessage(
  conversationId: number,
  body: string,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{
    message: SupportMessage;
    summary: AdminSupportConversationSummary;
  }>(
    `/api/admin/support/conversations/${conversationId}/messages`,
    {
      method: 'POST',
      headers: adminHeaders(adminToken),
      body: JSON.stringify({body}),
    },
    authToken,
  );
}

export function endAdminSupportConversation(
  conversationId: number,
  authToken?: string | null,
  adminToken?: string | null,
) {
  return requestJson<{
    ok: boolean;
    summary: AdminSupportConversationSummary;
  }>(
    `/api/admin/support/conversations/${conversationId}/end`,
    {
      method: 'POST',
      headers: adminHeaders(adminToken),
    },
    authToken,
  );
}

