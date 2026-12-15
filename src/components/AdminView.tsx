import {FormEvent, useCallback, useEffect, useMemo, useState} from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  LogOut,
  Moon,
  Search,
  ShieldCheck,
  Sun,
  XCircle,
} from 'lucide-react';
import {
  claimAdminPin,
  fetchAdminDeposits,
  fetchAdminStatus,
  loginAccount,
  loginAdmin,
  logoutAdmin,
  verifyAdminDeposit,
} from '../api';
import {AdminBroadcastTab} from './AdminBroadcastTab';
import {AdminMaintenanceTab} from './AdminMaintenanceTab';
import {AdminMerchantTab} from './AdminMerchantTab';
import {AdminNewsTab} from './AdminNewsTab';
import {AdminOrdersTab} from './AdminOrdersTab';
import {AdminProfitTab} from './AdminProfitTab';
import {AdminSupportTab} from './AdminSupportTab';
import {AdminSyncTab} from './AdminSyncTab';
import {AdminUsersTab} from './AdminUsersTab';
import {formatSypAmount} from '../format';
import type {
  AdminDepositItem,
  AdminDepositsResponse,
  DepositStatus,
  MaintenanceSettings,
  Theme,
  UserProfile,
} from '../types';

interface AdminViewProps {
  theme: Theme;
  authToken: string | null;
  onToggleTheme: () => void;
  onExitAdmin: () => void;
  onAdminUserAuthenticated?: (token: string, user: UserProfile) => void;
  onMaintenanceChanged?: (settings: MaintenanceSettings) => void;
}

type AdminSectionTab =
  | 'deposits'
  | 'orders'
  | 'users'
  | 'support'
  | 'broadcast'
  | 'maintenance'
  | 'merchant'
  | 'profit'
  | 'news'
  | 'sync';
type StatusFilter = 'all' | 'pending' | 'approved' | 'rejected';

function getStatusInfo(status: DepositStatus) {
  switch (status) {
    case 'approved':
      return {
        label: 'مقبولة ومضافة',
        icon: CheckCircle2,
        textClass: 'text-emerald-700 dark:text-emerald-400',
      };
    case 'unapproved':
      return {
        label: 'مرفوضة',
        icon: XCircle,
        textClass: 'text-red-700 dark:text-red-400',
      };
    case 'error_not_found':
      return {
        label: 'رقم الطلب غير موجود',
        icon: XCircle,
        textClass: 'text-red-700 dark:text-red-400',
      };
    default:
      return {
        label: 'قيد المراجعة',
        icon: Clock,
        textClass: 'text-[#9a6f1a] dark:text-[#d4af37]',
      };
  }
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function AdminView({
  theme,
  authToken,
  onToggleTheme,
  onExitAdmin,
  onAdminUserAuthenticated,
  onMaintenanceChanged,
}: AdminViewProps) {
  const [statusLoading, setStatusLoading] = useState(true);
  const [authorized, setAuthorized] = useState(false);
  const [requiresUserLogin, setRequiresUserLogin] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [adminToken, setAdminToken] = useState<string | null>(null);

  const [adminLoginIdentifier, setAdminLoginIdentifier] = useState('');
  const [adminLoginPassword, setAdminLoginPassword] = useState('');
  const [adminLoginBusy, setAdminLoginBusy] = useState(false);

  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [deposits, setDeposits] = useState<AdminDepositItem[]>([]);
  const [counts, setCounts] = useState<AdminDepositsResponse['counts']>({
    total: 0,
    pending: 0,
    approved: 0,
    rejected: 0,
    totalApprovedSyp: 0,
  });
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [activeSectionTab, setActiveSectionTab] =
    useState<AdminSectionTab>('deposits');
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [verifyingId, setVerifyingId] = useState<number | null>(null);
  const [verifyNotice, setVerifyNotice] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  const isDark = theme === 'dark';

  const handleAdminSessionExpired = useCallback(() => {
    setAuthenticated(false);
  }, []);

  const loadDeposits = useCallback(
    async (overrideAdminToken?: string | null) => {
      setListLoading(true);
      setListError(null);
      const tokenToUse =
        overrideAdminToken !== undefined ? overrideAdminToken : adminToken;
      try {
        const res = await fetchAdminDeposits(authToken, tokenToUse);
        setDeposits(res.deposits);
        setCounts(res.counts);
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'تعذر جلب طلبات الإيداع';
        setListError(msg);
        if (msg.includes('PIN') || msg.includes('جلسة')) {
          setAuthenticated(false);
        }
      } finally {
        setListLoading(false);
      }
    },
    [authToken, adminToken],
  );

  const checkStatus = useCallback(async () => {
    setStatusLoading(true);
    setAuthError(null);
    try {
      const res = await fetchAdminStatus(authToken, adminToken);
      setAuthorized(res.authorized);
      setRequiresUserLogin(Boolean(res.requiresUserLogin));
      setNeedsSetup(res.needsSetup);
      setAuthenticated(res.authenticated);
      if (res.authorized && res.authenticated) {
        await loadDeposits(adminToken);
      }
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'تعذر التحقق من حالة لوحة التحكم',
      );
    } finally {
      setStatusLoading(false);
    }
  }, [authToken, adminToken, loadDeposits]);

  useEffect(() => {
    void checkStatus();
  }, [checkStatus]);

  async function handleClaimSubmit(event: FormEvent) {
    event.preventDefault();
    if (authBusy) return;
    const trimmed = pin.trim();
    if (trimmed.length < 4 || trimmed.length > 32) {
      setAuthError('رمز PIN يجب أن يكون بين 4 و32 محرفاً');
      return;
    }
    if (trimmed !== confirmPin.trim()) {
      setAuthError('رمزا PIN غير متطابقين');
      return;
    }

    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await claimAdminPin(trimmed, authToken);
      const nextAdminToken = res.adminToken ?? null;
      setAdminToken(nextAdminToken);
      setPin('');
      setConfirmPin('');
      setNeedsSetup(false);
      setAuthenticated(true);
      await loadDeposits(nextAdminToken);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'تعذر تعيين رمز PIN للوحة التحكم',
      );
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleLoginSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = pin.trim();
    if (authBusy || !trimmed) return;

    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await loginAdmin(trimmed, authToken);
      const nextAdminToken = res.adminToken ?? null;
      setAdminToken(nextAdminToken);
      setPin('');
      setAuthenticated(true);
      await loadDeposits(nextAdminToken);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'رمز PIN غير صحيح',
      );
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleAdminLogout() {
    await logoutAdmin(authToken, adminToken).catch(() => {});
    setAdminToken(null);
    setAuthenticated(false);
    setDeposits([]);
    setVerifyNotice(null);
  }

  async function handleAdminAccountLogin(event: FormEvent) {
    event.preventDefault();
    if (adminLoginBusy) return;
    const identifier = adminLoginIdentifier.trim();
    if (!identifier || !adminLoginPassword) {
      setAuthError('يرجى إدخال البريد الإلكتروني وكلمة المرور');
      return;
    }

    setAdminLoginBusy(true);
    setAuthError(null);
    try {
      const res = await loginAccount({identifier, password: adminLoginPassword});
      setAdminLoginPassword('');
      onAdminUserAuthenticated?.(res.accessToken ?? res.token, res.user);
      await checkStatus();
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'تعذر تسجيل الدخول حالياً',
      );
    } finally {
      setAdminLoginBusy(false);
    }
  }

  async function handleVerifyDeposit(depositId: number) {
    if (verifyingId !== null) return;
    setVerifyingId(depositId);
    setVerifyNotice(null);
    try {
      const res = await verifyAdminDeposit(depositId, authToken, adminToken);
      setDeposits((prev) =>
        prev.map((item) =>
          item.depositId === depositId ? res.deposit : item,
        ),
      );
      setVerifyNotice({
        type:
          res.upstreamStatus === 'approved'
            ? res.creditedNow
              ? 'success'
              : 'info'
            : res.upstreamStatus === 'pending'
              ? 'info'
              : 'error',
        text: res.message,
      });
      await loadDeposits(adminToken);
    } catch (err) {
      setVerifyNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'تعذر التحقق من طلب الإيداع حالياً',
      });
    } finally {
      setVerifyingId(null);
    }
  }

  const filteredDeposits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return deposits.filter((dep) => {
      if (filter === 'pending' && dep.status !== 'pending') return false;
      if (filter === 'approved' && dep.status !== 'approved') return false;
      if (
        filter === 'rejected' &&
        dep.status !== 'unapproved' &&
        dep.status !== 'error_not_found'
      ) {
        return false;
      }
      if (!q) return true;
      return (
        String(dep.depositId).includes(q) ||
        dep.depositNumber.toLowerCase().includes(q) ||
        dep.txId.toLowerCase().includes(q) ||
        dep.username.toLowerCase().includes(q) ||
        dep.userEmail.toLowerCase().includes(q) ||
        dep.methodName.toLowerCase().includes(q)
      );
    });
  }, [deposits, filter, searchQuery]);

  return (
    <div
      dir="rtl"
      className="min-h-screen flex flex-col bg-[#fcfbf8] dark:bg-[#0a0a09] text-[#161410] dark:text-[#f6f2e9] transition-colors duration-200"
    >
      <header className="sticky top-0 z-30 w-full bg-white/90 dark:bg-[#0f0e0c]/90 backdrop-blur-md border-b border-[#e8dfc8] dark:border-[#d4af37]/20">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-10 h-[58px] sm:h-[64px] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                onExitAdmin();
              }}
              aria-label="العودة للمتجر"
              className="inline-flex items-center gap-2 min-h-[40px] px-2.5 rounded-lg text-xs font-medium text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
              <span>المتجر</span>
            </a>
            <span className="text-[#d6c293] dark:text-[#655942]" aria-hidden="true">
              /
            </span>
            <h1 className="text-sm sm:text-base font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
              لوحة التحكم
            </h1>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {authenticated && (
              <button
                type="button"
                onClick={handleAdminLogout}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-medium text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] transition-colors cursor-pointer whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                <span>خروج</span>
              </button>
            )}

            <button
              type="button"
              role="switch"
              dir="ltr"
              aria-checked={isDark}
              onClick={onToggleTheme}
              aria-label={isDark ? 'التبديل إلى الوضع النهاري' : 'التبديل إلى الوضع الليلي'}
              className="relative inline-flex items-center w-[70px] h-[40px] p-1 rounded-full border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#f4eedf] dark:bg-[#171410] transition-colors duration-200 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
            >
              <span
                aria-hidden="true"
                className={`inline-flex items-center justify-center w-[30px] h-[30px] rounded-full bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] shadow-xs transition-transform duration-200 ${
                  isDark ? 'translate-x-[30px]' : 'translate-x-0'
                }`}
              >
                {isDark ? (
                  <Moon className="w-[15px] h-[15px]" strokeWidth={2.2} />
                ) : (
                  <Sun className="w-[15px] h-[15px]" strokeWidth={2.2} />
                )}
              </span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1280px] flex-1 flex flex-col px-4 sm:px-10 py-8 sm:py-12">
        {statusLoading ? (
          <div className="flex-1 flex items-center justify-center">
            <p className="text-sm text-[#655942] dark:text-[#a89f8d]">
              جارٍ تحميل لوحة التحكم...
            </p>
          </div>
        ) : !authorized ? (
          <div className="w-full max-w-md mx-auto flex-1 flex flex-col justify-center">
            <div className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] mb-2">
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                <span>صلاحية الوصول</span>
              </div>
              <h2 className="text-xl font-semibold text-[#161410] dark:text-[#f6f2e9]">
                {requiresUserLogin
                  ? 'تسجيل دخول الإدارة'
                  : 'الوصول إلى لوحة التحكم مقيّد'}
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-[#655942] dark:text-[#a89f8d]">
                {requiresUserLogin
                  ? 'سجّل الدخول بحساب الإدارة المعيّن (ADMIN_EMAIL) للمتابعة إلى لوحة التحكم.'
                  : 'هذه اللوحة متاحة فقط للحساب الإداري المعيّن في إعدادات البيئة.'}
              </p>
            </div>

            {authError && (
              <div
                role="alert"
                className="mt-5 flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{authError}</span>
              </div>
            )}

            {requiresUserLogin ? (
              <form
                onSubmit={handleAdminAccountLogin}
                className="mt-6 flex flex-col gap-4"
              >
                <div>
                  <label
                    htmlFor="admin-account-email"
                    className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c] mb-1.5"
                  >
                    البريد الإلكتروني للإدارة
                  </label>
                  <input
                    id="admin-account-email"
                    type="text"
                    required
                    dir="ltr"
                    value={adminLoginIdentifier}
                    onChange={(e) => setAdminLoginIdentifier(e.target.value)}
                    placeholder="admin@example.com"
                    className="w-full h-12 px-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="admin-account-password"
                    className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c] mb-1.5"
                  >
                    كلمة المرور
                  </label>
                  <input
                    id="admin-account-password"
                    type="password"
                    required
                    dir="ltr"
                    value={adminLoginPassword}
                    onChange={(e) => setAdminLoginPassword(e.target.value)}
                    className="w-full h-12 px-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={adminLoginBusy}
                  className="w-full h-12 px-4 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-45 cursor-pointer transition-all"
                >
                  {adminLoginBusy ? 'جارٍ الدخول...' : 'دخول الإدارة'}
                </button>
                <button
                  type="button"
                  onClick={onExitAdmin}
                  className="w-full h-10 px-4 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-xs font-medium text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer transition-colors"
                >
                  العودة إلى المتجر
                </button>
              </form>
            ) : (
              <div className="mt-6">
                <button
                  type="button"
                  onClick={onExitAdmin}
                  className="w-full h-12 px-4 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 cursor-pointer transition-all"
                >
                  العودة إلى المتجر
                </button>
              </div>
            )}
          </div>
        ) : !authenticated ? (
          <div className="w-full max-w-md mx-auto flex-1 flex flex-col justify-center">
            <div className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] mb-2">
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                <span>إدارة طلبات الإيداع</span>
              </div>
              <h2 className="text-xl font-semibold text-[#161410] dark:text-[#f6f2e9]">
                {needsSetup
                  ? 'تعيين رمز PIN للوحة التحكم'
                  : 'التحقق برمز PIN'}
              </h2>
              <p className="mt-1.5 text-xs text-[#655942] dark:text-[#a89f8d]">
                {needsSetup
                  ? 'أنشئ رمز PIN خاص بلوحة التحكم لحماية الوصول إلى طلبات الإيداع.'
                  : 'أدخل رمز PIN الخاص بلوحة التحكم للوصول إلى طلبات الإيداع والتحقق منها.'}
              </p>
            </div>

            {authError && (
              <div
                role="alert"
                className="mt-5 flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{authError}</span>
              </div>
            )}

            <form
              onSubmit={needsSetup ? handleClaimSubmit : handleLoginSubmit}
              className="mt-6 flex flex-col gap-4"
            >
              <div>
                <label
                  htmlFor="admin-pin"
                  className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c] mb-1.5"
                >
                  رمز PIN
                </label>
                <input
                  id="admin-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  minLength={needsSetup ? 4 : 1}
                  maxLength={32}
                  dir="ltr"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  className="w-full h-12 px-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm tracking-widest text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                />
              </div>

              {needsSetup && (
                <div>
                  <label
                    htmlFor="admin-pin-confirm"
                    className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c] mb-1.5"
                  >
                    تأكيد رمز PIN
                  </label>
                  <input
                    id="admin-pin-confirm"
                    type="password"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    required
                    minLength={4}
                    maxLength={32}
                    dir="ltr"
                    value={confirmPin}
                    onChange={(e) => setConfirmPin(e.target.value)}
                    className="w-full h-12 px-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm tracking-widest text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={authBusy}
                className="w-full h-12 px-4 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-45 cursor-pointer transition-all"
              >
                {authBusy
                  ? 'جارٍ التحقق...'
                  : needsSetup
                    ? 'حفظ ودخول لوحة التحكم'
                    : 'دخول لوحة التحكم'}
              </button>
            </form>
          </div>
        ) : (
          <div className="flex flex-col gap-7">
            <div
              role="tablist"
              aria-label="أقسام لوحة التحكم"
              className="inline-flex items-center gap-1 self-start max-w-full overflow-x-auto p-1 rounded-xl bg-[#f4eedf] dark:bg-[#171410] border border-[#e3d7b8] dark:border-[#d4af37]/25"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeSectionTab === 'deposits'}
                onClick={() => setActiveSectionTab('deposits')}
                className={`px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeSectionTab === 'deposits'
                    ? 'bg-white dark:bg-[#0f0e0c] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                    : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                }`}
              >
                طلبات الإيداع
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSectionTab === 'orders'}
                onClick={() => setActiveSectionTab('orders')}
                className={`px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeSectionTab === 'orders'
                    ? 'bg-white dark:bg-[#0f0e0c] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                    : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                }`}
              >
                الطلبات
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSectionTab === 'users'}
                onClick={() => setActiveSectionTab('users')}
                className={`px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeSectionTab === 'users'
                    ? 'bg-white dark:bg-[#0f0e0c] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                    : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                }`}
              >
                إدارة المستخدمين
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSectionTab === 'support'}
                onClick={() => setActiveSectionTab('support')}
                className={`px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeSectionTab === 'support'
                    ? 'bg-white dark:bg-[#0f0e0c] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                    : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                }`}
              >
                الدعم المباشر
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSectionTab === 'merchant'}
                onClick={() => setActiveSectionTab('merchant')}
                className={`px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeSectionTab === 'merchant'
                    ? 'bg-white dark:bg-[#0f0e0c] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                    : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                }`}
              >
                حسابي التجاري
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSectionTab === 'profit'}
                onClick={() => setActiveSectionTab('profit')}
                className={`px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeSectionTab === 'profit'
                    ? 'bg-white dark:bg-[#0f0e0c] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                    : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                }`}
              >
                نسبة الربح
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSectionTab === 'news'}
                onClick={() => setActiveSectionTab('news')}
                className={`px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeSectionTab === 'news'
                    ? 'bg-white dark:bg-[#0f0e0c] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                    : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                }`}
              >
                شريط الأخبار
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSectionTab === 'broadcast'}
                onClick={() => setActiveSectionTab('broadcast')}
                className={`px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeSectionTab === 'broadcast'
                    ? 'bg-white dark:bg-[#0f0e0c] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                    : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                }`}
              >
                الإذاعة العامة
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSectionTab === 'maintenance'}
                onClick={() => setActiveSectionTab('maintenance')}
                className={`px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeSectionTab === 'maintenance'
                    ? 'bg-white dark:bg-[#0f0e0c] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                    : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                }`}
              >
                وضع الصيانة
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSectionTab === 'sync'}
                onClick={() => setActiveSectionTab('sync')}
                className={`px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeSectionTab === 'sync'
                    ? 'bg-white dark:bg-[#0f0e0c] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                    : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                }`}
              >
                المزامنة
              </button>
            </div>

            {activeSectionTab === 'users' ? (
              <AdminUsersTab
                authToken={authToken}
                adminToken={adminToken}
                onSessionExpired={handleAdminSessionExpired}
              />
            ) : activeSectionTab === 'support' ? (
              <AdminSupportTab
                authToken={authToken}
                adminToken={adminToken}
                onSessionExpired={handleAdminSessionExpired}
              />
            ) : activeSectionTab === 'broadcast' ? (
              <AdminBroadcastTab
                authToken={authToken}
                adminToken={adminToken}
                onSessionExpired={handleAdminSessionExpired}
              />
            ) : activeSectionTab === 'maintenance' ? (
              <AdminMaintenanceTab
                authToken={authToken}
                adminToken={adminToken}
                onSessionExpired={handleAdminSessionExpired}
                onMaintenanceChanged={onMaintenanceChanged}
              />
            ) : activeSectionTab === 'orders' ? (
              <AdminOrdersTab
                authToken={authToken}
                adminToken={adminToken}
                onSessionExpired={handleAdminSessionExpired}
              />
            ) : activeSectionTab === 'merchant' ? (
              <AdminMerchantTab
                authToken={authToken}
                adminToken={adminToken}
                onSessionExpired={handleAdminSessionExpired}
              />
            ) : activeSectionTab === 'profit' ? (
              <AdminProfitTab
                authToken={authToken}
                adminToken={adminToken}
                onSessionExpired={handleAdminSessionExpired}
              />
            ) : activeSectionTab === 'news' ? (
              <AdminNewsTab
                authToken={authToken}
                adminToken={adminToken}
                onSessionExpired={handleAdminSessionExpired}
              />
            ) : activeSectionTab === 'sync' ? (
              <AdminSyncTab
                authToken={authToken}
                adminToken={adminToken}
                onSessionExpired={handleAdminSessionExpired}
              />
            ) : (
              <>
            <div className="grid grid-cols-2 lg:grid-cols-4 border border-[#e3d7b8] dark:border-[#d4af37]/20 rounded-xl bg-white dark:bg-[#13110e] divide-y lg:divide-y-0 lg:divide-x lg:divide-x-reverse divide-[#efe7d4] dark:divide-[#d4af37]/15">
              <div className="p-4 sm:p-5">
                <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                  إجمالي الطلبات
                </p>
                <p className="mt-1.5 text-2xl font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums">
                  {counts.total.toLocaleString('en-US')}
                </p>
              </div>
              <div className="p-4 sm:p-5">
                <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                  قيد المراجعة
                </p>
                <p className="mt-1.5 text-2xl font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums">
                  {counts.pending.toLocaleString('en-US')}
                </p>
              </div>
              <div className="p-4 sm:p-5">
                <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                  المقبولة والمضافة
                </p>
                <p className="mt-1.5 text-2xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                  {counts.approved.toLocaleString('en-US')}
                </p>
              </div>
              <div className="p-4 sm:p-5">
                <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                  إجمالي المضاف (SYP)
                </p>
                <p
                  dir="ltr"
                  className="mt-1.5 text-2xl font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums text-right"
                >
                  {formatSypAmount(counts.totalApprovedSyp)}
                </p>
              </div>
            </div>

            {verifyNotice && (
              <div
                role="status"
                className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
                  verifyNotice.type === 'success'
                    ? 'border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/90 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                    : verifyNotice.type === 'error'
                      ? 'border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 text-red-800 dark:text-red-200'
                      : 'border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#faf7ef] dark:bg-[#171410] text-[#655942] dark:text-[#e6dcc6]'
                }`}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{verifyNotice.text}</span>
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#f4eedf] dark:bg-[#171410] border border-[#e3d7b8] dark:border-[#d4af37]/20 overflow-x-auto">
                {(
                  [
                    {id: 'all', label: 'الكل'},
                    {id: 'pending', label: 'قيد المراجعة'},
                    {id: 'approved', label: 'مقبولة'},
                    {id: 'rejected', label: 'مرفوضة'},
                  ] as Array<{id: StatusFilter; label: string}>
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setFilter(item.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      filter === item.id
                        ? 'bg-white dark:bg-[#0f0e0c] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                        : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <div className="relative flex-1 sm:w-64">
                  <Search
                    className="w-4 h-4 text-[#9b8f77] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="بحث برقم الطلب أو العملية أو المستخدم..."
                    className="w-full h-10 pr-9 pl-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                </div>
              </div>
            </div>

            {listError && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{listError}</span>
              </div>
            )}

            {listLoading && deposits.length === 0 ? (
              <div className="space-y-3">
                {[0, 1, 2].map((i) => (
                  <div
                    key={i}
                    className="h-14 rounded-lg bg-[#f7f2e6]/70 dark:bg-[#151310]"
                  />
                ))}
              </div>
            ) : filteredDeposits.length === 0 ? (
              <div className="py-12 text-center border border-[#efe7d4] dark:border-[#d4af37]/15 rounded-xl bg-white dark:bg-[#13110e]">
                <p className="text-sm text-[#655942] dark:text-[#a89f8d]">
                  لا توجد طلبات إيداع مطابقة حالياً
                </p>
              </div>
            ) : (
              <div className="border border-[#e3d7b8] dark:border-[#d4af37]/20 rounded-xl bg-white dark:bg-[#13110e] overflow-hidden">
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-right border-collapse">
                    <thead>
                      <tr className="border-b border-[#efe7d4] dark:border-[#d4af37]/15 text-[11px] font-semibold text-[#655942] dark:text-[#a89f8d] bg-[#faf7ef] dark:bg-[#171410]">
                        <th className="py-3 px-4">رقم الطلب</th>
                        <th className="py-3 px-4">المستخدم</th>
                        <th className="py-3 px-4">الطريقة والعملية</th>
                        <th className="py-3 px-4">المبلغ (SYP)</th>
                        <th className="py-3 px-4">الحالة</th>
                        <th className="py-3 px-4">التاريخ</th>
                        <th className="py-3 px-4 text-left">التحقق</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15 text-xs">
                      {filteredDeposits.map((dep) => {
                        const info = getStatusInfo(dep.status);
                        const StatusIcon = info.icon;
                        const isBusy = verifyingId === dep.depositId;
                        return (
                          <tr
                            key={dep.depositId}
                            className="hover:bg-[#fcfaf4] dark:hover:bg-[#171410]/70 transition-colors"
                          >
                            <td
                              dir="ltr"
                              className="py-3.5 px-4 font-mono font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums text-right"
                            >
                              {dep.depositNumber}
                            </td>
                            <td className="py-3.5 px-4">
                              <div className="font-medium text-[#161410] dark:text-[#f6f2e9]">
                                @{dep.username}
                              </div>
                              <div className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                                {dep.userEmail}
                              </div>
                            </td>
                            <td className="py-3.5 px-4">
                              <div className="font-medium text-[#161410] dark:text-[#f6f2e9]">
                                {dep.methodName}
                              </div>
                              <div
                                dir="ltr"
                                className="font-mono text-[11px] text-[#655942] dark:text-[#a89f8d] text-right"
                              >
                                {dep.txId}
                              </div>
                            </td>
                            <td
                              dir="ltr"
                              className="py-3.5 px-4 font-[family-name:var(--font-display)] font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums text-right"
                            >
                              {formatSypAmount(dep.creditAmountSyp)} SYP
                            </td>
                            <td className="py-3.5 px-4">
                              <span
                                className={`inline-flex items-center gap-1.5 font-medium whitespace-nowrap ${info.textClass}`}
                              >
                                <StatusIcon
                                  className="w-3.5 h-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                                <span>{info.label}</span>
                              </span>
                            </td>
                            <td
                              dir="ltr"
                              className="py-3.5 px-4 text-[#655942] dark:text-[#a89f8d] tabular-nums text-right whitespace-nowrap"
                            >
                              {formatDate(dep.createdAt)}
                            </td>
                            <td className="py-3.5 px-4 text-left">
                              {dep.credited ? (
                                <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                                  تمت الإضافة
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={verifyingId !== null}
                                  onClick={() =>
                                    handleVerifyDeposit(dep.depositId)
                                  }
                                  className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 disabled:opacity-45 cursor-pointer whitespace-nowrap transition-all"
                                >
                                  {isBusy ? 'جارٍ التحقق...' : 'تحقق'}
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="md:hidden divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15">
                  {filteredDeposits.map((dep) => {
                    const info = getStatusInfo(dep.status);
                    const StatusIcon = info.icon;
                    const isBusy = verifyingId === dep.depositId;
                    return (
                      <div key={dep.depositId} className="p-4 flex flex-col gap-3">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            dir="ltr"
                            className="font-mono text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums"
                          >
                            {dep.depositNumber}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1.5 text-xs font-medium ${info.textClass}`}
                          >
                            <StatusIcon
                              className="w-3.5 h-3.5 shrink-0"
                              aria-hidden="true"
                            />
                            <span>{info.label}</span>
                          </span>
                        </div>

                        <div className="text-xs text-[#655942] dark:text-[#a89f8d] space-y-1">
                          <div>
                            @{dep.username} · {dep.methodName}
                          </div>
                          <div dir="ltr" className="font-mono text-right">
                            {dep.txId}
                          </div>
                          <div className="flex items-center justify-between pt-1">
                            <span
                              dir="ltr"
                              className="font-[family-name:var(--font-display)] text-sm font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums"
                            >
                              {formatSypAmount(dep.creditAmountSyp)} SYP
                            </span>
                            <span dir="ltr" className="tabular-nums">
                              {formatDate(dep.createdAt)}
                            </span>
                          </div>
                        </div>

                        {dep.credited ? (
                          <div className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                            تمت الإضافة للرصيد
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={verifyingId !== null}
                            onClick={() => handleVerifyDeposit(dep.depositId)}
                            className="w-full h-10 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 disabled:opacity-45 cursor-pointer"
                          >
                            {isBusy ? 'جارٍ التحقق...' : 'تحقق'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
