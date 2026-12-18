/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowLeft,
  Bell,
  History,
  Home,
  Layers,
  Lock,
  LogOut,
  MessageSquare,
  Moon,
  Plus,
  ShieldCheck,
  ShoppingBag,
  Sun,
  Trash2,
  User,
} from 'lucide-react';
import {
  ApiError,
  COOKIE_SESSION_TOKEN,
  clearClientAuthTokens,
  deleteAllNotifications,
  fetchAccountSummary,
  fetchCurrentSession,
  fetchPublicMaintenance,
  fetchPublicNews,
  fetchStoreSections,
  logoutAccount,
  markNotificationRead,
  registerFcmToken,
} from './api';
import {AccountSecuritySection} from './components/AccountSecuritySection';
import {AuthView} from './components/AuthView';
import {CompleteUsernameView} from './components/CompleteUsernameView';
import {DeleteAccountModal} from './components/DeleteAccountModal';
import {DepositHistoryView} from './components/DepositHistoryView';
import {DepositView} from './components/DepositView';
import {MaintenanceScreen} from './components/MaintenanceScreen';
import {NewsTickerBar} from './components/NewsTickerBar';
import {NotificationPreferencesView} from './components/NotificationPreferencesView';
import {OrdersView} from './components/OrdersView';
import {
  clearCachedSectionProducts,
  SectionProductsView,
} from './components/SectionProductsView';
import {SupportChatView} from './components/SupportChatView';
import {isOfficialAndroidApp} from './lib/googlePopup';
import {formatSypAmount} from './format';
import iconApps from './assets/images/icon_section_apps_1797357094315.jpg';
import iconCards from './assets/images/icon_section_cards_1797357092520.jpg';
import iconGames from './assets/images/icon_section_games_1797357094462.jpg';
import iconSubscriptions from './assets/images/icon_section_subscriptions_1797357094047.jpg';
import iconTelegram from './assets/images/icon_section_telegram_1797357314665.jpg';
import iconTelecom from './assets/images/icon_section_telecom_1797357096817.jpg';
import {
  getCachedSectionIconUrl,
  invalidateCachedSectionIcon,
  isSectionIconDecoded,
  markSectionIconDecoded,
  preloadSectionIcons,
} from './sectionIconCache';
import type {
  AuthMode,
  BottomTab,
  MaintenanceSettings,
  NewsTickerSettings,
  NotificationItem,
  OrderItem,
  StoreSection,
  Theme,
  UserProfile,
} from './types';

const SECTION_IMAGES = {
  games: iconGames,
  apps: iconApps,
  cards: iconCards,
  subscriptions: iconSubscriptions,
  telegram: iconTelegram,
  telecom: iconTelecom,
} as const;

const SECTION_IMAGE_POOL = [
  SECTION_IMAGES.games,
  SECTION_IMAGES.apps,
  SECTION_IMAGES.cards,
  SECTION_IMAGES.subscriptions,
  SECTION_IMAGES.telecom,
];

const LazyAdminView = lazy(() =>
  import('./components/AdminView').then((mod) => ({default: mod.AdminView})),
);

const ALL_SECTION_ICON_URLS = Object.values(SECTION_IMAGES);
const CACHED_USER_KEY = 'nexin-cached-user-v1';
const CACHED_SECTIONS_KEY = 'nexin-cached-sections-v1';
const CACHED_NEWS_KEY = 'nexin-cached-news-v1';

if (typeof window !== 'undefined') {
  void preloadSectionIcons(ALL_SECTION_ICON_URLS);
}

function readCachedUser(): UserProfile | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CACHED_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UserProfile;
    return parsed && typeof parsed.id === 'number'
      ? {...parsed, isAdmin: false}
      : null;
  } catch {
    return null;
  }
}

function writeCachedUser(nextUser: UserProfile | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!nextUser) {
      window.localStorage.removeItem(CACHED_USER_KEY);
    } else {
      const {isAdmin: _omitAdmin, ...safeUser} = nextUser;
      void _omitAdmin;
      window.localStorage.setItem(CACHED_USER_KEY, JSON.stringify(safeUser));
    }
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function readCachedSections(): StoreSection[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CACHED_SECTIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoreSection[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeCachedSections(nextSections: StoreSection[]): void {
  if (typeof window === 'undefined') return;
  try {
    if (nextSections.length === 0) {
      window.localStorage.removeItem(CACHED_SECTIONS_KEY);
    } else {
      window.localStorage.setItem(
        CACHED_SECTIONS_KEY,
        JSON.stringify(nextSections),
      );
    }
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

const DEFAULT_CLIENT_NEWS: NewsTickerSettings = {
  enabled: false,
  speedPxPerSec: 75,
  items: [],
  updatedAt: null,
};

function readCachedNews(): NewsTickerSettings {
  if (typeof window === 'undefined') return DEFAULT_CLIENT_NEWS;
  try {
    const raw = window.localStorage.getItem(CACHED_NEWS_KEY);
    if (!raw) return DEFAULT_CLIENT_NEWS;
    const parsed = JSON.parse(raw) as NewsTickerSettings;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) {
      return DEFAULT_CLIENT_NEWS;
    }
    return {
      enabled: Boolean(parsed.enabled),
      speedPxPerSec:
        typeof parsed.speedPxPerSec === 'number' ? parsed.speedPxPerSec : 75,
      items: parsed.items,
      updatedAt: parsed.updatedAt ?? null,
    };
  } catch {
    return DEFAULT_CLIENT_NEWS;
  }
}

function writeCachedNews(nextNews: NewsTickerSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CACHED_NEWS_KEY, JSON.stringify(nextNews));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function SectionIconImage({
  originalUrl,
  cachedUrl,
  alt,
  onAllFailed,
}: {
  originalUrl: string;
  cachedUrl: string;
  alt: string;
  onAllFailed: () => void;
}) {
  const [activeSrc, setActiveSrc] = useState(() => cachedUrl);
  const [loaded, setLoaded] = useState(() => isSectionIconDecoded(cachedUrl));
  const hasLoadedOriginalRef = useRef(false);

  useEffect(() => {
    if (
      cachedUrl !== activeSrc &&
      cachedUrl !== originalUrl &&
      !hasLoadedOriginalRef.current
    ) {
      setActiveSrc(cachedUrl);
      if (isSectionIconDecoded(cachedUrl)) {
        setLoaded(true);
      }
    }
  }, [activeSrc, cachedUrl, originalUrl]);

  return (
    <>
      {!loaded && (
        <div
          aria-hidden="true"
          className="absolute inset-0 overflow-hidden bg-[#f4eedf] dark:bg-[#171410]"
        />
      )}
      <img
        src={activeSrc}
        alt={alt}
        loading="eager"
        decoding="async"
        referrerPolicy="no-referrer"
        onLoad={() => {
          if (activeSrc === originalUrl) {
            hasLoadedOriginalRef.current = true;
          }
          markSectionIconDecoded(activeSrc);
          setLoaded(true);
        }}
        onError={() => {
          if (activeSrc !== originalUrl) {
            invalidateCachedSectionIcon(originalUrl);
            setActiveSrc(originalUrl);
            setLoaded(isSectionIconDecoded(originalUrl));
            return;
          }
          onAllFailed();
        }}
        className={`w-full h-full object-cover scale-[1.01] transition-[opacity,transform] duration-300 ease-out group-hover:scale-[1.04] ${
          loaded ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </>
  );
}

function normalizeSectionMatchText(section: StoreSection): string {
  return `${section.id} ${section.name} ${section.title}`
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

function getSectionDisplayRank(section: StoreSection): number {
  const haystack = normalizeSectionMatchText(section);

  if (
    /(^|[^a-z])ai([^a-z]|$)|تفعيل\s*ai|ذكاء|chatgpt|openai|claude|gemini|استراكات/.test(
      haystack,
    )
  ) {
    return 4;
  }
  if (
    /(telegram|\btg\b|تلغرام|تليجرام|تيليجرام|تيلغرام|تلقرام|تلجرام)/.test(
      haystack,
    )
  ) {
    return 3;
  }
  if (/(syriatel|سيريتل|سيرياتيل|سيرياتل)/.test(haystack)) {
    return 6;
  }
  if (/(\bmtn\b|ام\s*تي\s*ان)/.test(haystack)) {
    return 7;
  }
  if (
    /(card|gift|voucher|code|codes|بطاق|اكواد|كروت|كرت|هدايا|قسائ|قسايم)/.test(
      haystack,
    )
  ) {
    return 5;
  }
  if (/(\bapps?\b|\bapplications?\b|تطبيق|برامج)/.test(haystack)) {
    return 0;
  }
  if (
    /(\bgames?\b|gaming|play|pubg|freefire|mlbb|valorant|fortnite|العاب|لعبه|ببجي|فري|شدات|جواهر)/.test(
      haystack,
    )
  ) {
    return 1;
  }
  if (
    /(sub|stream|media|account|netflix|spotify|shahid|vip|youtube|iptv|اشتراك)/.test(
      haystack,
    )
  ) {
    return 2;
  }
  return 100;
}

function getSectionImage(section: StoreSection, index: number): string {
  const haystack = normalizeSectionMatchText(section);
  if (/(telegram|tg|تلغرام|تليجرام|تيليجرام|تيلغرام|تلقرام|تلجرام)/.test(haystack)) {
    return SECTION_IMAGES.telegram;
  }
  if (/(game|gaming|play|pubg|freefire|ff|mlbb|valorant|cod|fortnite|العاب|لعبه|ببجي|فري|شدات|جواهر|لعب)/.test(haystack)) {
    return SECTION_IMAGES.games;
  }
  if (/(card|gift|voucher|itunes|playstation|xbox|steam|razer|بطاق|اكواد|كروت|كرت|هدايا|قسائ|قسايم)/.test(haystack)) {
    return SECTION_IMAGES.cards;
  }
  if (/(sub|stream|media|account|netflix|spotify|shahid|vip|youtube|iptv|اشتراك|استراك|حساب|بث|موسيقى|منصات|(^|[^a-z])ai([^a-z]|$))/.test(haystack)) {
    return SECTION_IMAGES.subscriptions;
  }
  if (/(balance|telecom|sim|mobile|net|syriatel|mtn|internet|data|wifi|وحدات|رصيد|اتصال|شريحه|سيريتل|سيرياتيل|انترنت|باقات)/.test(haystack)) {
    return SECTION_IMAGES.telecom;
  }
  if (/(\bapps?\b|\bapplications?\b|program|chat|voice|live|social|tiktok|bigo|yalla|تطبيق|برامج|دردشه|صوت|لايف|تواصل)/.test(haystack)) {
    return SECTION_IMAGES.apps;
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

  const [isAdminPanelOpen, setIsAdminPanelOpen] = useState(false);
  const [serverVerifiedAdmin, setServerVerifiedAdmin] = useState(false);

  const initialCachedUserRef = useRef<UserProfile | null | undefined>(undefined);
  if (initialCachedUserRef.current === undefined) {
    initialCachedUserRef.current = readCachedUser();
  }
  const initialCachedUser = initialCachedUserRef.current;

  const [authToken, setAuthToken] = useState<string | null>(() =>
    initialCachedUser ? COOKIE_SESSION_TOKEN : null,
  );
  const [user, setUser] = useState<UserProfile | null>(() => initialCachedUser);
  const [orders, setOrders] = useState<OrderItem[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [deletingNotifications, setDeletingNotifications] = useState(false);
  const [confirmDeleteNotifications, setConfirmDeleteNotifications] =
    useState(false);
  const [notificationsError, setNotificationsError] = useState<string | null>(
    null,
  );
  const [sections, setSections] = useState<StoreSection[]>(() =>
    initialCachedUser ? readCachedSections() : [],
  );
  const [sectionsLoading, setSectionsLoading] = useState(false);
  const [sectionsError, setSectionsError] = useState<string | null>(null);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const [cachedIconUrls, setCachedIconUrls] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const url of ALL_SECTION_ICON_URLS) {
      initial[url] = getCachedSectionIconUrl(url);
    }
    return initial;
  });

  const [activeTab, setActiveTab] = useState<BottomTab>('home');
  const [selectedSection, setSelectedSection] = useState<StoreSection | null>(
    null,
  );
  const [depositHistoryReturnTab, setDepositHistoryReturnTab] =
    useState<'account' | 'deposit'>('account');
  const [authMode, setAuthMode] = useState<AuthMode>('login');
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [orderNotice, setOrderNotice] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [newsSettings, setNewsSettings] = useState<NewsTickerSettings>(() =>
    readCachedNews(),
  );
  const [maintenance, setMaintenance] = useState<MaintenanceSettings>({
    enabled: false,
    message:
      'الموقع قيد الصيانة حالياً لتطوير وتحسين الخدمات، يرجى المحاولة بعد قليل.',
    updatedAt: null,
  });

  const sessionEpochRef = useRef(0);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const normalizeUrlToRoot = () => {
      if (
        window.location.pathname !== '/' ||
        window.location.search !== '' ||
        window.location.hash !== ''
      ) {
        window.history.replaceState(null, '', '/');
      }
    };
    normalizeUrlToRoot();
    window.addEventListener('popstate', normalizeUrlToRoot);
    window.addEventListener('hashchange', normalizeUrlToRoot);
    return () => {
      window.removeEventListener('popstate', normalizeUrlToRoot);
      window.removeEventListener('hashchange', normalizeUrlToRoot);
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    window.localStorage.setItem('nexin-theme', theme);
  }, [theme]);

  const lastSyncedFcmKeyRef = useRef<string | null>(null);
  const isOfficialApp = isOfficialAndroidApp();

  const readNativeFcmInfo = useCallback((): {
    token: string;
    deviceId: string;
    appVersion?: string;
  } | null => {
    if (typeof window === 'undefined' || !isOfficialAndroidApp()) return null;
    try {
      const raw = window.NexinAndroid?.getFcmTokenInfo?.();
      if (!raw) return null;
      const parsed = JSON.parse(raw) as {
        token?: unknown;
        deviceId?: unknown;
        appVersion?: unknown;
      };
      const token = typeof parsed.token === 'string' ? parsed.token.trim() : '';
      const deviceId =
        typeof parsed.deviceId === 'string' ? parsed.deviceId.trim() : '';
      const appVersion =
        typeof parsed.appVersion === 'string'
          ? parsed.appVersion.trim()
          : undefined;
      if (!token) return null;
      return {token, deviceId, appVersion};
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    try {
      window.NexinAndroid?.syncAuthState?.(
        Boolean(user),
        user?.id ?? 0,
        Boolean(user?.usernameRequired),
      );
    } catch {
      // Ignore bridge errors in browser environments
    }
  }, [user]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let timerId: number | null = null;
    const handleFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (
        !(target instanceof HTMLInputElement) &&
        !(target instanceof HTMLTextAreaElement) &&
        !(target instanceof HTMLSelectElement)
      ) {
        return;
      }
      if (!isOfficialApp && window.innerWidth > 1024) return;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      timerId = window.setTimeout(() => {
        timerId = null;
        if (document.activeElement === target) {
          target.scrollIntoView({block: 'nearest', behavior: 'smooth'});
        }
      }, 280);
    };
    document.addEventListener('focusin', handleFocusIn);
    return () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      document.removeEventListener('focusin', handleFocusIn);
    };
  }, [isOfficialApp]);

  useEffect(() => {
    if (isAdminPanelOpen || !isOfficialApp || !user || user.usernameRequired || !authToken) {
      if (!user) {
        lastSyncedFcmKeyRef.current = null;
      }
      return;
    }

    const syncTokenPayload = (payload: {
      token: string;
      deviceId?: string;
      appVersion?: string;
    }) => {
      const cleanToken = payload.token.trim();
      if (cleanToken.length < 20) return;
      const syncKey = `${user.id}:${cleanToken}`;
      if (lastSyncedFcmKeyRef.current === syncKey) return;
      lastSyncedFcmKeyRef.current = syncKey;
      void registerFcmToken(
        {
          token: cleanToken,
          deviceId: payload.deviceId ?? '',
          appVersion: payload.appVersion ?? '',
        },
        authToken,
      ).catch(() => {
        if (lastSyncedFcmKeyRef.current === syncKey) {
          lastSyncedFcmKeyRef.current = null;
        }
      });
    };

    const existingInfo = readNativeFcmInfo();
    if (existingInfo) {
      syncTokenPayload(existingInfo);
    }

    window.__nexinOnFcmToken = (payload) => {
      if (payload && typeof payload.token === 'string') {
        syncTokenPayload(payload);
      }
    };

    return () => {
      delete window.__nexinOnFcmToken;
    };
  }, [authToken, isAdminPanelOpen, isOfficialApp, readNativeFcmInfo, user]);

  const refreshPublicState = useCallback(() => {
    fetchPublicMaintenance()
      .then((res) => {
        if (res?.settings && typeof res.settings.enabled === 'boolean') {
          setMaintenance((prev) => ({
            enabled: res.settings.enabled,
            message:
              typeof res.settings.message === 'string' && res.settings.message
                ? res.settings.message
                : prev.message,
            updatedAt: res.settings.updatedAt ?? null,
          }));
        }
      })
      .catch(() => {});

    fetchPublicNews()
      .then((res) => {
        if (
          res?.settings &&
          typeof res.settings === 'object' &&
          Array.isArray(res.settings.items)
        ) {
          const nextNews: NewsTickerSettings = {
            enabled: Boolean(res.settings.enabled),
            speedPxPerSec:
              typeof res.settings.speedPxPerSec === 'number'
                ? res.settings.speedPxPerSec
                : 75,
            items: res.settings.items,
            updatedAt: res.settings.updatedAt ?? null,
          };
          setNewsSettings(nextNews);
          writeCachedNews(nextNews);
        }
      })
      .catch(() => {
        // Keep cached/default news settings if fetch temporarily fails
      });
  }, []);

  useEffect(() => {
    if (isAdminPanelOpen) return;
    refreshPublicState();

    const handleMaintenanceEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<{enabled?: boolean; message?: string}>)
        .detail;
      if (detail?.enabled) {
        setMaintenance((prev) => ({
          ...prev,
          enabled: true,
          message: detail.message?.trim() || prev.message,
        }));
      }
    };

    const handleFocus = () => {
      refreshPublicState();
    };

    window.addEventListener('nexin:maintenance', handleMaintenanceEvent);
    window.addEventListener('focus', handleFocus);
    return () => {
      window.removeEventListener('nexin:maintenance', handleMaintenanceEvent);
      window.removeEventListener('focus', handleFocus);
    };
  }, [isAdminPanelOpen, refreshPublicState]);

  useEffect(() => {
    let active = true;
    void preloadSectionIcons(ALL_SECTION_ICON_URLS, (updates) => {
      if (!active) return;
      setCachedIconUrls((prev) => {
        let changed = false;
        const next = {...prev};
        for (const [originalUrl, resolvedUrl] of Object.entries(updates)) {
          if (next[originalUrl] !== resolvedUrl) {
            next[originalUrl] = resolvedUrl;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });
    return () => {
      active = false;
    };
  }, []);

  const clearClientSessionState = useCallback((noticeMessage?: string | null) => {
    sessionEpochRef.current += 1;
    clearClientAuthTokens();
    writeCachedUser(null);
    writeCachedSections([]);
    clearCachedSectionProducts();
    setDeleteAccountOpen(false);
    setIsAdminPanelOpen(false);
    setServerVerifiedAdmin(false);
    setAuthToken(null);
    setUser(null);
    setOrders([]);
    setNotifications([]);
    setDeletingNotifications(false);
    setConfirmDeleteNotifications(false);
    setNotificationsError(null);
    setSections([]);
    setSelectedSection(null);
    setSectionsLoading(false);
    setSectionsError(null);
    setFailedImages({});
    setOrderNotice(null);
    if (noticeMessage !== undefined) {
      setAuthNotice(noticeMessage);
    }
  }, []);

  const loadAccountData = useCallback(
    async (token: string) => {
      const epoch = sessionEpochRef.current;
      try {
        const summary = await fetchAccountSummary(token);
        if (epoch !== sessionEpochRef.current) return;
        if (!summary?.user || typeof summary.user.id !== 'number') return;
        const verifiedAdmin = Boolean(summary.user.isAdmin);
        setUser(summary.user);
        setServerVerifiedAdmin(verifiedAdmin);
        if (!verifiedAdmin) {
          setIsAdminPanelOpen(false);
        }
        writeCachedUser(summary.user);
        setOrders(Array.isArray(summary.orders) ? summary.orders : []);
        setNotifications(
          Array.isArray(summary.notifications) ? summary.notifications : [],
        );
      } catch (err) {
        if (epoch !== sessionEpochRef.current) return;
        if (
          err instanceof ApiError &&
          (err.status === 401 || err.status === 403)
        ) {
          clearClientSessionState(
            err.status === 403
              ? err.message
              : manualAuthRef.current
                ? 'تعذر تثبيت جلسة الحساب، يرجى إعادة المحاولة.'
                : undefined,
          );
        }
      }
    },
    [clearClientSessionState],
  );

  const loadSections = useCallback(async (token: string) => {
    const epoch = sessionEpochRef.current;
    setSectionsLoading(true);
    setSectionsError(null);
    try {
      const data = await fetchStoreSections(token);
      if (epoch !== sessionEpochRef.current) return;
      if (!Array.isArray(data?.sections)) return;
      setSections(data.sections);
      writeCachedSections(data.sections);
    } catch (err) {
      if (epoch !== sessionEpochRef.current) return;
      if (
        err instanceof ApiError &&
        (err.status === 401 || err.status === 403 || err.maintenance)
      ) {
        return;
      }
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
    const hadOptimisticUser = Boolean(
      initialCachedUserRef.current &&
        !initialCachedUserRef.current.usernameRequired,
    );

    if (hadOptimisticUser) {
      void Promise.all([
        loadAccountData(COOKIE_SESSION_TOKEN),
        loadSections(COOKIE_SESSION_TOKEN),
      ]);
    }

    fetchCurrentSession()
      .then((res) => {
        if (!active || manualAuthRef.current || epoch !== sessionEpochRef.current) {
          return;
        }
        if (!res?.user || typeof res.user.id !== 'number') {
          return;
        }
        const verifiedAdmin = Boolean(res.user.isAdmin);
        setAuthToken(COOKIE_SESSION_TOKEN);
        setUser(res.user);
        setServerVerifiedAdmin(verifiedAdmin);
        if (!verifiedAdmin) {
          setIsAdminPanelOpen(false);
        }
        writeCachedUser(res.user);
        setAuthNotice(null);
        if (!hadOptimisticUser && !res.user.usernameRequired) {
          void Promise.all([
            loadAccountData(COOKIE_SESSION_TOKEN),
            loadSections(COOKIE_SESSION_TOKEN),
          ]);
        }
      })
      .catch((err) => {
        if (!active || manualAuthRef.current || epoch !== sessionEpochRef.current) {
          return;
        }
        if (
          hadOptimisticUser &&
          err instanceof ApiError &&
          (err.status === 401 || err.status === 403)
        ) {
          clearClientSessionState(err.status === 403 ? err.message : undefined);
        }
      });
    return () => {
      active = false;
    };
  }, [clearClientSessionState, loadAccountData, loadSections]);

  useEffect(() => {
    if (isAdminPanelOpen || !authToken || !user || user.usernameRequired) return;
    void loadAccountData(authToken);
  }, [
    activeTab,
    authToken,
    isAdminPanelOpen,
    loadAccountData,
    user?.id,
    user?.usernameRequired,
  ]);

  function openAuthPage(mode: AuthMode, noticeMessage?: string) {
    setAuthMode(mode);
    setAuthNotice(noticeMessage ?? null);
    setActiveTab('home');
  }

  const openAdminPanel = useCallback(() => {
    if (!serverVerifiedAdmin || !user?.isAdmin || !authToken || user.usernameRequired) {
      return;
    }
    setIsAdminPanelOpen(true);
  }, [authToken, serverVerifiedAdmin, user]);

  const closeAdminPanel = useCallback(() => {
    setIsAdminPanelOpen(false);
    refreshPublicState();
  }, [refreshPublicState]);

  const handleAdminUnauthorized = useCallback(() => {
    setServerVerifiedAdmin(false);
    setIsAdminPanelOpen(false);
  }, []);

  async function handleAuthSuccess(
    token: string,
    loggedInUser: UserProfile,
    options?: {openAdmin?: boolean},
  ) {
    manualAuthRef.current = true;
    sessionEpochRef.current += 1;
    const verifiedAdmin = Boolean(loggedInUser.isAdmin);
    setAuthToken(token);
    setUser(loggedInUser);
    setServerVerifiedAdmin(verifiedAdmin);
    writeCachedUser(loggedInUser);
    setAuthNotice(null);
    setActiveTab('home');
    if (options?.openAdmin && verifiedAdmin && !loggedInUser.usernameRequired) {
      setIsAdminPanelOpen(true);
    } else if (!verifiedAdmin) {
      setIsAdminPanelOpen(false);
    }
    if (!loggedInUser.usernameRequired) {
      await Promise.all([loadAccountData(token), loadSections(token)]);
    }
  }

  useEffect(() => {
    if (isAdminPanelOpen || !isOfficialApp) return;

    const applyTapPayload = (payload: {
      route?: string;
      type?: string;
      notificationId?: number;
    }) => {
      if (!user || user.usernameRequired) return;
      const route = payload?.route;
      if (route === 'orders') {
        setSelectedSection(null);
        setActiveTab('orders');
      } else if (route === 'deposit') {
        setSelectedSection(null);
        setActiveTab('deposit');
      } else if (route === 'deposit-history') {
        setDepositHistoryReturnTab('account');
        setSelectedSection(null);
        setActiveTab('deposit-history');
      } else if (route === 'account') {
        setSelectedSection(null);
        setActiveTab('account');
      } else if (route === 'notification-preferences') {
        setSelectedSection(null);
        setActiveTab('notification-preferences');
      } else {
        setSelectedSection(null);
        setActiveTab('notifications');
      }

      if (authToken) {
        if (
          typeof payload?.notificationId === 'number' &&
          Number.isSafeInteger(payload.notificationId) &&
          payload.notificationId > 0
        ) {
          void markNotificationRead(authToken, payload.notificationId).catch(() => {});
        }
        void loadAccountData(authToken);
      }
    };

    if (user && !user.usernameRequired) {
      try {
        const pendingRaw = window.NexinAndroid?.consumePendingNotificationTap?.();
        if (pendingRaw) {
          const parsed = JSON.parse(pendingRaw) as {
            route?: string;
            type?: string;
            notificationId?: number;
          };
          applyTapPayload(parsed);
        }
      } catch {
        // Ignore malformed pending tap payload
      }
    }

    window.__nexinOnNotificationTap = (payload) => {
      try {
        window.NexinAndroid?.consumePendingNotificationTap?.();
      } catch {
        // Ignore bridge cleanup error
      }
      applyTapPayload(payload);
    };

    return () => {
      delete window.__nexinOnNotificationTap;
    };
  }, [authToken, isAdminPanelOpen, isOfficialApp, loadAccountData, user]);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    manualAuthRef.current = true;
    sessionEpochRef.current += 1;
    const fcmToken = readNativeFcmInfo()?.token ?? null;
    lastSyncedFcmKeyRef.current = null;
    clearClientAuthTokens();
    writeCachedUser(null);
    writeCachedSections([]);
    clearCachedSectionProducts();
    try {
      await logoutAccount(authToken, fcmToken).catch(() => {});
    } finally {
      clearClientSessionState(null);
      setAuthMode('login');
      setActiveTab('home');
      setLoggingOut(false);
    }
  }

  function handleAccountDeleted(message: string) {
    manualAuthRef.current = true;
    clearClientSessionState(message || 'تم حذف حسابك وجميع بياناتك بشكل نهائي.');
    setAuthMode('login');
    setActiveTab('home');
  }

  function handlePlusClick() {
    if (!authToken) {
      openAuthPage('login', 'سجّل الدخول أولاً للانتقال إلى صفحة الإيداع');
      return;
    }
    setActiveTab('deposit');
  }

  useEffect(() => {
    if (activeTab !== 'notifications') {
      setConfirmDeleteNotifications(false);
      setNotificationsError(null);
    }
  }, [activeTab]);

  async function handleMarkRead(id: number) {
    if (!authToken || deletingNotifications) return;
    setNotifications((prev) =>
      prev.map((item) => (item.id === id ? {...item, isRead: true} : item)),
    );
    await markNotificationRead(authToken, id).catch(() => {});
  }

  async function handleDeleteAllNotifications() {
    if (!authToken || deletingNotifications) return;
    const epoch = sessionEpochRef.current;
    setDeletingNotifications(true);
    setNotificationsError(null);
    try {
      await deleteAllNotifications(authToken);
      if (epoch !== sessionEpochRef.current) return;
      setNotifications([]);
      setConfirmDeleteNotifications(false);
    } catch (err) {
      if (epoch !== sessionEpochRef.current) return;
      if (err instanceof ApiError && err.status === 401) {
        clearClientSessionState('انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً');
        return;
      }
      setNotificationsError('تعذر حذف الإشعارات، يرجى المحاولة لاحقاً');
    } finally {
      if (epoch === sessionEpochRef.current) {
        setDeletingNotifications(false);
      }
    }
  }

  const balanceAmount = user?.balanceSyp ?? 0;
  const formattedBalance = formatSypAmount(balanceAmount);
  const isDark = theme === 'dark';

  const sortedSections = useMemo(() => {
    return sections
      .map((section, originalIndex) => ({
        section,
        rank: getSectionDisplayRank(section),
        originalIndex,
      }))
      .sort((a, b) => {
        if (a.rank !== b.rank) return a.rank - b.rank;
        return a.originalIndex - b.originalIndex;
      })
      .map((entry) => entry.section);
  }, [sections]);

  const isVerifiedAdmin = Boolean(
    serverVerifiedAdmin && user?.isAdmin && authToken,
  );

  if (isAdminPanelOpen && isVerifiedAdmin && authToken && !user?.usernameRequired) {
    return (
      <Suspense
        fallback={
          <div
            dir="rtl"
            className="min-h-screen flex items-center justify-center bg-[#fcfbf8] dark:bg-[#0a0a09] text-sm text-[#655942] dark:text-[#a89f8d]"
          >
            جارٍ تحميل لوحة التحكم...
          </div>
        }
      >
        <LazyAdminView
          theme={theme}
          authToken={authToken}
          onToggleTheme={() => setTheme(isDark ? 'light' : 'dark')}
          onMaintenanceChanged={(nextSettings) => {
            if (nextSettings && typeof nextSettings.enabled === 'boolean') {
              setMaintenance(nextSettings);
            }
          }}
          onUnauthorized={handleAdminUnauthorized}
          onAllNotificationsCleared={() => setNotifications([])}
          onExitAdmin={closeAdminPanel}
        />
      </Suspense>
    );
  }

  if (maintenance?.enabled && !isVerifiedAdmin) {
    return (
      <MaintenanceScreen
        theme={theme}
        message={maintenance.message}
        onToggleTheme={() => setTheme(isDark ? 'light' : 'dark')}
        onAdminAuthenticated={(token, loggedInUser) => {
          void handleAuthSuccess(token, loggedInUser, {openAdmin: true});
        }}
      />
    );
  }

  const hasUnreadNotifications = notifications.some((item) => !item.isRead);

  const needsUsernameSetup = Boolean(user && user.usernameRequired);
  const isSupportChatLayout =
    activeTab === 'support-chat' &&
    Boolean(user && authToken && !needsUsernameSetup);

  return (
    <div
      className={`${
        isSupportChatLayout ? 'h-[100dvh] overflow-hidden' : 'min-h-screen'
      } flex flex-col bg-[#fcfbf8] dark:bg-[#0a0a09] text-[#161410] dark:text-[#f6f2e9] transition-colors duration-200 selection:bg-[#9c6f19] selection:text-white dark:selection:bg-[#d4af37] dark:selection:text-[#0a0a09] ${
        user && !needsUsernameSetup ? 'pb-[62px] sm:pb-16' : ''
      }`}
    >
      <header className="sticky top-0 z-30 w-full bg-white/90 dark:bg-[#0f0e0c]/90 backdrop-blur-md border-b border-[#e8dfc8] dark:border-[#d4af37]/20 transition-colors duration-200">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-10 h-[53px] sm:h-[64px] flex items-center justify-between gap-4 sm:gap-8">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              if (needsUsernameSetup) return;
              setSelectedSection(null);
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
            {user && !needsUsernameSetup && (
              <div className="relative shrink-0">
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
                    aria-label="صفحة الإيداع"
                    title="إيداع"
                    className="inline-flex items-center justify-center w-[30px] h-[30px] rounded-full bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] shadow-xs hover:brightness-105 active:scale-[0.97] transition-all duration-150 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] focus-visible:ring-offset-1"
                  >
                    <Plus className="w-[15px] h-[15px]" strokeWidth={2.4} aria-hidden="true" />
                  </button>
                </div>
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

        <NewsTickerBar
          enabled={Boolean(newsSettings?.enabled)}
          speedPxPerSec={newsSettings?.speedPxPerSec ?? 75}
          items={Array.isArray(newsSettings?.items) ? newsSettings.items : []}
        />

        {maintenance?.enabled && isVerifiedAdmin && (
          <div
            dir="rtl"
            className="w-full border-t border-red-300/70 dark:border-red-500/30 bg-red-50/95 dark:bg-red-950/50 text-red-800 dark:text-red-200"
          >
            <div className="mx-auto max-w-[1280px] px-4 sm:px-10 py-1.5 flex items-center justify-between gap-3 text-[11px] sm:text-xs font-medium">
              <span>
                وضع الصيانة مفعّل حالياً — الموقع مغلق للزوار ومتاح لحساب الإدارة فقط
              </span>
              <button
                type="button"
                onClick={openAdminPanel}
                className="underline font-semibold hover:opacity-80 cursor-pointer whitespace-nowrap shrink-0"
              >
                لوحة التحكم
              </button>
            </div>
          </div>
        )}
      </header>

      <main
        className={`relative flex-1 flex flex-col w-full overflow-x-clip ${
          isSupportChatLayout ? 'min-h-0 overflow-hidden' : ''
        }`}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_55%_45%_at_50%_50%,rgba(200,155,60,0.09),transparent_70%)] dark:bg-[radial-gradient(ellipse_55%_45%_at_50%_50%,rgba(212,175,55,0.11),transparent_70%)]"
        />

        {needsUsernameSetup && user && authToken ? (
          <CompleteUsernameView
            user={user}
            authToken={authToken}
            loggingOut={loggingOut}
            onCompleted={(updatedUser) => {
              setUser(updatedUser);
              setServerVerifiedAdmin(Boolean(updatedUser.isAdmin));
              writeCachedUser(updatedUser);
              setActiveTab('home');
              void Promise.all([
                loadAccountData(authToken),
                loadSections(authToken),
              ]);
            }}
            onLogout={() => void handleLogout()}
          />
        ) : (
          <>
        {activeTab === 'home' &&
          (user ? (
            selectedSection && authToken ? (
              <SectionProductsView
                section={selectedSection}
                authToken={authToken}
                userBalanceSyp={balanceAmount}
                onBack={() => setSelectedSection(null)}
                onGoToDeposit={() => {
                  setSelectedSection(null);
                  setActiveTab('deposit');
                }}
                onOrderCreated={(newOrder, newBalanceSyp, message) => {
                  setUser((prev) => {
                    if (!prev) return prev;
                    const nextUser = {...prev, balanceSyp: newBalanceSyp};
                    writeCachedUser(nextUser);
                    return nextUser;
                  });
                  setOrders((prev) => [
                    newOrder,
                    ...prev.filter((o) => o.id !== newOrder.id),
                  ]);
                  setOrderNotice(message ?? null);
                  setSelectedSection(null);
                  setActiveTab('orders');
                }}
              />
            ) : (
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
                  <div className="w-full max-w-3xl mx-auto flex-1 flex flex-col">
                  <div className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex items-center justify-between gap-4">
                    <div className="flex items-baseline gap-3 min-w-0">
                      <h1 className="text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
                        الأقسام المتاحة
                      </h1>
                      {!(sectionsLoading && sortedSections.length === 0) && !sectionsError && (
                        <span className="text-xs font-medium text-[#655942] dark:text-[#a89f8d] tabular-nums whitespace-nowrap">
                          {sortedSections.length.toLocaleString('en-US')} قسم
                        </span>
                      )}
                    </div>
                  </div>

                  {sectionsLoading && sortedSections.length === 0 ? (
                    <div className="pt-6 grid grid-cols-2 gap-x-3 gap-y-6 sm:gap-x-5 sm:gap-y-8 lg:gap-x-7 lg:gap-y-9">
                      {[0, 1, 2, 3, 4, 5, 6, 7].map((skeleton) => (
                        <div key={skeleton} className="flex flex-col pb-3 sm:pb-4 border-b border-[#efe7d4]/80 dark:border-[#d4af37]/15">
                          <div className="relative aspect-square w-full overflow-hidden rounded-[18%] bg-[#efe7d4]/70 dark:bg-[#1b1813]" />
                          <div className="pt-2.5 sm:pt-3 flex flex-col gap-1.5">
                            <div className="h-3.5 w-2/3 rounded bg-[#efe7d4]/75 dark:bg-[#1b1813]" />
                            <div className="h-3 w-1/2 rounded bg-[#efe7d4]/55 dark:bg-[#1b1813]/70" />
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : sectionsError && sortedSections.length === 0 ? (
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
                  ) : sortedSections.length === 0 ? (
                    <div className="flex-1 flex items-center justify-center py-12">
                      <p className="text-sm text-[#655942] dark:text-[#a89f8d] text-center">
                        لا توجد أقسام متاحة حالياً
                      </p>
                    </div>
                  ) : (
                    <div className="pt-6 grid grid-cols-2 gap-x-3 gap-y-6 sm:gap-x-5 sm:gap-y-8 lg:gap-x-7 lg:gap-y-9">
                      {sortedSections.map((section, index) => {
                        const title = section.title || section.name;
                        const originalImageUrl = getSectionImage(section, index);
                        const imageUrl =
                          cachedIconUrls[originalImageUrl] ?? originalImageUrl;
                        const imageFailed = Boolean(failedImages[section.id]);

                        return (
                          <button
                            key={section.id || `${title}-${index}`}
                            type="button"
                            onClick={() => setSelectedSection(section)}
                            className="nexin-card-enter group text-right flex flex-col pb-3 sm:pb-4 border-b border-[#efe7d4]/80 dark:border-[#d4af37]/15 min-w-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37] rounded-xl"
                          >
                            <div className="relative aspect-square w-full overflow-hidden rounded-[18%] bg-[#f4eedf] dark:bg-[#171410]">
                              {!imageFailed ? (
                                <SectionIconImage
                                  originalUrl={originalImageUrl}
                                  cachedUrl={imageUrl}
                                  alt={title}
                                  onAllFailed={() =>
                                    setFailedImages((prev) => ({
                                      ...prev,
                                      [section.id]: true,
                                    }))
                                  }
                                />
                              ) : (
                                <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#f4eedf] to-[#e9dec2] dark:from-[#1b1813] dark:to-[#12100c] text-[#9a6f1a] dark:text-[#d4af37] p-2 text-center">
                                  <Layers className="w-6 h-6 sm:w-7 sm:h-7" aria-hidden="true" />
                                  <span className="text-[11px] sm:text-xs font-medium line-clamp-2">{title}</span>
                                </div>
                              )}
                            </div>

                            <div className="pt-2.5 sm:pt-3 flex flex-col gap-1 min-w-0 w-full">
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
                          </button>
                        );
                      })}
                    </div>
                  )}
                  </div>
                </div>
              </section>
            )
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
                  {user.phone && (
                    <div className="py-4 flex items-center justify-between gap-4">
                      <span className="text-xs text-[#655942] dark:text-[#a89f8d]">
                        رقم الهاتف
                      </span>
                      <span
                        dir="ltr"
                        className="text-xs sm:text-sm font-mono font-medium text-[#161410] dark:text-[#f6f2e9] tabular-nums"
                      >
                        {user.phone}
                      </span>
                    </div>
                  )}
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

                <div className="pt-6 flex flex-col gap-3">
                  {authToken && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('account-security')}
                      className="w-full h-12 px-4 inline-flex items-center justify-between gap-2 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#13110e] text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] active:scale-[0.99] transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                    >
                      <span className="inline-flex items-center gap-2.5 min-w-0">
                        <Lock
                          className="w-4 h-4 shrink-0 text-[#9a6f1a] dark:text-[#d4af37]"
                          aria-hidden="true"
                        />
                        <span className="truncate">طرق تسجيل الدخول والأمان</span>
                      </span>
                      <ArrowLeft
                        className="w-4 h-4 shrink-0 text-[#9a6f1a] dark:text-[#d4af37]"
                        aria-hidden="true"
                      />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setDepositHistoryReturnTab('account');
                      setActiveTab('deposit-history');
                    }}
                    className="w-full h-12 px-4 inline-flex items-center justify-between gap-2 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#13110e] text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] active:scale-[0.99] transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <History
                        className="w-4 h-4 shrink-0 text-[#9a6f1a] dark:text-[#d4af37]"
                        aria-hidden="true"
                      />
                      <span>سجل الإيداع</span>
                    </span>
                    <ArrowLeft
                      className="w-4 h-4 shrink-0 text-[#9a6f1a] dark:text-[#d4af37]"
                      aria-hidden="true"
                    />
                  </button>

                  {authToken && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('support-chat')}
                      className="w-full h-12 px-4 inline-flex items-center justify-between gap-2 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#13110e] text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] active:scale-[0.99] transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                    >
                      <span className="inline-flex items-center gap-2.5">
                        <MessageSquare
                          className="w-4 h-4 shrink-0 text-[#9a6f1a] dark:text-[#d4af37]"
                          aria-hidden="true"
                        />
                        <span>دردشة مباشرة مع الدعم</span>
                      </span>
                      <ArrowLeft
                        className="w-4 h-4 shrink-0 text-[#9a6f1a] dark:text-[#d4af37]"
                        aria-hidden="true"
                      />
                    </button>
                  )}

                  {authToken && isOfficialApp && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('notification-preferences')}
                      className="w-full h-12 px-4 inline-flex items-center justify-between gap-2 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#13110e] text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] active:scale-[0.99] transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                    >
                      <span className="inline-flex items-center gap-2.5">
                        <Bell
                          className="w-4 h-4 shrink-0 text-[#9a6f1a] dark:text-[#d4af37]"
                          aria-hidden="true"
                        />
                        <span>إدارة الإشعارات</span>
                      </span>
                      <ArrowLeft
                        className="w-4 h-4 shrink-0 text-[#9a6f1a] dark:text-[#d4af37]"
                        aria-hidden="true"
                      />
                    </button>
                  )}

                  {isVerifiedAdmin && (
                    <button
                      type="button"
                      onClick={openAdminPanel}
                      className="w-full h-12 px-4 inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 active:scale-[0.99] transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                    >
                      <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>لوحة التحكم</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={loggingOut}
                    onClick={handleLogout}
                    className="w-full h-12 px-4 inline-flex items-center justify-center gap-2 rounded-xl border border-[#d6c293] dark:border-[#d4af37]/40 bg-[#f6efe0]/80 dark:bg-[#171410] text-sm font-semibold text-[#9a6f1a] dark:text-[#d4af37] hover:bg-gradient-to-br hover:from-[#c89b3c] hover:to-[#9a6f1a] hover:text-white hover:border-transparent dark:hover:from-[#e4c15a] dark:hover:to-[#b5882a] dark:hover:text-[#0a0a09] disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.99] transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                  >
                    <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{loggingOut ? 'جارٍ تسجيل الخروج...' : 'تسجيل الخروج'}</span>
                  </button>

                  {authToken && (
                    <div className="pt-3 mt-1 border-t border-[#efe7d4] dark:border-[#d4af37]/15">
                      <button
                        type="button"
                        disabled={loggingOut}
                        onClick={() => setDeleteAccountOpen(true)}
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
          (user && authToken ? (
            <OrdersView
              authToken={authToken}
              orders={orders}
              notice={orderNotice}
              onDismissNotice={() => setOrderNotice(null)}
              onOrdersSynced={(syncedOrders, newBalanceSyp, refundedCount) => {
                setOrders(syncedOrders);
                setUser((prev) => {
                  if (!prev || prev.balanceSyp === newBalanceSyp) return prev;
                  const nextUser = {...prev, balanceSyp: newBalanceSyp};
                  writeCachedUser(nextUser);
                  return nextUser;
                });
                if (refundedCount && refundedCount > 0) {
                  setOrderNotice(
                    'تم رفض طلب وإرجاع المبلغ بالكامل إلى رصيدك.',
                  );
                  void loadAccountData(authToken);
                }
              }}
            />
          ) : (
            <AuthView
              mode={authMode}
              onModeChange={setAuthMode}
              onAuthSuccess={handleAuthSuccess}
              notice="سجّل الدخول لعرض طلباتك"
            />
          ))}

        {activeTab === 'deposit' &&
          (user && authToken ? (
            <DepositView
              authToken={authToken}
              onDepositUpdated={() => void loadAccountData(authToken)}
              onViewHistory={() => {
                setDepositHistoryReturnTab('deposit');
                setActiveTab('deposit-history');
              }}
            />
          ) : (
            <AuthView
              mode={authMode}
              onModeChange={setAuthMode}
              onAuthSuccess={handleAuthSuccess}
              notice="سجّل الدخول لعرض صفحة الإيداع"
            />
          ))}

        {activeTab === 'deposit-history' &&
          (user && authToken ? (
            <DepositHistoryView
              authToken={authToken}
              onBack={() => setActiveTab(depositHistoryReturnTab)}
              onGoToDeposit={() => setActiveTab('deposit')}
              onBalanceSynced={(newBalanceSyp) => {
                setUser((prev) => {
                  if (!prev || prev.balanceSyp === newBalanceSyp) return prev;
                  const nextUser = {...prev, balanceSyp: newBalanceSyp};
                  writeCachedUser(nextUser);
                  return nextUser;
                });
              }}
            />
          ) : (
            <AuthView
              mode={authMode}
              onModeChange={setAuthMode}
              onAuthSuccess={handleAuthSuccess}
              notice="سجّل الدخول لعرض سجل الإيداع"
            />
          ))}

        {activeTab === 'support-chat' &&
          (user && authToken ? (
            <SupportChatView
              authToken={authToken}
              user={user}
              onBack={() => setActiveTab('account')}
              onAuthExpired={(msg) => clearClientSessionState(msg)}
            />
          ) : (
            <AuthView
              mode={authMode}
              onModeChange={setAuthMode}
              onAuthSuccess={handleAuthSuccess}
              notice="سجّل الدخول للتواصل مع الدعم المباشر"
            />
          ))}

        {activeTab === 'notification-preferences' &&
          (user && authToken && isOfficialApp ? (
            <NotificationPreferencesView
              authToken={authToken}
              onBack={() => setActiveTab('account')}
            />
          ) : (
            <AuthView
              mode={authMode}
              onModeChange={setAuthMode}
              onAuthSuccess={handleAuthSuccess}
              notice="سجّل الدخول لإدارة تفضيلات الإشعارات"
            />
          ))}

        {activeTab === 'account-security' &&
          (user && authToken ? (
            <AccountSecuritySection
              user={user}
              authToken={authToken}
              onBack={() => setActiveTab('account')}
              onUserUpdated={(nextUser) => {
                setUser(nextUser);
                writeCachedUser(nextUser);
              }}
              onRefreshAccount={() => loadAccountData(authToken)}
            />
          ) : (
            <AuthView
              mode={authMode}
              onModeChange={setAuthMode}
              onAuthSuccess={handleAuthSuccess}
              notice="سجّل الدخول لإدارة طرق تسجيل الدخول والأمان"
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
                <div className="pb-5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex items-center justify-between gap-3 flex-wrap">
                  <h1 className="text-xl font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    إشعارات
                  </h1>
                  {notifications.length > 0 &&
                    (confirmDeleteNotifications ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleDeleteAllNotifications}
                          disabled={deletingNotifications}
                          className="min-h-[36px] px-3 inline-flex items-center justify-center gap-1.5 rounded-lg bg-red-600 hover:bg-red-700 dark:bg-red-600 dark:hover:bg-red-500 text-white text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                        >
                          <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            {deletingNotifications ? 'جارٍ الحذف...' : 'تأكيد الحذف'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteNotifications(false);
                            setNotificationsError(null);
                          }}
                          disabled={deletingNotifications}
                          className="min-h-[36px] px-3 inline-flex items-center justify-center rounded-lg border border-[#e8dfc8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] text-xs font-medium text-[#655942] dark:text-[#a89f8d] hover:bg-[#f7f2e6] dark:hover:bg-[#1c1914] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c89b3c]"
                        >
                          إلغاء
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setNotificationsError(null);
                          setConfirmDeleteNotifications(true);
                        }}
                        className="min-h-[36px] px-3 inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-300 dark:border-red-500/35 bg-white dark:bg-[#13110e] text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 active:scale-[0.99] transition-all duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                      >
                        <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>حذف جميع الإشعارات</span>
                      </button>
                    ))}
                </div>
                {notificationsError && (
                  <div
                    role="alert"
                    className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{notificationsError}</span>
                  </div>
                )}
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
          </>
        )}
      </main>

      {user && !needsUsernameSetup && (
        <nav
          dir="rtl"
          aria-label="التنقل السفلي"
          className="fixed bottom-0 left-0 right-0 z-30 h-[62px] sm:h-16 bg-white/95 dark:bg-[#0f0e0c]/95 backdrop-blur-md border-t border-[#e8dfc8] dark:border-[#d4af37]/20 transition-colors duration-200"
        >
          <div className="mx-auto max-w-[1280px] h-full px-2 sm:px-8 grid grid-cols-5 items-center">
            {BOTTOM_NAV_ITEMS.map(({id, label, icon: Icon}) => {
              const isActive =
                activeTab === id ||
                (activeTab === 'deposit-history' && id === depositHistoryReturnTab) ||
                ((activeTab === 'support-chat' ||
                  activeTab === 'notification-preferences' ||
                  activeTab === 'account-security') &&
                  id === 'account');
              const isCenterHome = id === 'home';

              if (isCenterHome) {
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setSelectedSection(null);
                      setActiveTab(id);
                    }}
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
                  <span className="relative inline-flex">
                    <Icon
                      className="w-5 h-5 shrink-0"
                      strokeWidth={isActive ? 2.2 : 1.8}
                      aria-hidden="true"
                    />
                    {id === 'notifications' && hasUnreadNotifications && (
                      <span
                        aria-label="توجد إشعارات غير مقروءة"
                        className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[#9a6f1a] dark:bg-[#d4af37] ring-2 ring-white dark:ring-[#0f0e0c]"
                      />
                    )}
                  </span>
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

      {deleteAccountOpen && user && !needsUsernameSetup && authToken && (
        <DeleteAccountModal
          user={user}
          authToken={authToken}
          onClose={() => setDeleteAccountOpen(false)}
          onAccountDeleted={handleAccountDeleted}
        />
      )}
    </div>
  );
}
