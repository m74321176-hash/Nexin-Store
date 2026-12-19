import {FormEvent, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Headset,
  Loader2,
  RotateCcw,
  Send,
  X,
} from 'lucide-react';
import {
  ackEndedSupportConversation,
  ApiError,
  cleanupEndedSupportConversationKeepalive,
  deleteEndedSupportConversation,
  fetchPublicMaintenance,
  fetchSupportConversation,
  getClientAuthAccessToken,
  getSupportWebSocketUrl,
  refreshAuthSession,
  sendSupportMessage,
} from '../api';
import type {SupportConversation, SupportMessage, UserProfile} from '../types';

interface SupportChatViewProps {
  authToken: string;
  user: UserProfile;
  onBack: () => void;
  onAuthExpired: (message?: string) => void;
}

const MAX_MESSAGE_LENGTH = 2000;
const GROUP_WINDOW_MS = 5 * 60 * 1000;

const QUICK_TOPICS: ReadonlyArray<{
  title: string;
  subtitle: string;
  prompt: string;
}> = [
  {
    title: 'مشكلة في طلب',
    subtitle: 'تأخر التنفيذ، حالة الطلب، أو كود رقمي',
    prompt: 'مرحباً، أحتاج مساعدة بخصوص الطلب رقم: ',
  },
  {
    title: 'استفسار عن إيداع',
    subtitle: 'متابعة حوالة أو تأكيد إضافة الرصيد',
    prompt: 'مرحباً، أود الاستفسار عن طلب الإيداع رقم: ',
  },
  {
    title: 'الحساب والأمان',
    subtitle: 'تسجيل الدخول، البريد، أو كلمة المرور',
    prompt: 'مرحباً، أواجه مشكلة في حسابي: ',
  },
  {
    title: 'استفسار عام',
    subtitle: 'سؤال عن المنتجات أو الأسعار أو الخدمات',
    prompt: 'مرحباً، لدي استفسار بخصوص: ',
  },
];

function mergeMessages(
  existing: SupportMessage[],
  incoming: SupportMessage,
): SupportMessage[] {
  if (existing.some((msg) => msg.id === incoming.id)) {
    return existing.map((msg) => (msg.id === incoming.id ? incoming : msg));
  }
  return [...existing, incoming];
}

function formatMessageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function getDayKey(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function formatDateDivider(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const todayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const yesterdayKey = `${yesterday.getFullYear()}-${yesterday.getMonth()}-${yesterday.getDate()}`;
  const targetKey = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

  if (targetKey === todayKey) return 'اليوم';
  if (targetKey === yesterdayKey) return 'أمس';

  return new Intl.DateTimeFormat('ar', {
    day: 'numeric',
    month: 'long',
    year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  }).format(date);
}

function shouldGroupMessages(
  prev: SupportMessage | undefined,
  next: SupportMessage | undefined,
): boolean {
  if (!prev || !next) return false;
  if (prev.senderRole !== next.senderRole) return false;
  if (getDayKey(prev.createdAt) !== getDayKey(next.createdAt)) return false;
  const prevMs = new Date(prev.createdAt).getTime();
  const nextMs = new Date(next.createdAt).getTime();
  if (Number.isNaN(prevMs) || Number.isNaN(nextMs)) return false;
  return Math.abs(nextMs - prevMs) <= GROUP_WINDOW_MS;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function SupportChatView({
  authToken,
  user,
  onBack,
  onAuthExpired,
}: SupportChatViewProps) {
  const [conversation, setConversation] = useState<SupportConversation | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [startingNew, setStartingNew] = useState(false);
  const [showScrollDown, setShowScrollDown] = useState(false);

  const conversationRef = useRef<SupportConversation | null>(null);
  conversationRef.current = conversation;

  const cleanedUpIdsRef = useRef<Set<number>>(new Set());
  const wsRef = useRef<WebSocket | null>(null);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const prevMessageCountRef = useRef(0);
  const isNearBottomRef = useRef(true);

  const triggerEndedCleanupIfNeeded = useCallback(
    (targetConversation: SupportConversation | null) => {
      if (!targetConversation || targetConversation.status !== 'ended') return;
      if (cleanedUpIdsRef.current.has(targetConversation.id)) return;
      cleanedUpIdsRef.current.add(targetConversation.id);
      cleanupEndedSupportConversationKeepalive(targetConversation.id, authToken);
    },
    [authToken],
  );

  const scrollToBottom = useCallback((instant = false) => {
    const behavior: ScrollBehavior =
      instant || prefersReducedMotion() ? 'auto' : 'smooth';
    messagesEndRef.current?.scrollIntoView({behavior});
    setShowScrollDown(false);
    isNearBottomRef.current = true;
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollAreaRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom <= 120;
    isNearBottomRef.current = nearBottom;
    setShowScrollDown(distanceFromBottom > 180);
  }, []);

  const loadConversation = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
      }
      setError(null);
      try {
        const res = await fetchSupportConversation(authToken);
        setConversation(res.conversation);
        if (
          res.conversation?.status === 'ended' &&
          wsRef.current?.readyState === WebSocket.OPEN
        ) {
          wsRef.current.send(
            JSON.stringify({
              type: 'support:viewing_ended',
              conversationId: res.conversation.id,
            }),
          );
        }
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          onAuthExpired(err.status === 403 ? err.message : undefined);
          return;
        }
        setError(
          err instanceof Error
            ? err.message
            : 'تعذر تحميل المحادثة حالياً، يرجى المحاولة مجدداً',
        );
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [authToken, onAuthExpired],
  );

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.scrollTo(0, 0);
    }
    void loadConversation(false);
  }, [loadConversation]);

  // Real-time WebSocket connection with automatic token refresh & backoff
  useEffect(() => {
    let disposed = false;
    let reconnectTimer: number | null = null;
    let reconnectAttempts = 0;

    const connect = () => {
      if (disposed) return;
      const ws = new WebSocket(getSupportWebSocketUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) {
          ws.close();
          return;
        }
        const tokenToSend = getClientAuthAccessToken() ?? authToken;
        ws.send(
          JSON.stringify({
            type: 'auth',
            role: 'user',
            token: tokenToSend,
          }),
        );
      };

      ws.onmessage = (event) => {
        if (disposed) return;
        let payload: Record<string, unknown>;
        try {
          const parsed = JSON.parse(String(event.data)) as unknown;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return;
          }
          payload = parsed as Record<string, unknown>;
        } catch {
          return;
        }

        const eventType = typeof payload.type === 'string' ? payload.type : '';

        if (eventType === 'auth:ok') {
          reconnectAttempts = 0;
          const current = conversationRef.current;
          if (current?.status === 'ended') {
            ws.send(
              JSON.stringify({
                type: 'support:viewing_ended',
                conversationId: current.id,
              }),
            );
          }
          void loadConversation(true);
          return;
        }

        if (eventType === 'support:message') {
          const msg = payload.message as SupportMessage | undefined;
          const fullConv = payload.conversation as SupportConversation | undefined;
          if (!msg || typeof msg.id !== 'number') return;

          setConversation((prev) => {
            if (fullConv && (!prev || prev.id === fullConv.id)) {
              const baseMsgs = prev ? prev.messages : fullConv.messages;
              return {
                ...fullConv,
                messages: mergeMessages(baseMsgs, msg),
              };
            }
            if (prev && prev.id === msg.conversationId) {
              return {
                ...prev,
                lastMessageAt: msg.createdAt,
                messages: mergeMessages(prev.messages, msg),
              };
            }
            return prev;
          });
          return;
        }

        if (eventType === 'support:ended') {
          const endedConvId = Number(payload.conversationId);
          const endedAt =
            typeof payload.endedAt === 'string'
              ? payload.endedAt
              : new Date().toISOString();

          setConversation((prev) => {
            if (!prev || prev.id !== endedConvId) return prev;
            return {
              ...prev,
              status: 'ended',
              endedAt,
              endedSeenAt: prev.endedSeenAt ?? new Date().toISOString(),
            };
          });

          if (Number.isSafeInteger(endedConvId) && endedConvId > 0) {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: 'support:viewing_ended',
                  conversationId: endedConvId,
                }),
              );
            }
            void ackEndedSupportConversation(authToken, endedConvId).catch(
              () => {},
            );
          }
          return;
        }

        if (eventType === 'support:deleted') {
          const deletedId = Number(payload.conversationId);
          setConversation((prev) =>
            prev && prev.id === deletedId ? null : prev,
          );
        }
      };

      ws.onclose = async (ev) => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (disposed) return;
        if (ev.code === 4503) {
          const res = await fetchPublicMaintenance().catch(() => null);
          window.dispatchEvent(
            new CustomEvent('nexin:maintenance', {
              detail: {
                enabled: true,
                message: res?.settings?.message || '',
              },
            }),
          );
          return;
        }
        if (ev.code === 4401) {
          const refreshed = await refreshAuthSession();
          if (!refreshed && !disposed) {
            onAuthExpired();
            return;
          }
        }
        const delayMs = Math.min(1000 * 2 ** reconnectAttempts, 10_000);
        reconnectAttempts = Math.min(reconnectAttempts + 1, 5);
        reconnectTimer = window.setTimeout(connect, delayMs);
      };

      ws.onerror = () => {
        // Close handler manages reconnect cleanly
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws && ws.readyState !== WebSocket.CLOSED) {
        ws.close();
      }
    };
  }, [authToken, loadConversation, onAuthExpired]);

  // Immediate cleanup if user leaves/reloads/closes browser while viewing an ended conversation
  useEffect(() => {
    const handleLeavePage = () => {
      triggerEndedCleanupIfNeeded(conversationRef.current);
    };
    window.addEventListener('pagehide', handleLeavePage);
    window.addEventListener('beforeunload', handleLeavePage);
    return () => {
      window.removeEventListener('pagehide', handleLeavePage);
      window.removeEventListener('beforeunload', handleLeavePage);
      triggerEndedCleanupIfNeeded(conversationRef.current);
    };
  }, [triggerEndedCleanupIfNeeded]);

  // Auto-size the message textarea as the user types multi-line replies
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [draft]);

  const isEnded = conversation?.status === 'ended';
  const messages = useMemo(
    () => conversation?.messages ?? [],
    [conversation?.messages],
  );

  useEffect(() => {
    const prevCount = prevMessageCountRef.current;
    const nextCount = messages.length;
    prevMessageCountRef.current = nextCount;

    if (nextCount === 0) {
      setShowScrollDown(false);
      isNearBottomRef.current = true;
      return;
    }

    const lastMessage = messages[nextCount - 1];
    if (prevCount === 0) {
      scrollToBottom(true);
    } else if (
      isNearBottomRef.current ||
      lastMessage?.senderRole === 'user' ||
      isEnded
    ) {
      scrollToBottom(false);
    }
  }, [isEnded, messages, scrollToBottom]);

  function handleSelectQuickTopic(prompt: string) {
    setDraft(prompt);
    window.requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(prompt.length, prompt.length);
    });
  }

  async function handleSend(event?: FormEvent) {
    event?.preventDefault();
    if (sending || conversation?.status === 'ended') return;
    const text = draft.trim();
    if (!text) return;

    setSending(true);
    setError(null);
    setDraft('');
    try {
      const res = await sendSupportMessage(authToken, text);
      setConversation((prev) => {
        if (prev && prev.id === res.conversation.id) {
          return {
            ...res.conversation,
            messages: mergeMessages(prev.messages, res.message),
          };
        }
        return res.conversation;
      });
      inputRef.current?.focus();
    } catch (err) {
      setDraft(text);
      if (err instanceof ApiError && err.status === 409) {
        await loadConversation(true);
      } else if (
        err instanceof ApiError &&
        (err.status === 401 || err.status === 403)
      ) {
        onAuthExpired(err.status === 403 ? err.message : undefined);
        return;
      } else {
        setError(
          err instanceof Error
            ? err.message
            : 'تعذر إرسال الرسالة، يرجى المحاولة مجدداً',
        );
      }
    } finally {
      setSending(false);
    }
  }

  async function handleStartNewConversation() {
    if (!conversation || conversation.status !== 'ended' || startingNew) {
      return;
    }
    const endedId = conversation.id;
    cleanedUpIdsRef.current.add(endedId);
    setStartingNew(true);
    setError(null);
    try {
      await deleteEndedSupportConversation(authToken, endedId);
      setConversation(null);
      setDraft('');
      window.setTimeout(() => {
        inputRef.current?.focus();
      }, 40);
    } catch (err) {
      cleanedUpIdsRef.current.delete(endedId);
      setError(
        err instanceof Error
          ? err.message
          : 'تعذر فتح محادثة جديدة، يرجى المحاولة لاحقاً',
      );
    } finally {
      setStartingNew(false);
    }
  }

  function handleBackClick() {
    triggerEndedCleanupIfNeeded(conversationRef.current);
    onBack();
  }

  const showCharCounter = draft.length >= MAX_MESSAGE_LENGTH - 400;

  return (
    <section
      dir="rtl"
      aria-label="الدعم المباشر"
      className="relative w-full max-w-[1280px] mx-auto flex-1 min-h-0 flex flex-col sm:px-6 lg:px-10 sm:py-5"
    >
      <div className="w-full max-w-4xl mx-auto flex-1 min-h-0 flex flex-col bg-white dark:bg-[#13110e] sm:rounded-2xl sm:border border-[#e3d7b8] dark:border-[#d4af37]/25 overflow-hidden">
        {/* Unified conversation header */}
        <header className="shrink-0 px-3.5 sm:px-5 py-3 border-b border-[#efe7d4] dark:border-[#d4af37]/15 bg-white dark:bg-[#13110e] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={handleBackClick}
              aria-label="العودة إلى الإعدادات"
              className="inline-flex items-center justify-center w-10 h-10 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#171410] text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] transition-colors duration-150 cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
            >
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>

            <span
              aria-hidden="true"
              className="w-10 h-10 rounded-xl bg-[#f4eedf] dark:bg-[#1b1812] text-[#9a6f1a] dark:text-[#d4af37] inline-flex items-center justify-center shrink-0"
            >
              <Headset className="w-5 h-5" strokeWidth={1.9} />
            </span>

            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-semibold text-[#161410] dark:text-[#f6f2e9] leading-tight truncate">
                الدعم المباشر
              </h1>
              <p className="mt-0.5 flex items-center gap-1.5 text-xs text-[#655942] dark:text-[#a89f8d] truncate">
                <span className="truncate">فريق خدمة العملاء</span>
                <span aria-hidden="true" className="text-[#c5b99e] dark:text-[#5c5340]">
                  ·
                </span>
                <span dir="ltr" className="truncate font-medium">
                  @{user.username}
                </span>
                {isEnded && (
                  <>
                    <span aria-hidden="true" className="text-[#c5b99e] dark:text-[#5c5340]">
                      ·
                    </span>
                    <span className="text-[#9a6f1a] dark:text-[#d4af37] font-medium whitespace-nowrap shrink-0">
                      منتهية
                    </span>
                  </>
                )}
              </p>
            </div>
          </div>

          {messages.length > 0 && (
            <span className="hidden sm:inline-block text-xs text-[#655942] dark:text-[#a89f8d] tabular-nums whitespace-nowrap shrink-0">
              {messages.length === 1
                ? 'رسالة واحدة'
                : messages.length === 2
                  ? 'رسالتان'
                  : messages.length % 100 >= 3 && messages.length % 100 <= 10
                    ? `${messages.length.toLocaleString('en-US')} رسائل`
                    : `${messages.length.toLocaleString('en-US')} رسالة`}
            </span>
          )}
        </header>

        {/* Inline error alert */}
        {error && (
          <div
            role="alert"
            className="shrink-0 mx-3.5 sm:mx-5 mt-3 flex items-center justify-between gap-3 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/95 dark:bg-red-950/35 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-200"
          >
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span className="leading-relaxed">{error}</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {!conversation && !loading && (
                <button
                  type="button"
                  onClick={() => void loadConversation(false)}
                  className="px-2.5 h-8 rounded-lg bg-red-600 text-white text-[11px] font-semibold hover:bg-red-700 transition-colors cursor-pointer whitespace-nowrap"
                >
                  إعادة المحاولة
                </button>
              )}
              <button
                type="button"
                onClick={() => setError(null)}
                aria-label="إغلاق التنبيه"
                className="w-7 h-7 inline-flex items-center justify-center rounded-lg text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/40 transition-colors cursor-pointer"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {/* Conversation stream */}
        <div className="relative flex-1 min-h-0 flex flex-col bg-[#f7f3e8]/65 dark:bg-[#0d0c0a]">
          <div
            ref={scrollAreaRef}
            onScroll={handleScroll}
            role="log"
            aria-live="polite"
            aria-relevant="additions text"
            className="flex-1 min-h-0 overflow-y-auto px-3.5 sm:px-6 py-5"
          >
            {loading ? (
              <div
                aria-label="جارٍ تحميل المحادثة"
                className="max-w-xl mx-auto py-8 space-y-5 animate-pulse motion-reduce:animate-none"
              >
                <div className="flex justify-end gap-2.5">
                  <div className="h-16 w-56 sm:w-64 rounded-2xl rounded-tl-md bg-[#e9e0ca]/80 dark:bg-[#1c1914]" />
                  <div className="w-7 h-7 rounded-full bg-[#e9e0ca]/80 dark:bg-[#1c1914] shrink-0" />
                </div>
                <div className="flex justify-start">
                  <div className="h-12 w-44 sm:w-52 rounded-2xl rounded-tr-md bg-[#dfd2b2]/80 dark:bg-[#262118]" />
                </div>
                <div className="flex justify-end gap-2.5">
                  <div className="h-20 w-60 sm:w-72 rounded-2xl rounded-tl-md bg-[#e9e0ca]/80 dark:bg-[#1c1914]" />
                  <div className="w-7 h-7 rounded-full bg-[#e9e0ca]/80 dark:bg-[#1c1914] shrink-0" />
                </div>
              </div>
            ) : messages.length === 0 ? (
              <div className="min-h-full flex flex-col items-center justify-center py-8 px-1">
                <div className="w-full max-w-lg text-center space-y-6">
                  <div className="space-y-3">
                    <span
                      aria-hidden="true"
                      className="w-14 h-14 mx-auto rounded-2xl bg-[#f1e8d3] dark:bg-[#1b1812] text-[#9a6f1a] dark:text-[#d4af37] inline-flex items-center justify-center"
                    >
                      <Headset className="w-7 h-7" strokeWidth={1.7} />
                    </span>
                    <div className="space-y-1.5">
                      <h2 className="text-lg sm:text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] text-balance">
                        كيف يمكننا مساعدتك اليوم؟
                      </h2>
                      <p className="text-xs sm:text-sm leading-relaxed text-[#655942] dark:text-[#a89f8d] max-w-md mx-auto">
                        اختر موضوعاً سريعاً أو اكتب رسالتك مباشرة في الأسفل،
                        وسيصل رد فريق الدعم هنا فورياً.
                      </p>
                    </div>
                  </div>

                  {!isEnded && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-right">
                      {QUICK_TOPICS.map((topic) => (
                        <button
                          key={topic.title}
                          type="button"
                          onClick={() => handleSelectQuickTopic(topic.prompt)}
                          className="group min-h-[56px] px-4 py-3 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#14120f] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] hover:bg-[#fcfaf4] dark:hover:bg-[#1a1712] active:scale-[0.99] transition-all duration-150 cursor-pointer text-right focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
                        >
                          <p className="text-xs sm:text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] group-hover:text-[#9a6f1a] dark:group-hover:text-[#d4af37] transition-colors">
                            {topic.title}
                          </p>
                          <p className="mt-0.5 text-[11px] sm:text-xs text-[#655942] dark:text-[#a89f8d] leading-snug">
                            {topic.subtitle}
                          </p>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex flex-col">
                {messages.map((msg, index) => {
                  const prevMsg = messages[index - 1];
                  const nextMsg = messages[index + 1];
                  const isUser = msg.senderRole === 'user';
                  const groupedWithPrev = shouldGroupMessages(prevMsg, msg);
                  const groupedWithNext = shouldGroupMessages(msg, nextMsg);
                  const currentDayKey = getDayKey(msg.createdAt);
                  const prevDayKey = prevMsg ? getDayKey(prevMsg.createdAt) : '';
                  const showDateDivider =
                    Boolean(currentDayKey) && currentDayKey !== prevDayKey;

                  const bubbleRadius = isUser
                    ? groupedWithPrev && groupedWithNext
                      ? 'rounded-2xl rounded-r-md'
                      : groupedWithPrev
                        ? 'rounded-2xl rounded-tr-md'
                        : groupedWithNext
                          ? 'rounded-2xl rounded-br-md'
                          : 'rounded-2xl rounded-br-sm'
                    : groupedWithPrev && groupedWithNext
                      ? 'rounded-2xl rounded-l-md'
                      : groupedWithPrev
                        ? 'rounded-2xl rounded-tl-md'
                        : groupedWithNext
                          ? 'rounded-2xl rounded-bl-md'
                          : 'rounded-2xl rounded-bl-sm';

                  return (
                    <div key={msg.id}>
                      {showDateDivider && (
                        <div
                          className={`flex items-center gap-3 ${
                            index === 0 ? 'mb-4' : 'my-5'
                          }`}
                        >
                          <span className="h-px flex-1 bg-[#e5dcc4] dark:bg-[#d4af37]/15" />
                          <span className="text-[11px] font-medium text-[#655942] dark:text-[#a89f8d] whitespace-nowrap tabular-nums">
                            {formatDateDivider(msg.createdAt)}
                          </span>
                          <span className="h-px flex-1 bg-[#e5dcc4] dark:bg-[#d4af37]/15" />
                        </div>
                      )}

                      <div
                        className={`nexin-card-enter flex items-end gap-2 ${
                          isUser ? 'justify-start' : 'justify-end'
                        } ${groupedWithPrev ? 'mt-1' : showDateDivider || index === 0 ? '' : 'mt-3.5'}`}
                      >
                        <div
                          className={`max-w-[84%] sm:max-w-[70%] px-3.5 sm:px-4 py-2.5 text-[13.5px] sm:text-sm leading-relaxed break-words whitespace-pre-wrap ${bubbleRadius} ${
                            isUser
                              ? 'bg-gradient-to-br from-[#9f7219] to-[#7c5710] dark:from-[#e4c15a] dark:to-[#c4962c] text-white dark:text-[#0a0a09]'
                              : 'bg-white dark:bg-[#181511] border border-[#e7dec6] dark:border-[#d4af37]/20 text-[#161410] dark:text-[#f6f2e9]'
                          }`}
                        >
                          {!isUser && !groupedWithPrev && (
                            <div className="text-[11px] font-semibold text-[#9a6f1a] dark:text-[#d4af37] mb-1">
                              فريق الدعم
                            </div>
                          )}
                          <div>{msg.body}</div>
                          {(!groupedWithNext || index === messages.length - 1) && (
                            <div
                              dir="ltr"
                              className={`mt-1 text-[10.5px] tabular-nums ${
                                isUser
                                  ? 'text-white/85 dark:text-[#0a0a09]/75 text-left'
                                  : 'text-[#655942] dark:text-[#a89f8d] text-right'
                              }`}
                            >
                              {formatMessageTime(msg.createdAt)}
                            </div>
                          )}
                        </div>

                        {!isUser &&
                          (!groupedWithNext ? (
                            <span
                              aria-hidden="true"
                              className="w-7 h-7 rounded-full bg-[#efe5cd] dark:bg-[#1e1a13] text-[#9a6f1a] dark:text-[#d4af37] inline-flex items-center justify-center shrink-0 mb-0.5"
                            >
                              <Headset className="w-3.5 h-3.5" strokeWidth={2} />
                            </span>
                          ) : (
                            <span aria-hidden="true" className="w-7 shrink-0" />
                          ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {showScrollDown && (
            <button
              type="button"
              onClick={() => scrollToBottom(false)}
              aria-label="الانتقال إلى أحدث رسالة"
              className="absolute bottom-3 left-4 w-9 h-9 rounded-full border border-[#dfd2b2] dark:border-[#d4af37]/30 bg-white/95 dark:bg-[#191611]/95 text-[#655942] dark:text-[#d4af37] hover:text-[#161410] dark:hover:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] shadow-sm inline-flex items-center justify-center transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
            >
              <ChevronDown className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Bottom composer or ended conversation banner */}
        {isEnded ? (
          <div
            role="status"
            className="shrink-0 border-t border-[#e3d7b8] dark:border-[#d4af37]/20 bg-[#faf7ef] dark:bg-[#15120e] px-4 sm:px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <CheckCircle2
                className="w-4 h-4 shrink-0 mt-0.5 text-[#9a6f1a] dark:text-[#d4af37]"
                aria-hidden="true"
              />
              <div className="space-y-0.5 min-w-0">
                <p className="text-xs sm:text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  تم إنهاء هذه المحادثة
                </p>
                <p className="text-xs text-[#655942] dark:text-[#a89f8d] leading-relaxed">
                  ستُحذف تلقائياً عند فتح محادثة جديدة أو مغادرة الصفحة.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={startingNew}
              onClick={handleStartNewConversation}
              className="h-11 px-4 inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs sm:text-sm font-semibold hover:brightness-105 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap shrink-0 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
            >
              {startingNew ? (
                <Loader2 className="w-4 h-4 shrink-0 animate-spin" aria-hidden="true" />
              ) : (
                <RotateCcw className="w-4 h-4 shrink-0" aria-hidden="true" />
              )}
              <span>{startingNew ? 'جارٍ الفتح...' : 'بدء محادثة جديدة'}</span>
            </button>
          </div>
        ) : (
          <form
            onSubmit={handleSend}
            className="shrink-0 border-t border-[#efe7d4] dark:border-[#d4af37]/15 bg-white dark:bg-[#13110e] px-3 sm:px-5 py-2.5 sm:py-3"
          >
            <div className="flex items-end gap-2 rounded-2xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#faf7ef]/75 dark:bg-[#171410] p-1.5 focus-within:border-[#9a6f1a] dark:focus-within:border-[#d4af37] focus-within:bg-white dark:focus-within:bg-[#1a1712] focus-within:ring-2 focus-within:ring-[#9c6f19]/20 dark:focus-within:ring-[#d4af37]/20 transition-all duration-150">
              <textarea
                ref={inputRef}
                rows={1}
                value={draft}
                maxLength={MAX_MESSAGE_LENGTH}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder="اكتب رسالتك لفريق الدعم..."
                aria-label="نص الرسالة"
                className="flex-1 min-h-[40px] max-h-[132px] resize-none bg-transparent px-3 py-2 text-sm leading-relaxed text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#867960] dark:placeholder:text-[#8f8572] focus:outline-none"
              />
              <button
                type="submit"
                disabled={sending || !draft.trim()}
                aria-label="إرسال الرسالة"
                className="h-10 w-10 sm:w-auto sm:px-4 inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs sm:text-sm font-semibold hover:brightness-105 active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9c6f19] dark:focus-visible:ring-[#d4af37]"
              >
                {sending ? (
                  <Loader2 className="w-4 h-4 shrink-0 animate-spin" aria-hidden="true" />
                ) : (
                  <Send
                    className="w-4 h-4 shrink-0 -scale-x-100"
                    aria-hidden="true"
                  />
                )}
                <span className="hidden sm:inline">
                  {sending ? 'جارٍ الإرسال...' : 'إرسال'}
                </span>
              </button>
            </div>

            <div className="mt-1.5 px-1 hidden sm:flex items-center justify-between text-[11px] text-[#7a6e57] dark:text-[#8e8471]">
              <span>اضغط Enter للإرسال أو Shift+Enter لسطر جديد</span>
              {showCharCounter && (
                <span dir="ltr" className="tabular-nums">
                  {draft.length.toLocaleString('en-US')} /{' '}
                  {MAX_MESSAGE_LENGTH.toLocaleString('en-US')}
                </span>
              )}
            </div>
            {showCharCounter && (
              <div
                dir="ltr"
                className="mt-1 px-1 sm:hidden text-left text-[11px] text-[#7a6e57] dark:text-[#8e8471] tabular-nums"
              >
                {draft.length.toLocaleString('en-US')} /{' '}
                {MAX_MESSAGE_LENGTH.toLocaleString('en-US')}
              </div>
            )}
          </form>
        )}
      </div>
    </section>
  );
}
