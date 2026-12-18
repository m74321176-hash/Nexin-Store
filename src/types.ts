export type Theme = 'light' | 'dark';
export type BottomTab =
  | 'home'
  | 'account'
  | 'orders'
  | 'deposit'
  | 'deposit-history'
  | 'support-chat'
  | 'notifications'
  | 'notification-preferences'
  | 'account-security';
export type AuthMode = 'login' | 'signup' | 'forgot-password';

export interface UserProfile {
  id: number;
  username: string;
  email: string;
  phone?: string;
  balanceSyp: number;
  isAdmin?: boolean;
  hasGoogle?: boolean;
  hasPassword?: boolean;
  googleEmail?: string | null;
  authProvider?: 'email' | 'google' | 'both';
  usernameRequired?: boolean;
  createdAt: string;
}

export interface TransactionItem {
  id: number;
  amountSyp: number;
  type: string;
  note: string;
  createdAt: string;
}

export interface OrderItem {
  id: number;
  orderNumber: string;
  title: string;
  serviceName: string;
  packageName: string;
  productId: number | null;
  sectionId: string;
  qty: number;
  amountSyp: number;
  status: 'processing' | 'completed' | 'rejected' | string;
  refunded?: boolean;
  digitalCode: string | null;
  dynamicFields: Record<string, string>;
  createdAt: string;
}

export interface CreateOrderResponse {
  message: string;
  order: OrderItem;
  balanceSyp: number;
}

export interface SyncOrdersResponse {
  checkedCount: number;
  updatedCount: number;
  refundedCount?: number;
  balanceSyp: number;
  orders: OrderItem[];
}

export interface NotificationItem {
  id: number;
  type?: string;
  title: string;
  body: string;
  isRead: boolean;
  createdAt: string;
}

export interface NotificationPreferences {
  depositSuccess: boolean;
  depositFailed: boolean;
  orderCompleted: boolean;
  orderRejected: boolean;
  publicBroadcast: boolean;
  privateAlert: boolean;
  lowBalance: boolean;
  lowBalanceThresholdSyp: number;
  updatedAt?: string | null;
}

export interface AccountSummaryResponse {
  user: UserProfile;
  transactions: TransactionItem[];
  orders: OrderItem[];
  notifications: NotificationItem[];
}

export interface StoreSection {
  id: string;
  name: string;
  title: string;
  order: number;
  status: string;
  productsCount: number;
  availableProductsCount: number;
  unavailableProductsCount: number;
  groupsCount: number;
}

export interface SectionsResponse {
  error: boolean;
  count: number;
  catalogRevision?: number;
  updatedAt?: string;
  sections: StoreSection[];
}

export interface ProductDynamicField {
  name: string;
  label: string;
  placeholder?: string;
  required: boolean;
  type?: string;
}

export interface ProductPackageItem {
  id: number;
  gameId: number | null;
  sectionId: string;
  sectionName: string;
  gameName: string;
  name: string;
  price: number;
  available: boolean;
  availability: string;
  availabilityLabel: string;
  isActive: number;
  isAmount: boolean;
  minQty: number;
  maxQty: number;
  imageUrl: string;
  chargingMethod: string;
  dynamicFields: ProductDynamicField[];
}

export interface ProductGroup {
  groupId: string;
  gameId: number | null;
  sectionId: string;
  sectionName: string;
  name: string;
  imageUrl: string;
  chargingMethod: string;
  dynamicFields: ProductDynamicField[];
  packagesCount: number;
  availablePackagesCount: number;
  unavailablePackagesCount: number;
  minPrice: number;
  packages: ProductPackageItem[];
}

export interface SectionProductsResponse {
  error: boolean;
  catalogRevision?: number;
  updatedAt?: string;
  section: StoreSection;
  count: number;
  availableCount: number;
  unavailableCount: number;
  products: ProductPackageItem[];
  groupedProducts: ProductGroup[];
}

export interface PaymentMethodField {
  name: string;
  label: string;
  labelEn?: string;
  type: 'number' | 'string' | string;
  required: boolean;
  currency?: string;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
}

export interface PaymentMethod {
  id: string;
  name: string;
  nameAr: string;
  currency: string;
  icon: string;
  minAmount: number;
  maxAmount: number;
  feesEnabled: boolean;
  feePercent: number;
  rate: number | null;
  paymentAddress: string;
  detailsText: string;
  depositFields: PaymentMethodField[];
}

export interface PaymentMethodsResponse {
  error: boolean;
  count: number;
  paymentMethods: PaymentMethod[];
  usdExchangeRate?: number | null;
}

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

export type DepositStatus =
  | DepositLifecycleStatus
  | 'unapproved'
  | 'error_not_found'
  | string;

export type DepositWebhookStatus =
  | 'not_received'
  | 'received_approved'
  | 'received_rejected'
  | 'received_pending'
  | 'invalid_signature'
  | 'amount_mismatch'
  | 'conflict'
  | string;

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
  | 'conflict'
  | string;

export type DepositExternalStatus =
  | 'pending'
  | 'processing'
  | 'verified'
  | 'rejected'
  | 'failed'
  | 'conflict'
  | string;

export type DepositAdminReviewStatus =
  | 'not_required'
  | 'pending_review'
  | 'approved'
  | 'rejected'
  | 'override_approved'
  | string;

export type DepositFinancialStatus =
  | 'uncredited'
  | 'credited'
  | 'rejected_no_credit'
  | string;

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

export interface DepositIntegrationStatus {
  scApiConfigured: boolean;
  webhookSecretConfigured: boolean;
  scApiBaseUrl?: string;
  webhookPath?: string;
  webhookAliasPath?: string;
  productionWebhookUrl?: string;
  productionWebhookAliasUrl?: string;
}

export interface DepositConnectionTestResponse {
  checkedAt: string;
  webhookUrl: string;
  webhookAliasUrl: string;
  scApiConfigured: boolean;
  webhookSecretConfigured: boolean;
  scApiCheck: {
    ok: boolean;
    statusCode: number | null;
    message: string;
    merchantEmail?: string | null;
  };
  localWebhookCheck: {
    ok: boolean;
    statusCode: number | null;
    outcome: string;
    message: string;
  };
  productionWebhookCheck: {
    reachable: boolean;
    routeDeployed: boolean;
    statusCode: number | null;
    message: string;
  };
}

export interface DepositAuditLogItem {
  id: number;
  depositLocalId: number | null;
  depositId: number | null;
  eventType: string;
  actorType: 'user' | 'webhook' | 'scheduler' | 'admin' | 'system' | string;
  actorId: number | null;
  actorEmail: string | null;
  summary: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface DepositItem {
  id: number;
  localOrderNumber?: string;
  depositId: number;
  depositNumber: string;
  methodId: string;
  methodName: string;
  currency: string;
  amount: number;
  originalAmount?: number;
  originalCurrency?: string;
  creditAmountSyp: number;
  addedBalance?: number;
  addedCurrency?: string;
  appliedExchangeRate?: number | null;
  feesEnabled: boolean;
  feePercent: number;
  rate: number | null;
  netAmount: number;
  txId: string;
  status: DepositStatus;
  statusMessage: string;
  webhookStatus?: DepositWebhookStatus;
  webhookReceivedAt?: string | null;
  webhookEventId?: string | null;
  apiVerificationStatus?: DepositApiVerificationStatus;
  apiVerifiedAt?: string | null;
  apiLastError?: string;
  externalStatus?: DepositExternalStatus;
  adminReviewStatus?: DepositAdminReviewStatus;
  financialStatus?: DepositFinancialStatus;
  verificationAttempts?: number;
  nextRetryAt?: string | null;
  webhookDeadlineAt?: string | null;
  needsAttention?: boolean;
  conflictReason?: string;
  reviewedByUserId?: number | null;
  reviewedByEmail?: string | null;
  reviewedAt?: string | null;
  rejectionReason?: string;
  overrideJustification?: string;
  isAdminOverride?: boolean;
  credited: boolean;
  creditedAt: string | null;
  lastCheckedAt: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface AdminDepositItem extends DepositItem {
  userId: number;
  username: string;
  userEmail: string;
  userBalanceSyp: number;
}

export interface AdminStatusResponse {
  authorized: boolean;
  requiresUserLogin?: boolean;
  adminConfigured?: boolean;
  needsSetup: boolean;
  authenticated: boolean;
}

export interface AdminDepositsResponse {
  deposits: AdminDepositItem[];
  counts: {
    total: number;
    pending: number;
    awaitingVerification?: number;
    awaitingAdminApproval?: number;
    verificationFailed?: number;
    needsAttention?: number;
    approved: number;
    rejected: number;
    totalApprovedSyp: number;
  };
  settings?: DepositVerificationSettings;
  integrationStatus?: DepositIntegrationStatus;
}

export interface AdminVerifyDepositResponse {
  deposit: AdminDepositItem;
  upstreamStatus: DepositStatus;
  message: string;
  creditedNow: boolean;
  alreadyCredited: boolean;
  verificationSucceeded?: boolean;
}

export interface AdminApproveDepositResponse {
  deposit: AdminDepositItem;
  message: string;
  creditedNow: boolean;
  alreadyCredited: boolean;
  wasOverride: boolean;
}

export interface AdminRejectDepositResponse {
  deposit: AdminDepositItem;
  message: string;
}

export interface AdminUserItem {
  id: number;
  username: string;
  email: string;
  phone: string;
  balanceSyp: number;
  isBanned: boolean;
  bannedAt: string | null;
  isAdmin: boolean;
  hasGoogle: boolean;
  hasPassword: boolean;
  googleEmail: string | null;
  authProvider: 'email' | 'google' | 'both';
  usernameRequired: boolean;
  depositsCount: number;
  approvedDepositsSyp: number;
  ordersCount: number;
  createdAt: string;
}

export interface AdminUsersResponse {
  users: AdminUserItem[];
  counts: {
    total: number;
    active: number;
    banned: number;
    totalBalanceSyp: number;
  };
}

export interface AdminOrderItem {
  id: number;
  nsOrderNumber: string;
  scOrderNumber: string;
  title: string;
  serviceName: string;
  packageName: string;
  productId: number | null;
  sectionId: string;
  qty: number;
  amountSyp: number;
  status: 'processing' | 'completed' | 'rejected' | string;
  digitalCode: string | null;
  dynamicFields: Record<string, string>;
  refunded: boolean;
  createdAt: string;
  updatedAt: string;
  userId: number;
  username: string;
  userEmail: string;
  userPhone: string;
  userBalanceSyp: number;
  userIsBanned: boolean;
  userCreatedAt: string;
}

export interface AdminOrdersResponse {
  orders: AdminOrderItem[];
  query: string;
  isSearch: boolean;
}

export interface AdminMerchantAccount {
  name: string;
  email: string;
  balance: number;
  emailVerified: boolean;
  identityVerified: boolean;
  totalCompletedOrders: number;
  totalSpending: number;
}

export interface AdminMerchantAccountResponse {
  error: boolean;
  user: AdminMerchantAccount;
  fetchedAt: string;
}

export interface AdminSyncCounts {
  sections: number;
  products: number;
  packages: number;
  paymentMethods: number;
  failedSections: number;
}

export interface AdminSyncState {
  lastSyncAt: string | null;
  lastStatus: 'idle' | 'success' | 'partial' | 'error';
  lastError: string | null;
  lastReason: 'startup' | 'scheduled' | 'manual' | null;
  durationMs: number | null;
  counts: AdminSyncCounts;
}

export interface AdminSyncStatusResponse {
  intervalMinutes: number;
  syncInProgress: boolean;
  nextSyncAt: string | null;
  state: AdminSyncState;
  message?: string;
}

export type ProfitMarginMode = 'fixed' | 'tiered';

export interface ProfitMarginTier {
  id: string;
  minPrice: number;
  maxPrice: number | null;
  percent: number;
}

export interface ProfitMarginSettings {
  mode: ProfitMarginMode;
  fixedPercent: number;
  tiers: ProfitMarginTier[];
  updatedAt?: string | null;
}

export interface AdminProfitMarginResponse {
  settings: ProfitMarginSettings;
  message?: string;
}

export interface NewsTickerItem {
  id: string;
  text: string;
  isActive: boolean;
}

export interface NewsTickerSettings {
  enabled: boolean;
  speedPxPerSec: number;
  items: NewsTickerItem[];
  updatedAt?: string | null;
}

export interface AdminNewsTickerResponse {
  settings: NewsTickerSettings;
  message?: string;
}

export type SupportConversationStatus = 'active' | 'ended';

export interface SupportMessage {
  id: number;
  conversationId: number;
  senderRole: 'user' | 'admin';
  body: string;
  createdAt: string;
}

export interface SupportConversation {
  id: number;
  userId: number;
  status: SupportConversationStatus;
  endedAt: string | null;
  endedSeenAt: string | null;
  lastMessageAt: string;
  createdAt: string;
  updatedAt: string;
  messages: SupportMessage[];
}

export interface AdminSupportConversationSummary {
  id: number;
  userId: number;
  username: string;
  userEmail: string;
  status: SupportConversationStatus;
  endedAt: string | null;
  endedSeenAt: string | null;
  lastMessageAt: string;
  createdAt: string;
  updatedAt: string;
  lastMessageBody: string;
  lastMessageSenderRole: 'user' | 'admin' | null;
  messagesCount: number;
}

export interface AdminSupportConversationDetail
  extends AdminSupportConversationSummary {
  messages: SupportMessage[];
}

export interface MaintenanceSettings {
  enabled: boolean;
  message: string;
  updatedAt?: string | null;
}

export interface AdminMaintenanceResponse {
  settings: MaintenanceSettings;
  message?: string;
}

export type AdminBroadcastAudience = 'active' | 'all';

export interface AdminBroadcastItem {
  id: string;
  title: string;
  body: string;
  audience: AdminBroadcastAudience;
  recipientsCount: number;
  createdAt: string;
}

export interface AdminBroadcastHistoryResponse {
  history: AdminBroadcastItem[];
}

export interface NativeGoogleAuthResultPayload {
  success: boolean;
  intent: 'login' | 'link';
  exchangeCode?: string;
  error?: string;
  stage?: string;
  errorCode?: string;
  cancelled?: boolean;
}

export interface NativeFcmTokenPayload {
  token: string;
  deviceId: string;
  appVersion?: string;
}

export interface NativeNotificationTapPayload {
  route?: string;
  type?: string;
  notificationId?: number;
}

export interface NexinAndroidBridge {
  isOfficialApp?: () => boolean;
  flushCookies?: () => void;
  requestGoogleSignIn?: (intent: 'login' | 'link', linkTicket: string) => void;
  syncAuthState?: (
    isAuthenticated: boolean,
    userId: number,
    usernameRequired: boolean,
  ) => void;
  getFcmTokenInfo?: () => string;
  hasNotificationPermission?: () => boolean;
  requestNotificationPermission?: () => void;
  consumePendingNotificationTap?: () => string;
}

declare global {
  interface Window {
    NexinAndroid?: NexinAndroidBridge;
    __nexinOnGoogleAuthResult?: (payload: NativeGoogleAuthResultPayload) => void;
    __nexinOnFcmToken?: (payload: NativeFcmTokenPayload) => void;
    __nexinOnNotificationTap?: (payload: NativeNotificationTapPayload) => void;
    __nexinOnNotificationPermissionResult?: (granted: boolean) => void;
  }
}



