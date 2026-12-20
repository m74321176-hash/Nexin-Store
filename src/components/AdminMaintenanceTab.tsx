import {FormEvent, useCallback, useEffect, useRef, useState} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Save,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import {fetchAdminMaintenance, updateAdminMaintenance} from '../api';
import type {MaintenanceSettings} from '../types';

interface AdminMaintenanceTabProps {
  authToken: string | null;
  adminToken: string | null;
  onSessionExpired: () => void;
  onMaintenanceChanged?: (settings: MaintenanceSettings) => void;
}

const DEFAULT_MAINTENANCE_MESSAGE =
  'الخدمة قيد الصيانة حالياً لتطوير وتحسين الخدمات، يرجى المحاولة بعد قليل.';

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

export function AdminMaintenanceTab({
  authToken,
  adminToken,
  onSessionExpired,
  onMaintenanceChanged,
}: AdminMaintenanceTabProps) {
  const [enabled, setEnabled] = useState(false);
  const [message, setMessage] = useState(DEFAULT_MAINTENANCE_MESSAGE);
  const [savedSettings, setSavedSettings] =
    useState<MaintenanceSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const onMaintenanceChangedRef = useRef(onMaintenanceChanged);
  onMaintenanceChangedRef.current = onMaintenanceChanged;

  const onSessionExpiredRef = useRef(onSessionExpired);
  onSessionExpiredRef.current = onSessionExpired;

  const applySettings = useCallback(
    (settings: MaintenanceSettings, notifyParent: boolean) => {
      setEnabled(settings.enabled);
      setMessage(settings.message || DEFAULT_MAINTENANCE_MESSAGE);
      setSavedSettings(settings);
      if (notifyParent) {
        onMaintenanceChangedRef.current?.(settings);
      }
    },
    [],
  );

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setNotice(null);
    try {
      const res = await fetchAdminMaintenance(authToken, adminToken);
      applySettings(res.settings, false);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر جلب إعدادات وضع الصيانة';
      setNotice({type: 'error', text: msg});
      if (msg.includes('PIN') || msg.includes('جلسة')) {
        onSessionExpiredRef.current();
      }
    } finally {
      setLoading(false);
    }
  }, [adminToken, applySettings, authToken]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  async function saveState(nextEnabled: boolean, nextMessage: string): Promise<boolean> {
    if (saving) return false;
    const cleaned = nextMessage.replace(/\s+/g, ' ').trim();
    if (nextEnabled && !cleaned) {
      setNotice({
        type: 'error',
        text: 'يرجى كتابة رسالة صيانة واضحة قبل تفعيل وضع الصيانة.',
      });
      return false;
    }
    if (cleaned.length > 500) {
      setNotice({
        type: 'error',
        text: 'رسالة الصيانة يجب ألا تتجاوز 500 حرف.',
      });
      return false;
    }

    setSaving(true);
    setNotice(null);
    try {
      const res = await updateAdminMaintenance(
        {
          enabled: nextEnabled,
          message: cleaned || DEFAULT_MAINTENANCE_MESSAGE,
        },
        authToken,
        adminToken,
      );
      applySettings(res.settings, true);
      setNotice({
        type: 'success',
        text: res.message || 'تم حفظ إعدادات وضع الصيانة.',
      });
      return true;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر تحديث إعدادات وضع الصيانة';
      setNotice({type: 'error', text: msg});
      if (msg.includes('PIN') || msg.includes('جلسة')) {
        onSessionExpiredRef.current();
      }
      return false;
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void saveState(enabled, message);
  }

  async function handleToggleSwitch() {
    if (saving) return;
    const prevEnabled = enabled;
    const nextEnabled = !enabled;
    setEnabled(nextEnabled);
    const ok = await saveState(nextEnabled, message);
    if (!ok) {
      setEnabled(savedSettings?.enabled ?? prevEnabled);
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 border border-[#e3d7b8] dark:border-[#d4af37]/20 rounded-xl bg-white dark:bg-[#13110e] divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-[#efe7d4] dark:divide-[#d4af37]/15">
        <div className="p-4 sm:p-5">
          <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
            حالة الموقع الحالية
          </p>
          <p
            className={`mt-1.5 text-lg sm:text-xl font-semibold ${
              savedSettings?.enabled
                ? 'text-red-700 dark:text-red-400'
                : 'text-emerald-700 dark:text-emerald-400'
            }`}
          >
            {savedSettings?.enabled
              ? 'وضع الصيانة مفعّل (مغلق للجميع)'
              : 'الموقع يعمل بشكل طبيعي'}
          </p>
        </div>

        <div className="p-4 sm:p-5">
          <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
            آخر تحديث
          </p>
          <p
            dir="ltr"
            className="mt-1.5 text-base sm:text-lg font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums text-right"
          >
            {formatDateTime(savedSettings?.updatedAt)}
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
        <div className="h-64 rounded-xl bg-[#f7f2e6]/70 dark:bg-[#151310]" />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleSubmit}
            className="lg:col-span-7 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] p-5 space-y-5"
          >
            <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#f4eedf] dark:bg-[#1b1813] border border-[#e3d7b8] dark:border-[#d4af37]/25 inline-flex items-center justify-center text-[#9a6f1a] dark:text-[#d4af37] shrink-0">
                  <Wrench className="w-4 h-4" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    تفعيل / إيقاف وضع الصيانة
                  </h2>
                  <p className="mt-1 text-xs text-[#655942] dark:text-[#a89f8d] leading-relaxed">
                    عند التفعيل يُغلق الموقع بالكامل أمام المستخدمين والزوار وتظهر رسالة الصيانة، ويبقى الموقع ولوحة التحكم متاحين لحساب الإدارة (ADMIN_EMAIL) فقط.
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                dir="ltr"
                disabled={saving}
                aria-checked={enabled}
                onClick={handleToggleSwitch}
                aria-label="تفعيل وضع الصيانة"
                className={`relative inline-flex items-center w-12 h-7 p-1 rounded-full transition-colors duration-200 shrink-0 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] ${
                  enabled
                    ? 'bg-red-600 dark:bg-red-500'
                    : 'bg-[#e3d7b8] dark:bg-[#2a241b]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`w-5 h-5 rounded-full bg-white dark:bg-[#0f0e0c] shadow-xs transition-transform duration-200 ${
                    enabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor="maintenance-message"
                  className="text-xs font-medium text-[#655942] dark:text-[#b7ae9c]"
                >
                  رسالة الصيانة للمستخدمين
                </label>
                <span className="text-[11px] text-[#655942] dark:text-[#a89f8d] tabular-nums">
                  {message.trim().length} / 500
                </span>
              </div>
              <textarea
                id="maintenance-message"
                rows={3}
                maxLength={500}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder={DEFAULT_MAINTENANCE_MESSAGE}
                className="w-full p-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37] resize-y min-h-[96px]"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="w-full h-11 px-4 inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-50 cursor-pointer transition-all"
            >
              <Save className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{saving ? 'جارٍ الحفظ...' : 'حفظ إعدادات الصيانة'}</span>
            </button>
          </form>

          <div className="lg:col-span-5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] overflow-hidden flex flex-col">
            <div className="px-5 py-3.5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#faf7ef] dark:bg-[#171410] flex items-center gap-2">
              <ShieldAlert
                className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                aria-hidden="true"
              />
              <span className="text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]">
                معاينة رسالة الصيانة للزوار
              </span>
            </div>

            <div className="flex-1 p-6 flex flex-col items-center justify-center text-center gap-3 bg-[#fcfbf8] dark:bg-[#0e0d0b]">
              <div className="w-12 h-12 rounded-2xl bg-[#f4eedf] dark:bg-[#1b1813] border border-[#e3d7b8] dark:border-[#d4af37]/25 inline-flex items-center justify-center text-[#9a6f1a] dark:text-[#d4af37]">
                <Wrench className="w-5 h-5" aria-hidden="true" />
              </div>
              <h3 className="text-base font-semibold text-[#161410] dark:text-[#f6f2e9]">
                الخدمة في وضع الصيانة حالياً
              </h3>
              <p className="text-xs sm:text-sm text-[#655942] dark:text-[#c7bc9f] leading-relaxed max-w-sm whitespace-pre-wrap">
                {message.trim() || DEFAULT_MAINTENANCE_MESSAGE}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
