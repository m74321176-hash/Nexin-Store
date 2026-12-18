import {useCallback, useEffect, useState} from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  XCircle,
} from 'lucide-react';
import {fetchUserDeposits} from '../api';
import {formatSypAmount} from '../format';
import type {DepositItem, DepositStatus} from '../types';

interface DepositHistoryViewProps {
  authToken: string;
  onBack: () => void;
  onGoToDeposit?: () => void;
  onBalanceSynced?: (balanceSyp: number) => void;
}

function getStatusDisplay(status: DepositStatus) {
  switch (status) {
    case 'approved':
      return {
        label: 'مقبول ومضاف',
        icon: CheckCircle2,
        textClass: 'text-emerald-700 dark:text-emerald-400',
      };
    case 'verified':
    case 'awaiting_admin_approval':
      return {
        label: 'بانتظار اعتماد الإدارة',
        icon: Clock,
        textClass: 'text-sky-700 dark:text-sky-400',
      };
    case 'processing':
      return {
        label: 'قيد المعالجة',
        icon: Clock,
        textClass: 'text-[#9a6f1a] dark:text-[#d4af37]',
      };
    case 'awaiting_verification':
      return {
        label: 'بانتظار التحقق',
        icon: Clock,
        textClass: 'text-amber-700 dark:text-amber-400',
      };
    case 'verification_failed':
      return {
        label: 'تعذر التحقق التلقائي',
        icon: AlertCircle,
        textClass: 'text-amber-700 dark:text-amber-400',
      };
    case 'rejected':
    case 'unapproved':
      return {
        label: 'مرفوض',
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

function formatArabicDateTime(iso: string): string {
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

export function DepositHistoryView({
  authToken,
  onBack,
  onGoToDeposit,
  onBalanceSynced,
}: DepositHistoryViewProps) {
  const [deposits, setDeposits] = useState<DepositItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDeposits = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await fetchUserDeposits(authToken);
        setDeposits(res.deposits);
        if (
          typeof res.balanceSyp === 'number' &&
          Number.isFinite(res.balanceSyp)
        ) {
          onBalanceSynced?.(res.balanceSyp);
        }
      } catch (err) {
        if (!silent) {
          setError(
            err instanceof Error ? err.message : 'تعذر جلب سجل الإيداعات',
          );
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [authToken, onBalanceSynced],
  );

  useEffect(() => {
    void loadDeposits(false);
  }, [loadDeposits]);

  const hasOpenDeposits = deposits.some(
    (d) =>
      !d.credited &&
      (d.status === 'pending' ||
        d.status === 'processing' ||
        d.status === 'awaiting_verification'),
  );

  useEffect(() => {
    if (!hasOpenDeposits) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadDeposits(true);
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [hasOpenDeposits, loadDeposits]);

  return (
    <section
      dir="rtl"
      aria-label="سجل الإيداع"
      className="relative w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-8 sm:py-12"
    >
      <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col">
        <div className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex items-center justify-between gap-4">
          <div className="flex items-baseline gap-3 min-w-0">
            <h1 className="text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
              سجل الإيداع
            </h1>
            {!loading && !error && (
              <span className="text-xs font-medium text-[#655942] dark:text-[#a89f8d] tabular-nums whitespace-nowrap">
                {deposits.length.toLocaleString('en-US')} طلب
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-2 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-medium text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] transition-colors cursor-pointer whitespace-nowrap"
            >
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              <span>رجوع</span>
            </button>
          </div>
        </div>

        {loading && deposits.length === 0 ? (
          <div className="pt-5 space-y-3">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="h-16 rounded-xl bg-[#f7f2e6]/70 dark:bg-[#151310]"
              />
            ))}
          </div>
        ) : error && deposits.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center py-12 text-center gap-4">
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200 max-w-md"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadDeposits(false)}
              className="min-h-[40px] px-4 py-2 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 transition-all cursor-pointer whitespace-nowrap"
            >
              إعادة المحاولة
            </button>
          </div>
        ) : deposits.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center py-12 gap-4 text-center">
            <p className="text-sm text-[#655942] dark:text-[#a89f8d]">
              لا توجد طلبات إيداع مسجلة بعد
            </p>
            {onGoToDeposit && (
              <button
                type="button"
                onClick={onGoToDeposit}
                className="min-h-[40px] px-5 py-2 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 transition-all cursor-pointer whitespace-nowrap"
              >
                إجراء إيداع جديد
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15">
            {deposits.map((dep) => {
              const statusInfo = getStatusDisplay(dep.status);
              const StatusIcon = statusInfo.icon;
              const addedAmt = dep.addedBalance ?? dep.creditAmountSyp;
              const addedCur = dep.addedCurrency ?? 'SYP';
              const origAmt = dep.originalAmount ?? dep.amount;
              const origCur = dep.originalCurrency ?? dep.currency;
              return (
                <div
                  key={dep.depositId}
                  className="py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
                >
                  <div className="flex flex-col gap-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span
                        dir="ltr"
                        className="font-mono font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums"
                      >
                        {dep.localOrderNumber || dep.depositNumber}
                      </span>
                      {dep.localOrderNumber && (
                        <span
                          dir="ltr"
                          className="font-mono text-xs text-[#655942] dark:text-[#a89f8d] tabular-nums"
                        >
                          ({dep.depositNumber})
                        </span>
                      )}
                      <span
                        aria-hidden="true"
                        className="text-[#cbb57e] dark:text-[#655942]"
                      >
                        ·
                      </span>
                      <span className="font-medium text-[#161410] dark:text-[#f6f2e9] truncate">
                        {dep.methodName}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#655942] dark:text-[#a89f8d] tabular-nums">
                      <span dir="ltr" className="font-mono">
                        {dep.txId}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span dir="ltr">{formatArabicDateTime(dep.createdAt)}</span>
                      {origCur !== addedCur && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span dir="ltr">
                            {origAmt.toLocaleString('en-US', {maximumFractionDigits: 4})}{' '}
                            {origCur}
                          </span>
                        </>
                      )}
                    </div>
                    {dep.status === 'rejected' && dep.rejectionReason && (
                      <p className="text-[11px] text-red-700 dark:text-red-400 mt-0.5">
                        السبب: {dep.rejectionReason}
                      </p>
                    )}
                  </div>

                  <div className="flex sm:flex-col sm:items-end justify-between gap-1 shrink-0">
                    <span
                      dir="ltr"
                      className="font-[family-name:var(--font-display)] text-sm font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums"
                    >
                      {addedCur === 'SYP'
                        ? `${formatSypAmount(addedAmt)} SYP`
                        : `${addedAmt.toLocaleString('en-US', {maximumFractionDigits: 4})} ${addedCur}`}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs font-medium ${statusInfo.textClass}`}
                    >
                      <StatusIcon
                        className="w-3.5 h-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span>{statusInfo.label}</span>
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
