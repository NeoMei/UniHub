import React, { useEffect, useMemo, useState } from 'react';
import { Mail, Plus, RefreshCw, X } from 'lucide-react';
import { apiRequest, formatDateTime, formatMoney } from '../lib/api.js';
import { Header, Panel, PlatformPage } from './AdminOperations.jsx';
import './AdminSuppliers.css';

const SUBTYPE_LABELS = {
  llm_model: 'LLM 模型供应商',
  data_api: 'API 数据供应商',
  mcp_server: 'MCP 工具供应商',
};

const RISK_LABELS = {
  p0: 'P0 独占必保',
  p1: 'P1 主力通道',
  p2: 'P2 备援补充',
};

const HEALTH_LABELS = {
  healthy: '水位充足',
  warning: 'P1 水位预警',
  critical: 'P0 紧急待充',
  sync_error: '巡检失败',
  unconfigured: '待配凭据/校准',
  disabled: '已停用',
};

const COLLECTOR_LABELS = {
  aliyun_bss: '阿里云官方 BSS 财务 API 直连',
  volcengine_billing: '火山引擎官方 Billing V4 API 直连',
  tencent_billing: '腾讯云官方 Billing TC3 API 直连',
  baidu_bce_billing: '百度智能云官方 BCE 财务 API 直连',
  deepseek_official: 'DeepSeek 官方 /user/balance 直查',
  moonshot_official: 'Moonshot 官方余额直查 + 套餐周期监控',
  openrouter_official: 'OpenRouter 官方 /api/v1/credits 直查',
  llmrouter_pat: 'LLMRouter 原生受限 PAT 渠道同步',
  apirouter_admin: 'APIRouter 原生配额探针同步',
  custom_http_probe: '通用 HTTP JSONPath 官方余额探针',
  ledger_deduction: '充值锚点 − 已结算用量精确核减',
  subscription_watch: '订阅套餐到期与通道熔断监控',
};

const HEALTH_RANK = {
  critical: 0,
  sync_error: 1,
  warning: 2,
  unconfigured: 3,
  healthy: 4,
  disabled: 5,
};

const ERROR_MESSAGES = {
  invalid_supplier_slug: '供货商标识仅允许小写字母、数字、连字符或下划线（2-64位）。',
  supplier_slug_already_exists: '该供货商标识已存在，请更换唯一标识。',
  invalid_supplier_category_subtype_pair: '供应商一级分类与子类型不匹配（LLM 对应模型，API/MCP 对应数据或工具）。',
  invalid_topup_quota: '请输入有效的新增额度或盘点余量数值。',
  invalid_alert_recipients: '请填写至少一个格式合法的告警收件邮箱。',
  probe_url_https_required: '探针地址须使用 HTTPS 协议。',
  probe_url_private_ip_blocked: '禁止探测内网保留或元数据地址。',
  operator_required: '需要平台管理员权限。',
};

function formatQuotaValue(val, unit) {
  if (val == null || Number.isNaN(Number(val))) return '待首次同步 / 校准';
  const num = Number(val);
  if (unit === 'CNY') return `¥${num.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (unit === 'USD') return `$${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `${Math.round(num).toLocaleString('zh-CN')} ${unit}`;
}

export function AdminSuppliersPage({ session, onNavigate }) {
  return <PlatformPage session={session} onNavigate={onNavigate} view={SuppliersAdminView} />;
}

function SuppliersAdminView({ session }) {
  const [dashboard, setDashboard] = useState(null);
  const [topups, setTopups] = useState([]);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncingId, setSyncingId] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Categorized filters
  const [categoryTab, setCategoryTab] = useState('all'); // 'all' | 'llm' | 'api_mcp' | 'data_api' | 'mcp_server'
  const [riskFilter, setRiskFilter] = useState('all'); // 'all' | 'alert' | 'p0' | 'unconfigured'
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState('risk');

  // Bottom ledger & alert tabs
  const [bottomTab, setBottomTab] = useState('ledger');
  const [ledgerCatFilter, setLedgerCatFilter] = useState('');

  // Modals
  const [topupModal, setTopupModal] = useState(null);
  const [configModal, setConfigModal] = useState(null);
  const [configSnapshots, setConfigSnapshots] = useState([]);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [mailModalOpen, setMailModalOpen] = useState(false);
  const [modalBusy, setModalBusy] = useState(false);

  // Topup form state
  const [topupForm, setTopupForm] = useState({
    actionType: 'topup',
    addedQuota: '',
    paidMajor: '',
    paymentMethod: '企业支付宝',
    externalRef: '',
    newExpiresAt: '',
    invoiceStatus: 'pending',
    note: '',
  });

  // Config form state
  const [configForm, setConfigForm] = useState({
    name: '',
    riskLevel: 'p1',
    collectorType: 'ledger_deduction',
    warnThreshold: '0',
    criticalThreshold: '0',
    warnRunwayDays: '5',
    criticalRunwayDays: '2',
    expiresAt: '',
    rechargeUrl: '',
    subjectNote: '',
    accessKeyId: '',
    accessKeySecret: '',
    apiKey: '',
    pat: '',
    probeUrl: '',
    balancePath: '',
    limitPath: '',
    usedPath: '',
    providerId: '',
  });

  // Add supplier form state
  const [addForm, setAddForm] = useState({
    templateId: 'mcp_http_probe',
    slug: '',
    name: '',
    category: 'api_mcp',
    subtype: 'mcp_server',
    gatewayScope: 'mcp_gateway',
    riskLevel: 'p1',
    quotaKind: 'unit_pack',
    unit: 'Credits',
    collectorType: 'custom_http_probe',
    initialBalance: '',
    warnThreshold: '1000',
    criticalThreshold: '300',
    rechargeUrl: '',
    subjectNote: '',
    probeUrl: '',
    balancePath: '',
    apiKey: '',
  });

  // Mail settings form state
  const [mailForm, setMailForm] = useState({
    enabled: true,
    recipients: 'ffdeml@gmail.com',
    driver: 'smtp',
    senderAddress: '',
    senderName: 'UniHub 供货商额度监控',
    smtpHost: '',
    smtpPort: '465',
    smtpUsername: '',
    secretValue: '',
    directMailAk: '',
    criticalRepeatMinutes: '120',
    warningRepeatMinutes: '1440',
  });

  async function loadAll(silent = false) {
    if (!silent) setLoading(true);
    setError('');
    try {
      const [dashRes, topupRes, eventRes] = await Promise.all([
        apiRequest('/api/admin/suppliers'),
        apiRequest(`/api/admin/suppliers/topups${ledgerCatFilter ? `?category=${encodeURIComponent(ledgerCatFilter)}` : ''}`),
        apiRequest('/api/admin/suppliers/alerts'),
      ]);
      setDashboard(dashRes.data);
      setTopups(topupRes.data?.topups ?? []);
      setEvents(eventRes.data?.events ?? []);
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || '读取供货商监控数据失败，请刷新重试。');
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, [ledgerCatFilter]);

  const suppliers = dashboard?.suppliers ?? [];
  const currency = dashboard?.currency || session.currency || 'CNY';

  const counts = useMemo(() => {
    const llm = suppliers.filter((s) => s.category === 'llm');
    const apiMcp = suppliers.filter((s) => s.category === 'api_mcp');
    const dataApi = apiMcp.filter((s) => s.subtype === 'data_api');
    const mcpServer = apiMcp.filter((s) => s.subtype === 'mcp_server');
    const alert = suppliers.filter((s) => ['critical', 'warning', 'sync_error'].includes(s.healthStatus));
    const p0 = suppliers.filter((s) => s.riskLevel === 'p0');
    const unconf = suppliers.filter((s) => s.healthStatus === 'unconfigured');
    return {
      all: suppliers.length,
      llm: llm.length,
      apiMcp: apiMcp.length,
      dataApi: dataApi.length,
      mcpServer: mcpServer.length,
      alert: alert.length,
      p0: p0.length,
      unconf: unconf.length,
    };
  }, [suppliers]);

  function filterAndSort(list) {
    const q = searchQuery.trim().toLowerCase();
    const filtered = list.filter((s) => {
      if (riskFilter === 'alert' && !['critical', 'warning', 'sync_error'].includes(s.healthStatus)) return false;
      if (riskFilter === 'p0' && s.riskLevel !== 'p0') return false;
      if (riskFilter === 'unconfigured' && s.healthStatus !== 'unconfigured') return false;
      if (q) {
        const ex = Array.isArray(s.collectorConfig?.exclusiveRoutes) ? s.collectorConfig.exclusiveRoutes : [];
        const sh = Array.isArray(s.collectorConfig?.sharedRoutes) ? s.collectorConfig.sharedRoutes : [];
        const hay = [s.name, s.slug, s.subjectNote, SUBTYPE_LABELS[s.subtype], ...ex, ...sh].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return filtered.sort((a, b) => {
      if (sortBy === 'burn') return (b.cost24hCurrency || 0) - (a.cost24hCurrency || 0);
      if (sortBy === 'name') return a.name.localeCompare(b.name, 'zh-CN');
      const ra = HEALTH_RANK[a.healthStatus] ?? 9;
      const rb = HEALTH_RANK[b.healthStatus] ?? 9;
      if (ra !== rb) return ra - rb;
      const da = a.estimatedRunwayDays ?? 99999;
      const db = b.estimatedRunwayDays ?? 99999;
      if (da !== db) return da - db;
      return a.riskLevel.localeCompare(b.riskLevel);
    });
  }

  const llmFiltered = useMemo(
    () => filterAndSort(suppliers.filter((s) => s.category === 'llm')),
    [suppliers, riskFilter, searchQuery, sortBy],
  );

  const apiMcpFiltered = useMemo(() => {
    const base = suppliers.filter((s) => {
      if (s.category !== 'api_mcp') return false;
      if (categoryTab === 'data_api') return s.subtype === 'data_api';
      if (categoryTab === 'mcp_server') return s.subtype === 'mcp_server';
      return true;
    });
    return filterAndSort(base);
  }, [suppliers, categoryTab, riskFilter, searchQuery, sortBy]);

  async function handleSyncAll() {
    setSyncingAll(true);
    setError('');
    setNotice('');
    try {
      const res = await apiRequest('/api/admin/suppliers/sync-all', {
        method: 'POST',
        csrf: session.csrf,
        body: { refreshGatewayBalances: true },
      });
      await loadAll(true);
      setNotice(`已完成全量巡检（同步 ${res.data?.syncedCount ?? 0} 家供货商，时间 ${formatDateTime(res.data?.checkedAt)}）。`);
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || '全量巡检执行失败，请稍后重试。');
    } finally {
      setSyncingAll(false);
    }
  }

  async function handleSyncOne(supplier) {
    setSyncingId(supplier.id);
    setError('');
    try {
      await apiRequest(`/api/admin/suppliers/${supplier.id}/sync`, {
        method: 'POST',
        csrf: session.csrf,
        body: {},
      });
      await loadAll(true);
      setNotice(`已同步「${supplier.name}」最新额度状态。`);
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || `同步「${supplier.name}」失败。`);
    } finally {
      setSyncingId('');
    }
  }

  function openTopup(supplier) {
    setTopupModal(supplier);
    setTopupForm({
      actionType: supplier.latestBalance == null ? 'calibrate' : 'topup',
      addedQuota: supplier.unit === '页' ? '20000' : supplier.unit === '次' ? '50000' : supplier.unit === 'Credits' ? '30000' : '3000',
      paidMajor: supplier.latestBalance == null ? '0' : '3000',
      paymentMethod: '企业支付宝',
      externalRef: '',
      newExpiresAt: supplier.expiresAt ? supplier.expiresAt.slice(0, 10) : '',
      invoiceStatus: 'pending',
      note: '',
    });
  }

  async function submitTopup(e) {
    e.preventDefault();
    if (!topupModal || modalBusy) return;
    setModalBusy(true);
    setError('');
    try {
      const paidMinor = Math.max(0, Math.round((Number(topupForm.paidMajor) || 0) * 100));
      await apiRequest(`/api/admin/suppliers/${topupModal.id}/topups`, {
        method: 'POST',
        csrf: session.csrf,
        body: {
          actionType: topupForm.actionType,
          addedQuota: Number(topupForm.addedQuota),
          paidAmountMinor: paidMinor,
          paidCurrency: currency,
          paymentMethod: topupForm.paymentMethod,
          externalRef: topupForm.externalRef,
          newExpiresAt: topupForm.newExpiresAt || null,
          invoiceStatus: paidMinor === 0 && topupForm.actionType === 'calibrate' ? 'na' : topupForm.invoiceStatus,
          note: topupForm.note,
        },
      });
      const targetName = topupModal.name;
      setTopupModal(null);
      await loadAll(true);
      setNotice(`已入账并更新「${targetName}」可用水位与预计可用天数。`);
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || '登记充值或校准余量失败，请检查输入。');
    } finally {
      setModalBusy(false);
    }
  }

  async function openConfig(supplier) {
    setConfigModal(supplier);
    setConfigSnapshots([]);
    setConfigForm({
      name: supplier.name,
      riskLevel: supplier.riskLevel,
      collectorType: supplier.collectorType,
      warnThreshold: String(supplier.warnThreshold ?? 0),
      criticalThreshold: String(supplier.criticalThreshold ?? 0),
      warnRunwayDays: String(supplier.warnRunwayDays ?? 5),
      criticalRunwayDays: String(supplier.criticalRunwayDays ?? 2),
      expiresAt: supplier.expiresAt ? supplier.expiresAt.slice(0, 10) : '',
      rechargeUrl: supplier.rechargeUrl || '',
      subjectNote: supplier.subjectNote || '',
      accessKeyId: '',
      accessKeySecret: '',
      apiKey: '',
      pat: '',
      probeUrl: supplier.collectorConfig?.url || '',
      balancePath: supplier.collectorConfig?.balancePath || '',
      limitPath: supplier.collectorConfig?.limitPath || '',
      usedPath: supplier.collectorConfig?.usedPath || '',
      providerId: supplier.collectorConfig?.providerId || '',
    });
    try {
      const res = await apiRequest(`/api/admin/suppliers/${supplier.id}/snapshots?days=14`);
      setConfigSnapshots(res.data?.snapshots ?? []);
    } catch {
      setConfigSnapshots([]);
    }
  }

  async function submitConfig(e) {
    e.preventDefault();
    if (!configModal || modalBusy) return;
    setModalBusy(true);
    setError('');
    try {
      const credentials = {};
      if (configForm.accessKeyId.trim() && configForm.accessKeySecret.trim()) {
        credentials.accessKeyId = configForm.accessKeyId.trim();
        credentials.accessKeySecret = configForm.accessKeySecret.trim();
      }
      if (configForm.apiKey.trim()) credentials.apiKey = configForm.apiKey.trim();
      if (configForm.pat.trim()) credentials.pat = configForm.pat.trim();

      const collectorConfig = { ...(configModal.collectorConfig ?? {}) };
      if (configForm.collectorType === 'custom_http_probe') {
        collectorConfig.url = configForm.probeUrl.trim();
        collectorConfig.balancePath = configForm.balancePath.trim();
        collectorConfig.limitPath = configForm.limitPath.trim();
        collectorConfig.usedPath = configForm.usedPath.trim();
      }
      if (configForm.collectorType === 'apirouter_admin' && configForm.providerId.trim()) {
        collectorConfig.providerId = configForm.providerId.trim();
      }

      await apiRequest(`/api/admin/suppliers/${configModal.id}`, {
        method: 'PATCH',
        csrf: session.csrf,
        body: {
          name: configForm.name,
          riskLevel: configForm.riskLevel,
          collectorType: configForm.collectorType,
          collectorConfig,
          warnThreshold: Number(configForm.warnThreshold) || 0,
          criticalThreshold: Number(configForm.criticalThreshold) || 0,
          warnRunwayDays: Number(configForm.warnRunwayDays) || 5,
          criticalRunwayDays: Number(configForm.criticalRunwayDays) || 2,
          expiresAt: configForm.expiresAt || null,
          rechargeUrl: configForm.rechargeUrl,
          subjectNote: configForm.subjectNote,
          ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
        },
      });
      if (Object.keys(credentials).length > 0) {
        await apiRequest(`/api/admin/suppliers/${configModal.id}/sync`, {
          method: 'POST',
          csrf: session.csrf,
          body: {},
        }).catch(() => {});
      }
      const targetName = configForm.name;
      setConfigModal(null);
      await loadAll(true);
      setNotice(`已保存「${targetName}」的采集配置与预警水位线。`);
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || '保存供货商配置失败。');
    } finally {
      setModalBusy(false);
    }
  }

  function handleTemplateChange(templateId) {
    const templates = dashboard?.templates ?? [];
    const found = templates.find((t) => t.templateId === templateId);
    if (!found) {
      setAddForm((prev) => ({ ...prev, templateId }));
      return;
    }
    setAddForm((prev) => ({
      ...prev,
      templateId,
      category: found.category,
      subtype: found.subtype,
      gatewayScope: found.gatewayScope,
      quotaKind: found.quotaKind,
      unit: found.unit,
      collectorType: found.collectorType,
      rechargeUrl: found.rechargeUrl || prev.rechargeUrl,
    }));
  }

  async function submitAddSupplier(e) {
    e.preventDefault();
    if (modalBusy) return;
    setModalBusy(true);
    setError('');
    try {
      const credentials = {};
      if (addForm.apiKey.trim()) credentials.apiKey = addForm.apiKey.trim();
      const collectorConfig = {};
      if (addForm.collectorType === 'custom_http_probe' && addForm.probeUrl.trim()) {
        collectorConfig.url = addForm.probeUrl.trim();
        collectorConfig.balancePath = addForm.balancePath.trim() || 'data.remaining';
      }
      await apiRequest('/api/admin/suppliers', {
        method: 'POST',
        csrf: session.csrf,
        body: {
          slug: addForm.slug,
          name: addForm.name,
          category: addForm.category,
          subtype: addForm.subtype,
          gatewayScope: addForm.gatewayScope,
          riskLevel: addForm.riskLevel,
          quotaKind: addForm.quotaKind,
          unit: addForm.unit,
          collectorType: addForm.collectorType,
          collectorConfig,
          initialBalance: addForm.initialBalance === '' ? null : Number(addForm.initialBalance),
          warnThreshold: Number(addForm.warnThreshold) || 0,
          criticalThreshold: Number(addForm.criticalThreshold) || 0,
          rechargeUrl: addForm.rechargeUrl,
          subjectNote: addForm.subjectNote,
          ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
        },
      });
      setAddModalOpen(false);
      await loadAll(true);
      setNotice(`已新增供货商「${addForm.name}」并归入对应分类分区。`);
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || '新增供货商失败，请检查标识与必填项。');
    } finally {
      setModalBusy(false);
    }
  }

  function openMailSettings() {
    const s = dashboard?.alertSettings;
    setMailForm({
      enabled: s ? s.enabled : true,
      recipients: s?.recipients || 'ffdeml@gmail.com',
      driver: s?.driver || 'smtp',
      senderAddress: s?.senderAddress || '',
      senderName: s?.senderName || 'UniHub 供货商额度监控',
      smtpHost: s?.driverConfig?.host || '',
      smtpPort: String(s?.driverConfig?.port || 465),
      smtpUsername: s?.driverConfig?.username || '',
      secretValue: '',
      directMailAk: s?.driverConfig?.accessKeyId || '',
      criticalRepeatMinutes: String(s?.criticalRepeatMinutes || 120),
      warningRepeatMinutes: String(s?.warningRepeatMinutes || 1440),
    });
    setMailModalOpen(true);
  }

  async function submitMailSettings(e) {
    e.preventDefault();
    if (modalBusy) return;
    setModalBusy(true);
    setError('');
    try {
      const driverConfig = {};
      const secret = {};
      if (mailForm.driver === 'smtp') {
        driverConfig.host = mailForm.smtpHost.trim();
        driverConfig.port = Number(mailForm.smtpPort) || 465;
        driverConfig.secure = Number(mailForm.smtpPort) === 465;
        driverConfig.username = mailForm.smtpUsername.trim();
        if (mailForm.secretValue.trim()) secret.password = mailForm.secretValue.trim();
      } else if (mailForm.driver === 'aliyun_directmail') {
        driverConfig.accessKeyId = mailForm.directMailAk.trim();
        if (mailForm.directMailAk.trim() && mailForm.secretValue.trim()) {
          secret.accessKeyId = mailForm.directMailAk.trim();
          secret.accessKeySecret = mailForm.secretValue.trim();
        }
      } else if (mailForm.driver === 'resend_api') {
        if (mailForm.secretValue.trim()) secret.apiKey = mailForm.secretValue.trim();
      }

      await apiRequest('/api/admin/suppliers/alert-settings', {
        method: 'PUT',
        csrf: session.csrf,
        body: {
          enabled: mailForm.enabled,
          recipients: mailForm.recipients,
          driver: mailForm.driver,
          senderAddress: mailForm.senderAddress,
          senderName: mailForm.senderName,
          driverConfig,
          criticalRepeatMinutes: Number(mailForm.criticalRepeatMinutes) || 120,
          warningRepeatMinutes: Number(mailForm.warningRepeatMinutes) || 1440,
          ...(Object.keys(secret).length > 0 ? { secret } : {}),
        },
      });
      setMailModalOpen(false);
      await loadAll(true);
      setNotice(`邮件预警设置已保存（告警收件人：${mailForm.recipients}）。`);
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || '保存邮件预警设置失败。');
    } finally {
      setModalBusy(false);
    }
  }

  async function handleSendTestMail() {
    if (modalBusy) return;
    setModalBusy(true);
    setError('');
    try {
      const res = await apiRequest('/api/admin/suppliers/alert-settings/test', {
        method: 'POST',
        csrf: session.csrf,
        body: {},
      });
      setNotice(`测试请求已处理：${res.data?.delivery?.detail || res.data?.subject}`);
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || '发送测试邮件失败，请检查发信参数。');
    } finally {
      setModalBusy(false);
    }
  }

  async function handleToggleInvoice(record) {
    const nextStatus = record.invoiceStatus === 'received' ? 'pending' : 'received';
    try {
      await apiRequest(`/api/admin/suppliers/topups/${record.id}`, {
        method: 'PATCH',
        csrf: session.csrf,
        body: { invoiceStatus: nextStatus },
      });
      await loadAll(true);
    } catch {
      setError('更新进项发票状态失败。');
    }
  }

  async function handleAckAlert(ev) {
    try {
      await apiRequest(`/api/admin/suppliers/alerts/${ev.id}/ack`, {
        method: 'POST',
        csrf: session.csrf,
        body: {},
      });
      await loadAll(true);
      setNotice(`已确认静默「${ev.supplierName}」的当前告警，24 小时内不再重复发信。`);
    } catch {
      setError('确认告警状态失败。');
    }
  }

  const summary = dashboard?.summary;
  const shortest = summary?.shortestRunway;
  const showLlmSection = categoryTab === 'all' || categoryTab === 'llm';
  const showApiMcpSection = ['all', 'api_mcp', 'data_api', 'mcp_server'].includes(categoryTab);

  return (
    <div className="admin-page ops-page sup-page">
      <Header
        title="供货商额度与充值"
        description={`当前部署区 ${session.region} / ${currency} · 分类监控 LLM 模型供应商与 API / MCP 供应商的官方余额水位、消耗速率及采购台账`}
      >
        <button type="button" className="admin-action" onClick={openMailSettings}>
          <Mail size={15} aria-hidden="true" />
          <span>邮件预警：{dashboard?.alertSettings?.recipients || 'ffdeml@gmail.com'}</span>
        </button>
        <button type="button" className="admin-action" disabled={syncingAll} onClick={handleSyncAll}>
          <RefreshCw size={15} aria-hidden="true" />
          <span>{syncingAll ? '正在巡检…' : '立即全量巡检'}</span>
        </button>
        <button type="button" className="admin-action primary" onClick={() => setAddModalOpen(true)}>
          <Plus size={15} aria-hidden="true" />
          <span>新增供货商账户</span>
        </button>
      </Header>

      {error && <p role="alert" className="ops-feedback warn">{error}</p>}
      {notice && <p role="status" className="ops-feedback">{notice}</p>}

      {/* 4 Categorized KPI Summary Cards */}
      <section className="sup-kpi-grid" aria-label="供货商分类核心指标">
        <div className="sup-kpi-card" data-cat="llm">
          <div className="sup-kpi-head">
            <span>LLM 模型供应商</span>
            <span className="sup-tag" data-kind="llm_model">{summary?.llm?.total ?? '—'} 家</span>
          </div>
          <div className="sup-kpi-val" data-tone={summary?.llm?.critical > 0 ? 'critical' : summary?.llm?.warning > 0 ? 'warning' : 'healthy'}>
            {summary ? `${summary.llm.healthy} 正常 · ${summary.llm.warning + summary.llm.critical} 待关注` : '读取中…'}
          </div>
          <div className="sup-kpi-sub">
            {summary ? `近 24h 模型算力采购实耗 ${formatMoney(Math.round((summary.llm.burn24hCurrency || 0) * 100), currency)}` : '推理 / 向量 / 生图 / 视频 / OCR'}
          </div>
        </div>

        <div className="sup-kpi-card" data-cat="api_mcp">
          <div className="sup-kpi-head">
            <span>API 与 MCP 供应商</span>
            <span className="sup-tag" data-kind="data_api">{summary?.apiMcp?.total ?? '—'} 家</span>
          </div>
          <div className="sup-kpi-val" data-tone={summary?.apiMcp?.critical > 0 ? 'critical' : summary?.apiMcp?.warning > 0 ? 'warning' : 'healthy'}>
            {summary ? `${summary.apiMcp.healthy} 正常 · ${summary.apiMcp.warning + summary.apiMcp.critical} 待关注` : '读取中…'}
          </div>
          <div className="sup-kpi-sub">
            {summary ? `近 24h 数据与 MCP 实耗 ${formatMoney(Math.round((summary.apiMcp.burn24hCurrency || 0) * 100), currency)}` : '第三方数据 API 与托管 MCP 服务'}
          </div>
        </div>

        <div className="sup-kpi-card">
          <div className="sup-kpi-head">
            <span>最短预计可用时长（木桶短板）</span>
          </div>
          <div className="sup-kpi-val" data-tone={shortest?.healthStatus === 'critical' ? 'critical' : shortest?.healthStatus === 'warning' ? 'warning' : undefined}>
            {shortest ? `${shortest.estimatedRunwayDays} 天` : '待采样'}
          </div>
          <div className="sup-kpi-sub" title={shortest ? shortest.name : ''}>
            {shortest
              ? `[${shortest.category === 'llm' ? 'LLM' : 'API/MCP'}] ${shortest.name}（余 ${formatQuotaValue(shortest.latestBalance, shortest.unit)}）`
              : '完成凭据配置或首次余额校准后自动计算'}
          </div>
        </div>

        <div className="sup-kpi-card">
          <div className="sup-kpi-head">
            <span>分类累计登记充值</span>
          </div>
          <div className="sup-kpi-val">
            {summary
              ? `${formatMoney(summary.topupPaidMinorByCategory.llm || 0, currency)} / ${formatMoney(summary.topupPaidMinorByCategory.api_mcp || 0, currency)}`
              : '读取中…'}
          </div>
          <div className="sup-kpi-sub">
            左：LLM 算力充值 · 右：API / MCP 采购充值
          </div>
        </div>
      </section>

      {/* Category Tabs & Risk Filter Bar */}
      <section className="sup-toolbar" aria-label="供货商分类筛选与排序">
        <div className="sup-toolbar-row">
          <div className="sup-cat-tabs" role="tablist" aria-label="按供应商类别切换">
            {[
              ['all', '全部分区视图', counts.all],
              ['llm', 'LLM 模型供应商', counts.llm],
              ['api_mcp', 'API / MCP 供应商', counts.apiMcp],
              ['data_api', '仅 API 数据', counts.dataApi],
              ['mcp_server', '仅 MCP 工具', counts.mcpServer],
            ].map(([id, label, count]) => (
              <button
                key={id}
                type="button"
                role="tab"
                data-cat={id}
                aria-selected={categoryTab === id}
                className="sup-cat-tab"
                onClick={() => setCategoryTab(id)}
              >
                <span>{label}</span>
                <span className="admin-count">{count}</span>
              </button>
            ))}
          </div>

          <div className="sup-controls">
            <input
              type="search"
              className="sup-search"
              aria-label="搜索供货商"
              placeholder="搜索供应商、模型、API 或 MCP…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <select
              className="sup-select"
              aria-label="排序方式"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
            >
              <option value="risk">区内排序：断服风险 &amp; 可用天数优先</option>
              <option value="burn">区内排序：近 24h 采购成本降序</option>
              <option value="name">区内排序：按供货商名称</option>
            </select>
          </div>
        </div>

        <div className="sup-pill-bar">
          <span>状态快筛：</span>
          {[
            ['all', '全部状态'],
            ['alert', `需关注预警 (${counts.alert})`],
            ['p0', `P0 独占必保 (${counts.p0})`],
            ['unconfigured', `待配凭据/首校 (${counts.unconf})`],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="sup-pill"
              aria-pressed={riskFilter === id}
              onClick={() => setRiskFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {loading && <p role="status" className="ops-state">正在读取供货商额度与分类账本…</p>}

      {/* Section 1: LLM Model Suppliers */}
      {!loading && showLlmSection && (
        <section className="sup-section" data-cat="llm" aria-label="LLM 模型供应商分区">
          <header className="sup-section-head">
            <div className="sup-section-title">
              <span className="sup-tag" data-kind="llm_model">第一分区 · LLM 模型供应商</span>
              <h2>大模型推理、向量重排、语音、生图视频与视觉文档解析（OCR）</h2>
              <span className="admin-count">{llmFiltered.length}</span>
            </div>
            <small>对接网关：LLMRouter &amp; wanliubilling 独立模型桥</small>
          </header>
          {llmFiltered.length === 0 ? (
            <p className="admin-empty">当前筛选条件下没有匹配的 LLM 模型供应商。</p>
          ) : (
            <div className="sup-grid">
              {llmFiltered.map((s) => (
                <SupplierCard
                  key={s.id}
                  supplier={s}
                  syncing={syncingId === s.id}
                  onSync={() => handleSyncOne(s)}
                  onOpenTopup={() => openTopup(s)}
                  onOpenConfig={() => openConfig(s)}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* Section 2: API & MCP Suppliers */}
      {!loading && showApiMcpSection && (
        <section className="sup-section" data-cat="api_mcp" aria-label="API 与 MCP 供应商分区">
          <header className="sup-section-head">
            <div className="sup-section-title">
              <span className="sup-tag" data-kind="data_api">第二分区 · API 与 MCP 供应商</span>
              <h2>第三方行业数据 API（APIRouter）与托管收费 MCP 工具服务</h2>
              <span className="admin-count">{apiMcpFiltered.length}</span>
            </div>
            <small>对接网关：APIRouter &amp; MCP 外部工具接入层</small>
          </header>
          {apiMcpFiltered.length === 0 ? (
            <p className="admin-empty">当前筛选条件下没有匹配的 API / MCP 供应商，可点击右上角「新增供货商账户」接入新的 API 或 MCP 服务商。</p>
          ) : (
            <div className="sup-grid">
              {apiMcpFiltered.map((s) => (
                <SupplierCard
                  key={s.id}
                  supplier={s}
                  syncing={syncingId === s.id}
                  onSync={() => handleSyncOne(s)}
                  onOpenTopup={() => openTopup(s)}
                  onOpenConfig={() => openConfig(s)}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* Bottom Panel: Categorized Topup Ledger & Email Alert History */}
      <Panel
        title={bottomTab === 'ledger' ? '供货商充值与采购台账' : '邮件预警与渠道熔断记录'}
        note={bottomTab === 'ledger'
          ? '支持按 LLM 供应商与 API / MCP 供应商分账核对采购支出及进项发票状态'
          : `所有 P0 紧急、P1 预警与恢复回执默认投递至 ${dashboard?.alertSettings?.recipients || 'ffdeml@gmail.com'}`}
        action={
          <div className="ops-actions">
            <div className="admin-segments" role="tablist">
              <label>
                <input type="radio" name="sup-bottom-tab" checked={bottomTab === 'ledger'} onChange={() => setBottomTab('ledger')} />
                <span>充值与采购台账 <small className="admin-count">{topups.length}</small></span>
              </label>
              <label>
                <input type="radio" name="sup-bottom-tab" checked={bottomTab === 'events'} onChange={() => setBottomTab('events')} />
                <span>邮件预警记录 <small className="admin-count">{events.length}</small></span>
              </label>
            </div>
            {bottomTab === 'ledger' && (
              <select
                className="sup-select"
                aria-label="台账供应商分类筛选"
                value={ledgerCatFilter}
                onChange={(e) => setLedgerCatFilter(e.target.value)}
              >
                <option value="">全部分类台账</option>
                <option value="llm">仅 LLM 模型供应商</option>
                <option value="api_mcp">仅 API / MCP 供应商</option>
              </select>
            )}
          </div>
        }
      >
        {bottomTab === 'ledger' ? (
          topups.length === 0 ? (
            <p className="ops-state">暂无供货商充值或校准记录。在任一供货商卡片点击「登记充值 / 校准」即可记入台账。</p>
          ) : (
            <div className="sup-table-wrap">
              <table className="sup-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>类别</th>
                    <th>供货商账户</th>
                    <th>登记类型</th>
                    <th>实付现金</th>
                    <th>入账 / 校准额度</th>
                    <th>操作后余量</th>
                    <th>付款方式 &amp; 单号</th>
                    <th>进项发票</th>
                  </tr>
                </thead>
                <tbody>
                  {topups.map((r) => (
                    <tr key={r.id}>
                      <td>{formatDateTime(r.createdAt)}</td>
                      <td>
                        <span className="sup-tag" data-kind={r.subtype}>
                          {SUBTYPE_LABELS[r.subtype] || '供应商'}
                        </span>
                      </td>
                      <td><strong>{r.supplierName}</strong></td>
                      <td>{r.actionType === 'calibrate' ? '盘点校准锚点' : r.actionType === 'pack_purchase' ? '增购资源包' : '账户充值'}</td>
                      <td><strong>{formatMoney(r.paidAmountMinor, r.paidCurrency)}</strong></td>
                      <td>{r.actionType === 'calibrate' ? '校准为 ' : '+ '}{formatQuotaValue(r.addedQuota, r.unit)}</td>
                      <td>{formatQuotaValue(r.balanceAfter, r.unit)}</td>
                      <td>{[r.paymentMethod, r.externalRef].filter(Boolean).join(' · ') || '—'}</td>
                      <td>
                        {r.invoiceStatus === 'na' ? (
                          <span className="sup-tag" data-tone="muted">无需开票</span>
                        ) : (
                          <button
                            type="button"
                            className="admin-action sup-btn-sm"
                            onClick={() => handleToggleInvoice(r)}
                          >
                            {r.invoiceStatus === 'received' ? '已收票 ✓' : '待收票（点击标记）'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : events.length === 0 ? (
          <p className="ops-state">暂无触发的预警或熔断事件。</p>
        ) : (
          <div className="sup-table-wrap">
            <table className="sup-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>级别</th>
                  <th>类别</th>
                  <th>供货商</th>
                  <th>预警原因</th>
                  <th>邮件投递回执</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => (
                  <tr key={ev.id}>
                    <td>{formatDateTime(ev.createdAt)}</td>
                    <td>
                      <span className="sup-tag" data-health={ev.level === 'recovered' ? 'healthy' : ev.level}>
                        {ev.level === 'critical' ? 'P0 紧急' : ev.level === 'warning' ? 'P1 预警' : ev.level === 'recovered' ? '已恢复' : '巡检异常'}
                      </span>
                    </td>
                    <td><span className="sup-tag" data-kind={ev.subtype}>{SUBTYPE_LABELS[ev.subtype]}</span></td>
                    <td><strong>{ev.supplierName}</strong></td>
                    <td>{ev.reason}</td>
                    <td>{ev.deliveryDetail || ev.deliveryStatus}</td>
                    <td>
                      {ev.status === 'active' ? (
                        <button type="button" className="admin-action sup-btn-sm" onClick={() => handleAckAlert(ev)}>
                          确认静默 (Ack)
                        </button>
                      ) : (
                        <span className="sup-tag" data-tone="muted">{ev.status === 'acked' ? '已确认静默' : '已闭环'}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {/* Modal 1: Record Topup / Calibrate */}
      {topupModal && (
        <div className="sup-modal-backdrop" role="dialog" aria-modal="true" aria-label="登记供货商充值或校准">
          <form className="sup-modal" onSubmit={submitTopup}>
            <div className="sup-modal-head">
              <div>
                <h3>登记充值 / 校准余量 · {topupModal.name}</h3>
                <p>[{SUBTYPE_LABELS[topupModal.subtype]}] 当前余量：{formatQuotaValue(topupModal.latestBalance, topupModal.unit)}</p>
              </div>
              <button type="button" className="admin-action quiet sup-btn-sm" onClick={() => setTopupModal(null)} aria-label="关闭弹窗"><X size={16} /></button>
            </div>
            <div className="sup-form-grid">
              <label className="admin-field">
                <span>登记类型</span>
                <select
                  className="sup-select"
                  value={topupForm.actionType}
                  onChange={(e) => setTopupForm({ ...topupForm, actionType: e.target.value })}
                >
                  <option value="topup">账户充值（在现有余量上累加）</option>
                  <option value="pack_purchase">购买资源包 / 续订配额（累加）</option>
                  <option value="calibrate">盘点校准当前实际余量（重置锚点）</option>
                </select>
              </label>
              <label className="admin-field">
                <span>{topupForm.actionType === 'calibrate' ? `校准后实际可用余量 (${topupModal.unit})` : `本次新增额度 (${topupModal.unit})`}</span>
                <input
                  type="number"
                  step="0.0001"
                  required
                  value={topupForm.addedQuota}
                  onChange={(e) => setTopupForm({ ...topupForm, addedQuota: e.target.value })}
                />
              </label>
              <label className="admin-field">
                <span>本次实付现金（{currency} 元）</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={topupForm.paidMajor}
                  onChange={(e) => setTopupForm({ ...topupForm, paidMajor: e.target.value })}
                />
              </label>
              <label className="admin-field">
                <span>付款方式</span>
                <input
                  type="text"
                  value={topupForm.paymentMethod}
                  onChange={(e) => setTopupForm({ ...topupForm, paymentMethod: e.target.value })}
                />
              </label>
              <label className="admin-field">
                <span>资源包 / 套餐新到期日（可选）</span>
                <input
                  type="date"
                  value={topupForm.newExpiresAt}
                  onChange={(e) => setTopupForm({ ...topupForm, newExpiresAt: e.target.value })}
                />
              </label>
              <label className="admin-field">
                <span>外部充值单号 / 合同号（可选）</span>
                <input
                  type="text"
                  placeholder="如云厂商订单流水号"
                  value={topupForm.externalRef}
                  onChange={(e) => setTopupForm({ ...topupForm, externalRef: e.target.value })}
                />
              </label>
            </div>
            <div className="sup-modal-foot">
              <button type="button" className="admin-action" onClick={() => setTopupModal(null)}>取消</button>
              <button type="submit" className="admin-action primary" disabled={modalBusy}>
                {modalBusy ? '正在入账…' : '确认入账并重算水位'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 2: Config Credentials, Thresholds & Trend */}
      {configModal && (
        <div className="sup-modal-backdrop" role="dialog" aria-modal="true" aria-label="供货商采集配置与趋势">
          <form className="sup-modal" onSubmit={submitConfig}>
            <div className="sup-modal-head">
              <div>
                <h3>{configModal.name} · 高稳采集配置与水位趋势</h3>
                <p>[{SUBTYPE_LABELS[configModal.subtype]}] 标识：<code>{configModal.slug}</code> · {configModal.credentialsHint || '尚未挂载外部密钥'}</p>
              </div>
              <button type="button" className="admin-action quiet sup-btn-sm" onClick={() => setConfigModal(null)} aria-label="关闭弹窗"><X size={16} /></button>
            </div>

            <SnapshotTrendChart snapshots={configSnapshots} unit={configModal.unit} />

            <div className="sup-form-grid">
              <label className="admin-field">
                <span>供货商显示名称</span>
                <input type="text" required value={configForm.name} onChange={(e) => setConfigForm({ ...configForm, name: e.target.value })} />
              </label>
              <label className="admin-field">
                <span>断服风险等级</span>
                <select className="sup-select" value={configForm.riskLevel} onChange={(e) => setConfigForm({ ...configForm, riskLevel: e.target.value })}>
                  <option value="p0">P0 独占必保（欠费即断服）</option>
                  <option value="p1">P1 主力通道（有互备）</option>
                  <option value="p2">P2 备援补充</option>
                </select>
              </label>
              <label className="admin-field">
                <span>高稳额度采集方式</span>
                <select className="sup-select" value={configForm.collectorType} onChange={(e) => setConfigForm({ ...configForm, collectorType: e.target.value })}>
                  {Object.entries(COLLECTOR_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>{label}</option>
                  ))}
                </select>
              </label>
              <label className="admin-field">
                <span>套餐 / 资源包到期日（可选）</span>
                <input type="date" value={configForm.expiresAt} onChange={(e) => setConfigForm({ ...configForm, expiresAt: e.target.value })} />
              </label>

              {['aliyun_bss', 'volcengine_billing', 'tencent_billing', 'baidu_bce_billing'].includes(configForm.collectorType) && (
                <>
                  <label className="admin-field">
                    <span>只读财务 AccessKeyId / SecretId（留空保持原值）</span>
                    <input type="text" placeholder={configModal.credentialsHint || '如 LTAI5t...'} value={configForm.accessKeyId} onChange={(e) => setConfigForm({ ...configForm, accessKeyId: e.target.value })} />
                  </label>
                  <label className="admin-field">
                    <span>只读财务 AccessKeySecret / SecretKey</span>
                    <input type="password" placeholder="AES-256-GCM 加密存储" value={configForm.accessKeySecret} onChange={(e) => setConfigForm({ ...configForm, accessKeySecret: e.target.value })} />
                  </label>
                </>
              )}

              {['deepseek_official', 'moonshot_official', 'openrouter_official', 'custom_http_probe'].includes(configForm.collectorType) && (
                <label className="admin-field">
                  <span>官方余额查询 API Key / Token（留空保持原值）</span>
                  <input type="password" placeholder={configModal.credentialsHint || 'Bearer API Key'} value={configForm.apiKey} onChange={(e) => setConfigForm({ ...configForm, apiKey: e.target.value })} />
                </label>
              )}

              {configForm.collectorType === 'llmrouter_pat' && (
                <label className="admin-field">
                  <span>LLMRouter 只读运维 PAT（留空复用全局配置）</span>
                  <input type="password" placeholder="channel:read 权限令牌" value={configForm.pat} onChange={(e) => setConfigForm({ ...configForm, pat: e.target.value })} />
                </label>
              )}

              {configForm.collectorType === 'custom_http_probe' && (
                <>
                  <label className="admin-field">
                    <span>余额探测 HTTPS URL</span>
                    <input type="url" placeholder="https://api.vendor.com/v1/usage" value={configForm.probeUrl} onChange={(e) => setConfigForm({ ...configForm, probeUrl: e.target.value })} />
                  </label>
                  <label className="admin-field">
                    <span>剩余额度 JSON 路径（如 data.remaining）</span>
                    <input type="text" placeholder="或填下方总额/已用路径" value={configForm.balancePath} onChange={(e) => setConfigForm({ ...configForm, balancePath: e.target.value })} />
                  </label>
                </>
              )}

              <label className="admin-field">
                <span>P1 预警水位线（{configModal.unit}）</span>
                <input type="number" step="0.01" min="0" value={configForm.warnThreshold} onChange={(e) => setConfigForm({ ...configForm, warnThreshold: e.target.value })} />
              </label>
              <label className="admin-field">
                <span>P0 紧急水位线（{configModal.unit}）</span>
                <input type="number" step="0.01" min="0" value={configForm.criticalThreshold} onChange={(e) => setConfigForm({ ...configForm, criticalThreshold: e.target.value })} />
              </label>
              <label className="admin-field">
                <span>P1 预警可用天数 / P0 紧急天数</span>
                <div className="ops-actions">
                  <input type="number" min="1" value={configForm.warnRunwayDays} onChange={(e) => setConfigForm({ ...configForm, warnRunwayDays: e.target.value })} aria-label="预警天数" />
                  <input type="number" min="1" value={configForm.criticalRunwayDays} onChange={(e) => setConfigForm({ ...configForm, criticalRunwayDays: e.target.value })} aria-label="紧急天数" />
                </div>
              </label>
              <label className="admin-field">
                <span>官方财务充值直达 URL</span>
                <input type="url" value={configForm.rechargeUrl} onChange={(e) => setConfigForm({ ...configForm, rechargeUrl: e.target.value })} />
              </label>
            </div>
            <label className="admin-field">
              <span>开户主体与登录账号备注</span>
              <input type="text" value={configForm.subjectNote} onChange={(e) => setConfigForm({ ...configForm, subjectNote: e.target.value })} />
            </label>

            <div className="sup-modal-foot">
              <button type="button" className="admin-action" onClick={() => setConfigModal(null)}>关闭</button>
              <button type="submit" className="admin-action primary" disabled={modalBusy}>
                {modalBusy ? '正在保存…' : '保存配置'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 3: Add New Supplier */}
      {addModalOpen && (
        <div className="sup-modal-backdrop" role="dialog" aria-modal="true" aria-label="新增上游供货商账户">
          <form className="sup-modal" onSubmit={submitAddSupplier}>
            <div className="sup-modal-head">
              <div>
                <h3>新增上游供货商资金账户</h3>
                <p>显式归类至「LLM 模型供应商」或「API / MCP 供应商」独立分区。</p>
              </div>
              <button type="button" className="admin-action quiet sup-btn-sm" onClick={() => setAddModalOpen(false)} aria-label="关闭弹窗"><X size={16} /></button>
            </div>
            <label className="admin-field">
              <span>快速套用分类接入模板</span>
              <select className="sup-select" value={addForm.templateId} onChange={(e) => handleTemplateChange(e.target.value)}>
                {(dashboard?.templates ?? []).map((t) => (
                  <option key={t.templateId} value={t.templateId}>{t.label}</option>
                ))}
              </select>
            </label>
            <div className="sup-form-grid">
              <label className="admin-field">
                <span>唯一标识 Slug（英文小写/连字符）</span>
                <input type="text" required placeholder="如 tavily-search-mcp" value={addForm.slug} onChange={(e) => setAddForm({ ...addForm, slug: e.target.value })} />
              </label>
              <label className="admin-field">
                <span>供货商名称</span>
                <input type="text" required placeholder="如 Tavily 联网搜索 MCP" value={addForm.name} onChange={(e) => setAddForm({ ...addForm, name: e.target.value })} />
              </label>
              <label className="admin-field">
                <span>供应商分类与子类型</span>
                <select
                  className="sup-select"
                  value={`${addForm.category}:${addForm.subtype}`}
                  onChange={(e) => {
                    const [cat, sub] = e.target.value.split(':');
                    setAddForm({
                      ...addForm,
                      category: cat,
                      subtype: sub,
                      gatewayScope: cat === 'llm' ? 'llmrouter' : sub === 'mcp_server' ? 'mcp_gateway' : 'apirouter',
                    });
                  }}
                >
                  <option value="llm:llm_model">[第一分区] LLM 模型供应商</option>
                  <option value="api_mcp:data_api">[第二分区] API 数据供应商</option>
                  <option value="api_mcp:mcp_server">[第二分区] MCP 工具供应商</option>
                </select>
              </label>
              <label className="admin-field">
                <span>计量单位（如 CNY / USD / 次 / 页 / Credits）</span>
                <input type="text" required value={addForm.unit} onChange={(e) => setAddForm({ ...addForm, unit: e.target.value })} />
              </label>
              <label className="admin-field">
                <span>初始可用额度（可选）</span>
                <input type="number" step="0.01" placeholder="如 10000" value={addForm.initialBalance} onChange={(e) => setAddForm({ ...addForm, initialBalance: e.target.value })} />
              </label>
              <label className="admin-field">
                <span>P1 预警阈值 / P0 紧急阈值</span>
                <div className="ops-actions">
                  <input type="number" min="0" value={addForm.warnThreshold} onChange={(e) => setAddForm({ ...addForm, warnThreshold: e.target.value })} aria-label="P1预警线" />
                  <input type="number" min="0" value={addForm.criticalThreshold} onChange={(e) => setAddForm({ ...addForm, criticalThreshold: e.target.value })} aria-label="P0紧急线" />
                </div>
              </label>
              {addForm.collectorType === 'custom_http_probe' && (
                <>
                  <label className="admin-field">
                    <span>探针 HTTPS URL（可选）</span>
                    <input type="url" placeholder="https://api.vendor.com/usage" value={addForm.probeUrl} onChange={(e) => setAddForm({ ...addForm, probeUrl: e.target.value })} />
                  </label>
                  <label className="admin-field">
                    <span>余量 JSON 路径</span>
                    <input type="text" placeholder="data.remaining" value={addForm.balancePath} onChange={(e) => setAddForm({ ...addForm, balancePath: e.target.value })} />
                  </label>
                </>
              )}
              <label className="admin-field">
                <span>官方充值直达 URL</span>
                <input type="url" value={addForm.rechargeUrl} onChange={(e) => setAddForm({ ...addForm, rechargeUrl: e.target.value })} />
              </label>
              <label className="admin-field">
                <span>开户主体备注</span>
                <input type="text" value={addForm.subjectNote} onChange={(e) => setAddForm({ ...addForm, subjectNote: e.target.value })} />
              </label>
            </div>
            <div className="sup-modal-foot">
              <button type="button" className="admin-action" onClick={() => setAddModalOpen(false)}>取消</button>
              <button type="submit" className="admin-action primary" disabled={modalBusy}>
                {modalBusy ? '正在创建…' : '创建并纳入监控'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 4: Email Alert Settings (default ffdeml@gmail.com) */}
      {mailModalOpen && (
        <div className="sup-modal-backdrop" role="dialog" aria-modal="true" aria-label="邮件预警设置">
          <form className="sup-modal" onSubmit={submitMailSettings}>
            <div className="sup-modal-head">
              <div>
                <h3>供货商邮件预警通道设置</h3>
                <p>默认收件人已设为 <code>ffdeml@gmail.com</code>；邮件标题自动区分 [LLM 供应商]、[API 供应商] 与 [MCP 供应商]。</p>
              </div>
              <button type="button" className="admin-action quiet sup-btn-sm" onClick={() => setMailModalOpen(false)} aria-label="关闭弹窗"><X size={16} /></button>
            </div>
            <div className="sup-form-grid">
              <label className="admin-field">
                <span>告警接收邮箱（可填多个，逗号分隔）</span>
                <input type="text" required value={mailForm.recipients} onChange={(e) => setMailForm({ ...mailForm, recipients: e.target.value })} />
              </label>
              <label className="admin-field">
                <span>发信驱动方式</span>
                <select className="sup-select" value={mailForm.driver} onChange={(e) => setMailForm({ ...mailForm, driver: e.target.value })}>
                  <option value="smtp">标准 SMTP over TLS / STARTTLS</option>
                  <option value="aliyun_directmail">阿里云邮件推送 DirectMail HTTPS API</option>
                  <option value="resend_api">Resend HTTPS Email API</option>
                </select>
              </label>
              <label className="admin-field">
                <span>发件人邮箱地址（From）</span>
                <input type="email" placeholder="noreply@quukk.com" value={mailForm.senderAddress} onChange={(e) => setMailForm({ ...mailForm, senderAddress: e.target.value })} />
              </label>
              <label className="admin-field">
                <span>发件人显示名称</span>
                <input type="text" value={mailForm.senderName} onChange={(e) => setMailForm({ ...mailForm, senderName: e.target.value })} />
              </label>

              {mailForm.driver === 'smtp' && (
                <>
                  <label className="admin-field">
                    <span>SMTP 服务器主机 &amp; 端口</span>
                    <div className="ops-actions">
                      <input type="text" placeholder="smtp.qiye.aliyun.com" value={mailForm.smtpHost} onChange={(e) => setMailForm({ ...mailForm, smtpHost: e.target.value })} />
                      <input type="number" value={mailForm.smtpPort} onChange={(e) => setMailForm({ ...mailForm, smtpPort: e.target.value })} aria-label="SMTP端口" />
                    </div>
                  </label>
                  <label className="admin-field">
                    <span>SMTP 登录账号</span>
                    <input type="text" value={mailForm.smtpUsername} onChange={(e) => setMailForm({ ...mailForm, smtpUsername: e.target.value })} />
                  </label>
                </>
              )}

              {mailForm.driver === 'aliyun_directmail' && (
                <label className="admin-field">
                  <span>阿里云 DirectMail AccessKeyId</span>
                  <input type="text" value={mailForm.directMailAk} onChange={(e) => setMailForm({ ...mailForm, directMailAk: e.target.value })} />
                </label>
              )}

              <label className="admin-field">
                <span>发信密码 / 密钥（加密保存，留空保持原值）</span>
                <input type="password" placeholder={dashboard?.alertSettings?.secretHint || 'SMTP 密码或 API Secret'} value={mailForm.secretValue} onChange={(e) => setMailForm({ ...mailForm, secretValue: e.target.value })} />
              </label>

              <label className="admin-field">
                <span>P0 紧急重发间隔 / P1 预警间隔（分钟）</span>
                <div className="ops-actions">
                  <input type="number" min="15" value={mailForm.criticalRepeatMinutes} onChange={(e) => setMailForm({ ...mailForm, criticalRepeatMinutes: e.target.value })} aria-label="P0重发分钟" />
                  <input type="number" min="60" value={mailForm.warningRepeatMinutes} onChange={(e) => setMailForm({ ...mailForm, warningRepeatMinutes: e.target.value })} aria-label="P1重发分钟" />
                </div>
              </label>
            </div>
            <div className="sup-modal-foot">
              <button type="button" className="admin-action" disabled={modalBusy} onClick={handleSendTestMail}>发送测试邮件</button>
              <button type="button" className="admin-action" onClick={() => setMailModalOpen(false)}>取消</button>
              <button type="submit" className="admin-action primary" disabled={modalBusy}>保存邮件预警设置</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function SupplierCard({ supplier, syncing, onSync, onOpenTopup, onOpenConfig }) {
  const exclusiveRoutes = Array.isArray(supplier.collectorConfig?.exclusiveRoutes)
    ? supplier.collectorConfig.exclusiveRoutes
    : [];
  const sharedRoutes = Array.isArray(supplier.collectorConfig?.sharedRoutes)
    ? supplier.collectorConfig.sharedRoutes
    : [];
  const safeCap = Math.max((supplier.warnThreshold || 1) * 3, supplier.latestBalance || 0, 1);
  const progressVal = supplier.latestBalance == null
    ? 0
    : Math.max(4, Math.min(100, Math.round((supplier.latestBalance / safeCap) * 100)));

  return (
    <article className="sup-card" data-health={supplier.healthStatus}>
      <div>
        <div className="sup-card-top">
          <div>
            <div className="sup-badges">
              <span className="sup-tag" data-kind={supplier.subtype}>{SUBTYPE_LABELS[supplier.subtype]}</span>
              <span className="sup-tag" data-risk={supplier.riskLevel}>{RISK_LABELS[supplier.riskLevel]}</span>
            </div>
            <h3 className="sup-card-name">{supplier.name}</h3>
            <div className="sup-meta-line">
              接入：{COLLECTOR_LABELS[supplier.collectorType] || supplier.collectorType}
              {supplier.credentialsHint ? ` · ${supplier.credentialsHint}` : ''}
            </div>
          </div>
          <span className="sup-tag" data-health={supplier.healthStatus}>
            {HEALTH_LABELS[supplier.healthStatus] || supplier.healthStatus}
          </span>
        </div>

        {supplier.lastSyncError && (
          <div className="sup-error-line" role="alert">最近同步异常：{supplier.lastSyncError}</div>
        )}

        <div className="sup-meter-box">
          <div className="sup-meter-main">
            <div>
              <small>{supplier.quotaKind === 'unit_pack' ? '当前剩余可用配额' : '当前可用余额'}</small>
              <div className="sup-meter-num">{formatQuotaValue(supplier.latestBalance, supplier.unit)}</div>
            </div>
            <div>
              <small>{supplier.quotaKind === 'subscription_plan' && supplier.daysToExpiry != null ? '距离套餐续费' : '按消耗速率预计可用'}</small>
              <div className="sup-runway-num" data-health={supplier.healthStatus}>
                {supplier.quotaKind === 'subscription_plan' && supplier.daysToExpiry != null
                  ? `${supplier.daysToExpiry} 天`
                  : supplier.estimatedRunwayDays != null
                    ? `约 ${supplier.estimatedRunwayDays} 天`
                    : supplier.latestBalance != null
                      ? '充足（近期零消耗）'
                      : '待首次取数'}
              </div>
            </div>
          </div>

          <progress className="sup-progress" max="100" value={progressVal} data-health={supplier.healthStatus} />

          <div className="sup-meter-stats">
            <span>24h 实耗：<b>{formatQuotaValue(supplier.burn24h, supplier.unit)}</b></span>
            <span>7d 日均：<b>{formatQuotaValue(supplier.burn7dAvg, supplier.unit)}</b></span>
            <span>预警线：<b>&lt; {formatQuotaValue(supplier.warnThreshold, supplier.unit)}</b></span>
          </div>
        </div>

        {(exclusiveRoutes.length > 0 || sharedRoutes.length > 0) && (
          <div className="sup-routes-list">
            {exclusiveRoutes.length > 0 && (
              <div className="sup-route-row">
                <small>独占能力：</small>
                {exclusiveRoutes.map((r) => (
                  <span key={r} className="sup-route-chip" data-exclusive="true">★ {r}</span>
                ))}
              </div>
            )}
            {sharedRoutes.length > 0 && (
              <div className="sup-route-row">
                <small>互备路由：</small>
                {sharedRoutes.map((r) => (
                  <span key={r} className="sup-route-chip">{r}</span>
                ))}
              </div>
            )}
          </div>
        )}

        {supplier.channels.length > 0 && (
          <div className="sup-channels">
            {supplier.channels.map((ch) => (
              <div key={ch.id || ch.name} className="sup-ch-row">
                <span className="sup-ch-name">
                  <span className="sup-dot" data-status={ch.status} />
                  <span>{ch.name}</span>
                </span>
                <small>{ch.note}</small>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="sup-card-foot">
        <span className="sup-foot-note" title={supplier.subjectNote}>
          {supplier.lastSyncedAt ? `同步于 ${formatDateTime(supplier.lastSyncedAt)}` : supplier.subjectNote}
        </span>
        <div className="ops-actions">
          <button type="button" className="admin-action sup-btn-sm" disabled={syncing} onClick={onSync}>
            {syncing ? '同步中…' : '刷新'}
          </button>
          <button type="button" className="admin-action sup-btn-sm" onClick={onOpenConfig}>
            配置与趋势
          </button>
          {supplier.rechargeUrl && (
            <a href={supplier.rechargeUrl} target="_blank" rel="noopener noreferrer" className="admin-action sup-btn-sm">
              官方充值 ↗
            </a>
          )}
          <button type="button" className="admin-action primary sup-btn-sm" onClick={onOpenTopup}>
            登记充值 / 校准
          </button>
        </div>
      </div>
    </article>
  );
}

function SnapshotTrendChart({ snapshots, unit }) {
  if (!snapshots || snapshots.length === 0) {
    return <p className="ops-state">暂无历史水位采样点，执行巡检或登记充值后将自动绘制剩余额度变化曲线。</p>;
  }
  const recent = snapshots.slice(-7);
  const maxVal = Math.max(...recent.map((s) => Number(s.balance) || 0), 1);
  const points = recent.map((s, idx) => {
    const x = recent.length === 1 ? 260 : 40 + idx * Math.floor(450 / (recent.length - 1));
    const y = 105 - Math.round(((Number(s.balance) || 0) / maxVal) * 76);
    const label = s.sampledAt ? s.sampledAt.slice(5, 10) : '';
    return { x, y, val: Number(s.balance) || 0, label };
  });
  const polyline = points.map((p) => `${p.x},${p.y}`).join(' ');

  return (
    <div className="sup-chart-box">
      <small>近期剩余额度水位趋势（单位：{unit}）</small>
      <svg viewBox="0 0 530 135" className="sup-chart-svg" role="img" aria-label="供货商剩余额度变化趋势图">
        <line x1="28" y1="108" x2="505" y2="108" className="sup-chart-axis" />
        {points.length > 1 && <polyline points={polyline} className="sup-chart-line" />}
        {points.map((p, idx) => (
          <g key={`${p.label}-${idx}`}>
            <circle cx={p.x} cy={p.y} r="3.5" className="sup-chart-dot" />
            <text x={p.x} y={Math.max(14, p.y - 8)} textAnchor="middle" className="sup-chart-val">
              {Math.round(p.val).toLocaleString('zh-CN')}
            </text>
            <text x={p.x} y="126" textAnchor="middle" className="sup-chart-date">{p.label}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}
