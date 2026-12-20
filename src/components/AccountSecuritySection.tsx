import {FormEvent, useEffect, useRef, useState} from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Lock,
  Mail,
} from 'lucide-react';
import {
  changeAccountPassword,
  enableAccountPassword,
  requestPasswordChangeCode,
  requestPasswordEnableCode,
} from '../api';
import {runGoogleOAuthPopup} from '../lib/googlePopup';
import type {UserProfile} from '../types';

interface AccountSecuritySectionProps {
  user: UserProfile;
  authToken: string;
  onBack: () => void;
  onUserUpdated: (nextUser: UserProfile) => void;
  onRefreshAccount: () => Promise<void>;
}

const SIX_DIGIT_PATTERN = /^\d{6}$/;

export function AccountSecuritySection({
  user,
  authToken,
  onBack,
  onUserUpdated,
  onRefreshAccount,
}: AccountSecuritySectionProps) {
  const hasGoogle = Boolean(user.hasGoogle);
  const hasPassword = Boolean(user.hasPassword);

  const [linkingGoogle, setLinkingGoogle] = useState(false);
  const googleCleanupRef = useRef<(() => void) | null>(null);

  const [enableOpen, setEnableOpen] = useState(false);
  const [enableCode, setEnableCode] = useState('');
  const [enableCodeSent, setEnableCodeSent] = useState(false);
  const [sendingEnableCode, setSendingEnableCode] = useState(false);
  const [enablePassword, setEnablePassword] = useState('');
  const [enableConfirm, setEnableConfirm] = useState('');
  const [showEnablePassword, setShowEnablePassword] = useState(false);
  const [enablingPassword, setEnablingPassword] = useState(false);

  const [changeOpen, setChangeOpen] = useState(false);
  const [changeMethod, setChangeMethod] = useState<
    'current-password' | 'email-code'
  >('current-password');
  const [currentPassword, setCurrentPassword] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showChangePasswords, setShowChangePasswords] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);

  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.scrollTo(0, 0);
    }
    return () => {
      googleCleanupRef.current?.();
      googleCleanupRef.current = null;
    };
  }, []);

  async function handleLinkGoogle() {
    if (linkingGoogle) return;
    setFeedback(null);
    setLinkingGoogle(true);
    googleCleanupRef.current?.();
    const cancel = await runGoogleOAuthPopup({
      intent: 'link',
      token: authToken,
      onSuccess: async (updatedUser) => {
        if (updatedUser) {
          onUserUpdated(updatedUser);
        }
        await onRefreshAccount();
        setFeedback({
          type: 'success',
          text: 'تم ربط حسابك مع Google بنجاح.',
        });
      },
      onError: (msg) => {
        setFeedback({type: 'error', text: msg});
      },
      onFinish: () => {
        setLinkingGoogle(false);
      },
    });
    googleCleanupRef.current = cancel;
  }

  async function handleRequestEnableCode() {
    if (sendingEnableCode) return;
    setFeedback(null);
    setSendingEnableCode(true);
    try {
      const res = await requestPasswordEnableCode(authToken);
      setEnableCodeSent(true);
      setFeedback({type: 'success', text: res.message});
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'تعذر إرسال رمز التحقق إلى بريدك الإلكتروني.',
      });
    } finally {
      setSendingEnableCode(false);
    }
  }

  async function handleEnablePasswordSubmit(event: FormEvent) {
    event.preventDefault();
    setFeedback(null);

    if (!SIX_DIGIT_PATTERN.test(enableCode.trim())) {
      setFeedback({
        type: 'error',
        text: 'يرجى إدخال رمز التحقق المكون من 6 أرقام المرسل إلى بريدك الإلكتروني.',
      });
      return;
    }
    if (enablePassword.length < 8 || enablePassword.length > 128) {
      setFeedback({
        type: 'error',
        text: 'كلمة المرور يجب أن تكون بين 8 و128 حرفاً.',
      });
      return;
    }
    if (enablePassword !== enableConfirm) {
      setFeedback({
        type: 'error',
        text: 'كلمتا المرور غير متطابقتين.',
      });
      return;
    }

    setEnablingPassword(true);
    try {
      const res = await enableAccountPassword(
        authToken,
        enablePassword,
        enableCode.trim(),
      );
      onUserUpdated(res.user);
      setEnableCode('');
      setEnableCodeSent(false);
      setEnablePassword('');
      setEnableConfirm('');
      setEnableOpen(false);
      setFeedback({type: 'success', text: res.message});
      await onRefreshAccount();
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'تعذر تعيين كلمة المرور، حاول مرة أخرى.',
      });
    } finally {
      setEnablingPassword(false);
    }
  }

  async function handleRequestChangeCode() {
    if (sendingCode) return;
    setFeedback(null);
    setSendingCode(true);
    try {
      const res = await requestPasswordChangeCode(authToken);
      setCodeSent(true);
      setFeedback({type: 'success', text: res.message});
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'تعذر إرسال رمز التحقق إلى بريدك الإلكتروني.',
      });
    } finally {
      setSendingCode(false);
    }
  }

  async function handleChangePasswordSubmit(event: FormEvent) {
    event.preventDefault();
    setFeedback(null);

    if (changeMethod === 'current-password') {
      if (!currentPassword) {
        setFeedback({type: 'error', text: 'يرجى إدخال كلمة المرور الحالية.'});
        return;
      }
    } else if (!SIX_DIGIT_PATTERN.test(emailCode.trim())) {
      setFeedback({
        type: 'error',
        text: 'يرجى إدخال رمز التحقق المكون من 6 أرقام.',
      });
      return;
    }

    if (newPassword.length < 8 || newPassword.length > 128) {
      setFeedback({
        type: 'error',
        text: 'كلمة المرور الجديدة يجب أن تكون بين 8 و128 حرفاً.',
      });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setFeedback({
        type: 'error',
        text: 'كلمة المرور الجديدة وتأكيدها غير متطابقتين.',
      });
      return;
    }

    setChangingPassword(true);
    try {
      const res =
        changeMethod === 'current-password'
          ? await changeAccountPassword(authToken, {
              method: 'current-password',
              currentPassword,
              newPassword,
            })
          : await changeAccountPassword(authToken, {
              method: 'email-code',
              code: emailCode.trim(),
              newPassword,
            });
      setCurrentPassword('');
      setEmailCode('');
      setNewPassword('');
      setConfirmNewPassword('');
      setCodeSent(false);
      setChangeOpen(false);
      setFeedback({type: 'success', text: res.message});
      await onRefreshAccount();
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'تعذر تغيير كلمة المرور، حاول مرة أخرى.',
      });
    } finally {
      setChangingPassword(false);
    }
  }

  return (
    <section
      dir="rtl"
      aria-label="طرق تسجيل الدخول والأمان"
      className="relative w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-6 sm:py-10"
    >
      <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col gap-6">
        <header className="flex items-center gap-3 pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
          <button
            type="button"
            onClick={onBack}
            aria-label="العودة إلى الإعدادات"
            className="inline-flex items-center justify-center w-11 h-11 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#13110e] text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] transition-colors duration-150 cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
          >
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
              طرق تسجيل الدخول والأمان
            </h1>
            <p className="mt-0.5 text-xs text-[#655942] dark:text-[#a89f8d] truncate">
              إدارة وسائل الدخول المرتبطة بحسابك وكلمة المرور
            </p>
          </div>
        </header>

        {feedback && (
          <div
            role={feedback.type === 'error' ? 'alert' : 'status'}
            className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs leading-relaxed ${
              feedback.type === 'success'
                ? 'border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/90 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                : 'border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 text-red-800 dark:text-red-200'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15 overflow-hidden">
          {/* Google sign-in row */}
          <div className="p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                <Link2
                  className="w-4 h-4 shrink-0 text-[#9a6f1a] dark:text-[#d4af37]"
                  aria-hidden="true"
                />
                <span>حساب Google</span>
                <span aria-hidden="true" className="text-[#c5b99e] dark:text-[#6e644e] font-normal">
                  ·
                </span>
                <span
                  className={`text-xs font-medium ${
                    hasGoogle
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-[#655942] dark:text-[#a89f8d]'
                  }`}
                >
                  {hasGoogle ? 'مرتبط' : 'غير مرتبط'}
                </span>
              </div>
              <p className="mt-1.5 text-xs text-[#655942] dark:text-[#a89f8d] leading-relaxed break-all sm:truncate">
                {hasGoogle ? (
                  <>
                    مرتبط بالبريد{' '}
                    <span dir="ltr" className="font-medium text-[#161410] dark:text-[#f6f2e9]">
                      {user.googleEmail || user.email}
                    </span>
                  </>
                ) : (
                  'اربط حسابك بـ Google لتسجيل الدخول بنقرة واحدة'
                )}
              </p>
            </div>

            {!hasGoogle && (
              <button
                type="button"
                disabled={linkingGoogle}
                onClick={() => void handleLinkGoogle()}
                className="h-11 px-4 inline-flex items-center justify-center gap-2 rounded-lg border border-[#d6c293] dark:border-[#d4af37]/40 bg-[#faf7ef] dark:bg-[#171410] text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] disabled:opacity-50 disabled:cursor-not-allowed transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
              >
                <Link2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{linkingGoogle ? 'جارٍ الربط...' : 'ربط مع Google'}</span>
              </button>
            )}
          </div>

          {/* Email + Password row */}
          <div>
            <div className="p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  <KeyRound
                    className="w-4 h-4 shrink-0 text-[#9a6f1a] dark:text-[#d4af37]"
                    aria-hidden="true"
                  />
                  <span>البريد الإلكتروني وكلمة المرور</span>
                  <span aria-hidden="true" className="text-[#c5b99e] dark:text-[#6e644e] font-normal">
                    ·
                  </span>
                  <span
                    className={`text-xs font-medium ${
                      hasPassword
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {hasPassword ? 'مفعّل' : 'غير مفعّل'}
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-[#655942] dark:text-[#a89f8d] leading-relaxed">
                  {hasPassword
                    ? 'يمكنك تسجيل الدخول بالبريد أو اسم المستخدم وتغيير كلمة المرور في أي وقت'
                    : 'عيّن كلمة مرور لتفعيل تسجيل الدخول بالبريد الإلكتروني وكلمة المرور'}
                </p>
              </div>

              {!hasPassword ? (
                <button
                  type="button"
                  aria-expanded={enableOpen}
                  onClick={() => {
                    setFeedback(null);
                    setEnableOpen((prev) => !prev);
                  }}
                  className="h-11 px-4 inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 transition-all duration-150 cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                >
                  <KeyRound className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{enableOpen ? 'إلغاء' : 'تعيين كلمة مرور'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  aria-expanded={changeOpen}
                  onClick={() => {
                    setFeedback(null);
                    setChangeOpen((prev) => !prev);
                  }}
                  className="h-11 px-4 inline-flex items-center justify-center gap-2 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-semibold text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                >
                  <Lock className="w-4 h-4 shrink-0 text-[#9a6f1a] dark:text-[#d4af37]" aria-hidden="true" />
                  <span>{changeOpen ? 'إلغاء' : 'تغيير كلمة المرور'}</span>
                </button>
              )}
            </div>

            {!hasPassword && enableOpen && (
              <form
                onSubmit={handleEnablePasswordSubmit}
                className="px-5 sm:px-6 pb-6 pt-5 border-t border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#faf7ef]/60 dark:bg-[#16130f]/80 space-y-4"
                noValidate
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="security-enable-code"
                      className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c]"
                    >
                      رمز التحقق عبر البريد
                    </label>
                    <button
                      type="button"
                      disabled={sendingEnableCode}
                      onClick={() => void handleRequestEnableCode()}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] hover:underline disabled:opacity-50 cursor-pointer"
                    >
                      <Mail className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {sendingEnableCode
                          ? 'جارٍ الإرسال...'
                          : enableCodeSent
                            ? 'إعادة إرسال الرمز'
                            : 'إرسال رمز التحقق'}
                      </span>
                    </button>
                  </div>
                  <input
                    id="security-enable-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    dir="ltr"
                    value={enableCode}
                    onChange={(e) => setEnableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    className="w-full h-11 px-3.5 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-sm tracking-[0.25em] text-[#161410] dark:text-[#f6f2e9] placeholder:tracking-normal placeholder:text-xs placeholder:text-[#8c7f67] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="security-enable-password"
                    className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c]"
                  >
                    كلمة المرور الجديدة
                  </label>
                  <div className="relative flex items-center">
                    <Lock
                      className="pointer-events-none absolute right-3.5 w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                      aria-hidden="true"
                    />
                    <input
                      id="security-enable-password"
                      type={showEnablePassword ? 'text' : 'password'}
                      dir="ltr"
                      autoComplete="new-password"
                      value={enablePassword}
                      onChange={(e) => setEnablePassword(e.target.value)}
                      placeholder="8 أحرف على الأقل"
                      className="w-full h-11 pr-10 pl-11 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-xs placeholder:text-[#8c7f67] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowEnablePassword((prev) => !prev)}
                      aria-label={showEnablePassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                      className="absolute left-1 w-9 h-9 inline-flex items-center justify-center rounded-md text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                    >
                      {showEnablePassword ? (
                        <EyeOff className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Eye className="w-4 h-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="security-enable-confirm"
                    className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c]"
                  >
                    تأكيد كلمة المرور
                  </label>
                  <input
                    id="security-enable-confirm"
                    type={showEnablePassword ? 'text' : 'password'}
                    dir="ltr"
                    autoComplete="new-password"
                    value={enableConfirm}
                    onChange={(e) => setEnableConfirm(e.target.value)}
                    placeholder="أعد كتابة كلمة المرور"
                    className="w-full h-11 px-3.5 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-xs placeholder:text-[#8c7f67] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={enablingPassword}
                  className="w-full h-11 px-4 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                >
                  {enablingPassword
                    ? 'جارٍ الحفظ والتفعيل...'
                    : 'حفظ وتفعيل كلمة المرور'}
                </button>
              </form>
            )}

            {hasPassword && changeOpen && (
              <form
                onSubmit={handleChangePasswordSubmit}
                className="px-5 sm:px-6 pb-6 pt-5 border-t border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#faf7ef]/60 dark:bg-[#16130f]/80 space-y-4"
                noValidate
              >
                <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#efe7d4]/70 dark:bg-[#100f0c]">
                  <button
                    type="button"
                    onClick={() => {
                      setFeedback(null);
                      setChangeMethod('current-password');
                    }}
                    className={`min-h-[38px] px-2.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap truncate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] ${
                      changeMethod === 'current-password'
                        ? 'bg-white dark:bg-[#1c1914] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                        : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                    }`}
                  >
                    بكلمة المرور الحالية
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFeedback(null);
                      setChangeMethod('email-code');
                    }}
                    className={`min-h-[38px] px-2.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap truncate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] ${
                      changeMethod === 'email-code'
                        ? 'bg-white dark:bg-[#1c1914] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                        : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                    }`}
                  >
                    برمز عبر البريد
                  </button>
                </div>

                {changeMethod === 'current-password' ? (
                  <div className="space-y-1.5">
                    <label
                      htmlFor="security-current-password"
                      className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c]"
                    >
                      كلمة المرور الحالية
                    </label>
                    <input
                      id="security-current-password"
                      type={showChangePasswords ? 'text' : 'password'}
                      dir="ltr"
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="أدخل كلمة المرور الحالية"
                      className="w-full h-11 px-3.5 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-xs placeholder:text-[#8c7f67] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                    />
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <span className="text-xs text-[#655942] dark:text-[#a89f8d] leading-relaxed">
                        سيُرسل رمز من 6 أرقام إلى{' '}
                        <span dir="ltr" className="font-medium text-[#161410] dark:text-[#f6f2e9]">
                          {user.email}
                        </span>
                      </span>
                      <button
                        type="button"
                        disabled={sendingCode}
                        onClick={() => void handleRequestChangeCode()}
                        className="h-10 px-3.5 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#d6c293] dark:border-[#d4af37]/35 bg-white dark:bg-[#13110e] text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                      >
                        <Mail className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          {sendingCode
                            ? 'جارٍ الإرسال...'
                            : codeSent
                              ? 'إعادة إرسال الرمز'
                              : 'إرسال الرمز'}
                        </span>
                      </button>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="security-email-code"
                        className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c]"
                      >
                        رمز التحقق
                      </label>
                      <input
                        id="security-email-code"
                        type="text"
                        dir="ltr"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        value={emailCode}
                        onChange={(e) =>
                          setEmailCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                        }
                        placeholder="000000"
                        className="w-full h-11 px-3.5 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-base font-semibold tracking-[0.3em] text-center tabular-nums text-[#161410] dark:text-[#f6f2e9] placeholder:tracking-[0.2em] placeholder:font-normal placeholder:text-sm placeholder:text-[#8c7f67] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                      />
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <label
                    htmlFor="security-new-password"
                    className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c]"
                  >
                    كلمة المرور الجديدة
                  </label>
                  <div className="relative flex items-center">
                    <input
                      id="security-new-password"
                      type={showChangePasswords ? 'text' : 'password'}
                      dir="ltr"
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="8 أحرف على الأقل"
                      className="w-full h-11 pr-3.5 pl-11 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-xs placeholder:text-[#8c7f67] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowChangePasswords((prev) => !prev)}
                      aria-label={showChangePasswords ? 'إخفاء كلمات المرور' : 'إظهار كلمات المرور'}
                      className="absolute left-1 w-9 h-9 inline-flex items-center justify-center rounded-md text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                    >
                      {showChangePasswords ? (
                        <EyeOff className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Eye className="w-4 h-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="security-confirm-new-password"
                    className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c]"
                  >
                    تأكيد كلمة المرور الجديدة
                  </label>
                  <input
                    id="security-confirm-new-password"
                    type={showChangePasswords ? 'text' : 'password'}
                    dir="ltr"
                    autoComplete="new-password"
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    placeholder="أعد كتابة كلمة المرور الجديدة"
                    className="w-full h-11 px-3.5 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-xs placeholder:text-[#8c7f67] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={changingPassword}
                  className="w-full h-11 px-4 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                >
                  {changingPassword ? 'جارٍ التحديث...' : 'حفظ كلمة المرور الجديدة'}
                </button>
              </form>
            )}
          </div>
        </div>

        <p className="flex items-start gap-2 text-xs text-[#655942] dark:text-[#a89f8d] px-1 leading-relaxed">
          <Lock
            className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#9a6f1a] dark:text-[#d4af37]"
            aria-hidden="true"
          />
          <span>لحماية حسابك، لا يمكن إلغاء ربط طرق تسجيل الدخول من هنا.</span>
        </p>
      </div>
    </section>
  );
}
