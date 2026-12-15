/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {FormEvent, useCallback, useEffect, useRef, useState} from 'react';
import {
  AlertCircle,
  ArrowDownToLine,
  Bell,
  Home,
  Layers,
  LogOut,
  Moon,
  Plus,
  ShoppingBag,
  Sun,
  User,
  X,
} from 'lucide-react';
import {
  COOKIE_SESSION_TOKEN,
  depositSyp,
  fetchAccountSummary,
  fetchCurrentSession,
  fetchStoreSections,
  logoutAccount,
  markNotificationRead,
} from './api';
import {AuthView} from './components/AuthView';
import type {
  AuthMode,
  BottomTab,
  NotificationItem,
  OrderItem,
  StoreSection,
  Theme,
  TransactionItem,
  UserProfile,
} from './types';

const SECTION_IMAGES = {
  games: '/src/assets/images/section_game_charge_1797352069013.jpg',
  apps: '/src/assets/images/section_app_charge_1797352070290.jpg',
  cards: '/src/assets/images/section_gift_cards_1797352071595.jpg',
  subscriptions: '/src/assets/images/section_subscriptions_1797352070444.jpg',
  telecom: '/src/assets/images/section_telecom_balance_1797352070177.jpg',
} as const;

const SECTION_IMAGE_POOL = [
  SECTION_IMAGES.games,
  SECTION_IMAGES.apps,
  SECTION_IMAGES.cards,
  SECTION_IMAGES.subscriptions,
  SECTION_IMAGES.telecom,
];

function getSectionImage(section: StoreSection, index: number): string {
  const haystack = `${section.id} ${section.name} ${section.title}`.toLowerCase();
  if (/(game|gaming|play|pubg|freefire|ألعاب|العاب|لعبة|ببجي)/.test(haystack)) {
    return SECTION_IMAGES.games;
  }
  if (/(app|application|program|تطبيق|برامج)/.test(haystack)) {
    return SECTION_IMAGES.apps;
  }
  if (/(card|gift|voucher|بطاق|كروت|كرت|هدايا)/.test(haystack)) {
    return SECTION_IMAGES.cards;
  }
  if (/(sub|stream|media|account|اشتراك|حساب|بث|موسيقى)/.test(haystack)) {
    return SECTION_IMAGES.subscriptions;
  }
  if (/(balance|telecom|sim|mobile|net|social|رصيد|اتصال|تواصل|انترنت|إنترنت)/.test(haystack)) {
    return SECTION_IMAGES.telecom;
  }
  return SECTION_IMAGE_POOL[index % SECTION_IMAGE_POOL.length];
}

const BOTTOM_NAV_ITEMS: Array<{
  id: BottomTab;
  label: string;
  icon: typeof Home;
}> = [
  {id: 'notifications', label: 'إشعارات', icon: Bell},
  {id: 'orders', label: 'الطلبات', icon: ShoppingBag},
  {id: 'home', label: 'الرئيسية', icon: Home},
  {id: 'deposit', label: 'ايداع', icon: ArrowDownToLine},
  {id: 'account', label: 'حسابي', icon: User},
];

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

  const [authToken, setAuthToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [transactions, setTransactions] = useState<TransactionItem[]>([]);
  const [orders, setOrders] = useState<OrderItem[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [sections, setSections] = useState<StoreSection[]>([]);
  const [sectionsLoading, setSectionsLoading] = useState(false);
  const [sectionsError, setSectionsError] = useState<string | null>(null);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  const [activeTab, setActiveTab] = useState<BottomTab>('home');
  const [authMode, setAuthMode] = useState<AuthMode>('login');
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [amountInput, setAmountInput] = useState('');
  const [depositInput, setDepositInput] = useState('');
  const [walletBusy, setWalletBusy] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const balanceContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const sessionEpochRef = useRef(0);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    window.localStorage.setItem('nexin-theme', theme);
  }, [theme]);

  const loadAccountData = useCallback(async (token: string) => {
    const epoch = sessionEpochRef.current;
    try {
      const summary = await fetchAccountSummary(token);
      if (epoch !== sessionEpochRef.current) return;
      setUser(summary.user);
      setTransactions(summary.transactions);
      setOrders(summary.orders);
      setNotifications(summary.notifications);
    } catch {
      // Keep active session state if summary fetch temporarily fails
    }
  }, []);

  const loadSections = useCallback(async (token: string) => {
    const epoch = sessionEpochRef.current;
    setSectionsLoading(true);
    setSectionsError(null);
    try {
      const data = await fetchStoreSections(token);
      if (epoch !== sessionEpochRef.current) return;
      setSections(data.sections);
    } catch (err) {
      if (epoch !== sessionEpochRef.current) return;
      setSectionsError(
        err instanceof Error ? err.message : 'تعذر جلب الأقسام المتاحة',
      );
    } finally {
      if (epoch === sessionEpochRef.current) {
        setSectionsLoading(false);
      }
    }
  }, []);

  const manualAuthRef = useRef(false);

  useEffect(() => {
    let active = true;
    const epoch = sessionEpochRef.current;
    fetchCurrentSession()
      .then((res) => {
        if (!active || manualAuthRef.current || epoch !== sessionEpochRef.current) {
          return;
        }
        setAuthToken(COOKIE_SESSION_TOKEN);
        setUser(res.user);
        setAuthNotice(null);
        setWalletError(null);
        void Promise.all([
          loadAccountData(COOKIE_SESSION_TOKEN),
          loadSections(COOKIE_SESSION_TOKEN),
        ]);
      })
      .catch(() => {
        // No active server session cookie
      });
    return () => {
      active = false;
    };
  }, [loadAccountData, loadSections]);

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

  function openAuthPage(mode: AuthMode, noticeMessage?: string) {
    setAuthMode(mode);
    setAuthNotice(noticeMessage ?? null);
    setActiveTab('home');
  }

  async function handleAuthSuccess(token: string, loggedInUser: UserProfile) {
    manualAuthRef.current = true;
    sessionEpochRef.current += 1;
    setAuthToken(token);
    setUser(loggedInUser);
    setAuthNotice(null);
    setWalletError(null);
    setActiveTab('home');
    await Promise.all([loadAccountData(token), loadSections(token)]);
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    manualAuthRef.current = true;
    sessionEpochRef.current += 1;
    try {
      await logoutAccount(authToken).catch(() => {});
    } finally {
      setAuthToken(null);
      setUser(null);
      setTransactions([]);
      setOrders([]);
      setNotifications([]);
      setSections([]);
      setSectionsLoading(false);
      setSectionsError(null);
      setFailedImages({});
      setAddOpen(false);
      setAmountInput('');
      setDepositInput('');
      setWalletError(null);
      setAuthMode('login');
      setAuthNotice(null);
      setActiveTab('home');
      setLoggingOut(false);
    }
  }

  function handlePlusClick() {
    if (!authToken) {
      setAddOpen(false);
      openAuthPage('login', 'سجّل الدخول أولاً لإضافة رصيد إلى حسابك');
      return;
    }
    setWalletError(null);
    setAddOpen((prev) => !prev);
  }

  async function handleQuickDeposit(event: FormEvent) {
    event.preventDefault();
    if (!authToken) {
      openAuthPage('login', 'سجّل الدخول أولاً لإضافة رصيد');
      return;
    }
    const value = Math.round(Number(amountInput));
    if (!Number.isSafeInteger(value) || value <= 0) return;

    setWalletBusy(true);
    setWalletError(null);
    try {
      const result = await depositSyp(authToken, value);
      setUser((prev) =>
        prev ? {...prev, balanceSyp: result.balanceSyp} : prev,
      );
      setTransactions((prev) => [result.transaction, ...prev]);
      setNotifications((prev) => [result.notification, ...prev]);
      setAmountInput('');
      setAddOpen(false);
    } catch (err) {
      setWalletError(
        err instanceof Error ? err.message : 'تعذر إضافة الرصيد',
      );
    } finally {
      setWalletBusy(false);
    }
  }

  async function handleDepositSubmit(event: FormEvent) {
    event.preventDefault();
    if (!authToken) {
      openAuthPage('login', 'سجّل الدخول أولاً لإتمام الإيداع');
      return;
    }
    const value = Math.round(Number(depositInput));
    if (!Number.isSafeInteger(value) || value <= 0) return;

    setWalletBusy(true);
    setWalletError(null);
    try {
      const result = await depositSyp(authToken, value);
      setUser((prev) =>
        prev ? {...prev, balanceSyp: result.balanceSyp} : prev,
      );
      setTransactions((prev) => [result.transaction, ...prev]);
      setNotifications((prev) => [result.notification, ...prev]);
      setDepositInput('');
    } catch (err) {
      setWalletError(
        err instanceof Error ? err.message : 'تعذر تأكيد الإيداع',
      );
    } finally {
      setWalletBusy(false);
    }
  }

  async function handleMarkRead(id: number) {
    if (!authToken) return;
    setNotifications((prev) =>
      prev.map((item) => (item.id === id ? {...item, isRead: true} : item)),
    );
    await markNotificationRead(authToken, id).catch(() => {});
  }

  const balanceAmount = user?.balanceSyp ?? 0;
  const formattedBalance = balanceAmount.toLocaleString('en-US');
  const isDark = theme === 'dark';

  return (
    <div
      className={`min-h-screen flex flex-col bg-[#fcfbf8] dark:bg-[#0a0a09] text-[#161410] dark:text-[#f6f2e9] transition-colors duration-200 selection:bg-[#9c6f19] selection:text-white dark:selection:bg-[#d4af37] dark:selection:text-[#0a0a09] ${
        user ? 'pb-[62px] sm:pb-16' : ''
      }`}
    >
      <header className="sticky top-0 z-30 w-full bg-white/90 dark:bg-[#0f0e0c]/90 backdrop-blur-md border-b border-[#e8dfc8] dark:border-[#d4af37]/20 transition-colors duration-200">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-10 h-[53px] sm:h-[64px] flex items-center justify-between gap-4 sm:gap-8">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('home');
            }}
            aria-label="الرئيسية"
            title="الرئيسية"
            className="inline-flex items-center justify-center min-h-[42px] shrink-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] focus-visible:ring-offset-4 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#0f0e0c]"
          >
            <span className="relative inline-flex items-center justify-center w-[58px] h-[35px] sm:w-[64px] sm:h-[39px] overflow-hidden shrink-0">
              <img
                src="/assets/aistudio/Picsart_26-12-15_19-59-43-854_9b406b01.png"
                alt="Nexin-Store"
                className="w-[74px] h-[74px] sm:w-[82px] sm:h-[82px] max-w-none shrink-0 object-contain -translate-x-[1.5px] pointer-events-none select-none"
                draggable={false}
              />
            </span>
          </a>

          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            {user && (
              <div ref={balanceContainerRef} className="relative shrink-0">
                <div className="inline-flex items-center h-[40px] p-1 rounded-full border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#f4eedf] dark:bg-[#171410] hover:border-[#cbb57e] dark:hover:border-[#d4af37]/50 transition-colors duration-200">
                  <div
                    dir="ltr"
                    aria-label={`${formattedBalance} SYP`}
                    className="px-2.5 sm:px-3 inline-flex items-baseline gap-1 font-[family-name:var(--font-display)] whitespace-nowrap shrink-0"
                  >
                    <span className="text-[13px] font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums">
                      {formattedBalance}
                    </span>
                    <span className="text-[10.5px] font-semibold tracking-wider text-[#9a6f1a] dark:text-[#d4af37]">
                      SYP
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={handlePlusClick}
                    aria-expanded={addOpen}
                    aria-haspopup="dialog"
                    aria-label="إضافة رصيد"
                    title="إضافة رصيد"
                    className="inline-flex items-center justify-center w-[30px] h-[30px] rounded-full bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] shadow-xs hover:brightness-105 active:scale-[0.97] transition-all duration-150 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] focus-visible:ring-offset-1"
                  >
                    <Plus className="w-[15px] h-[15px]" strokeWidth={2.4} aria-hidden="true" />
                  </button>
                </div>

                {addOpen && (
                  <form
                    dir="rtl"
                    role="dialog"
                    aria-label="إضافة رصيد"
                    onSubmit={handleQuickDeposit}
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
                      {walletError && (
                        <p className="text-[11px] text-red-700 dark:text-red-300">
                          {walletError}
                        </p>
                      )}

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
                        disabled={walletBusy || !amountInput || Number(amountInput) <= 0}
                        className="w-full h-10 px-4 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 disabled:opacity-45 disabled:cursor-not-allowed transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                      >
                        {walletBusy ? 'جارٍ الإضافة...' : 'إضافة'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            <button
              type="button"
              role="switch"
              dir="ltr"
              aria-checked={isDark}
              onClick={() => setTheme(isDark ? 'light' : 'dark')}
              aria-label={isDark ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن'}
              title={isDark ? 'الوضع الفاتح' : 'الوضع الداكن'}
              className="relative inline-flex items-center w-[70px] h-[40px] p-1 rounded-full border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#f4eedf] dark:bg-[#171410] hover:border-[#cbb57e] dark:hover:border-[#d4af37]/50 transition-colors duration-200 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#0f0e0c]"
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
        </div>
      </header>

      <main className="relative flex-1 flex flex-col w-full overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_55%_45%_at_50%_50%,rgba(200,155,60,0.09),transparent_70%)] dark:bg-[radial-gradient(ellipse_55%_45%_at_50%_50%,rgba(212,175,55,0.11),transparent_70%)]"
        />

        {activeTab === 'home' &&
          (user ? (
            <section
              dir="rtl"
              aria-label="الأقسام المتاحة"
              className="relative flex-1 w-full flex flex-col"
            >
              <div
                aria-hidden="true"
                className="pointer-events-none select-none absolute inset-0 flex flex-col items-center justify-center text-center gap-6 opacity-[0.08] dark:opacity-[0.1]"
              >
                <div className="w-14 h-px bg-gradient-to-r from-transparent via-[#c89b3c] to-transparent dark:via-[#d4af37]" />
                <span className="font-[family-name:var(--font-display)] text-[clamp(2.5rem,5.2vw,4.5rem)] font-semibold tracking-tight text-[#161410] dark:text-[#f6f2e9] leading-[1.08]">
                  Nexin
                  <span className="text-[#9a6f1a] dark:text-[#d4af37]">-Store</span>
                </span>
                <div className="w-14 h-px bg-gradient-to-r from-transparent via-[#c89b3c] to-transparent dark:via-[#d4af37]" />
              </div>

              <div className="relative z-10 w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-8 sm:py-12">
                <div className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex items-center justify-between gap-4">
                  <div className="flex items-baseline gap-3 min-w-0">
                    <h1 className="text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
                      الأقسام المتاحة
                    </h1>
                    {!sectionsLoading && !sectionsError && (
                      <span className="text-xs font-medium text-[#655942] dark:text-[#a89f8d] tabular-nums whitespace-nowrap">
                        {sections.length.toLocaleString('en-US')} قسم
                      </span>
                    )}
                  </div>
                </div>

                {sectionsLoading ? (
                  <div className="pt-6 grid grid-cols-3 gap-3 sm:gap-5 lg:gap-7">
                    {[0, 1, 2].map((skeleton) => (
                      <div key={skeleton} className="flex flex-col gap-2.5 animate-pulse">
                        <div className="aspect-square w-full rounded-xl bg-[#efe7d4]/70 dark:bg-[#1b1813]" />
                        <div className="h-3.5 w-2/3 rounded bg-[#efe7d4]/70 dark:bg-[#1b1813]" />
                        <div className="h-3 w-1/2 rounded bg-[#efe7d4]/50 dark:bg-[#1b1813]/70" />
                      </div>
                    ))}
                  </div>
                ) : sectionsError ? (
                  <div className="flex-1 flex flex-col items-center justify-center py-12 text-center gap-4">
                    <div
                      role="alert"
                      className="flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200 max-w-md"
                    >
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{sectionsError}</span>
                    </div>
                    {authToken && (
                      <button
                        type="button"
                        onClick={() => loadSections(authToken)}
                        className="min-h-[40px] px-4 py-2 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 transition-all cursor-pointer whitespace-nowrap"
                      >
                        إعادة المحاولة
                      </button>
                    )}
                  </div>
                ) : sections.length === 0 ? (
                  <div className="flex-1 flex items-center justify-center py-12">
                    <p className="text-sm text-[#655942] dark:text-[#a89f8d] text-center">
                      لا توجد أقسام متاحة حالياً
                    </p>
                  </div>
                ) : (
                  <div className="pt-6 grid grid-cols-3 gap-x-3 gap-y-6 sm:gap-x-5 sm:gap-y-8 lg:gap-x-7 lg:gap-y-9">
                    {sections.map((section, index) => {
                      const title = section.title || section.name;
                      const imageUrl = getSectionImage(section, index);
                      const imageFailed = Boolean(failedImages[section.id]);

                      return (
                        <article
                          key={section.id || `${title}-${index}`}
                          className="group flex flex-col pb-3 sm:pb-4 border-b border-[#efe7d4]/80 dark:border-[#d4af37]/15 min-w-0"
                        >
                          <div className="relative aspect-square w-full overflow-hidden rounded-xl bg-[#f4eedf] dark:bg-[#151310]">
                            {!imageFailed ? (
                              <img
                                src={imageUrl}
                                alt={title}
                                referrerPolicy="no-referrer"
                                onError={() =>
                                  setFailedImages((prev) => ({
                                    ...prev,
                                    [section.id]: true,
                                  }))
                                }
                                className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                              />
                            ) : (
                              <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#f4eedf] to-[#e9dec2] dark:from-[#1b1813] dark:to-[#12100c] text-[#9a6f1a] dark:text-[#d4af37] p-2 text-center">
                                <Layers className="w-6 h-6 sm:w-7 sm:h-7" aria-hidden="true" />
                                <span className="text-[11px] sm:text-xs font-medium line-clamp-2">{title}</span>
                              </div>
                            )}
                          </div>

                          <div className="pt-2.5 sm:pt-3 flex flex-col gap-1 min-w-0">
                            <h2 className="text-xs sm:text-sm md:text-base font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
                              {title}
                            </h2>
                            <p className="text-[11px] sm:text-xs text-[#655942] dark:text-[#a89f8d] tabular-nums truncate">
                              متوفر:{' '}
                              <strong className="font-semibold text-[#161410] dark:text-[#f6f2e9]">
                                {section.availableProductsCount.toLocaleString('en-US')}
                              </strong>
                            </p>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          ) : (
            <AuthView
              mode={authMode}
              onModeChange={(nextMode) => {
                setAuthNotice(null);
                setAuthMode(nextMode);
              }}
              onAuthSuccess={handleAuthSuccess}
              notice={authNotice}
            />
          ))}

        {activeTab === 'account' &&
          (user ? (
            <section
              dir="rtl"
              aria-label="حسابي"
              className="relative w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-8 sm:py-12"
            >
              <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col">
                <div className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15">
                  <h1 className="text-xl font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    حسابي
                  </h1>
                  <p
                    dir="ltr"
                    className="mt-1 font-[family-name:var(--font-display)] text-sm font-medium text-[#9a6f1a] dark:text-[#d4af37] text-right"
                  >
                    @{user.username}
                  </p>
                </div>

                <div className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15 text-sm">
                  <div className="py-4 flex items-center justify-between gap-4">
                    <span className="text-xs text-[#655942] dark:text-[#a89f8d]">
                      البريد الإلكتروني
                    </span>
                    <span dir="ltr" className="text-xs sm:text-sm font-medium text-[#161410] dark:text-[#f6f2e9]">
                      {user.email}
                    </span>
                  </div>
                  <div className="py-4 flex items-center justify-between gap-4">
                    <span className="text-xs text-[#655942] dark:text-[#a89f8d]">
                      الرصيد الحالي
                    </span>
                    <span
                      dir="ltr"
                      className="font-[family-name:var(--font-display)] text-lg font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums"
                    >
                      {formattedBalance} SYP
                    </span>
                  </div>
                </div>

                <div className="pt-6">
                  <button
                    type="button"
                    disabled={loggingOut}
                    onClick={handleLogout}
                    className="w-full h-12 px-4 inline-flex items-center justify-center gap-2 rounded-xl border border-[#d6c293] dark:border-[#d4af37]/40 bg-[#f6efe0]/80 dark:bg-[#171410] text-sm font-semibold text-[#9a6f1a] dark:text-[#d4af37] hover:bg-gradient-to-br hover:from-[#c89b3c] hover:to-[#9a6f1a] hover:text-white hover:border-transparent dark:hover:from-[#e4c15a] dark:hover:to-[#b5882a] dark:hover:text-[#0a0a09] disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.99] transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                  >
                    <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{loggingOut ? 'جارٍ تسجيل الخروج...' : 'تسجيل الخروج'}</span>
                  </button>
                </div>
              </div>
            </section>
          ) : (
            <AuthView
              mode={authMode}
              onModeChange={(nextMode) => {
                setAuthNotice(null);
                setAuthMode(nextMode);
              }}
              onAuthSuccess={handleAuthSuccess}
              notice={authNotice}
            />
          ))}

        {activeTab === 'orders' &&
          (user ? (
            <section
              dir="rtl"
              aria-label="الطلبات"
              className="relative w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-8 sm:py-12"
            >
              <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col">
                <h1 className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 text-xl font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  الطلبات
                </h1>
                {orders.length === 0 ? (
                  <div className="flex-1 flex items-center justify-center py-12">
                    <p className="text-sm text-[#655942] dark:text-[#a89f8d] text-center">
                      لا توجد طلبات حالياً
                    </p>
                  </div>
                ) : (
                  <ul className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15">
                    {orders.map((order) => (
                      <li
                        key={order.id}
                        className="py-4 flex items-center justify-between gap-4"
                      >
                        <span className="text-sm font-medium text-[#161410] dark:text-[#f6f2e9]">
                          {order.title}
                        </span>
                        <span
                          dir="ltr"
                          className="font-[family-name:var(--font-display)] text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums"
                        >
                          {order.amountSyp.toLocaleString('en-US')} SYP
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          ) : (
            <AuthView
              mode={authMode}
              onModeChange={setAuthMode}
              onAuthSuccess={handleAuthSuccess}
              notice="سجّل الدخول لعرض طلباتك"
            />
          ))}

        {activeTab === 'deposit' &&
          (user ? (
            <section
              dir="rtl"
              aria-label="ايداع"
              className="relative w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-8 sm:py-12"
            >
              <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col">
                <h1 className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 text-xl font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  ايداع
                </h1>
                {walletError && (
                  <div
                    role="alert"
                    className="mt-5 flex items-start gap-2 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50 dark:bg-red-950/30 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-200"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{walletError}</span>
                  </div>
                )}
                <form onSubmit={handleDepositSubmit} className="mt-6 flex flex-col gap-3.5">
                  <div className="relative flex items-center">
                    <input
                      type="number"
                      min={1}
                      step="1"
                      dir="ltr"
                      value={depositInput}
                      onChange={(e) => setDepositInput(e.target.value)}
                      placeholder="0"
                      aria-label="مبلغ الإيداع بالليرة السورية"
                      className="w-full h-12 pl-3 pr-14 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] font-[family-name:var(--font-display)] text-sm font-medium text-[#161410] dark:text-[#f6f2e9] tabular-nums placeholder:text-[#9b8f77] dark:placeholder:text-[#6f6756] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                    />
                    <span
                      dir="ltr"
                      className="pointer-events-none absolute right-3.5 text-xs font-semibold tracking-wider text-[#9a6f1a] dark:text-[#d4af37]"
                    >
                      SYP
                    </span>
                  </div>
                  <button
                    type="submit"
                    disabled={walletBusy || !depositInput || Number(depositInput) <= 0}
                    className="w-full h-12 px-4 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-45 disabled:cursor-not-allowed transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                  >
                    {walletBusy ? 'جارٍ التأكيد...' : 'تأكيد الإيداع'}
                  </button>
                </form>

                {transactions.length > 0 && (
                  <div className="mt-8 pt-5 border-t border-[#efe7d4] dark:border-[#d4af37]/15">
                    <h2 className="text-xs font-semibold text-[#655942] dark:text-[#a89f8d] mb-2">
                      آخر العمليات
                    </h2>
                    <ul className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15">
                      {transactions.slice(0, 5).map((tx) => (
                        <li
                          key={tx.id}
                          className="py-3 flex items-center justify-between gap-3 text-xs"
                        >
                          <span className="text-[#161410] dark:text-[#f6f2e9]">
                            {tx.note || 'إيداع'}
                          </span>
                          <span
                            dir="ltr"
                            className="font-[family-name:var(--font-display)] font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums"
                          >
                            +{tx.amountSyp.toLocaleString('en-US')} SYP
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </section>
          ) : (
            <AuthView
              mode={authMode}
              onModeChange={setAuthMode}
              onAuthSuccess={handleAuthSuccess}
              notice="سجّل الدخول لإيداع الرصيد وحفظه في حسابك"
            />
          ))}

        {activeTab === 'notifications' &&
          (user ? (
            <section
              dir="rtl"
              aria-label="إشعارات"
              className="relative w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-8 sm:py-12"
            >
              <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col">
                <h1 className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 text-xl font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  إشعارات
                </h1>
                {notifications.length === 0 ? (
                  <div className="flex-1 flex items-center justify-center py-12">
                    <p className="text-sm text-[#655942] dark:text-[#a89f8d] text-center">
                      لا توجد إشعارات حالياً
                    </p>
                  </div>
                ) : (
                  <ul className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15">
                    {notifications.map((notif) => (
                      <li key={notif.id} className="py-4 flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                            {notif.title}
                          </p>
                          <p className="mt-1 text-xs text-[#655942] dark:text-[#a89f8d]">
                            {notif.body}
                          </p>
                        </div>
                        {!notif.isRead && (
                          <button
                            type="button"
                            onClick={() => handleMarkRead(notif.id)}
                            className="shrink-0 min-h-[36px] px-2.5 text-[11px] font-medium text-[#9a6f1a] dark:text-[#d4af37] hover:underline cursor-pointer whitespace-nowrap"
                          >
                            تمت القراءة
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          ) : (
            <AuthView
              mode={authMode}
              onModeChange={setAuthMode}
              onAuthSuccess={handleAuthSuccess}
              notice="سجّل الدخول لعرض إشعاراتك"
            />
          ))}
      </main>

      {user && (
        <nav
          dir="rtl"
          aria-label="التنقل السفلي"
          className="fixed bottom-0 left-0 right-0 z-30 h-[62px] sm:h-16 bg-white/95 dark:bg-[#0f0e0c]/95 backdrop-blur-md border-t border-[#e8dfc8] dark:border-[#d4af37]/20 transition-colors duration-200"
        >
          <div className="mx-auto max-w-[1280px] h-full px-2 sm:px-8 grid grid-cols-5 items-center">
            {BOTTOM_NAV_ITEMS.map(({id, label, icon: Icon}) => {
              const isActive = activeTab === id;
              const isCenterHome = id === 'home';

              if (isCenterHome) {
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setActiveTab(id)}
                    aria-current={isActive ? 'page' : undefined}
                    className="group relative min-h-[44px] h-full flex flex-col items-center justify-end pb-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] rounded-xl"
                  >
                    <span
                      className={`-mt-5 w-11 h-11 rounded-2xl inline-flex items-center justify-center ring-4 ring-[#fcfbf8] dark:ring-[#0a0a09] transition-all duration-150 group-active:scale-95 ${
                        isActive
                          ? 'bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] shadow-md shadow-[#9a6f1a]/20 dark:shadow-black/50'
                          : 'bg-white dark:bg-[#171410] border border-[#d6c293] dark:border-[#d4af37]/45 text-[#9a6f1a] dark:text-[#d4af37] group-hover:border-[#b5882a] dark:group-hover:border-[#d4af37]'
                      }`}
                    >
                      <Icon
                        className="w-5 h-5 shrink-0"
                        strokeWidth={isActive ? 2.25 : 1.9}
                        aria-hidden="true"
                      />
                    </span>
                    <span
                      className={`mt-1 text-[11px] leading-none whitespace-nowrap transition-colors duration-150 ${
                        isActive
                          ? 'font-semibold text-[#9a6f1a] dark:text-[#d4af37]'
                          : 'font-medium text-[#655942] dark:text-[#a89f8d] group-hover:text-[#161410] dark:group-hover:text-[#f6f2e9]'
                      }`}
                    >
                      {label}
                    </span>
                  </button>
                );
              }

              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`relative min-h-[44px] h-full flex flex-col items-center justify-center gap-1 rounded-xl transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] ${
                    isActive
                      ? 'text-[#9a6f1a] dark:text-[#d4af37]'
                      : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`absolute top-0 h-[2px] w-7 rounded-full transition-opacity duration-150 ${
                      isActive
                        ? 'opacity-100 bg-[#9a6f1a] dark:bg-[#d4af37]'
                        : 'opacity-0'
                    }`}
                  />
                  <Icon
                    className="w-5 h-5 shrink-0"
                    strokeWidth={isActive ? 2.2 : 1.8}
                    aria-hidden="true"
                  />
                  <span
                    className={`text-[11px] leading-none whitespace-nowrap ${
                      isActive ? 'font-semibold' : 'font-medium'
                    }`}
                  >
                    {label}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>
      )}
    </div>
  );
}
