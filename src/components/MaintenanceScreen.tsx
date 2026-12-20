import {FormEvent, useEffect, useRef, useState} from 'react';
import {AlertCircle, Moon, ShieldCheck, Sun, Wrench} from 'lucide-react';
import {COOKIE_SESSION_TOKEN, loginAccount} from '../api';
import {runGoogleOAuthPopup} from '../lib/googlePopup';
import type {Theme, UserProfile} from '../types';

interface MaintenanceScreenProps {
  theme: Theme;
  message: string;
  onToggleTheme: () => void;
  onAdminAuthenticated: (token: string, user: UserProfile) => void;
}

export function MaintenanceScreen({
  theme,
  message,
  onToggleTheme,
  onAdminAuthenticated,
}: MaintenanceScreenProps) {
  const isDark = theme === 'dark';
  const [showSignIn, setShowSignIn] = useState(false);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const googleCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      googleCleanupRef.current?.();
      googleCleanupRef.current = null;
    };
  }, []);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || googleBusy) return;
    const trimmed = identifier.trim();
    if (!trimmed || !password) {
      setErrorMessage('يرجى إدخال البريد الإلكتروني وكلمة المرور.');
      return;
    }

    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await loginAccount({identifier: trimmed, password});
      setPassword('');
      if (!res.user?.isAdmin) {
        setErrorMessage('غير مصرح بالوصول أثناء وضع الصيانة.');
        return;
      }
      onAdminAuthenticated(res.accessToken ?? res.token, res.user);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'تعذر تسجيل الدخول حالياً.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleGoogleSignIn() {
    if (busy || googleBusy) return;
    setErrorMessage(null);
    setGoogleBusy(true);
    googleCleanupRef.current?.();
    const cancel = await runGoogleOAuthPopup({
      intent: 'login',
      onSuccess: (loggedUser) => {
        if (!loggedUser?.isAdmin) {
          setErrorMessage('غير مصرح بالوصول أثناء وضع الصيانة.');
          return;
        }
        onAdminAuthenticated(COOKIE_SESSION_TOKEN, loggedUser);
      },
      onError: (msg) => {
        setErrorMessage(msg);
      },
      onFinish: () => {
        setGoogleBusy(false);
      },
    });
    googleCleanupRef.current = cancel;
  }

  return (
    <div
      dir="rtl"
      className="min-h-screen flex flex-col bg-[#fcfbf8] dark:bg-[#0a0a09] text-[#161410] dark:text-[#f6f2e9] transition-colors duration-200"
    >
      <header className="w-full border-b border-[#e8dfc8] dark:border-[#d4af37]/20 bg-white/90 dark:bg-[#0f0e0c]/90 backdrop-blur-md">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-10 h-[56px] sm:h-[64px] flex items-center justify-between gap-4">
          <div className="inline-flex items-center gap-2.5">
            <span className="relative inline-flex items-center justify-center w-[58px] h-[35px] sm:w-[64px] sm:h-[39px] overflow-hidden shrink-0">
              <img
                src="/assets/aistudio/Picsart_26-12-15_19-59-43-854_9b406b01.png"
                alt="Nexin-Store"
                className="w-[74px] h-[74px] sm:w-[82px] sm:h-[82px] max-w-none shrink-0 object-contain -translate-x-[1.5px] pointer-events-none select-none"
                draggable={false}
              />
            </span>
          </div>

          <button
            type="button"
            role="switch"
            dir="ltr"
            aria-checked={isDark}
            onClick={onToggleTheme}
            aria-label={isDark ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن'}
            className="relative inline-flex items-center w-[70px] h-[40px] p-1 rounded-full border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#f4eedf] dark:bg-[#171410] transition-colors duration-200 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
          >
            <span
              aria-hidden="true"
              className={`absolute top-1 left-1 w-[30px] h-[30px] rounded-full bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] shadow-xs transition-transform duration-200 ease-out ${
                isDark ? 'translate-x-[30px]' : 'translate-x-0'
              }`}
            />
            <span className="relative z-10 grid grid-cols-2 items-center justify-items-center w-full h-full">
              <Sun
                className={`w-[15px] h-[15px] transition-colors duration-200 ${
                  isDark ? 'text-[#7d735e]' : 'text-white'
                }`}
                aria-hidden="true"
              />
              <Moon
                className={`w-[15px] h-[15px] transition-colors duration-200 ${
                  isDark ? 'text-[#0a0a09]' : 'text-[#8a7c60]'
                }`}
                aria-hidden="true"
              />
            </span>
          </button>
        </div>
      </header>

      <main className="relative flex-1 flex items-center justify-center px-4 py-12 overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_55%_45%_at_50%_50%,rgba(200,155,60,0.09),transparent_70%)] dark:bg-[radial-gradient(ellipse_55%_45%_at_50%_50%,rgba(212,175,55,0.11),transparent_70%)]"
        />

        <div className="relative z-10 w-full max-w-md rounded-2xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] p-7 sm:p-9 text-center space-y-5 shadow-xs">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-[#f4eedf] dark:bg-[#1b1813] border border-[#e3d7b8] dark:border-[#d4af37]/30 inline-flex items-center justify-center text-[#9a6f1a] dark:text-[#d4af37]">
            <Wrench className="w-6 h-6" aria-hidden="true" />
          </div>

          <div className="space-y-2.5">
            <h1 className="text-xl sm:text-2xl font-semibold text-[#161410] dark:text-[#f6f2e9]">
              الخدمة في وضع الصيانة حالياً
            </h1>
            <p className="text-sm leading-relaxed text-[#655942] dark:text-[#c7bc9f] whitespace-pre-wrap">
              {message}
            </p>
          </div>

          {!showSignIn ? (
            <div className="pt-3 border-t border-[#efe7d4] dark:border-[#d4af37]/15 flex justify-center">
              <button
                type="button"
                onClick={() => {
                  setErrorMessage(null);
                  setShowSignIn(true);
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#655942] dark:text-[#a89f8d] hover:text-[#9a6f1a] dark:hover:text-[#d4af37] transition-colors cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                <span>دخول الإدارة</span>
              </button>
            </div>
          ) : (
            <form
              onSubmit={handleSubmit}
              className="pt-4 border-t border-[#efe7d4] dark:border-[#d4af37]/15 text-right space-y-3"
            >
              {errorMessage && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50 dark:bg-red-950/30 px-3 py-2.5 text-xs text-red-800 dark:text-red-200"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{errorMessage}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="maintenance-login-id"
                  className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c] mb-1"
                >
                  البريد الإلكتروني أو اسم المستخدم
                </label>
                <input
                  id="maintenance-login-id"
                  type="text"
                  required
                  dir="ltr"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                />
              </div>

              <div>
                <label
                  htmlFor="maintenance-login-password"
                  className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c] mb-1"
                >
                  كلمة المرور
                </label>
                <input
                  id="maintenance-login-password"
                  type="password"
                  required
                  dir="ltr"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                />
              </div>

              <button
                type="submit"
                disabled={busy || googleBusy}
                className="w-full h-11 px-4 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-45 cursor-pointer transition-all"
              >
                {busy ? 'جارٍ الدخول...' : 'تسجيل الدخول'}
              </button>

              <button
                type="button"
                disabled={busy || googleBusy}
                onClick={() => void handleGoogleSignIn()}
                className="w-full h-10 px-4 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#f9f5eb] dark:bg-[#171410] text-xs font-medium text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] disabled:opacity-45 cursor-pointer transition-colors"
              >
                {googleBusy ? 'جارٍ التحقق...' : 'المتابعة عبر Google'}
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowSignIn(false);
                  setErrorMessage(null);
                  setPassword('');
                }}
                className="w-full h-9 text-xs font-medium text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer transition-colors"
              >
                إلغاء
              </button>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
