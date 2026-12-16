import {FormEvent, useEffect, useRef, useState} from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  User,
} from 'lucide-react';
import {
  COOKIE_SESSION_TOKEN,
  confirmPasswordReset,
  loginAccount,
  requestPasswordReset,
  requestRegisterCode,
  verifyRegisterCode,
} from '../api';
import {runGoogleOAuthPopup} from '../lib/googlePopup';
import type {AuthMode, UserProfile} from '../types';

interface AuthViewProps {
  mode: AuthMode;
  onModeChange: (mode: AuthMode) => void;
  onAuthSuccess: (token: string, user: UserProfile) => void;
  notice?: string | null;
}

const USERNAME_PATTERN = /^[a-zA-Z0-9_.-]{3,30}$/;
const SIX_DIGIT_PATTERN = /^\d{6}$/;

export function AuthView({
  mode,
  onModeChange,
  onAuthSuccess,
  notice,
}: AuthViewProps) {
  const [identifier, setIdentifier] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [signupStep, setSignupStep] = useState<'form' | 'verify'>('form');
  const [signupCode, setSignupCode] = useState('');

  const [resetEmail, setResetEmail] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [resetStep, setResetStep] = useState<'request' | 'confirm'>('request');
  const [resetCompleted, setResetCompleted] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [googleErrorMessage, setGoogleErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const googleCleanupRef = useRef<(() => void) | null>(null);
  const errorAlertRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      googleCleanupRef.current?.();
      googleCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (errorMessage && errorAlertRef.current) {
      errorAlertRef.current.scrollIntoView({block: 'nearest', behavior: 'smooth'});
    }
  }, [errorMessage]);

  async function handleGoogleAuth() {
    if (submitting || googleLoading) return;
    setErrorMessage(null);
    setGoogleErrorMessage(null);
    setSuccessMessage(null);
    setGoogleLoading(true);
    googleCleanupRef.current?.();
    const cancel = await runGoogleOAuthPopup({
      intent: 'login',
      onSuccess: (loggedUser) => {
        if (loggedUser) {
          onAuthSuccess(COOKIE_SESSION_TOKEN, loggedUser);
        }
      },
      onError: (msg) => {
        setErrorMessage(msg);
        setGoogleErrorMessage(msg);
      },
      onFinish: () => {
        setGoogleLoading(false);
      },
    });
    googleCleanupRef.current = cancel;
  }

  function switchMode(nextMode: AuthMode) {
    setErrorMessage(null);
    setGoogleErrorMessage(null);
    setSuccessMessage(null);
    setShowPassword(false);
    if (nextMode === 'signup') {
      setSignupStep('form');
      setSignupCode('');
    }
    if (nextMode === 'forgot-password') {
      setResetStep('request');
      setResetCode('');
      setResetCompleted(false);
    }
    onModeChange(nextMode);
  }

  async function handleLoginSubmit(event: FormEvent) {
    event.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!identifier.trim() || !password) {
      setErrorMessage('يرجى إدخال اسم المستخدم أو البريد الإلكتروني وكلمة المرور');
      return;
    }

    setSubmitting(true);
    try {
      const result = await loginAccount({
        identifier: identifier.trim(),
        password,
      });
      setPassword('');
      onAuthSuccess(result.token, result.user);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'تعذر تسجيل الدخول',
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSignupRequestCode(event?: FormEvent) {
    event?.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    const trimmedUsername = username.trim();
    const trimmedEmail = email.trim();

    if (!USERNAME_PATTERN.test(trimmedUsername)) {
      setErrorMessage(
        'اسم المستخدم الفريد يجب أن يكون 3 إلى 30 حرفاً (أحرف إنجليزية، أرقام، أو _ . -)',
      );
      return;
    }
    if (!trimmedEmail.includes('@')) {
      setErrorMessage('يرجى إدخال بريد إلكتروني صحيح');
      return;
    }
    if (password.length < 8) {
      setErrorMessage('كلمة المرور يجب أن تكون 8 أحرف على الأقل');
      return;
    }

    setSubmitting(true);
    try {
      const res = await requestRegisterCode({
        username: trimmedUsername,
        email: trimmedEmail,
        password,
      });
      setSignupCode('');
      setSignupStep('verify');
      setSuccessMessage(res.message);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'تعذر إرسال رمز التحقق',
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSignupVerifySubmit(event: FormEvent) {
    event.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    const trimmedCode = signupCode.trim();
    if (!SIX_DIGIT_PATTERN.test(trimmedCode)) {
      setErrorMessage('يرجى إدخال رمز التحقق المكون من 6 أرقام');
      return;
    }

    setSubmitting(true);
    try {
      const result = await verifyRegisterCode({
        email: email.trim(),
        code: trimmedCode,
      });
      setPassword('');
      setSignupCode('');
      onAuthSuccess(result.token, result.user);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'تعذر تأكيد رمز التحقق',
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleForgotRequestSubmit(event: FormEvent) {
    event.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!resetEmail.trim().includes('@')) {
      setErrorMessage('يرجى إدخال بريد إلكتروني صحيح');
      return;
    }

    setSubmitting(true);
    try {
      const res = await requestPasswordReset(resetEmail.trim());
      setResetCode('');
      setResetCompleted(false);
      setSuccessMessage(res.message);
      setResetStep('confirm');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'تعذر إرسال رمز الاستعادة',
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleForgotConfirmSubmit(event: FormEvent) {
    event.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    const trimmedCode = resetCode.trim();
    if (!resetEmail.trim().includes('@')) {
      setErrorMessage('يرجى إدخال البريد الإلكتروني');
      return;
    }
    if (!SIX_DIGIT_PATTERN.test(trimmedCode)) {
      setErrorMessage('يرجى إدخال رمز الاستعادة المكون من 6 أرقام');
      return;
    }
    if (newPassword.length < 8) {
      setErrorMessage('كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل');
      return;
    }

    setSubmitting(true);
    try {
      const res = await confirmPasswordReset({
        email: resetEmail.trim(),
        code: trimmedCode,
        newPassword,
      });
      setNewPassword('');
      setResetCode('');
      setIdentifier(resetEmail.trim());
      setResetCompleted(true);
      setSuccessMessage(res.message);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'تعذر إعادة تعيين كلمة المرور',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      dir="rtl"
      aria-label={
        mode === 'login'
          ? 'تسجيل الدخول'
          : mode === 'signup'
            ? 'إنشاء حساب'
            : 'نسيان كلمة المرور'
      }
      className="relative w-full max-w-[1280px] mx-auto flex-1 flex flex-col justify-center px-4 sm:px-10 py-8 sm:py-12"
    >
      <div className="w-full max-w-2xl mx-auto flex flex-col">
        {mode !== 'forgot-password' ? (
          <div
            role="tablist"
            aria-label="تبديل صفحة الحساب"
            className="grid grid-cols-2 border-b border-[#efe7d4] dark:border-[#d4af37]/15 mb-7"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              onClick={() => switchMode('login')}
              className={`min-h-[44px] pb-3 text-sm transition-colors duration-150 cursor-pointer whitespace-nowrap -mb-px border-b-2 ${
                mode === 'login'
                  ? 'border-[#9a6f1a] dark:border-[#d4af37] font-semibold text-[#9a6f1a] dark:text-[#d4af37]'
                  : 'border-transparent font-medium text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
              }`}
            >
              تسجيل الدخول
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signup'}
              onClick={() => switchMode('signup')}
              className={`min-h-[44px] pb-3 text-sm transition-colors duration-150 cursor-pointer whitespace-nowrap -mb-px border-b-2 ${
                mode === 'signup'
                  ? 'border-[#9a6f1a] dark:border-[#d4af37] font-semibold text-[#9a6f1a] dark:text-[#d4af37]'
                  : 'border-transparent font-medium text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
              }`}
            >
              إنشاء حساب
            </button>
          </div>
        ) : (
          <div className="mb-7 pb-4 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex items-center justify-between gap-3">
          <h1 className="text-lg font-semibold text-[#161410] dark:text-[#f6f2e9]">
            نسيان كلمة المرور
          </h1>
          <button
            type="button"
            onClick={() => switchMode('login')}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-2.5 text-xs font-medium text-[#9a6f1a] dark:text-[#d4af37] hover:underline cursor-pointer whitespace-nowrap"
          >
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            <span>تسجيل الدخول</span>
          </button>
        </div>
      )}

      {notice && !errorMessage && !successMessage && (
        <div
          role="status"
          className="mb-4 flex items-start gap-2.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#faf7ef] dark:bg-[#1b1813] px-3.5 py-2.5 text-xs text-[#655942] dark:text-[#e2c060]"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#9a6f1a] dark:text-[#d4af37]" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {errorMessage && (
        <div
          ref={errorAlertRef}
          role="alert"
          className="mb-4 flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50 dark:bg-red-950/30 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-200"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{errorMessage}</span>
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="mb-4 flex items-start gap-2.5 rounded-xl border border-[#d6c293] dark:border-[#d4af37]/40 bg-[#faf7ef] dark:bg-[#1b1813] px-3.5 py-2.5 text-xs text-[#161410] dark:text-[#f6f2e9]"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#9a6f1a] dark:text-[#d4af37]" aria-hidden="true" />
          <span>{successMessage}</span>
        </div>
      )}

      {mode === 'login' && (
        <form onSubmit={handleLoginSubmit} className="flex flex-col gap-4" noValidate>
          <div>
            <h1 className="text-lg font-semibold text-[#161410] dark:text-[#f6f2e9]">
              تسجيل الدخول
            </h1>
            <p className="mt-1 text-xs text-[#655942] dark:text-[#a89f8d]">
              ادخل باسم المستخدم الفريد أو البريد الإلكتروني
            </p>
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-[#655942] dark:text-[#c7bc9f]">
              اسم المستخدم أو البريد الإلكتروني
            </span>
            <div className="relative flex items-center">
              <User
                className="pointer-events-none absolute right-3.5 w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                aria-hidden="true"
              />
              <input
                type="text"
                dir="ltr"
                autoComplete="username"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="username or email"
                className="w-full h-11 pr-10 pl-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
              />
            </div>
          </label>

          <label className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#655942] dark:text-[#c7bc9f]">
                كلمة المرور
              </span>
              <button
                type="button"
                onClick={() => switchMode('forgot-password')}
                className="text-xs font-medium text-[#9a6f1a] dark:text-[#d4af37] hover:underline cursor-pointer whitespace-nowrap"
              >
                نسيت كلمة المرور؟
              </button>
            </div>
            <div className="relative flex items-center">
              <Lock
                className="pointer-events-none absolute right-3.5 w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                aria-hidden="true"
              />
              <input
                type={showPassword ? 'text' : 'password'}
                dir="ltr"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full h-11 pr-10 pl-11 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                className="absolute left-1 w-9 h-9 inline-flex items-center justify-center rounded-lg text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer"
              >
                {showPassword ? (
                  <EyeOff className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Eye className="w-4 h-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </label>

          <button
            type="submit"
            disabled={submitting || googleLoading}
            className="mt-1 w-full h-11 px-4 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-50 transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
          >
            {submitting ? 'جارٍ تسجيل الدخول...' : 'تسجيل الدخول'}
          </button>

          <div className="relative flex items-center py-1">
            <div className="flex-1 border-t border-[#efe7d4] dark:border-[#d4af37]/15" />
            <span className="px-3 text-[11px] font-medium text-[#655942] dark:text-[#a89f8d]">
              أو
            </span>
            <div className="flex-1 border-t border-[#efe7d4] dark:border-[#d4af37]/15" />
          </div>

          {googleErrorMessage && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-800 dark:text-red-200"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{googleErrorMessage}</span>
            </div>
          )}

          <button
            type="button"
            disabled={submitting || googleLoading}
            onClick={() => void handleGoogleAuth()}
            className="w-full h-11 px-4 inline-flex items-center justify-center gap-2.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] disabled:opacity-50 transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
          >
            <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.3 0 6.08-1.09 8.1-2.96l-3.88-3.05c-1.08.72-2.46 1.15-4.22 1.15-3.24 0-5.99-2.19-6.97-5.14H1.02v3.14C3.03 21.14 7.21 24 12 24Z"
              />
              <path
                fill="#FBBC05"
                d="M5.03 14a7.17 7.17 0 0 1 0-4.57V6.29H1.02a11.99 11.99 0 0 0 0 10.85L5.03 14Z"
              />
              <path
                fill="#EA4335"
                d="M12 4.75c1.79 0 3.4.62 4.66 1.82l3.5-3.5C18.07 1.19 15.3 0 12 0 7.21 0 3.03 2.86 1.02 7.01l4.01 3.14C6.01 6.94 8.76 4.75 12 4.75Z"
              />
            </svg>
            <span>
              {googleLoading ? 'جارٍ المتابعة عبر Google...' : 'تسجيل الدخول عبر Google'}
            </span>
          </button>
        </form>
      )}

      {mode === 'signup' &&
        (signupStep === 'form' ? (
          <form
            onSubmit={handleSignupRequestCode}
            className="flex flex-col gap-4"
            noValidate
          >
            <div>
              <h1 className="text-lg font-semibold text-[#161410] dark:text-[#f6f2e9]">
                إنشاء حساب جديد
              </h1>
              <p className="mt-1 text-xs text-[#655942] dark:text-[#a89f8d]">
                سنرسل رمز تحقق من 6 أرقام إلى بريدك الإلكتروني
              </p>
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[#655942] dark:text-[#c7bc9f]">
                اسم المستخدم الفريد
              </span>
              <div className="relative flex items-center">
                <User
                  className="pointer-events-none absolute right-3.5 w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  dir="ltr"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="nexin_user"
                  className="w-full h-11 pr-10 pl-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                />
              </div>
              <span className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                3 إلى 30 حرفاً إنجليزياً أو رقماً بدون مسافات
              </span>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[#655942] dark:text-[#c7bc9f]">
                البريد الإلكتروني
              </span>
              <div className="relative flex items-center">
                <Mail
                  className="pointer-events-none absolute right-3.5 w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                  aria-hidden="true"
                />
                <input
                  type="email"
                  dir="ltr"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full h-11 pr-10 pl-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                />
              </div>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[#655942] dark:text-[#c7bc9f]">
                كلمة المرور
              </span>
              <div className="relative flex items-center">
                <Lock
                  className="pointer-events-none absolute right-3.5 w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                  aria-hidden="true"
                />
                <input
                  type={showPassword ? 'text' : 'password'}
                  dir="ltr"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full h-11 pr-10 pl-11 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                  className="absolute left-1 w-9 h-9 inline-flex items-center justify-center rounded-lg text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer"
                >
                  {showPassword ? (
                    <EyeOff className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <Eye className="w-4 h-4" aria-hidden="true" />
                  )}
                </button>
              </div>
              <span className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                8 أحرف على الأقل
              </span>
            </label>

            <button
              type="submit"
              disabled={submitting || googleLoading}
              className="mt-1 w-full h-11 px-4 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-50 transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
            >
              {submitting ? 'جارٍ إرسال الرمز...' : 'إرسال رمز التحقق'}
            </button>

            <div className="relative flex items-center py-1">
              <div className="flex-1 border-t border-[#efe7d4] dark:border-[#d4af37]/15" />
              <span className="px-3 text-[11px] font-medium text-[#655942] dark:text-[#a89f8d]">
                أو
              </span>
              <div className="flex-1 border-t border-[#efe7d4] dark:border-[#d4af37]/15" />
            </div>

            {googleErrorMessage && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-800 dark:text-red-200"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{googleErrorMessage}</span>
              </div>
            )}

            <button
              type="button"
              disabled={submitting || googleLoading}
              onClick={() => void handleGoogleAuth()}
              className="w-full h-11 px-4 inline-flex items-center justify-center gap-2.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] disabled:opacity-50 transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
            >
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.3 0 6.08-1.09 8.1-2.96l-3.88-3.05c-1.08.72-2.46 1.15-4.22 1.15-3.24 0-5.99-2.19-6.97-5.14H1.02v3.14C3.03 21.14 7.21 24 12 24Z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.03 14a7.17 7.17 0 0 1 0-4.57V6.29H1.02a11.99 11.99 0 0 0 0 10.85L5.03 14Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.79 0 3.4.62 4.66 1.82l3.5-3.5C18.07 1.19 15.3 0 12 0 7.21 0 3.03 2.86 1.02 7.01l4.01 3.14C6.01 6.94 8.76 4.75 12 4.75Z"
                />
              </svg>
              <span>
                {googleLoading ? 'جارٍ المتابعة عبر Google...' : 'إنشاء حساب أو الدخول عبر Google'}
              </span>
            </button>
          </form>
        ) : (
          <form
            onSubmit={handleSignupVerifySubmit}
            className="flex flex-col gap-4"
            noValidate
          >
            <div>
              <h1 className="text-lg font-semibold text-[#161410] dark:text-[#f6f2e9]">
                تأكيد البريد الإلكتروني
              </h1>
              <p className="mt-1 text-xs text-[#655942] dark:text-[#a89f8d]">
                أدخل الرمز المرسل إلى{' '}
                <span dir="ltr" className="font-medium text-[#161410] dark:text-[#f6f2e9]">
                  {email.trim()}
                </span>
              </p>
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[#655942] dark:text-[#c7bc9f]">
                رمز التحقق (6 أرقام)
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
                  maxLength={6}
                  value={signupCode}
                  onChange={(e) =>
                    setSignupCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                  }
                  placeholder="123456"
                  className="w-full h-11 pr-10 pl-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] font-[family-name:var(--font-display)] text-base font-semibold tracking-[0.35em] text-center text-[#161410] dark:text-[#f6f2e9] tabular-nums placeholder:tracking-normal placeholder:font-normal placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                />
              </div>
            </label>

            <button
              type="submit"
              disabled={submitting || signupCode.length !== 6}
              className="w-full h-11 px-4 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-50 transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
            >
              {submitting ? 'جارٍ التحقق...' : 'تأكيد وإنشاء الحساب'}
            </button>

            <div className="flex items-center justify-between gap-3 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleSignupRequestCode()}
                className="min-h-[40px] text-xs font-medium text-[#9a6f1a] dark:text-[#d4af37] hover:underline disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                إعادة إرسال الرمز
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setErrorMessage(null);
                  setSuccessMessage(null);
                  setSignupStep('form');
                }}
                className="min-h-[40px] text-xs font-medium text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer whitespace-nowrap"
              >
                تعديل البيانات
              </button>
            </div>
          </form>
        ))}

      {mode === 'forgot-password' && (
        <div className="flex flex-col gap-4">
          {resetCompleted ? (
            <button
              type="button"
              onClick={() => switchMode('login')}
              className="w-full h-11 px-4 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 transition-all duration-150 cursor-pointer"
            >
              الانتقال إلى تسجيل الدخول
            </button>
          ) : resetStep === 'request' ? (
            <form
              onSubmit={handleForgotRequestSubmit}
              className="flex flex-col gap-4"
              noValidate
            >
              <p className="text-xs text-[#655942] dark:text-[#a89f8d] leading-relaxed">
                أدخل بريدك الإلكتروني المسجل وسنرسل لك رمز استعادة من 6 أرقام عبر البريد الإلكتروني (صالح لمدة 10 دقائق).
              </p>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[#655942] dark:text-[#c7bc9f]">
                  البريد الإلكتروني
                </span>
                <div className="relative flex items-center">
                  <Mail
                    className="pointer-events-none absolute right-3.5 w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                    aria-hidden="true"
                  />
                  <input
                    type="email"
                    dir="ltr"
                    autoComplete="email"
                    value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)}
                    placeholder="name@example.com"
                    className="w-full h-11 pr-10 pl-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                </div>
              </label>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-11 px-4 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-50 transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
              >
                {submitting ? 'جارٍ الإرسال...' : 'إرسال رمز الاستعادة'}
              </button>
            </form>
          ) : (
            <form
              onSubmit={handleForgotConfirmSubmit}
              className="flex flex-col gap-4"
              noValidate
            >
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[#655942] dark:text-[#c7bc9f]">
                  البريد الإلكتروني
                </span>
                <div className="relative flex items-center">
                  <Mail
                    className="pointer-events-none absolute right-3.5 w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                    aria-hidden="true"
                  />
                  <input
                    type="email"
                    dir="ltr"
                    autoComplete="email"
                    value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)}
                    placeholder="name@example.com"
                    className="w-full h-11 pr-10 pl-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                </div>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[#655942] dark:text-[#c7bc9f]">
                  رمز الاستعادة (6 أرقام)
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
                    maxLength={6}
                    value={resetCode}
                    onChange={(e) =>
                      setResetCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                    }
                    placeholder="123456"
                    className="w-full h-11 pr-10 pl-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] font-[family-name:var(--font-display)] text-base font-semibold tracking-[0.35em] text-center text-[#161410] dark:text-[#f6f2e9] tabular-nums placeholder:tracking-normal placeholder:font-normal placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                </div>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[#655942] dark:text-[#c7bc9f]">
                  كلمة المرور الجديدة
                </span>
                <div className="relative flex items-center">
                  <Lock
                    className="pointer-events-none absolute right-3.5 w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                    aria-hidden="true"
                  />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    dir="ltr"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full h-11 pr-10 pl-11 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                    className="absolute left-1 w-9 h-9 inline-flex items-center justify-center rounded-lg text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer"
                  >
                    {showPassword ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </label>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-11 px-4 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-50 transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
              >
                {submitting ? 'جارٍ التحديث...' : 'تحديث كلمة المرور'}
              </button>

              <button
                type="button"
                onClick={() => {
                  setErrorMessage(null);
                  setSuccessMessage(null);
                  setResetStep('request');
                }}
                className="min-h-[40px] text-xs font-medium text-[#655942] dark:text-[#a89f8d] hover:text-[#9a6f1a] dark:hover:text-[#d4af37] cursor-pointer"
              >
                إعادة إرسال رمز جديد
              </button>
            </form>
          )}
        </div>
      )}
      </div>
    </section>
  );
}
