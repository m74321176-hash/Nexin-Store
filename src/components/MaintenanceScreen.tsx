import {Moon, ShieldCheck, Sun, Wrench} from 'lucide-react';
import type {Theme} from '../types';

interface MaintenanceScreenProps {
  theme: Theme;
  message: string;
  onToggleTheme: () => void;
  onOpenAdmin: () => void;
}

export function MaintenanceScreen({
  theme,
  message,
  onToggleTheme,
  onOpenAdmin,
}: MaintenanceScreenProps) {
  const isDark = theme === 'dark';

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
              الموقع في وضع الصيانة
            </h1>
            <p className="text-sm leading-relaxed text-[#655942] dark:text-[#c7bc9f] whitespace-pre-wrap">
              {message}
            </p>
          </div>

          <div className="pt-3 border-t border-[#efe7d4] dark:border-[#d4af37]/15 flex justify-center">
            <button
              type="button"
              onClick={onOpenAdmin}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#655942] dark:text-[#a89f8d] hover:text-[#9a6f1a] dark:hover:text-[#d4af37] transition-colors cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
              <span>دخول الإدارة</span>
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
