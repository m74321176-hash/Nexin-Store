import {FormEvent, useCallback, useEffect, useMemo, useState} from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Eye,
  EyeOff,
  Gauge,
  Megaphone,
  Plus,
  Save,
  Trash2,
} from 'lucide-react';
import {fetchAdminNews, updateAdminNews} from '../api';
import {NewsTickerBar} from './NewsTickerBar';
import type {NewsTickerItem, NewsTickerSettings} from '../types';

interface AdminNewsTabProps {
  authToken: string | null;
  adminToken: string | null;
  onSessionExpired: () => void;
}

export const CACHED_NEWS_KEY = 'nexin-cached-news-v1';

const SPEED_PRESETS = [
  {label: 'بطيء جداً', value: 35},
  {label: 'بطيء', value: 55},
  {label: 'متوسط', value: 75},
  {label: 'سريع', value: 115},
  {label: 'فائق', value: 165},
] as const;

function makeNewsId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `news-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `news-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function getSpeedLabel(speed: number): string {
  if (speed <= 40) return 'بطيئة جداً';
  if (speed <= 65) return 'بطيئة';
  if (speed <= 95) return 'متوسطة';
  if (speed <= 140) return 'سريعة';
  return 'سريعة جداً';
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

export function AdminNewsTab({
  authToken,
  adminToken,
  onSessionExpired,
}: AdminNewsTabProps) {
  const [enabled, setEnabled] = useState(true);
  const [speedPxPerSec, setSpeedPxPerSec] = useState(75);
  const [items, setItems] = useState<NewsTickerItem[]>([]);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState<NewsTickerSettings | null>(
    null,
  );

  const [newNewsText, setNewNewsText] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const applyServerSettings = useCallback((settings: NewsTickerSettings) => {
    setEnabled(settings.enabled);
    setSpeedPxPerSec(settings.speedPxPerSec);
    setItems(settings.items.map((item) => ({...item})));
    setUpdatedAt(settings.updatedAt ?? null);
    setSavedSnapshot(settings);
  }, []);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setNotice(null);
    try {
      const res = await fetchAdminNews(authToken, adminToken);
      applyServerSettings(res.settings);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر جلب إعدادات شريط الأخبار';
      setNotice({type: 'error', text: msg});
      if (msg.includes('PIN') || msg.includes('جلسة')) {
        onSessionExpired();
      }
    } finally {
      setLoading(false);
    }
  }, [authToken, adminToken, applyServerSettings, onSessionExpired]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const activeItemsCount = useMemo(
    () =>
      items.filter((item) => item.isActive && item.text.trim().length > 0)
        .length,
    [items],
  );

  const hasUnsavedChanges = useMemo(() => {
    if (!savedSnapshot) return false;
    return (
      JSON.stringify({
        enabled,
        speedPxPerSec,
        items,
      }) !==
      JSON.stringify({
        enabled: savedSnapshot.enabled,
        speedPxPerSec: savedSnapshot.speedPxPerSec,
        items: savedSnapshot.items,
      })
    );
  }, [enabled, items, savedSnapshot, speedPxPerSec]);

  function handleAddNewsItem() {
    const cleaned = newNewsText.replace(/\s+/g, ' ').trim();
    if (!cleaned) {
      setNotice({
        type: 'error',
        text: 'يرجى كتابة نص الخبر قبل الإضافة.',
      });
      return;
    }
    if (cleaned.length > 300) {
      setNotice({
        type: 'error',
        text: 'نص الخبر يجب ألا يتجاوز 300 حرف.',
      });
      return;
    }
    if (items.length >= 50) {
      setNotice({
        type: 'error',
        text: 'تم الوصول إلى الحد الأقصى لعدد الأخبار (50 خبراً).',
      });
      return;
    }

    setItems((prev) => [
      ...prev,
      {id: makeNewsId(), text: cleaned, isActive: true},
    ]);
    setNewNewsText('');
    setNotice(null);
  }

  function handleUpdateItemText(id: string, nextText: string) {
    setItems((prev) =>
      prev.map((item) => (item.id === id ? {...item, text: nextText} : item)),
    );
  }

  function handleToggleItemActive(id: string) {
    setItems((prev) =>
      prev.map((item) =>
        item.id === id ? {...item, isActive: !item.isActive} : item,
      ),
    );
  }

  function handleMoveItem(index: number, direction: -1 | 1) {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= items.length) return;
    setItems((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(targetIndex, 0, moved);
      return next;
    });
  }

  function handleRemoveItem(id: string) {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setNotice(null);

    if (
      !Number.isFinite(speedPxPerSec) ||
      speedPxPerSec < 15 ||
      speedPxPerSec > 250
    ) {
      setNotice({
        type: 'error',
        text: 'سرعة حركة الشريط يجب أن تكون بين 15 و 250.',
      });
      return;
    }

    const cleanedItems: NewsTickerItem[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const text = item.text.replace(/\s+/g, ' ').trim();
      if (!text) {
        setNotice({
          type: 'error',
          text: `نص الخبر رقم ${i + 1} فارغ. يرجى كتابة نص أو حذف الخبر.`,
        });
        return;
      }
      if (text.length > 300) {
        setNotice({
          type: 'error',
          text: `نص الخبر رقم ${i + 1} يجب ألا يتجاوز 300 حرف.`,
        });
        return;
      }
      cleanedItems.push({
        id: item.id,
        text,
        isActive: item.isActive,
      });
    }

    setSaving(true);
    try {
      const res = await updateAdminNews(
        {
          enabled,
          speedPxPerSec: Math.round(speedPxPerSec),
          items: cleanedItems,
        },
        authToken,
        adminToken,
      );
      applyServerSettings(res.settings);

      try {
        window.localStorage.setItem(
          CACHED_NEWS_KEY,
          JSON.stringify({
            enabled: res.settings.enabled,
            speedPxPerSec: res.settings.speedPxPerSec,
            items: res.settings.items.filter((item) => item.isActive),
            updatedAt: res.settings.updatedAt ?? null,
          }),
        );
      } catch {
        // Ignore storage quota errors
      }

      setNotice({
        type: 'success',
        text: res.message || 'تم حفظ إعدادات شريط الأخبار بنجاح.',
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر حفظ إعدادات شريط الأخبار';
      setNotice({type: 'error', text: msg});
      if (msg.includes('PIN') || msg.includes('جلسة')) {
        onSessionExpired();
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-3 border border-[#e3d7b8] dark:border-[#d4af37]/20 rounded-xl bg-white dark:bg-[#13110e] divide-y lg:divide-y-0 lg:divide-x lg:divide-x-reverse divide-[#efe7d4] dark:divide-[#d4af37]/15">
        <div className="p-4 sm:p-5">
          <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
            حالة الشريط
          </p>
          <p
            className={`mt-1.5 text-lg sm:text-xl font-semibold ${
              enabled
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-[#655942] dark:text-[#a89f8d]'
            }`}
          >
            {enabled ? 'مفعّل في الرأس' : 'متوقف مؤقتاً'}
          </p>
        </div>

        <div className="p-4 sm:p-5">
          <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
            الأخبار الفعّالة
          </p>
          <p className="mt-1.5 text-lg sm:text-xl font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums">
            {activeItemsCount.toLocaleString('en-US')} من{' '}
            {items.length.toLocaleString('en-US')}
          </p>
        </div>

        <div className="col-span-2 lg:col-span-1 p-4 sm:p-5">
          <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
            سرعة الحركة
          </p>
          <p className="mt-1.5 text-lg sm:text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums">
            {speedPxPerSec.toLocaleString('en-US')}{' '}
            <span className="text-xs font-medium text-[#655942] dark:text-[#a89f8d]">
              بكسل/ث · {getSpeedLabel(speedPxPerSec)}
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
        <div className="space-y-4">
          <div className="h-24 rounded-xl bg-[#f7f2e6]/70 dark:bg-[#151310]" />
          <div className="h-64 rounded-xl bg-[#f7f2e6]/70 dark:bg-[#151310]" />
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-6">
          <div className="rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex items-center justify-between gap-3 bg-[#faf7ef] dark:bg-[#171410]">
              <div className="flex items-center gap-2">
                <Megaphone
                  className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                  aria-hidden="true"
                />
                <span className="text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  معاينة شريط الأخبار بالسرعة الحالية
                </span>
              </div>
              <span className="text-[11px] text-[#655942] dark:text-[#a89f8d] tabular-nums">
                آخر حفظ: {formatDateTime(updatedAt)}
              </span>
            </div>

            {enabled && activeItemsCount > 0 ? (
              <NewsTickerBar
                enabled={enabled}
                speedPxPerSec={speedPxPerSec}
                items={items}
              />
            ) : (
              <div className="px-5 py-4 text-xs text-[#655942] dark:text-[#a89f8d] text-center">
                {!enabled
                  ? 'الشريط متوقف حالياً — فعّله لعرضه في رأس الموقع.'
                  : 'أضف خبراً واحداً فعّالاً على الأقل لمعاينة الشريط.'}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] p-5 space-y-5">
              <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
                <div>
                  <h2 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    تفعيل شريط الأخبار
                  </h2>
                  <p className="mt-1 text-xs text-[#655942] dark:text-[#a89f8d]">
                    إظهار أو إخفاء الشريط المتحرك في رأس الموقع
                  </p>
                </div>

                <button
                  type="button"
                  role="switch"
                  dir="ltr"
                  aria-checked={enabled}
                  onClick={() => setEnabled((prev) => !prev)}
                  aria-label="تفعيل شريط الأخبار"
                  className={`relative inline-flex items-center w-12 h-7 p-1 rounded-full transition-colors duration-200 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] ${
                    enabled
                      ? 'bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a]'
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

              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="news-speed-slider"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]"
                  >
                    <Gauge
                      className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                      aria-hidden="true"
                    />
                    <span>سرعة حركة الشريط</span>
                  </label>
                  <span className="text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums">
                    {speedPxPerSec} px/s ({getSpeedLabel(speedPxPerSec)})
                  </span>
                </div>

                <input
                  id="news-speed-slider"
                  type="range"
                  min={15}
                  max={250}
                  step={5}
                  value={speedPxPerSec}
                  onChange={(e) => setSpeedPxPerSec(Number(e.target.value))}
                  className="w-full accent-[#9a6f1a] dark:accent-[#d4af37] cursor-pointer"
                />

                <div className="flex items-center justify-between text-[11px] text-[#655942] dark:text-[#a89f8d]">
                  <span>أبطأ (15)</span>
                  <span>أسرع (250)</span>
                </div>

                <div className="flex flex-wrap gap-1.5 pt-1">
                  {SPEED_PRESETS.map((preset) => {
                    const active = speedPxPerSec === preset.value;
                    return (
                      <button
                        key={preset.value}
                        type="button"
                        onClick={() => setSpeedPxPerSec(preset.value)}
                        className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                          active
                            ? 'border-[#9a6f1a] dark:border-[#d4af37] bg-[#faf7ef] dark:bg-[#1b1813] text-[#9a6f1a] dark:text-[#d4af37]'
                            : 'border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#151310] text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                        }`}
                      >
                        {preset.label} ({preset.value})
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="pt-2 border-t border-[#efe7d4] dark:border-[#d4af37]/15">
                <button
                  type="submit"
                  disabled={saving}
                  className="w-full h-11 px-4 inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-50 cursor-pointer transition-all"
                >
                  <Save className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    {saving ? 'جارٍ الحفظ...' : 'حفظ إعدادات شريط الأخبار'}
                  </span>
                </button>
                {hasUnsavedChanges && (
                  <p className="mt-2 text-[11px] text-center font-medium text-[#9a6f1a] dark:text-[#d4af37]">
                    لديك تعديلات غير محفوظة — اضغط حفظ لتطبيقها في رأس الموقع
                  </p>
                )}
              </div>
            </div>

            <div className="lg:col-span-7 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    قائمة الأخبار والإعلانات
                  </h2>
                  <p className="mt-0.5 text-xs text-[#655942] dark:text-[#a89f8d]">
                    أضف الأخبار أو عدّل نصها وترتيبها أو أوقف عرض أي خبر مؤقتاً
                  </p>
                </div>
                <span className="text-xs font-medium text-[#655942] dark:text-[#a89f8d] tabular-nums whitespace-nowrap">
                  {items.length} / 50
                </span>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  maxLength={300}
                  value={newNewsText}
                  onChange={(e) => setNewNewsText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddNewsItem();
                    }
                  }}
                  placeholder="اكتب نص الخبر أو العرض الجديد هنا..."
                  className="flex-1 h-11 px-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                />
                <button
                  type="button"
                  onClick={handleAddNewsItem}
                  className="h-11 px-4 inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#d6c293] dark:border-[#d4af37]/40 bg-[#f6efe0]/90 dark:bg-[#171410] text-xs sm:text-sm font-semibold text-[#9a6f1a] dark:text-[#d4af37] hover:bg-gradient-to-br hover:from-[#c89b3c] hover:to-[#9a6f1a] hover:text-white hover:border-transparent dark:hover:from-[#e4c15a] dark:hover:to-[#b5882a] dark:hover:text-[#0a0a09] transition-all cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>إضافة خبر</span>
                </button>
              </div>

              {items.length === 0 ? (
                <div className="py-10 text-center rounded-xl border border-dashed border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#faf7ef]/60 dark:bg-[#151310]/60">
                  <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                    لا توجد أخبار مضافة حالياً. أضف أول خبر من الحقل أعلاه.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {items.map((item, index) => (
                    <div
                      key={item.id}
                      className={`p-3 rounded-xl border transition-colors ${
                        item.isActive
                          ? 'border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfaf4] dark:bg-[#151310]'
                          : 'border-[#efe7d4] dark:border-[#d4af37]/10 bg-[#f7f4ec]/60 dark:bg-[#11100d] opacity-75'
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        <span className="mt-2 w-6 h-6 rounded-md bg-[#efe7d4] dark:bg-[#1f1b15] text-[11px] font-semibold text-[#655942] dark:text-[#c7bc9f] inline-flex items-center justify-center shrink-0 tabular-nums">
                          {index + 1}
                        </span>

                        <div className="flex-1 min-w-0 space-y-2">
                          <input
                            type="text"
                            maxLength={300}
                            value={item.text}
                            onChange={(e) =>
                              handleUpdateItemText(item.id, e.target.value)
                            }
                            aria-label={`نص الخبر رقم ${index + 1}`}
                            className="w-full h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-xs sm:text-sm text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                          />

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] text-[#655942] dark:text-[#a89f8d] tabular-nums">
                              {item.text.trim().length} / 300 حرف
                            </span>

                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={index === 0}
                                onClick={() => handleMoveItem(index, -1)}
                                aria-label="تحريك للأعلى"
                                title="تحريك للأعلى"
                                className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                              >
                                <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                disabled={index === items.length - 1}
                                onClick={() => handleMoveItem(index, 1)}
                                aria-label="تحريك للأسفل"
                                title="تحريك للأسفل"
                                className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                              >
                                <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>

                              <button
                                type="button"
                                onClick={() => handleToggleItemActive(item.id)}
                                className={`h-8 px-2.5 inline-flex items-center gap-1 rounded-lg border text-[11px] font-medium cursor-pointer transition-colors ${
                                  item.isActive
                                    ? 'border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
                                    : 'border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] text-[#655942] dark:text-[#a89f8d]'
                                }`}
                              >
                                {item.isActive ? (
                                  <>
                                    <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>ظاهر</span>
                                  </>
                                ) : (
                                  <>
                                    <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>مخفي</span>
                                  </>
                                )}
                              </button>

                              <button
                                type="button"
                                onClick={() => handleRemoveItem(item.id)}
                                aria-label="حذف الخبر"
                                title="حذف الخبر"
                                className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-red-200 dark:border-red-500/30 bg-white dark:bg-[#13110e] text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </form>
      )}
    </div>
  );
}
