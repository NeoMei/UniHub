import React, { useEffect, useMemo, useState } from 'react';
import { Mail, Plus, RefreshCw, X, Zap } from 'lucide-react';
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
  supplier_has_paid_records: '该供货商已有实付充值财务记录，为保护采购与发票台账不可直接删除，可取消勾选「启用该供货商监控」将其停用。',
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
  const [supplyDemand, setSupplyDemand] = useState(null);
  const [topups, setTopups] = useState([]);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [syncingAll, setSyncingAll] = useState(false);
  const [calibratingAll, setCalibratingAll] = useState(false);
  const [syncingId, setSyncingId] = useState('');
  const [calibratingId, setCalibratingId] = useState('');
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
  const [confirmDeleteId, setConfirmDeleteId] = useState('');
  const [configForm, setConfigForm] = useState({
    name: '',
    enabled: true,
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
      const [dashRes, sdRes, topupRes, eventRes] = await Promise.all([
        apiRequest('/api/admin/suppliers'),
        apiRequest('/api/admin/suppliers/supply-demand?days=14').catch(() => ({ data: null })),
        apiRequest(`/api/admin/suppliers/topups${ledgerCatFilter ? `?category=${encodeURIComponent(ledgerCatFilter)}` : ''}`),
        apiRequest('/api/admin/suppliers/alerts'),
      ]);
      setDashboard(dashRes.data);
      if (sdRes?.data) setSupplyDemand(sdRes.data);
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

  async function handleAutoCalibrateAll() {
    setCalibratingAll(true);
    setError('');
    setNotice('');
    try {
      const res = await apiRequest('/api/admin/suppliers/auto-calibrate', {
        method: 'POST',
        csrf: session.csrf,
        body: {},
      });
      await loadAll(true);
      const rep = res.data?.calibrationReport ?? {};
      const calList = rep.calibrated ?? [];
      const needList = rep.needsCredentials ?? [];
      const manualList = rep.manualOnly ?? [];
      const failList = rep.failed ?? [];
      const calPreview = calList
        .slice(0, 3)
        .map((c) => `${c.name} ${formatQuotaValue(c.latestBalance, c.unit)}`)
        .join('、');
      const parts = [
        calList.length > 0
          ? `已从上游接口自动校准 ${calList.length} 家（${calPreview}${calList.length > 3 ? ' 等' : ''}）`
          : '当前暂无已就绪的余额查询接口返回新余量',
      ];
      if (needList.length > 0) parts.push(`${needList.length} 家配一次只读密钥后即可自动校准`);
      if (manualList.length > 0) parts.push(`${manualList.length} 家无余额 API 按实耗自动扣减`);
      if (failList.length > 0) parts.push(`${failList.length} 家接口请求异常`);
      setNotice(`一键自动校准完成：${parts.join('；')}。`);
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || '执行一键自动校准失败，请稍后重试。');
    } finally {
      setCalibratingAll(false);
    }
  }

  async function handleAutoCalibrateOne(supplier) {
    setCalibratingId(supplier.id);
    setError('');
    try {
      const res = await apiRequest(`/api/admin/suppliers/${supplier.id}/auto-calibrate`, {
        method: 'POST',
        csrf: session.csrf,
        body: {},
      });
      await loadAll(true);
      const calItem = res.data?.calibrationReport?.calibrated?.[0];
      const failItem = res.data?.calibrationReport?.failed?.[0];
      if (calItem) {
        setNotice(`已通过接口一键校准「${supplier.name}」真实余量：${formatQuotaValue(calItem.latestBalance, calItem.unit)}。`);
      } else if (failItem) {
        setError(`「${supplier.name}」接口校准失败：${failItem.error}`);
      } else {
        setNotice(`已刷新「${supplier.name}」状态；若需接口自动查余量请先配置只读凭证。`);
      }
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || `校准「${supplier.name}」失败。`);
    } finally {
      setCalibratingId('');
    }
  }

  function openTopup(supplier, prefill = null) {
    const defaultQuota = supplier.unit === '页' ? '20000' : supplier.unit === '次' ? '50000' : supplier.unit === 'Credits' ? '30000' : '3000';
    setTopupModal(supplier);
    setTopupForm({
      actionType: prefill?.actionType || (supplier.latestBalance == null ? 'calibrate' : 'topup'),
      addedQuota: prefill?.addedQuota ? String(prefill.addedQuota) : defaultQuota,
      paidMajor: prefill?.paidMajor != null ? String(prefill.paidMajor) : (supplier.latestBalance == null ? '0' : '3000'),
      paymentMethod: '企业支付宝',
      externalRef: '',
      newExpiresAt: supplier.expiresAt ? supplier.expiresAt.slice(0, 10) : '',
      invoiceStatus: 'pending',
      note: prefill?.note || '',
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
    setConfirmDeleteId('');
    setConfigSnapshots([]);
    setConfigForm({
      name: supplier.name,
      enabled: supplier.enabled !== false,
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

      const shouldAutoCalibrate = !['ledger_deduction', 'subscription_watch'].includes(configForm.collectorType)
        && (Object.keys(credentials).length > 0 || configModal.credentialsMounted || configForm.collectorType === 'apirouter_admin' || Boolean(collectorConfig.url));

      const patchRes = await apiRequest(`/api/admin/suppliers/${configModal.id}`, {
        method: 'PATCH',
        csrf: session.csrf,
        body: {
          name: configForm.name,
          enabled: Boolean(configForm.enabled),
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
          autoCalibrate: Boolean(configForm.enabled) && shouldAutoCalibrate,
          ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
        },
      });
      const calItem = patchRes.data?.calibrationReport?.calibrated?.[0];
      const targetName = configForm.name;
      setConfigModal(null);
      setConfirmDeleteId('');
      await loadAll(true);
      if (calItem) {
        setNotice(`已保存配置并通过接口自动校准「${targetName}」真实余量：${formatQuotaValue(calItem.latestBalance, calItem.unit)}。`);
      } else {
        setNotice(`已保存「${targetName}」的采集配置与预警水位线。`);
      }
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || '保存供货商配置失败。');
    } finally {
      setModalBusy(false);
    }
  }

  async function handleDeleteSupplier() {
    if (!configModal || modalBusy) return;
    setModalBusy(true);
    setError('');
    try {
      const targetName = configModal.name;
      await apiRequest(`/api/admin/suppliers/${configModal.id}`, {
        method: 'DELETE',
        csrf: session.csrf,
      });
      setConfigModal(null);
      setConfirmDeleteId('');
      await loadAll(true);
      setNotice(`已删除未产生实付财务记录的供货商「${targetName}」。`);
    } catch (err) {
      setConfirmDeleteId('');
      setError(ERROR_MESSAGES[err?.code] || '删除供货商失败。');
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
        <button type="button" className="admin-action" disabled={calibratingAll} onClick={handleAutoCalibrateAll}>
          <Zap size={15} aria-hidden="true" />
          <span>{calibratingAll ? '正在校准…' : '一键自动校准'}</span>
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

      {/* Dynamic Frontend Consumption vs Backend Supply & Replenishment Forecast Panel */}
      <SupplyDemandForecastSection
        supplyDemand={supplyDemand}
        suppliers={suppliers}
        currency={currency}
        categoryTab={categoryTab}
        calibratingAll={calibratingAll}
        calibratingId={calibratingId}
        onAutoCalibrateAll={handleAutoCalibrateAll}
        onAutoCalibrateOne={(supBase) => {
          const fullSup = suppliers.find((s) => s.id === supBase.id) || supBase;
          handleAutoCalibrateOne(fullSup);
        }}
        onOpenConfig={(supBase) => {
          const fullSup = suppliers.find((s) => s.id === supBase.id) || supBase;
          openConfig(fullSup);
        }}
        onQuickReplenish={(supBase, rec) => {
          const fullSup = suppliers.find((s) => s.id === supBase.id) || supBase;
          if (fullSup.latestBalance == null) {
            openTopup(fullSup);
            return;
          }
          openTopup(fullSup, {
            actionType: fullSup.quotaKind === 'unit_pack' ? 'pack_purchase' : 'topup',
            addedQuota: rec.recommendedTopupQuota || '',
            paidMajor: rec.recommendedTopupCashCurrency || 0,
            note: `按动态供需预测补足 ${rec.targetBufferDays} 天安全库存（流量预期 ${rec.growthMultiplier}x）`,
          });
        }}
      />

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
                  calibrating={calibratingId === s.id}
                  onSync={() => handleSyncOne(s)}
                  onAutoCalibrate={() => handleAutoCalibrateOne(s)}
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
                  calibrating={calibratingId === s.id}
                  onSync={() => handleSyncOne(s)}
                  onAutoCalibrate={() => handleAutoCalibrateOne(s)}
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

            <label className="sup-toggle-check">
              <input
                type="checkbox"
                checked={Boolean(configForm.enabled)}
                onChange={(e) => setConfigForm({ ...configForm, enabled: e.target.checked })}
              />
              <span>启用该供货商额度监控与补货时机推演（停用后不再参与巡检与预警）</span>
            </label>

            <div className="sup-modal-foot-split">
              <div className="sup-modal-foot-group">
                {confirmDeleteId === configModal.id ? (
                  <>
                    <button
                      type="button"
                      className="admin-action sup-btn-sm sup-btn-danger-solid"
                      disabled={modalBusy}
                      onClick={handleDeleteSupplier}
                    >
                      确认删除该账户
                    </button>
                    <button
                      type="button"
                      className="admin-action sup-btn-sm"
                      disabled={modalBusy}
                      onClick={() => setConfirmDeleteId('')}
                    >
                      取消删除
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="admin-action sup-btn-sm sup-btn-danger"
                    disabled={modalBusy}
                    onClick={() => setConfirmDeleteId(configModal.id)}
                  >
                    删除供货商
                  </button>
                )}
              </div>

              <div className="sup-modal-foot-group">
                <button type="button" className="admin-action" onClick={() => setConfigModal(null)}>关闭</button>
                <button type="submit" className="admin-action primary" disabled={modalBusy}>
                  {modalBusy
                    ? '正在保存并校准…'
                    : Boolean(configForm.enabled) && !['ledger_deduction', 'subscription_watch'].includes(configForm.collectorType)
                      ? '保存并自动校准'
                      : '保存配置'}
                </button>
              </div>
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

function SupplierCard({ supplier, syncing, calibrating, onSync, onAutoCalibrate, onOpenTopup, onOpenConfig }) {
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
          {supplier.autoCalibrateReady ? (
            <button type="button" className="admin-action sup-btn-sm" disabled={calibrating || syncing} onClick={onAutoCalibrate}>
              {calibrating ? '校准中…' : '一键校准'}
            </button>
          ) : (
            <button type="button" className="admin-action sup-btn-sm" disabled={syncing} onClick={onSync}>
              {syncing ? '同步中…' : '刷新'}
            </button>
          )}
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

const URGENCY_LABELS = {
  immediate: '立即下单补货',
  soon: '7天内需下单',
  watch: '14天内关注',
  ample: '库存安全充裕',
  unconfigured: '待首次校准',
};

const URGENCY_RANK = {
  immediate: 0,
  soon: 1,
  watch: 2,
  ample: 3,
  unconfigured: 4,
};

function niceCeilAmount(rawGap) {
  if (!Number.isFinite(rawGap) || rawGap <= 0) return 0;
  if (rawGap >= 10_000) return Math.ceil(rawGap / 1_000) * 1_000;
  if (rawGap >= 1_000) return Math.ceil(rawGap / 100) * 100;
  if (rawGap >= 200) return Math.ceil(rawGap / 50) * 50;
  return Math.ceil(rawGap / 10) * 10;
}

function addDaysIsoDate(baseIso, offsetDays) {
  const baseMs = baseIso ? new Date(baseIso).getTime() : Date.now();
  return new Date(baseMs + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

function computeClientReplenishment(sup, {
  growthMultiplier = 1.0,
  leadTimeDays = 3,
  targetBufferDays = 30,
  burnBasis = 'peak',
  baseIso = '',
}) {
  const latestBalance = sup.latestBalance == null ? null : Number(sup.latestBalance);
  const daysToExpiry = sup.daysToExpiry == null ? null : Number(sup.daysToExpiry);
  const burn24h = Number(sup.burn24h) || 0;
  const burn7dAvg = Number(sup.burn7dAvg) || 0;
  const rawBaseBurn = burnBasis === 'avg7d'
    ? (burn7dAvg > 0 ? burn7dAvg : burn24h)
    : Math.max(burn24h, burn7dAvg);
  const projectedDailyBurn = Math.round(rawBaseBurn * growthMultiplier * 10000) / 10000;

  const warnThreshold = Number(sup.warnThreshold) || 0;
  const criticalThreshold = Number(sup.criticalThreshold) || 0;
  const warnRunwayDays = Number(sup.warnRunwayDays ?? 5);
  const criticalRunwayDays = Number(sup.criticalRunwayDays ?? 2);
  const warnExpiryDays = Number(sup.warnExpiryDays ?? 7);
  const unitCostCurrency = Number(sup.unitCostCurrency) || 0;

  if (latestBalance === null && daysToExpiry === null) {
    return {
      urgency: 'unconfigured',
      projectedDailyBurn,
      daysToWarn: null,
      daysToCritical: null,
      daysToExhaustion: null,
      recommendedOrderInDays: null,
      recommendedOrderDate: null,
      recommendedTopupQuota: 0,
      recommendedTopupCashCurrency: 0,
      forecastPoints: [],
    };
  }

  let daysToWarn = null;
  let daysToCritical = null;
  let daysToExhaustion = null;

  if (latestBalance !== null) {
    if (latestBalance <= criticalThreshold) {
      daysToCritical = 0;
      daysToWarn = 0;
      daysToExhaustion = projectedDailyBurn > 0.0001
        ? Math.round(Math.max(0, latestBalance / projectedDailyBurn) * 100) / 100
        : null;
    } else if (projectedDailyBurn > 0.0001) {
      const critFloor = Math.max(criticalThreshold, projectedDailyBurn * criticalRunwayDays);
      const warnFloor = Math.max(warnThreshold, projectedDailyBurn * warnRunwayDays);
      daysToCritical = Math.round(Math.max(0, (latestBalance - critFloor) / projectedDailyBurn) * 100) / 100;
      daysToWarn = latestBalance <= warnThreshold
        ? 0
        : Math.round(Math.max(0, (latestBalance - warnFloor) / projectedDailyBurn) * 100) / 100;
      daysToExhaustion = Math.round(Math.max(0, latestBalance / projectedDailyBurn) * 100) / 100;
    } else if (latestBalance <= warnThreshold) {
      daysToWarn = 0;
    }
  }

  if (daysToExpiry !== null) {
    const expCrit = Math.round(Math.max(0, daysToExpiry - criticalRunwayDays) * 100) / 100;
    const expWarn = Math.round(Math.max(0, daysToExpiry - warnExpiryDays) * 100) / 100;
    const expZero = Math.round(Math.max(0, daysToExpiry) * 100) / 100;
    daysToCritical = daysToCritical === null ? expCrit : Math.min(daysToCritical, expCrit);
    daysToWarn = daysToWarn === null ? expWarn : Math.min(daysToWarn, expWarn);
    daysToExhaustion = daysToExhaustion === null ? expZero : Math.min(daysToExhaustion, expZero);
  }

  const recommendedOrderInDays = daysToCritical === null
    ? null
    : Math.round(Math.max(0, daysToCritical - leadTimeDays) * 100) / 100;
  const recommendedOrderDate = recommendedOrderInDays === null
    ? null
    : addDaysIsoDate(baseIso, recommendedOrderInDays);

  let urgency = 'ample';
  if (
    (daysToCritical !== null && daysToCritical <= leadTimeDays)
    || (latestBalance !== null && latestBalance <= criticalThreshold)
  ) {
    urgency = 'immediate';
  } else if (
    (recommendedOrderInDays !== null && recommendedOrderInDays <= 7)
    || (latestBalance !== null && latestBalance <= warnThreshold)
  ) {
    urgency = 'soon';
  } else if (recommendedOrderInDays !== null && recommendedOrderInDays <= 14) {
    urgency = 'watch';
  }

  let recommendedTopupQuota = 0;
  if (latestBalance !== null) {
    const targetSafeStock = Math.max(
      warnThreshold * 1.2,
      criticalThreshold + projectedDailyBurn * targetBufferDays,
    );
    recommendedTopupQuota = niceCeilAmount(Math.max(0, targetSafeStock - latestBalance));
  }
  const recommendedTopupCashCurrency = Math.round(recommendedTopupQuota * unitCostCurrency * 100) / 100;

  const forecastPoints = [];
  if (latestBalance !== null) {
    for (let d = 1; d <= 14; d++) {
      forecastPoints.push({
        dayOffset: d,
        date: addDaysIsoDate(baseIso, d),
        expectedBalance: Math.round(Math.max(0, latestBalance - projectedDailyBurn * d) * 100) / 100,
        optimisticBalance: Math.round(Math.max(0, latestBalance - projectedDailyBurn * 0.8 * d) * 100) / 100,
        conservativeBalance: Math.round(Math.max(0, latestBalance - projectedDailyBurn * 1.25 * d) * 100) / 100,
      });
    }
  }

  return {
    urgency,
    projectedDailyBurn,
    daysToWarn,
    daysToCritical,
    daysToExhaustion,
    recommendedOrderInDays,
    recommendedOrderDate,
    recommendedTopupQuota,
    recommendedTopupCashCurrency,
    forecastPoints,
  };
}

function SupplyDemandForecastSection({
  supplyDemand,
  suppliers,
  currency,
  categoryTab,
  calibratingAll,
  calibratingId,
  onAutoCalibrateAll,
  onAutoCalibrateOne,
  onOpenConfig,
  onQuickReplenish,
}) {
  const [expanded, setExpanded] = useState(true);
  const [targetScope, setTargetScope] = useState('scope:all');
  const [growthMultiplier, setGrowthMultiplier] = useState(1.0);
  const [leadTimeDays, setLeadTimeDays] = useState(3);
  const [targetBufferDays, setTargetBufferDays] = useState(30);
  const [burnBasis, setBurnBasis] = useState('peak');
  const [activeSlotIdx, setActiveSlotIdx] = useState(null);

  // Sync aggregate forecast target when operator clicks main category tabs
  useEffect(() => {
    setTargetScope((prev) => {
      if (!prev.startsWith('scope:')) return prev;
      if (categoryTab === 'llm') return 'scope:llm';
      if (['api_mcp', 'data_api', 'mcp_server'].includes(categoryTab)) return 'scope:apiMcp';
      return 'scope:all';
    });
  }, [categoryTab]);

  const baseIso = supplyDemand?.generatedAt || '';
  const supplierForecasts = supplyDemand?.supplierForecasts ?? [];
  const focusedSupplier = targetScope.startsWith('supplier:')
    ? supplierForecasts.find((s) => s.id === targetScope.slice(9)) || null
    : null;
  const aggKey = targetScope === 'scope:llm' ? 'llm' : targetScope === 'scope:apiMcp' ? 'apiMcp' : 'all';

  // Compute live replenishment projections across relevant suppliers
  const evaluatedSuppliers = useMemo(() => {
    const filtered = supplierForecasts.filter((s) => {
      if (focusedSupplier) return s.id === focusedSupplier.id;
      if (aggKey === 'llm') return s.category === 'llm';
      if (aggKey === 'apiMcp') return s.category === 'api_mcp';
      return true;
    });
    const list = filtered.map((s) => ({
      ...s,
      liveProj: computeClientReplenishment(s, {
        growthMultiplier,
        leadTimeDays,
        targetBufferDays,
        burnBasis,
        baseIso,
      }),
    }));
    list.sort((a, b) => {
      const ua = URGENCY_RANK[a.liveProj.urgency] ?? 9;
      const ub = URGENCY_RANK[b.liveProj.urgency] ?? 9;
      if (ua !== ub) return ua - ub;
      const da = a.liveProj.recommendedOrderInDays ?? 9999;
      const db = b.liveProj.recommendedOrderInDays ?? 9999;
      if (da !== db) return da - db;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
    return list;
  }, [supplierForecasts, focusedSupplier, aggKey, growthMultiplier, leadTimeDays, targetBufferDays, burnBasis, baseIso]);

  // Build unified 14-day historical + 14-day projected chart model
  const chartModel = useMemo(() => {
    if (!supplyDemand) return null;
    if (focusedSupplier) {
      const proj = computeClientReplenishment(focusedSupplier, {
        growthMultiplier,
        leadTimeDays,
        targetBufferDays,
        burnBasis,
        baseIso,
      });
      const hist = focusedSupplier.dailyHistory.map((d) => ({
        date: d.date,
        isProjected: false,
        balance: d.balance,
        primaryDemand: d.burn,
        secondaryCost: d.burn,
        frontendCredits: d.frontendCredits,
        topupVal: d.topupAdded,
      }));
      const fut = proj.forecastPoints.map((fp) => ({
        date: fp.date,
        dayOffset: fp.dayOffset,
        isProjected: true,
        balance: fp.expectedBalance,
        optimisticBalance: fp.optimisticBalance,
        conservativeBalance: fp.conservativeBalance,
        primaryDemand: proj.projectedDailyBurn,
        secondaryCost: proj.projectedDailyBurn,
      }));
      return {
        mode: 'single',
        unit: focusedSupplier.unit,
        title: `${focusedSupplier.name}（原生单位：${focusedSupplier.unit}）`,
        calibrated: focusedSupplier.latestBalance !== null,
        currentSupply: focusedSupplier.latestBalance,
        warnLine: focusedSupplier.warnThreshold,
        critLine: focusedSupplier.criticalThreshold,
        projectedDailyBurn: proj.projectedDailyBurn,
        daysToWarn: proj.daysToWarn,
        daysToCritical: proj.daysToCritical,
        recommendedOrderInDays: proj.recommendedOrderInDays,
        recommendedOrderDate: proj.recommendedOrderDate,
        hist,
        fut,
      };
    }

    const catSupply = supplyDemand.backendSupplySummary?.byCategory?.[aggKey] ?? {};
    const calibrated = (catSupply.calibratedCount || 0) > 0;
    const currentSupply = calibrated ? Number(catSupply.totalEquivalentCurrency || 0) : null;
    const rawDailyCost = burnBasis === 'avg7d'
      ? (catSupply.avg7dDailyCostCurrency > 0 ? catSupply.avg7dDailyCostCurrency : catSupply.baseDailyCostCurrency || 0)
      : (catSupply.baseDailyCostCurrency || 0);
    const projectedDailyBurn = Math.round(rawDailyCost * growthMultiplier * 100) / 100;
    const projectedDailyRetail = Math.round((catSupply.baseDailyRetailCurrency || 0) * growthMultiplier * 100) / 100;
    const warnLine = Number(catSupply.warnEquivalentCurrency || 0);
    const critLine = Number(catSupply.criticalEquivalentCurrency || 0);

    let daysToCritical = null;
    let daysToWarn = null;
    if (calibrated && currentSupply !== null) {
      if (currentSupply <= critLine) {
        daysToCritical = 0;
        daysToWarn = 0;
      } else if (projectedDailyBurn > 0.01) {
        const critFloor = Math.max(critLine, projectedDailyBurn * 2);
        const warnFloor = Math.max(warnLine, projectedDailyBurn * 5);
        daysToCritical = Math.round(Math.max(0, (currentSupply - critFloor) / projectedDailyBurn) * 100) / 100;
        daysToWarn = currentSupply <= warnLine
          ? 0
          : Math.round(Math.max(0, (currentSupply - warnFloor) / projectedDailyBurn) * 100) / 100;
      }
    }

    // Bottleneck earliest replenishment trigger across calibrated suppliers in this scope
    const calibratedProjs = evaluatedSuppliers.filter((s) => s.liveProj.recommendedOrderInDays !== null);
    const bottleneck = calibratedProjs[0]?.liveProj || null;
    const recommendedOrderInDays = bottleneck
      ? bottleneck.recommendedOrderInDays
      : (daysToCritical !== null ? Math.round(Math.max(0, daysToCritical - leadTimeDays) * 100) / 100 : null);
    const recommendedOrderDate = recommendedOrderInDays !== null
      ? addDaysIsoDate(baseIso, recommendedOrderInDays)
      : null;

    const hist = (supplyDemand.dailySeries ?? []).map((d) => {
      const b = d[aggKey] || d.all;
      return {
        date: d.date,
        isProjected: false,
        balance: b.equivalentSupplyBalance,
        primaryDemand: b.frontendRetailCurrency,
        secondaryCost: b.upstreamCostCurrency,
        frontendCredits: b.frontendCredits,
        requestCount: b.requestCount,
        topupVal: b.topupCurrency,
      };
    });

    const fut = [];
    if (calibrated && currentSupply !== null) {
      for (let d = 1; d <= 14; d++) {
        fut.push({
          date: addDaysIsoDate(baseIso, d),
          dayOffset: d,
          isProjected: true,
          balance: Math.round(Math.max(0, currentSupply - projectedDailyBurn * d) * 100) / 100,
          optimisticBalance: Math.round(Math.max(0, currentSupply - projectedDailyBurn * 0.8 * d) * 100) / 100,
          conservativeBalance: Math.round(Math.max(0, currentSupply - projectedDailyBurn * 1.25 * d) * 100) / 100,
          primaryDemand: projectedDailyRetail > 0 ? projectedDailyRetail : projectedDailyBurn,
          secondaryCost: projectedDailyBurn,
        });
      }
    }

    return {
      mode: 'aggregate',
      unit: currency,
      title: aggKey === 'llm'
        ? `LLM 模型供应商聚合库存（等值 ${currency}）`
        : aggKey === 'apiMcp'
          ? `API 与 MCP 供应商聚合库存（等值 ${currency}）`
          : `全平台前后端供需总池（现金池 + 资源包折算等值 ${currency}）`,
      calibrated,
      currentSupply,
      warnLine,
      critLine,
      projectedDailyBurn,
      daysToWarn,
      daysToCritical,
      recommendedOrderInDays,
      recommendedOrderDate,
      hist,
      fut,
    };
  }, [supplyDemand, focusedSupplier, aggKey, evaluatedSuppliers, growthMultiplier, leadTimeDays, targetBufferDays, burnBasis, currency, baseIso]);

  const urgentCount = evaluatedSuppliers.filter((s) => s.liveProj.urgency === 'immediate').length;
  const soonCount = evaluatedSuppliers.filter((s) => s.liveProj.urgency === 'soon').length;
  const recommendedBudgetCurrency = Math.round(
    evaluatedSuppliers
      .filter((s) => ['immediate', 'soon'].includes(s.liveProj.urgency))
      .reduce((acc, s) => acc + (s.liveProj.recommendedTopupCashCurrency || 0), 0) * 100,
  ) / 100;

  const feSummary = supplyDemand?.frontendSummary;
  const beSummary = supplyDemand?.backendSupplySummary;

  return (
    <section className="sup-forecast-panel" aria-label="前端消耗与后端供应动态预测">
      <header className="sup-fc-head">
        <div className="sup-fc-title-group">
          <div className="sup-fc-title-row">
            <span className="sup-tag" data-kind={aggKey === 'apiMcp' ? 'data_api' : 'llm_model'}>供需动态预测舱</span>
            <h2>前端消耗 vs 后端供应 · 动态供需推演与补货时机预测</h2>
          </div>
          <p className="sup-fc-sub">
            联动近 14 天前端应用积分消耗、待履约积分敞口与后端库存水位，动态模拟流量波动下的触警时间、最佳下单日与建议补货量
          </p>
        </div>

        <div className="sup-fc-head-actions">
          <select
            className="sup-select"
            aria-label="预测对象范围"
            value={targetScope}
            onChange={(e) => {
              setTargetScope(e.target.value);
              setActiveSlotIdx(null);
            }}
          >
            <option value="scope:all">聚合全局供需（LLM + API/MCP 等值库存）</option>
            <option value="scope:llm">仅 LLM 模型供应商供需池</option>
            <option value="scope:apiMcp">仅 API / MCP 供应商供需池</option>
            {supplierForecasts.length > 0 && (
              <optgroup label="单供应商原生单位精准推演">
                {supplierForecasts.map((s) => (
                  <option key={s.id} value={`supplier:${s.id}`}>
                    [{s.category === 'llm' ? 'LLM' : 'API/MCP'}] {s.name} ({s.unit})
                  </option>
                ))}
              </optgroup>
            )}
          </select>

          {focusedSupplier && (
            <button
              type="button"
              className="admin-action sup-btn-sm"
              onClick={() => {
                setTargetScope(focusedSupplier.category === 'api_mcp' ? 'scope:apiMcp' : 'scope:llm');
                setActiveSlotIdx(null);
              }}
            >
              返回分类聚合视图
            </button>
          )}

          <button
            type="button"
            className="admin-action sup-btn-sm"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? '收起预测面板' : '展开预测面板'}
          </button>
        </div>
      </header>

      {expanded && (
        <>
          {/* Scenario Simulator Controls */}
          <div className="sup-fc-controls" role="group" aria-label="补货情景推演参数">
            <div className="sup-fc-ctrl">
              <div className="sup-fc-ctrl-label">
                <span>预期前端消耗流量倍率</span>
                <strong>{growthMultiplier.toFixed(1)}x {growthMultiplier > 1 ? `(+${Math.round((growthMultiplier - 1) * 100)}%)` : growthMultiplier < 1 ? `(${Math.round((growthMultiplier - 1) * 100)}%)` : '(当前实测)'}</strong>
              </div>
              <div className="sup-fc-slider-row">
                <input
                  type="range"
                  min="0.5"
                  max="3.0"
                  step="0.1"
                  className="sup-fc-range"
                  aria-label="预期前端消耗增长倍率"
                  value={growthMultiplier}
                  onChange={(e) => setGrowthMultiplier(Number(e.target.value))}
                />
                <div className="sup-fc-presets">
                  {[
                    [0.8, '0.8x'],
                    [1.0, '1.0x'],
                    [1.5, '1.5x'],
                    [2.0, '2.0x'],
                  ].map(([val, label]) => (
                    <button
                      key={label}
                      type="button"
                      className="sup-fc-preset-btn"
                      aria-pressed={Math.abs(growthMultiplier - val) < 0.04}
                      onClick={() => setGrowthMultiplier(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <label className="sup-fc-ctrl">
              <span className="sup-fc-ctrl-label">采购审批到账提前期</span>
              <select
                className="sup-select"
                aria-label="采购到账提前期"
                value={leadTimeDays}
                onChange={(e) => setLeadTimeDays(Number(e.target.value))}
              >
                <option value={1}>1 天（支付宝/微信秒到）</option>
                <option value={3}>3 天（常规财务审批）</option>
                <option value={5}>5 天（公对公银行打款）</option>
                <option value={7}>7 天（合同走账跨周）</option>
              </select>
            </label>

            <label className="sup-fc-ctrl">
              <span className="sup-fc-ctrl-label">建议补货目标周期</span>
              <select
                className="sup-select"
                aria-label="目标补足安全天数"
                value={targetBufferDays}
                onChange={(e) => setTargetBufferDays(Number(e.target.value))}
              >
                <option value={14}>补足至 14 天安全库存</option>
                <option value={30}>补足至 30 天安全库存</option>
                <option value={60}>补足至 60 天安全库存</option>
              </select>
            </label>

            <label className="sup-fc-ctrl">
              <span className="sup-fc-ctrl-label">日耗测算基线</span>
              <select
                className="sup-select"
                aria-label="日耗测算基线"
                value={burnBasis}
                onChange={(e) => setBurnBasis(e.target.value)}
              >
                <option value="peak">峰值保守基线 max(24h, 7d)</option>
                <option value="avg7d">近 7 日平滑日均消耗</option>
              </select>
            </label>
          </div>

          {/* 4 Reconciliation & Timing Metrics */}
          <div className="sup-fc-metrics">
            <div className="sup-fc-metric">
              <span>前端近 7d 消耗 → 推演日采购耗损</span>
              <strong>
                {chartModel
                  ? `${formatQuotaValue(chartModel.projectedDailyBurn, chartModel.unit)} / 天`
                  : '计算中…'}
              </strong>
              <small>
                {feSummary
                  ? `近7d前端消耗 ${Math.round(feSummary.settledCredits7d).toLocaleString('zh-CN')} 积分（零售 ${formatMoney(Math.round(feSummary.retailCurrency7d * 100), currency)}${feSummary.grossMarginPct7d !== null ? ` · 毛利 ${feSummary.grossMarginPct7d}%` : ''}）`
                  : '实时汇总前端已结算与在途冻结积分'}
                {feSummary?.inFlight?.activeHoldCount > 0 ? ` · 在途 ${feSummary.inFlight.activeHoldCount} 笔` : ''}
              </small>
            </div>

            <div className="sup-fc-metric">
              <span>前端已售待履约敞口 vs 后端覆盖率</span>
              <strong
                data-tone={
                  beSummary?.liabilityCoveragePct != null
                    ? (beSummary.liabilityCoveragePct < 60 ? 'critical' : beSummary.liabilityCoveragePct < 100 ? 'warning' : 'healthy')
                    : undefined
                }
              >
                {beSummary?.liabilityCoveragePct != null
                  ? `履约覆盖率 ${beSummary.liabilityCoveragePct}%`
                  : (beSummary ? `当前等值库存 ${formatQuotaValue(beSummary.totalEquivalentSupplyCurrency, currency)}` : '读取中…')}
              </strong>
              <small>
                {feSummary
                  ? `用户未耗积分+钱包共 ${formatMoney(Math.round(feSummary.pendingLiability.totalRetailLiabilityCurrency * 100), currency)}（预计需上游成本 ${formatMoney(Math.round(feSummary.pendingLiability.estimatedUpstreamCostNeededCurrency * 100), currency)}）`
                  : '衡量当前后端余额对已售积分的兜底比例'}
              </small>
            </div>

            <div className="sup-fc-metric">
              <span>推演预计触红线 / 最晚下单补货日</span>
              <strong
                data-tone={
                  chartModel?.recommendedOrderInDays !== null && chartModel?.recommendedOrderInDays !== undefined
                    ? (chartModel.recommendedOrderInDays <= 0 ? 'critical' : chartModel.recommendedOrderInDays <= 5 ? 'warning' : 'healthy')
                    : undefined
                }
              >
                {chartModel?.recommendedOrderDate
                  ? (chartModel.recommendedOrderInDays <= 0 ? `今日必须下单 (${chartModel.recommendedOrderDate})` : `${chartModel.recommendedOrderDate}（${chartModel.recommendedOrderInDays} 天后）`)
                  : (chartModel?.calibrated ? '14 天内无触红风险' : '待校准库存基线')}
              </strong>
              <small>
                {chartModel?.daysToCritical != null
                  ? `预计 ${chartModel.daysToCritical} 天后触及紧急红线（已扣除 ${leadTimeDays} 天采购到账提前期）`
                  : `按提前期 ${leadTimeDays} 天倒推最晚发起充值日期`}
              </small>
            </div>

            <div className="sup-fc-metric">
              <span>近期需补货供货商 &amp; 建议采购预算</span>
              <strong data-tone={urgentCount > 0 ? 'critical' : soonCount > 0 ? 'warning' : 'healthy'}>
                {urgentCount > 0 || soonCount > 0
                  ? `${urgentCount} 家立即补 · ${soonCount} 家7天内补`
                  : '近期无需紧急补货'}
              </strong>
              <small>
                {recommendedBudgetCurrency > 0
                  ? `补足至 ${targetBufferDays} 天预计需采购资金 ${formatMoney(Math.round(recommendedBudgetCurrency * 100), currency)}`
                  : `当前在 ${growthMultiplier.toFixed(1)}x 流量下安全边际充足`}
              </small>
            </div>
          </div>

          {/* Dual-Zone SVG Dynamic Chart (Past 14d + Projected 14d) */}
          {chartModel && (
            <SupplyDemandDualChart
              chartModel={chartModel}
              currency={currency}
              growthMultiplier={growthMultiplier}
              leadTimeDays={leadTimeDays}
              activeSlotIdx={activeSlotIdx}
              onSelectSlot={setActiveSlotIdx}
            />
          )}

          {/* Two-Column Action Breakdown: Frontend Demand Drivers vs Backend Replenishment Schedule */}
          <div className="sup-fc-bottom-grid">
            <div className="sup-fc-subcard">
              <div className="sup-fc-subcard-head">
                <h3>前端消耗驱动源头（近 7 天应用排行）</h3>
                <small>识别拉动后端库存消耗的主力产品与服务类型</small>
              </div>
              {!supplyDemand || supplyDemand.appDrivers.length === 0 ? (
                <p className="ops-state">
                  近 7 天暂无已结算前端请求记录；产生流量后将自动按接入应用（如 SuperWagie、AgentWiki）拆分积分消耗与上游成本占比。
                </p>
              ) : (
                <div className="sup-fc-app-list">
                  {supplyDemand.appDrivers.slice(0, 5).map((app) => (
                    <div key={app.appId} className="sup-fc-app-item">
                      <div className="sup-fc-app-top">
                        <strong>{app.appName}</strong>
                        <span>{Math.round(app.settledCredits7d).toLocaleString('zh-CN')} 积分 ({app.sharePct}%)</span>
                      </div>
                      <progress className="sup-progress" max={100} value={Math.max(3, Math.round(app.sharePct))} />
                      <div className="sup-fc-app-meta">
                        <span>近7d {app.requestCount7d.toLocaleString('zh-CN')} 笔 · 上游实耗 {formatMoney(Math.round(app.upstreamCostCurrency7d * 100), currency)}</span>
                        <span>LLM {app.llmSharePct}% / API&amp;MCP {app.apiMcpSharePct}%</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="sup-fc-subcard">
              <div className="sup-fc-subcard-head">
                <div>
                  <h3>后端货源补货时机排期表（按最晚下单日排序）</h3>
                  <small>支持余额接口的供货商可直接一键自动校准（后台每 15 分钟亦自动同步）</small>
                </div>
                <button
                  type="button"
                  className="admin-action sup-btn-sm"
                  disabled={calibratingAll}
                  onClick={onAutoCalibrateAll}
                >
                  <Zap size={13} aria-hidden="true" />
                  <span>{calibratingAll ? '校准中…' : '一键校准接口货源'}</span>
                </button>
              </div>
              {evaluatedSuppliers.length === 0 ? (
                <p className="ops-state">当前分类下暂无启用的供货商账户。</p>
              ) : (
                <div className="sup-fc-plan-list">
                  {evaluatedSuppliers.map((sup) => {
                    const p = sup.liveProj;
                    const isFocused = focusedSupplier?.id === sup.id;
                    const isCalibratingThis = calibratingId === sup.id;
                    return (
                      <div
                        key={sup.id}
                        className="sup-fc-plan-row"
                        data-urgency={p.urgency}
                        data-focused={isFocused}
                      >
                        <div className="sup-fc-plan-name">
                          <div className="sup-fc-plan-name-line">
                            <span className="sup-tag" data-kind={sup.subtype}>
                              {sup.category === 'llm' ? 'LLM' : sup.subtype === 'mcp_server' ? 'MCP' : 'API'}
                            </span>
                            <button
                              type="button"
                              className="sup-fc-link-btn"
                              title="点击在上方图表中查看该供货商原生单位推演曲线"
                              onClick={() => {
                                setTargetScope(isFocused ? 'scope:all' : `supplier:${sup.id}`);
                                setActiveSlotIdx(null);
                              }}
                            >
                              {sup.name}
                            </button>
                          </div>
                          <div className="sup-fc-badge-row">
                            <span className="sup-fc-urgency-badge" data-urgency={p.urgency}>
                              {p.urgency === 'immediate' && p.recommendedOrderDate
                                ? `立即补货（已进 ${leadTimeDays}d 提前期）`
                                : p.recommendedOrderDate && p.recommendedOrderInDays !== null && p.recommendedOrderInDays <= 14
                                  ? `${p.recommendedOrderDate} 前下单（剩 ${p.recommendedOrderInDays}d）`
                                  : URGENCY_LABELS[p.urgency]}
                            </span>
                            <span
                              className="sup-auto-tag"
                              data-mode={sup.autoCalibrateReady ? 'ready' : sup.supportsApiCalibration ? 'pending' : 'manual'}
                              title={sup.autoCalibrateHint}
                            >
                              {sup.autoCalibrateReady
                                ? '⚡ 接口自动校准'
                                : sup.supportsApiCalibration
                                  ? '待配接口密钥'
                                  : '锚点自动核减'}
                            </span>
                          </div>
                        </div>

                        <ReplenishmentMiniGantt
                          projection={p}
                          leadTimeDays={leadTimeDays}
                          latestBalance={sup.latestBalance}
                          unit={sup.unit}
                        />

                        <div className="sup-fc-plan-rec">
                          {sup.latestBalance === null ? (
                            <>
                              <strong>{sup.autoCalibrateReady ? '接口已就绪 · 待校准' : '待首次同步或盘点'}</strong>
                              <small>{sup.autoCalibrateHint || '完成首校后自动预测补货日'}</small>
                            </>
                          ) : p.recommendedTopupQuota > 0 ? (
                            <>
                              <strong>建议补 +{formatQuotaValue(p.recommendedTopupQuota, sup.unit)}</strong>
                              <small>
                                推演日耗 {formatQuotaValue(p.projectedDailyBurn, sup.unit)}/d
                                {p.recommendedTopupCashCurrency > 0 && sup.unit !== currency
                                  ? ` · 约 ${formatMoney(Math.round(p.recommendedTopupCashCurrency * 100), currency)}`
                                  : ''}
                              </small>
                            </>
                          ) : (
                            <>
                              <strong>余 {formatQuotaValue(sup.latestBalance, sup.unit)}</strong>
                              <small>推演日耗 {formatQuotaValue(p.projectedDailyBurn, sup.unit)}/d · 无需补货</small>
                            </>
                          )}
                        </div>

                        <div className="sup-fc-row-actions">
                          {sup.autoCalibrateReady ? (
                            <>
                              <button
                                type="button"
                                className={`admin-action sup-btn-sm ${sup.latestBalance === null ? 'primary' : ''}`}
                                disabled={isCalibratingThis || calibratingAll}
                                title="直接调用上游/网关接口拉取真实余量并校准"
                                onClick={() => onAutoCalibrateOne(sup)}
                              >
                                {isCalibratingThis ? '校准中…' : '一键校准'}
                              </button>
                              {sup.latestBalance !== null && (
                                <button
                                  type="button"
                                  className={`admin-action sup-btn-sm ${['immediate', 'soon'].includes(p.urgency) ? 'primary' : ''}`}
                                  onClick={() => onQuickReplenish(sup, {
                                    ...p,
                                    growthMultiplier,
                                    targetBufferDays,
                                  })}
                                >
                                  {p.recommendedTopupQuota > 0 ? '按建议补货' : '登记充值'}
                                </button>
                              )}
                            </>
                          ) : sup.supportsApiCalibration && sup.latestBalance === null ? (
                            <button
                              type="button"
                              className="admin-action sup-btn-sm primary"
                              title="配置一次只读查询凭证，保存后立即自动拉取真实余额"
                              onClick={() => onOpenConfig(sup)}
                            >
                              配接口自动校准
                            </button>
                          ) : (
                            <>
                              {sup.supportsApiCalibration && (
                                <button
                                  type="button"
                                  className="admin-action sup-btn-sm"
                                  title="配置只读接口密钥以开启自动校准"
                                  onClick={() => onOpenConfig(sup)}
                                >
                                  配接口
                                </button>
                              )}
                              <button
                                type="button"
                                className={`admin-action sup-btn-sm ${['immediate', 'soon'].includes(p.urgency) ? 'primary' : ''}`}
                                onClick={() => onQuickReplenish(sup, {
                                  ...p,
                                  growthMultiplier,
                                  targetBufferDays,
                                })}
                              >
                                {sup.latestBalance === null
                                  ? '手工首校'
                                  : p.recommendedTopupQuota > 0
                                    ? '按建议补货'
                                    : '登记充值'}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function SupplyDemandDualChart({
  chartModel,
  currency,
  growthMultiplier,
  leadTimeDays,
  activeSlotIdx,
  onSelectSlot,
}) {
  const hist = chartModel.hist || [];
  const fut = chartModel.fut || [];
  const slots = [...hist, ...fut];
  const histCount = hist.length;
  const totalSlots = slots.length;

  if (!chartModel.calibrated || totalSlots === 0) {
    return (
      <div className="sup-fc-chart-wrap">
        <div className="sup-fc-chart-legend">
          <strong>{chartModel.title}</strong>
          <span>提示：完成任一供货商首次余额校准或云财务凭据巡检后，此处即自动生成「过去 14 天实耗 + 未来 14 天库存衰减推演曲线」。</span>
        </div>
      </div>
    );
  }

  const W = 860;
  const H = 250;
  const padL = 58;
  const padR = 24;
  const padT = 26;
  const padB = 32;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const stepX = totalSlots > 1 ? plotW / (totalSlots - 1) : plotW;
  const colW = Math.max(8, Math.min(22, stepX * 0.62));

  const maxSupplyVal = Math.max(
    1,
    chartModel.warnLine || 0,
    chartModel.critLine || 0,
    ...hist.map((p) => Number(p.balance) || 0),
    ...fut.map((p) => Number(p.optimisticBalance ?? p.balance) || 0),
  ) * 1.12;

  const maxDemandVal = Math.max(
    1,
    ...slots.map((p) => Math.max(Number(p.primaryDemand) || 0, Number(p.secondaryCost) || 0)),
  );
  const barMaxH = plotH * 0.34;

  const xOf = (idx) => Math.round((padL + idx * stepX) * 10) / 10;
  const yOfSupply = (val) => {
    const clamped = Math.max(0, Math.min(maxSupplyVal, Number(val) || 0));
    return Math.round((padT + plotH - (clamped / maxSupplyVal) * plotH) * 10) / 10;
  };
  const hOfDemand = (val) => {
    const clamped = Math.max(0, Number(val) || 0);
    return Math.round(Math.min(barMaxH, (clamped / maxDemandVal) * barMaxH) * 10) / 10;
  };

  const todayIdx = Math.max(0, histCount - 1);
  const todayX = xOf(todayIdx);
  const baseY = padT + plotH;

  const histPoints = hist
    .map((p, idx) => (p.balance === null ? null : `${xOf(idx)},${yOfSupply(p.balance)}`))
    .filter(Boolean)
    .join(' ');

  const anchorBalance = hist[todayIdx]?.balance ?? chartModel.currentSupply ?? 0;
  const anchorPoint = `${todayX},${yOfSupply(anchorBalance)}`;

  const projPolyline = fut.length > 0
    ? [anchorPoint, ...fut.map((p, i) => `${xOf(histCount + i)},${yOfSupply(p.balance)}`)].join(' ')
    : '';

  // Uncertainty fan polygon (optimistic upper bound -> conservative lower bound)
  const bandPolygon = fut.length > 0
    ? [
        anchorPoint,
        ...fut.map((p, i) => `${xOf(histCount + i)},${yOfSupply(p.optimisticBalance)}`),
        ...[...fut].reverse().map((p, revIdx) => {
          const origIdx = fut.length - 1 - revIdx;
          return `${xOf(histCount + origIdx)},${yOfSupply(p.conservativeBalance)}`;
        }),
      ].join(' ')
    : '';

  const warnY = chartModel.warnLine > 0 ? yOfSupply(chartModel.warnLine) : null;
  const critY = chartModel.critLine > 0 ? yOfSupply(chartModel.critLine) : null;

  let orderLineX = null;
  if (
    chartModel.recommendedOrderInDays !== null
    && chartModel.recommendedOrderInDays >= 0
    && chartModel.recommendedOrderInDays <= 14
    && fut.length > 0
  ) {
    orderLineX = Math.round((todayX + chartModel.recommendedOrderInDays * stepX) * 10) / 10;
  }

  const inspectedIdx = activeSlotIdx !== null && slots[activeSlotIdx] ? activeSlotIdx : todayIdx;
  const inspected = slots[inspectedIdx];

  return (
    <div className="sup-fc-chart-wrap">
      <div className="sup-fc-chart-legend">
        <strong>{chartModel.title}</strong>
        <div className="sup-fc-legend-items">
          <span className="sup-fc-legend-item"><i className="sup-fc-swatch" data-kind="supply" />后端实测库存水位</span>
          <span className="sup-fc-legend-item"><i className="sup-fc-swatch" data-kind="proj" />未来 14d 衰减推演 ({growthMultiplier.toFixed(1)}x 含波动带)</span>
          <span className="sup-fc-legend-item">
            <i className="sup-fc-swatch" data-kind="demand" />
            {chartModel.mode === 'single' ? '每日前端实际/推演消耗量' : '前端日零售消耗 / 深色为上游采购实耗'}
          </span>
          <span className="sup-fc-legend-item"><i className="sup-fc-swatch" data-kind="trigger" />建议最晚补货线 (提前 {leadTimeDays}d)</span>
          <span className="sup-fc-legend-item"><i className="sup-fc-swatch" data-kind="critical" />紧急断服红线</span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="sup-fc-svg"
        role="img"
        aria-label="前后端供需历史与未来14天补货推演图"
      >
        {/* Background Zones: Historical vs Forecast */}
        <rect x={padL} y={padT} width={Math.max(0, todayX - padL)} height={plotH} className="sup-fc-zone-hist" />
        <rect x={todayX} y={padT} width={Math.max(0, W - padR - todayX)} height={plotH} className="sup-fc-zone-proj" />

        {/* Horizontal Grid Lines & Y-Axis Labels */}
        {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
          const y = Math.round(padT + plotH * (1 - ratio));
          const val = Math.round(maxSupplyVal * ratio);
          return (
            <g key={ratio}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} className="sup-fc-grid-line" />
              <text x={padL - 6} y={y + 4} textAnchor="end" className="sup-fc-svg-label">
                {val >= 10000 ? `${(val / 1000).toFixed(0)}k` : val.toLocaleString('zh-CN')}
              </text>
            </g>
          );
        })}

        {/* Zone Headers */}
        <text x={padL + 8} y={padT + 14} className="sup-fc-svg-label">← 过去 14 天实测（前端消耗 &amp; 后端水位）</text>
        <text x={todayX + 8} y={padT + 14} className="sup-fc-svg-badge">今日起未来 14 天动态推演（{growthMultiplier.toFixed(1)}x 流速）→</text>

        {/* Warn & Critical Horizontal Threshold Lines */}
        {warnY !== null && (
          <line x1={padL} y1={warnY} x2={W - padR} y2={warnY} className="sup-fc-warn-line" />
        )}
        {critY !== null && (
          <g>
            <line x1={padL} y1={critY} x2={W - padR} y2={critY} className="sup-fc-crit-line" />
            <text x={W - padR - 4} y={Math.max(padT + 12, critY - 4)} textAnchor="end" className="sup-fc-svg-crit-label">
              紧急红线 {formatQuotaValue(chartModel.critLine, chartModel.unit)}
            </text>
          </g>
        )}

        {/* Daily Frontend Consumption & Upstream Cost Bars */}
        {slots.map((slot, idx) => {
          const cx = xOf(idx);
          const hPrimary = hOfDemand(slot.primaryDemand);
          const hCost = hOfDemand(slot.secondaryCost);
          if (slot.isProjected) {
            return hCost > 0 ? (
              <rect
                key={`bar-${slot.date}`}
                x={cx - colW * 0.35}
                y={baseY - hCost}
                width={colW * 0.7}
                height={hCost}
                className="sup-fc-bar-proj"
              />
            ) : null;
          }
          return (
            <g key={`bar-${slot.date}`}>
              {hPrimary > 0 && (
                <rect
                  x={cx - colW * 0.42}
                  y={baseY - hPrimary}
                  width={colW * 0.84}
                  height={hPrimary}
                  className="sup-fc-bar-retail"
                />
              )}
              {chartModel.mode === 'aggregate' && hCost > 0 && (
                <rect
                  x={cx - colW * 0.24}
                  y={baseY - hCost}
                  width={colW * 0.48}
                  height={hCost}
                  className="sup-fc-bar-cost"
                />
              )}
            </g>
          );
        })}

        {/* Forecast Confidence Band & Dashed Depletion Line */}
        {bandPolygon && <polygon points={bandPolygon} className="sup-fc-band" />}
        {histPoints && <polyline points={histPoints} className="sup-fc-hist-line" />}
        {projPolyline && <polyline points={projPolyline} className="sup-fc-proj-line" />}

        {/* Topup Event Markers on Historical Supply Line */}
        {hist.map((slot, idx) => (
          slot.topupVal > 0 && slot.balance !== null ? (
            <circle
              key={`topup-${slot.date}`}
              cx={xOf(idx)}
              cy={yOfSupply(slot.balance)}
              r="4.5"
              className="sup-fc-topup-dot"
            />
          ) : null
        ))}

        {/* Today Anchor Divider & Anchor Dot */}
        <line x1={todayX} y1={padT} x2={todayX} y2={baseY} className="sup-fc-today-line" />
        <circle cx={todayX} cy={yOfSupply(anchorBalance)} r="4.5" className="sup-fc-anchor-dot" />

        {/* Recommended Latest Replenishment Order Trigger Vertical Line */}
        {orderLineX !== null && (
          <g>
            <line x1={orderLineX} y1={padT + 18} x2={orderLineX} y2={baseY} className="sup-fc-order-line" />
            <text
              x={orderLineX > W - 150 ? orderLineX - 6 : orderLineX + 6}
              y={padT + 28}
              textAnchor={orderLineX > W - 150 ? 'end' : 'start'}
              className="sup-fc-svg-order-label"
            >
              ⚡ 建议补货点 ({chartModel.recommendedOrderDate?.slice(5)})
            </text>
          </g>
        )}

        {/* X-Axis Date Labels (every 3 days + Today + End) */}
        {slots.map((slot, idx) => {
          const showLabel = idx === 0 || idx === todayIdx || idx === totalSlots - 1 || idx % 4 === 0;
          if (!showLabel) return null;
          return (
            <text
              key={`lbl-${slot.date}`}
              x={xOf(idx)}
              y={H - 10}
              textAnchor="middle"
              className={idx === todayIdx ? 'sup-fc-svg-badge' : 'sup-fc-svg-label'}
            >
              {idx === todayIdx ? `今日(${slot.date.slice(5)})` : slot.date.slice(5)}
            </text>
          );
        })}

        {/* Interactive Hover / Click Day Columns */}
        {slots.map((slot, idx) => (
          <rect
            key={`hit-${slot.date}-${idx}`}
            x={xOf(idx) - stepX / 2}
            y={padT}
            width={stepX}
            height={plotH}
            data-active={inspectedIdx === idx}
            className="sup-fc-hit-col"
            onMouseEnter={() => onSelectSlot(idx)}
            onClick={() => onSelectSlot(idx)}
          />
        ))}
      </svg>

      {/* Live Day Slice Inspector Bar */}
      {inspected && (
        <div className="sup-fc-inspector" aria-live="polite">
          <strong>
            {inspected.isProjected
              ? `推演切片 · ${inspected.date}（T+${inspected.dayOffset} 天，按 ${growthMultiplier.toFixed(1)}x 流量）`
              : `实测切片 · ${inspected.date}${inspectedIdx === todayIdx ? '（今日当前）' : ''}`}
          </strong>
          <div className="sup-fc-inspector-vals">
            {inspected.isProjected ? (
              <>
                <span>预计剩余库存：<strong>{formatQuotaValue(inspected.balance, chartModel.unit)}</strong></span>
                <span>保守高耗下限：{formatQuotaValue(inspected.conservativeBalance, chartModel.unit)}</span>
                <span>乐观低耗上限：{formatQuotaValue(inspected.optimisticBalance, chartModel.unit)}</span>
                <span>推演日耗：{formatQuotaValue(inspected.secondaryCost, chartModel.unit)}/天</span>
              </>
            ) : (
              <>
                <span>当日库存水位：<strong>{formatQuotaValue(inspected.balance, chartModel.unit)}</strong></span>
                {chartModel.mode === 'aggregate' ? (
                  <>
                    <span>前端积分消耗：{Math.round(inspected.frontendCredits || 0).toLocaleString('zh-CN')} 积分（零售 {formatMoney(Math.round((inspected.primaryDemand || 0) * 100), currency)}）</span>
                    <span>上游实扣成本：{formatMoney(Math.round((inspected.secondaryCost || 0) * 100), currency)}</span>
                  </>
                ) : (
                  <>
                    <span>当日上游实耗：{formatQuotaValue(inspected.primaryDemand, chartModel.unit)}</span>
                    <span>对应前端积分：{Math.round(inspected.frontendCredits || 0).toLocaleString('zh-CN')} 积分</span>
                  </>
                )}
                {inspected.topupVal > 0 && (
                  <span>▲ 当日补货入账：{formatQuotaValue(inspected.topupVal, chartModel.unit)}</span>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ReplenishmentMiniGantt({ projection, leadTimeDays, latestBalance, unit }) {
  if (latestBalance === null && projection.daysToCritical === null) {
    return (
      <div className="sup-fc-gantt-box">
        <svg viewBox="0 0 200 12" className="sup-fc-gantt-svg" aria-hidden="true">
          <rect x="0" y="2" width="200" height="8" rx="4" className="sup-fc-gantt-bg" />
        </svg>
        <span className="sup-fc-gantt-caption">尚未采集余量基线</span>
      </div>
    );
  }

  // Horizon 21 days mapped onto 200px SVG bar
  const maxDays = 21;
  const critDays = projection.daysToCritical == null ? maxDays : Math.min(maxDays, Math.max(0, projection.daysToCritical));
  const orderDays = projection.recommendedOrderInDays == null ? maxDays : Math.min(maxDays, Math.max(0, projection.recommendedOrderInDays));

  const safeW = Math.round((orderDays / maxDays) * 200);
  const leadW = Math.max(0, Math.round(((critDays - orderDays) / maxDays) * 200));
  const dangerW = projection.daysToCritical !== null && projection.daysToCritical <= leadTimeDays ? Math.max(14, 200 - safeW - leadW) : 0;

  return (
    <div className="sup-fc-gantt-box">
      <svg viewBox="0 0 200 12" className="sup-fc-gantt-svg" aria-hidden="true">
        <rect x="0" y="2" width="200" height="8" rx="4" className="sup-fc-gantt-bg" />
        {safeW > 0 && <rect x="0" y="2" width={safeW} height="8" rx="3" className="sup-fc-gantt-safe" />}
        {leadW > 0 && <rect x={safeW} y="2" width={leadW} height="8" className="sup-fc-gantt-lead" />}
        {projection.urgency === 'immediate' && dangerW > 0 && (
          <rect x={safeW + leadW} y="2" width={Math.min(36, dangerW)} height="8" rx="3" className="sup-fc-gantt-crit" />
        )}
      </svg>
      <span className="sup-fc-gantt-caption">
        {projection.daysToCritical === null
          ? `当前零消耗（余 ${formatQuotaValue(latestBalance, unit)}）`
          : `距红线 ${projection.daysToCritical}d · 距断粮 ${projection.daysToExhaustion ?? '—'}d`}
      </span>
    </div>
  );
}
