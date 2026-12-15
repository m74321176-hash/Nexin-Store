import {FormEvent, useCallback, useEffect, useMemo, useState} from 'react';
import {
  AlertCircle,
  Ban,
  Bell,
  CheckCircle2,
  KeyRound,
  Link2Off,
  Mail,
  Minus,
  Phone,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import {
  adjustAdminUserBalance,
  deleteAdminUser,
  disableAdminUserPassword,
  enableAdminUserPassword,
  fetchAdminUsers,
  sendAdminUserNotification,
  setAdminUserBan,
  unlinkAdminUserGoogle,
  updateAdminUserEmail,
  updateAdminUserPassword,
  updateAdminUserPhone,
  updateAdminUserUsername,
} from '../api';
import {formatSypAmount} from '../format';
import type {AdminUserItem, AdminUsersResponse} from '../types';

interface AdminUsersTabProps {
  authToken: string | null;
  adminToken: string | null;
  onSessionExpired: () => void;
}

type UserStatusFilter = 'all' | 'active' | 'banned';

function formatDate(iso: string): string {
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

function getAuthMethodLabel(userItem: AdminUserItem): string {
  if (userItem.hasGoogle && userItem.hasPassword) {
    return 'Google + البريد';
  }
  if (userItem.hasGoogle) {
    return 'Google فقط';
  }
  return 'البريد وكلمة المرور';
}

export function AdminUsersTab({
  authToken,
  adminToken,
  onSessionExpired,
}: AdminUsersTabProps) {
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [counts, setCounts] = useState<AdminUsersResponse['counts']>({
    total: 0,
    active: 0,
    banned: 0,
    totalBalanceSyp: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [filter, setFilter] = useState<UserStatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);

  // Drawer form states
  const [balanceAmount, setBalanceAmount] = useState('');
  const [balanceNote, setBalanceNote] = useState('');
  const [notifTitle, setNotifTitle] = useState('');
  const [notifBody, setNotifBody] = useState('');
  const [usernameInput, setUsernameInput] = useState('');
  const [emailInput, setEmailInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [enablePasswordInput, setEnablePasswordInput] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [drawerFeedback, setDrawerFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminUsers(authToken, adminToken);
      setUsers(res.users);
      setCounts(res.counts);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر جلب قائمة المستخدمين';
      setError(msg);
      if (msg.includes('PIN') || msg.includes('جلسة')) {
        onSessionExpired();
      }
    } finally {
      setLoading(false);
    }
  }, [authToken, adminToken, onSessionExpired]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const selectedUser = useMemo(
    () => users.find((u) => u.id === selectedUserId) ?? null,
    [users, selectedUserId],
  );

  function openUserDrawer(userItem: AdminUserItem) {
    setSelectedUserId(userItem.id);
    setBalanceAmount('');
    setBalanceNote('');
    setNotifTitle('');
    setNotifBody('');
    setUsernameInput(userItem.username);
    setEmailInput(userItem.email);
    setPhoneInput(userItem.phone);
    setPasswordInput('');
    setEnablePasswordInput('');
    setConfirmDelete(false);
    setDrawerFeedback(null);
  }

  function closeUserDrawer() {
    if (actionBusy) return;
    setSelectedUserId(null);
    setConfirmDelete(false);
    setDrawerFeedback(null);
  }

  useEffect(() => {
    if (selectedUserId === null) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        closeUserDrawer();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (filter === 'active' && u.isBanned) return false;
      if (filter === 'banned' && !u.isBanned) return false;
      if (!q) return true;
      return (
        String(u.id).includes(q) ||
        u.username.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.phone.toLowerCase().includes(q)
      );
    });
  }, [users, filter, searchQuery]);

  async function handleBalanceAction(operation: 'add' | 'deduct') {
    if (!selectedUser || actionBusy) return;
    const parsedAmount = Number(balanceAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setDrawerFeedback({
        type: 'error',
        text: 'يرجى إدخال مبلغ صحيح أكبر من الصفر بالليرة السورية.',
      });
      return;
    }

    setActionBusy(`balance-${operation}`);
    setDrawerFeedback(null);
    try {
      const res = await adjustAdminUserBalance(
        selectedUser.id,
        {
          operation,
          amount: parsedAmount,
          note: balanceNote.trim() || undefined,
        },
        authToken,
        adminToken,
      );
      setBalanceAmount('');
      setBalanceNote('');
      setDrawerFeedback({type: 'success', text: res.message});
      await loadUsers();
    } catch (err) {
      setDrawerFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'تعذر تعديل الرصيد',
      });
    } finally {
      setActionBusy(null);
    }
  }

  async function handleNotifySubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedUser || actionBusy) return;
    const title = notifTitle.trim();
    const body = notifBody.trim();
    if (!title || !body) {
      setDrawerFeedback({
        type: 'error',
        text: 'يرجى كتابة عنوان التنبيه ونص الرسالة.',
      });
      return;
    }

    setActionBusy('notify');
    setDrawerFeedback(null);
    try {
      const res = await sendAdminUserNotification(
        selectedUser.id,
        {title, body},
        authToken,
        adminToken,
      );
      setNotifTitle('');
      setNotifBody('');
      setDrawerFeedback({type: 'success', text: res.message});
    } catch (err) {
      setDrawerFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'تعذر إرسال التنبيه',
      });
    } finally {
      setActionBusy(null);
    }
  }

  async function handleUsernameSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedUser || actionBusy) return;
    setActionBusy('username');
    setDrawerFeedback(null);
    try {
      const res = await updateAdminUserUsername(
        selectedUser.id,
        usernameInput.trim(),
        authToken,
        adminToken,
      );
      setUsernameInput(res.username);
      setDrawerFeedback({type: 'success', text: res.message});
      await loadUsers();
    } catch (err) {
      setDrawerFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'تعذر تغيير اسم المستخدم',
      });
    } finally {
      setActionBusy(null);
    }
  }

  async function handleEmailSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedUser || actionBusy) return;
    setActionBusy('email');
    setDrawerFeedback(null);
    try {
      const res = await updateAdminUserEmail(
        selectedUser.id,
        emailInput.trim(),
        authToken,
        adminToken,
      );
      setEmailInput(res.email);
      setDrawerFeedback({type: 'success', text: res.message});
      await loadUsers();
    } catch (err) {
      setDrawerFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'تعذر تغيير البريد الإلكتروني',
      });
    } finally {
      setActionBusy(null);
    }
  }

  async function handlePhoneSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedUser || actionBusy) return;
    setActionBusy('phone');
    setDrawerFeedback(null);
    try {
      const res = await updateAdminUserPhone(
        selectedUser.id,
        phoneInput.trim(),
        authToken,
        adminToken,
      );
      setPhoneInput(res.phone);
      setDrawerFeedback({type: 'success', text: res.message});
      await loadUsers();
    } catch (err) {
      setDrawerFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'تعذر تحديث رقم الهاتف',
      });
    } finally {
      setActionBusy(null);
    }
  }

  async function handlePasswordSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedUser || actionBusy) return;
    if (passwordInput.length < 8) {
      setDrawerFeedback({
        type: 'error',
        text: 'كلمة المرور يجب أن تكون 8 أحرف على الأقل.',
      });
      return;
    }

    setActionBusy('password');
    setDrawerFeedback(null);
    try {
      const res = await updateAdminUserPassword(
        selectedUser.id,
        passwordInput,
        authToken,
        adminToken,
      );
      setPasswordInput('');
      setDrawerFeedback({type: 'success', text: res.message});
      await loadUsers();
    } catch (err) {
      setDrawerFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'تعذر تغيير كلمة المرور',
      });
    } finally {
      setActionBusy(null);
    }
  }

  async function handleEnablePasswordSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedUser || actionBusy) return;
    if (enablePasswordInput.length < 8) {
      setDrawerFeedback({
        type: 'error',
        text: 'كلمة المرور يجب أن تكون 8 أحرف على الأقل.',
      });
      return;
    }

    setActionBusy('enable-password');
    setDrawerFeedback(null);
    try {
      const res = await enableAdminUserPassword(
        selectedUser.id,
        enablePasswordInput,
        authToken,
        adminToken,
      );
      setEnablePasswordInput('');
      setDrawerFeedback({type: 'success', text: res.message});
      await loadUsers();
    } catch (err) {
      setDrawerFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'تعذر تفعيل الدخول بالبريد وكلمة المرور',
      });
    } finally {
      setActionBusy(null);
    }
  }

  async function handleUnlinkGoogle() {
    if (!selectedUser || actionBusy) return;
    setActionBusy('unlink-google');
    setDrawerFeedback(null);
    try {
      const res = await unlinkAdminUserGoogle(
        selectedUser.id,
        authToken,
        adminToken,
      );
      setDrawerFeedback({type: 'success', text: res.message});
      await loadUsers();
    } catch (err) {
      setDrawerFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'تعذر إلغاء ربط Google',
      });
    } finally {
      setActionBusy(null);
    }
  }

  async function handleDisablePasswordLogin() {
    if (!selectedUser || actionBusy) return;
    setActionBusy('disable-password');
    setDrawerFeedback(null);
    try {
      const res = await disableAdminUserPassword(
        selectedUser.id,
        authToken,
        adminToken,
      );
      setDrawerFeedback({type: 'success', text: res.message});
      await loadUsers();
    } catch (err) {
      setDrawerFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'تعذر إلغاء ربط الدخول بالبريد وكلمة المرور',
      });
    } finally {
      setActionBusy(null);
    }
  }

  async function handleToggleBan() {
    if (!selectedUser || actionBusy) return;
    setActionBusy('ban');
    setDrawerFeedback(null);
    try {
      const res = await setAdminUserBan(
        selectedUser.id,
        !selectedUser.isBanned,
        authToken,
        adminToken,
      );
      setDrawerFeedback({type: 'success', text: res.message});
      await loadUsers();
    } catch (err) {
      setDrawerFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'تعذر تغيير حالة الحظر',
      });
    } finally {
      setActionBusy(null);
    }
  }

  async function handleConfirmDelete() {
    if (!selectedUser || actionBusy) return;
    setActionBusy('delete');
    setDrawerFeedback(null);
    try {
      const res = await deleteAdminUser(selectedUser.id, authToken, adminToken);
      setSelectedUserId(null);
      setConfirmDelete(false);
      setNotice({type: 'success', text: res.message});
      await loadUsers();
    } catch (err) {
      setDrawerFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'تعذر حذف الحساب',
      });
    } finally {
      setActionBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-7">
      <div className="grid grid-cols-2 lg:grid-cols-4 border border-[#e3d7b8] dark:border-[#d4af37]/20 rounded-xl bg-white dark:bg-[#13110e] divide-y lg:divide-y-0 lg:divide-x lg:divide-x-reverse divide-[#efe7d4] dark:divide-[#d4af37]/15">
        <div className="p-4 sm:p-5">
          <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
            إجمالي المستخدمين
          </p>
          <p className="mt-1.5 text-2xl font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums">
            {counts.total.toLocaleString('en-US')}
          </p>
        </div>
        <div className="p-4 sm:p-5">
          <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
            الحسابات النشطة
          </p>
          <p className="mt-1.5 text-2xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {counts.active.toLocaleString('en-US')}
          </p>
        </div>
        <div className="p-4 sm:p-5">
          <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
            الحسابات المحظورة
          </p>
          <p className="mt-1.5 text-2xl font-semibold text-red-700 dark:text-red-400 tabular-nums">
            {counts.banned.toLocaleString('en-US')}
          </p>
        </div>
        <div className="p-4 sm:p-5">
          <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
            إجمالي الأرصدة (SYP)
          </p>
          <p
            dir="ltr"
            className="mt-1.5 text-2xl font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums text-right"
          >
            {formatSypAmount(counts.totalBalanceSyp)}
          </p>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
            notice.type === 'success'
              ? 'border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/90 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
              : 'border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 text-red-800 dark:text-red-200'
          }`}
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{notice.text}</span>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#f4eedf] dark:bg-[#171410] border border-[#e3d7b8] dark:border-[#d4af37]/20 overflow-x-auto">
          {(
            [
              {id: 'all', label: 'الكل'},
              {id: 'active', label: 'نشط'},
              {id: 'banned', label: 'محظور'},
            ] as Array<{id: UserStatusFilter; label: string}>
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                filter === item.id
                  ? 'bg-white dark:bg-[#0f0e0c] text-[#161410] dark:text-[#f6f2e9] shadow-xs'
                  : 'text-[#655942] dark:text-[#a89f8d] hover:text-[#161410] dark:hover:text-[#f6f2e9]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-72">
            <Search
              className="w-4 h-4 text-[#9b8f77] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="بحث باسم المستخدم أو البريد أو الرقم..."
              className="w-full h-10 pr-9 pl-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
            />
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-200"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {loading && users.length === 0 ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-14 rounded-lg bg-[#f7f2e6]/70 dark:bg-[#151310]"
            />
          ))}
        </div>
      ) : filteredUsers.length === 0 ? (
        <div className="py-12 text-center border border-[#efe7d4] dark:border-[#d4af37]/15 rounded-xl bg-white dark:bg-[#13110e]">
          <p className="text-sm text-[#655942] dark:text-[#a89f8d]">
            لا يوجد مستخدمون مطابقون للبحث حالياً
          </p>
        </div>
      ) : (
        <div className="border border-[#e3d7b8] dark:border-[#d4af37]/20 rounded-xl bg-white dark:bg-[#13110e] overflow-hidden">
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-[#efe7d4] dark:border-[#d4af37]/15 text-[11px] font-semibold text-[#655942] dark:text-[#a89f8d] bg-[#faf7ef] dark:bg-[#171410]">
                  <th className="py-3 px-4">المستخدم</th>
                  <th className="py-3 px-4">البريد والرقم</th>
                  <th className="py-3 px-4">طريقة التسجيل</th>
                  <th className="py-3 px-4">الرصيد (SYP)</th>
                  <th className="py-3 px-4">الحالة</th>
                  <th className="py-3 px-4">تاريخ التسجيل</th>
                  <th className="py-3 px-4 text-left">إدارة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15 text-xs">
                {filteredUsers.map((u) => (
                  <tr
                    key={u.id}
                    className="hover:bg-[#fcfaf4] dark:hover:bg-[#171410]/70 transition-colors"
                  >
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-1.5 font-medium text-[#161410] dark:text-[#f6f2e9]">
                        <span dir="ltr">@{u.username}</span>
                        {u.isAdmin && (
                          <span className="text-[11px] font-semibold text-[#9a6f1a] dark:text-[#d4af37]">
                            · إدارة
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-[#655942] dark:text-[#a89f8d] tabular-nums">
                        #{u.id}
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <div
                        dir="ltr"
                        className="text-right text-[#161410] dark:text-[#f6f2e9]"
                      >
                        {u.email}
                      </div>
                      <div
                        dir="ltr"
                        className="text-[11px] text-right font-mono text-[#655942] dark:text-[#a89f8d] tabular-nums"
                      >
                        {u.phone || 'بدون رقم'}
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="font-medium text-[#161410] dark:text-[#f6f2e9] whitespace-nowrap">
                        {getAuthMethodLabel(u)}
                      </div>
                      {u.usernameRequired && (
                        <div className="text-[11px] text-amber-700 dark:text-amber-400 whitespace-nowrap">
                          بانتظار اسم المستخدم
                        </div>
                      )}
                    </td>
                    <td
                      dir="ltr"
                      className="py-3.5 px-4 font-[family-name:var(--font-display)] font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums text-right"
                    >
                      {formatSypAmount(u.balanceSyp)} SYP
                    </td>
                    <td className="py-3.5 px-4">
                      {u.isBanned ? (
                        <span className="inline-flex items-center gap-1.5 font-medium text-red-700 dark:text-red-400 whitespace-nowrap">
                          <Ban className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>محظور</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                          <CheckCircle2
                            className="w-3.5 h-3.5 shrink-0"
                            aria-hidden="true"
                          />
                          <span>نشط</span>
                        </span>
                      )}
                    </td>
                    <td
                      dir="ltr"
                      className="py-3.5 px-4 text-[#655942] dark:text-[#a89f8d] tabular-nums text-right whitespace-nowrap"
                    >
                      {formatDate(u.createdAt)}
                    </td>
                    <td className="py-3.5 px-4 text-left">
                      <button
                        type="button"
                        onClick={() => openUserDrawer(u)}
                        className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 cursor-pointer whitespace-nowrap transition-all"
                      >
                        إدارة
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="md:hidden divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15">
            {filteredUsers.map((u) => (
              <div key={u.id} className="p-4 flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-medium text-sm text-[#161410] dark:text-[#f6f2e9]">
                    <span dir="ltr">@{u.username}</span>
                    {u.isAdmin && (
                      <span className="text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37]">
                        {' '}
                        · إدارة
                      </span>
                    )}
                  </div>
                  {u.isBanned ? (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-red-700 dark:text-red-400">
                      <Ban className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>محظور</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                      <CheckCircle2
                        className="w-3.5 h-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span>نشط</span>
                    </span>
                  )}
                </div>

                <div className="text-xs text-[#655942] dark:text-[#a89f8d] space-y-1">
                  <div dir="ltr" className="text-right">
                    {u.email}
                  </div>
                  <div dir="ltr" className="font-mono text-right tabular-nums">
                    {u.phone || 'بدون رقم'}
                  </div>
                  <div className="text-[#161410] dark:text-[#e7dec8] font-medium">
                    طريقة التسجيل: {getAuthMethodLabel(u)}
                    {u.usernameRequired && (
                      <span className="text-amber-700 dark:text-amber-400">
                        {' '}
                        (بانتظار اسم المستخدم)
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between pt-1">
                    <span
                      dir="ltr"
                      className="font-[family-name:var(--font-display)] text-sm font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums"
                    >
                      {formatSypAmount(u.balanceSyp)} SYP
                    </span>
                    <span dir="ltr" className="tabular-nums">
                      {formatDate(u.createdAt)}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => openUserDrawer(u)}
                  className="w-full h-10 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 cursor-pointer"
                >
                  إدارة المستخدم
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {selectedUser && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="manage-user-title"
          onClick={closeUserDrawer}
        >
          <div
            className="relative w-full max-w-lg h-full overflow-y-auto bg-[#fcfbf8] dark:bg-[#0f0e0c] border-r border-[#e3d7b8] dark:border-[#d4af37]/25 shadow-2xl flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sticky top-0 z-10 flex items-center justify-between gap-4 px-5 py-4 bg-white/95 dark:bg-[#13110e]/95 backdrop-blur-md border-b border-[#efe7d4] dark:border-[#d4af37]/15">
              <div className="min-w-0">
                <h2
                  id="manage-user-title"
                  className="text-base font-semibold text-[#161410] dark:text-[#f6f2e9] truncate"
                >
                  إدارة المستخدم <span dir="ltr">@{selectedUser.username}</span>
                </h2>
                <p className="text-[11px] text-[#655942] dark:text-[#a89f8d] mt-0.5 truncate">
                  {selectedUser.email} · الرصيد{' '}
                  <span
                    dir="ltr"
                    className="font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums"
                  >
                    {formatSypAmount(selectedUser.balanceSyp)} SYP
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={closeUserDrawer}
                aria-label="إغلاق نافذة إدارة المستخدم"
                className="w-10 h-10 inline-flex items-center justify-center rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#171410] text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="p-5 flex flex-col divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15">
              {drawerFeedback && (
                <div className="pb-5">
                  <div
                    role="status"
                    className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
                      drawerFeedback.type === 'success'
                        ? 'border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/90 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                        : 'border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 text-red-800 dark:text-red-200'
                    }`}
                  >
                    <AlertCircle
                      className="w-4 h-4 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <span>{drawerFeedback.text}</span>
                  </div>
                </div>
              )}

              {/* 1. تعديل الرصيد (إضافة وخصم) */}
              <section className="py-5 first:pt-0 space-y-3">
                <h3 className="text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  تعديل الرصيد (إضافة / خصم)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="admin-balance-amount"
                      className="block text-[11px] text-[#655942] dark:text-[#a89f8d] mb-1"
                    >
                      المبلغ (SYP)
                    </label>
                    <input
                      id="admin-balance-amount"
                      type="number"
                      min="0.000001"
                      step="any"
                      dir="ltr"
                      value={balanceAmount}
                      onChange={(e) => setBalanceAmount(e.target.value)}
                      placeholder="1000"
                      className="w-full h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs tabular-nums text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="admin-balance-note"
                      className="block text-[11px] text-[#655942] dark:text-[#a89f8d] mb-1"
                    >
                      ملاحظة (اختياري)
                    </label>
                    <input
                      id="admin-balance-note"
                      type="text"
                      maxLength={200}
                      value={balanceNote}
                      onChange={(e) => setBalanceNote(e.target.value)}
                      placeholder="سبب الإضافة أو الخصم..."
                      className="w-full h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={actionBusy !== null}
                    onClick={() => void handleBalanceAction('add')}
                    className="h-10 px-3 inline-flex items-center justify-center gap-1.5 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 disabled:opacity-45 cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      {actionBusy === 'balance-add' ? 'جارٍ الإضافة...' : 'إضافة رصيد'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy !== null}
                    onClick={() => void handleBalanceAction('deduct')}
                    className="h-10 px-3 inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-300 dark:border-red-500/35 bg-white dark:bg-[#151310] text-red-700 dark:text-red-300 text-xs font-semibold hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-45 cursor-pointer whitespace-nowrap"
                  >
                    <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      {actionBusy === 'balance-deduct' ? 'جارٍ الخصم...' : 'خصم رصيد'}
                    </span>
                  </button>
                </div>
              </section>

              {/* 2. إرسال تنبيه */}
              <section className="py-5 space-y-3">
                <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  <Bell className="w-3.5 h-3.5 text-[#9a6f1a] dark:text-[#d4af37]" aria-hidden="true" />
                  <span>إرسال تنبيه للمستخدم</span>
                </h3>
                <form onSubmit={handleNotifySubmit} className="space-y-2.5">
                  <input
                    type="text"
                    maxLength={140}
                    required
                    value={notifTitle}
                    onChange={(e) => setNotifTitle(e.target.value)}
                    placeholder="عنوان التنبيه..."
                    className="w-full h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                  <textarea
                    rows={3}
                    maxLength={1000}
                    required
                    value={notifBody}
                    onChange={(e) => setNotifBody(e.target.value)}
                    placeholder="نص التنبيه الذي سيصل إلى إشعارات المستخدم..."
                    className="w-full p-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                  />
                  <button
                    type="submit"
                    disabled={actionBusy !== null}
                    className="w-full h-10 px-4 rounded-lg border border-[#d6c293] dark:border-[#d4af37]/35 bg-[#f6efe0]/80 dark:bg-[#171410] text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37] hover:bg-gradient-to-br hover:from-[#c89b3c] hover:to-[#9a6f1a] hover:text-white hover:border-transparent dark:hover:from-[#e4c15a] dark:hover:to-[#b5882a] dark:hover:text-[#0a0a09] disabled:opacity-45 cursor-pointer transition-all whitespace-nowrap"
                  >
                    {actionBusy === 'notify' ? 'جارٍ الإرسال...' : 'إرسال التنبيه'}
                  </button>
                </form>
              </section>

              {/* 3. تعديل البيانات (اسم المستخدم، البريد، الرقم، كلمة المرور) */}
              <section className="py-5 space-y-4">
                <h3 className="text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  تعديل بيانات الحساب
                </h3>

                <form onSubmit={handleUsernameSubmit} className="space-y-1.5">
                  <label
                    htmlFor="admin-edit-username"
                    className="inline-flex items-center gap-1.5 text-[11px] text-[#655942] dark:text-[#a89f8d]"
                  >
                    <UserIcon className="w-3 h-3" aria-hidden="true" />
                    <span>اسم المستخدم</span>
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="admin-edit-username"
                      type="text"
                      required
                      dir="ltr"
                      value={usernameInput}
                      onChange={(e) => setUsernameInput(e.target.value)}
                      className="flex-1 h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                    />
                    <button
                      type="submit"
                      disabled={actionBusy !== null}
                      className="h-10 px-4 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-medium text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] disabled:opacity-45 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {actionBusy === 'username' ? 'جارٍ الحفظ...' : 'تغيير الاسم'}
                    </button>
                  </div>
                </form>

                <form onSubmit={handleEmailSubmit} className="space-y-1.5">
                  <label
                    htmlFor="admin-edit-email"
                    className="inline-flex items-center gap-1.5 text-[11px] text-[#655942] dark:text-[#a89f8d]"
                  >
                    <Mail className="w-3 h-3" aria-hidden="true" />
                    <span>البريد الإلكتروني</span>
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="admin-edit-email"
                      type="email"
                      required
                      dir="ltr"
                      disabled={selectedUser.isAdmin}
                      value={emailInput}
                      onChange={(e) => setEmailInput(e.target.value)}
                      className="flex-1 h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs text-[#161410] dark:text-[#f6f2e9] disabled:opacity-55 focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                    />
                    <button
                      type="submit"
                      disabled={actionBusy !== null || selectedUser.isAdmin}
                      className="h-10 px-4 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-medium text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] disabled:opacity-45 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {actionBusy === 'email' ? 'جارٍ الحفظ...' : 'تغيير البريد'}
                    </button>
                  </div>
                </form>

                <form onSubmit={handlePhoneSubmit} className="space-y-1.5">
                  <label
                    htmlFor="admin-edit-phone"
                    className="inline-flex items-center gap-1.5 text-[11px] text-[#655942] dark:text-[#a89f8d]"
                  >
                    <Phone className="w-3 h-3" aria-hidden="true" />
                    <span>الرقم (رقم الهاتف)</span>
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="admin-edit-phone"
                      type="tel"
                      dir="ltr"
                      maxLength={24}
                      value={phoneInput}
                      onChange={(e) => setPhoneInput(e.target.value)}
                      placeholder="+9639XXXXXXXX"
                      className="flex-1 h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs font-mono tabular-nums text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                    />
                    <button
                      type="submit"
                      disabled={actionBusy !== null}
                      className="h-10 px-4 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-medium text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] disabled:opacity-45 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {actionBusy === 'phone' ? 'جارٍ الحفظ...' : 'تغيير الرقم'}
                    </button>
                  </div>
                </form>

                <form onSubmit={handlePasswordSubmit} className="space-y-1.5">
                  <label
                    htmlFor="admin-edit-password"
                    className="inline-flex items-center gap-1.5 text-[11px] text-[#655942] dark:text-[#a89f8d]"
                  >
                    <KeyRound className="w-3 h-3" aria-hidden="true" />
                    <span>
                      {selectedUser.hasPassword
                        ? 'تغيير كلمة المرور'
                        : 'تعيين كلمة مرور'}
                    </span>
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="admin-edit-password"
                      type="password"
                      minLength={8}
                      maxLength={128}
                      required
                      dir="ltr"
                      value={passwordInput}
                      onChange={(e) => setPasswordInput(e.target.value)}
                      placeholder="8 أحرف على الأقل"
                      className="flex-1 h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                    />
                    <button
                      type="submit"
                      disabled={actionBusy !== null}
                      className="h-10 px-4 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-medium text-[#161410] dark:text-[#f6f2e9] hover:border-[#9a6f1a] dark:hover:border-[#d4af37] disabled:opacity-45 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {actionBusy === 'password' ? 'جارٍ التحديث...' : 'تحديث كلمة المرور'}
                    </button>
                  </div>
                </form>
              </section>

              {/* 4. طرق تسجيل الدخول والربط */}
              <section className="py-5 space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    طرق تسجيل الدخول والربط
                  </h3>
                  <span className="text-[11px] font-semibold text-[#9a6f1a] dark:text-[#d4af37]">
                    {getAuthMethodLabel(selectedUser)}
                  </span>
                </div>

                {selectedUser.usernameRequired && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-400">
                    هذا الحساب مسجل عبر Google ولم يكمل تعيين اسم المستخدم بعد.
                  </p>
                )}

                <div className="rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-white dark:bg-[#13110e] p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]">
                        تسجيل الدخول عبر Google
                      </p>
                      <p className="text-[11px] text-[#655942] dark:text-[#a89f8d] truncate">
                        {selectedUser.hasGoogle
                          ? `مرتبط (${selectedUser.googleEmail || selectedUser.email})`
                          : 'غير مرتبط بحساب Google'}
                      </p>
                    </div>
                    {selectedUser.hasGoogle && (
                      <button
                        type="button"
                        disabled={
                          actionBusy !== null || !selectedUser.hasPassword
                        }
                        onClick={() => void handleUnlinkGoogle()}
                        className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg border border-red-300 dark:border-red-500/35 bg-white dark:bg-[#151310] text-[11px] font-semibold text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-45 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <Link2Off className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>
                          {actionBusy === 'unlink-google'
                            ? 'جارٍ الإلغاء...'
                            : 'إلغاء ربط Google'}
                        </span>
                      </button>
                    )}
                  </div>
                  {selectedUser.hasGoogle && !selectedUser.hasPassword && (
                    <p className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                      فعّل الدخول بالبريد وكلمة المرور أولاً قبل إلغاء ربط Google حتى لا يفقد المستخدم إمكانية الدخول.
                    </p>
                  )}
                </div>

                <div className="rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-white dark:bg-[#13110e] p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]">
                        الدخول بالبريد الإلكتروني وكلمة المرور
                      </p>
                      <p className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                        {selectedUser.hasPassword
                          ? 'مفعّل حالياً'
                          : 'معطّل (الحساب يعتمد على Google فقط)'}
                      </p>
                    </div>
                    {selectedUser.hasPassword && !selectedUser.isAdmin && (
                      <button
                        type="button"
                        disabled={
                          actionBusy !== null || !selectedUser.hasGoogle
                        }
                        onClick={() => void handleDisablePasswordLogin()}
                        className="h-9 px-3 inline-flex items-center gap-1.5 rounded-lg border border-amber-300 dark:border-amber-500/40 bg-white dark:bg-[#151310] text-[11px] font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30 disabled:opacity-45 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <span>
                          {actionBusy === 'disable-password'
                            ? 'جارٍ الإلغاء...'
                            : 'إلغاء ربط الدخول بالبريد'}
                        </span>
                      </button>
                    )}
                  </div>

                  {selectedUser.hasPassword &&
                    !selectedUser.hasGoogle &&
                    !selectedUser.isAdmin && (
                      <p className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                        لا يمكن إلغاء ربط الدخول بالبريد وكلمة المرور إلا إذا كان الحساب مرتبطاً بـ Google.
                      </p>
                    )}

                  {!selectedUser.hasPassword && (
                    <form
                      onSubmit={handleEnablePasswordSubmit}
                      className="flex gap-2 pt-1"
                    >
                      <input
                        type="password"
                        minLength={8}
                        maxLength={128}
                        required
                        dir="ltr"
                        value={enablePasswordInput}
                        onChange={(e) => setEnablePasswordInput(e.target.value)}
                        placeholder="عيّن كلمة مرور (8+ أحرف) لتفعيل الدخول بالبريد"
                        className="flex-1 h-9 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#151310] text-xs text-[#161410] dark:text-[#f6f2e9] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
                      />
                      <button
                        type="submit"
                        disabled={actionBusy !== null}
                        className="h-9 px-3.5 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-[11px] font-semibold hover:brightness-105 disabled:opacity-45 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        {actionBusy === 'enable-password'
                          ? 'جارٍ التفعيل...'
                          : 'تفعيل الدخول بالبريد'}
                      </button>
                    </form>
                  )}
                </div>
              </section>

              {/* 5. الحظر وحذف الحساب */}
              <section className="py-5 space-y-3">
                <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#9a6f1a] dark:text-[#d4af37]" aria-hidden="true" />
                  <span>الحالة والإجراءات الحساسة</span>
                </h3>

                {selectedUser.isAdmin ? (
                  <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                    حساب الإدارة الرئيسي محمي من الحظر أو الحذف أو تغيير البريد.
                  </p>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    <button
                      type="button"
                      disabled={actionBusy !== null}
                      onClick={() => void handleToggleBan()}
                      className={`w-full h-10 px-4 inline-flex items-center justify-center gap-2 rounded-lg border text-xs font-semibold cursor-pointer disabled:opacity-45 transition-colors whitespace-nowrap ${
                        selectedUser.isBanned
                          ? 'border-emerald-300 dark:border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100/70 dark:hover:bg-emerald-950/50'
                          : 'border-amber-300 dark:border-amber-500/40 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 hover:bg-amber-100/70 dark:hover:bg-amber-950/50'
                      }`}
                    >
                      <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {actionBusy === 'ban'
                          ? 'جارٍ التنفيذ...'
                          : selectedUser.isBanned
                            ? 'فك حظر الحساب'
                            : 'حظر الحساب'}
                      </span>
                    </button>

                    {!confirmDelete ? (
                      <button
                        type="button"
                        disabled={actionBusy !== null}
                        onClick={() => setConfirmDelete(true)}
                        className="w-full h-10 px-4 inline-flex items-center justify-center gap-2 rounded-lg border border-red-300 dark:border-red-500/35 bg-white dark:bg-[#151310] text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-45 cursor-pointer whitespace-nowrap"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>حذف الحساب بشكل نهائي</span>
                      </button>
                    ) : (
                      <div className="p-3.5 rounded-xl border border-red-300 dark:border-red-500/40 bg-red-50/80 dark:bg-red-950/30 space-y-2.5">
                        <p className="text-xs font-medium text-red-800 dark:text-red-200">
                          سيتم حذف حساب @{selectedUser.username} وجميع سجلاته نهائياً ولا يمكن التراجع. هل أنت متأكد؟
                        </p>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            disabled={actionBusy !== null}
                            onClick={() => void handleConfirmDelete()}
                            className="h-9 px-3 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-45 cursor-pointer whitespace-nowrap"
                          >
                            {actionBusy === 'delete'
                              ? 'جارٍ الحذف...'
                              : 'تأكيد الحذف النهائي'}
                          </button>
                          <button
                            type="button"
                            disabled={actionBusy !== null}
                            onClick={() => setConfirmDelete(false)}
                            className="h-9 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-xs font-medium text-[#161410] dark:text-[#f6f2e9] cursor-pointer whitespace-nowrap"
                          >
                            إلغاء
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
