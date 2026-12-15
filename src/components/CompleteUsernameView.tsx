import {FormEvent, useState} from 'react';
import {AlertCircle, CheckCircle2, LogOut, User} from 'lucide-react';
import {completeGoogleUsername} from '../api';
import type {UserProfile} from '../types';

interface CompleteUsernameViewProps {
  user: UserProfile;
  authToken: string;
  loggingOut: boolean;
  onCompleted: (updatedUser: UserProfile) => void;
  onLogout: () => void;
}

const USERNAME_PATTERN = /^[a-zA-Z0-9_.-]{3,30}$/;

export function CompleteUsernameView({
  user,
  authToken,
  loggingOut,
  onCompleted,
  onLogout,
}: CompleteUsernameViewProps) {
  const [username, setUsername] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const trimmed = username.trim();
    if (!USERNAME_PATTERN.test(trimmed)) {
      setError(
        'اسم المستخدم يجب أن يكون 3 إلى 30 حرفاً (أحرف إنجليزية، أرقام، أو _ . - فقط بدون مسافات)',
      );
      return;
    }

    setSaving(true);
    try {
      const res = await completeGoogleUsername(authToken, trimmed);
      onCompleted(res.user);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'تعذر حفظ اسم المستخدم، حاول مرة أخرى',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      dir="rtl"
      aria-label="تعيين اسم المستخدم"
      className="relative w-full max-w-[1280px] mx-auto flex-1 flex flex-col justify-center px-4 sm:px-10 py-10 sm:py-14"
    >
      <div className="w-full max-w-md mx-auto rounded-2xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] p-6 sm:p-7 shadow-sm">
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
          <div>
            <h1 className="text-lg font-semibold text-[#161410] dark:text-[#f6f2e9]">
              أكمل إعداد حسابك
            </h1>
            <p className="mt-1 text-xs text-[#655942] dark:text-[#a89f8d] leading-relaxed">
              تم تسجيل دخولك عبر Google بالبريد{' '}
              <span dir="ltr" className="font-medium text-[#161410] dark:text-[#f6f2e9]">
                {user.email}
              </span>
              . يرجى تعيين اسم مستخدم فريد وحفظه للمتابعة إلى المتجر.
            </p>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50 dark:bg-red-950/30 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-200"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4" noValidate>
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
              3 إلى 30 حرفاً (أحرف إنجليزية، أرقام، أو _ . - فقط)
            </span>
          </label>

          <button
            type="submit"
            disabled={saving || loggingOut}
            className="w-full h-11 px-4 inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-50 transition-all duration-150 cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{saving ? 'جارٍ الحفظ...' : 'حفظ اسم المستخدم والدخول للمتجر'}</span>
          </button>

          <button
            type="button"
            disabled={saving || loggingOut}
            onClick={onLogout}
            className="w-full h-10 px-4 inline-flex items-center justify-center gap-2 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-transparent text-xs font-medium text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] disabled:opacity-50 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{loggingOut ? 'جارٍ تسجيل الخروج...' : 'تسجيل الخروج'}</span>
          </button>
        </form>
      </div>
    </section>
  );
}
