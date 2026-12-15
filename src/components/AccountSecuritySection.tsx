import {FormEvent, useEffect, useRef, useState} from 'react';
import {
  AlertCircle,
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
} from '../api';
import {runGoogleOAuthPopup} from '../lib/googlePopup';
import type {UserProfile} from '../types';

interface AccountSecuritySectionProps {
  user: UserProfile;
  authToken: string;
  onUserUpdated: (nextUser: UserProfile) => void;
  onRefreshAccount: () => Promise<void>;
}

const SIX_DIGIT_PATTERN = /^\d{6}$/;

export function AccountSecuritySection({
  user,
  authToken,
  onUserUpdated,
  onRefreshAccount,
}: AccountSecuritySectionProps) {
  const hasGoogle = Boolean(user.hasGoogle);
  const hasPassword = Boolean(user.hasPassword);

  const [linkingGoogle, setLinkingGoogle] = useState(false);
  const googleCleanupRef = useRef<(() => void) | null>(null);

  const [enableOpen, setEnableOpen] = useState(false);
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

  async function handleEnablePasswordSubmit(event: FormEvent) {
    event.preventDefault();
    setFeedback(null);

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
      const res = await enableAccountPassword(authToken, enablePassword);
      onUserUpdated(res.user);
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
    <div className="mt-6 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] p-4 sm:p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
            طرق تسجيل الدخول والأمان
          </h2>
          <p className="mt-0.5 text-[11px] text-[#655942] dark:text-[#a89f8d]">
            لحماية حسابك، لا يمكن إلغاء ربط طرق الدخول من صفحة الحساب.
          </p>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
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

      <div className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15">
        {/* Google link row */}
        <div className="py-3 first:pt-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]">
              <span>حساب Google</span>
              <span
                className={`text-[11px] font-medium ${
                  hasGoogle
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-[#655942] dark:text-[#a89f8d]'
                }`}
              >
                {hasGoogle ? '· مرتبط' : '· غير مرتبط'}
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-[#655942] dark:text-[#a89f8d] truncate">
              {hasGoogle
                ? `مرتبط بالبريد ${user.googleEmail || user.email}`
                : 'اربط حسابك بـ Google لتسجيل الدخول بنقرة واحدة'}
            </p>
          </div>

          {!hasGoogle && (
            <button
              type="button"
              disabled={linkingGoogle}
              onClick={() => void handleLinkGoogle()}
              className="h-10 px-4 inline-flex items-center justify-center gap-2 rounded-lg border border-[#d6c293] dark:border-[#d4af37]/40 bg-[#faf7ef] dark:bg-[#171410] text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Link2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{linkingGoogle ? 'جارٍ الربط...' : 'ربط مع Google'}</span>
            </button>
          )}
        </div>

        {/* Email + Password row */}
        <div className="py-3 last:pb-0 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]">
                <span>البريد الإلكتروني وكلمة المرور</span>
                <span
                  className={`text-[11px] font-medium ${
                    hasPassword
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {hasPassword ? '· مفعّل' : '· غير مفعّل'}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-[#655942] dark:text-[#a89f8d]">
                {hasPassword
                  ? 'يمكنك تسجيل الدخول بالبريد أو اسم المستخدم وتغيير كلمة المرور في أي وقت'
                  : 'عيّن كلمة مرور لتفعيل تسجيل الدخول بالبريد الإلكتروني وكلمة المرور'}
              </p>
            </div>

            {!hasPassword ? (
              <button
                type="button"
                onClick={() => {
                  setFeedback(null);
                  setEnableOpen((prev) => !prev);
                }}
                className="h-10 px-4 inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 cursor-pointer whitespace-nowrap shrink-0"
              >
                <KeyRound className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{enableOpen ? 'إغلاق' : 'تعيين كلمة مرور'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setFeedback(null);
                  setChangeOpen((prev) => !prev);
                }}
                className="h-10 px-4 inline-flex items-center justify-center gap-2 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-semibold text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] cursor-pointer whitespace-nowrap shrink-0"
              >
                <Lock className="w-3.5 h-3.5 shrink-0 text-[#9a6f1a] dark:text-[#d4af37]" aria-hidden="true" />
                <span>{changeOpen ? 'إغلاق' : 'تغيير كلمة المرور'}</span>
              </button>
            )}
          </div>

          {!hasPassword && enableOpen && (
            <form
              onSubmit={handleEnablePasswordSubmit}
              className="p-3.5 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/20 bg-[#faf7ef]/70 dark:bg-[#151310] space-y-3"
              noValidate
            >
              <p className="text-xs font-medium text-[#161410] dark:text-[#f6f2e9]">
                تعيين كلمة مرور وتفعيل الدخول بالبريد الإلكتروني
              </p>

              <div className="relative flex items-center">
                <Lock
                  className="pointer-events-none absolute right-3 w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                  aria-hidden="true"
                />
                <input
                  type={showEnablePassword ? 'text' : 'password'}
                  dir="ltr"
                  autoComplete="new-password"
                  value={enablePassword}
                  onChange={(e) => setEnablePassword(e.target.value)}
                  placeholder="كلمة المرور (8 أحرف على الأقل)"
                  className="w-full h-10 pr-9 pl-10 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-xs text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                />
                <button
                  type="button"
                  onClick={() => setShowEnablePassword((prev) => !prev)}
                  aria-label={showEnablePassword ? 'إخفاء' : 'إظهار'}
                  className="absolute left-1 w-8 h-8 inline-flex items-center justify-center rounded-md text-[#655942] dark:text-[#a89f8d] cursor-pointer"
                >
                  {showEnablePassword ? (
                    <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>

              <input
                type={showEnablePassword ? 'text' : 'password'}
                dir="ltr"
                autoComplete="new-password"
                value={enableConfirm}
                onChange={(e) => setEnableConfirm(e.target.value)}
                placeholder="تأكيد كلمة المرور"
                className="w-full h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-xs text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
              />

              <button
                type="submit"
                disabled={enablingPassword}
                className="w-full h-10 px-4 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 disabled:opacity-50 cursor-pointer"
              >
                {enablingPassword
                  ? 'جارٍ الحفظ والتفعيل...'
                  : 'تعيين كلمة المرور وتفعيل الدخول بالبريد'}
              </button>
            </form>
          )}

          {hasPassword && changeOpen && (
            <form
              onSubmit={handleChangePasswordSubmit}
              className="p-3.5 rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/20 bg-[#faf7ef]/70 dark:bg-[#151310] space-y-3"
              noValidate
            >
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-white dark:bg-[#11100d] border border-[#e3d7b8] dark:border-[#d4af37]/20">
                <button
                  type="button"
                  onClick={() => {
                    setFeedback(null);
                    setChangeMethod('current-password');
                  }}
                  className={`min-h-[34px] px-2 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                    changeMethod === 'current-password'
                      ? 'bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09]'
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
                  className={`min-h-[34px] px-2 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                    changeMethod === 'email-code'
                      ? 'bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09]'
                      : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                  }`}
                >
                  برمز عبر البريد
                </button>
              </div>

              {changeMethod === 'current-password' ? (
                <input
                  type={showChangePasswords ? 'text' : 'password'}
                  dir="ltr"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="كلمة المرور الحالية"
                  className="w-full h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-xs text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                />
              ) : (
                <div className="space-y-2.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <span className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                      سيتم إرسال رمز تحقق من 6 أرقام إلى{' '}
                      <span dir="ltr" className="font-medium text-[#161410] dark:text-[#f6f2e9]">
                        {user.email}
                      </span>
                    </span>
                    <button
                      type="button"
                      disabled={sendingCode}
                      onClick={() => void handleRequestChangeCode()}
                      className="h-9 px-3 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#d6c293] dark:border-[#d4af37]/35 bg-white dark:bg-[#13110e] text-[11px] font-semibold text-[#9a6f1a] dark:text-[#d4af37] hover:border-[#9a6f1a] disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Mail className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {sendingCode
                          ? 'جارٍ الإرسال...'
                          : codeSent
                            ? 'إعادة إرسال الرمز'
                            : 'إرسال رمز للبريد'}
                      </span>
                    </button>
                  </div>

                  <input
                    type="text"
                    dir="ltr"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={emailCode}
                    onChange={(e) =>
                      setEmailCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                    }
                    placeholder="رمز التحقق (6 أرقام)"
                    className="w-full h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-sm font-semibold tracking-[0.25em] text-center tabular-nums text-[#161410] dark:text-[#f6f2e9] placeholder:tracking-normal placeholder:font-normal placeholder:text-xs focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                </div>
              )}

              <div className="relative flex items-center">
                <input
                  type={showChangePasswords ? 'text' : 'password'}
                  dir="ltr"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="كلمة المرور الجديدة (8 أحرف على الأقل)"
                  className="w-full h-10 pr-3 pl-10 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-xs text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                />
                <button
                  type="button"
                  onClick={() => setShowChangePasswords((prev) => !prev)}
                  aria-label={showChangePasswords ? 'إخفاء' : 'إظهار'}
                  className="absolute left-1 w-8 h-8 inline-flex items-center justify-center rounded-md text-[#655942] dark:text-[#a89f8d] cursor-pointer"
                >
                  {showChangePasswords ? (
                    <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>

              <input
                type={showChangePasswords ? 'text' : 'password'}
                dir="ltr"
                autoComplete="new-password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                placeholder="تأكيد كلمة المرور الجديدة"
                className="w-full h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-xs text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
              />

              <button
                type="submit"
                disabled={changingPassword}
                className="w-full h-10 px-4 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 disabled:opacity-50 cursor-pointer"
              >
                {changingPassword ? 'جارٍ التحديث...' : 'حفظ كلمة المرور الجديدة'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
