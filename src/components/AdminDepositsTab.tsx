import {FormEvent, useCallback, useEffect, useMemo, useState} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileText,
  Link2,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Wifi,
  X,
  XCircle,
} from 'lucide-react';
import {
  ApiError,
  applyAdminDepositFinancialCorrection,
  approveAdminDeposit,
  fetchAdminDepositAudit,
  fetchAdminDeposits,
  rejectAdminDeposit,
  testAdminDepositConnection,
  updateAdminDepositSettings,
  verifyAdminDeposit,
} from '../api';
import {formatSypAmount} from '../format';
import type {
  AdminDepositItem,
  AdminDepositsResponse,
  DepositAdminReviewStatus,
  DepositApiVerificationStatus,
  DepositApprovalPolicy,
  DepositAuditLogItem,
  DepositConnectionTestResponse,
  DepositFinancialStatus,
  DepositIntegrationStatus,
  DepositStatus,
  DepositVerificationSettings,
  DepositWebhookStatus,
} from '../types';

interface AdminDepositsTabProps {
  authToken: string | null;
  adminToken: string | null;
  onSessionExpired: () => void;
}

const DEFAULT_SETTINGS: DepositVerificationSettings = {
  approvalPolicy: 'automatic',
  webhookTimeoutMinutes: 2,
  autoRetryEnabled: true,
  retryDelaysMinutes: [2, 5, 15, 30],
  usdExchangeRate: null,
  apiTimeoutMs: 15_000,
  adminPermissions: {
    canVerify: true,
    canApprove: true,
    canReject: true,
    canOverride: true,
    canManageSettings: true,
    canFinancialCorrection: true,
  },
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

function getLifecycleBadge(status: DepositStatus) {
  switch (status) {
    case 'approved':
      return {
        label: 'مقبول (Approved)',
        icon: CheckCircle2,
        cls: 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-500/30',
      };
    case 'awaiting_admin_approval':
      return {
        label: 'بانتظار موافقة الأدمن',
        icon: ShieldCheck,
        cls: 'text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/35 border-sky-200 dark:border-sky-500/30',
      };
    case 'verified':
      return {
        label: 'مؤكد خارجياً',
        icon: CheckCircle2,
        cls: 'text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/35 border-sky-200 dark:border-sky-500/30',
      };
    case 'awaiting_verification':
      return {
        label: 'بانتظار التحقق (متأخر)',
        icon: AlertTriangle,
        cls: 'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/35 border-amber-200 dark:border-amber-500/30',
      };
    case 'verification_failed':
      return {
        label: 'فشل / تعارض التحقق',
        icon: AlertCircle,
        cls: 'text-orange-700 dark:text-orange-300 bg-orange-50 dark:bg-orange-950/35 border-orange-200 dark:border-orange-500/30',
      };
    case 'processing':
      return {
        label: 'قيد المعالجة',
        icon: Clock,
        cls: 'text-[#9a6f1a] dark:text-[#d4af37] bg-[#faf5e6] dark:bg-[#231d12] border-[#e3d7b8] dark:border-[#d4af37]/30',
      };
    case 'rejected':
    case 'unapproved':
    case 'error_not_found':
      return {
        label: 'مرفوض (Rejected)',
        icon: XCircle,
        cls: 'text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/35 border-red-200 dark:border-red-500/30',
      };
    default:
      return {
        label: 'قيد الانتظار (Pending)',
        icon: Clock,
        cls: 'text-[#9a6f1a] dark:text-[#d4af37] bg-[#faf5e6] dark:bg-[#231d12] border-[#e3d7b8] dark:border-[#d4af37]/30',
      };
  }
}

function getWebhookLabel(status?: DepositWebhookStatus): {
  label: string;
  cls: string;
} {
  switch (status) {
    case 'received_approved':
      return {
        label: 'وصل (مقبول)',
        cls: 'text-emerald-700 dark:text-emerald-400',
      };
    case 'received_rejected':
      return {
        label: 'وصل (مرفوض)',
        cls: 'text-red-700 dark:text-red-400',
      };
    case 'received_pending':
      return {
        label: 'وصل (غير نهائي)',
        cls: 'text-[#9a6f1a] dark:text-[#d4af37]',
      };
    case 'invalid_signature':
      return {
        label: 'توقيع غير صالح',
        cls: 'text-red-700 dark:text-red-400',
      };
    case 'amount_mismatch':
      return {
        label: 'عدم تطابق مبلغ/عملة',
        cls: 'text-orange-700 dark:text-orange-400',
      };
    case 'conflict':
      return {
        label: 'تعارض مع API',
        cls: 'text-orange-700 dark:text-orange-400',
      };
    default:
      return {
        label: 'لم يصل بعد',
        cls: 'text-[#655942] dark:text-[#a89f8d]',
      };
  }
}

function getApiStatusLabel(status?: DepositApiVerificationStatus): {
  label: string;
  cls: string;
} {
  switch (status) {
    case 'approved':
      return {
        label: 'مؤكد (Approved)',
        cls: 'text-emerald-700 dark:text-emerald-400',
      };
    case 'rejected':
      return {
        label: 'مرفوض (Rejected)',
        cls: 'text-red-700 dark:text-red-400',
      };
    case 'pending':
      return {
        label: 'قيد الانتظار',
        cls: 'text-[#9a6f1a] dark:text-[#d4af37]',
      };
    case 'processing':
      return {
        label: 'قيد المعالجة',
        cls: 'text-[#9a6f1a] dark:text-[#d4af37]',
      };
    case 'not_found':
      return {
        label: 'غير موجود',
        cls: 'text-red-700 dark:text-red-400',
      };
    case 'timeout':
      return {
        label: 'انتهت المهلة',
        cls: 'text-amber-700 dark:text-amber-400',
      };
    case 'failed':
      return {
        label: 'تعذر الاتصال',
        cls: 'text-orange-700 dark:text-orange-400',
      };
    case 'mismatch':
      return {
        label: 'عدم تطابق بيانات',
        cls: 'text-orange-700 dark:text-orange-400',
      };
    case 'conflict':
      return {
        label: 'تعارض نتائج',
        cls: 'text-orange-700 dark:text-orange-400',
      };
    default:
      return {
        label: 'لم يُفحص',
        cls: 'text-[#655942] dark:text-[#a89f8d]',
      };
  }
}

function getAdminReviewLabel(status?: DepositAdminReviewStatus): string {
  switch (status) {
    case 'not_required':
      return 'اعتماد تلقائي';
    case 'approved':
      return 'موافق عليه إدارياً';
    case 'override_approved':
      return 'تجاوز إداري استثنائي';
    case 'rejected':
      return 'مرفوض إدارياً';
    default:
      return 'بانتظار المراجعة';
  }
}

function getFinancialLabel(
  status: DepositFinancialStatus | undefined,
  credited: boolean,
): {label: string; cls: string} {
  if (credited || status === 'credited') {
    return {
      label: 'مضاف للرصيد',
      cls: 'text-emerald-700 dark:text-emerald-400',
    };
  }
  if (status === 'rejected_no_credit') {
    return {
      label: 'مرفوض بدون إضافة',
      cls: 'text-red-700 dark:text-red-400',
    };
  }
  return {
    label: 'غير مضاف بعد',
    cls: 'text-[#655942] dark:text-[#a89f8d]',
  };
}

function getPolicyLabel(policy: DepositApprovalPolicy): string {
  switch (policy) {
    case 'automatic':
      return 'موافقة تلقائية كاملة (Automatic)';
    case 'hybrid':
      return 'مختلط: تحقق تلقائي + اعتماد الأدمن (Hybrid)';
    default:
      return 'مراجعة يدوية افتراضية (Manual)';
  }
}

export function AdminDepositsTab({
  authToken,
  adminToken,
  onSessionExpired,
}: AdminDepositsTabProps) {
  const [deposits, setDeposits] = useState<AdminDepositItem[]>([]);
  const [counts, setCounts] = useState<AdminDepositsResponse['counts']>({
    total: 0,
    pending: 0,
    awaitingVerification: 0,
    awaitingAdminApproval: 0,
    verificationFailed: 0,
    needsAttention: 0,
    approved: 0,
    rejected: 0,
    totalApprovedSyp: 0,
  });
  const [settings, setSettings] =
    useState<DepositVerificationSettings>(DEFAULT_SETTINGS);
  const [integrationStatus, setIntegrationStatus] =
    useState<DepositIntegrationStatus>({
      scApiConfigured: false,
      webhookSecretConfigured: false,
    });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState('all');
  const [currencyFilter, setCurrencyFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // Row actions busy states
  const [busyDepositId, setBusyDepositId] = useState<number | null>(null);

  // Settings drawer state
  const [showSettingsPanel, setShowSettingsPanel] = useState(false);
  const [settingsDraft, setSettingsDraft] =
    useState<DepositVerificationSettings>(DEFAULT_SETTINGS);
  const [retryDelaysText, setRetryDelaysText] = useState('2, 5, 15, 30');
  const [usdRateInput, setUsdRateInput] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [connectionTestResult, setConnectionTestResult] =
    useState<DepositConnectionTestResponse | null>(null);
  const [copiedWebhookUrl, setCopiedWebhookUrl] = useState(false);

  // Modals: Reject, Override Approve, Audit + Financial Correction
  const [rejectTarget, setRejectTarget] = useState<AdminDepositItem | null>(
    null,
  );
  const [rejectReason, setRejectReason] = useState('');

  const [overrideTarget, setOverrideTarget] = useState<{
    deposit: AdminDepositItem;
    reasonContext: string;
  } | null>(null);
  const [overrideJustification, setOverrideJustification] = useState('');

  const [auditTarget, setAuditTarget] = useState<AdminDepositItem | null>(null);
  const [auditLogs, setAuditLogs] = useState<DepositAuditLogItem[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const [correctionAction, setCorrectionAction] = useState<
    'reverse_credit_and_reject' | 'reopen_to_pending_review'
  >('reverse_credit_and_reject');
  const [correctionReason, setCorrectionReason] = useState('');
  const [correctionBusy, setCorrectionBusy] = useState(false);

  const syncSettingsToForm = useCallback((s: DepositVerificationSettings) => {
    setSettings(s);
    setSettingsDraft(s);
    setRetryDelaysText(s.retryDelaysMinutes.join(', '));
    setUsdRateInput(
      s.usdExchangeRate !== null && s.usdExchangeRate !== undefined
        ? String(s.usdExchangeRate)
        : '',
    );
  }, []);

  const loadData = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await fetchAdminDeposits(authToken, adminToken, {
          status: statusFilter,
          currency: currencyFilter,
          q: searchQuery,
          dateFrom,
          dateTo,
        });
        setDeposits(res.deposits);
        setCounts(res.counts);
        if (res.settings && !showSettingsPanel) {
          syncSettingsToForm(res.settings);
        }
        if (res.integrationStatus) {
          setIntegrationStatus(res.integrationStatus);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onSessionExpired();
          return;
        }
        if (!silent) {
          setError(
            err instanceof Error ? err.message : 'تعذر جلب طلبات الإيداع حالياً',
          );
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [
      authToken,
      adminToken,
      statusFilter,
      currencyFilter,
      searchQuery,
      dateFrom,
      dateTo,
      onSessionExpired,
      syncSettingsToForm,
      showSettingsPanel,
    ],
  );

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  const hasOpenDeposits = useMemo(
    () =>
      deposits.some(
        (d) =>
          !d.credited &&
          (d.status === 'pending' ||
            d.status === 'processing' ||
            d.status === 'awaiting_verification'),
      ),
    [deposits],
  );

  useEffect(() => {
    if (
      !hasOpenDeposits ||
      showSettingsPanel ||
      rejectTarget !== null ||
      overrideTarget !== null ||
      auditTarget !== null ||
      busyDepositId !== null
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadData(true);
      }
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [
    hasOpenDeposits,
    showSettingsPanel,
    rejectTarget,
    overrideTarget,
    auditTarget,
    busyDepositId,
    loadData,
  ]);

  const availableCurrencies = useMemo(() => {
    const set = new Set<string>(['SYP', 'USD', 'USDT']);
    for (const d of deposits) {
      const cur = (d.originalCurrency || d.currency || '').toUpperCase();
      if (cur) set.add(cur);
    }
    return Array.from(set);
  }, [deposits]);

  async function handleVerifyViaApi(dep: AdminDepositItem) {
    if (busyDepositId !== null) return;
    setBusyDepositId(dep.depositId);
    setNotice(null);
    try {
      const res = await verifyAdminDeposit(dep.depositId, authToken, adminToken);
      setNotice({
        type: res.verificationSucceeded
          ? 'success'
          : res.upstreamStatus === 'pending' || res.upstreamStatus === 'processing'
            ? 'info'
            : 'error',
        text: res.message,
      });
      await loadData();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired();
        return;
      }
      setNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'تعذر التحقق عبر SC - STORE API حالياً',
      });
    } finally {
      setBusyDepositId(null);
    }
  }

  async function handleApproveClick(dep: AdminDepositItem) {
    if (busyDepositId !== null) return;
    setBusyDepositId(dep.depositId);
    setNotice(null);
    try {
      const res = await approveAdminDeposit(
        dep.depositId,
        {override: false},
        authToken,
        adminToken,
      );
      setNotice({
        type: 'success',
        text: res.message,
      });
      await loadData();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired();
        return;
      }
      if (
        err instanceof ApiError &&
        err.status === 422 &&
        settings.adminPermissions.canOverride
      ) {
        setOverrideTarget({
          deposit: dep,
          reasonContext: err.message,
        });
        setOverrideJustification('');
      } else {
        setNotice({
          type: 'error',
          text:
            err instanceof Error
              ? err.message
              : 'تعذر قبول طلب الإيداع حالياً',
        });
      }
    } finally {
      setBusyDepositId(null);
    }
  }

  async function handleConfirmOverrideApprove(e: FormEvent) {
    e.preventDefault();
    if (!overrideTarget || busyDepositId !== null) return;
    setBusyDepositId(overrideTarget.deposit.depositId);
    setNotice(null);
    try {
      const res = await approveAdminDeposit(
        overrideTarget.deposit.depositId,
        {
          override: true,
          overrideJustification: overrideJustification.trim(),
        },
        authToken,
        adminToken,
      );
      setNotice({type: 'success', text: res.message});
      setOverrideTarget(null);
      setOverrideJustification('');
      await loadData();
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'تعذر تنفيذ القبول الاستثنائي (التجاوز الإداري)',
      });
    } finally {
      setBusyDepositId(null);
    }
  }

  async function handleConfirmReject(e: FormEvent) {
    e.preventDefault();
    if (!rejectTarget || busyDepositId !== null) return;
    setBusyDepositId(rejectTarget.depositId);
    setNotice(null);
    try {
      const res = await rejectAdminDeposit(
        rejectTarget.depositId,
        rejectReason.trim(),
        authToken,
        adminToken,
      );
      setNotice({type: 'info', text: res.message});
      setRejectTarget(null);
      setRejectReason('');
      await loadData();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'تعذر رفض طلب الإيداع',
      });
    } finally {
      setBusyDepositId(null);
    }
  }

  async function openAuditModal(dep: AdminDepositItem) {
    setAuditTarget(dep);
    setAuditLogs([]);
    setAuditError(null);
    setAuditLoading(true);
    setCorrectionAction(
      dep.credited ? 'reverse_credit_and_reject' : 'reopen_to_pending_review',
    );
    setCorrectionReason('');
    try {
      const res = await fetchAdminDepositAudit(
        dep.depositId,
        authToken,
        adminToken,
      );
      setAuditLogs(res.logs);
    } catch (err) {
      setAuditError(
        err instanceof Error ? err.message : 'تعذر جلب سجل التدقيق',
      );
    } finally {
      setAuditLoading(false);
    }
  }

  async function handleApplyFinancialCorrection(e: FormEvent) {
    e.preventDefault();
    if (!auditTarget || correctionBusy) return;
    setCorrectionBusy(true);
    try {
      const res = await applyAdminDepositFinancialCorrection(
        auditTarget.depositId,
        {
          action: correctionAction,
          reason: correctionReason.trim(),
        },
        authToken,
        adminToken,
      );
      setNotice({type: 'success', text: res.message});
      setAuditTarget(res.deposit);
      setCorrectionReason('');
      const logsRes = await fetchAdminDepositAudit(
        auditTarget.depositId,
        authToken,
        adminToken,
      );
      setAuditLogs(logsRes.logs);
      await loadData();
    } catch (err) {
      setAuditError(
        err instanceof Error ? err.message : 'تعذر تنفيذ التصحيح المالي',
      );
    } finally {
      setCorrectionBusy(false);
    }
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    if (savingSettings) return;
    setSavingSettings(true);
    setNotice(null);
    try {
      const parsedDelays = retryDelaysText
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n >= 1);
      const parsedUsd =
        usdRateInput.trim() === '' ? null : Number(usdRateInput.trim());

      const res = await updateAdminDepositSettings(
        {
          approvalPolicy: settingsDraft.approvalPolicy,
          webhookTimeoutMinutes: settingsDraft.webhookTimeoutMinutes,
          autoRetryEnabled: settingsDraft.autoRetryEnabled,
          retryDelaysMinutes:
            parsedDelays.length > 0
              ? parsedDelays
              : settingsDraft.retryDelaysMinutes,
          usdExchangeRate:
            parsedUsd !== null && Number.isFinite(parsedUsd) && parsedUsd > 0
              ? parsedUsd
              : null,
          adminPermissions: settingsDraft.adminPermissions,
        },
        authToken,
        adminToken,
      );
      syncSettingsToForm(res.settings);
      setNotice({
        type: 'success',
        text: `تم حفظ سياسة التحقق الذكي بنجاح (${getPolicyLabel(res.settings.approvalPolicy)})`,
      });
      setShowSettingsPanel(false);
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'تعذر حفظ إعدادات التحقق من الإيداعات',
      });
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleTestConnection() {
    if (testingConnection) return;
    setTestingConnection(true);
    setNotice(null);
    try {
      const res = await testAdminDepositConnection(authToken, adminToken);
      setConnectionTestResult(res);
      const allOk =
        res.scApiCheck.ok &&
        res.localWebhookCheck.ok &&
        res.productionWebhookCheck.routeDeployed;
      setNotice({
        type: allOk ? 'success' : 'info',
        text: allOk
          ? 'نجح اختبار الربط الفعلي لـ SC - STORE API ومسار Webhook والتوقيع على بيئة الإنتاج والمحلي.'
          : 'اكتمل الفحص المباشر — راجع تفاصيل نتائج الاختبار أسفل إعدادات الربط.',
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired();
        return;
      }
      setNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'تعذر تنفيذ اختبار الاتصال حالياً',
      });
    } finally {
      setTestingConnection(false);
    }
  }

  async function handleCopyWebhookUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedWebhookUrl(true);
      setTimeout(() => setCopiedWebhookUrl(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  }

  const perms = settings.adminPermissions;

  return (
    <div className="flex flex-col gap-5">
      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 border border-[#e3d7b8] dark:border-[#d4af37]/20 rounded-xl bg-white dark:bg-[#13110e] divide-y lg:divide-y-0 lg:divide-x lg:divide-x-reverse divide-[#efe7d4] dark:divide-[#d4af37]/15">
        <div className="p-4">
          <p className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
            إجمالي الطلبات
          </p>
          <p className="mt-1 text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums">
            {counts.total.toLocaleString('en-US')}
          </p>
        </div>
        <div className="p-4">
          <p className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
            بانتظار اعتماد الأدمن
          </p>
          <p className="mt-1 text-xl font-semibold text-sky-700 dark:text-sky-400 tabular-nums">
            {(counts.awaitingAdminApproval ?? 0).toLocaleString('en-US')}
          </p>
        </div>
        <div className="p-4">
          <p className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
            قيد الانتظار / التحقق
          </p>
          <p className="mt-1 text-xl font-semibold text-[#9a6f1a] dark:text-[#d4af37] tabular-nums">
            {counts.pending.toLocaleString('en-US')}
          </p>
        </div>
        <div className="p-4">
          <p className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
            تحتاج تدخل / متأخرة
          </p>
          <p className="mt-1 text-xl font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
            {(counts.needsAttention ?? 0).toLocaleString('en-US')}
          </p>
        </div>
        <div className="p-4">
          <p className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
            المقبولة / المرفوضة
          </p>
          <p className="mt-1 text-xl font-semibold tabular-nums">
            <span className="text-emerald-700 dark:text-emerald-400">
              {counts.approved.toLocaleString('en-US')}
            </span>
            <span className="text-[#9b8f77] mx-1">/</span>
            <span className="text-red-700 dark:text-red-400">
              {counts.rejected.toLocaleString('en-US')}
            </span>
          </p>
        </div>
        <div className="p-4">
          <p className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
            إجمالي المضاف (SYP)
          </p>
          <p
            dir="ltr"
            className="mt-1 text-xl font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums text-right"
          >
            {formatSypAmount(counts.totalApprovedSyp)}
          </p>
        </div>
      </div>

      {/* Policy & Integration Status Bar */}
      <div className="rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-[#faf7ef] dark:bg-[#151310] p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="font-semibold text-[#161410] dark:text-[#f6f2e9]">
            سياسة المراجعة الحالية:{' '}
            <span className="text-[#9a6f1a] dark:text-[#d4af37]">
              {getPolicyLabel(settings.approvalPolicy)}
            </span>
          </span>
          <span className="text-[#cbb57e] dark:text-[#655942]" aria-hidden="true">
            |
          </span>
          <span
            className={
              integrationStatus.scApiConfigured
                ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                : 'text-red-700 dark:text-red-400 font-medium'
            }
          >
            SC-STORE API: {integrationStatus.scApiConfigured ? 'مضبوط' : 'غير مضبوط'}
          </span>
          <span className="text-[#cbb57e] dark:text-[#655942]" aria-hidden="true">
            |
          </span>
          <span
            className={
              integrationStatus.webhookSecretConfigured
                ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                : 'text-amber-700 dark:text-amber-400 font-medium'
            }
          >
            Webhook Secret:{' '}
            {integrationStatus.webhookSecretConfigured
              ? 'مضبوط (HMAC-SHA256)'
              : 'غير مضبوط بعد'}
          </span>
          {settings.usdExchangeRate && (
            <>
              <span className="text-[#cbb57e] dark:text-[#655942]" aria-hidden="true">
                |
              </span>
              <span className="text-[#655942] dark:text-[#c7bc9f] tabular-nums">
                صرف USD للإيداع: {settings.usdExchangeRate.toLocaleString('en-US')} SYP
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#13110e] text-xs font-medium text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>تحديث</span>
          </button>

          {perms.canManageSettings && (
            <button
              type="button"
              onClick={() => setShowSettingsPanel((v) => !v)}
              className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold hover:brightness-105 cursor-pointer"
            >
              <Settings2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>إعدادات التحقق والسياسة</span>
            </button>
          )}
        </div>
      </div>

      {/* Policy & Monitoring Settings Drawer */}
      {showSettingsPanel && perms.canManageSettings && (
        <form
          onSubmit={handleSaveSettings}
          className="rounded-xl border border-[#d4af37]/40 bg-white dark:bg-[#13110e] p-5 flex flex-col gap-4"
        >
          <div className="flex items-center justify-between border-b border-[#efe7d4] dark:border-[#d4af37]/15 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                إعدادات التحقق الهجين وسياسة الاعتماد
              </h2>
              <p className="text-[11px] text-[#655942] dark:text-[#a89f8d] mt-0.5">
                إعداد مسار Webhook + المحاولات الاحتياطية + سعر صرف USD + صلاحيات الإيداع
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowSettingsPanel(false)}
              className="p-1.5 rounded-lg text-[#655942] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer"
              aria-label="إغلاق الإعدادات"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div>
              <label className="block font-medium text-[#655942] dark:text-[#b7ae9c] mb-1.5">
                سياسة الموافقة على الإيداعات
              </label>
              <select
                value={settingsDraft.approvalPolicy}
                onChange={(e) =>
                  setSettingsDraft((prev) => ({
                    ...prev,
                    approvalPolicy: e.target.value as DepositApprovalPolicy,
                  }))
                }
                className="w-full h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#171410] text-[#161410] dark:text-[#f6f2e9]"
              >
                <option value="manual">يدوية افتراضياً (Manual)</option>
                <option value="hybrid">مختلطة: تحقق تلقائي + موافقة الأدمن (Hybrid)</option>
                <option value="automatic">تلقائية بالكامل عند تأكيد SC-STORE (Automatic)</option>
              </select>
            </div>

            <div>
              <label className="block font-medium text-[#655942] dark:text-[#b7ae9c] mb-1.5">
                مهلة انتظار Webhook (بالدقائق)
              </label>
              <input
                type="number"
                min={1}
                max={1440}
                dir="ltr"
                value={settingsDraft.webhookTimeoutMinutes}
                onChange={(e) =>
                  setSettingsDraft((prev) => ({
                    ...prev,
                    webhookTimeoutMinutes: Math.max(
                      1,
                      Number(e.target.value) || 2,
                    ),
                  }))
                }
                className="w-full h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#171410] text-[#161410] dark:text-[#f6f2e9]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#655942] dark:text-[#b7ae9c] mb-1.5">
                فترات إعادة التحقق التلقائي (دقائق)
              </label>
              <input
                type="text"
                dir="ltr"
                value={retryDelaysText}
                onChange={(e) => setRetryDelaysText(e.target.value)}
                placeholder="2, 5, 15, 30"
                className="w-full h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#171410] text-[#161410] dark:text-[#f6f2e9] font-mono"
              />
            </div>

            <div>
              <label className="block font-medium text-[#655942] dark:text-[#b7ae9c] mb-1.5">
                سعر صرف USD للإيداع (SYP لكل 1 USD)
              </label>
              <input
                type="number"
                step="any"
                min={0}
                dir="ltr"
                value={usdRateInput}
                onChange={(e) => setUsdRateInput(e.target.value)}
                placeholder="تلقائي من المزود أو مثال: 12000"
                className="w-full h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#171410] text-[#161410] dark:text-[#f6f2e9]"
              />
              <p className="mt-1 text-[10px] text-[#655942] dark:text-[#a89f8d]">
                SYP يبقى كما هو بدون تحويل، وUSDT لا يتأثر بسعر الدولار تلقائياً.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-[#efe7d4] dark:border-[#d4af37]/15 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settingsDraft.autoRetryEnabled}
                onChange={(e) =>
                  setSettingsDraft((prev) => ({
                    ...prev,
                    autoRetryEnabled: e.target.checked,
                  }))
                }
                className="rounded border-[#cbb57e]"
              />
              <span>تفعيل المراقبة وإعادة التحقق التلقائي المحدود عند تأخر Webhook</span>
            </label>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 pt-2 border-t border-[#efe7d4] dark:border-[#d4af37]/15 text-xs">
            {(
              [
                ['canVerify', 'تحقق API (deposit.verify)'],
                ['canApprove', 'قبول الطلب (deposit.approve)'],
                ['canReject', 'رفض الطلب (deposit.reject)'],
                ['canOverride', 'التجاوز الإداري (deposit.override)'],
                ['canManageSettings', 'الإعدادات (deposit.settings)'],
                [
                  'canFinancialCorrection',
                  'التصحيح المالي (financial_correction)',
                ],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settingsDraft.adminPermissions[key]}
                  onChange={(e) =>
                    setSettingsDraft((prev) => ({
                      ...prev,
                      adminPermissions: {
                        ...prev.adminPermissions,
                        [key]: e.target.checked,
                      },
                    }))
                  }
                />
                <span className="text-[11px]">{label}</span>
              </label>
            ))}
          </div>

          {/* SC-STORE Webhook Integration & Live Connection Test */}
          <div className="rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#faf7ef]/80 dark:bg-[#151310] p-4 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Link2 className="w-4 h-4 text-[#9a6f1a] dark:text-[#d4af37]" aria-hidden="true" />
                <h3 className="text-xs font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  ربط Webhook مع SC - STORE واختبار الاتصال المباشر
                </h3>
              </div>
              <button
                type="button"
                onClick={() => void handleTestConnection()}
                disabled={testingConnection}
                className="inline-flex items-center gap-1.5 min-h-[32px] px-3 py-1 rounded-lg border border-[#d4af37]/40 bg-white dark:bg-[#13110e] text-[11px] font-semibold text-[#9a6f1a] dark:text-[#d4af37] hover:bg-[#faf5e6] dark:hover:bg-[#1c1914] cursor-pointer disabled:opacity-50"
              >
                <Wifi
                  className={`w-3.5 h-3.5 ${testingConnection ? 'animate-pulse' : ''}`}
                  aria-hidden="true"
                />
                <span>
                  {testingConnection ? 'جارٍ اختبار الاتصال...' : 'اختبار الاتصال والـ Webhook الآن'}
                </span>
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-[11px]">
              <div className="rounded-lg border border-[#e3d7b8]/80 dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] p-3 flex flex-col gap-1.5">
                <span className="font-medium text-[#655942] dark:text-[#b7ae9c]">
                  رابط Webhook الفعلي للإدخال في لوحة SC - STORE (HTTPS POST JSON):
                </span>
                <div className="flex items-center justify-between gap-2 bg-[#fcfbf8] dark:bg-[#0f0e0c] border border-[#efe7d4] dark:border-[#d4af37]/15 rounded-lg px-2.5 py-1.5">
                  <code dir="ltr" className="font-mono text-[11px] text-[#161410] dark:text-[#f6f2e9] break-all">
                    {integrationStatus.productionWebhookUrl ||
                      'https://nexin-store.top/api/webhooks/sc-store'}
                  </code>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyWebhookUrl(
                        integrationStatus.productionWebhookUrl ||
                          'https://nexin-store.top/api/webhooks/sc-store',
                      )
                    }
                    className="inline-flex items-center gap-1 shrink-0 px-2 py-1 rounded border border-[#e3d7b8] dark:border-[#d4af37]/25 text-[10px] font-medium text-[#655942] dark:text-[#d4af37] hover:bg-[#faf5e6] dark:hover:bg-[#1f1b14] cursor-pointer"
                  >
                    {copiedWebhookUrl ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600" />
                        <span>تم النسخ</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>نسخ</span>
                      </>
                    )}
                  </button>
                </div>
                <p className="text-[10px] text-[#655942] dark:text-[#a89f8d]">
                  المسار البديل المدعوم بنفس المعالج:{' '}
                  <code dir="ltr" className="font-mono">
                    {integrationStatus.productionWebhookAliasUrl ||
                      'https://nexin-store.top/api/webhooks/sc-store/deposits'}
                  </code>
                </p>
              </div>

              <div className="rounded-lg border border-[#e3d7b8]/80 dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] p-3 flex flex-col gap-1 text-[#655942] dark:text-[#a89f8d]">
                <span className="font-medium text-[#161410] dark:text-[#f6f2e9]">
                  توافق التوقيع والـ Payload في Nexin Store:
                </span>
                <span>
                  • التوقيع: <code dir="ltr" className="font-mono">HMAC-SHA256</code> على{' '}
                  <code dir="ltr" className="font-mono">Raw Body</code> باستخدام{' '}
                  <code dir="ltr" className="font-mono">SC_WEBHOOK_SECRET</code>
                </span>
                <span>
                  • الترويسات المقبولة:{' '}
                  <code dir="ltr" className="font-mono">
                    X-Webhook-Signature / X-SC-Signature / X-Signature / X-Hub-Signature-256
                  </code>
                </span>
                <span>
                  • الحقول المطلوبة:{' '}
                  <code dir="ltr" className="font-mono">
                    event, event_id, deposit_id, status, amount, currency
                  </code>
                </span>
              </div>
            </div>

            {connectionTestResult && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-[11px]">
                <div
                  className={`rounded-lg border p-2.5 ${
                    connectionTestResult.scApiCheck.ok
                      ? 'border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/70 dark:bg-emerald-950/25'
                      : 'border-amber-300 dark:border-amber-500/35 bg-amber-50/70 dark:bg-amber-950/25'
                  }`}
                >
                  <p className="font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    1. فحص SC - STORE API
                  </p>
                  <p className="mt-1 text-[#655942] dark:text-[#c7bc9f]">
                    {connectionTestResult.scApiCheck.message}
                  </p>
                </div>

                <div
                  className={`rounded-lg border p-2.5 ${
                    connectionTestResult.localWebhookCheck.ok
                      ? 'border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/70 dark:bg-emerald-950/25'
                      : 'border-amber-300 dark:border-amber-500/35 bg-amber-50/70 dark:bg-amber-950/25'
                  }`}
                >
                  <p className="font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    2. فحص Webhook المحلي + HMAC
                  </p>
                  <p className="mt-1 text-[#655942] dark:text-[#c7bc9f]">
                    {connectionTestResult.localWebhookCheck.message}
                  </p>
                </div>

                <div
                  className={`rounded-lg border p-2.5 ${
                    connectionTestResult.productionWebhookCheck.routeDeployed &&
                    connectionTestResult.productionWebhookCheck.statusCode === 200
                      ? 'border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/70 dark:bg-emerald-950/25'
                      : 'border-amber-300 dark:border-amber-500/35 bg-amber-50/70 dark:bg-amber-950/25'
                  }`}
                >
                  <p className="font-semibold text-[#161410] dark:text-[#f6f2e9]">
                    3. فحص رابط الإنتاج HTTPS
                  </p>
                  <p className="mt-1 text-[#655942] dark:text-[#c7bc9f]">
                    {connectionTestResult.productionWebhookCheck.message}
                  </p>
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowSettingsPanel(false)}
              className="h-9 px-4 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 text-xs font-medium text-[#655942] dark:text-[#a89f8d] cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={savingSettings}
              className="h-9 px-5 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {savingSettings ? 'جارٍ الحفظ...' : 'حفظ الإعدادات'}
            </button>
          </div>
        </form>
      )}

      {/* Operation Notice */}
      {notice && (
        <div
          role="status"
          className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
            notice.type === 'success'
              ? 'border-emerald-300 dark:border-emerald-500/35 bg-emerald-50/90 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
              : notice.type === 'error'
                ? 'border-red-300 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 text-red-800 dark:text-red-200'
                : 'border-[#e3d7b8] dark:border-[#d4af37]/30 bg-[#faf7ef] dark:bg-[#171410] text-[#655942] dark:text-[#e6dcc6]'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{notice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
            aria-label="إغلاق التنبيه"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Filters Toolbar */}
      <div className="rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/20 bg-white dark:bg-[#13110e] p-3.5 flex flex-col gap-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-xs">
          <div className="relative lg:col-span-2">
            <Search
              className="w-4 h-4 text-[#9b8f77] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="بحث برقم الطلب المحلي أو SC-STORE أو العملية أو المستخدم..."
              className="w-full h-10 pr-9 pl-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#151310] text-xs text-[#161410] dark:text-[#f6f2e9] placeholder:text-[#9b8f77] focus:outline-none focus:ring-2 focus:ring-[#9c6f19] dark:focus:ring-[#d4af37]"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="تصفية حسب الحالة"
            className="h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#151310] text-xs text-[#161410] dark:text-[#f6f2e9]"
          >
            <option value="all">جميع الحالات</option>
            <option value="needs_attention">تحتاج تدخل / انتباه</option>
            <option value="awaiting_admin_approval">بانتظار موافقة الأدمن</option>
            <option value="awaiting_verification">بانتظار التحقق (متأخر)</option>
            <option value="pending">قيد الانتظار (Pending)</option>
            <option value="processing">قيد المعالجة (Processing)</option>
            <option value="verified">مؤكد (Verified)</option>
            <option value="approved">مقبول (Approved)</option>
            <option value="rejected">مرفوض (Rejected)</option>
            <option value="verification_failed">فشل / تعارض التحقق</option>
          </select>

          <select
            value={currencyFilter}
            onChange={(e) => setCurrencyFilter(e.target.value)}
            aria-label="تصفية حسب العملة"
            className="h-10 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#151310] text-xs text-[#161410] dark:text-[#f6f2e9]"
          >
            <option value="ALL">جميع العملات</option>
            {availableCurrencies.map((cur) => (
              <option key={cur} value={cur}>
                {cur}
              </option>
            ))}
          </select>

          <div className="grid grid-cols-2 gap-1.5">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              aria-label="من تاريخ"
              className="h-10 px-2 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#151310] text-[11px] text-[#161410] dark:text-[#f6f2e9]"
            />
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              aria-label="إلى تاريخ"
              className="h-10 px-2 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#151310] text-[11px] text-[#161410] dark:text-[#f6f2e9]"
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

      {/* Deposits Table & Mobile Cards */}
      {loading && deposits.length === 0 ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-20 rounded-xl bg-[#f7f2e6]/70 dark:bg-[#151310]"
            />
          ))}
        </div>
      ) : deposits.length === 0 ? (
        <div className="py-12 text-center border border-[#efe7d4] dark:border-[#d4af37]/15 rounded-xl bg-white dark:bg-[#13110e]">
          <p className="text-sm text-[#655942] dark:text-[#a89f8d]">
            لا توجد طلبات إيداع مطابقة لمعايير التصفية الحالية
          </p>
        </div>
      ) : (
        <div className="border border-[#e3d7b8] dark:border-[#d4af37]/20 rounded-xl bg-white dark:bg-[#13110e] overflow-hidden">
          <div className="hidden xl:block overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-[#efe7d4] dark:border-[#d4af37]/15 text-[11px] font-semibold text-[#655942] dark:text-[#a89f8d] bg-[#faf7ef] dark:bg-[#171410]">
                  <th className="py-3 px-3">رقم الطلب المحلي / SC</th>
                  <th className="py-3 px-3">المستخدم والطريقة</th>
                  <th className="py-3 px-3">الأصلي / المضاف</th>
                  <th className="py-3 px-3">حالة الطلب</th>
                  <th className="py-3 px-3">Webhook / API</th>
                  <th className="py-3 px-3">المراجعة والمالية</th>
                  <th className="py-3 px-3">التوقيت والمحاولات</th>
                  <th className="py-3 px-3 text-left">الإجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15 text-xs">
                {deposits.map((dep) => {
                  const lifecycle = getLifecycleBadge(dep.status);
                  const LifecycleIcon = lifecycle.icon;
                  const wh = getWebhookLabel(dep.webhookStatus);
                  const apiSt = getApiStatusLabel(dep.apiVerificationStatus);
                  const fin = getFinancialLabel(dep.financialStatus, dep.credited);
                  const origAmt = dep.originalAmount ?? dep.amount;
                  const origCur = dep.originalCurrency ?? dep.currency;
                  const addedAmt = dep.addedBalance ?? dep.creditAmountSyp;
                  const addedCur = dep.addedCurrency ?? 'SYP';
                  const isFinal =
                    (dep.credited && dep.status === 'approved') ||
                    dep.status === 'rejected';
                  const isBusy = busyDepositId === dep.depositId;

                  return (
                    <tr
                      key={dep.depositId}
                      className={`transition-colors ${
                        dep.needsAttention
                          ? 'bg-amber-50/40 dark:bg-amber-950/15 hover:bg-amber-50/70 dark:hover:bg-amber-950/25'
                          : 'hover:bg-[#fcfaf4] dark:hover:bg-[#171410]/70'
                      }`}
                    >
                      <td className="py-3.5 px-3 align-top">
                        <div
                          dir="ltr"
                          className="font-mono font-semibold text-[#161410] dark:text-[#f6f2e9] tabular-nums text-right"
                        >
                          {dep.localOrderNumber || `NSD-${dep.id}`}
                        </div>
                        <div
                          dir="ltr"
                          className="font-mono text-[11px] text-[#655942] dark:text-[#a89f8d] tabular-nums text-right"
                        >
                          SC #{dep.depositId} ({dep.depositNumber})
                        </div>
                        <div
                          dir="ltr"
                          className="font-mono text-[10px] text-[#9b8f77] truncate max-w-[160px] text-right"
                          title={dep.txId}
                        >
                          TX: {dep.txId}
                        </div>
                      </td>

                      <td className="py-3.5 px-3 align-top">
                        <div className="font-medium text-[#161410] dark:text-[#f6f2e9]">
                          @{dep.username}
                        </div>
                        <div className="text-[11px] text-[#655942] dark:text-[#a89f8d]">
                          {dep.userEmail}
                        </div>
                        <div className="text-[11px] text-[#9a6f1a] dark:text-[#d4af37] mt-0.5">
                          {dep.methodName}
                        </div>
                      </td>

                      <td className="py-3.5 px-3 align-top tabular-nums">
                        <div
                          dir="ltr"
                          className="font-semibold text-[#161410] dark:text-[#f6f2e9] text-right"
                        >
                          {origAmt.toLocaleString('en-US', {maximumFractionDigits: 4})}{' '}
                          {origCur}
                        </div>
                        <div
                          dir="ltr"
                          className="text-[11px] font-semibold text-[#9a6f1a] dark:text-[#d4af37] text-right"
                        >
                          →{' '}
                          {addedCur === 'SYP'
                            ? `${formatSypAmount(addedAmt)} SYP`
                            : `${addedAmt.toLocaleString('en-US', {maximumFractionDigits: 4})} ${addedCur}`}
                        </div>
                        {dep.appliedExchangeRate && (
                          <div className="text-[10px] text-[#655942] dark:text-[#a89f8d]">
                            سعر الصرف: {dep.appliedExchangeRate.toLocaleString('en-US')}
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-3 align-top">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium whitespace-nowrap ${lifecycle.cls}`}
                        >
                          <LifecycleIcon className="w-3 h-3 shrink-0" />
                          <span>{lifecycle.label}</span>
                        </span>
                        {dep.conflictReason && (
                          <p className="mt-1 text-[10px] text-orange-700 dark:text-orange-400 max-w-[180px]">
                            {dep.conflictReason}
                          </p>
                        )}
                        {dep.rejectionReason && (
                          <p className="mt-1 text-[10px] text-red-700 dark:text-red-400 max-w-[180px]">
                            {dep.rejectionReason}
                          </p>
                        )}
                      </td>

                      <td className="py-3.5 px-3 align-top space-y-1">
                        <div className="text-[11px]">
                          <span className="text-[#655942] dark:text-[#a89f8d]">Webhook: </span>
                          <span className={`font-medium ${wh.cls}`}>{wh.label}</span>
                        </div>
                        <div className="text-[11px]">
                          <span className="text-[#655942] dark:text-[#a89f8d]">API: </span>
                          <span className={`font-medium ${apiSt.cls}`}>{apiSt.label}</span>
                        </div>
                        {dep.apiLastError && (
                          <div className="text-[10px] text-red-700 dark:text-red-400 max-w-[170px] truncate" title={dep.apiLastError}>
                            {dep.apiLastError}
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-3 align-top space-y-1">
                        <div className="text-[11px] text-[#161410] dark:text-[#f6f2e9]">
                          {getAdminReviewLabel(dep.adminReviewStatus)}
                        </div>
                        <div className={`text-[11px] font-medium ${fin.cls}`}>
                          {fin.label}
                        </div>
                        {dep.reviewedByEmail && (
                          <div className="text-[10px] text-[#655942] dark:text-[#a89f8d]">
                            بواسطة: {dep.reviewedByEmail}
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-3 align-top text-[11px] text-[#655942] dark:text-[#a89f8d] tabular-nums whitespace-nowrap space-y-0.5">
                        <div>أنشئ: {formatDateTime(dep.createdAt)}</div>
                        <div>آخر فحص: {formatDateTime(dep.lastCheckedAt)}</div>
                        <div>محاولات API: {dep.verificationAttempts ?? 0}</div>
                      </td>

                      <td className="py-3.5 px-3 align-top text-left">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {!isFinal && perms.canApprove && (
                            <button
                              type="button"
                              disabled={busyDepositId !== null}
                              onClick={() => void handleApproveClick(dep)}
                              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold disabled:opacity-45 cursor-pointer"
                            >
                              <Check className="w-3 h-3" />
                              <span>{isBusy ? '...' : 'قبول'}</span>
                            </button>
                          )}
                          {!isFinal && perms.canReject && (
                            <button
                              type="button"
                              disabled={busyDepositId !== null}
                              onClick={() => {
                                setRejectTarget(dep);
                                setRejectReason('');
                              }}
                              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md bg-red-600 hover:bg-red-700 text-white text-[11px] font-semibold disabled:opacity-45 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                              <span>رفض</span>
                            </button>
                          )}
                          {!isFinal && perms.canVerify && (
                            <button
                              type="button"
                              disabled={busyDepositId !== null}
                              onClick={() => void handleVerifyViaApi(dep)}
                              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-[11px] font-semibold hover:brightness-105 disabled:opacity-45 cursor-pointer"
                            >
                              <RefreshCw
                                className={`w-3 h-3 ${isBusy ? 'animate-spin' : ''}`}
                              />
                              <span>تحقق عبر API</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void openAuditModal(dep)}
                            className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md border border-[#e3d7b8] dark:border-[#d4af37]/30 bg-white dark:bg-[#151310] text-[11px] font-medium text-[#655942] dark:text-[#c7bc9f] hover:text-[#161410] dark:hover:text-[#f6f2e9] cursor-pointer"
                          >
                            <FileText className="w-3 h-3" />
                            <span>السجل</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile & Tablet Cards */}
          <div className="xl:hidden divide-y divide-[#efe7d4] dark:divide-[#d4af37]/15">
            {deposits.map((dep) => {
              const lifecycle = getLifecycleBadge(dep.status);
              const LifecycleIcon = lifecycle.icon;
              const wh = getWebhookLabel(dep.webhookStatus);
              const apiSt = getApiStatusLabel(dep.apiVerificationStatus);
              const fin = getFinancialLabel(dep.financialStatus, dep.credited);
              const origAmt = dep.originalAmount ?? dep.amount;
              const origCur = dep.originalCurrency ?? dep.currency;
              const addedAmt = dep.addedBalance ?? dep.creditAmountSyp;
              const addedCur = dep.addedCurrency ?? 'SYP';
              const isFinal =
                (dep.credited && dep.status === 'approved') ||
                dep.status === 'rejected';
              const isBusy = busyDepositId === dep.depositId;

              return (
                <div
                  key={dep.depositId}
                  className={`p-4 flex flex-col gap-3 ${
                    dep.needsAttention ? 'bg-amber-50/35 dark:bg-amber-950/15' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div
                        dir="ltr"
                        className="font-mono text-sm font-semibold text-[#161410] dark:text-[#f6f2e9] text-right"
                      >
                        {dep.localOrderNumber || `NSD-${dep.id}`}
                      </div>
                      <div
                        dir="ltr"
                        className="font-mono text-[11px] text-[#655942] dark:text-[#a89f8d] text-right"
                      >
                        SC #{dep.depositId} ({dep.depositNumber}) · TX: {dep.txId}
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium whitespace-nowrap ${lifecycle.cls}`}
                    >
                      <LifecycleIcon className="w-3 h-3 shrink-0" />
                      <span>{lifecycle.label}</span>
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="text-[#655942] dark:text-[#a89f8d]">المستخدم: </span>
                      <span className="font-medium">@{dep.username}</span>
                    </div>
                    <div>
                      <span className="text-[#655942] dark:text-[#a89f8d]">الطريقة: </span>
                      <span>{dep.methodName}</span>
                    </div>
                    <div>
                      <span className="text-[#655942] dark:text-[#a89f8d]">الأصلي: </span>
                      <span dir="ltr" className="font-semibold">
                        {origAmt.toLocaleString('en-US')} {origCur}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#655942] dark:text-[#a89f8d]">المضاف: </span>
                      <span
                        dir="ltr"
                        className="font-semibold text-[#9a6f1a] dark:text-[#d4af37]"
                      >
                        {addedCur === 'SYP'
                          ? `${formatSypAmount(addedAmt)} SYP`
                          : `${addedAmt.toLocaleString('en-US')} ${addedCur}`}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#655942] dark:text-[#a89f8d]">Webhook: </span>
                      <span className={wh.cls}>{wh.label}</span>
                    </div>
                    <div>
                      <span className="text-[#655942] dark:text-[#a89f8d]">API: </span>
                      <span className={apiSt.cls}>{apiSt.label}</span>
                    </div>
                    <div>
                      <span className="text-[#655942] dark:text-[#a89f8d]">المراجعة: </span>
                      <span>{getAdminReviewLabel(dep.adminReviewStatus)}</span>
                    </div>
                    <div>
                      <span className="text-[#655942] dark:text-[#a89f8d]">المالية: </span>
                      <span className={fin.cls}>{fin.label}</span>
                    </div>
                    <div>
                      <span className="text-[#655942] dark:text-[#a89f8d]">الإنشاء: </span>
                      <span dir="ltr">{formatDateTime(dep.createdAt)}</span>
                    </div>
                    <div>
                      <span className="text-[#655942] dark:text-[#a89f8d]">آخر فحص: </span>
                      <span dir="ltr">{formatDateTime(dep.lastCheckedAt)}</span>
                    </div>
                    <div className="col-span-2">
                      <span className="text-[#655942] dark:text-[#a89f8d]">
                        محاولات التحقق التلقائي:{' '}
                      </span>
                      <span className="font-semibold">{dep.verificationAttempts ?? 0}</span>
                    </div>
                  </div>

                  {(dep.conflictReason || dep.rejectionReason) && (
                    <p className="text-[11px] text-orange-700 dark:text-orange-400">
                      {dep.conflictReason || dep.rejectionReason}
                    </p>
                  )}

                  <div className="flex flex-wrap gap-2 pt-1">
                    {!isFinal && perms.canApprove && (
                      <button
                        type="button"
                        disabled={busyDepositId !== null}
                        onClick={() => void handleApproveClick(dep)}
                        className="flex-1 min-w-[90px] h-9 rounded-lg bg-emerald-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-45"
                      >
                        {isBusy ? '...' : 'قبول'}
                      </button>
                    )}
                    {!isFinal && perms.canReject && (
                      <button
                        type="button"
                        disabled={busyDepositId !== null}
                        onClick={() => {
                          setRejectTarget(dep);
                          setRejectReason('');
                        }}
                        className="flex-1 min-w-[90px] h-9 rounded-lg bg-red-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-45"
                      >
                        رفض
                      </button>
                    )}
                    {!isFinal && perms.canVerify && (
                      <button
                        type="button"
                        disabled={busyDepositId !== null}
                        onClick={() => void handleVerifyViaApi(dep)}
                        className="flex-1 min-w-[110px] h-9 rounded-lg bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-xs font-semibold cursor-pointer disabled:opacity-45"
                      >
                        تحقق عبر API
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void openAuditModal(dep)}
                      className="h-9 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/30 text-xs font-medium cursor-pointer"
                    >
                      السجل والتفاصيل
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Reject Confirmation Modal */}
      {rejectTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
        >
          <form
            onSubmit={handleConfirmReject}
            className="w-full max-w-md rounded-2xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] p-5 flex flex-col gap-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-red-700 dark:text-red-400">
                تأكيد رفض طلب الإيداع {rejectTarget.localOrderNumber || rejectTarget.depositNumber}
              </h3>
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="p-1 text-[#655942] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
              لن تتم إضافة أي رصيد للمستخدم، وسيتم قفل الطلب نهائياً بعد الرفض. يرجى كتابة سبب الرفض:
            </p>
            <textarea
              required
              minLength={3}
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="مثال: رقم العملية غير مطابق أو التحويل لم يصل"
              className="w-full p-3 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#171410] text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="h-9 px-4 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 text-xs cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={busyDepositId !== null || rejectReason.trim().length < 3}
                className="h-9 px-4 rounded-lg bg-red-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                تأكيد الرفض
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Administrative Override Approval Modal */}
      {overrideTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
        >
          <form
            onSubmit={handleConfirmOverrideApprove}
            className="w-full max-w-md rounded-2xl border border-amber-400/50 bg-white dark:bg-[#13110e] p-5 flex flex-col gap-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
                <ShieldAlert className="w-4 h-4" />
                <h3 className="text-sm font-semibold">
                  قبول يدوي استثنائي (تجاوز إداري)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setOverrideTarget(null)}
                className="p-1 text-[#655942] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-500/30 p-3 text-xs text-amber-900 dark:text-amber-200">
              {overrideTarget.reasonContext}
            </div>
            <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
              لم يؤكد SC - STORE نجاح الإيداع تلقائياً. للمتابعة بصلاحية التجاوز الإداري وإضافة{' '}
              <strong>
                {(overrideTarget.deposit.addedBalance ?? overrideTarget.deposit.creditAmountSyp).toLocaleString('en-US')}{' '}
                {overrideTarget.deposit.addedCurrency ?? 'SYP'}
              </strong>
              ، أدخل مبرراً إلزامياً سيتم تسجيله في سجل التدقيق:
            </p>
            <textarea
              required
              minLength={5}
              rows={3}
              value={overrideJustification}
              onChange={(e) => setOverrideJustification(e.target.value)}
              placeholder="اكتب مبرر التجاوز الإداري (5 محارف على الأقل)..."
              className="w-full p-3 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#171410] text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setOverrideTarget(null)}
                className="h-9 px-4 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 text-xs cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={
                  busyDepositId !== null ||
                  overrideJustification.trim().length < 5
                }
                className="h-9 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                تنفيذ التجاوز الإداري وإضافة الرصيد
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Audit Timeline & Financial Correction Modal */}
      {auditTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
        >
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-white dark:bg-[#13110e] p-5 flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-[#efe7d4] dark:border-[#d4af37]/15 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-[#161410] dark:text-[#f6f2e9]">
                  السجل الزمني وتفاصيل الإيداع {auditTarget.localOrderNumber || auditTarget.depositNumber}
                </h3>
                <p className="text-[11px] text-[#655942] dark:text-[#a89f8d] tabular-nums">
                  SC #{auditTarget.depositId} · @{auditTarget.username} · TX: {auditTarget.txId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAuditTarget(null)}
                className="p-1.5 text-[#655942] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {auditError && (
              <div className="rounded-xl border border-red-300 dark:border-red-500/35 bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-800 dark:text-red-200">
                {auditError}
              </div>
            )}

            <div className="space-y-2.5">
              <h4 className="text-xs font-semibold text-[#9a6f1a] dark:text-[#d4af37]">
                سجل التدقيق الكامل (Chronological Audit Log)
              </h4>
              {auditLoading ? (
                <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                  جارٍ تحميل السجل...
                </p>
              ) : auditLogs.length === 0 ? (
                <p className="text-xs text-[#655942] dark:text-[#a89f8d]">
                  لا توجد أحداث مسجلة لهذا الطلب بعد.
                </p>
              ) : (
                <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                  {auditLogs.map((log) => (
                    <div
                      key={log.id}
                      className="rounded-xl border border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#faf7ef] dark:bg-[#171410] p-3 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#161410] dark:text-[#f6f2e9]">
                          {log.summary}
                        </span>
                        <span
                          dir="ltr"
                          className="text-[10px] text-[#655942] dark:text-[#a89f8d] tabular-nums shrink-0"
                        >
                          {formatDateTime(log.createdAt)}
                        </span>
                      </div>
                      <div className="text-[10px] text-[#655942] dark:text-[#a89f8d] flex flex-wrap gap-2">
                        <span>الحدث: {log.eventType}</span>
                        <span>·</span>
                        <span>المصدر: {log.actorType}</span>
                        {log.actorEmail && (
                          <>
                            <span>·</span>
                            <span>{log.actorEmail}</span>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Secured Financial Correction Panel for Final Deposits */}
            {perms.canFinancialCorrection &&
              (auditTarget.credited || auditTarget.status === 'rejected') && (
                <form
                  onSubmit={handleApplyFinancialCorrection}
                  className="pt-3 border-t border-[#efe7d4] dark:border-[#d4af37]/15 flex flex-col gap-3"
                >
                  <div className="flex items-center gap-2 text-xs font-semibold text-amber-700 dark:text-amber-400">
                    <ShieldAlert className="w-4 h-4" />
                    <span>آلية التصحيح المالي المستقلة للطلبات النهائية</span>
                  </div>
                  <select
                    value={correctionAction}
                    onChange={(e) =>
                      setCorrectionAction(
                        e.target.value as
                          | 'reverse_credit_and_reject'
                          | 'reopen_to_pending_review',
                      )
                    }
                    className="h-9 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#171410] text-xs"
                  >
                    {auditTarget.credited && (
                      <option value="reverse_credit_and_reject">
                        عكس الرصيد المضاف وتحويل الطلب إلى مرفوض
                      </option>
                    )}
                    {!auditTarget.credited && (
                      <option value="reopen_to_pending_review">
                        إعادة فتح الطلب المرفوض للمراجعة والتحقق
                      </option>
                    )}
                  </select>
                  <input
                    type="text"
                    required
                    minLength={10}
                    value={correctionReason}
                    onChange={(e) => setCorrectionReason(e.target.value)}
                    placeholder="مبرر التصحيح المالي التفصيلي (10 محارف على الأقل)..."
                    className="h-9 px-3 rounded-lg border border-[#e3d7b8] dark:border-[#d4af37]/25 bg-[#fcfbf8] dark:bg-[#171410] text-xs"
                  />
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={
                        correctionBusy || correctionReason.trim().length < 10
                      }
                      className="h-9 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {correctionBusy ? 'جارٍ التنفيذ...' : 'تنفيذ التصحيح المالي'}
                    </button>
                  </div>
                </form>
              )}
          </div>
        </div>
      )}
    </div>
  );
}
