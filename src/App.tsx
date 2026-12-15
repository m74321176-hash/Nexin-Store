/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {FormEvent, useEffect, useRef, useState} from 'react';
import {Moon, Plus, Sun, X} from 'lucide-react';

type Theme = 'light' | 'dark';

export default function App() {
  const [theme, setTheme] = useState<Theme>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('nexin-theme');
      if (saved === 'dark' || saved === 'light') {
        return saved;
      }
    }
    return 'light';
  });

  const [balanceAmount, setBalanceAmount] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('nexin-balance');
      const parsed = saved ? Number(saved) : 0;
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    }
    return 0;
  });

  const [addOpen, setAddOpen] = useState(false);
  const [amountInput, setAmountInput] = useState('');
  const balanceContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    window.localStorage.setItem('nexin-theme', theme);
  }, [theme]);

  useEffect(() => {
    window.localStorage.setItem('nexin-balance', String(balanceAmount));
  }, [balanceAmount]);

  useEffect(() => {
    if (!addOpen) return;

    inputRef.current?.focus();

    function handleClickOutside(event: MouseEvent) {
      if (
        balanceContainerRef.current &&
        !balanceContainerRef.current.contains(event.target as Node)
      ) {
        setAddOpen(false);
      }
    }

    function handleEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setAddOpen(false);
      }
    }

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [addOpen]);

  function handleAddBalance(event: FormEvent) {
    event.preventDefault();
    const value = Number(amountInput);
    if (!Number.isFinite(value) || value <= 0) return;
    setBalanceAmount((prev) => prev + Math.round(value));
    setAmountInput('');
    setAddOpen(false);
  }

  const formattedBalance = balanceAmount.toLocaleString('en-US');
  const isDark = theme === 'dark';

  return (
    <div className="min-h-screen flex flex-col bg-[#fcfbf8] dark:bg-[#0a0a09] text-[#161410] dark:text-[#f6f2e9] transition-colors duration-200 selection:bg-[#9c6f19] selection:text-white dark:selection:bg-[#d4af37] dark:selection:text-[#0a0a09]">
      <header className="sticky top-0 z-30 w-full bg-white/90 dark:bg-[#0f0e0c]/90 backdrop-blur-md border-b border-[#e8dfc8] dark:border-[#d4af37]/20 transition-colors duration-200">
        <div className="mx-auto max-w-[1280px] px-6 sm:px-10 h-[72px] flex items-center justify-between gap-6 sm:gap-8">
          <a
            href="/"
            className="inline-flex items-center gap-3 min-h-[44px] font-[family-name:var(--font-display)] text-xl font-bold tracking-[-0.02em] text-[#161410] dark:text-[#f6f2e9] whitespace-nowrap shrink-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] focus-visible:ring-offset-4 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#0f0e0c]"
          >
            <span
              aria-hidden="true"
              className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] shadow-xs ring-1 ring-[#9a6f1a]/25 dark:ring-[#f0d67a]/30"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                className="w-4 h-4"
                stroke="currentColor"
                strokeWidth="2.3"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M6 18V6l12 12V6" />
              </svg>
            </span>
            <span>
              Nexin
              <span className="text-[#9a6f1a] dark:text-[#d4af37] font-semibold">
                -Store
              </span>
            </span>
          </a>

          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
            <div ref={balanceContainerRef} className="relative shrink-0">
              <div className="inline-flex items-center h-[44px] p-[2px] rounded-[10px] border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#faf7ef] dark:bg-[#151310] transition-colors duration-150">
                <div
                  dir="ltr"
                  aria-label={`${formattedBalance} SYP`}
                  className="px-3 sm:px-3.5 inline-flex items-baseline gap-1.5 font-[family-name:var(--font-display)] whitespace-nowrap shrink-0"
                >
                  <span className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums">
                    {formattedBalance}
                  </span>
                  <span className="text-[11px] font-semibold tracking-wider text-[#9a6f1a] dark:text-[#d4af37]">
                    SYP
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => setAddOpen((prev) => !prev)}
                  aria-expanded={addOpen}
                  aria-haspopup="dialog"
                  aria-label="إضافة رصيد"
                  title="إضافة رصيد"
                  className="inline-flex items-center justify-center w-10 h-10 rounded-[8px] bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] hover:brightness-105 active:scale-[0.97] transition-all duration-150 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] focus-visible:ring-offset-1"
                >
                  <Plus className="w-4 h-4" strokeWidth={2.4} aria-hidden="true" />
                </button>
              </div>

              {addOpen && (
                <form
                  dir="rtl"
                  role="dialog"
                  aria-label="إضافة رصيد"
                  onSubmit={handleAddBalance}
                  className="absolute right-0 mt-2 w-64 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] p-4 shadow-sm"
                >
                  <div className="flex items-center justify-between gap-4 pb-3 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
                    <span className="text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]">
                      إضافة رصيد
                    </span>
                    <button
                      type="button"
                      onClick={() => setAddOpen(false)}
                      aria-label="إغلاق"
                      className="w-10 h-10 -my-2 -ml-2 inline-flex items-center justify-center rounded-lg text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9] hover:bg-[#f4eedf] dark:hover:bg-[#1f1c16] transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="pt-3 flex flex-col gap-3">
                    <div className="relative flex items-center">
                      <input
                        ref={inputRef}
                        type="number"
                        min={1}
                        step="1"
                        dir="ltr"
                        value={amountInput}
                        onChange={(e) => setAmountInput(e.target.value)}
                        placeholder="0"
                        className="w-full h-10 pl-3 pr-12 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#faf7ef] dark:bg-[#0f0e0c] font-[family-name:var(--font-display)] text-sm font-medium text-[#161410] dark:text-[#f6f2e9] tabular-nums placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                      />
                      <span
                        dir="ltr"
                        className="pointer-events-none absolute right-3 text-[11px] font-semibold tracking-wider text-[#9a6f1a] dark:text-[#d4af37]"
                      >
                        SYP
                      </span>
                    </div>

                    <button
                      type="submit"
                      disabled={!amountInput || Number(amountInput) <= 0}
                      className="w-full h-10 px-4 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 disabled:opacity-45 disabled:cursor-not-allowed transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                    >
                      إضافة
                    </button>
                  </div>
                </form>
              )}
            </div>

            <button
              type="button"
              onClick={() => setTheme(isDark ? 'light' : 'dark')}
              aria-label={isDark ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن'}
              title={isDark ? 'الوضع الفاتح' : 'الوضع الداكن'}
              className="inline-flex items-center justify-center w-[44px] h-[44px] rounded-[10px] border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#faf7ef] dark:bg-[#151310] text-[#9a6f1a] dark:text-[#d4af37] hover:bg-[#f4eedf] dark:hover:bg-[#1c1914] hover:border-[#cbb57e] dark:hover:border-[#d4af37]/50 active:scale-[0.98] transition-all duration-150 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#0f0e0c]"
            >
              {isDark ? (
                <Sun className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Moon className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </header>

      <main className="relative flex-1 flex items-center justify-center px-6 sm:px-10 py-20 overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_55%_45%_at_50%_50%,rgba(200,155,60,0.09),transparent_70%)] dark:bg-[radial-gradient(ellipse_55%_45%_at_50%_50%,rgba(212,175,55,0.11),transparent_70%)]"
        />
        <div className="relative w-full max-w-[1280px] flex flex-col items-center justify-center text-center gap-5">
          <div
            aria-hidden="true"
            className="w-14 h-px bg-gradient-to-r from-transparent via-[#c89b3c] to-transparent dark:via-[#d4af37]"
          />
          <h1 className="font-[family-name:var(--font-display)] text-[clamp(2.5rem,5.2vw,4.5rem)] font-semibold tracking-tight text-[#161410] dark:text-[#f6f2e9] leading-[1.08] text-balance">
            Nexin
            <span className="text-[#9a6f1a] dark:text-[#d4af37]">-Store</span>
          </h1>
          <div
            aria-hidden="true"
            className="w-14 h-px bg-gradient-to-r from-transparent via-[#c89b3c] to-transparent dark:via-[#d4af37]"
          />
        </div>
      </main>

      <footer className="w-full border-t border-[#e8dfc8] dark:border-[#d4af37]/20 bg-white/60 dark:bg-[#0f0e0c]/60 transition-colors duration-200">
        <div className="mx-auto max-w-[1280px] px-6 sm:px-10 h-14 flex items-center justify-between text-xs text-[#655942] dark:text-[#a89f8d]">
          <span className="font-[family-name:var(--font-display)] font-medium text-[#161410] dark:text-[#f6f2e9]">
            Nexin<span className="text-[#9a6f1a] dark:text-[#d4af37]">-Store</span>
          </span>
          <span className="tabular-nums">&copy; {new Date().getFullYear()}</span>
        </div>
      </footer>
    </div>
  );
}
