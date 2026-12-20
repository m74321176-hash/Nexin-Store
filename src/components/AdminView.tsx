import {FormEvent, useCallback, useEffect, useState} from 'react';
import {
  AlertCircle,
  ArrowRight,
  LogOut,
  Moon,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import {
  ApiError,
  claimAdminPin,
  fetchAdminStatus,
  loginAdmin,
  logoutAdmin,
} from '../api';
import {AdminBroadcastTab} from './AdminBroadcastTab';
import {AdminDepositsTab} from './AdminDepositsTab';
import {AdminMaintenanceTab} from './AdminMaintenanceTab';
import {AdminMerchantTab} from './AdminMerchantTab';
import {AdminNewsTab} from './AdminNewsTab';
import {AdminOrdersTab} from './AdminOrdersTab';
import {AdminProfitTab} from './AdminProfitTab';
import {AdminSupportTab} from './AdminSupportTab';
import {AdminEarningsTab} from './AdminEarningsTab';
import {AdminSyncTab} from './AdminSyncTab';
import {AdminUsersTab} from './AdminUsersTab';
import type {MaintenanceSettings, Theme} from '../types';

interface AdminViewProps {
  theme: Theme;
  authToken: string | null;
  maintenanceEnabled?: boolean;
  onToggleTheme: () => void;
  onExitAdmin: () => void;
  onUnauthorized?: () => void;
  onMaintenanceChanged?: (settings: MaintenanceSettings) => void;
  onAllNotificationsCleared?: () => void;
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
  | 'earnings'
  | 'news'
  | 'sync';

export function AdminView({
  theme,
  authToken,
  maintenanceEnabled = false,
  onToggleTheme,
  onExitAdmin,
  onUnauthorized,
  onMaintenanceChanged,
  onAllNotificationsCleared,
}: AdminViewProps) {
  const [statusLoading, setStatusLoading] = useState(true);
  const [authorized, setAuthorized] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [adminToken, setAdminToken] = useState<string | null>(null);

  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeSectionTab, setActiveSectionTab] =
    useState<AdminSectionTab>('deposits');

  const isDark = theme === 'dark';

  const handleAdminSessionExpired = useCallback(() => {
    setAuthenticated(false);
  }, []);

  const checkStatus = useCallback(async () => {
    setStatusLoading(true);
    setAuthError(null);
    try {
      const res = await fetchAdminStatus(authToken, adminToken);
      if (!res.authorized) {
        onUnauthorized?.();
        onExitAdmin();
        return;
      }
      setAuthorized(true);
      setNeedsSetup(res.needsSetup);
      setAuthenticated(res.authenticated);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        onUnauthorized?.();
        onExitAdmin();
        return;
      }
      setAuthError(
        err instanceof Error ? err.message : 'تعذر التحقق من حالة لوحة التحكم',
      );
    } finally {
      setStatusLoading(false);
    }
  }, [authToken, adminToken, onExitAdmin, onUnauthorized]);

  useEffect(() => {
    void checkStatus();
  }, [checkStatus]);

  async function handleClaimSubmit(event: FormEvent) {
    event.preventDefault();
    if (authBusy) return;
    const trimmed = pin.trim();
    if (trimmed.length < 6 || trimmed.length > 32) {
      setAuthError('رمز PIN يجب أن يكون بين 6 و32 محرفاً');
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
  }

  return (
    <div
      dir="rtl"
      className="min-h-screen flex flex-col bg-[#fcfbf8] dark:bg-[#0a0a09] text-[#161410] dark:text-[#f6f2e9] transition-colors duration-200"
    >
      <header className="sticky top-0 z-30 w-full bg-white/90 dark:bg-[#0f0e0c]/90 backdrop-blur-md border-b border-[#e8dfc8] dark:border-[#d4af37]/20">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-10 h-[58px] sm:h-[64px] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onExitAdmin}
              aria-label="العودة للمتجر"
              className="inline-flex items-center gap-2 min-h-[40px] px-2.5 rounded-lg text-xs font-medium text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
              <span>المتجر</span>
            </button>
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
        {maintenanceEnabled && (
          <div
            dir="rtl"
            role="status"
            className="w-full border-t border-amber-300/80 dark:border-amber-500/35 bg-amber-50/95 dark:bg-amber-950/45 text-amber-900 dark:text-amber-200"
          >
            <div className="mx-auto max-w-[1280px] px-4 sm:px-10 py-1.5 text-[11px] sm:text-xs font-medium">
              الموقع في حالة الصيانة حالياً — مغلق للمستخدمين ومتاح للأدمن فقط
            </div>
          </div>
        )}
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
                تعذر التحقق من صلاحية الوصول
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-[#655942] dark:text-[#a89f8d]">
                تحقق من الاتصال ثم أعد المحاولة أو عد إلى المتجر.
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

            <div className="mt-6 flex flex-col gap-3">
              <button
                type="button"
                onClick={() => void checkStatus()}
                className="w-full h-12 px-4 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 cursor-pointer transition-all"
              >
                إعادة المحاولة
              </button>
              <button
                type="button"
                onClick={onExitAdmin}
                className="w-full h-10 px-4 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-xs font-medium text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer transition-colors"
              >
                العودة إلى المتجر
              </button>
            </div>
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
                  minLength={needsSetup ? 6 : 1}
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
                    minLength={6}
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
                aria-selected={activeSectionTab === 'earnings'}
                onClick={() => setActiveSectionTab('earnings')}
                className={`px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeSectionTab === 'earnings'
                    ? 'bg-white dark:bg-[#0f0e0c] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                    : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                }`}
              >
                الأرباح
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
                الإذاعة والإشعارات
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
                onAllNotificationsCleared={onAllNotificationsCleared}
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
            ) : activeSectionTab === 'earnings' ? (
              <AdminEarningsTab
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
              <AdminDepositsTab
                authToken={authToken}
                adminToken={adminToken}
                onSessionExpired={handleAdminSessionExpired}
              />
            )}
          </div>
        )}
      </main>
    </div>
  );
}
