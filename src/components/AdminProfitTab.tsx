import {FormEvent, useCallback, useEffect, useMemo, useState} from 'react';
import {
  AlertCircle,
  Calculator,
  CheckCircle2,
  Layers,
  Percent,
  Plus,
  Save,
  Trash2,
} from 'lucide-react';
import {fetchAdminProfitMargin, updateAdminProfitMargin} from '../api';
import {
  applyProfitMargin,
  formatSypAmount,
  resolveProfitMarginForPrice,
  roundSypAmount,
} from '../format';
import {clearCachedSectionProducts} from './SectionProductsView';
import type {ProfitMarginMode, ProfitMarginSettings, ProfitMarginTier} from '../types';

interface AdminProfitTabProps {
  authToken: string | null;
  adminToken: string | null;
  onSessionExpired: () => void;
}

interface TierDraft {
  id: string;
  minPriceText: string;
  maxPriceText: string;
  percentText: string;
}

const PRESET_FIXED_PERCENTS = [0, 5, 10, 15, 20, 25, 30] as const;
const SAMPLE_SUPPLIER_PRICES = [100, 500, 1000, 2500, 10000] as const;

function makeTierId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `tier-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `tier-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function tierToDraft(tier: ProfitMarginTier): TierDraft {
  return {
    id: tier.id,
    minPriceText: String(tier.minPrice),
    maxPriceText: tier.maxPrice === null ? '' : String(tier.maxPrice),
    percentText: String(tier.percent),
  };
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

export function AdminProfitTab({
  authToken,
  adminToken,
  onSessionExpired,
}: AdminProfitTabProps) {
  const [mode, setMode] = useState<ProfitMarginMode>('fixed');
  const [fixedPercentText, setFixedPercentText] = useState('0');
  const [tierDrafts, setTierDrafts] = useState<TierDraft[]>([
    {id: 'tier-1', minPriceText: '0', maxPriceText: '1000', percentText: '15'},
  ]);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState<ProfitMarginSettings | null>(
    null,
  );

  const [samplePriceText, setSamplePriceText] = useState('500');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const applyServerSettings = useCallback((settings: ProfitMarginSettings) => {
    setMode(settings.mode);
    setFixedPercentText(String(settings.fixedPercent));
    setTierDrafts(
      settings.tiers.length > 0
        ? settings.tiers.map(tierToDraft)
        : [{id: makeTierId(), minPriceText: '0', maxPriceText: '1000', percentText: '15'}],
    );
    setUpdatedAt(settings.updatedAt ?? null);
    setSavedSnapshot(settings);
  }, []);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setNotice(null);
    try {
      const res = await fetchAdminProfitMargin(authToken, adminToken);
      applyServerSettings(res.settings);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر جلب إعدادات نسبة الربح';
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

  function handleAddTier() {
    setNotice(null);
    setTierDrafts((prev) => {
      let nextMin = 0;
      if (prev.length > 0) {
        const last = prev[prev.length - 1];
        const lastMax =
          last.maxPriceText.trim() !== '' ? Number(last.maxPriceText.trim()) : NaN;
        const lastMin =
          last.minPriceText.trim() !== '' ? Number(last.minPriceText.trim()) : 0;
        if (Number.isFinite(lastMax) && lastMax >= 0) {
          nextMin = roundSypAmount(lastMax + 1, 10);
        } else if (Number.isFinite(lastMin) && lastMin >= 0) {
          nextMin = roundSypAmount(lastMin + 1000, 10);
        }
      }
      return [
        ...prev,
        {
          id: makeTierId(),
          minPriceText: String(nextMin),
          maxPriceText: '',
          percentText: '10',
        },
      ];
    });
  }

  function handleDeleteTier(id: string) {
    setNotice(null);
    setTierDrafts((prev) => prev.filter((item) => item.id !== id));
  }

  function handleTierChange(
    id: string,
    field: 'minPriceText' | 'maxPriceText' | 'percentText',
    value: string,
  ) {
    setNotice(null);
    setTierDrafts((prev) =>
      prev.map((item) => (item.id === id ? {...item, [field]: value} : item)),
    );
  }

  // Live preview settings parsed safely from current form inputs
  const previewSettings = useMemo<ProfitMarginSettings>(() => {
    const fixedNum = Number(fixedPercentText.trim());
    const safeFixed =
      Number.isFinite(fixedNum) && fixedNum >= 0 && fixedNum <= 10000
        ? fixedNum
        : 0;

    const parsedTiers: ProfitMarginTier[] = [];
    for (const draft of tierDrafts) {
      const minNum = Number(draft.minPriceText.trim());
      const hasMax = draft.maxPriceText.trim() !== '';
      const maxNum = hasMax ? Number(draft.maxPriceText.trim()) : null;
      const pctNum = Number(draft.percentText.trim());
      if (
        !Number.isFinite(minNum) ||
        minNum < 0 ||
        (maxNum !== null && (!Number.isFinite(maxNum) || maxNum < minNum)) ||
        !Number.isFinite(pctNum) ||
        pctNum < 0 ||
        pctNum > 10000
      ) {
        continue;
      }
      parsedTiers.push({
        id: draft.id,
        minPrice: minNum,
        maxPrice: maxNum,
        percent: pctNum,
      });
    }

    return {
      mode,
      fixedPercent: safeFixed,
      tiers: parsedTiers,
    };
  }, [fixedPercentText, mode, tierDrafts]);

  const sampleSupplierPrice = useMemo(() => {
    const num = Number(samplePriceText.trim());
    return Number.isFinite(num) && num > 0 ? num : 0;
  }, [samplePriceText]);

  const sampleBreakdown = useMemo(() => {
    const {percent, matchedTier} = resolveProfitMarginForPrice(
      sampleSupplierPrice,
      previewSettings,
    );
    const finalPrice = applyProfitMargin(sampleSupplierPrice, previewSettings);
    const profitAmount = roundSypAmount(finalPrice - sampleSupplierPrice, 10);
    return {
      percent,
      matchedTier,
      finalPrice,
      profitAmount,
    };
  }, [previewSettings, sampleSupplierPrice]);

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    if (saving) return;

    const fixedPercent = Number(fixedPercentText.trim());
    if (
      fixedPercentText.trim() === '' ||
      !Number.isFinite(fixedPercent) ||
      fixedPercent < 0 ||
      fixedPercent > 10000
    ) {
      setNotice({
        type: 'error',
        text: 'يرجى إدخال نسبة ربح موحدة صالحة بين 0 و 10000%.',
      });
      return;
    }

    const tiersToSave: ProfitMarginTier[] = [];
    for (let i = 0; i < tierDrafts.length; i += 1) {
      const draft = tierDrafts[i];
      const minText = draft.minPriceText.trim();
      const maxText = draft.maxPriceText.trim();
      const pctText = draft.percentText.trim();

      const minPrice = Number(minText);
      const maxPrice = maxText === '' ? null : Number(maxText);
      const percent = Number(pctText);

      if (minText === '' || !Number.isFinite(minPrice) || minPrice < 0) {
        setNotice({
          type: 'error',
          text: `يرجى إدخال حد أدنى صحيح للسعر (0 أو أكثر) في الشريحة رقم ${i + 1}.`,
        });
        return;
      }

      if (maxPrice !== null && (!Number.isFinite(maxPrice) || maxPrice < minPrice)) {
        setNotice({
          type: 'error',
          text: `الحد الأعلى للسعر في الشريحة رقم ${i + 1} يجب أن يكون أكبر من أو يساوي الحد الأدنى.`,
        });
        return;
      }

      if (
        pctText === '' ||
        !Number.isFinite(percent) ||
        percent < 0 ||
        percent > 10000
      ) {
        setNotice({
          type: 'error',
          text: `يرجى إدخال نسبة ربح صحيحة (0 إلى 10000%) في الشريحة رقم ${i + 1}.`,
        });
        return;
      }

      tiersToSave.push({
        id: draft.id,
        minPrice: roundSypAmount(minPrice, 10),
        maxPrice: maxPrice !== null ? roundSypAmount(maxPrice, 10) : null,
        percent: roundSypAmount(percent, 6),
      });
    }

    if (mode === 'tiered' && tiersToSave.length === 0) {
      setNotice({
        type: 'error',
        text: 'يرجى إضافة شريحة سعر واحدة على الأقل عند تفعيل نظام الشرائح.',
      });
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      const res = await updateAdminProfitMargin(
        {
          mode,
          fixedPercent: roundSypAmount(fixedPercent, 6),
          tiers: tiersToSave,
        },
        authToken,
        adminToken,
      );
      applyServerSettings(res.settings);
      clearCachedSectionProducts();
      setNotice({
        type: 'success',
        text: res.message || 'تم حفظ إعدادات نسبة الربح وتطبيقها على المتجر بنجاح.',
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر حفظ إعدادات نسبة الربح';
      setNotice({type: 'error', text: msg});
      if (msg.includes('PIN') || msg.includes('جلسة')) {
        onSessionExpired();
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form dir="rtl" onSubmit={handleSave} className="flex flex-col gap-6">
      {/* Header + Save Action */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base sm:text-lg font-semibold text-[#161410] dark:text-[#f6f2e9]">
            إعدادات نسبة الربح
          </h2>
          <p className="text-xs text-[#655942] dark:text-[#a89f8d] mt-1">
            تُضاف نسبة الربح المئوية تلقائياً فوق سعر المورد في جميع الأقسام والطلبات،
            إما بنسبة موحدة ثابتة أو عبر شرائح أسعار.
          </p>
        </div>

        <button
          type="submit"
          disabled={saving || loading}
          className="inline-flex items-center gap-2 min-h-[42px] px-5 py-2.5 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs sm:text-sm font-semibold hover:brightness-105 disabled:opacity-50 cursor-pointer whitespace-nowrap transition-all"
        >
          <Save className="w-4 h-4" aria-hidden="true" />
          <span>{saving ? 'جارٍ الحفظ...' : 'حفظ وتطبيق'}</span>
        </button>
      </div>

      {notice && (
        <div
          role="status"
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

      {loading && !savedSnapshot ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="h-24 rounded-xl bg-[#f7f2e6]/70 dark:bg-[#151310]" />
            <div className="h-24 rounded-xl bg-[#f7f2e6]/70 dark:bg-[#151310]" />
          </div>
          <div className="h-56 rounded-xl bg-[#f7f2e6]/70 dark:bg-[#151310]" />
        </div>
      ) : (
        <>
          {/* Current Status Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 border border-[#e3d7b8] dark:border-[#d4af37]/20 rounded-xl bg-white dark:bg-[#13110e] divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-[#efe7d4] dark:divide-[#d4af37]/15">
            <div className="p-4 sm:p-5">
              <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                الوضع النشط حالياً
              </p>
              <p className="mt-1.5 text-base sm:text-lg font-semibold text-[#161410] dark:text-[#f6f2e9]">
                {savedSnapshot?.mode === 'tiered'
                  ? 'شرائح أسعار'
                  : 'نسبة موحدة ثابتة'}
              </p>
            </div>
            <div className="p-4 sm:p-5">
              <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                القيمة المعتمدة
              </p>
              <p
                dir="ltr"
                className="mt-1.5 font-[family-name:var(--font-display)] text-base sm:text-lg font-bold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums text-right"
              >
                {savedSnapshot?.mode === 'tiered'
                  ? `${savedSnapshot.tiers.length.toLocaleString('en-US')} شريحة`
                  : `${formatSypAmount(savedSnapshot?.fixedPercent ?? 0)}%`}
              </p>
            </div>
            <div className="p-4 sm:p-5">
              <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                آخر تعديل
              </p>
              <p
                dir="ltr"
                className="mt-1.5 font-mono text-xs sm:text-sm text-[#161410] dark:text-[#f6f2e9] tabular-nums text-right"
              >
                {formatDateTime(updatedAt)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Configuration Card */}
            <div className="lg:col-span-7 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] p-5 sm:p-6 flex flex-col gap-5">
              <div>
                <h3 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  طريقة احتساب نسبة الربح
                </h3>
                <p className="text-xs text-[#655942] dark:text-[#a89f8d] mt-1">
                  اختر بين تطبيق نسبة واحدة ثابتة على جميع المنتجات أو تقسيم الأسعار إلى
                  شرائح بنسب مختلفة.
                </p>
              </div>

              {/* Mode Selector */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setMode('fixed');
                    setNotice(null);
                  }}
                  className={`text-right p-4 rounded-xl border transition-all cursor-pointer flex items-start gap-3 ${
                    mode === 'fixed'
                      ? 'border-[#9a6f1a] dark:border-[#d4af37] bg-[#faf4e4]/70 dark:bg-[#1d1912]'
                      : 'border-[#e3d7b8] dark:border-[#d4af37]/20 bg-[#fcfbf8] dark:bg-[#0f0e0c] hover:border-[#cbb57e] dark:hover:border-[#d4af37]/40'
                  }`}
                >
                  <span
                    className={`w-9 h-9 rounded-lg inline-flex items-center justify-center shrink-0 ${
                      mode === 'fixed'
                        ? 'bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09]'
                        : 'bg-[#f4eedf] dark:bg-[#171410] text-[#9a6f1a] dark:text-[#d4af37]'
                    }`}
                  >
                    <Percent className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                      نسبة موحدة ثابتة
                    </div>
                    <div className="text-[11px] text-[#655942] dark:text-[#a89f8d] mt-0.5 leading-relaxed">
                      نسبة مئوية موحدة تضاف فوق سعر المورد لجميع المنتجات.
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMode('tiered');
                    setNotice(null);
                  }}
                  className={`text-right p-4 rounded-xl border transition-all cursor-pointer flex items-start gap-3 ${
                    mode === 'tiered'
                      ? 'border-[#9a6f1a] dark:border-[#d4af37] bg-[#faf4e4]/70 dark:bg-[#1d1912]'
                      : 'border-[#e3d7b8] dark:border-[#d4af37]/20 bg-[#fcfbf8] dark:bg-[#0f0e0c] hover:border-[#cbb57e] dark:hover:border-[#d4af37]/40'
                  }`}
                >
                  <span
                    className={`w-9 h-9 rounded-lg inline-flex items-center justify-center shrink-0 ${
                      mode === 'tiered'
                        ? 'bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09]'
                        : 'bg-[#f4eedf] dark:bg-[#171410] text-[#9a6f1a] dark:text-[#d4af37]'
                    }`}
                  >
                    <Layers className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                      شرائح أسعار
                    </div>
                    <div className="text-[11px] text-[#655942] dark:text-[#a89f8d] mt-0.5 leading-relaxed">
                      تحديد نسبة ربح لكل نطاق سعري (مثلاً من 0 إلى 1000 بنسبة 15%).
                    </div>
                  </div>
                </button>
              </div>

              {mode === 'fixed' ? (
                <div className="pt-2 border-t border-[#efe7d4] dark:border-[#d4af37]/15 flex flex-col gap-3">
                  <label
                    htmlFor="admin-profit-fixed-percent"
                    className="text-xs font-medium text-[#655942] dark:text-[#b7ae9c]"
                  >
                    نسبة الربح المئوية الثابتة (%)
                  </label>
                  <div className="relative">
                    <input
                      id="admin-profit-fixed-percent"
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={10000}
                      step="any"
                      dir="ltr"
                      required
                      value={fixedPercentText}
                      onChange={(e) => {
                        setFixedPercentText(e.target.value);
                        setNotice(null);
                      }}
                      className="w-full h-11 pl-10 pr-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#fcfbf8] dark:bg-[#0f0e0c] font-[family-name:var(--font-display)] text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums text-left focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                    />
                    <span
                      aria-hidden="true"
                      className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37]"
                    >
                      %
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                      اختيار سريع:
                    </span>
                    {PRESET_FIXED_PERCENTS.map((pct) => {
                      const active = Number(fixedPercentText) === pct;
                      return (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => {
                            setFixedPercentText(String(pct));
                            setNotice(null);
                          }}
                          className={`px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors tabular-nums ${
                            active
                              ? 'border-[#9a6f1a] dark:border-[#d4af37] bg-[#f4eedf] dark:bg-[#1d1912] text-[#9a6f1a] dark:text-[#d4af37]'
                              : 'border-[#e3d7b8] dark:border-[#d4af37]/20 bg-[#fcfbf8] dark:bg-[#0f0e0c] text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                          }`}
                        >
                          {pct}%
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="pt-2 border-t border-[#efe7d4] dark:border-[#d4af37]/15 flex flex-col gap-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]">
                        قائمة شرائح الأسعار ({tierDrafts.length.toLocaleString('en-US')})
                      </h4>
                      <p className="text-[11px] text-[#655942] dark:text-[#a89f8d] mt-0.5">
                        اترك حقل «إلى سعر» فارغاً لتغطية جميع الأسعار الأعلى من الحد الأدنى.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleAddTier}
                      className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-[#cbb57e] dark:border-[#d4af37]/40 bg-[#faf7ef] dark:bg-[#171410] text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] cursor-pointer whitespace-nowrap transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>إضافة شريحة</span>
                    </button>
                  </div>

                  {tierDrafts.length === 0 ? (
                    <div className="py-8 px-4 text-center rounded-xl border border-dashed border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                      <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                        لا توجد شرائح أسعار حالياً. اضغط «إضافة شريحة» لإنشاء أول شريحة.
                      </p>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-3">
                      {tierDrafts.map((tier, index) => (
                        <div
                          key={tier.id}
                          className="p-3.5 sm:p-4 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-[#fcfbf8] dark:bg-[#0f0e0c] flex flex-col gap-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37]">
                              شريحة #{index + 1}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleDeleteTier(tier.id)}
                              aria-label={`حذف الشريحة ${index + 1}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-200 dark:border-red-500/30 bg-white dark:bg-[#151310] text-[11px] font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>حذف</span>
                            </button>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <div>
                              <label
                                htmlFor={`tier-min-${tier.id}`}
                                className="block text-[11px] text-[#655942] dark:text-[#a89f8d] mb-1"
                              >
                                من سعر (SYP)
                              </label>
                              <input
                                id={`tier-min-${tier.id}`}
                                type="number"
                                inputMode="decimal"
                                min={0}
                                step="any"
                                dir="ltr"
                                required
                                value={tier.minPriceText}
                                onChange={(e) =>
                                  handleTierChange(tier.id, 'minPriceText', e.target.value)
                                }
                                placeholder="0"
                                className="w-full h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs font-semibold tabular-nums text-left text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                              />
                            </div>

                            <div>
                              <label
                                htmlFor={`tier-max-${tier.id}`}
                                className="block text-[11px] text-[#655942] dark:text-[#a89f8d] mb-1"
                              >
                                إلى سعر (SYP)
                              </label>
                              <input
                                id={`tier-max-${tier.id}`}
                                type="number"
                                inputMode="decimal"
                                min={0}
                                step="any"
                                dir="ltr"
                                value={tier.maxPriceText}
                                onChange={(e) =>
                                  handleTierChange(tier.id, 'maxPriceText', e.target.value)
                                }
                                placeholder="مفتوح (بلا حد)"
                                className="w-full h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs font-semibold tabular-nums text-left text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] placeholder:font-normal focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                              />
                            </div>

                            <div>
                              <label
                                htmlFor={`tier-pct-${tier.id}`}
                                className="block text-[11px] text-[#655942] dark:text-[#a89f8d] mb-1"
                              >
                                نسبة الربح (%)
                              </label>
                              <div className="relative">
                                <input
                                  id={`tier-pct-${tier.id}`}
                                  type="number"
                                  inputMode="decimal"
                                  min={0}
                                  max={10000}
                                  step="any"
                                  dir="ltr"
                                  required
                                  value={tier.percentText}
                                  onChange={(e) =>
                                    handleTierChange(tier.id, 'percentText', e.target.value)
                                  }
                                  placeholder="15"
                                  className="w-full h-10 pl-8 pr-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs font-semibold tabular-nums text-left text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                                />
                                <span
                                  aria-hidden="true"
                                  className="absolute left-3 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-[#9a6f1a] dark:text-[#d4af37]"
                                >
                                  %
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Live Price Simulator Card */}
            <div className="lg:col-span-5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] p-5 sm:p-6 flex flex-col gap-4">
              <div className="flex items-center gap-2 pb-3 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
                <Calculator
                  className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                  aria-hidden="true"
                />
                <h3 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  معاينة حساب السعر النهائي
                </h3>
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="profit-preview-supplier-price"
                  className="text-xs font-medium text-[#655942] dark:text-[#b7ae9c]"
                >
                  جرّب سعر المورد (SYP)
                </label>
                <input
                  id="profit-preview-supplier-price"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="any"
                  dir="ltr"
                  value={samplePriceText}
                  onChange={(e) => setSamplePriceText(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#0f0e0c] text-xs sm:text-sm font-semibold tabular-nums text-left text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                />
              </div>

              <dl className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15 text-xs sm:text-sm">
                <div className="py-2.5 flex items-center justify-between gap-3">
                  <dt className="text-[#655942] dark:text-[#a89f8d]">سعر المورد</dt>
                  <dd
                    dir="ltr"
                    className="font-[family-name:var(--font-display)] font-medium text-[#161410] dark:text-[#f6f2e9] tabular-nums"
                  >
                    {formatSypAmount(sampleSupplierPrice)} SYP
                  </dd>
                </div>

                <div className="py-2.5 flex items-center justify-between gap-3">
                  <dt className="text-[#655942] dark:text-[#a89f8d]">
                    نسبة الربح المطبقة
                  </dt>
                  <dd className="font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums">
                    <span dir="ltr">{formatSypAmount(sampleBreakdown.percent)}%</span>
                    {mode === 'tiered' && sampleBreakdown.matchedTier && (
                      <span className="text-[11px] font-normal text-[#655942] dark:text-[#a89f8d] mr-1.5">
                        ({formatSypAmount(sampleBreakdown.matchedTier.minPrice)}–
                        {sampleBreakdown.matchedTier.maxPrice === null
                          ? '∞'
                          : formatSypAmount(sampleBreakdown.matchedTier.maxPrice)}
                        )
                      </span>
                    )}
                  </dd>
                </div>

                <div className="py-2.5 flex items-center justify-between gap-3">
                  <dt className="text-[#655942] dark:text-[#a89f8d]">قيمة الربح</dt>
                  <dd
                    dir="ltr"
                    className="font-[family-name:var(--font-display)] font-medium text-emerald-700 dark:text-emerald-400 tabular-nums"
                  >
                    +{formatSypAmount(sampleBreakdown.profitAmount)} SYP
                  </dd>
                </div>

                <div className="py-2.5 flex items-center justify-between gap-3">
                  <dt className="font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    سعر البيع للعميل
                  </dt>
                  <dd
                    dir="ltr"
                    className="font-[family-name:var(--font-display)] text-base font-bold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums"
                  >
                    {formatSypAmount(sampleBreakdown.finalPrice)} SYP
                  </dd>
                </div>
              </dl>

              <div className="pt-2 border-t border-[#efe7d4] dark:border-[#d4af37]/15">
                <p className="text-[11px] font-medium text-[#655942] dark:text-[#a89f8d] mb-2">
                  أمثلة سريعة:
                </p>
                <div className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15 rounded-lg border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c] text-xs">
                  {SAMPLE_SUPPLIER_PRICES.map((base) => {
                    const {percent} = resolveProfitMarginForPrice(
                      base,
                      previewSettings,
                    );
                    const final = applyProfitMargin(base, previewSettings);
                    return (
                      <div
                        key={base}
                        className="px-3 py-2 flex items-center justify-between gap-2 tabular-nums"
                      >
                        <span dir="ltr" className="text-[#655942] dark:text-[#a89f8d]">
                          {formatSypAmount(base)} SYP
                        </span>
                        <span
                          dir="ltr"
                          className="text-[11px] font-medium text-[#9a6f1a] dark:text-[#d4af37]"
                        >
                          +{formatSypAmount(percent)}%
                        </span>
                        <span
                          dir="ltr"
                          className="font-[family-name:var(--font-display)] font-semibold text-[#161410] dark:text-[#f6f2e9]"
                        >
                          {formatSypAmount(final)} SYP
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </form>
  );
}
