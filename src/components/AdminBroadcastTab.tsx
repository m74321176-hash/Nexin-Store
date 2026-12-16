import {FormEvent, useCallback, useEffect, useState} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  History,
  Radio,
  Send,
  Trash2,
  Users,
} from 'lucide-react';
import {
  ApiError,
  deleteAllAdminNotifications,
  fetchAdminBroadcasts,
  sendAdminBroadcast,
} from '../api';
import type {AdminBroadcastAudience, AdminBroadcastItem} from '../types';

interface AdminBroadcastTabProps {
  authToken: string | null;
  adminToken: string | null;
  onSessionExpired: () => void;
  onAllNotificationsCleared?: () => void;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function AdminBroadcastTab({
  authToken,
  adminToken,
  onSessionExpired,
  onAllNotificationsCleared,
}: AdminBroadcastTabProps) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [audience, setAudience] = useState<AdminBroadcastAudience>('active');
  const [history, setHistory] = useState<AdminBroadcastItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [sending, setSending] = useState(false);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [deletingAll, setDeletingAll] = useState(false);
  const [deleteNotice, setDeleteNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const res = await fetchAdminBroadcasts(authToken, adminToken);
      setHistory(res.history);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر جلب سجل الإذاعات العامة';
      if (msg.includes('PIN') || msg.includes('جلسة')) {
        onSessionExpired();
      }
    } finally {
      setLoadingHistory(false);
    }
  }, [adminToken, authToken, onSessionExpired]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (sending) return;

    const cleanTitle = title.trim();
    const cleanBody = body.trim();
    if (!cleanTitle || cleanTitle.length > 140) {
      setNotice({
        type: 'error',
        text: 'يرجى كتابة عنوان واضح للإذاعة (بحد أقصى 140 حرفاً).',
      });
      return;
    }
    if (!cleanBody || cleanBody.length > 1000) {
      setNotice({
        type: 'error',
        text: 'يرجى كتابة نص الإذاعة العامة (بحد أقصى 1000 حرف).',
      });
      return;
    }

    setSending(true);
    setNotice(null);
    try {
      const res = await sendAdminBroadcast(
        {
          title: cleanTitle,
          body: cleanBody,
          audience,
        },
        authToken,
        adminToken,
      );
      setHistory(res.history);
      setTitle('');
      setBody('');
      setNotice({type: 'success', text: res.message});
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر إرسال الإذاعة العامة حالياً';
      setNotice({type: 'error', text: msg});
      if (msg.includes('PIN') || msg.includes('جلسة')) {
        onSessionExpired();
      }
    } finally {
      setSending(false);
    }
  }

  async function handleConfirmDeleteAll() {
    if (deletingAll) return;
    setDeletingAll(true);
    setDeleteNotice(null);
    try {
      const res = await deleteAllAdminNotifications(authToken, adminToken);
      setHistory(Array.isArray(res.history) ? res.history : []);
      setConfirmDeleteAll(false);
      setDeleteNotice({type: 'success', text: res.message});
      onAllNotificationsCleared?.();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired();
        return;
      }
      const msg =
        err instanceof Error
          ? err.message
          : 'تعذر حذف إشعارات المستخدمين حالياً';
      setDeleteNotice({type: 'error', text: msg});
      if (msg.includes('PIN') || msg.includes('جلسة')) {
        onSessionExpired();
      }
    } finally {
      setDeletingAll(false);
    }
  }

  return (
    <div className="space-y-6">
      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
            notice.type === 'success'
              ? 'border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/90 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
              : 'border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 text-red-800 dark:text-red-200'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form
          onSubmit={handleSubmit}
          className="lg:col-span-6 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] p-5 space-y-4"
        >
          <div className="pb-3.5 border-b border-[#efe7d4] dark:border-[#d4af37]/15 flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#f4eedf] dark:bg-[#1b1813] border border-[#e3d7b8] dark:border-[#d4af37]/25 inline-flex items-center justify-center text-[#9a6f1a] dark:text-[#d4af37]">
              <Radio className="w-4 h-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                إرسال إذاعة عامة
              </h2>
              <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                تصل فوراً إلى تبويب الإشعارات لدى جميع المستخدمين المحددين
              </p>
            </div>
          </div>

          <div>
            <label
              htmlFor="broadcast-audience"
              className="block text-xs font-medium text-[#655942] dark:text-[#b7ae9c] mb-1.5"
            >
              الفئة المستهدفة
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setAudience('active')}
                className={`h-10 px-3 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                  audience === 'active'
                    ? 'border-[#9a6f1a] dark:border-[#d4af37] bg-[#faf4e4] dark:bg-[#1c1811] text-[#9a6f1a] dark:text-[#d4af37]'
                    : 'border-[#e3d7b8] dark:border-[#d4af37]/20 bg-[#fcfbf8] dark:bg-[#151310] text-[#655942] dark:text-[#a89f8d]'
                }`}
              >
                <Users className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>المستخدمون النشطون</span>
              </button>
              <button
                type="button"
                onClick={() => setAudience('all')}
                className={`h-10 px-3 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                  audience === 'all'
                    ? 'border-[#9a6f1a] dark:border-[#d4af37] bg-[#faf4e4] dark:bg-[#1c1811] text-[#9a6f1a] dark:text-[#d4af37]'
                    : 'border-[#e3d7b8] dark:border-[#d4af37]/20 bg-[#fcfbf8] dark:bg-[#151310] text-[#655942] dark:text-[#a89f8d]'
                }`}
              >
                <Users className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>جميع الحسابات</span>
              </button>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label
                htmlFor="broadcast-title"
                className="text-xs font-medium text-[#655942] dark:text-[#b7ae9c]"
              >
                عنوان الإذاعة
              </label>
              <span className="text-[11px] text-[#655942] dark:text-[#a89f8d] tabular-nums">
                {title.trim().length} / 140
              </span>
            </div>
            <input
              id="broadcast-title"
              type="text"
              required
              maxLength={140}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="مثال: عروض جديدة أو تنبيه هام لجميع العملاء"
              className="w-full h-11 px-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label
                htmlFor="broadcast-body"
                className="text-xs font-medium text-[#655942] dark:text-[#b7ae9c]"
              >
                نص الإذاعة
              </label>
              <span className="text-[11px] text-[#655942] dark:text-[#a89f8d] tabular-nums">
                {body.trim().length} / 1000
              </span>
            </div>
            <textarea
              id="broadcast-body"
              required
              rows={4}
              maxLength={1000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="اكتب الرسالة التي تريد إرسالها لجميع المستخدمين..."
              className="w-full p-3.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-sm text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37] resize-y min-h-[110px]"
            />
          </div>

          <button
            type="submit"
            disabled={sending || !title.trim() || !body.trim()}
            className="w-full h-11 px-4 inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-sm font-semibold hover:brightness-105 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-all"
          >
            <Send className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{sending ? 'جارٍ الإرسال...' : 'إرسال الإذاعة للجميع'}</span>
          </button>
        </form>

        <div className="lg:col-span-6 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#faf7ef] dark:bg-[#171410] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <History
                className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]"
                aria-hidden="true"
              />
              <h2 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                سجل الإذاعات المرسلة
              </h2>
            </div>
            <span className="text-xs text-[#655942] dark:text-[#a89f8d] tabular-nums">
              آخر {history.length} إذاعة
            </span>
          </div>

          <div className="flex-1 overflow-y-auto max-h-[430px] divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15">
            {loadingHistory ? (
              <div className="p-6 text-center text-xs text-[#655942] dark:text-[#a89f8d]">
                جارٍ تحميل السجل...
              </div>
            ) : history.length === 0 ? (
              <div className="p-10 text-center text-xs text-[#655942] dark:text-[#a89f8d]">
                لم يتم إرسال أي إذاعات عامة حتى الآن.
              </div>
            ) : (
              history.map((item) => (
                <div key={item.id} className="p-4 space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-xs sm:text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                      {item.title}
                    </h3>
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-[#f4eedf] dark:bg-[#1c1811] text-[#9a6f1a] dark:text-[#d4af37] whitespace-nowrap shrink-0 tabular-nums">
                      {item.recipientsCount.toLocaleString('en-US')} مستخدم
                    </span>
                  </div>
                  <p className="text-xs text-[#655942] dark:text-[#c7bc9f] leading-relaxed whitespace-pre-wrap">
                    {item.body}
                  </p>
                  <div className="flex items-center justify-between pt-1 text-[11px] text-[#655942] dark:text-[#a89f8d]">
                    <span>
                      {item.audience === 'all'
                        ? 'جميع الحسابات'
                        : 'المستخدمون النشطون'}
                    </span>
                    <span dir="ltr" className="tabular-nums">
                      {formatDateTime(item.createdAt)}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <section
        aria-label="إدارة إشعارات المستخدمين"
        className="rounded-xl border border-red-300/80 dark:border-red-500/30 bg-white dark:bg-[#13110e] p-5 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-500/30 inline-flex items-center justify-center text-red-700 dark:text-red-400 shrink-0">
              <Trash2 className="w-4 h-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                حذف جميع الإشعارات لدى جميع المستخدمين
              </h2>
              <p className="mt-0.5 text-xs text-[#655942] dark:text-[#a89f8d] leading-relaxed">
                يمسح هذا الإجراء كافة الإشعارات المقروءة وغير المقروءة من حسابات
                جميع المستخدمين، بالإضافة إلى مسح سجل الإذاعات المرسلة من لوحة
                التحكم بشكل نهائي.
              </p>
            </div>
          </div>

          {!confirmDeleteAll && (
            <button
              type="button"
              disabled={sending || deletingAll}
              onClick={() => {
                setDeleteNotice(null);
                setConfirmDeleteAll(true);
              }}
              className="h-10 px-4 inline-flex items-center justify-center gap-2 rounded-lg border border-red-300 dark:border-red-500/35 bg-white dark:bg-[#151310] text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>حذف جميع الإشعارات للجميع</span>
            </button>
          )}
        </div>

        {confirmDeleteAll && (
          <div className="p-4 rounded-xl border border-red-300 dark:border-red-500/40 bg-red-50/80 dark:bg-red-950/30 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <p className="text-xs font-medium text-red-800 dark:text-red-200 leading-relaxed">
              سيتم حذف جميع الإشعارات لدى كافة المستخدمين ومسح سجل الإذاعات
              المرسلة من لوحة التحكم نهائياً ولا يمكن التراجع عن هذا الإجراء. هل
              أنت متأكد؟
            </p>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={deletingAll}
                onClick={() => void handleConfirmDeleteAll()}
                className="h-9 px-3.5 inline-flex items-center justify-center gap-1.5 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{deletingAll ? 'جارٍ الحذف...' : 'تأكيد الحذف النهائي'}</span>
              </button>
              <button
                type="button"
                disabled={deletingAll}
                onClick={() => setConfirmDeleteAll(false)}
                className="h-9 px-3.5 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-medium text-[#161410] dark:text-[#f6f2e9] hover:bg-[#faf7ef] dark:hover:bg-[#1d1a14] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap transition-colors"
              >
                إلغاء
              </button>
            </div>
          </div>
        )}

        {deleteNotice && (
          <div
            role={deleteNotice.type === 'error' ? 'alert' : 'status'}
            className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
              deleteNotice.type === 'success'
                ? 'border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/90 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                : 'border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 text-red-800 dark:text-red-200'
            }`}
          >
            {deleteNotice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <span>{deleteNotice.text}</span>
          </div>
        )}
      </section>
    </div>
  );
}
