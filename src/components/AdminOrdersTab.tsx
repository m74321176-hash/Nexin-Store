import {FormEvent, useCallback, useEffect, useState} from 'react';
import {
  AlertCircle,
  ArrowRight,
  Ban,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  KeyRound,
  RefreshCw,
  Search,
  ShoppingBag,
  User as UserIcon,
  X,
  XCircle,
} from 'lucide-react';
import {fetchAdminOrders} from '../api';
import {formatSypAmount} from '../format';
import type {AdminOrderItem} from '../types';

interface AdminOrdersTabProps {
  authToken: string | null;
  adminToken: string | null;
  onSessionExpired: () => void;
}

function getOrderStatusInfo(status: string) {
  switch (status) {
    case 'completed':
      return {
        label: 'مكتمل',
        icon: CheckCircle2,
        textClass: 'text-emerald-700 dark:text-emerald-400',
        badgeClass:
          'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-500/30',
      };
    case 'rejected':
      return {
        label: 'مرفوض',
        icon: XCircle,
        textClass: 'text-red-700 dark:text-red-400',
        badgeClass:
          'text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-500/30',
      };
    default:
      return {
        label: 'قيد المعالجة',
        icon: Clock,
        textClass: 'text-[#9a6f1a] dark:text-[#d4af37]',
        badgeClass:
          'text-[#9a6f1a] dark:text-[#d4af37] bg-[#faf4e4] dark:bg-[#1f1a10] border-[#e3d7b8] dark:border-[#d4af37]/30',
      };
  }
}

function formatDate(iso: string): string {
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

export function AdminOrdersTab({
  authToken,
  adminToken,
  onSessionExpired,
}: AdminOrdersTabProps) {
  const [orders, setOrders] = useState<AdminOrderItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [selectedOrder, setSelectedOrder] = useState<AdminOrderItem | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadOrders = useCallback(
    async (queryText: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchAdminOrders(queryText, authToken, adminToken);
        setOrders(res.orders);
        setActiveQuery(res.query);
        setSelectedOrder((prev) => {
          if (!prev) return null;
          return res.orders.find((o) => o.id === prev.id) ?? prev;
        });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'تعذر جلب قائمة الطلبات';
        setError(msg);
        if (msg.includes('PIN') || msg.includes('جلسة')) {
          onSessionExpired();
        }
      } finally {
        setLoading(false);
      }
    },
    [authToken, adminToken, onSessionExpired],
  );

  useEffect(() => {
    void loadOrders('');
  }, [loadOrders]);

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    setSelectedOrder(null);
    void loadOrders(searchInput.trim());
  }

  function handleClearSearch() {
    setSearchInput('');
    setSelectedOrder(null);
    void loadOrders('');
  }

  async function handleCopy(key: string, value: string) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    } catch {
      // Clipboard fallback ignored
    }
  }

  if (selectedOrder) {
    const statusInfo = getOrderStatusInfo(selectedOrder.status);
    const StatusIcon = statusInfo.icon;
    const dynamicEntries = Object.entries(selectedOrder.dynamicFields ?? {});

    return (
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setSelectedOrder(null)}
            className="inline-flex items-center gap-2 h-10 px-4 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-semibold text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] transition-colors cursor-pointer whitespace-nowrap"
          >
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
            <span>العودة إلى قائمة الطلبات</span>
          </button>

          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-semibold ${statusInfo.badgeClass}`}
            >
              <StatusIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{statusInfo.label}</span>
            </span>
            {selectedOrder.refunded && (
              <span className="inline-flex items-center px-2.5 py-1 rounded-full border border-amber-300 dark:border-amber-500/35 bg-amber-50 dark:bg-amber-950/35 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                تم استرجاع الرصيد
              </span>
            )}
          </div>
        </div>

        <div className="border border-[#e3d7b8] dark:border-[#d4af37]/25 rounded-2xl bg-white dark:bg-[#13110e] p-5 sm:p-6 space-y-6">
          <div className="pb-4 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] mb-1">
                <ShoppingBag className="w-4 h-4" aria-hidden="true" />
                <span>تفاصيل الطلب #{selectedOrder.id}</span>
              </div>
              <h2 className="text-lg font-semibold text-[#161410] dark:text-[#f6f2e9]">
                {selectedOrder.title}
              </h2>
            </div>

            <div
              dir="ltr"
              className="font-[family-name:var(--font-display)] text-xl font-bold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums shrink-0"
            >
              {formatSypAmount(selectedOrder.amountSyp)} SYP
            </div>
          </div>

          {/* معرفات الطلب */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="p-4 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-[#faf7ef] dark:bg-[#171410] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <span className="block text-[11px] font-medium text-[#655942] dark:text-[#a89f8d]">
                  معرف الطلب في الموقع (NS)
                </span>
                <span
                  dir="ltr"
                  className="mt-1 block font-mono text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] break-all select-all"
                >
                  {selectedOrder.nsOrderNumber || '—'}
                </span>
              </div>
              {selectedOrder.nsOrderNumber && (
                <button
                  type="button"
                  onClick={() =>
                    void handleCopy('ns', selectedOrder.nsOrderNumber)
                  }
                  className="min-h-[34px] px-2.5 py-1 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#13110e] text-xs font-medium text-[#9a6f1a] dark:text-[#d4af37] hover:brightness-95 cursor-pointer inline-flex items-center gap-1.5 shrink-0"
                >
                  {copiedKey === 'ns' ? (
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
              )}
            </div>

            <div className="p-4 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-[#faf7ef] dark:bg-[#171410] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <span className="block text-[11px] font-medium text-[#655942] dark:text-[#a89f8d]">
                  معرف الطلب في المزود (SC)
                </span>
                <span
                  dir="ltr"
                  className="mt-1 block font-mono text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] break-all select-all"
                >
                  {selectedOrder.scOrderNumber || '—'}
                </span>
              </div>
              {selectedOrder.scOrderNumber && (
                <button
                  type="button"
                  onClick={() =>
                    void handleCopy('sc', selectedOrder.scOrderNumber)
                  }
                  className="min-h-[34px] px-2.5 py-1 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#13110e] text-xs font-medium text-[#9a6f1a] dark:text-[#d4af37] hover:brightness-95 cursor-pointer inline-flex items-center gap-1.5 shrink-0"
                >
                  {copiedKey === 'sc' ? (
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
              )}
            </div>
          </div>

          {/* بيانات الطلب الكاملة */}
          <div>
            <h3 className="text-xs font-semibold text-[#161410] dark:text-[#f6f2e9] mb-3">
              بيانات الطلب والمنتج
            </h3>
            <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                <dt className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                  الخدمة / اللعبة
                </dt>
                <dd className="mt-1 font-medium text-[#161410] dark:text-[#f6f2e9]">
                  {selectedOrder.serviceName || '—'}
                </dd>
              </div>
              <div className="p-3 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                <dt className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                  الباقة
                </dt>
                <dd className="mt-1 font-medium text-[#161410] dark:text-[#f6f2e9]">
                  {selectedOrder.packageName || '—'}
                </dd>
              </div>
              <div className="p-3 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                <dt className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                  الكمية
                </dt>
                <dd className="mt-1 font-semibold tabular-nums text-[#161410] dark:text-[#f6f2e9]">
                  {selectedOrder.qty.toLocaleString('en-US')}
                </dd>
              </div>
              <div className="p-3 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                <dt className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                  القسم (Section ID)
                </dt>
                <dd
                  dir="ltr"
                  className="mt-1 font-mono text-right text-[#161410] dark:text-[#f6f2e9]"
                >
                  {selectedOrder.sectionId || '—'}
                </dd>
              </div>
              <div className="p-3 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                <dt className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                  معرف المنتج (Product ID)
                </dt>
                <dd
                  dir="ltr"
                  className="mt-1 font-mono tabular-nums text-right text-[#161410] dark:text-[#f6f2e9]"
                >
                  {selectedOrder.productId ?? '—'}
                </dd>
              </div>
              <div className="p-3 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                <dt className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                  تاريخ الطلب / آخر تحديث
                </dt>
                <dd
                  dir="ltr"
                  className="mt-1 tabular-nums text-right text-[#161410] dark:text-[#f6f2e9]"
                >
                  {formatDate(selectedOrder.createdAt)}
                </dd>
              </div>
            </dl>
          </div>

          {/* الحقول المدخلة من المستخدم */}
          {dynamicEntries.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold text-[#161410] dark:text-[#f6f2e9] mb-2.5">
                بيانات الشحن المدخلة
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {dynamicEntries.map(([key, val]) => (
                  <div
                    key={key}
                    className="p-3 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <span className="block text-[11px] text-[#655942] dark:text-[#a89f8d]">
                        {key}
                      </span>
                      <span
                        dir="ltr"
                        className="mt-0.5 block font-mono text-xs font-semibold text-[#161410] dark:text-[#f6f2e9] break-all select-all"
                      >
                        {val}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopy(`field-${key}`, val)}
                      className="min-h-[30px] px-2 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-[11px] font-medium text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer shrink-0"
                    >
                      {copiedKey === `field-${key}` ? 'تم' : 'نسخ'}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* الكود الرقمي إن وجد */}
          {selectedOrder.digitalCode && (
            <div className="p-4 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#faf7ef] dark:bg-[#171410] flex items-center justify-between gap-3">
              <div className="min-w-0 flex items-center gap-2.5">
                <KeyRound
                  className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37] shrink-0"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <span className="block text-[11px] text-[#655942] dark:text-[#a89f8d]">
                    الكود الرقمي المسلم
                  </span>
                  <span
                    dir="ltr"
                    className="block font-mono text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] break-all select-all"
                  >
                    {selectedOrder.digitalCode}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  void handleCopy('digitalCode', selectedOrder.digitalCode!)
                }
                className="min-h-[34px] px-3 py-1 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#13110e] text-xs font-medium text-[#9a6f1a] dark:text-[#d4af37] hover:brightness-95 cursor-pointer inline-flex items-center gap-1.5 shrink-0"
              >
                {copiedKey === 'digitalCode' ? (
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

          {/* تفاصيل صاحب الطلب ومعرفاته */}
          <div className="pt-4 border-t border-[#efe7d4] dark:border-[#d4af37]/15">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]">
                <UserIcon
                  className="w-3.5 h-3.5 text-[#9a6f1a] dark:text-[#d4af37]"
                  aria-hidden="true"
                />
                <span>صاحب الطلب ومعرفاته</span>
              </h3>
              {selectedOrder.userIsBanned ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700 dark:text-red-400">
                  <Ban className="w-3 h-3" aria-hidden="true" />
                  <span>حساب محظور</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                  <span>حساب نشط</span>
                </span>
              )}
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                <dt className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                  معرف المستخدم (User ID)
                </dt>
                <dd
                  dir="ltr"
                  className="mt-1 font-mono font-semibold text-right tabular-nums text-[#161410] dark:text-[#f6f2e9]"
                >
                  #{selectedOrder.userId}
                </dd>
              </div>
              <div className="p-3 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                <dt className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                  اسم المستخدم
                </dt>
                <dd
                  dir="ltr"
                  className="mt-1 font-semibold text-right text-[#161410] dark:text-[#f6f2e9]"
                >
                  @{selectedOrder.username}
                </dd>
              </div>
              <div className="p-3 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                <dt className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                  البريد الإلكتروني
                </dt>
                <dd
                  dir="ltr"
                  className="mt-1 text-right text-[#161410] dark:text-[#f6f2e9] break-all"
                >
                  {selectedOrder.userEmail || '—'}
                </dd>
              </div>
              <div className="p-3 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                <dt className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                  رقم الهاتف
                </dt>
                <dd
                  dir="ltr"
                  className="mt-1 font-mono text-right tabular-nums text-[#161410] dark:text-[#f6f2e9]"
                >
                  {selectedOrder.userPhone || 'بدون رقم'}
                </dd>
              </div>
              <div className="p-3 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                <dt className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                  الرصيد الحالي
                </dt>
                <dd
                  dir="ltr"
                  className="mt-1 font-[family-name:var(--font-display)] font-semibold text-right tabular-nums text-[#9a6f1a] dark:text-[#d4af37]"
                >
                  {formatSypAmount(selectedOrder.userBalanceSyp)} SYP
                </dd>
              </div>
              <div className="p-3 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                <dt className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                  تاريخ تسجيل الحساب
                </dt>
                <dd
                  dir="ltr"
                  className="mt-1 tabular-nums text-right text-[#161410] dark:text-[#f6f2e9]"
                >
                  {formatDate(selectedOrder.userCreatedAt)}
                </dd>
              </div>
            </dl>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h2 className="text-sm sm:text-base font-semibold text-[#161410] dark:text-[#f6f2e9]">
            {activeQuery
              ? `نتائج البحث عن "${activeQuery}" (${orders.length.toLocaleString('en-US')})`
              : 'آخر 15 طلب في الموقع'}
          </h2>
          <p className="mt-0.5 text-xs text-[#655942] dark:text-[#a89f8d]">
            اختر أي طلب لعرض تفاصيله الكاملة وبيانات صاحب الطلب، أو ابحث بمعرف NS أو SC.
          </p>
        </div>

        <form
          onSubmit={handleSearchSubmit}
          className="flex flex-wrap sm:flex-nowrap items-center gap-2"
        >
          <div className="relative flex-1 sm:w-72">
            <Search
              className="w-4 h-4 text-[#9b8f77] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              dir="ltr"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="NS-... أو SC-..."
              aria-label="البحث بمعرف الطلب NS أو SC"
              className="w-full h-10 pr-9 pl-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs font-mono text-right text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center gap-1.5 h-10 px-4 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 disabled:opacity-45 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Search className="w-3.5 h-3.5" aria-hidden="true" />
            <span>بحث</span>
          </button>

          {activeQuery && (
            <button
              type="button"
              disabled={loading}
              onClick={handleClearSearch}
              className="inline-flex items-center gap-1 h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs font-medium text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer whitespace-nowrap shrink-0"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
              <span>مسح</span>
            </button>
          )}

          <button
            type="button"
            disabled={loading}
            onClick={() => void loadOrders(activeQuery)}
            aria-label="تحديث قائمة الطلبات"
            className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs font-medium text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>تحديث</span>
          </button>
        </form>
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

      {loading && orders.length === 0 ? (
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-14 rounded-lg bg-[#f7f2e6]/70 dark:bg-[#151310] animate-pulse"
            />
          ))}
        </div>
      ) : orders.length === 0 ? (
        <div className="py-12 text-center border border-[#efe7d4] dark:border-[#d4af37]/15 rounded-xl bg-white dark:bg-[#13110e]">
          <p className="text-sm text-[#655942] dark:text-[#a89f8d]">
            {activeQuery
              ? 'لا توجد طلبات مطابقة لهذا المعرف'
              : 'لا توجد طلبات مسجلة في الموقع حتى الآن'}
          </p>
        </div>
      ) : (
        <div className="border border-[#e3d7b8] dark:border-[#d4af37]/20 rounded-xl bg-white dark:bg-[#13110e] overflow-hidden">
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-[#efe7d4] dark:border-[#d4af37]/15 text-[11px] font-semibold text-[#655942] dark:text-[#a89f8d] bg-[#faf7ef] dark:bg-[#171410]">
                  <th className="py-3 px-4">معرف NS / SC</th>
                  <th className="py-3 px-4">الطلب</th>
                  <th className="py-3 px-4">صاحب الطلب</th>
                  <th className="py-3 px-4">المبلغ (SYP)</th>
                  <th className="py-3 px-4">الحالة</th>
                  <th className="py-3 px-4">التاريخ</th>
                  <th className="py-3 px-4 text-left">التفاصيل</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15 text-xs">
                {orders.map((order) => {
                  const statusInfo = getOrderStatusInfo(order.status);
                  const StatusIcon = statusInfo.icon;
                  return (
                    <tr
                      key={order.id}
                      onClick={() => setSelectedOrder(order)}
                      className="hover:bg-[#fcfaf4] dark:hover:bg-[#171410]/70 transition-colors cursor-pointer"
                    >
                      <td className="py-3.5 px-4">
                        <div
                          dir="ltr"
                          className="font-mono font-semibold text-[#161410] dark:text-[#f6f2e9] text-right"
                        >
                          {order.nsOrderNumber || '—'}
                        </div>
                        <div
                          dir="ltr"
                          className="font-mono text-[11px] text-[#655942] dark:text-[#a89f8d] text-right"
                        >
                          {order.scOrderNumber || '—'}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-medium text-[#161410] dark:text-[#f6f2e9]">
                          {order.title}
                        </div>
                        <div className="text-[11px] text-[#655942] dark:text-[#a89f8d] tabular-nums">
                          الكمية: {order.qty.toLocaleString('en-US')}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-medium text-[#161410] dark:text-[#f6f2e9]">
                          <span dir="ltr">@{order.username}</span>
                        </div>
                        <div
                          dir="ltr"
                          className="text-[11px] font-mono text-[#655942] dark:text-[#a89f8d] text-right tabular-nums"
                        >
                          #{order.userId}
                        </div>
                      </td>
                      <td
                        dir="ltr"
                        className="py-3.5 px-4 font-[family-name:var(--font-display)] font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums text-right whitespace-nowrap"
                      >
                        {formatSypAmount(order.amountSyp)} SYP
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-flex items-center gap-1.5 font-medium whitespace-nowrap ${statusInfo.textClass}`}
                        >
                          <StatusIcon
                            className="w-3.5 h-3.5 shrink-0"
                            aria-hidden="true"
                          />
                          <span>{statusInfo.label}</span>
                        </span>
                      </td>
                      <td
                        dir="ltr"
                        className="py-3.5 px-4 text-[#655942] dark:text-[#a89f8d] tabular-nums text-right whitespace-nowrap"
                      >
                        {formatDate(order.createdAt)}
                      </td>
                      <td className="py-3.5 px-4 text-left">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedOrder(order);
                          }}
                          className="min-h-[34px] px-3 py-1.5 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] cursor-pointer whitespace-nowrap"
                        >
                          التفاصيل
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="md:hidden divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15">
            {orders.map((order) => {
              const statusInfo = getOrderStatusInfo(order.status);
              const StatusIcon = statusInfo.icon;
              return (
                <div
                  key={order.id}
                  onClick={() => setSelectedOrder(order)}
                  className="p-4 flex flex-col gap-2.5 hover:bg-[#fcfaf4] dark:hover:bg-[#171410]/70 transition-colors cursor-pointer"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                        {order.title}
                      </div>
                      <div
                        dir="ltr"
                        className="mt-0.5 font-mono text-xs font-semibold text-[#655942] dark:text-[#c7bc9f] text-right"
                      >
                        {order.nsOrderNumber || '—'}
                      </div>
                      <div
                        dir="ltr"
                        className="font-mono text-[11px] text-[#655942] dark:text-[#a89f8d] text-right"
                      >
                        {order.scOrderNumber || '—'}
                      </div>
                    </div>

                    <span
                      className={`inline-flex items-center gap-1 text-xs font-medium shrink-0 ${statusInfo.textClass}`}
                    >
                      <StatusIcon
                        className="w-3.5 h-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span>{statusInfo.label}</span>
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-xs text-[#655942] dark:text-[#a89f8d]">
                    <span>
                      <span dir="ltr">@{order.username}</span> · #{order.userId}
                    </span>
                    <span
                      dir="ltr"
                      className="font-[family-name:var(--font-display)] font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums"
                    >
                      {formatSypAmount(order.amountSyp)} SYP
                    </span>
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <span dir="ltr" className="text-[11px] text-[#655942] dark:text-[#a89f8d] tabular-nums">
                      {formatDate(order.createdAt)}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedOrder(order);
                      }}
                      className="h-8 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] cursor-pointer"
                    >
                      عرض التفاصيل
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
