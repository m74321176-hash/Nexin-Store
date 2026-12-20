import {FormEvent, useCallback, useEffect, useRef, useState} from 'react';
import {
  AlertCircle,
  ArrowDownToLine,
  CheckCircle2,
  RefreshCw,
} from 'lucide-react';
import {fetchAdminEarnings, withdrawAdminEarnings} from '../api';
import {formatSypAmount, roundSypAmount} from '../format';
import type {AdminEarningsResponse} from '../types';

interface AdminEarningsTabProps {
  authToken: string | null;
  adminToken: string | null;
  onSessionExpired: () => void;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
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

export function AdminEarningsTab({
  authToken,
  adminToken,
  onSessionExpired,
}: AdminEarningsTabProps) {
  const [data, setData] = useState<AdminEarningsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showWithdrawForm, setShowWithdrawForm] = useState(false);
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const onSessionExpiredRef = useRef(onSessionExpired);
  onSessionExpiredRef.current = onSessionExpired;

  const loadEarnings = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setNotice(null);
      try {
        const res = await fetchAdminEarnings(authToken, adminToken);
        setData(res);
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'تعذر جلب بيانات الأرباح';
        setNotice({type: 'error', text: msg});
        if (msg.includes('PIN') || msg.includes('جلسة')) {
          onSessionExpiredRef.current();
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [adminToken, authToken],
  );

  useEffect(() => {
    void loadEarnings(false);
  }, [loadEarnings]);

  async function handleWithdrawSubmit(event: FormEvent) {
    event.preventDefault();
    if (withdrawing) return;

    const normalized = withdrawAmount.trim().replace(/,/g, '');
    const parsed = Number(normalized);
    const amountSyp = roundSypAmount(parsed, 10);
    const available = data?.availableProfitSyp ?? 0;

    if (!normalized || !Number.isFinite(parsed) || amountSyp <= 0) {
      setNotice({
        type: 'error',
        text: 'يرجى إدخال مبلغ سحب صالح أكبر من صفر.',
      });
      return;
    }
    if (amountSyp > available) {
      setNotice({
        type: 'error',
        text: `المبلغ المطلوب يتجاوز الربح المتاح للسحب (${formatSypAmount(available)} SYP).`,
      });
      return;
    }

    setWithdrawing(true);
    setNotice(null);
    try {
      const res = await withdrawAdminEarnings(amountSyp, authToken, adminToken);
      setData(res);
      setWithdrawAmount('');
      setShowWithdrawForm(false);
      setNotice({
        type: 'success',
        text:
          res.message ||
          `تم سحب مبلغ ${formatSypAmount(amountSyp)} SYP من الأرباح بنجاح.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر تنفيذ عملية سحب الأرباح';
      setNotice({type: 'error', text: msg});
      if (msg.includes('PIN') || msg.includes('جلسة')) {
        onSessionExpiredRef.current();
      }
    } finally {
      setWithdrawing(false);
    }
  }

  const availableProfitSyp = data?.availableProfitSyp ?? 0;
  const totalProfitSyp = data?.totalProfitSyp ?? 0;
  const totalWithdrawnSyp = data?.totalWithdrawnSyp ?? 0;
  const profitableOrdersCount = data?.profitableOrdersCount ?? 0;
  const pendingProfitSyp = data?.pendingProfitSyp ?? 0;
  const withdrawals = data?.withdrawals ?? [];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-3 border border-[#e3d7b8] dark:border-[#d4af37]/20 rounded-xl bg-white dark:bg-[#13110e] divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-[#efe7d4] dark:divide-[#d4af37]/15">
        <div className="p-4 sm:p-5">
          <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
            الربح المتاح للسحب
          </p>
          <p
            dir="ltr"
            className="mt-1.5 text-xl sm:text-2xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums text-right"
          >
            {formatSypAmount(availableProfitSyp)}{' '}
            <span className="text-xs font-medium text-[#655942] dark:text-[#a89f8d]">
              SYP
            </span>
          </p>
        </div>

        <div className="p-4 sm:p-5">
          <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
            إجمالي الأرباح ({profitableOrdersCount} طلب)
          </p>
          <p
            dir="ltr"
            className="mt-1.5 text-xl sm:text-2xl font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums text-right"
          >
            {formatSypAmount(totalProfitSyp)}{' '}
            <span className="text-xs font-medium text-[#655942] dark:text-[#a89f8d]">
              SYP
            </span>
          </p>
          {pendingProfitSyp > 0 && (
            <p className="mt-1 text-[11px] text-[#7c6e54] dark:text-[#9c9280]">
              منها {formatSypAmount(pendingProfitSyp)} SYP قيد المعالجة
            </p>
          )}
        </div>

        <div className="p-4 sm:p-5">
          <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
            إجمالي المسحوب
          </p>
          <p
            dir="ltr"
            className="mt-1.5 text-xl sm:text-2xl font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums text-right"
          >
            {formatSypAmount(totalWithdrawnSyp)}{' '}
            <span className="text-xs font-medium text-[#655942] dark:text-[#a89f8d]">
              SYP
            </span>
          </p>
        </div>
      </div>

      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
            notice.type === 'success'
              ? 'border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/90 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
              : 'border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 text-red-800 dark:text-red-200'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {loading ? (
        <div className="h-56 rounded-xl bg-[#f7f2e6]/70 dark:bg-[#151310]" />
      ) : (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  سحب من الأرباح
                </h2>
                <p className="mt-1 text-xs text-[#655942] dark:text-[#a89f8d]">
                  يُحتسب ربح كل طلب تلقائياً حسب إعدادات نسبة الربح المعتمدة وقت إنشاء الطلب، وتُستثنى الطلبات المرفوضة تلقائياً.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadEarnings(true)}
                  disabled={refreshing}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 px-3.5 py-2 text-xs font-semibold text-[#161410] dark:text-[#f6f2e9] hover:bg-[#f7f2e6] dark:hover:bg-[#1b1813] transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  تحديث
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setNotice(null);
                    setShowWithdrawForm((prev) => !prev);
                  }}
                  disabled={availableProfitSyp <= 0 && !showWithdrawForm}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#9a6f1a] hover:bg-[#845e14] dark:bg-[#d4af37] dark:hover:bg-[#c59f2e] text-white dark:text-[#0f0e0c] px-4 py-2 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <ArrowDownToLine className="w-3.5 h-3.5" aria-hidden="true" />
                  سحب
                </button>
              </div>
            </div>

            {showWithdrawForm && (
              <form
                onSubmit={handleWithdrawSubmit}
                className="pt-4 border-t border-[#efe7d4] dark:border-[#d4af37]/15 flex flex-col sm:flex-row sm:items-end gap-3"
              >
                <div className="flex-1">
                  <label
                    htmlFor="profit-withdraw-amount"
                    className="block mb-1.5 text-xs font-medium text-[#655942] dark:text-[#b7ae9c]"
                  >
                    المبلغ (SYP)
                  </label>
                  <input
                    id="profit-withdraw-amount"
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min="0"
                    dir="ltr"
                    required
                    autoFocus
                    value={withdrawAmount}
                    onChange={(e) => setWithdrawAmount(e.target.value)}
                    placeholder="0"
                    className="w-full rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fbf9f4] dark:bg-[#0f0e0c] px-3.5 py-2.5 text-sm text-[#161410] dark:text-[#f6f2e9] tabular-nums text-right focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="submit"
                    disabled={withdrawing}
                    className="rounded-xl bg-[#9a6f1a] hover:bg-[#845e14] dark:bg-[#d4af37] dark:hover:bg-[#c59f2e] text-white dark:text-[#0f0e0c] px-5 py-2.5 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {withdrawing ? 'جارٍ السحب...' : 'تأكيد السحب'}
                  </button>
                  <button
                    type="button"
                    disabled={withdrawing}
                    onClick={() => {
                      setShowWithdrawForm(false);
                      setWithdrawAmount('');
                    }}
                    className="rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 px-4 py-2.5 text-xs font-semibold text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    إلغاء
                  </button>
                </div>
              </form>
            )}
          </div>

          <div className="rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] overflow-hidden">
            <div className="px-5 py-4 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
              <h2 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                سجل سحب الأرباح
              </h2>
            </div>

            {withdrawals.length === 0 ? (
              <div className="px-5 py-10 text-center text-xs text-[#655942] dark:text-[#a89f8d]">
                لا توجد عمليات سحب مسجلة حتى الآن.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fbf9f4] dark:bg-[#171410] text-xs text-[#655942] dark:text-[#a89f8d]">
                      <th className="px-5 py-3 text-right font-medium">
                        المبلغ
                      </th>
                      <th className="px-5 py-3 text-right font-medium">
                        التاريخ
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/10">
                    {withdrawals.map((item) => (
                      <tr key={item.id}>
                        <td
                          dir="ltr"
                          className="px-5 py-3.5 text-right font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums whitespace-nowrap"
                        >
                          {formatSypAmount(item.amountSyp)}{' '}
                          <span className="text-xs font-medium text-[#655942] dark:text-[#a89f8d]">
                            SYP
                          </span>
                        </td>
                        <td
                          dir="ltr"
                          className="px-5 py-3.5 text-right text-xs text-[#655942] dark:text-[#a89f8d] tabular-nums whitespace-nowrap"
                        >
                          {formatDateTime(item.createdAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
