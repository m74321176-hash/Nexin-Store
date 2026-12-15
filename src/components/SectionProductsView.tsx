import {FormEvent, useCallback, useEffect, useState} from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Minus,
  Package,
  Plus,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import {createOrder, fetchSectionProducts} from '../api';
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

const PRODUCTS_CACHE_PREFIX = 'nexin-section-products-v1:';
const memorySectionProducts = new Map<string, ProductGroup[]>();

export function clearCachedSectionProducts(): void {
  memorySectionProducts.clear();
  if (typeof window === 'undefined') return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(PRODUCTS_CACHE_PREFIX)) {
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
}: {
  imageUrl: string;
  cachedUrl: string;
  alt: string;
  fallbackTitle: string;
}) {
  const [activeSrc, setActiveSrc] = useState(() => cachedUrl || imageUrl);
  const [loaded, setLoaded] = useState(() =>
    Boolean(activeSrc && isSectionIconDecoded(activeSrc)),
  );
  const [failed, setFailed] = useState(!imageUrl);

  useEffect(() => {
    if (!imageUrl) {
      setFailed(true);
      return;
    }
    setFailed(false);
    const next = cachedUrl || imageUrl;
    if (next !== activeSrc && (!loaded || isSectionIconDecoded(next))) {
      setActiveSrc(next);
      setLoaded(isSectionIconDecoded(next));
    }
  }, [activeSrc, cachedUrl, imageUrl, loaded]);

  if (failed || !activeSrc) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#f4eedf] to-[#e9dec2] dark:from-[#1b1813] dark:to-[#12100c] text-[#9a6f1a] dark:text-[#d4af37] p-2 text-center">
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
          loaded ? 'opacity-100' : 'opacity-0'
        }`}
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
  const [qty, setQty] = useState<number>(1);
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
    setQty(1);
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
    selectedProduct?.packages.find((p) => p.id === selectedPackageId) ??
    selectedProduct?.packages.find((p) => p.available) ??
    selectedProduct?.packages[0] ??
    null;

  function selectPackage(pkg: ProductPackageItem) {
    setSelectedPackageId(pkg.id);
    setQty(Math.max(1, pkg.minQty));
    setOrderError(null);
  }

  async function handleOrderSubmit(event: FormEvent) {
    event.preventDefault();
    if (!selectedPackage || submittingOrder) return;

    setOrderError(null);

    if (!selectedPackage.available) {
      setOrderError('هذه الباقة غير متوفرة للشحن حالياً');
      return;
    }

    const minQty = Math.max(1, selectedPackage.minQty);
    const maxQty = Math.max(minQty, selectedPackage.maxQty);
    if (qty < minQty || qty > maxQty) {
      setOrderError(
        `الكمية المسموحة لهذه الباقة هي من ${minQty} إلى ${maxQty}`,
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

    const totalCostSyp = Math.round(selectedPackage.price * qty);
    if (userBalanceSyp < totalCostSyp) {
      setOrderError(
        `رصيدك الحالي (${userBalanceSyp.toLocaleString('en-US')} SYP) غير كافٍ لإتمام هذا الطلب (${totalCostSyp.toLocaleString('en-US')} SYP).`,
      );
      return;
    }

    setSubmittingOrder(true);
    try {
      const res = await createOrder(authToken, {
        productId: selectedPackage.id,
        qty,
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

  if (selectedProduct) {
    const productImageUrl = selectedProduct.imageUrl;
    const resolvedThumb =
      (productImageUrl && cachedImages[productImageUrl]) || productImageUrl;

    const minQty = selectedPackage ? Math.max(1, selectedPackage.minQty) : 1;
    const maxQty = selectedPackage
      ? Math.max(minQty, selectedPackage.maxQty)
      : 1;
    const showQtyControl = Boolean(
      selectedPackage && (selectedPackage.isAmount || maxQty > 1),
    );
    const totalCostSyp = selectedPackage
      ? Math.round(selectedPackage.price * qty)
      : 0;
    const hasEnoughBalance = userBalanceSyp >= totalCostSyp;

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
                  اختر الباقة
                </h2>
                <span className="text-xs text-[#655942] dark:text-[#a89f8d] tabular-nums">
                  متوفر{' '}
                  {selectedProduct.availablePackagesCount.toLocaleString('en-US')}{' '}
                  من {selectedProduct.packagesCount.toLocaleString('en-US')}
                </span>
              </div>

              {selectedProduct.packages.length === 0 ? (
                <p className="py-10 text-sm text-[#655942] dark:text-[#a89f8d] text-center">
                  لا توجد باقات متاحة لهذا المنتج حالياً
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {selectedProduct.packages.map((pkg) => {
                    const isSelected = selectedPackage?.id === pkg.id;
                    return (
                      <button
                        key={pkg.id}
                        type="button"
                        onClick={() => selectPackage(pkg)}
                        className={`text-right p-4 rounded-2xl border transition-all duration-150 cursor-pointer flex items-center justify-between gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] ${
                          isSelected
                            ? 'border-[#9a6f1a] dark:border-[#d4af37] bg-[#faf4e4] dark:bg-[#1b1710] shadow-xs'
                            : 'border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] hover:border-[#c89b3c] dark:hover:border-[#d4af37]/45'
                        } ${!pkg.available ? 'opacity-70' : ''}`}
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
                                <XCircle
                                  className="w-3.5 h-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                              )}
                              <span>
                                {pkg.availabilityLabel ||
                                  (pkg.available ? 'متوفر' : 'غير متوفر')}
                              </span>
                            </span>
                            {(pkg.isAmount || pkg.maxQty > 1) && (
                              <span className="text-[#655942] dark:text-[#a89f8d] tabular-nums">
                                · الكمية {pkg.minQty}–{pkg.maxQty}
                              </span>
                            )}
                          </div>
                        </div>

                        <div
                          dir="ltr"
                          className="shrink-0 font-[family-name:var(--font-display)] text-sm font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums"
                        >
                          {pkg.price.toLocaleString('en-US')} SYP
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {selectedPackage && (
                <form
                  onSubmit={handleOrderSubmit}
                  className="mt-2 rounded-2xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] p-5 sm:p-6 flex flex-col gap-4"
                >
                  <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37]">
                        بيانات الطلب المطلوبة
                      </p>
                      <p className="mt-0.5 text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
                        {selectedProduct.name} — {selectedPackage.name}
                      </p>
                    </div>
                    <span
                      dir="ltr"
                      className="font-[family-name:var(--font-display)] text-base font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums shrink-0"
                    >
                      {totalCostSyp.toLocaleString('en-US')} SYP
                    </span>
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

                  {selectedPackage.dynamicFields.map((field) => {
                    const inputId = `order-field-${selectedPackage.id}-${field.name}`;
                    return (
                      <div key={field.name}>
                        <label
                          htmlFor={inputId}
                          className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c] mb-1.5"
                        >
                          {field.label}
                          {field.required && (
                            <span className="text-[#9a6f1a] dark:text-[#d4af37] mr-1">
                              *
                            </span>
                          )}
                        </label>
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
                          className="w-full h-12 px-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#fcfbf8] dark:bg-[#171410] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                        />
                      </div>
                    );
                  })}

                  {showQtyControl && (
                    <div>
                      <label
                        htmlFor={`order-qty-${selectedPackage.id}`}
                        className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c] mb-1.5"
                      >
                        الكمية ({minQty} – {maxQty})
                      </label>
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setQty((prev) => Math.max(minQty, prev - 1))}
                          disabled={qty <= minQty}
                          aria-label="إنقاص الكمية"
                          className="w-10 h-10 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#fcfbf8] dark:bg-[#171410] inline-flex items-center justify-center text-[#161410] dark:text-[#f6f2e9] disabled:opacity-40 cursor-pointer"
                        >
                          <Minus className="w-4 h-4" aria-hidden="true" />
                        </button>
                        <input
                          id={`order-qty-${selectedPackage.id}`}
                          type="number"
                          min={minQty}
                          max={maxQty}
                          dir="ltr"
                          value={qty}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            if (Number.isFinite(val)) {
                              setQty(
                                Math.min(maxQty, Math.max(minQty, Math.round(val))),
                              );
                            }
                          }}
                          className="w-20 h-10 text-center rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#fcfbf8] dark:bg-[#171410] font-[family-name:var(--font-display)] text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                        />
                        <button
                          type="button"
                          onClick={() => setQty((prev) => Math.min(maxQty, prev + 1))}
                          disabled={qty >= maxQty}
                          aria-label="زيادة الكمية"
                          className="w-10 h-10 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#fcfbf8] dark:bg-[#171410] inline-flex items-center justify-center text-[#161410] dark:text-[#f6f2e9] disabled:opacity-40 cursor-pointer"
                        >
                          <Plus className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#faf7ef] dark:bg-[#171410] px-4 py-3 flex items-center justify-between gap-3 text-xs tabular-nums">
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
                      {userBalanceSyp.toLocaleString('en-US')} SYP
                    </span>
                  </div>

                  {!selectedPackage.available ? (
                    <p className="text-xs text-red-700 dark:text-red-400">
                      هذه الباقة غير متوفرة للشحن حالياً.
                    </p>
                  ) : !hasEnoughBalance ? (
                    <div className="flex flex-col gap-2.5">
                      <p className="text-xs text-red-700 dark:text-red-400">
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
                      !hasEnoughBalance
                    }
                    className="w-full h-12 px-4 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-45 disabled:cursor-not-allowed transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] whitespace-nowrap"
                  >
                    {submittingOrder ? 'جارٍ إرسال الطلب...' : 'إرسال الطلب'}
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      </section>
    );
  }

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

              return (
                <button
                  key={product.groupId}
                  type="button"
                  onClick={() => {
                    setSelectedGroupId(product.groupId);
                    const firstAvailable =
                      product.packages.find((p) => p.available) ??
                      product.packages[0] ??
                      null;
                    setSelectedPackageId(firstAvailable?.id ?? null);
                    setQty(Math.max(1, firstAvailable?.minQty ?? 1));
                    setOrderError(null);
                  }}
                  className="nexin-card-enter group text-right flex flex-col pb-3 sm:pb-4 border-b border-[#efe7d4]/80 dark:border-[#d4af37]/15 min-w-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] rounded-xl"
                >
                  <div className="relative aspect-square w-full overflow-hidden rounded-[18%] bg-[#f4eedf] dark:bg-[#171410]">
                    <ProductSquareImage
                      imageUrl={product.imageUrl}
                      cachedUrl={resolvedImageUrl}
                      alt={product.name}
                      fallbackTitle={product.name}
                    />
                  </div>

                  <div className="pt-2.5 sm:pt-3 flex flex-col gap-1 min-w-0 w-full">
                    <h2 className="text-xs sm:text-sm md:text-base font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
                      {product.name}
                    </h2>
                    <p className="text-[11px] sm:text-xs text-[#655942] dark:text-[#a89f8d] tabular-nums truncate">
                      {product.availablePackagesCount > 0 ? (
                        <>
                          الباقات:{' '}
                          <strong className="font-semibold text-[#161410] dark:text-[#f6f2e9]">
                            {product.packagesCount.toLocaleString('en-US')}
                          </strong>
                        </>
                      ) : (
                        <span className="text-red-700 dark:text-red-400">
                          غير متوفر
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
