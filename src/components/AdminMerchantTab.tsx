import {useCallback, useEffect, useState} from 'react';
import {
  AlertCircle,
  BadgeCheck,
  CheckCircle2,
  Mail,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  User as UserIcon,
  Wallet,
  XCircle,
} from 'lucide-react';
import {fetchAdminMerchantAccount} from '../api';
import {formatSypAmount, roundSypAmount} from '../format';
import type {AdminMerchantAccount} from '../types';

interface AdminMerchantTabProps {
  authToken: string | null;
  adminToken: string | null;
  onSessionExpired: () => void;
}

function formatDateTime(iso: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

export function AdminMerchantTab({
  authToken,
  adminToken,
  onSessionExpired,
}: AdminMerchantTabProps) {
  const [account, setAccount] = useState<AdminMerchantAccount | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAccount = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminMerchantAccount(authToken, adminToken);
      setAccount(res.user);
      setFetchedAt(res.fetchedAt);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'تعذر جلب بيانات الحساب التجاري';
      setError(msg);
      if (msg.includes('PIN') || msg.includes('جلسة')) {
        onSessionExpired();
      }
    } finally {
      setLoading(false);
    }
  }, [authToken, adminToken, onSessionExpired]);

  useEffect(() => {
    void loadAccount();
  }, [loadAccount]);

  const avgOrderSpend =
    account && account.totalCompletedOrders > 0
      ? roundSypAmount(account.totalSpending / account.totalCompletedOrders, 10)
      : 0;

  return (
    <div dir="rtl" className="flex flex-col gap-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base sm:text-lg font-semibold text-[#161410] dark:text-[#f6f2e9]">
            حسابي التجاري
          </h2>
          {fetchedAt && (
            <p className="text-xs text-[#655942] dark:text-[#a89f8d] mt-0.5 tabular-nums">
              آخر تحديث:{' '}
              <span dir="ltr" className="font-mono">
                {formatDateTime(fetchedAt)}
              </span>
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={() => void loadAccount()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 h-10 px-4 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs font-medium text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>{loading ? 'جارٍ التحديث...' : 'تحديث'}</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {loading && !account ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="h-24 rounded-xl bg-[#f7f2e6]/70 dark:bg-[#151310] animate-pulse"
              />
            ))}
          </div>
          <div className="h-48 rounded-xl bg-[#f7f2e6]/70 dark:bg-[#151310] animate-pulse" />
        </div>
      ) : account ? (
        <>
          {/* KPI Summary Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 border border-[#e3d7b8] dark:border-[#d4af37]/20 rounded-xl bg-white dark:bg-[#13110e] divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-[#efe7d4] dark:divide-[#d4af37]/15">
            <div className="p-5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                  الرصيد المتاح حالياً
                </p>
                <Wallet
                  className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                  aria-hidden="true"
                />
              </div>
              <p
                dir="ltr"
                className="mt-2 font-[family-name:var(--font-display)] text-2xl font-bold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums text-right"
              >
                {formatSypAmount(account.balance)} SYP
              </p>
            </div>

            <div className="p-5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                  إجمالي الطلبات المكتملة
                </p>
                <ShoppingBag
                  className="w-4 h-4 text-emerald-700 dark:text-emerald-400"
                  aria-hidden="true"
                />
              </div>
              <p className="mt-2 font-[family-name:var(--font-display)] text-2xl font-bold text-[#161410] dark:text-[#f6f2e9] tabular-nums">
                {account.totalCompletedOrders.toLocaleString('en-US')}
              </p>
            </div>

            <div className="p-5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                  مجموع الإنفاق الكلي
                </p>
                <BadgeCheck
                  className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                  aria-hidden="true"
                />
              </div>
              <p
                dir="ltr"
                className="mt-2 font-[family-name:var(--font-display)] text-2xl font-bold text-[#161410] dark:text-[#f6f2e9] tabular-nums text-right"
              >
                {formatSypAmount(account.totalSpending)} SYP
              </p>
            </div>
          </div>

          {/* Account Info & Verification */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-7 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] p-5 sm:p-6 flex flex-col gap-4">
              <div className="flex items-center gap-2 pb-3 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
                <UserIcon
                  className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                  aria-hidden="true"
                />
                <h3 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  بيانات الحساب المرتبط
                </h3>
              </div>

              <dl className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15 text-sm">
                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-xs text-[#655942] dark:text-[#a89f8d]">
                    الاسم
                  </dt>
                  <dd className="font-semibold text-[#161410] dark:text-[#f6f2e9] text-left">
                    {account.name || '—'}
                  </dd>
                </div>

                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-xs text-[#655942] dark:text-[#a89f8d] inline-flex items-center gap-1.5">
                    <Mail className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>البريد الإلكتروني</span>
                  </dt>
                  <dd
                    dir="ltr"
                    className="font-mono text-xs sm:text-sm font-medium text-[#161410] dark:text-[#f6f2e9] break-all"
                  >
                    {account.email || '—'}
                  </dd>
                </div>

                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-xs text-[#655942] dark:text-[#a89f8d]">
                    العملة
                  </dt>
                  <dd className="text-xs sm:text-sm font-medium text-[#161410] dark:text-[#f6f2e9]">
                    الليرة السورية (SYP)
                  </dd>
                </div>

                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-xs text-[#655942] dark:text-[#a89f8d]">
                    متوسط قيمة الطلب المكتمل
                  </dt>
                  <dd
                    dir="ltr"
                    className="font-[family-name:var(--font-display)] text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums"
                  >
                    {account.totalCompletedOrders > 0
                      ? `${formatSypAmount(avgOrderSpend)} SYP`
                      : '—'}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="lg:col-span-5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] p-5 sm:p-6 flex flex-col gap-4">
              <div className="flex items-center gap-2 pb-3 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
                <ShieldCheck
                  className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                  aria-hidden="true"
                />
                <h3 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  حالة التوثيق
                </h3>
              </div>

              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                  <span className="text-xs sm:text-sm font-medium text-[#161410] dark:text-[#f6f2e9]">
                    توثيق البريد الإلكتروني
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium shrink-0 ${
                      account.emailVerified
                        ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-500/30'
                        : 'text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-500/30'
                    }`}
                  >
                    {account.emailVerified ? (
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>{account.emailVerified ? 'موثق' : 'غير موثق'}</span>
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                  <span className="text-xs sm:text-sm font-medium text-[#161410] dark:text-[#f6f2e9]">
                    توثيق الهوية
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium shrink-0 ${
                      account.identityVerified
                        ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-500/30'
                        : 'text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-500/30'
                    }`}
                  >
                    {account.identityVerified ? (
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>
                      {account.identityVerified ? 'موثق' : 'غير موثق'}
                    </span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
