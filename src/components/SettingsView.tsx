import {useEffect} from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Lock,
  LogOut,
  MessageSquare,
  Trash2,
} from 'lucide-react';

interface SettingsViewProps {
  hasSession: boolean;
  loggingOut: boolean;
  onBack: () => void;
  onOpenSecurity: () => void;
  onOpenSupport: () => void;
  onLogout: () => void;
  onOpenDeleteAccount: () => void;
}

export function SettingsView({
  hasSession,
  loggingOut,
  onBack,
  onOpenSecurity,
  onOpenSupport,
  onLogout,
  onOpenDeleteAccount,
}: SettingsViewProps) {
  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.scrollTo(0, 0);
    }
  }, []);

  return (
    <section
      dir="rtl"
      aria-label="الإعدادات"
      className="relative w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-6 sm:py-10"
    >
      <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col gap-6">
        <header className="flex items-center gap-3 pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
          <button
            type="button"
            onClick={onBack}
            aria-label="العودة إلى حسابي"
            className="inline-flex items-center justify-center w-11 h-11 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#13110e] text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] transition-colors duration-150 cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
          >
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
              الإعدادات
            </h1>
            <p className="mt-0.5 text-xs text-[#655942] dark:text-[#a89f8d] truncate">
              الأمان والدعم وإدارة جلسة الحساب
            </p>
          </div>
        </header>

        {hasSession && (
          <div className="rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15 overflow-hidden">
            <button
              type="button"
              onClick={onOpenSecurity}
              className="w-full px-4 sm:px-5 py-4 flex items-center justify-between gap-3 text-right hover:bg-[#faf7ef]/80 dark:hover:bg-[#191611] active:scale-[0.995] transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span
                  aria-hidden="true"
                  className="w-10 h-10 rounded-xl bg-[#f4eedf] dark:bg-[#1b1812] text-[#9a6f1a] dark:text-[#d4af37] inline-flex items-center justify-center shrink-0"
                >
                  <Lock className="w-4 h-4" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
                    طرق تسجيل الدخول والأمان
                  </span>
                  <span className="mt-0.5 block text-xs text-[#655942] dark:text-[#a89f8d] truncate">
                    حساب Google وكلمة المرور المرتبطة بحسابك
                  </span>
                </span>
              </span>
              <ArrowLeft
                className="w-4 h-4 shrink-0 text-[#9a6f1a] dark:text-[#d4af37]"
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              onClick={onOpenSupport}
              className="w-full px-4 sm:px-5 py-4 flex items-center justify-between gap-3 text-right hover:bg-[#faf7ef]/80 dark:hover:bg-[#191611] active:scale-[0.995] transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span
                  aria-hidden="true"
                  className="w-10 h-10 rounded-xl bg-[#f4eedf] dark:bg-[#1b1812] text-[#9a6f1a] dark:text-[#d4af37] inline-flex items-center justify-center shrink-0"
                >
                  <MessageSquare className="w-4 h-4" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
                    دردشة مباشرة مع الدعم
                  </span>
                  <span className="mt-0.5 block text-xs text-[#655942] dark:text-[#a89f8d] truncate">
                    تواصل مباشر وفوري مع فريق خدمة العملاء
                  </span>
                </span>
              </span>
              <ArrowLeft
                className="w-4 h-4 shrink-0 text-[#9a6f1a] dark:text-[#d4af37]"
                aria-hidden="true"
              />
            </button>
          </div>
        )}

        <div className="flex flex-col gap-3">
          <button
            type="button"
            disabled={loggingOut}
            onClick={onLogout}
            className="w-full h-12 px-4 inline-flex items-center justify-center gap-2 rounded-xl border border-[#d6c293] dark:border-[#d4af37]/40 bg-[#f6efe0]/80 dark:bg-[#171410] text-sm font-semibold text-[#9a6f1a] dark:text-[#d4af37] hover:bg-gradient-to-br hover:from-[#c89b3c] hover:to-[#9a6f1a] hover:text-white hover:border-transparent dark:hover:from-[#e4c15a] dark:hover:to-[#b5882a] dark:hover:text-[#0a0a09] disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.99] transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
          >
            <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{loggingOut ? 'جارٍ تسجيل الخروج...' : 'تسجيل الخروج'}</span>
          </button>

          {hasSession && (
            <div className="pt-3 mt-1 border-t border-[#efe7d4] dark:border-[#d4af37]/15">
              <button
                type="button"
                disabled={loggingOut}
                onClick={onOpenDeleteAccount}
                className="w-full h-12 px-4 inline-flex items-center justify-center gap-2 rounded-xl border border-red-300 dark:border-red-500/35 bg-white dark:bg-[#13110e] text-sm font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.99] transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
              >
                <Trash2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>حذف حسابي</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
