import {FormEvent, useCallback, useEffect, useMemo, useState} from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  XCircle,
} from 'lucide-react';
import {
  createDeposit,
  fetchPaymentMethods,
  fetchUserDeposits,
} from '../api';
import type {DepositItem, DepositStatus, PaymentMethod} from '../types';

interface DepositViewProps {
  authToken: string;
  onDepositUpdated?: () => void;
}

function getStatusDisplay(status: DepositStatus) {
  switch (status) {
    case 'approved':
      return {
        label: 'مقبولة ومضافة',
        icon: CheckCircle2,
        textClass: 'text-emerald-700 dark:text-emerald-400',
      };
    case 'unapproved':
      return {
        label: 'مرفوضة',
        icon: XCircle,
        textClass: 'text-red-700 dark:text-red-400',
      };
    case 'error_not_found':
      return {
        label: 'رقم الطلب غير موجود',
        icon: XCircle,
        textClass: 'text-red-700 dark:text-red-400',
      };
    default:
      return {
        label: 'قيد المراجعة',
        icon: Clock,
        textClass: 'text-[#9a6f1a] dark:text-[#d4af37]',
      };
  }
}

function formatArabicDateTime(iso: string): string {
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

export function DepositView({authToken, onDepositUpdated}: DepositViewProps) {
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [methodsLoading, setMethodsLoading] = useState(true);
  const [methodsError, setMethodsError] = useState<string | null>(null);
  const [selectedMethodId, setSelectedMethodId] = useState<string | null>(null);
  const [failedIcons, setFailedIcons] = useState<Record<string, boolean>>({});

  const [deposits, setDeposits] = useState<DepositItem[]>([]);
  const [depositsLoading, setDepositsLoading] = useState(true);
  const [depositsError, setDepositsError] = useState<string | null>(null);

  const [amountInput, setAmountInput] = useState('');
  const [txIdInput, setTxIdInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);
  const [copiedAddress, setCopiedAddress] = useState(false);

  const loadMethods = useCallback(async () => {
    setMethodsLoading(true);
    setMethodsError(null);
    try {
      const res = await fetchPaymentMethods(authToken);
      setMethods(res.paymentMethods);
      setSelectedMethodId((prev) =>
        prev && res.paymentMethods.some((m) => m.id === prev) ? prev : null,
      );
    } catch (err) {
      setMethodsError(
        err instanceof Error ? err.message : 'تعذر جلب طرق الإيداع المتاحة',
      );
    } finally {
      setMethodsLoading(false);
    }
  }, [authToken]);

  const loadDeposits = useCallback(async () => {
    setDepositsLoading(true);
    setDepositsError(null);
    try {
      const res = await fetchUserDeposits(authToken);
      setDeposits(res.deposits);
    } catch (err) {
      setDepositsError(
        err instanceof Error ? err.message : 'تعذر جلب سجل الإيداعات',
      );
    } finally {
      setDepositsLoading(false);
    }
  }, [authToken]);

  useEffect(() => {
    void Promise.all([loadMethods(), loadDeposits()]);
  }, [loadMethods, loadDeposits]);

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
      setDeposits((prev) => [
        res.deposit,
        ...prev.filter((d) => d.depositId !== res.deposit.depositId),
      ]);
      setAmountInput('');
      setTxIdInput('');
      setSubmitSuccess(
        res.message ||
          `تم إرسال طلب الإيداع بنجاح — رقم الطلب ${res.deposit.depositNumber}`,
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
  const previewCreditSyp =
    selectedMethod && Number.isFinite(parsedAmount) && parsedAmount > 0
      ? selectedMethod.currency === 'SYP' || !selectedMethod.rate
        ? Math.round(parsedAmount)
        : Math.round(parsedAmount * selectedMethod.rate)
      : null;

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
                {selectedMethod.rate && selectedMethod.currency !== 'SYP' && (
                  <div className="py-3 flex items-center justify-between gap-3">
                    <dt className="text-[#655942] dark:text-[#a89f8d]">سعر الصرف</dt>
                    <dd dir="ltr" className="font-semibold text-[#9a6f1a] dark:text-[#d4af37]">
                      1 {selectedMethod.currency} = {selectedMethod.rate.toLocaleString('en-US')} SYP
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
                  <div>
                    <button
                      type="button"
                      onClick={handleBackToMethods}
                      className="text-xs font-semibold underline hover:opacity-80 cursor-pointer"
                    >
                      عرض سجل الإيداعات
                    </button>
                  </div>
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
                {previewCreditSyp !== null && (
                  <p className="mt-1.5 text-[11px] text-[#655942] dark:text-[#a89f8d] tabular-nums">
                    المبلغ المضاف بالليرة السورية:{' '}
                    <strong className="font-semibold text-[#9a6f1a] dark:text-[#d4af37]">
                      {previewCreditSyp.toLocaleString('en-US')} SYP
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
                  className="h-36 rounded-2xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#f7f2e6]/70 dark:bg-[#151310] animate-pulse"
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

        <div className="pt-6 border-t border-[#efe7d4] dark:border-[#d4af37]/15">
          <div className="flex items-baseline justify-between gap-4 pb-4">
            <h2 className="text-base sm:text-lg font-semibold text-[#161410] dark:text-[#f6f2e9]">
              سجل الإيداعات
            </h2>
            {!depositsLoading && !depositsError && (
              <span className="text-xs text-[#655942] dark:text-[#a89f8d] tabular-nums">
                {deposits.length.toLocaleString('en-US')} طلب
              </span>
            )}
          </div>

          {depositsLoading ? (
            <div className="space-y-3">
              {[0, 1].map((idx) => (
                <div
                  key={idx}
                  className="h-14 rounded-lg bg-[#f7f2e6]/70 dark:bg-[#151310] animate-pulse"
                />
              ))}
            </div>
          ) : depositsError ? (
            <p className="text-xs text-red-700 dark:text-red-300">{depositsError}</p>
          ) : deposits.length === 0 ? (
            <p className="py-6 text-sm text-[#655942] dark:text-[#a89f8d] text-center">
              لا توجد طلبات إيداع مسجلة بعد
            </p>
          ) : (
            <div className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15">
              {deposits.map((dep) => {
                const statusInfo = getStatusDisplay(dep.status);
                const StatusIcon = statusInfo.icon;
                return (
                  <div
                    key={dep.depositId}
                    className="py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
                  >
                    <div className="flex flex-col gap-1 min-w-0">
                      <div className="flex items-center gap-2.5 text-sm">
                        <span
                          dir="ltr"
                          className="font-mono font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums"
                        >
                          {dep.depositNumber}
                        </span>
                        <span aria-hidden="true" className="text-[#cbb57e] dark:text-[#655942]">
                          ·
                        </span>
                        <span className="font-medium text-[#161410] dark:text-[#f6f2e9] truncate">
                          {dep.methodName}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#655942] dark:text-[#a89f8d] tabular-nums">
                        <span dir="ltr" className="font-mono">
                          {dep.txId}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span dir="ltr">{formatArabicDateTime(dep.createdAt)}</span>
                      </div>
                    </div>

                    <div className="flex sm:flex-col sm:items-end justify-between gap-1 shrink-0">
                      <span
                        dir="ltr"
                        className="font-[family-name:var(--font-display)] text-sm font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums"
                      >
                        {dep.creditAmountSyp.toLocaleString('en-US')} SYP
                      </span>
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-medium ${statusInfo.textClass}`}
                      >
                        <StatusIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>{statusInfo.label}</span>
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
