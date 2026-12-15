import {FormEvent, useCallback, useEffect, useState} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  CreditCard,
  Database,
  Layers,
  XCircle,
} from 'lucide-react';
import {
  fetchAdminSyncStatus,
  runAdminSyncNow,
  updateAdminSyncSettings,
} from '../api';
import type {AdminSyncStatusResponse} from '../types';

interface AdminSyncTabProps {
  authToken: string | null;
  adminToken: string | null;
  onSessionExpired: () => void;
}

const PRESET_INTERVALS = [15, 30, 60, 180, 360] as const;

function formatDateTime(iso: string | null): string {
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

function getReasonLabel(
  reason: AdminSyncStatusResponse['state']['lastReason'],
): string {
  switch (reason) {
    case 'manual':
      return 'مزامنة فورية';
    case 'scheduled':
      return 'مزامنة تلقائية';
    case 'startup':
      return 'عند تشغيل الخادم';
    default:
      return '—';
  }
}

function getStatusDisplay(
  status: AdminSyncStatusResponse['state']['lastStatus'],
) {
  switch (status) {
    case 'success':
      return {
        label: 'مكتملة',
        icon: CheckCircle2,
        className:
          'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-500/30',
      };
    case 'partial':
      return {
        label: 'مكتملة جزئياً',
        icon: AlertCircle,
        className:
          'text-[#9a6f1a] dark:text-[#d4af37] bg-[#faf7ef] dark:bg-[#1a1610] border-[#e3d7b8] dark:border-[#d4af37]/30',
      };
    case 'error':
      return {
        label: 'تعذرت المزامنة',
        icon: XCircle,
        className:
          'text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-500/30',
      };
    default:
      return {
        label: 'لم تبدأ بعد',
        icon: Clock,
        className:
          'text-[#655942] dark:text-[#a89f8d] bg-[#faf7ef] dark:bg-[#171410] border-[#e3d7b8] dark:border-[#d4af37]/25',
      };
  }
}

export function AdminSyncTab({
  authToken,
  adminToken,
  onSessionExpired,
}: AdminSyncTabProps) {
  const [statusData, setStatusData] =
    useState<AdminSyncStatusResponse | null>(null);
  const [intervalInput, setIntervalInput] = useState('60');
  const [loading, setLoading] = useState(true);
  const [savingInterval, setSavingInterval] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  const loadSyncStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchAdminSyncStatus(authToken, adminToken);
      setStatusData(res);
      setIntervalInput(String(res.intervalMinutes));
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر جلب إعدادات المزامنة';
      setNotice({type: 'error', text: msg});
      if (msg.includes('PIN') || msg.includes('جلسة')) {
        onSessionExpired();
      }
    } finally {
      setLoading(false);
    }
  }, [authToken, adminToken, onSessionExpired]);

  useEffect(() => {
    void loadSyncStatus();
  }, [loadSyncStatus]);

  async function handleSaveInterval(event: FormEvent) {
    event.preventDefault();
    if (savingInterval) return;

    const parsed = Number(intervalInput.trim());
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10080) {
      setNotice({
        type: 'error',
        text: 'يرجى إدخال عدد دقائق صحيح بين 1 و 10080 دقيقة.',
      });
      return;
    }

    setSavingInterval(true);
    setNotice(null);
    try {
      const res = await updateAdminSyncSettings(parsed, authToken, adminToken);
      setStatusData(res);
      setIntervalInput(String(res.intervalMinutes));
      setNotice({
        type: 'success',
        text:
          res.message ||
          `تم تحديث مدة المزامنة التلقائية لتصبح كل ${res.intervalMinutes} دقيقة.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر حفظ مدة المزامنة التلقائية';
      setNotice({type: 'error', text: msg});
      if (msg.includes('PIN') || msg.includes('جلسة')) {
        onSessionExpired();
      }
    } finally {
      setSavingInterval(false);
    }
  }

  async function handleRunSyncNow() {
    if (syncingNow) return;
    setSyncingNow(true);
    setNotice(null);
    try {
      const res = await runAdminSyncNow(authToken, adminToken);
      setStatusData(res);
      setIntervalInput(String(res.intervalMinutes));
      setNotice({
        type: res.state.lastStatus === 'error' ? 'error' : 'success',
        text:
          res.message ||
          'تمت مزامنة الأقسام والمنتجات وطرق الدفع وحفظها في الموقع.',
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر تنفيذ المزامنة الآن';
      setNotice({type: 'error', text: msg});
      if (msg.includes('PIN') || msg.includes('جلسة')) {
        onSessionExpired();
      }
    } finally {
      setSyncingNow(false);
    }
  }

  const statusInfo = getStatusDisplay(statusData?.state.lastStatus ?? 'idle');
  const StatusIcon = statusInfo.icon;

  return (
    <div dir="rtl" className="flex flex-col gap-6">
      {/* Header + Immediate Sync Action */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base sm:text-lg font-semibold text-[#161410] dark:text-[#f6f2e9]">
            مزامنة الكتالوج وطرق الدفع
          </h2>
          <p className="text-xs text-[#655942] dark:text-[#a89f8d] mt-1">
            يتم جلب الأقسام والمنتجات والباقات وطرق الدفع في الخلفية وحفظها في
            تخزين الموقع للعرض الفوري دون انتظار.
          </p>
        </div>

        <button
          type="button"
          disabled={syncingNow || loading}
          onClick={handleRunSyncNow}
          className="min-h-[42px] px-5 py-2.5 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs sm:text-sm font-semibold hover:brightness-105 disabled:opacity-50 cursor-pointer whitespace-nowrap transition-all"
        >
          {syncingNow || statusData?.syncInProgress
            ? 'جارٍ المزامنة...'
            : 'مزامنة الآن'}
        </button>
      </div>

      {notice && (
        <div
          role="status"
          className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
            notice.type === 'success'
              ? 'border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/90 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
              : notice.type === 'error'
                ? 'border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 text-red-800 dark:text-red-200'
                : 'border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#faf7ef] dark:bg-[#171410] text-[#655942] dark:text-[#e6dcc6]'
          }`}
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{notice.text}</span>
        </div>
      )}

      {loading && !statusData ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-24 rounded-xl bg-[#f7f2e6]/70 dark:bg-[#151310]"
            />
          ))}
        </div>
      ) : statusData ? (
        <>
          {/* Summary KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 border border-[#e3d7b8] dark:border-[#d4af37]/20 rounded-xl bg-white dark:bg-[#13110e] divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-[#efe7d4] dark:divide-[#d4af37]/15">
            <div className="p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                  الفاصل التلقائي
                </p>
                <Clock
                  className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                  aria-hidden="true"
                />
              </div>
              <p className="mt-2 font-[family-name:var(--font-display)] text-xl font-bold text-[#161410] dark:text-[#f6f2e9] tabular-nums">
                كل {statusData.intervalMinutes.toLocaleString('en-US')} دقيقة
              </p>
            </div>

            <div className="p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                  الأقسام المحفوظة
                </p>
                <Layers
                  className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                  aria-hidden="true"
                />
              </div>
              <p className="mt-2 font-[family-name:var(--font-display)] text-xl font-bold text-[#161410] dark:text-[#f6f2e9] tabular-nums">
                {statusData.state.counts.sections.toLocaleString('en-US')} قسم
              </p>
            </div>

            <div className="p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                  المنتجات والباقات
                </p>
                <Database
                  className="w-4 h-4 text-emerald-700 dark:text-emerald-400"
                  aria-hidden="true"
                />
              </div>
              <p className="mt-2 font-[family-name:var(--font-display)] text-xl font-bold text-[#161410] dark:text-[#f6f2e9] tabular-nums">
                {statusData.state.counts.products.toLocaleString('en-US')} منتج
                <span className="text-xs font-normal text-[#655942] dark:text-[#a89f8d] mr-1.5">
                  ({statusData.state.counts.packages.toLocaleString('en-US')}{' '}
                  باقة)
                </span>
              </p>
            </div>

            <div className="p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                  طرق الدفع المحفوظة
                </p>
                <CreditCard
                  className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                  aria-hidden="true"
                />
              </div>
              <p className="mt-2 font-[family-name:var(--font-display)] text-xl font-bold text-[#161410] dark:text-[#f6f2e9] tabular-nums">
                {statusData.state.counts.paymentMethods.toLocaleString('en-US')}{' '}
                طريقة
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Interval Configuration Card */}
            <form
              onSubmit={handleSaveInterval}
              className="lg:col-span-7 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] p-5 sm:p-6 flex flex-col gap-4"
            >
              <div className="pb-3 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
                <h3 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  تعديل مدة المزامنة التلقائية
                </h3>
                <p className="text-xs text-[#655942] dark:text-[#a89f8d] mt-1">
                  حدد الفاصل الزمني بالدقائق لتحديث الأقسام والمنتجات وطرق الدفع
                  تلقائياً في الخلفية.
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <label
                  htmlFor="admin-sync-interval-minutes"
                  className="text-xs font-medium text-[#655942] dark:text-[#b7ae9c]"
                >
                  المدة بالدقائق (الافتراضي: 60 دقيقة)
                </label>
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    id="admin-sync-interval-minutes"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={10080}
                    step={1}
                    dir="ltr"
                    required
                    value={intervalInput}
                    onChange={(e) => setIntervalInput(e.target.value)}
                    className="flex-1 h-11 px-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums text-left focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                  <button
                    type="submit"
                    disabled={savingInterval || syncingNow}
                    className="h-11 px-5 rounded-xl border border-[#cbb57e] dark:border-[#d4af37]/40 bg-[#faf7ef] dark:bg-[#171410] text-xs sm:text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] disabled:opacity-50 cursor-pointer whitespace-nowrap transition-colors"
                  >
                    {savingInterval ? 'جارٍ الحفظ...' : 'حفظ المدة'}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                  اختيار سريع:
                </span>
                {PRESET_INTERVALS.map((minutes) => {
                  const active = Number(intervalInput) === minutes;
                  return (
                    <button
                      key={minutes}
                      type="button"
                      onClick={() => setIntervalInput(String(minutes))}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                        active
                          ? 'border-[#9a6f1a] dark:border-[#d4af37] bg-[#f4eedf] dark:bg-[#1d1912] text-[#9a6f1a] dark:text-[#d4af37]'
                          : 'border-[#e3d7b8] dark:border-[#d4af37]/20 bg-[#fcfbf8] dark:bg-[#0f0e0c] text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                      }`}
                    >
                      {minutes} دقيقة
                    </button>
                  );
                })}
              </div>
            </form>

            {/* Last Sync Details Card */}
            <div className="lg:col-span-5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] p-5 sm:p-6 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
                <h3 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  حالة آخر مزامنة
                </h3>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium shrink-0 ${statusInfo.className}`}
                >
                  <StatusIcon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{statusInfo.label}</span>
                </span>
              </div>

              <dl className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15 text-xs sm:text-sm">
                <div className="py-2.5 flex items-center justify-between gap-3">
                  <dt className="text-[#655942] dark:text-[#a89f8d]">
                    آخر تحديث
                  </dt>
                  <dd
                    dir="ltr"
                    className="font-mono text-xs text-[#161410] dark:text-[#f6f2e9] tabular-nums"
                  >
                    {formatDateTime(statusData.state.lastSyncAt)}
                  </dd>
                </div>

                <div className="py-2.5 flex items-center justify-between gap-3">
                  <dt className="text-[#655942] dark:text-[#a89f8d]">
                    المزامنة القادمة
                  </dt>
                  <dd
                    dir="ltr"
                    className="font-mono text-xs text-[#161410] dark:text-[#f6f2e9] tabular-nums"
                  >
                    {formatDateTime(statusData.nextSyncAt)}
                  </dd>
                </div>

                <div className="py-2.5 flex items-center justify-between gap-3">
                  <dt className="text-[#655942] dark:text-[#a89f8d]">
                    نوع التشغيل
                  </dt>
                  <dd className="font-medium text-[#161410] dark:text-[#f6f2e9]">
                    {getReasonLabel(statusData.state.lastReason)}
                  </dd>
                </div>

                <div className="py-2.5 flex items-center justify-between gap-3">
                  <dt className="text-[#655942] dark:text-[#a89f8d]">
                    زمن التنفيذ
                  </dt>
                  <dd
                    dir="ltr"
                    className="font-mono text-xs text-[#161410] dark:text-[#f6f2e9] tabular-nums"
                  >
                    {statusData.state.durationMs !== null
                      ? `${(statusData.state.durationMs / 1000).toFixed(2)}s`
                      : '—'}
                  </dd>
                </div>
              </dl>

              {statusData.state.lastError && (
                <div className="rounded-lg border border-red-200 dark:border-red-500/30 bg-red-50/70 dark:bg-red-950/25 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                  {statusData.state.lastError}
                </div>
              )}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
