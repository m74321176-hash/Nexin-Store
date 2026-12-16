import {FormEvent, useCallback, useEffect, useRef, useState} from 'react';
import {
  AlertCircle,
  ArrowRight,
  MessageSquare,
  PlusCircle,
  Send,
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

  const conversationRef = useRef<SupportConversation | null>(null);
  conversationRef.current = conversation;

  const cleanedUpIdsRef = useRef<Set<number>>(new Set());
  const wsRef = useRef<WebSocket | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const triggerEndedCleanupIfNeeded = useCallback(
    (targetConversation: SupportConversation | null) => {
      if (!targetConversation || targetConversation.status !== 'ended') return;
      if (cleanedUpIdsRef.current.has(targetConversation.id)) return;
      cleanedUpIdsRef.current.add(targetConversation.id);
      cleanupEndedSupportConversationKeepalive(targetConversation.id, authToken);
    },
    [authToken],
  );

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

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({behavior: 'smooth'});
  }, [conversation?.messages.length, conversation?.status]);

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

  const isEnded = conversation?.status === 'ended';
  const messages = conversation?.messages ?? [];

  return (
    <section
      dir="rtl"
      aria-label="دردشة مباشرة مع الدعم"
      className="relative w-full max-w-[1280px] mx-auto flex-1 flex flex-col px-4 sm:px-10 py-6 sm:py-10"
    >
      <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col">
        <div className="pb-4 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={handleBackClick}
              aria-label="العودة إلى حسابي"
              className="inline-flex items-center justify-center w-10 h-10 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] transition-colors cursor-pointer shrink-0"
            >
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] truncate">
                دردشة مباشرة مع الدعم
              </h1>
              <p className="text-xs text-[#655942] dark:text-[#a89f8d] truncate">
                تواصل مباشر وفوري مع فريق الدعم لحساب @{user.username}
              </p>
            </div>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="mt-4 flex-1 flex flex-col rounded-2xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] overflow-hidden min-h-[200px] max-h-[calc(100vh-260px)]">
          <div className="flex-1 overflow-y-auto px-4 py-5 space-y-3">
            {loading ? (
              <div className="h-full flex items-center justify-center py-12">
                <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                  جارٍ تحميل المحادثة...
                </p>
              </div>
            ) : messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center py-12 px-4 gap-3">
                <div className="w-12 h-12 rounded-2xl bg-[#f4eedf] dark:bg-[#1b1813] border border-[#e3d7b8] dark:border-[#d4af37]/25 inline-flex items-center justify-center text-[#9a6f1a] dark:text-[#d4af37]">
                  <MessageSquare className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="space-y-1 max-w-sm">
                  <p className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    ابدأ محادثة جديدة مع الدعم
                  </p>
                  <p className="text-xs leading-relaxed text-[#655942] dark:text-[#a89f8d]">
                    اكتب استفسارك أو تفاصيل طلبك في الأسفل وسيرد عليك فريق الدعم مباشرة في نفس الصفحة.
                  </p>
                </div>
              </div>
            ) : (
              messages.map((msg) => {
                const isUser = msg.senderRole === 'user';
                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${
                      isUser ? 'items-start' : 'items-end'
                    }`}
                  >
                    <div
                      className={`max-w-[85%] sm:max-w-[75%] rounded-2xl px-4 py-2.5 text-xs sm:text-sm leading-relaxed break-words whitespace-pre-wrap ${
                        isUser
                          ? 'bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] rounded-tr-sm'
                          : 'bg-[#f4eedf] dark:bg-[#1b1813] border border-[#e3d7b8] dark:border-[#d4af37]/25 text-[#161410] dark:text-[#f6f2e9] rounded-tl-sm'
                      }`}
                    >
                      {!isUser && (
                        <div className="text-[10.5px] font-semibold text-[#9a6f1a] dark:text-[#d4af37] mb-1">
                          فريق الدعم
                        </div>
                      )}
                      <div>{msg.body}</div>
                      <div
                        dir="ltr"
                        className={`mt-1 text-[10px] tabular-nums ${
                          isUser
                            ? 'text-white/80 dark:text-[#0a0a09]/70 text-left'
                            : 'text-[#655942] dark:text-[#a89f8d] text-right'
                        }`}
                      >
                        {formatMessageTime(msg.createdAt)}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
            <div ref={messagesEndRef} />
          </div>

          {isEnded ? (
            <div
              role="status"
              className="border-t border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#faf7ef] dark:bg-[#171410] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="space-y-0.5">
                <p className="text-xs sm:text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  هذه المحادثة منتهية، انتقل إلى محادثة جديدة
                </p>
                <p className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                  سيتم حذف هذه المحادثة نهائياً عند فتح محادثة جديدة أو مغادرة الصفحة.
                </p>
              </div>
              <button
                type="button"
                disabled={startingNew}
                onClick={handleStartNewConversation}
                className="min-h-[42px] px-4 py-2 inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0 transition-all"
              >
                <PlusCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{startingNew ? 'جارٍ الفتح...' : 'فتح محادثة جديدة'}</span>
              </button>
            </div>
          ) : (
            <form
              onSubmit={handleSend}
              className="border-t border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#fcfbf8] dark:bg-[#0f0e0c] p-3 flex items-end gap-2.5"
            >
              <textarea
                ref={inputRef}
                rows={1}
                value={draft}
                maxLength={2000}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder="اكتب رسالتك لفريق الدعم..."
                aria-label="نص الرسالة"
                className="flex-1 min-h-[44px] max-h-28 resize-none px-3.5 py-2.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs sm:text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
              />
              <button
                type="submit"
                disabled={sending || !draft.trim()}
                aria-label="إرسال"
                className="h-[44px] px-4 inline-flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shrink-0 transition-all"
              >
                <Send className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{sending ? 'جارٍ...' : 'إرسال'}</span>
              </button>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
