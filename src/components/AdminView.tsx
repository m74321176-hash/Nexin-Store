import {FormEvent, useCallback, useEffect, useMemo, useState} from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  LogOut,
  Moon,
  RefreshCw,
  Search,
  ShieldCheck,
  Sun,
  XCircle,
} from 'lucide-react';
import {
  claimAdminPasscode,
  fetchAdminDeposits,
  fetchAdminStatus,
  loginAdmin,
  logoutAdmin,
  verifyAdminDeposit,
} from '../api';
import type {
  AdminDepositItem,
  AdminDepositsResponse,
  DepositStatus,
  Theme,
} from '../types';

interface AdminViewProps {
  theme: Theme;
  onToggleTheme: () => void;
  onExitAdmin: () => void;
}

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

export function AdminView({theme, onToggleTheme, onExitAdmin}: AdminViewProps) {
  const [statusLoading, setStatusLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);

  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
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

  const [filter, setFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [verifyingId, setVerifyingId] = useState<number | null>(null);
  const [verifyNotice, setVerifyNotice] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  const isDark = theme === 'dark';

  const loadDeposits = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    try {
      const res = await fetchAdminDeposits();
      setDeposits(res.deposits);
      setCounts(res.counts);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر جلب طلبات الإيداع';
      setListError(msg);
      if (msg.includes('تسجيل الدخول')) {
        setAuthenticated(false);
      }
    } finally {
      setListLoading(false);
    }
  }, []);

  const checkStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const res = await fetchAdminStatus();
      setNeedsSetup(res.needsSetup);
      setAuthenticated(res.authenticated);
      if (res.authenticated) {
        await loadDeposits();
      }
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'تعذر التحقق من حالة لوحة التحكم',
      );
    } finally {
      setStatusLoading(false);
    }
  }, [loadDeposits]);

  useEffect(() => {
    void checkStatus();
  }, [checkStatus]);

  async function handleClaimSubmit(event: FormEvent) {
    event.preventDefault();
    if (authBusy) return;
    if (passcode.length < 8) {
      setAuthError('كلمة المرور يجب أن تكون 8 أحرف على الأقل');
      return;
    }
    if (passcode !== confirmPasscode) {
      setAuthError('كلمتا المرور غير متطابقتين');
      return;
    }

    setAuthBusy(true);
    setAuthError(null);
    try {
      await claimAdminPasscode(passcode);
      setPasscode('');
      setConfirmPasscode('');
      setNeedsSetup(false);
      setAuthenticated(true);
      await loadDeposits();
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'تعذر إعداد كلمة مرور لوحة التحكم',
      );
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleLoginSubmit(event: FormEvent) {
    event.preventDefault();
    if (authBusy || !passcode) return;

    setAuthBusy(true);
    setAuthError(null);
    try {
      await loginAdmin(passcode);
      setPasscode('');
      setAuthenticated(true);
      await loadDeposits();
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'كلمة مرور لوحة التحكم غير صحيحة',
      );
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleAdminLogout() {
    await logoutAdmin().catch(() => {});
    setAuthenticated(false);
    setDeposits([]);
    setVerifyNotice(null);
  }

  async function handleVerifyDeposit(depositId: number) {
    if (verifyingId !== null) return;
    setVerifyingId(depositId);
    setVerifyNotice(null);
    try {
      const res = await verifyAdminDeposit(depositId);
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
      await loadDeposits();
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
        ) : !authenticated ? (
          <div className="w-full max-w-md mx-auto flex-1 flex flex-col justify-center">
            <div className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] mb-2">
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                <span>إدارة طلبات الإيداع</span>
              </div>
              <h2 className="text-xl font-semibold text-[#161410] dark:text-[#f6f2e9]">
                {needsSetup
                  ? 'تعيين كلمة مرور لوحة التحكم'
                  : 'تسجيل دخول لوحة التحكم'}
              </h2>
              <p className="mt-1.5 text-xs text-[#655942] dark:text-[#a89f8d]">
                {needsSetup
                  ? 'أنشئ كلمة مرور خاصة بلوحة التحكم للبدء بالتحقق من طلبات الإيداع.'
                  : 'أدخل كلمة مرور لوحة التحكم للوصول إلى طلبات الإيداع والتحقق منها.'}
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
                  htmlFor="admin-passcode"
                  className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c] mb-1.5"
                >
                  كلمة المرور
                </label>
                <input
                  id="admin-passcode"
                  type="password"
                  required
                  minLength={needsSetup ? 8 : 1}
                  dir="ltr"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  className="w-full h-12 px-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                />
              </div>

              {needsSetup && (
                <div>
                  <label
                    htmlFor="admin-passcode-confirm"
                    className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c] mb-1.5"
                  >
                    تأكيد كلمة المرور
                  </label>
                  <input
                    id="admin-passcode-confirm"
                    type="password"
                    required
                    minLength={8}
                    dir="ltr"
                    value={confirmPasscode}
                    onChange={(e) => setConfirmPasscode(e.target.value)}
                    className="w-full h-12 px-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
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
                  {counts.totalApprovedSyp.toLocaleString('en-US')}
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

                <button
                  type="button"
                  disabled={listLoading}
                  onClick={loadDeposits}
                  aria-label="تحديث القائمة"
                  className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs font-medium text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${listLoading ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>تحديث</span>
                </button>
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
                    className="h-14 rounded-lg bg-[#f7f2e6]/70 dark:bg-[#151310] animate-pulse"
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
                              {dep.creditAmountSyp.toLocaleString('en-US')} SYP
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
                              {dep.creditAmountSyp.toLocaleString('en-US')} SYP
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
          </div>
        )}
      </main>
    </div>
  );
}
