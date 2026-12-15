import {useCallback, useEffect, useRef, useState} from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  KeyRound,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import {syncProcessingOrders} from '../api';
import {formatSypAmount} from '../format';
import type {OrderItem} from '../types';

interface OrdersViewProps {
  authToken: string;
  orders: OrderItem[];
  onOrdersSynced: (
    orders: OrderItem[],
    newBalanceSyp: number,
    refundedCount?: number,
  ) => void;
  notice?: string | null;
  onDismissNotice?: () => void;
}

function getOrderStatusDisplay(status: string) {
  switch (status) {
    case 'completed':
      return {
        label: 'مكتمل',
        icon: CheckCircle2,
        badgeClass:
          'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-500/30',
      };
    case 'rejected':
      return {
        label: 'مرفوض',
        icon: XCircle,
        badgeClass:
          'text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-500/30',
      };
    default:
      return {
        label: 'قيد المعالجة',
        icon: Clock,
        badgeClass:
          'text-[#9a6f1a] dark:text-[#d4af37] bg-[#faf4e4] dark:bg-[#1f1a10] border-[#e3d7b8] dark:border-[#d4af37]/30',
      };
  }
}

function formatOrderDateTime(iso: string): string {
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

export function OrdersView({
  authToken,
  orders,
  onOrdersSynced,
  notice,
  onDismissNotice,
}: OrdersViewProps) {
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [copiedOrderId, setCopiedOrderId] = useState<number | null>(null);
  const hasAutoSyncedRef = useRef(false);

  const hasProcessingOrders = orders.some((o) => o.status === 'processing');

  const runSyncProcessing = useCallback(async () => {
    setSyncing(true);
    setSyncError(null);
    try {
      const res = await syncProcessingOrders(authToken);
      onOrdersSynced(res.orders, res.balanceSyp, res.refundedCount);
    } catch (err) {
      setSyncError(
        err instanceof Error ? err.message : 'تعذر التحقق من حالة الطلبات',
      );
    } finally {
      setSyncing(false);
    }
  }, [authToken, onOrdersSynced]);

  useEffect(() => {
    if (hasAutoSyncedRef.current) return;
    if (!hasProcessingOrders) return;
    hasAutoSyncedRef.current = true;
    void runSyncProcessing();
  }, [hasProcessingOrders, runSyncProcessing]);

  async function handleCopyCode(orderId: number, code: string) {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopiedOrderId(orderId);
      window.setTimeout(() => {
        setCopiedOrderId((prev) => (prev === orderId ? null : prev));
      }, 2000);
    } catch {
      // Clipboard fallback ignored
    }
  }

  return (
    <section
      dir="rtl"
      aria-label="الطلبات"
      className="relative w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-8 sm:py-12"
    >
      <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col">
        <div className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex items-center justify-between gap-4">
          <div className="flex items-baseline gap-3 min-w-0">
            <h1 className="text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
              الطلبات
            </h1>
            <span className="text-xs font-medium text-[#655942] dark:text-[#a89f8d] tabular-nums whitespace-nowrap">
              {orders.length.toLocaleString('en-US')} طلب
            </span>
          </div>

          {hasProcessingOrders && (
            <button
              type="button"
              onClick={() => void runSyncProcessing()}
              disabled={syncing}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-2 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-medium text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{syncing ? 'جارٍ التحقق...' : 'تحقق من الحالة'}</span>
            </button>
          )}
        </div>

        {notice && (
          <div
            role="status"
            className="mt-4 flex items-start justify-between gap-3 rounded-xl border border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/90 dark:bg-emerald-950/30 px-4 py-3 text-xs text-emerald-800 dark:text-emerald-200"
          >
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{notice}</span>
            </div>
            {onDismissNotice && (
              <button
                type="button"
                onClick={onDismissNotice}
                className="text-[11px] font-semibold underline hover:opacity-80 cursor-pointer shrink-0"
              >
                إخفاء
              </button>
            )}
          </div>
        )}

        {syncError && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{syncError}</span>
          </div>
        )}

        {orders.length === 0 ? (
          <div className="flex-1 flex items-center justify-center py-12">
            <p className="text-sm text-[#655942] dark:text-[#a89f8d] text-center">
              لا توجد طلبات حالياً
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15">
            {orders.map((order) => {
              const statusInfo = getOrderStatusDisplay(order.status);
              const StatusIcon = statusInfo.icon;
              const fieldEntries = Object.entries(order.dynamicFields ?? {});
              const isCopied = copiedOrderId === order.id;

              return (
                <li key={order.id} className="py-4 flex flex-col gap-3">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                    <div className="min-w-0 flex flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                          {order.title}
                        </span>
                        {order.qty > 1 && (
                          <span className="text-[11px] font-medium text-[#655942] dark:text-[#a89f8d] tabular-nums">
                            × {order.qty.toLocaleString('en-US')}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#655942] dark:text-[#a89f8d] tabular-nums">
                        {order.orderNumber && (
                          <>
                            <span dir="ltr" className="font-mono">
                              {order.orderNumber}
                            </span>
                            <span aria-hidden="true">·</span>
                          </>
                        )}
                        <span dir="ltr">{formatOrderDateTime(order.createdAt)}</span>
                      </div>
                    </div>

                    <div className="flex sm:flex-col sm:items-end justify-between items-center gap-1.5 shrink-0">
                      <span
                        dir="ltr"
                        className="font-[family-name:var(--font-display)] text-sm font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums"
                      >
                        {formatSypAmount(order.amountSyp)} SYP
                      </span>
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-medium ${statusInfo.badgeClass}`}
                      >
                        <StatusIcon className="w-3 h-3 shrink-0" aria-hidden="true" />
                        <span>{statusInfo.label}</span>
                      </span>
                      {order.status === 'rejected' && order.refunded && (
                        <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                          تم إرجاع المبلغ للرصيد
                        </span>
                      )}
                    </div>
                  </div>

                  {fieldEntries.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#655942] dark:text-[#a89f8d]">
                      {fieldEntries.map(([key, val]) => (
                        <span
                          key={key}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#faf7ef] dark:bg-[#171410] border border-[#efe7d4] dark:border-[#d4af37]/15 px-2.5 py-1"
                        >
                          <span>{key}:</span>
                          <span dir="ltr" className="font-mono font-medium text-[#161410] dark:text-[#f6f2e9]">
                            {val}
                          </span>
                        </span>
                      ))}
                    </div>
                  )}

                  {order.digitalCode && (
                    <div className="p-3 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#faf7ef] dark:bg-[#171410] flex items-center justify-between gap-3">
                      <div className="min-w-0 flex items-center gap-2.5">
                        <KeyRound
                          className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37] shrink-0"
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <span className="block text-[11px] text-[#655942] dark:text-[#a89f8d]">
                            الكود الرقمي
                          </span>
                          <span
                            dir="ltr"
                            className="block font-mono text-xs sm:text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] break-all select-all"
                          >
                            {order.digitalCode}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopyCode(order.id, order.digitalCode!)}
                        className="min-h-[34px] px-2.5 py-1 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#13110e] text-xs font-medium text-[#9a6f1a] dark:text-[#d4af37] hover:brightness-95 transition-all cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        {isCopied ? (
                          <>
                            <Check className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>تم النسخ</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>نسخ</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
