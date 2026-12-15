import {FormEvent, useEffect, useState} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {confirmAccountDelete, requestAccountDeleteCode} from '../api';
import {formatSypAmount} from '../format';
import type {UserProfile} from '../types';

interface DeleteAccountModalProps {
  user: UserProfile;
  authToken: string;
  onClose: () => void;
  onAccountDeleted: (message: string) => void;
}

const SIX_DIGIT_PATTERN = /^\d{6}$/;

export function DeleteAccountModal({
  user,
  authToken,
  onClose,
  onAccountDeleted,
}: DeleteAccountModalProps) {
  const [step, setStep] = useState<'username' | 'code'>('username');
  const [usernameInput, setUsernameInput] = useState('');
  const [codeInput, setCodeInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !submitting) {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, submitting]);

  const normalizedEnteredUsername = usernameInput.trim();
  const isUsernameMatched =
    normalizedEnteredUsername.length > 0 &&
    normalizedEnteredUsername.toLowerCase() === user.username.toLowerCase();

  async function handleRequestCode(event?: FormEvent) {
    event?.preventDefault();
    setErrorMessage(null);
    setInfoMessage(null);

    if (!isUsernameMatched) {
      setErrorMessage(
        'اسم المستخدم المدخل غير مطابق لاسم المستخدم الخاص بحسابك',
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await requestAccountDeleteCode(
        authToken,
        normalizedEnteredUsername,
      );
      setCodeInput('');
      setStep('code');
      setInfoMessage(res.message);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'تعذر إرسال رمز التأكيد إلى البريد الإلكتروني',
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmDelete(event: FormEvent) {
    event.preventDefault();
    setErrorMessage(null);
    setInfoMessage(null);

    if (!isUsernameMatched) {
      setErrorMessage(
        'اسم المستخدم المدخل غير مطابق لاسم المستخدم الخاص بحسابك',
      );
      return;
    }

    const trimmedCode = codeInput.trim();
    if (!SIX_DIGIT_PATTERN.test(trimmedCode)) {
      setErrorMessage('يرجى إدخال رمز التأكيد المكون من 6 أرقام');
      return;
    }

    setSubmitting(true);
    try {
      const res = await confirmAccountDelete(authToken, {
        username: normalizedEnteredUsername,
        code: trimmedCode,
      });
      onAccountDeleted(res.message);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'تعذر إتمام حذف الحساب',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      dir="rtl"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-account-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs"
      onClick={() => {
        if (!submitting) {
          onClose();
        }
      }}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex items-center justify-between gap-3 bg-[#faf7ef] dark:bg-[#171410]">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-lg inline-flex items-center justify-center bg-red-100 dark:bg-red-950/50 text-red-700 dark:text-red-400 shrink-0">
              <Trash2 className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2
                id="delete-account-modal-title"
                className="text-sm sm:text-base font-semibold text-[#161410] dark:text-[#f6f2e9] truncate"
              >
                حذف الحساب نهائياً
              </h2>
              <p className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                {step === 'username'
                  ? 'الخطوة 1 من 2: تأكيد اسم المستخدم'
                  : 'الخطوة 2 من 2: رمز التحقق من البريد'}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="إغلاق"
            className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] hover:bg-[#efe7d4]/60 dark:hover:bg-[#1f1b16] disabled:opacity-45 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/25 px-3.5 py-3 text-xs text-red-800 dark:text-red-200 leading-relaxed">
            <AlertTriangle
              className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400"
              aria-hidden="true"
            />
            <div>
              <p className="font-semibold">
                تحذير: هذا الإجراء نهائي ولا يمكن التراجع عنه.
              </p>
              <p className="mt-1">
                سيتم مسح حسابك وجميع الطلبات والإيداعات والإشعارات المرتبطة به
                بشكل دائم
                {user.balanceSyp > 0 ? (
                  <>
                    {' '}
                    بما في ذلك رصيدك الحالي البالغ{' '}
                    <span dir="ltr" className="font-semibold tabular-nums">
                      {formatSypAmount(user.balanceSyp)} SYP
                    </span>
                    .
                  </>
                ) : (
                  '.'
                )}
              </p>
            </div>
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50 dark:bg-red-950/30 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-200"
            >
              <AlertCircle
                className="w-4 h-4 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <span>{errorMessage}</span>
            </div>
          )}

          {infoMessage && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-xl border border-[#d6c293] dark:border-[#d4af37]/40 bg-[#faf7ef] dark:bg-[#1b1813] px-3.5 py-2.5 text-xs text-[#161410] dark:text-[#f6f2e9]"
            >
              <CheckCircle2
                className="w-4 h-4 shrink-0 mt-0.5 text-[#9a6f1a] dark:text-[#d4af37]"
                aria-hidden="true"
              />
              <span>{infoMessage}</span>
            </div>
          )}

          {step === 'username' ? (
            <form
              onSubmit={handleRequestCode}
              className="space-y-4"
              noValidate
            >
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[#655942] dark:text-[#c7bc9f]">
                  اكتب اسم المستخدم{' '}
                  <span
                    dir="ltr"
                    className="font-semibold text-[#161410] dark:text-[#f6f2e9]"
                  >
                    {user.username}
                  </span>{' '}
                  للتأكيد
                </span>
                <div className="relative flex items-center">
                  <User
                    className="pointer-events-none absolute right-3.5 w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    dir="ltr"
                    autoComplete="off"
                    spellCheck={false}
                    autoFocus
                    value={usernameInput}
                    onChange={(e) => setUsernameInput(e.target.value)}
                    placeholder={user.username}
                    className="w-full h-11 pr-10 pl-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                </div>
              </label>

              <p className="text-[11px] text-[#655942] dark:text-[#a89f8d] leading-relaxed">
                بعد مطابقة اسم المستخدم، سنرسل رمز تأكيد مكوناً من 6 أرقام إلى
                بريدك الإلكتروني{' '}
                <span
                  dir="ltr"
                  className="font-medium text-[#161410] dark:text-[#f6f2e9]"
                >
                  {user.email}
                </span>
                .
              </p>

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="submit"
                  disabled={submitting || !isUsernameMatched}
                  className="h-11 px-3 rounded-xl bg-red-600 text-white text-xs sm:text-sm font-semibold hover:bg-red-700 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                >
                  {submitting ? 'جارٍ الإرسال...' : 'إرسال رمز التأكيد'}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={onClose}
                  className="h-11 px-3 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs sm:text-sm font-medium text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] disabled:opacity-45 cursor-pointer whitespace-nowrap"
                >
                  إلغاء
                </button>
              </div>
            </form>
          ) : (
            <form
              onSubmit={handleConfirmDelete}
              className="space-y-4"
              noValidate
            >
              <p className="text-xs text-[#655942] dark:text-[#a89f8d] leading-relaxed">
                أدخل رمز التأكيد المكون من 6 أرقام المرسل إلى{' '}
                <span
                  dir="ltr"
                  className="font-medium text-[#161410] dark:text-[#f6f2e9]"
                >
                  {user.email}
                </span>{' '}
                لإتمام حذف الحساب نهائياً.
              </p>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[#655942] dark:text-[#c7bc9f]">
                  رمز التأكيد (6 أرقام)
                </span>
                <div className="relative flex items-center">
                  <KeyRound
                    className="pointer-events-none absolute right-3.5 w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    dir="ltr"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    maxLength={6}
                    value={codeInput}
                    onChange={(e) =>
                      setCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6))
                    }
                    placeholder="123456"
                    className="w-full h-11 pr-10 pl-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] font-[family-name:var(--font-display)] text-base font-semibold tracking-[0.35em] text-center text-[#161410] dark:text-[#f6f2e9] tabular-nums placeholder:tracking-normal placeholder:font-normal placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-red-500"
                  />
                </div>
              </label>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="submit"
                  disabled={submitting || codeInput.length !== 6}
                  className="h-11 px-3 rounded-xl bg-red-600 text-white text-xs sm:text-sm font-semibold hover:bg-red-700 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                >
                  {submitting ? 'جارٍ الحذف...' : 'تأكيد الحذف النهائي'}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={onClose}
                  className="h-11 px-3 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs sm:text-sm font-medium text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] disabled:opacity-45 cursor-pointer whitespace-nowrap"
                >
                  إلغاء
                </button>
              </div>

              <div className="flex items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleRequestCode()}
                  className="min-h-[36px] text-xs font-medium text-[#9a6f1a] dark:text-[#d4af37] hover:underline disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  إعادة إرسال الرمز
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setErrorMessage(null);
                    setInfoMessage(null);
                    setCodeInput('');
                    setStep('username');
                  }}
                  className="min-h-[36px] text-xs font-medium text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer whitespace-nowrap"
                >
                  تعديل اسم المستخدم
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
