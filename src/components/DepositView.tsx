import {FormEvent, useCallback, useEffect, useMemo, useState} from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
} from 'lucide-react';
import {createDeposit, fetchPaymentMethods} from '../api';
import {roundSypAmount} from '../format';
import type {PaymentMethod} from '../types';

interface DepositViewProps {
  authToken: string;
  onDepositUpdated?: () => void;
  onViewHistory?: () => void;
}

const CACHED_PAYMENT_METHODS_KEY = 'nexin-cached-payment-methods-v1';

function readCachedPaymentMethods(): PaymentMethod[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CACHED_PAYMENT_METHODS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as PaymentMethod[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeCachedPaymentMethods(methods: PaymentMethod[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      CACHED_PAYMENT_METHODS_KEY,
      JSON.stringify(methods),
    );
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function DepositView({
  authToken,
  onDepositUpdated,
  onViewHistory,
}: DepositViewProps) {
  const [methods, setMethods] = useState<PaymentMethod[]>(() =>
    readCachedPaymentMethods(),
  );
  const [methodsLoading, setMethodsLoading] = useState(
    () => readCachedPaymentMethods().length === 0,
  );
  const [methodsError, setMethodsError] = useState<string | null>(null);
  const [usdExchangeRate, setUsdExchangeRate] = useState<number | null>(null);
  const [selectedMethodId, setSelectedMethodId] = useState<string | null>(null);
  const [failedIcons, setFailedIcons] = useState<Record<string, boolean>>({});

  const [amountInput, setAmountInput] = useState('');
  const [txIdInput, setTxIdInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);
  const [copiedAddress, setCopiedAddress] = useState(false);

  const loadMethods = useCallback(async () => {
    const hasCached = readCachedPaymentMethods().length > 0;
    if (!hasCached) {
      setMethodsLoading(true);
    }
    setMethodsError(null);
    try {
      const res = await fetchPaymentMethods(authToken);
      setMethods(res.paymentMethods);
      setUsdExchangeRate(
        res.usdExchangeRate && res.usdExchangeRate > 0
          ? res.usdExchangeRate
          : null,
      );
      writeCachedPaymentMethods(res.paymentMethods);
      setSelectedMethodId((prev) =>
        prev && res.paymentMethods.some((m) => m.id === prev) ? prev : null,
      );
    } catch (err) {
      if (!hasCached) {
        setMethodsError(
          err instanceof Error ? err.message : 'تعذر جلب طرق الإيداع المتاحة',
        );
      }
    } finally {
      setMethodsLoading(false);
    }
  }, [authToken]);

  useEffect(() => {
    void loadMethods();
  }, [loadMethods]);

  const selectedMethod = useMemo(
    () => methods.find((m) => m.id === selectedMethodId) ?? null,
    [methods, selectedMethodId],
  );

  const amountField = useMemo(
    () => selectedMethod?.depositFields.find((f) => f.name === 'amount'),
    [selectedMethod],
  );

  const txIdField = useMemo(
    () => selectedMethod?.depositFields.find((f) => f.name === 'txId'),
    [selectedMethod],
  );

  function handleSelectMethod(methodId: string) {
    setSelectedMethodId(methodId);
    setAmountInput('');
    setTxIdInput('');
    setSubmitError(null);
    setSubmitSuccess(null);
    setCopiedAddress(false);
  }

  function handleBackToMethods() {
    setSelectedMethodId(null);
    setAmountInput('');
    setTxIdInput('');
    setSubmitError(null);
    setSubmitSuccess(null);
    setCopiedAddress(false);
  }

  async function handleCopyAddress(address: string) {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopiedAddress(true);
      window.setTimeout(() => setCopiedAddress(false), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!selectedMethod || submitting) return;

    const amountNum = Number(amountInput);
    const trimmedTxId = txIdInput.trim();
    const minAmount = amountField?.min ?? selectedMethod.minAmount;
    const maxAmount = amountField?.max ?? selectedMethod.maxAmount;
    const minTxLen = txIdField?.minLength ?? 3;
    const maxTxLen = txIdField?.maxLength ?? 120;

    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      setSubmitError('يرجى إدخال مبلغ إيداع صحيح');
      return;
    }
    if (minAmount > 0 && amountNum < minAmount) {
      setSubmitError(
        `الحد الأدنى للإيداع بهذه الطريقة هو ${minAmount.toLocaleString('en-US')} ${selectedMethod.currency}`,
      );
      return;
    }
    if (maxAmount > 0 && amountNum > maxAmount) {
      setSubmitError(
        `الحد الأقصى للإيداع بهذه الطريقة هو ${maxAmount.toLocaleString('en-US')} ${selectedMethod.currency}`,
      );
      return;
    }
    if (trimmedTxId.length < minTxLen || trimmedTxId.length > maxTxLen) {
      setSubmitError(
        `رقم العملية يجب أن يكون بين ${minTxLen} و${maxTxLen} محرفاً`,
      );
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    setSubmitSuccess(null);
    try {
      const res = await createDeposit(authToken, {
        methodId: selectedMethod.id,
        amount: amountNum,
        txId: trimmedTxId,
      });
      setAmountInput('');
      setTxIdInput('');
      const refTag = res.deposit.localOrderNumber || res.deposit.depositNumber;
      setSubmitSuccess(
        res.message ||
          `تم إرسال طلب الإيداع بنجاح — رقم الطلب ${refTag}`,
      );
      onDepositUpdated?.();
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : 'تعذر إرسال طلب الإيداع، يرجى المحاولة لاحقاً',
      );
    } finally {
      setSubmitting(false);
    }
  }

  const parsedAmount = Number(amountInput);
  const selectedCurrency = selectedMethod?.currency?.trim().toUpperCase() || 'SYP';
  const effectiveExchangeRate = useMemo(() => {
    if (!selectedMethod || selectedCurrency === 'SYP') return null;
    if (selectedCurrency === 'USD') {
      if (usdExchangeRate && usdExchangeRate > 0) return usdExchangeRate;
      return selectedMethod.rate && selectedMethod.rate > 0
        ? selectedMethod.rate
        : null;
    }
    // USDT and other currencies never auto-apply USD rate; use method rate only if provided
    return selectedMethod.rate && selectedMethod.rate > 0
      ? selectedMethod.rate
      : null;
  }, [selectedMethod, selectedCurrency, usdExchangeRate]);

  const previewAdded = useMemo(() => {
    if (!selectedMethod || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      return null;
    }
    const exactOriginal = roundSypAmount(parsedAmount, 10);
    if (selectedCurrency === 'SYP') {
      return {amount: exactOriginal, currency: 'SYP'};
    }
    if (effectiveExchangeRate && effectiveExchangeRate > 0) {
      return {
        amount: roundSypAmount(exactOriginal * effectiveExchangeRate, 10),
        currency: 'SYP',
      };
    }
    return {amount: exactOriginal, currency: selectedCurrency};
  }, [selectedMethod, parsedAmount, selectedCurrency, effectiveExchangeRate]);

  if (selectedMethod) {
    const selectedTitle = selectedMethod.nameAr || selectedMethod.name;
    const iconFailed = Boolean(failedIcons[selectedMethod.id]);

    return (
      <section
        dir="rtl"
        aria-label={selectedTitle}
        className="relative w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-8 sm:py-12"
      >
        <div className="w-full max-w-4xl mx-auto flex-1 flex flex-col">
          <div className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-11 h-11 rounded-xl bg-[#f4eedf] dark:bg-[#1a1712] border border-[#e3d7b8] dark:border-[#d4af37]/25 flex items-center justify-center overflow-hidden shrink-0">
                {selectedMethod.icon && !iconFailed ? (
                  <img
                    src={selectedMethod.icon}
                    alt={selectedTitle}
                    referrerPolicy="no-referrer"
                    onError={() =>
                      setFailedIcons((prev) => ({
                        ...prev,
                        [selectedMethod.id]: true,
                      }))
                    }
                    className="w-full h-full object-contain p-1.5"
                  />
                ) : (
                  <CreditCard
                    className="w-5 h-5 text-[#9a6f1a] dark:text-[#d4af37]"
                    aria-hidden="true"
                  />
                )}
              </div>
              <div className="min-w-0">
                <h1 className="text-lg sm:text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
                  {selectedTitle}
                </h1>
                <p className="text-xs text-[#655942] dark:text-[#a89f8d] tabular-nums truncate">
                  {selectedMethod.name !== selectedTitle ? `${selectedMethod.name} · ` : ''}
                  <span dir="ltr">{selectedMethod.currency}</span>
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleBackToMethods}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-medium text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              <span>طرق الإيداع</span>
            </button>
          </div>

          <div className="pt-7 grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8 items-start">
            <div className="lg:col-span-5 rounded-2xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] p-5 sm:p-6 flex flex-col gap-5">
              <div>
                <p className="text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37]">
                  بيانات التحويل
                </p>
                {selectedMethod.detailsText && (
                  <p className="mt-2 text-xs sm:text-sm leading-relaxed text-[#655942] dark:text-[#b7ae9c]">
                    {selectedMethod.detailsText}
                  </p>
                )}
              </div>

              {selectedMethod.paymentAddress && (
                <div className="p-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-[#faf7ef] dark:bg-[#171410] flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <span className="block text-[11px] text-[#655942] dark:text-[#a89f8d]">
                      عنوان / رقم الدفع
                    </span>
                    <span
                      dir="ltr"
                      className="mt-0.5 block font-mono text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums truncate select-all"
                    >
                      {selectedMethod.paymentAddress}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopyAddress(selectedMethod.paymentAddress)}
                    className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#13110e] text-xs font-medium text-[#9a6f1a] dark:text-[#d4af37] hover:brightness-95 transition-all cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    {copiedAddress ? (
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

              <dl className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15 text-xs tabular-nums">
                <div className="py-3 flex items-center justify-between gap-3">
                  <dt className="text-[#655942] dark:text-[#a89f8d]">الحد الأدنى</dt>
                  <dd dir="ltr" className="font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    {selectedMethod.minAmount.toLocaleString('en-US')} {selectedMethod.currency}
                  </dd>
                </div>
                <div className="py-3 flex items-center justify-between gap-3">
                  <dt className="text-[#655942] dark:text-[#a89f8d]">الحد الأقصى</dt>
                  <dd dir="ltr" className="font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    {selectedMethod.maxAmount.toLocaleString('en-US')} {selectedMethod.currency}
                  </dd>
                </div>
                <div className="py-3 flex items-center justify-between gap-3">
                  <dt className="text-[#655942] dark:text-[#a89f8d]">الرسوم</dt>
                  <dd className="font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    {selectedMethod.feesEnabled && selectedMethod.feePercent > 0
                      ? `${selectedMethod.feePercent}%`
                      : 'بدون رسوم (0%)'}
                  </dd>
                </div>
                {effectiveExchangeRate && selectedCurrency !== 'SYP' && (
                  <div className="py-3 flex items-center justify-between gap-3">
                    <dt className="text-[#655942] dark:text-[#a89f8d]">سعر الصرف المعتمد</dt>
                    <dd dir="ltr" className="font-semibold text-[#9a6f1a] dark:text-[#d4af37]">
                      1 {selectedCurrency} = {effectiveExchangeRate.toLocaleString('en-US')} SYP
                    </dd>
                  </div>
                )}
              </dl>
            </div>

            <form
              onSubmit={handleSubmit}
              className="lg:col-span-7 rounded-2xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] p-5 sm:p-6 flex flex-col gap-4"
            >
              <div>
                <p className="text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37]">
                  تأكيد الإيداع
                </p>
                <p className="mt-1 text-xs text-[#655942] dark:text-[#a89f8d]">
                  أدخل المبلغ ورقم العملية لإرسال الطلب ومراجعته.
                </p>
              </div>

              {submitError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{submitError}</span>
                </div>
              )}

              {submitSuccess && (
                <div
                  role="status"
                  className="flex flex-col gap-2.5 rounded-xl border border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/90 dark:bg-emerald-950/30 px-4 py-3 text-xs text-emerald-800 dark:text-emerald-200"
                >
                  <div className="flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{submitSuccess}</span>
                  </div>
                  {onViewHistory && (
                    <div>
                      <button
                        type="button"
                        onClick={onViewHistory}
                        className="text-xs font-semibold underline hover:opacity-80 cursor-pointer"
                      >
                        عرض سجل الإيداع
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div>
                <label
                  htmlFor="deposit-amount"
                  className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c] mb-1.5"
                >
                  {amountField?.label || 'المبلغ'}{' '}
                  <span dir="ltr" className="text-[#9a6f1a] dark:text-[#d4af37]">
                    ({selectedMethod.currency})
                  </span>
                </label>
                <div className="relative flex items-center">
                  <input
                    id="deposit-amount"
                    type="number"
                    step="any"
                    min={amountField?.min ?? selectedMethod.minAmount}
                    max={amountField?.max ?? selectedMethod.maxAmount}
                    required={amountField?.required ?? true}
                    dir="ltr"
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    placeholder={`${selectedMethod.minAmount} - ${selectedMethod.maxAmount}`}
                    className="w-full h-12 pl-3 pr-16 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#fcfbf8] dark:bg-[#171410] font-[family-name:var(--font-display)] text-sm font-medium text-[#161410] dark:text-[#f6f2e9] tabular-nums placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                  <span
                    dir="ltr"
                    className="pointer-events-none absolute right-3.5 text-xs font-semibold tracking-wider text-[#9a6f1a] dark:text-[#d4af37]"
                  >
                    {selectedMethod.currency}
                  </span>
                </div>
                {previewAdded !== null && (
                  <p className="mt-1.5 text-[11px] text-[#655942] dark:text-[#a89f8d] tabular-nums">
                    المبلغ المتوقع إضافته:{' '}
                    <strong className="font-semibold text-[#9a6f1a] dark:text-[#d4af37]">
                      {previewAdded.amount.toLocaleString('en-US', {maximumFractionDigits: 4})}{' '}
                      {previewAdded.currency}
                    </strong>
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="deposit-txid"
                  className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c] mb-1.5"
                >
                  {txIdField?.label || 'رقم العملية'}
                </label>
                <input
                  id="deposit-txid"
                  type="text"
                  required={txIdField?.required ?? true}
                  minLength={txIdField?.minLength ?? 3}
                  maxLength={txIdField?.maxLength ?? 120}
                  dir="ltr"
                  value={txIdInput}
                  onChange={(e) => setTxIdInput(e.target.value)}
                  placeholder="Transaction ID"
                  className="w-full h-12 px-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#fcfbf8] dark:bg-[#171410] font-mono text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                />
              </div>

              <button
                type="submit"
                disabled={submitting || !amountInput || !txIdInput.trim()}
                className="mt-1 w-full h-12 px-4 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-45 disabled:cursor-not-allowed transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] whitespace-nowrap"
              >
                {submitting ? 'جارٍ إرسال الطلب...' : 'تأكيد طلب الإيداع'}
              </button>
            </form>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      dir="rtl"
      aria-label="طرق الإيداع"
      className="relative w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-8 sm:py-12"
    >
      <div className="flex-1 flex flex-col gap-10">
        <div className="flex-1 flex flex-col">
          <div className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex items-baseline justify-between gap-4">
            <h1 className="text-xl sm:text-2xl font-semibold text-[#161410] dark:text-[#f6f2e9]">
              طرق الإيداع المتوفرة
            </h1>
            {!methodsLoading && !methodsError && (
              <span className="text-xs font-medium text-[#655942] dark:text-[#a89f8d] tabular-nums whitespace-nowrap">
                {methods.length.toLocaleString('en-US')} طرق متاحة
              </span>
            )}
          </div>

          {methodsLoading ? (
            <div className="pt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {[0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="h-36 rounded-2xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#f7f2e6]/70 dark:bg-[#151310]"
                />
              ))}
            </div>
          ) : methodsError ? (
            <div className="flex-1 flex flex-col items-center justify-center py-12 text-center gap-4">
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200 max-w-md"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{methodsError}</span>
              </div>
              <button
                type="button"
                onClick={loadMethods}
                className="min-h-[40px] px-4 py-2 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 transition-all cursor-pointer whitespace-nowrap"
              >
                إعادة المحاولة
              </button>
            </div>
          ) : methods.length === 0 ? (
            <div className="flex-1 flex items-center justify-center py-12 text-sm text-[#655942] dark:text-[#a89f8d]">
              لا توجد طرق إيداع متاحة حالياً
            </div>
          ) : (
            <div className="pt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
              {methods.map((method) => {
                const iconFailed = Boolean(failedIcons[method.id]);
                const title = method.nameAr || method.name;

                return (
                  <button
                    key={method.id}
                    type="button"
                    onClick={() => handleSelectMethod(method.id)}
                    className="group text-right p-5 sm:p-6 rounded-2xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] hover:-translate-y-0.5 transition-all duration-150 cursor-pointer flex flex-col justify-between gap-5 min-h-[156px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div className="w-13 h-13 rounded-xl bg-[#f4eedf] dark:bg-[#1e1a14] flex items-center justify-center overflow-hidden shrink-0">
                          {method.icon && !iconFailed ? (
                            <img
                              src={method.icon}
                              alt={title}
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setFailedIcons((prev) => ({
                                  ...prev,
                                  [method.id]: true,
                                }))
                              }
                              className="w-full h-full object-contain p-2"
                            />
                          ) : (
                            <CreditCard
                              className="w-6 h-6 text-[#9a6f1a] dark:text-[#d4af37]"
                              aria-hidden="true"
                            />
                          )}
                        </div>
                        <div className="min-w-0">
                          <h2 className="text-base font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
                            {title}
                          </h2>
                          {method.name && method.name !== title && (
                            <p className="mt-0.5 text-xs text-[#655942] dark:text-[#a89f8d] truncate">
                              {method.name}
                            </p>
                          )}
                        </div>
                      </div>

                      <span
                        dir="ltr"
                        className="text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] shrink-0"
                      >
                        {method.currency}
                      </span>
                    </div>

                    <div className="pt-3.5 border-t border-[#efe7d4] dark:border-[#d4af37]/15 flex items-center justify-between gap-3 text-xs">
                      <div className="text-[#655942] dark:text-[#a89f8d] tabular-nums truncate">
                        {method.minAmount.toLocaleString('en-US')} –{' '}
                        {method.maxAmount.toLocaleString('en-US')} {method.currency}
                        <span aria-hidden="true"> · </span>
                        {method.feesEnabled && method.feePercent > 0
                          ? `رسوم ${method.feePercent}%`
                          : 'بدون رسوم'}
                      </div>
                      <ArrowLeft
                        className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37] shrink-0 transition-transform duration-150 group-hover:-translate-x-1"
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
    </section>
  );
}
