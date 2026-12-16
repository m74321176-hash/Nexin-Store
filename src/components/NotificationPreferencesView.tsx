import {useEffect, useState} from 'react';
import {
  AlertCircle,
  ArrowRight,
  Bell,
  BellRing,
  CheckCircle2,
  Loader2,
  Save,
} from 'lucide-react';
import {
  fetchNotificationPreferences,
  updateNotificationPreferences,
} from '../api';
import type {NotificationPreferences} from '../types';

interface NotificationPreferencesViewProps {
  authToken: string;
  onBack: () => void;
}

type PreferenceToggleKey =
  | 'depositSuccess'
  | 'depositFailed'
  | 'orderCompleted'
  | 'orderRejected'
  | 'publicBroadcast'
  | 'privateAlert'
  | 'lowBalance';

const NOTIFICATION_ITEMS: Array<{
  key: PreferenceToggleKey;
  title: string;
  description: string;
  defaultNote: string;
}> = [
  {
    key: 'depositSuccess',
    title: 'نجاح الإيداع',
    description: 'إشعار فوري عند قبول طلب الإيداع وإضافة الرصيد إلى حسابك.',
    defaultNote: 'مفعّل افتراضياً',
  },
  {
    key: 'depositFailed',
    title: 'فشل الإيداع',
    description: 'إشعار فوري عند رفض طلب الإيداع أو عدم العثور على العملية.',
    defaultNote: 'مفعّل افتراضياً',
  },
  {
    key: 'orderCompleted',
    title: 'اكتمال الطلب',
    description: 'إشعار عند إتمام تنفيذ طلبك أو تسليم الكود الرقمي.',
    defaultNote: 'متوقف افتراضياً',
  },
  {
    key: 'orderRejected',
    title: 'رفض الطلب وإرجاع الرصيد',
    description: 'إشعار عند رفض الطلب وإعادة المبلغ تلقائياً إلى رصيدك.',
    defaultNote: 'متوقف افتراضياً',
  },
  {
    key: 'publicBroadcast',
    title: 'الإعلانات والإذاعات العامة',
    description: 'العروض والتنبيهات العامة الصادرة من إدارة المتجر.',
    defaultNote: 'متوقف افتراضياً',
  },
  {
    key: 'privateAlert',
    title: 'التنبيهات الخاصة',
    description: 'التنبيهات والرسائل الموجهة لحسابك وتعديلات الرصيد.',
    defaultNote: 'متوقف افتراضياً',
  },
  {
    key: 'lowBalance',
    title: 'انخفاض الرصيد',
    description: 'تنبيه تلقائي عند هبوط رصيدك إلى الحد الأدنى الذي تحدده.',
    defaultNote: 'متوقف افتراضياً',
  },
];

const INITIAL_PREFS: NotificationPreferences = {
  depositSuccess: true,
  depositFailed: true,
  orderCompleted: false,
  orderRejected: false,
  publicBroadcast: false,
  privateAlert: false,
  lowBalance: false,
  lowBalanceThresholdSyp: 0,
};

export function NotificationPreferencesView({
  authToken,
  onBack,
}: NotificationPreferencesViewProps) {
  const [prefs, setPrefs] = useState<NotificationPreferences>(INITIAL_PREFS);
  const [thresholdInput, setThresholdInput] = useState('0');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [hasPermission, setHasPermission] = useState<boolean>(() => {
    try {
      return window.NexinAndroid?.hasNotificationPermission?.() ?? true;
    } catch {
      return true;
    }
  });

  useEffect(() => {
    window.__nexinOnNotificationPermissionResult = (granted: boolean) => {
      setHasPermission(Boolean(granted));
    };
    return () => {
      delete window.__nexinOnNotificationPermissionResult;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    fetchNotificationPreferences(authToken)
      .then((res) => {
        if (!active) return;
        setPrefs(res.preferences);
        setThresholdInput(
          res.preferences.lowBalanceThresholdSyp > 0
            ? String(res.preferences.lowBalanceThresholdSyp)
            : '',
        );
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : 'تعذر تحميل تفضيلات الإشعارات.',
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [authToken]);

  function handleToggle(key: PreferenceToggleKey) {
    setSuccessMsg(null);
    setError(null);
    setPrefs((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  }

  async function handleSave() {
    if (saving) return;
    setError(null);
    setSuccessMsg(null);

    const parsedThreshold =
      thresholdInput.trim() === '' ? 0 : Number(thresholdInput.trim());
    if (
      !Number.isFinite(parsedThreshold) ||
      parsedThreshold < 0 ||
      parsedThreshold > 1_000_000_000
    ) {
      setError('يرجى إدخال قيمة صحيحة للحد الأدنى للرصيد.');
      return;
    }

    if (prefs.lowBalance && parsedThreshold <= 0) {
      setError(
        'يرجى إدخال حد أدنى للرصيد أكبر من الصفر لتفعيل تنبيه انخفاض الرصيد.',
      );
      return;
    }

    setSaving(true);
    try {
      const res = await updateNotificationPreferences(
        {
          depositSuccess: prefs.depositSuccess,
          depositFailed: prefs.depositFailed,
          orderCompleted: prefs.orderCompleted,
          orderRejected: prefs.orderRejected,
          publicBroadcast: prefs.publicBroadcast,
          privateAlert: prefs.privateAlert,
          lowBalance: prefs.lowBalance,
          lowBalanceThresholdSyp: parsedThreshold,
        },
        authToken,
      );
      setPrefs(res.preferences);
      setThresholdInput(
        res.preferences.lowBalanceThresholdSyp > 0
          ? String(res.preferences.lowBalanceThresholdSyp)
          : '',
      );
      setSuccessMsg(res.message || 'تم حفظ تفضيلات الإشعارات بنجاح.');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'تعذر حفظ تفضيلات الإشعارات، يرجى المحاولة لاحقاً.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      dir="rtl"
      aria-label="إدارة الإشعارات"
      className="relative w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-6 sm:py-10"
    >
      <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col gap-5">
        <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBack}
              aria-label="العودة إلى حسابي"
              className="inline-flex items-center justify-center w-10 h-10 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#13110e] text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] transition-colors cursor-pointer shrink-0"
            >
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
                إدارة الإشعارات
              </h1>
              <p className="text-xs text-[#655942] dark:text-[#a89f8d] truncate">
                تحكم بإشعارات التطبيق الرسمية على جهازك
              </p>
            </div>
          </div>
          <span className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-[#f4eedf] dark:bg-[#171410] border border-[#e3d7b8] dark:border-[#d4af37]/30 text-[#9a6f1a] dark:text-[#d4af37] shrink-0">
            <Bell className="w-5 h-5" aria-hidden="true" />
          </span>
        </div>

        {!hasPermission && (
          <div className="rounded-xl border border-amber-300 dark:border-amber-500/40 bg-amber-50/90 dark:bg-amber-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
              <BellRing className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                إذن عرض الإشعارات غير مفعّل في نظام Android لهذا التطبيق. فعّل الإذن لتصل التنبيهات الفورية.
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                try {
                  window.NexinAndroid?.requestNotificationPermission?.();
                } catch {
                  // Ignore bridge errors
                }
              }}
              className="shrink-0 min-h-[38px] px-3.5 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold cursor-pointer"
            >
              تفعيل الإذن
            </button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {successMsg && (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-xl border border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/90 dark:bg-emerald-950/30 px-4 py-3 text-xs text-emerald-800 dark:text-emerald-200"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{successMsg}</span>
          </div>
        )}

        {loading ? (
          <div className="py-12 flex flex-col items-center justify-center gap-3 text-xs text-[#655942] dark:text-[#a89f8d]">
            <Loader2 className="w-6 h-6 animate-spin text-[#9a6f1a] dark:text-[#d4af37]" />
            <span>جارٍ تحميل تفضيلات الإشعارات...</span>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="rounded-2xl border border-[#e8dfc8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15">
              {NOTIFICATION_ITEMS.map((item) => {
                const enabled = prefs[item.key];
                return (
                  <div key={item.key} className="p-4 flex flex-col gap-3">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                            {item.title}
                          </span>
                          <span className="text-[10.5px] text-[#8a7c60] dark:text-[#a89f8d]">
                            ({item.defaultNote})
                          </span>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-[#655942] dark:text-[#a89f8d]">
                          {item.description}
                        </p>
                      </div>

                      <button
                        type="button"
                        role="switch"
                        dir="ltr"
                        aria-checked={enabled}
                        aria-label={item.title}
                        onClick={() => handleToggle(item.key)}
                        className={`relative inline-flex items-center w-12 h-7 p-0.5 rounded-full border transition-colors duration-200 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] ${
                          enabled
                            ? 'border-transparent bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a]'
                            : 'border-[#d6c293] dark:border-[#d4af37]/30 bg-[#f4eedf] dark:bg-[#1c1914]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`inline-block w-5.5 h-5.5 rounded-full bg-white dark:bg-[#0a0a09] shadow-xs transition-transform duration-200 ${
                            enabled ? 'translate-x-5' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>

                    {item.key === 'lowBalance' && prefs.lowBalance && (
                      <div className="pt-2 border-t border-[#f3ecda] dark:border-[#d4af37]/10 flex flex-col gap-1.5">
                        <label
                          htmlFor="low-balance-threshold-syp"
                          className="text-xs font-medium text-[#161410] dark:text-[#f6f2e9]"
                        >
                          الحد الأدنى للرصيد (SYP)
                        </label>
                        <div className="relative flex items-center">
                          <input
                            id="low-balance-threshold-syp"
                            type="number"
                            inputMode="decimal"
                            min={1}
                            step="any"
                            dir="ltr"
                            value={thresholdInput}
                            onChange={(e) => {
                              setSuccessMsg(null);
                              setError(null);
                              setThresholdInput(e.target.value);
                            }}
                            placeholder="مثال: 50000"
                            className="w-full h-11 px-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#fcfbf8] dark:bg-[#0f0e0c] text-sm font-medium text-[#161410] dark:text-[#f6f2e9] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                          />
                        </div>
                        <p className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                          سيتم إرسال إشعار مرة واحدة عند انخفاض الرصيد إلى هذا الحد أو أقل، ولن يتكرر إلا بعد شحن رصيدك فوق هذا الحد مجدداً.
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="w-full h-12 px-4 inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold shadow-sm hover:brightness-105 disabled:opacity-60 disabled:cursor-not-allowed active:scale-[0.99] transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Save className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{saving ? 'جارٍ الحفظ...' : 'حفظ التفضيلات'}</span>
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
