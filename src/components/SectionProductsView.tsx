import {FormEvent, useCallback, useEffect, useRef, useState} from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Minus,
  Package,
  PauseCircle,
  Plus,
  RefreshCw,
  Send,
  XCircle,
} from 'lucide-react';
import {createOrder, fetchSectionProducts} from '../api';
import {
  calculateOrderTotal,
  formatSypAmount,
  roundSypAmount,
} from '../format';
import {
  getCachedSectionIconUrl,
  invalidateCachedSectionIcon,
  isSectionIconDecoded,
  markSectionIconDecoded,
  preloadSectionIcons,
} from '../sectionIconCache';
import type {
  OrderItem,
  ProductGroup,
  ProductPackageItem,
  StoreSection,
} from '../types';

const PRODUCTS_CACHE_PREFIX = 'nexin-section-products-v2:';
const memorySectionProducts = new Map<string, ProductGroup[]>();

export function clearCachedSectionProducts(): void {
  memorySectionProducts.clear();
  if (typeof window === 'undefined') return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (
        key &&
        (key.startsWith(PRODUCTS_CACHE_PREFIX) ||
          key.startsWith('nexin-section-products-v1:'))
      ) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

function readCachedSectionProducts(sectionId: string): ProductGroup[] {
  const inMem = memorySectionProducts.get(sectionId);
  if (inMem) return inMem;
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(
      `${PRODUCTS_CACHE_PREFIX}${sectionId}`,
    );
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ProductGroup[];
    if (!Array.isArray(parsed)) return [];
    memorySectionProducts.set(sectionId, parsed);
    return parsed;
  } catch {
    return [];
  }
}

function writeCachedSectionProducts(
  sectionId: string,
  groups: ProductGroup[],
): void {
  memorySectionProducts.set(sectionId, groups);
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      `${PRODUCTS_CACHE_PREFIX}${sectionId}`,
      JSON.stringify(groups),
    );
  } catch {
    // Ignore storage quota errors
  }
}

function ProductSquareImage({
  imageUrl,
  cachedUrl,
  alt,
  fallbackTitle,
  isStopped = false,
}: {
  imageUrl: string;
  cachedUrl: string;
  alt: string;
  fallbackTitle: string;
  isStopped?: boolean;
}) {
  const initialSrc = cachedUrl || imageUrl;
  const lastImageUrlRef = useRef(imageUrl);
  const [activeSrc, setActiveSrc] = useState(initialSrc);
  const [loaded, setLoaded] = useState(() =>
    Boolean(initialSrc && isSectionIconDecoded(initialSrc)),
  );
  const [failed, setFailed] = useState(!imageUrl);

  useEffect(() => {
    const next = cachedUrl || imageUrl;
    if (lastImageUrlRef.current !== imageUrl) {
      lastImageUrlRef.current = imageUrl;
      if (!imageUrl) {
        setActiveSrc('');
        setLoaded(false);
        setFailed(true);
        return;
      }
      setFailed(false);
      setActiveSrc(next);
      setLoaded(Boolean(next && isSectionIconDecoded(next)));
      return;
    }

    if (!imageUrl) {
      setFailed(true);
      return;
    }

    if (next && next !== activeSrc && (!loaded || isSectionIconDecoded(next))) {
      setFailed(false);
      setActiveSrc(next);
      setLoaded(isSectionIconDecoded(next));
    }
  }, [activeSrc, cachedUrl, imageUrl, loaded]);

  if (failed || !activeSrc) {
    return (
      <div
        className={`w-full h-full flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#f4eedf] to-[#e9dec2] dark:from-[#1b1813] dark:to-[#12100c] text-[#9a6f1a] dark:text-[#d4af37] p-2 text-center ${
          isStopped ? 'opacity-65 grayscale-[35%]' : ''
        }`}
      >
        <Package className="w-6 h-6 sm:w-7 sm:h-7" aria-hidden="true" />
        <span className="text-[11px] sm:text-xs font-medium line-clamp-2">
          {fallbackTitle}
        </span>
      </div>
    );
  }

  return (
    <>
      {!loaded && (
        <div
          aria-hidden="true"
          className="absolute inset-0 overflow-hidden bg-[#f4eedf] dark:bg-[#171410]"
        >
          <div className="nexin-shimmer-sweep absolute inset-0 bg-gradient-to-r from-transparent via-[#fffaf0]/75 dark:via-[#d4af37]/15 to-transparent" />
        </div>
      )}
      <img
        src={activeSrc}
        alt={alt}
        loading="eager"
        decoding="async"
        referrerPolicy="no-referrer"
        onLoad={() => {
          markSectionIconDecoded(activeSrc);
          setFailed(false);
          setLoaded(true);
        }}
        onError={() => {
          if (activeSrc !== imageUrl && imageUrl) {
            invalidateCachedSectionIcon(imageUrl);
            setActiveSrc(imageUrl);
            setLoaded(isSectionIconDecoded(imageUrl));
            return;
          }
          setFailed(true);
        }}
        className={`w-full h-full object-cover scale-[1.01] transition-[opacity,transform] duration-300 ease-out group-hover:scale-[1.04] ${
          isStopped ? 'grayscale-[40%]' : ''
        } ${loaded ? (isStopped ? 'opacity-65' : 'opacity-100') : 'opacity-0'}`}
      />
    </>
  );
}

interface SectionProductsViewProps {
  section: StoreSection;
  authToken: string;
  userBalanceSyp: number;
  onBack: () => void;
  onOrderCreated: (
    order: OrderItem,
    newBalanceSyp: number,
    message?: string,
  ) => void;
  onGoToDeposit?: () => void;
}

export function SectionProductsView({
  section,
  authToken,
  userBalanceSyp,
  onBack,
  onOrderCreated,
  onGoToDeposit,
}: SectionProductsViewProps) {
  const [products, setProducts] = useState<ProductGroup[]>(() =>
    readCachedSectionProducts(section.id),
  );
  const [loading, setLoading] = useState<boolean>(
    () => readCachedSectionProducts(section.id).length === 0,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [selectedPackageId, setSelectedPackageId] = useState<number | null>(
    null,
  );
  const [qtyText, setQtyText] = useState<string>('1');
  const [dynamicValues, setDynamicValues] = useState<Record<string, string>>(
    {},
  );
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [cachedImages, setCachedImages] = useState<Record<string, string>>({});

  const sectionTitle = section.title || section.name;

  const loadProducts = useCallback(
    async (isManualRefresh = false) => {
      const hasCached = readCachedSectionProducts(section.id).length > 0;
      if (isManualRefresh || hasCached) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const res = await fetchSectionProducts(authToken, section.id);
        setProducts(res.groupedProducts);
        writeCachedSectionProducts(section.id, res.groupedProducts);

        const urls = res.groupedProducts
          .map((g) => g.imageUrl)
          .filter((url) => url.length > 0);
        if (urls.length > 0) {
          const initialMap: Record<string, string> = {};
          for (const url of urls) {
            initialMap[url] = getCachedSectionIconUrl(url);
          }
          setCachedImages((prev) => ({...prev, ...initialMap}));
          void preloadSectionIcons(urls, (updates) => {
            setCachedImages((prev) => ({...prev, ...updates}));
          });
        }
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'تعذر جلب منتجات هذا القسم حالياً',
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [authToken, section.id],
  );

  useEffect(() => {
    setSelectedGroupId(null);
    setSelectedPackageId(null);
    setOrderError(null);
    setDynamicValues({});
    setQtyText('1');
    const cached = readCachedSectionProducts(section.id);
    setProducts(cached);
    setLoading(cached.length === 0);

    if (cached.length > 0) {
      const urls = cached
        .map((g) => g.imageUrl)
        .filter((url) => url.length > 0);
      if (urls.length > 0) {
        const initialMap: Record<string, string> = {};
        for (const url of urls) {
          initialMap[url] = getCachedSectionIconUrl(url);
        }
        setCachedImages((prev) => ({...prev, ...initialMap}));
      }
    }

    void loadProducts(false);
  }, [loadProducts, section.id]);

  const selectedProduct =
    products.find((g) => g.groupId === selectedGroupId) ?? null;

  const selectedPackage: ProductPackageItem | null =
    selectedProduct && selectedPackageId !== null
      ? selectedProduct.packages.find((p) => p.id === selectedPackageId) ?? null
      : null;

  function openPackageDetails(pkg: ProductPackageItem) {
    const initialQty = Math.max(1, Math.trunc(pkg.minQty || 1));
    setSelectedPackageId(pkg.id);
    setQtyText(String(initialQty));
    setDynamicValues({});
    setOrderError(null);
    if (typeof window !== 'undefined') {
      window.scrollTo({top: 0, behavior: 'smooth'});
    }
  }

  function parseSelectedQty(pkg: ProductPackageItem): {
    raw: number;
    valid: boolean;
    minQty: number;
    maxQty: number;
  } {
    const minQty = Math.max(1, Math.trunc(pkg.minQty || 1));
    const maxQty = Math.max(minQty, Math.trunc(pkg.maxQty || minQty));
    const trimmed = qtyText.trim();
    const num = Number(trimmed);
    const valid =
      trimmed.length > 0 &&
      Number.isSafeInteger(num) &&
      num >= minQty &&
      num <= maxQty;
    return {
      raw: Number.isFinite(num) ? Math.trunc(num) : 0,
      valid,
      minQty,
      maxQty,
    };
  }

  async function handleOrderSubmit(event: FormEvent) {
    event.preventDefault();
    if (!selectedPackage || submittingOrder) return;

    setOrderError(null);

    if (!selectedPackage.available) {
      setOrderError('هذه الباقة غير متوفرة للشحن حالياً');
      return;
    }

    const {raw: parsedQty, valid: qtyValid, minQty, maxQty} =
      parseSelectedQty(selectedPackage);
    if (!qtyValid) {
      setOrderError(
        `الكمية المسموحة لهذه الباقة هي من ${minQty.toLocaleString('en-US')} إلى ${maxQty.toLocaleString('en-US')}`,
      );
      return;
    }

    const cleanFields: Record<string, string> = {};
    for (const field of selectedPackage.dynamicFields) {
      const rawVal = dynamicValues[field.name] ?? '';
      const trimmed = rawVal.trim();
      if (field.required && !trimmed) {
        setOrderError(`يرجى إدخال ${field.label}`);
        return;
      }
      if (trimmed) {
        cleanFields[field.name] = trimmed;
      }
    }

    const totalCostSyp = calculateOrderTotal(selectedPackage.price, parsedQty);
    if (totalCostSyp <= 0) {
      setOrderError('إجمالي تكلفة الطلب غير صالح');
      return;
    }

    const currentBalance = roundSypAmount(userBalanceSyp, 10);
    if (currentBalance < totalCostSyp) {
      setOrderError(
        `رصيدك الحالي (${formatSypAmount(currentBalance)} SYP) غير كافٍ لإتمام هذا الطلب (${formatSypAmount(totalCostSyp)} SYP).`,
      );
      return;
    }

    setSubmittingOrder(true);
    try {
      const res = await createOrder(authToken, {
        productId: selectedPackage.id,
        qty: parsedQty,
        dynamicFields: cleanFields,
      });
      onOrderCreated(res.order, res.balanceSyp, res.message);
    } catch (err) {
      setOrderError(
        err instanceof Error
          ? err.message
          : 'تعذر إرسال الطلب، يرجى المحاولة لاحقاً',
      );
    } finally {
      setSubmittingOrder(false);
    }
  }

  // Page 3: Dedicated Package Details & Clear Order Form Page
  if (selectedProduct && selectedPackage) {
    const productImageUrl = selectedProduct.imageUrl;
    const resolvedThumb =
      (productImageUrl && cachedImages[productImageUrl]) || productImageUrl;

    const {
      raw: parsedQty,
      valid: isQtyValid,
      minQty,
      maxQty,
    } = parseSelectedQty(selectedPackage);
    const showQtyControl = selectedPackage.isAmount || maxQty > 1;
    const effectiveQty = isQtyValid
      ? parsedQty
      : parsedQty > 0
        ? parsedQty
        : minQty;
    const totalCostSyp = calculateOrderTotal(
      selectedPackage.price,
      effectiveQty,
    );
    const currentBalance = roundSypAmount(userBalanceSyp, 10);
    const hasEnoughBalance = currentBalance >= totalCostSyp;
    const remainingBalance = roundSypAmount(currentBalance - totalCostSyp, 10);

    return (
      <section
        dir="rtl"
        aria-label={`تفاصيل باقة ${selectedPackage.name}`}
        className="relative flex-1 w-full flex flex-col"
      >
        <div className="relative z-10 w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-8 sm:py-12">
          <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col gap-5">
            {/* Header */}
            <div className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="group relative w-12 h-12 rounded-xl overflow-hidden bg-[#f4eedf] dark:bg-[#171410] border border-[#e3d7b8] dark:border-[#d4af37]/25 shrink-0">
                  <ProductSquareImage
                    imageUrl={productImageUrl}
                    cachedUrl={resolvedThumb}
                    alt={selectedProduct.name}
                    fallbackTitle={selectedProduct.name}
                  />
                </div>
                <div className="min-w-0">
                  <h1 className="text-lg sm:text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
                    {selectedPackage.name}
                  </h1>
                  <p className="text-xs text-[#655942] dark:text-[#a89f8d] truncate">
                    {selectedProduct.name} · {sectionTitle}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setSelectedPackageId(null);
                  setOrderError(null);
                  if (typeof window !== 'undefined') {
                    window.scrollTo({top: 0, behavior: 'smooth'});
                  }
                }}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-2 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-medium text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                <span>الباقات</span>
              </button>
            </div>

            {/* Package Details Card */}
            <div className="rounded-2xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] p-5 sm:p-6 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  تفاصيل الباقة
                </h2>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium ${
                    selectedPackage.available
                      ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-500/30'
                      : 'text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-500/30'
                  }`}
                >
                  {selectedPackage.available ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <PauseCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span>
                    {selectedPackage.available ? 'متوفر' : 'متوقف حالياً'}
                  </span>
                </span>
              </div>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3.5 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                  <dt className="text-[#655942] dark:text-[#a89f8d]">المنتج</dt>
                  <dd className="mt-1 text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    {selectedProduct.name}
                  </dd>
                </div>

                <div className="p-3.5 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c]">
                  <dt className="text-[#655942] dark:text-[#a89f8d]">
                    {showQtyControl ? 'سعر الوحدة' : 'سعر الباقة'}
                  </dt>
                  <dd
                    dir="ltr"
                    className="mt-1 font-[family-name:var(--font-display)] text-base font-bold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums text-right"
                  >
                    {formatSypAmount(selectedPackage.price)} SYP
                  </dd>
                </div>

                {showQtyControl && (
                  <div className="sm:col-span-2 p-3.5 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c] flex items-center justify-between gap-3">
                    <dt className="text-[#655942] dark:text-[#a89f8d]">
                      الكمية المسموحة
                    </dt>
                    <dd
                      dir="ltr"
                      className="font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums"
                    >
                      {minQty.toLocaleString('en-US')} –{' '}
                      {maxQty.toLocaleString('en-US')}
                    </dd>
                  </div>
                )}
              </dl>
            </div>

            {/* Order Form Card */}
            <form
              onSubmit={handleOrderSubmit}
              className="rounded-2xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] p-5 sm:p-6 flex flex-col gap-5"
            >
              <div className="pb-3 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
                <h2 className="text-sm sm:text-base font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  بيانات الطلب
                </h2>
                <p className="mt-1 text-xs text-[#655942] dark:text-[#a89f8d]">
                  أكمل الحقول التالية بدقة ثم اضغط على زر إرسال الطلب.
                </p>
              </div>

              {orderError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200"
                >
                  <AlertCircle
                    className="w-4 h-4 shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <span>{orderError}</span>
                </div>
              )}

              {selectedPackage.dynamicFields.length > 0 && (
                <div className="flex flex-col gap-4">
                  {selectedPackage.dynamicFields.map((field) => {
                    const inputId = `order-field-${selectedPackage.id}-${field.name}`;
                    const helperText =
                      field.placeholder &&
                      field.placeholder.trim() !== field.label.trim()
                        ? field.placeholder.trim()
                        : null;
                    return (
                      <div
                        key={field.name}
                        className="p-4 rounded-xl border border-[#e8dfc8] dark:border-[#d4af37]/20 bg-[#fcfbf8] dark:bg-[#0f0e0c] space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor={inputId}
                            className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]"
                          >
                            {field.label}
                          </label>
                          {field.required ? (
                            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#f4eedf] dark:bg-[#1f1a10] text-[#9a6f1a] dark:text-[#d4af37]">
                              مطلوب
                            </span>
                          ) : (
                            <span className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                              اختياري
                            </span>
                          )}
                        </div>
                        <input
                          id={inputId}
                          type={field.type === 'number' ? 'number' : 'text'}
                          required={field.required}
                          dir="ltr"
                          value={dynamicValues[field.name] ?? ''}
                          onChange={(e) =>
                            setDynamicValues((prev) => ({
                              ...prev,
                              [field.name]: e.target.value,
                            }))
                          }
                          placeholder={field.placeholder || field.label}
                          className="w-full h-12 px-4 rounded-xl border-2 border-[#dfd1af] dark:border-[#d4af37]/35 bg-white dark:bg-[#151310] text-sm sm:text-base font-medium text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:border-[#9a6f1a] dark:focus:border-[#d4af37] transition-colors"
                        />
                        {helperText && (
                          <p className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                            {helperText}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {showQtyControl && (
                <div className="p-4 rounded-xl border border-[#e8dfc8] dark:border-[#d4af37]/20 bg-[#fcfbf8] dark:bg-[#0f0e0c] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor={`order-qty-${selectedPackage.id}`}
                      className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]"
                    >
                      الكمية المطلوبة
                    </label>
                    <span
                      dir="ltr"
                      className="text-xs font-medium text-[#655942] dark:text-[#a89f8d] tabular-nums"
                    >
                      {minQty.toLocaleString('en-US')} –{' '}
                      {maxQty.toLocaleString('en-US')}
                    </span>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        const next = Math.max(minQty, effectiveQty - 1);
                        setQtyText(String(next));
                      }}
                      disabled={effectiveQty <= minQty}
                      aria-label="إنقاص الكمية"
                      className="w-12 h-12 rounded-xl border-2 border-[#dfd1af] dark:border-[#d4af37]/35 bg-white dark:bg-[#151310] inline-flex items-center justify-center text-[#161410] dark:text-[#f6f2e9] disabled:opacity-40 cursor-pointer shrink-0"
                    >
                      <Minus className="w-4 h-4" aria-hidden="true" />
                    </button>
                    <input
                      id={`order-qty-${selectedPackage.id}`}
                      type="text"
                      inputMode="numeric"
                      dir="ltr"
                      value={qtyText}
                      onChange={(e) => {
                        const digitsOnly = e.target.value.replace(/[^\d]/g, '');
                        setQtyText(digitsOnly);
                        setOrderError(null);
                      }}
                      onBlur={() => {
                        const num = Number(qtyText.trim());
                        if (!qtyText.trim() || !Number.isFinite(num)) {
                          setQtyText(String(minQty));
                          return;
                        }
                        const clamped = Math.min(
                          maxQty,
                          Math.max(minQty, Math.trunc(num)),
                        );
                        setQtyText(String(clamped));
                      }}
                      className="flex-1 h-12 px-4 text-center rounded-xl border-2 border-[#dfd1af] dark:border-[#d4af37]/35 bg-white dark:bg-[#151310] font-[family-name:var(--font-display)] text-base font-bold text-[#161410] dark:text-[#f6f2e9] tabular-nums focus:outline-none focus:border-[#9a6f1a] dark:focus:border-[#d4af37]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const next = Math.min(maxQty, effectiveQty + 1);
                        setQtyText(String(next));
                      }}
                      disabled={effectiveQty >= maxQty}
                      aria-label="زيادة الكمية"
                      className="w-12 h-12 rounded-xl border-2 border-[#dfd1af] dark:border-[#d4af37]/35 bg-white dark:bg-[#151310] inline-flex items-center justify-center text-[#161410] dark:text-[#f6f2e9] disabled:opacity-40 cursor-pointer shrink-0"
                    >
                      <Plus className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>

                  {!isQtyValid && (
                    <p className="text-xs font-medium text-red-700 dark:text-red-400">
                      يرجى إدخال كمية بين {minQty.toLocaleString('en-US')} و{' '}
                      {maxQty.toLocaleString('en-US')}.
                    </p>
                  )}

                  <div className="pt-1 flex items-center justify-between gap-2 text-xs text-[#655942] dark:text-[#a89f8d]">
                    <span>حساب التكلفة</span>
                    <span dir="ltr" className="font-mono tabular-nums">
                      {formatSypAmount(selectedPackage.price)} ×{' '}
                      {effectiveQty.toLocaleString('en-US')} ={' '}
                      <strong className="text-[#9a6f1a] dark:text-[#d4af37]">
                        {formatSypAmount(totalCostSyp)} SYP
                      </strong>
                    </span>
                  </div>
                </div>
              )}

              {/* Price & Balance Summary */}
              <div className="rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/20 bg-[#faf7ef] dark:bg-[#171410] p-4 space-y-2.5 text-xs tabular-nums">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#655942] dark:text-[#a89f8d]">
                    سعر الوحدة
                  </span>
                  <span
                    dir="ltr"
                    className="font-[family-name:var(--font-display)] font-medium text-[#161410] dark:text-[#f6f2e9]"
                  >
                    {formatSypAmount(selectedPackage.price)} SYP
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#655942] dark:text-[#a89f8d]">
                    الكمية
                  </span>
                  <span
                    dir="ltr"
                    className="font-semibold text-[#161410] dark:text-[#f6f2e9]"
                  >
                    × {effectiveQty.toLocaleString('en-US')}
                  </span>
                </div>
                <div className="pt-2 border-t border-[#e8dfc8] dark:border-[#d4af37]/15 flex items-center justify-between gap-3">
                  <span className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    المبلغ الإجمالي
                  </span>
                  <span
                    dir="ltr"
                    className="font-[family-name:var(--font-display)] text-lg font-bold text-[#9a6f1a] dark:text-[#d4af37]"
                  >
                    {formatSypAmount(totalCostSyp)} SYP
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3 pt-1">
                  <span className="text-[#655942] dark:text-[#a89f8d]">
                    رصيدك المتاح
                  </span>
                  <span
                    dir="ltr"
                    className={`font-[family-name:var(--font-display)] font-semibold ${
                      hasEnoughBalance
                        ? 'text-[#161410] dark:text-[#f6f2e9]'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {formatSypAmount(currentBalance)} SYP
                  </span>
                </div>
                {hasEnoughBalance && (
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[#655942] dark:text-[#a89f8d]">
                      الرصيد المتبقي بعد الطلب
                    </span>
                    <span
                      dir="ltr"
                      className="font-[family-name:var(--font-display)] font-medium text-emerald-700 dark:text-emerald-400"
                    >
                      {formatSypAmount(remainingBalance)} SYP
                    </span>
                  </div>
                )}
              </div>

              {!selectedPackage.available ? (
                <div
                  role="status"
                  className="flex items-center gap-2 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-4 py-3 text-xs font-semibold text-red-700 dark:text-red-300"
                >
                  <PauseCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>هذا المنتج متوقف حالياً ولا يمكن إرسال طلب له الآن.</span>
                </div>
              ) : !hasEnoughBalance ? (
                <div className="flex flex-col gap-2.5">
                  <p className="text-xs font-medium text-red-700 dark:text-red-400">
                    رصيدك الحالي غير كافٍ لإتمام هذا الطلب.
                  </p>
                  {onGoToDeposit && (
                    <button
                      type="button"
                      onClick={onGoToDeposit}
                      className="w-full h-11 px-4 rounded-xl border border-[#d6c293] dark:border-[#d4af37]/40 bg-[#f6efe0] dark:bg-[#171410] text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] hover:brightness-95 transition-all cursor-pointer"
                    >
                      الانتقال إلى صفحة الإيداع
                    </button>
                  )}
                </div>
              ) : null}

              <button
                type="submit"
                disabled={
                  submittingOrder ||
                  !selectedPackage.available ||
                  !isQtyValid ||
                  !hasEnoughBalance
                }
                className="w-full h-13 px-5 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-base font-bold inline-flex items-center justify-center gap-2 hover:brightness-105 disabled:opacity-45 disabled:cursor-not-allowed transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] whitespace-nowrap"
              >
                <Send className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>
                  {submittingOrder ? 'جارٍ إرسال الطلب...' : 'إرسال الطلب'}
                </span>
              </button>
            </form>
          </div>
        </div>
      </section>
    );
  }

  // Page 2: Packages Selection Page (for selected product)
  if (selectedProduct) {
    const productImageUrl = selectedProduct.imageUrl;
    const resolvedThumb =
      (productImageUrl && cachedImages[productImageUrl]) || productImageUrl;

    return (
      <section
        dir="rtl"
        aria-label={selectedProduct.name}
        className="relative flex-1 w-full flex flex-col"
      >
        <div className="relative z-10 w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-8 sm:py-12">
          <div className="w-full max-w-3xl mx-auto flex-1 flex flex-col">
            <div className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="group relative w-12 h-12 rounded-xl overflow-hidden bg-[#f4eedf] dark:bg-[#171410] border border-[#e3d7b8] dark:border-[#d4af37]/25 shrink-0">
                  <ProductSquareImage
                    imageUrl={productImageUrl}
                    cachedUrl={resolvedThumb}
                    alt={selectedProduct.name}
                    fallbackTitle={selectedProduct.name}
                  />
                </div>
                <div className="min-w-0">
                  <h1 className="text-lg sm:text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
                    {selectedProduct.name}
                  </h1>
                  <p className="text-xs text-[#655942] dark:text-[#a89f8d] tabular-nums truncate">
                    {sectionTitle} ·{' '}
                    {selectedProduct.packagesCount.toLocaleString('en-US')} باقة
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setSelectedGroupId(null);
                  setSelectedPackageId(null);
                  setOrderError(null);
                  if (typeof window !== 'undefined') {
                    window.scrollTo({top: 0, behavior: 'smooth'});
                  }
                }}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-2 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-medium text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                <span>المنتجات</span>
              </button>
            </div>

            <div className="pt-6 flex flex-col gap-4">
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  اختر الباقة لعرض التفاصيل وإرسال الطلب
                </h2>
                <span className="text-xs text-[#655942] dark:text-[#a89f8d] tabular-nums">
                  {selectedProduct.availablePackagesCount > 0 ? (
                    <>
                      متوفر{' '}
                      {selectedProduct.availablePackagesCount.toLocaleString('en-US')}{' '}
                      من {selectedProduct.packagesCount.toLocaleString('en-US')}
                    </>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-semibold text-red-700 dark:text-red-400">
                      <PauseCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>متوقف حالياً</span>
                    </span>
                  )}
                </span>
              </div>

              {selectedProduct.packages.length === 0 ? (
                <p className="py-10 text-sm text-[#655942] dark:text-[#a89f8d] text-center">
                  لا توجد باقات متاحة لهذا المنتج حالياً
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {selectedProduct.packages.map((pkg) => {
                    const minQty = Math.max(1, Math.trunc(pkg.minQty || 1));
                    const maxQty = Math.max(
                      minQty,
                      Math.trunc(pkg.maxQty || minQty),
                    );
                    const hasQtyRange = pkg.isAmount || maxQty > 1;
                    return (
                      <button
                        key={pkg.id}
                        type="button"
                        onClick={() => openPackageDetails(pkg)}
                        className={`group text-right p-4 rounded-2xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] hover:bg-[#faf4e4]/45 dark:hover:bg-[#1b1710]/70 transition-all duration-150 cursor-pointer flex items-center justify-between gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] ${
                          !pkg.available ? 'opacity-75' : ''
                        }`}
                      >
                        <div className="min-w-0 flex flex-col gap-1">
                          <span className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
                            {pkg.name}
                          </span>
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span
                              className={`inline-flex items-center gap-1 font-medium ${
                                pkg.available
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-700 dark:text-red-400'
                              }`}
                            >
                              {pkg.available ? (
                                <CheckCircle2
                                  className="w-3.5 h-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                              ) : (
                                <PauseCircle
                                  className="w-3.5 h-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                              )}
                              <span>
                                {pkg.available ? 'متوفر' : 'متوقف حالياً'}
                              </span>
                            </span>
                            {hasQtyRange && (
                              <span className="text-[#655942] dark:text-[#a89f8d] tabular-nums">
                                · الكمية {minQty.toLocaleString('en-US')}–
                                {maxQty.toLocaleString('en-US')}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="shrink-0 flex items-center gap-2.5">
                          <div
                            dir="ltr"
                            className="font-[family-name:var(--font-display)] text-sm font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums"
                          >
                            {formatSypAmount(pkg.price)} SYP
                          </div>
                          <ArrowLeft
                            className="w-4 h-4 text-[#9b8f77] group-hover:text-[#9a6f1a] dark:group-hover:text-[#d4af37] transition-colors shrink-0"
                            aria-hidden="true"
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>
    );
  }

  // Page 1: Products Grid Page
  return (
    <section
      dir="rtl"
      aria-label={sectionTitle}
      className="relative flex-1 w-full flex flex-col"
    >
      <div className="relative z-10 w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-8 sm:py-12">
        <div className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex items-center justify-between gap-4">
          <div className="flex items-baseline gap-3 min-w-0">
            <h1 className="text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
              {sectionTitle}
            </h1>
            {!(loading && products.length === 0) && !error && (
              <span className="text-xs font-medium text-[#655942] dark:text-[#a89f8d] tabular-nums whitespace-nowrap">
                {products.length.toLocaleString('en-US')} منتج
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadProducts(true)}
              disabled={loading || refreshing}
              aria-label="تحديث المنتجات"
              title="تحديث"
              className="inline-flex items-center justify-center w-[38px] h-[38px] rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] disabled:opacity-50 transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`w-4 h-4 ${loading || refreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-2 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-medium text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] transition-colors cursor-pointer whitespace-nowrap"
            >
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              <span>الأقسام</span>
            </button>
          </div>
        </div>

        {loading && products.length === 0 ? (
          <div className="pt-6 grid grid-cols-3 gap-x-3 gap-y-6 sm:gap-x-5 sm:gap-y-8 lg:gap-x-7 lg:gap-y-9">
            {[0, 1, 2, 3, 4, 5].map((skeleton) => (
              <div
                key={skeleton}
                className="flex flex-col pb-3 sm:pb-4 border-b border-[#efe7d4]/80 dark:border-[#d4af37]/15"
              >
                <div className="relative aspect-square w-full overflow-hidden rounded-[18%] bg-[#efe7d4]/70 dark:bg-[#1b1813]">
                  <div className="nexin-shimmer-sweep absolute inset-0 bg-gradient-to-r from-transparent via-[#fffaf0]/75 dark:via-[#d4af37]/15 to-transparent" />
                </div>
                <div className="pt-2.5 sm:pt-3 flex flex-col gap-1.5">
                  <div className="h-3.5 w-2/3 rounded bg-[#efe7d4]/75 dark:bg-[#1b1813] animate-pulse" />
                  <div className="h-3 w-1/2 rounded bg-[#efe7d4]/55 dark:bg-[#1b1813]/70 animate-pulse" />
                </div>
              </div>
            ))}
          </div>
        ) : error && products.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center py-12 text-center gap-4">
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200 max-w-md"
            >
              <AlertCircle
                className="w-4 h-4 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadProducts(true)}
              className="min-h-[40px] px-4 py-2 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 transition-all cursor-pointer whitespace-nowrap"
            >
              إعادة المحاولة
            </button>
          </div>
        ) : products.length === 0 ? (
          <div className="flex-1 flex items-center justify-center py-12">
            <p className="text-sm text-[#655942] dark:text-[#a89f8d] text-center">
              لا توجد منتجات متاحة في هذا القسم حالياً
            </p>
          </div>
        ) : (
          <div className="pt-6 grid grid-cols-3 gap-x-3 gap-y-6 sm:gap-x-5 sm:gap-y-8 lg:gap-x-7 lg:gap-y-9">
            {products.map((product) => {
              const resolvedImageUrl =
                (product.imageUrl && cachedImages[product.imageUrl]) ||
                product.imageUrl;
              const isProductStopped = product.availablePackagesCount === 0;

              return (
                <button
                  key={product.groupId}
                  type="button"
                  onClick={() => {
                    setSelectedGroupId(product.groupId);
                    setSelectedPackageId(null);
                    setOrderError(null);
                    if (typeof window !== 'undefined') {
                      window.scrollTo({top: 0, behavior: 'smooth'});
                    }
                  }}
                  className="nexin-card-enter group text-right flex flex-col pb-3 sm:pb-4 border-b border-[#efe7d4]/80 dark:border-[#d4af37]/15 min-w-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] rounded-xl"
                >
                  <div className="relative aspect-square w-full overflow-hidden rounded-[18%] bg-[#f4eedf] dark:bg-[#171410]">
                    <ProductSquareImage
                      imageUrl={product.imageUrl}
                      cachedUrl={resolvedImageUrl}
                      alt={product.name}
                      fallbackTitle={product.name}
                      isStopped={isProductStopped}
                    />
                    {isProductStopped && (
                      <span className="absolute top-2 right-2 z-10 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-600/95 text-white text-[10px] sm:text-[11px] font-semibold shadow-xs">
                        <PauseCircle className="w-3 h-3 shrink-0" aria-hidden="true" />
                        <span>متوقف حالياً</span>
                      </span>
                    )}
                  </div>

                  <div className="pt-2.5 sm:pt-3 flex flex-col gap-1 min-w-0 w-full">
                    <h2 className="text-xs sm:text-sm md:text-base font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
                      {product.name}
                    </h2>
                    <p className="text-[11px] sm:text-xs text-[#655942] dark:text-[#a89f8d] tabular-nums truncate">
                      {!isProductStopped ? (
                        <span className="inline-flex items-center gap-1">
                          <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                            متوفر
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            الباقات:{' '}
                            <strong className="font-semibold text-[#161410] dark:text-[#f6f2e9]">
                              {product.packagesCount.toLocaleString('en-US')}
                            </strong>
                          </span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-semibold text-red-700 dark:text-red-400">
                          <PauseCircle className="w-3 h-3 shrink-0" aria-hidden="true" />
                          <span>متوقف حالياً</span>
                        </span>
                      )}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
