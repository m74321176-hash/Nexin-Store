import {FormEvent, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  MessageSquare,
  Search,
  Send,
  XCircle,
} from 'lucide-react';
import {
  ApiError,
  endAdminSupportConversation,
  fetchAdminSupportConversation,
  fetchAdminSupportConversations,
  getClientAuthAccessToken,
  getSupportWebSocketUrl,
  refreshAuthSession,
  sendAdminSupportMessage,
} from '../api';
import type {
  AdminSupportConversationDetail,
  AdminSupportConversationSummary,
  SupportMessage,
} from '../types';

interface AdminSupportTabProps {
  authToken: string | null;
  adminToken: string | null;
  onSessionExpired: () => void;
}

type StatusFilter = 'all' | 'active' | 'ended';

function sortConversations(
  list: AdminSupportConversationSummary[],
): AdminSupportConversationSummary[] {
  return [...list].sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === 'active' ? -1 : 1;
    }
    const timeDiff =
      new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime();
    if (timeDiff !== 0) return timeDiff;
    return b.id - a.id;
  });
}

function upsertSummary(
  list: AdminSupportConversationSummary[],
  summary: AdminSupportConversationSummary,
): AdminSupportConversationSummary[] {
  const exists = list.some((item) => item.id === summary.id);
  const next = exists
    ? list.map((item) => (item.id === summary.id ? summary : item))
    : [summary, ...list];
  return sortConversations(next);
}

function mergeMessage(
  messages: SupportMessage[],
  incoming: SupportMessage,
): SupportMessage[] {
  if (messages.some((m) => m.id === incoming.id)) {
    return messages.map((m) => (m.id === incoming.id ? incoming : m));
  }
  return [...messages, incoming];
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function AdminSupportTab({
  authToken,
  adminToken,
  onSessionExpired,
}: AdminSupportTabProps) {
  const [conversations, setConversations] = useState<
    AdminSupportConversationSummary[]
  >([]);
  const [listLoading, setListLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedDetail, setSelectedDetail] =
    useState<AdminSupportConversationDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [filter, setFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedIdRef = useRef<number | null>(null);
  selectedIdRef.current = selectedId;

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const handleApiError = useCallback(
    (err: unknown, fallbackMessage: string) => {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        onSessionExpired();
        return;
      }
      const msg = err instanceof Error ? err.message : fallbackMessage;
      if (msg.includes('PIN') || msg.includes('جلسة')) {
        onSessionExpired();
        return;
      }
      setError(msg);
    },
    [onSessionExpired],
  );

  const loadConversations = useCallback(
    async (silent = false) => {
      if (!silent) {
        setListLoading(true);
      }
      setError(null);
      try {
        const res = await fetchAdminSupportConversations(authToken, adminToken);
        setConversations(sortConversations(res.conversations));
        if (
          selectedIdRef.current !== null &&
          !res.conversations.some((c) => c.id === selectedIdRef.current)
        ) {
          setSelectedId(null);
          setSelectedDetail(null);
        }
      } catch (err) {
        handleApiError(err, 'تعذر جلب محادثات الدعم المباشر');
      } finally {
        if (!silent) {
          setListLoading(false);
        }
      }
    },
    [adminToken, authToken, handleApiError],
  );

  const loadConversationDetail = useCallback(
    async (conversationId: number, silent = false) => {
      if (!silent) {
        setDetailLoading(true);
      }
      setError(null);
      try {
        const res = await fetchAdminSupportConversation(
          conversationId,
          authToken,
          adminToken,
        );
        if (selectedIdRef.current === conversationId) {
          setSelectedDetail(res.conversation);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          setConversations((prev) => prev.filter((c) => c.id !== conversationId));
          if (selectedIdRef.current === conversationId) {
            setSelectedId(null);
            setSelectedDetail(null);
          }
          setNotice('تم حذف هذه المحادثة بعد انتهائها ومغادرة المستخدم.');
          return;
        }
        handleApiError(err, 'تعذر تحميل تفاصيل المحادثة');
      } finally {
        if (!silent) {
          setDetailLoading(false);
        }
      }
    },
    [adminToken, authToken, handleApiError],
  );

  useEffect(() => {
    void loadConversations(false);
  }, [loadConversations]);

  useEffect(() => {
    if (selectedId === null) {
      setSelectedDetail(null);
      return;
    }
    void loadConversationDetail(selectedId, false);
  }, [loadConversationDetail, selectedId]);

  // Real-time WebSocket stream for admin support tab
  useEffect(() => {
    let disposed = false;
    let reconnectTimer: number | null = null;
    let reconnectAttempts = 0;
    let ws: WebSocket | null = null;

    const connect = () => {
      if (disposed) return;
      ws = new WebSocket(getSupportWebSocketUrl());

      ws.onopen = () => {
        if (disposed || !ws) {
          ws?.close();
          return;
        }
        ws.send(
          JSON.stringify({
            type: 'auth',
            role: 'admin',
            token: getClientAuthAccessToken() ?? authToken ?? '__cookie_session__',
            adminToken: adminToken ?? '',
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
          void loadConversations(true);
          if (selectedIdRef.current !== null) {
            void loadConversationDetail(selectedIdRef.current, true);
          }
          return;
        }

        if (eventType === 'support:message') {
          const msg = payload.message as SupportMessage | undefined;
          const summary = payload.summary as
            | AdminSupportConversationSummary
            | undefined;
          if (summary) {
            setConversations((prev) => upsertSummary(prev, summary));
          }
          if (msg && selectedIdRef.current === msg.conversationId) {
            setSelectedDetail((prev) => {
              if (!prev || prev.id !== msg.conversationId) return prev;
              return {
                ...prev,
                ...(summary ?? {}),
                messages: mergeMessage(prev.messages, msg),
              };
            });
          } else if (
            summary &&
            selectedIdRef.current === summary.id &&
            !msg
          ) {
            void loadConversationDetail(summary.id, true);
          }
          return;
        }

        if (eventType === 'support:ended') {
          const convId = Number(payload.conversationId);
          const summary = payload.summary as
            | AdminSupportConversationSummary
            | undefined;
          if (summary) {
            setConversations((prev) => upsertSummary(prev, summary));
          }
          if (selectedIdRef.current === convId) {
            setSelectedDetail((prev) =>
              prev && prev.id === convId
                ? {
                    ...prev,
                    ...(summary ?? {}),
                    status: 'ended',
                    endedAt:
                      summary?.endedAt ??
                      prev.endedAt ??
                      new Date().toISOString(),
                  }
                : prev,
            );
          }
          return;
        }

        if (eventType === 'support:ended_seen') {
          const convId = Number(payload.conversationId);
          const endedSeenAt =
            typeof payload.endedSeenAt === 'string'
              ? payload.endedSeenAt
              : new Date().toISOString();
          setConversations((prev) =>
            prev.map((c) => (c.id === convId ? {...c, endedSeenAt} : c)),
          );
          setSelectedDetail((prev) =>
            prev && prev.id === convId ? {...prev, endedSeenAt} : prev,
          );
          return;
        }

        if (eventType === 'support:deleted') {
          const deletedId = Number(payload.conversationId);
          setConversations((prev) => prev.filter((c) => c.id !== deletedId));
          if (selectedIdRef.current === deletedId) {
            setSelectedId(null);
            setSelectedDetail(null);
            setNotice(
              'تم حذف المحادثة المنتهية فوراً بعد اطلاع المستخدم عليها ومغادرتها أو فتحه محادثة جديدة.',
            );
          }
        }
      };

      ws.onclose = async (ev) => {
        if (disposed) return;
        if (ev.code === 4403) {
          onSessionExpired();
          return;
        }
        if (ev.code === 4401) {
          const refreshed = await refreshAuthSession();
          if (!refreshed && !disposed) {
            onSessionExpired();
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
      if (ws && ws.readyState !== WebSocket.CLOSED) {
        ws.close();
      }
    };
  }, [
    adminToken,
    authToken,
    loadConversationDetail,
    loadConversations,
    onSessionExpired,
  ]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({behavior: 'smooth'});
  }, [selectedDetail?.messages.length, selectedDetail?.id]);

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return conversations.filter((conv) => {
      if (filter === 'active' && conv.status !== 'active') return false;
      if (filter === 'ended' && conv.status !== 'ended') return false;
      if (!q) return true;
      return (
        conv.username.toLowerCase().includes(q) ||
        conv.userEmail.toLowerCase().includes(q) ||
        conv.lastMessageBody.toLowerCase().includes(q)
      );
    });
  }, [conversations, filter, searchQuery]);

  const activeCount = useMemo(
    () => conversations.filter((c) => c.status === 'active').length,
    [conversations],
  );
  const endedCount = useMemo(
    () => conversations.filter((c) => c.status === 'ended').length,
    [conversations],
  );

  async function handleSendReply(event?: FormEvent) {
    event?.preventDefault();
    if (
      !selectedDetail ||
      selectedDetail.status !== 'active' ||
      sending ||
      ending
    ) {
      return;
    }
    const text = draft.trim();
    if (!text) return;

    setSending(true);
    setError(null);
    setNotice(null);
    setDraft('');
    try {
      const res = await sendAdminSupportMessage(
        selectedDetail.id,
        text,
        authToken,
        adminToken,
      );
      setConversations((prev) => upsertSummary(prev, res.summary));
      setSelectedDetail((prev) => {
        if (!prev || prev.id !== selectedDetail.id) return prev;
        return {
          ...prev,
          ...res.summary,
          messages: mergeMessage(prev.messages, res.message),
        };
      });
      inputRef.current?.focus();
    } catch (err) {
      setDraft(text);
      handleApiError(err, 'تعذر إرسال الرد حالياً');
    } finally {
      setSending(false);
    }
  }

  async function handleEndConversation() {
    if (!selectedDetail || selectedDetail.status === 'ended' || ending) return;
    setEnding(true);
    setError(null);
    setNotice(null);
    try {
      const res = await endAdminSupportConversation(
        selectedDetail.id,
        authToken,
        adminToken,
      );
      setConversations((prev) => upsertSummary(prev, res.summary));
      setSelectedDetail((prev) =>
        prev && prev.id === selectedDetail.id
          ? {
              ...prev,
              ...res.summary,
            }
          : prev,
      );
      setNotice(
        'تم إنهاء المحادثة بنجاح. عند دخول المستخدم لها لأول مرة ستظهر له رسالة الانتهاء وتُحذف فور مغادرته أو فتحه محادثة جديدة.',
      );
    } catch (err) {
      handleApiError(err, 'تعذر إنهاء المحادثة حالياً');
    } finally {
      setEnding(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-3 border border-[#e3d7b8] dark:border-[#d4af37]/20 rounded-xl bg-white dark:bg-[#13110e] divide-x divide-x-reverse divide-[#efe7d4] dark:divide-[#d4af37]/15">
        <div className="p-4">
          <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
            إجمالي المحادثات
          </p>
          <p className="mt-1 text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums">
            {conversations.length.toLocaleString('en-US')}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
            محادثات نشطة
          </p>
          <p className="mt-1 text-xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {activeCount.toLocaleString('en-US')}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
            منتهية بانتظار الإغلاق
          </p>
          <p className="mt-1 text-xl font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums">
            {endedCount.toLocaleString('en-US')}
          </p>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#faf7ef] dark:bg-[#171410] px-4 py-3 text-xs text-[#655942] dark:text-[#e6dcc6]"
        >
          <CheckCircle2
            className="w-4 h-4 shrink-0 mt-0.5 text-[#9a6f1a] dark:text-[#d4af37]"
            aria-hidden="true"
          />
          <span>{notice}</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Conversations list */}
        <div
          className={`lg:col-span-5 xl:col-span-4 flex-col rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] overflow-hidden min-h-[460px] max-h-[640px] ${
            selectedId !== null ? 'hidden lg:flex' : 'flex'
          }`}
        >
          <div className="p-3 border-b border-[#efe7d4] dark:border-[#d4af37]/15 space-y-2.5">
            <div className="relative">
              <Search
                className="w-4 h-4 text-[#9b8f77] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="بحث باسم المستخدم أو البريد أو الرسالة..."
                className="w-full h-10 pr-9 pl-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#151310] text-xs text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
              />
            </div>

            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#f4eedf] dark:bg-[#171410] border border-[#e3d7b8] dark:border-[#d4af37]/20">
              {(
                [
                  {id: 'all', label: 'الكل'},
                  {id: 'active', label: 'نشطة'},
                  {id: 'ended', label: 'منتهية'},
                ] as Array<{id: StatusFilter; label: string}>
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setFilter(item.id)}
                  className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    filter === item.id
                      ? 'bg-white dark:bg-[#0f0e0c] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                      : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15">
            {listLoading && conversations.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#655942] dark:text-[#a89f8d]">
                جارٍ تحميل المحادثات...
              </div>
            ) : filteredConversations.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#655942] dark:text-[#a89f8d]">
                لا توجد محادثات دعم مباشر حالياً
              </div>
            ) : (
              filteredConversations.map((conv) => {
                const isSelected = selectedId === conv.id;
                const isEnded = conv.status === 'ended';
                return (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => {
                      setNotice(null);
                      setSelectedId(conv.id);
                    }}
                    className={`w-full text-right p-3.5 flex flex-col gap-1.5 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#faf4e4] dark:bg-[#1c1811]'
                        : 'hover:bg-[#fcfaf4] dark:hover:bg-[#171410]/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        dir="ltr"
                        className="font-semibold text-xs text-[#161410] dark:text-[#f6f2e9] truncate"
                      >
                        @{conv.username}
                      </span>
                      <span
                        className={`text-[10.5px] font-semibold px-2 py-0.5 rounded-md whitespace-nowrap ${
                          isEnded
                            ? 'bg-[#f4eedf] dark:bg-[#1f1b13] text-[#9a6f1a] dark:text-[#d4af37]'
                            : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {isEnded ? 'منتهية' : 'نشطة'}
                      </span>
                    </div>

                    <div className="text-[11px] text-[#655942] dark:text-[#a89f8d] truncate">
                      {conv.userEmail}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="text-xs text-[#161410]/85 dark:text-[#f6f2e9]/85 truncate">
                        {conv.lastMessageSenderRole === 'admin' ? 'أنت: ' : ''}
                        {conv.lastMessageBody || 'بدون رسائل'}
                      </span>
                      <span
                        dir="ltr"
                        className="text-[10px] text-[#655942] dark:text-[#a89f8d] tabular-nums shrink-0"
                      >
                        {formatDateTime(conv.lastMessageAt)}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Conversation detail panel */}
        <div
          className={`lg:col-span-7 xl:col-span-8 flex-col rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] overflow-hidden min-h-[460px] max-h-[640px] ${
            selectedId === null ? 'hidden lg:flex' : 'flex'
          }`}
        >
          {selectedId === null ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center p-8 gap-3">
              <div className="w-12 h-12 rounded-2xl bg-[#f4eedf] dark:bg-[#1b1813] border border-[#e3d7b8] dark:border-[#d4af37]/25 inline-flex items-center justify-center text-[#9a6f1a] dark:text-[#d4af37]">
                <MessageSquare className="w-5 h-5" aria-hidden="true" />
              </div>
              <p className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                اختر محادثة لعرضها والرد مباشرة
              </p>
              <p className="text-xs text-[#655942] dark:text-[#a89f8d] max-w-sm">
                تصل رسائل المستخدمين الجديدة هنا بشكل فوري ويمكنك الرد أو إنهاء المحادثة في أي وقت.
              </p>
            </div>
          ) : detailLoading && !selectedDetail ? (
            <div className="flex-1 flex items-center justify-center p-8 text-xs text-[#655942] dark:text-[#a89f8d]">
              جارٍ تحميل تفاصيل المحادثة...
            </div>
          ) : selectedDetail ? (
            <>
              <div className="px-4 py-3.5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#faf7ef] dark:bg-[#171410] flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedId(null);
                      setSelectedDetail(null);
                    }}
                    aria-label="العودة لقائمة المحادثات"
                    className="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] text-[#655942] dark:text-[#c7bc9f] cursor-pointer shrink-0"
                  >
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </button>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        dir="ltr"
                        className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] truncate"
                      >
                        @{selectedDetail.username}
                      </span>
                      <span
                        className={`text-[10.5px] font-semibold px-2 py-0.5 rounded-md whitespace-nowrap ${
                          selectedDetail.status === 'ended'
                            ? 'bg-[#f4eedf] dark:bg-[#1f1b13] text-[#9a6f1a] dark:text-[#d4af37]'
                            : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {selectedDetail.status === 'ended' ? 'منتهية' : 'نشطة'}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#655942] dark:text-[#a89f8d] truncate">
                      {selectedDetail.userEmail}
                    </p>
                  </div>
                </div>

                {selectedDetail.status === 'active' && (
                  <button
                    type="button"
                    disabled={ending}
                    onClick={handleEndConversation}
                    className="min-h-[38px] px-3.5 py-1.5 inline-flex items-center gap-1.5 rounded-lg border border-red-300 dark:border-red-500/40 bg-red-50 dark:bg-red-950/30 text-xs font-semibold text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-950/50 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                  >
                    <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{ending ? 'جارٍ الإنهاء...' : 'إنهاء المحادثة'}</span>
                  </button>
                )}
              </div>

              <div className="flex-1 overflow-y-auto px-4 py-5 space-y-3">
                {selectedDetail.messages.length === 0 ? (
                  <div className="py-10 text-center text-xs text-[#655942] dark:text-[#a89f8d]">
                    لا توجد رسائل في هذه المحادثة بعد
                  </div>
                ) : (
                  selectedDetail.messages.map((msg) => {
                    const isAdmin = msg.senderRole === 'admin';
                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${
                          isAdmin ? 'items-start' : 'items-end'
                        }`}
                      >
                        <div
                          className={`max-w-[85%] sm:max-w-[75%] rounded-2xl px-4 py-2.5 text-xs sm:text-sm leading-relaxed break-words whitespace-pre-wrap ${
                            isAdmin
                              ? 'bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] rounded-tr-sm'
                              : 'bg-[#f4eedf] dark:bg-[#1b1813] border border-[#e3d7b8] dark:border-[#d4af37]/25 text-[#161410] dark:text-[#f6f2e9] rounded-tl-sm'
                          }`}
                        >
                          {!isAdmin && (
                            <div
                              dir="ltr"
                              className="text-[10.5px] font-semibold text-[#9a6f1a] dark:text-[#d4af37] mb-1 text-right"
                            >
                              @{selectedDetail.username}
                            </div>
                          )}
                          <div>{msg.body}</div>
                          <div
                            dir="ltr"
                            className={`mt-1 text-[10px] tabular-nums ${
                              isAdmin
                                ? 'text-white/80 dark:text-[#0a0a09]/70 text-left'
                                : 'text-[#655942] dark:text-[#a89f8d] text-right'
                            }`}
                          >
                            {formatDateTime(msg.createdAt)}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {selectedDetail.status === 'ended' ? (
                <div className="border-t border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#faf7ef] dark:bg-[#171410] px-4 py-3.5 text-xs text-[#655942] dark:text-[#c7bc9f]">
                  {selectedDetail.endedSeenAt
                    ? 'اطّلع المستخدم على رسالة إنهاء المحادثة، وسيتم حذفها فور فتحه محادثة جديدة أو مغادرته.'
                    : 'تم إنهاء المحادثة. بانتظار دخول المستخدم للاطلاع على إشعار الإنهاء.'}
                </div>
              ) : (
                <form
                  onSubmit={handleSendReply}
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
                        void handleSendReply();
                      }
                    }}
                    placeholder="اكتب ردك للمستخدم..."
                    aria-label="نص الرد"
                    className="flex-1 min-h-[44px] max-h-28 resize-none px-3.5 py-2.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs sm:text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                  <button
                    type="submit"
                    disabled={sending || !draft.trim()}
                    className="h-[44px] px-4 inline-flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shrink-0 transition-all"
                  >
                    <Send className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{sending ? 'جارٍ...' : 'إرسال'}</span>
                  </button>
                </form>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
