import React, { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  LayoutGrid,
  List,
  Mail,
  Plus,
  RefreshCw,
  TrendingUp,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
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
  aistudio_daily_quota: '百度飞桨 AI Studio 每日免费配额自动重置 + Token 存活直检',
  deepseek_official: 'DeepSeek 官方 /user/balance 直查',
  moonshot_official: 'Kimi Coding Plan / Moonshot 官方配额与余额直查',
  zhipu_official: '智谱 BigModel / GLM Coding Plan 官方配额直查',
  openrouter_official: 'OpenRouter 官方 /api/v1/credits 直查',
  llmrouter_pat: 'LLMRouter 原生受限 PAT 渠道同步',
  apirouter_admin: 'APIRouter 原生配额探针同步',
  custom_http_probe: '通用 HTTP JSONPath 官方余额探针',
  ledger_deduction: '充值锚点 − 已结算用量精确核减',
  subscription_watch: '订阅套餐到期与通道熔断监控',
};

const ALERT_TIER = {
  critical: 0,
  sync_error: 1,
  warning: 2,
  healthy: 3,
  unconfigured: 3,
  disabled: 5,
};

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

const VALID_SUBPAGES = new Set(['accounts', 'replenish', 'forecast', 'ledger', 'alerts']);

const ERROR_MESSAGES = {
  invalid_supplier_slug: '供货商标识仅允许小写字母、数字、连字符或下划线（2-64位）。',
  supplier_slug_already_exists: '该供货商标识已存在，请更换唯一标识。',
  invalid_supplier_category_subtype_pair: '供应商一级分类与子类型不匹配（LLM 对应模型，API/MCP 对应数据或工具）。',
  invalid_topup_quota: '请输入官网实际到账的新增额度或盘点余量数值。',
  invalid_topup_paid_amount: '请填写在官网实际支付的金额、外部订单号或新到期日后再登记财务台账。',
  invalid_cloud_access_key_id: 'AccessKeyId 不能填写登录邮箱或包含空格（可能被浏览器自动填充了账号密码），请填写云控制台 RAM / IAM 创建的 AccessKey ID（如阿里云 LTAI5t...）。',
  incomplete_cloud_access_key_pair: '配置或更新云财务密钥时，请同时完整填写 AccessKeyId 与 AccessKeySecret（若无需修改请将两项均留空）。',
  invalid_alert_recipients: '请填写至少一个格式合法的告警收件邮箱。',
  probe_url_https_required: '探针地址须使用 HTTPS 协议。',
  probe_url_private_ip_blocked: '禁止探测内网保留或元数据地址。',
  supplier_has_paid_records: '该供货商已有实付充值财务记录，为保护采购与发票台账不可直接删除，可取消勾选「启用该供货商监控」将其停用。',
  operator_required: '需要平台管理员权限。',
};

function parseSubpageFromSearch(locationSearch) {
  if (!locationSearch) return 'accounts';
  const tab = new URLSearchParams(locationSearch).get('tab');
  return tab && VALID_SUBPAGES.has(tab) ? tab : 'accounts';
}

function formatQuotaValue(val, unit, supplierCtx = null) {
  if (val == null || Number.isNaN(Number(val))) {
    if (supplierCtx?.quotaKind === 'subscription_plan' && !supplierCtx?.supportsApiCalibration) {
      return '订阅套餐通道';
    }
    if (supplierCtx?.supportsApiCalibration && !supplierCtx?.autoCalibrateReady) {
      return '待配密钥取数';
    }
    if (supplierCtx?.autoCalibrateReady) {
      return '待一键校准';
    }
    return '待首次同步 / 校准';
  }
  const num = Number(val);
  const absNum = Math.abs(num);
  if (unit === 'CNY') {
    const maxFrac = absNum > 0 && absNum < 0.01 ? 4 : 2;
    return `¥${num.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: maxFrac })}`;
  }
  if (unit === 'USD') {
    const maxFrac = absNum > 0 && absNum < 0.01 ? 4 : 2;
    return `$${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: maxFrac })}`;
  }
  if (unit === '%') {
    const roundedPct = Math.round(num * 10) / 10;
    return `${roundedPct}%`;
  }
  if (absNum > 0 && absNum < 0.05) {
    return `< 0.1 ${unit}`;
  }
  if (absNum > 0 && absNum < 10 && Math.abs(num - Math.round(num)) >= 0.05) {
    return `${num.toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: 1 })} ${unit}`;
  }
  return `${Math.round(num).toLocaleString('zh-CN')} ${unit}`;
}

function formatRunwayDays(days, { withApprox = true } = {}) {
  if (days == null || Number.isNaN(Number(days))) return null;
  const num = Number(days);
  if (num > 365) return '> 365 天';
  const prefix = withApprox ? '约 ' : '';
  if (num >= 10) return `${prefix}${Math.round(num)} 天`;
  return `${prefix}${Math.round(num * 10) / 10} 天`;
}

function formatCompactDays(days) {
  if (days == null || Number.isNaN(Number(days))) return '—';
  const num = Number(days);
  if (num > 365) return '>365d';
  if (num >= 10) return `${Math.round(num)}d`;
  return `${Math.round(num * 10) / 10}d`;
}

function formatCalibrationModeLabel(s, { compact = false } = {}) {
  if (s.autoCalibrateReady) return '⚡ 接口自动校准';
  if (s.supportsApiCalibration) return compact ? '待配密钥' : '待配接口密钥';
  if (s.quotaKind === 'subscription_plan') return '套餐周期监控';
  return compact ? '锚点核减' : '锚点自动核减';
}

function humanizeSyncError(rawErr) {
  const s = String(rawErr || '').trim();
  if (!s) return '未知接口错误';
  if (/InvalidAccessKeyId/i.test(s)) {
    return `AccessKeyId 无效或不存在（请确认填写的是阿里云 RAM 生成的 LTAI... 密钥而非登录邮箱）：${s}`;
  }
  if (/SignatureDoesNotMatch|IncompleteSignature/i.test(s)) {
    return `AccessKeySecret 签名不匹配（请检查 Secret 是否复制完整、首尾无空格）：${s}`;
  }
  if (/NoPermission|Forbidden|NotAuthorized|UnauthorizedOperation/i.test(s)) {
    return `该子账号缺少财务只读权限（请为其授予 AliyunBSSReadOnlyAccess 或 BillingReadOnlyAccess 权限）：${s}`;
  }
  if (/InvalidCredential|InvalidAccessKey/i.test(s)) {
    return `访问密钥无效（请核对火山引擎 IAM AccessKeyId 与 SecretAccessKey）：${s}`;
  }
  if (/HTTP_401|401/i.test(s)) {
    return `API Key 鉴权未通过（401 Unauthorized，请检查密钥是否有效）：${s}`;
  }
  return s;
}

function describeClientConnectionTarget(collectorType, modalSup, form) {
  const cfg = modalSup?.collectorConfig ?? {};
  switch (collectorType) {
    case 'aliyun_bss':
      return {
        external: true,
        endpoint: `POST ${String(cfg.endpoint || 'https://business.aliyuncs.com').replace('://bssopenapi.aliyuncs.com', '://business.aliyuncs.com')}/ (Action=QueryAccountBalance)`,
        protocol: '阿里云官方费用中心 BssOpenApi · HMAC-SHA1 签名认证',
      };
    case 'volcengine_billing':
      return {
        external: true,
        endpoint: `GET ${String(cfg.endpoint || 'https://open.volcengineapi.com').replace(/\/+$/, '')}/?Action=QueryBalanceAcct&Version=2022-01-01`,
        protocol: '火山引擎官方账单中心 Billing V4 · HMAC-SHA256 签名认证',
      };
    case 'tencent_billing':
      return {
        external: true,
        endpoint: `POST ${cfg.endpoint || 'https://billing.tencentcloudapi.com'} (DescribeAccountBalance)`,
        protocol: '腾讯云官方账单中心 · TC3-HMAC-SHA256 签名认证',
      };
    case 'baidu_bce_billing':
      return {
        external: true,
        endpoint: `POST ${String(cfg.endpoint || 'https://billing.baidubce.com').replace(/\/+$/, '')}/v1/finance/cash/balance`,
        protocol: '百度智能云企业财务 BCE-AUTH-V1（注：仅查企业云现金，不可查 AI Studio 页数）',
      };
    case 'aistudio_daily_quota':
      return {
        external: true,
        endpoint: `GET ${cfg.endpoint || 'https://aistudio.baidu.com/llm/lmapi/v3/models'} (关联 OCR 服务 ${cfg.ocrUpstreamUrl || 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs'})`,
        protocol: `Bearer <AI Studio Access Token> 在线存活直检 + 每日 00:00 自动满额（${Number(form?.dailyLimit || cfg.dailyLimit || 20000).toLocaleString('zh-CN')} 页/天 − 今日已结算页数）`,
      };
    case 'deepseek_official':
      return {
        external: true,
        endpoint: `GET ${cfg.endpoint || 'https://api.deepseek.com/user/balance'}`,
        protocol: 'DeepSeek 官方余额接口 · Bearer API Key 直连',
      };
    case 'moonshot_official':
      return {
        external: true,
        endpoint: `GET ${String(cfg.codingBaseUrl || 'https://api.kimi.com/coding/v1').replace(/\/+$/, '')}/usages (+ /me) 或 ${cfg.endpoint || 'https://api.moonshot.cn/v1/users/me/balance'}`,
        protocol: 'Kimi Coding Plan (sk-kimi-*) / Moonshot 开放平台官方接口直连',
      };
    case 'zhipu_official':
      return {
        external: true,
        endpoint: `GET ${cfg.endpoint || 'https://open.bigmodel.cn/api/monitor/usage/quota/limit'}`,
        protocol: '智谱 BigModel / GLM Coding Plan 官方配额监控接口 · Bearer API Key 直连',
      };
    case 'openrouter_official':
      return {
        external: true,
        endpoint: `GET ${cfg.endpoint || 'https://openrouter.ai/api/v1/credits'}`,
        protocol: 'OpenRouter 官方额度接口 · Bearer API Key 直连',
      };
    case 'apirouter_admin':
      return {
        external: true,
        endpoint: `${modalSup?.connectionTarget?.endpointUrl || `内部 APIRouter /api/admin/overview (providerId=${form?.providerId || cfg.providerId || 'shibo'})`}`,
        protocol: '通过内部 APIRouter 网关托管密钥，实时探测上游接口（如世舶 /bid/account/resources）',
      };
    case 'llmrouter_pat':
      return {
        external: true,
        endpoint: modalSup?.connectionTarget?.endpointUrl || '内部 LLMRouter /api/channel/',
        protocol: '通过 LLMRouter 只读监控令牌同步网关渠道余额',
      };
    case 'custom_http_probe':
      return {
        external: Boolean(form?.probeUrl || cfg.url),
        endpoint: `GET ${form?.probeUrl || cfg.url || '（待填写余额探测 HTTPS URL）'}`,
        protocol: `自定义 HTTPS JSONPath 余额探测（路径：${form?.balancePath || cfg.balancePath || cfg.limitPath || '未填'}）`,
      };
    case 'subscription_watch':
      return {
        external: false,
        endpoint: '无外部供货商平台连接（不向供货商发送查账请求）',
        protocol: '仅在本地监控手工填写的套餐到期日与网关渠道熔断状态',
      };
    case 'ledger_deduction':
    default:
      return {
        external: false,
        endpoint: '无外部供货商平台连接（该供货商未开放余量查询 API，系统不会连接其后台）',
        protocol: `仅在 UniHub 本地结算账本（credit_holds）匹配路由 [${[...(cfg.routeIds || []), ...(cfg.routePrefixes || [])].join(', ') || modalSup?.slug}] 扣减初始锚点`,
      };
  }
}

function formatConfigCredentialSubtitle(modalSup, collectorType, providerId) {
  if (['ledger_deduction', 'subscription_watch'].includes(collectorType)) {
    return '无外部平台查账连接（本地账本核减，无需挂载外部密钥）';
  }
  if (collectorType === 'apirouter_admin') {
    return modalSup?.credentialsHint || `复用内部 APIRouter 网关已托管密钥 (providerId: ${providerId || modalSup?.collectorConfig?.providerId || 'shibo'})`;
  }
  if (collectorType === 'aistudio_daily_quota') {
    return modalSup?.credentialsHint
      ? `已加密挂载 AI Studio Token（${modalSup.credentialsHint}）· 每日 00:00 自动满额`
      : '每日 00:00 自动满额（可挂载 AI Studio Access Token 启用在线存活直检）';
  }
  return modalSup?.credentialsHint ? `已加密挂载凭证（${modalSup.credentialsHint}）` : '尚未挂载该平台查账密钥';
}

function buildPageNumbers(current, totalPages) {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, idx) => idx + 1);
  }
  const pages = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(totalPages - 1, current + 1);
  if (start > 2) pages.push('ellipsis-start');
  for (let p = start; p <= end; p++) pages.push(p);
  if (end < totalPages - 1) pages.push('ellipsis-end');
  pages.push(totalPages);
  return pages;
}

function SupplierPager({
  page,
  pageSize,
  total,
  unitLabel = '条',
  pageSizeOptions = [],
  onPageChange,
  onPageSizeChange,
  ariaLabel = '列表分页导航',
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIdx = total === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const endIdx = Math.min(total, safePage * pageSize);
  const pageItems = buildPageNumbers(safePage, totalPages);

  return (
    <nav className="sup-pager" aria-label={ariaLabel}>
      <div className="sup-pager-info">
        <span>
          共 <strong>{total}</strong> {unitLabel}
          {total > 0 ? ` · 当前显示第 ${startIdx}–${endIdx} ${unitLabel}` : ''}
        </span>
        <span className="sup-pager-sep">第 {safePage} / {totalPages} 页</span>
      </div>

      <div className="sup-pager-controls">
        {pageSizeOptions.length > 0 && onPageSizeChange && (
          <select
            className="sup-select sup-pager-size"
            aria-label={`每页显示${unitLabel}数`}
            value={pageSize}
            onChange={(e) => {
              onPageSizeChange(Number(e.target.value));
              onPageChange(1);
            }}
          >
            {pageSizeOptions.map((opt) => (
              <option key={opt} value={opt}>每页 {opt} {unitLabel}</option>
            ))}
          </select>
        )}

        <button
          type="button"
          className="admin-action sup-btn-sm"
          disabled={safePage <= 1}
          onClick={() => onPageChange(safePage - 1)}
        >
          上一页
        </button>

        <div className="sup-pager-nums">
          {pageItems.map((item) => (
            typeof item === 'string' ? (
              <span key={item} className="sup-pager-ellipsis" aria-hidden="true">…</span>
            ) : (
              <button
                key={item}
                type="button"
                className="sup-pager-num"
                aria-current={item === safePage ? 'page' : undefined}
                onClick={() => onPageChange(item)}
              >
                {item}
              </button>
            )
          ))}
        </div>

        <button
          type="button"
          className="admin-action sup-btn-sm"
          disabled={safePage >= totalPages}
          onClick={() => onPageChange(safePage + 1)}
        >
          下一页
        </button>
      </div>
    </nav>
  );
}

export function AdminSuppliersPage({ session, onNavigate, locationSearch = '' }) {
  return (
    <PlatformPage
      session={session}
      onNavigate={onNavigate}
      locationSearch={locationSearch}
      view={SuppliersAdminView}
    />
  );
}

function SuppliersAdminView({ session, onNavigate, locationSearch = '' }) {
  const [subpage, setSubpage] = useState(() => parseSubpageFromSearch(locationSearch));

  useEffect(() => {
    setSubpage(parseSubpageFromSearch(locationSearch));
  }, [locationSearch]);

  function switchSubpage(nextTab) {
    if (!VALID_SUBPAGES.has(nextTab)) return;
    setSubpage(nextTab);
    if (onNavigate) {
      const targetHref = nextTab === 'accounts' ? '/admin/suppliers' : `/admin/suppliers?tab=${nextTab}`;
      onNavigate(targetHref, { preserveScroll: true });
    }
  }

  // Core datasets
  const [dashboard, setDashboard] = useState(null);
  const [supplyDemand, setSupplyDemand] = useState(null);
  const [loading, setLoading] = useState(true);
  const [syncingAll, setSyncingAll] = useState(false);
  const [calibratingAll, setCalibratingAll] = useState(false);
  const [syncingId, setSyncingId] = useState('');
  const [calibratingId, setCalibratingId] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Subpage 1 (Accounts) filters, layout & pagination
  const [categoryTab, setCategoryTab] = useState('all'); // 'all' | 'llm' | 'api_mcp' | 'data_api' | 'mcp_server'
  const [riskFilter, setRiskFilter] = useState('all'); // 'all' | 'alert' | 'p0' | 'unconfigured'
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState('risk');
  const [accountsViewMode, setAccountsViewMode] = useState('cards'); // 'cards' | 'table'
  const [llmPage, setLlmPage] = useState(1);
  const [apiPage, setApiPage] = useState(1);
  const [sectionPageSize, setSectionPageSize] = useState(4);
  const [singleCatPage, setSingleCatPage] = useState(1);
  const [singleCatPageSize, setSingleCatPageSize] = useState(6);
  const [tablePage, setTablePage] = useState(1);
  const [tablePageSize, setTablePageSize] = useState(8);

  // Shared Scenario Simulator State (Subpage 2 Replenish & Subpage 3 Forecast)
  const [forecastScope, setForecastScope] = useState('scope:all');
  const [growthMultiplier, setGrowthMultiplier] = useState(1.0);
  const [leadTimeDays, setLeadTimeDays] = useState(3);
  const [targetBufferDays, setTargetBufferDays] = useState(30);
  const [burnBasis, setBurnBasis] = useState('peak');
  const [activeSlotIdx, setActiveSlotIdx] = useState(null);

  // Subpage 2 (Replenishment Schedule) filters & pagination
  const [replenishUrgency, setReplenishUrgency] = useState('all');
  const [replenishCat, setReplenishCat] = useState('all');
  const [replenishQuery, setReplenishQuery] = useState('');
  const [replenishPage, setReplenishPage] = useState(1);
  const [replenishPageSize, setReplenishPageSize] = useState(6);

  // Subpage 3 (Forecast App Drivers) pagination
  const [appDriversPage, setAppDriversPage] = useState(1);
  const [appDriversPageSize, setAppDriversPageSize] = useState(6);

  // Subpage 4 (Topup & Procurement Ledger) server-side filters & pagination
  const [ledgerCatFilter, setLedgerCatFilter] = useState('');
  const [ledgerSupplierFilter, setLedgerSupplierFilter] = useState('');
  const [ledgerInvoiceFilter, setLedgerInvoiceFilter] = useState('');
  const [ledgerActionFilter, setLedgerActionFilter] = useState('');
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ledgerPageSize, setLedgerPageSize] = useState(10);
  const [topupPageData, setTopupPageData] = useState({
    topups: [],
    total: 0,
    page: 1,
    pageSize: 10,
    totalPages: 1,
    hasNext: false,
    summary: { filteredPaidMinor: '0', pendingInvoiceCount: 0 },
  });
  const [ledgerLoading, setLedgerLoading] = useState(false);

  // Subpage 5 (Email Alerts & Channel Config) server-side filters & pagination
  const [alertCatFilter, setAlertCatFilter] = useState('');
  const [alertSupplierFilter, setAlertSupplierFilter] = useState('');
  const [alertLevelFilter, setAlertLevelFilter] = useState('');
  const [alertStatusFilter, setAlertStatusFilter] = useState('');
  const [alertsPage, setAlertsPage] = useState(1);
  const [alertsPageSize, setAlertsPageSize] = useState(10);
  const [alertPageData, setAlertPageData] = useState({
    events: [],
    total: 0,
    page: 1,
    pageSize: 10,
    totalPages: 1,
    hasNext: false,
    summary: { activeCount: 0, criticalActiveCount: 0 },
  });
  const [alertsLoading, setAlertsLoading] = useState(false);
  const [mailConfigOpen, setMailConfigOpen] = useState(false);

  // Modals
  const [topupModal, setTopupModal] = useState(null);
  const [configModal, setConfigModal] = useState(null);
  const [addModalOpen, setAddModalOpen] = useState(false);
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
    recommendedQuota: 0,
    recommendedCash: 0,
  });

  // Config form state
  const [confirmDeleteId, setConfirmDeleteId] = useState('');
  const [configModalError, setConfigModalError] = useState('');
  const [testingConn, setTestingConn] = useState(false);
  const [connTestResult, setConnTestResult] = useState(null);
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
    dailyLimit: '20000',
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

  function hydrateMailFormFromSettings(s) {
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
  }

  async function loadLedgerPage(silent = false) {
    if (!silent) setLedgerLoading(true);
    try {
      const qs = new URLSearchParams();
      if (ledgerCatFilter) qs.set('category', ledgerCatFilter);
      if (ledgerSupplierFilter) qs.set('supplierId', ledgerSupplierFilter);
      if (ledgerInvoiceFilter) qs.set('invoiceStatus', ledgerInvoiceFilter);
      if (ledgerActionFilter) qs.set('actionType', ledgerActionFilter);
      qs.set('page', String(ledgerPage));
      qs.set('pageSize', String(ledgerPageSize));
      const res = await apiRequest(`/api/admin/suppliers/topups?${qs.toString()}`);
      const d = res.data || {};
      const rows = d.topups ?? [];
      setTopupPageData({
        topups: rows,
        total: d.total ?? rows.length,
        page: d.page ?? ledgerPage,
        pageSize: d.pageSize ?? ledgerPageSize,
        totalPages: d.totalPages ?? 1,
        hasNext: Boolean(d.hasNext),
        summary: d.summary ?? { filteredPaidMinor: '0', pendingInvoiceCount: 0 },
      });
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || '读取采购台账数据失败，请刷新重试。');
    } finally {
      if (!silent) setLedgerLoading(false);
    }
  }

  async function loadAlertsPage(silent = false) {
    if (!silent) setAlertsLoading(true);
    try {
      const qs = new URLSearchParams();
      if (alertCatFilter) qs.set('category', alertCatFilter);
      if (alertSupplierFilter) qs.set('supplierId', alertSupplierFilter);
      if (alertLevelFilter) qs.set('level', alertLevelFilter);
      if (alertStatusFilter) qs.set('status', alertStatusFilter);
      qs.set('page', String(alertsPage));
      qs.set('pageSize', String(alertsPageSize));
      const res = await apiRequest(`/api/admin/suppliers/alerts?${qs.toString()}`);
      const d = res.data || {};
      const rows = d.events ?? [];
      setAlertPageData({
        events: rows,
        total: d.total ?? rows.length,
        page: d.page ?? alertsPage,
        pageSize: d.pageSize ?? alertsPageSize,
        totalPages: d.totalPages ?? 1,
        hasNext: Boolean(d.hasNext),
        summary: d.summary ?? { activeCount: 0, criticalActiveCount: 0 },
      });
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || '读取邮件预警记录失败，请刷新重试。');
    } finally {
      if (!silent) setAlertsLoading(false);
    }
  }

  async function loadAll(silent = false) {
    if (!silent) setLoading(true);
    setError('');
    try {
      const [dashRes, sdRes] = await Promise.all([
        apiRequest('/api/admin/suppliers'),
        apiRequest('/api/admin/suppliers/supply-demand?days=14').catch(() => ({ data: null })),
        loadLedgerPage(true),
        loadAlertsPage(true),
      ]);
      setDashboard(dashRes.data);
      if (!mailConfigOpen) {
        hydrateMailFormFromSettings(dashRes.data?.alertSettings);
      }
      if (sdRes?.data) setSupplyDemand(sdRes.data);
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || '读取供货商监控数据失败，请刷新重试。');
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    if (!loading) {
      loadLedgerPage();
    }
  }, [ledgerCatFilter, ledgerSupplierFilter, ledgerInvoiceFilter, ledgerActionFilter, ledgerPage, ledgerPageSize]);

  useEffect(() => {
    if (!loading) {
      loadAlertsPage();
    }
  }, [alertCatFilter, alertSupplierFilter, alertLevelFilter, alertStatusFilter, alertsPage, alertsPageSize]);

  // Reset client pages whenever filters change
  useEffect(() => {
    setLlmPage(1);
    setApiPage(1);
    setSingleCatPage(1);
    setTablePage(1);
  }, [categoryTab, riskFilter, searchQuery, sortBy]);

  useEffect(() => {
    setReplenishPage(1);
  }, [replenishUrgency, replenishCat, replenishQuery, growthMultiplier, leadTimeDays, targetBufferDays, burnBasis]);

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
      const ta = ALERT_TIER[a.healthStatus] ?? 4;
      const tb = ALERT_TIER[b.healthStatus] ?? 4;
      if (ta !== tb) return ta - tb;
      const riskCmp = (a.riskLevel || 'p2').localeCompare(b.riskLevel || 'p2');
      if (riskCmp !== 0) return riskCmp;
      const da = a.estimatedRunwayDays ?? 99999;
      const db = b.estimatedRunwayDays ?? 99999;
      if (da !== db) return da - db;
      if (a.healthStatus !== b.healthStatus) {
        return a.healthStatus === 'healthy' ? -1 : 1;
      }
      return a.name.localeCompare(b.name, 'zh-CN');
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

  const combinedTableFiltered = useMemo(() => {
    const base = suppliers.filter((s) => {
      if (categoryTab === 'llm') return s.category === 'llm';
      if (categoryTab === 'api_mcp') return s.category === 'api_mcp';
      if (categoryTab === 'data_api') return s.category === 'api_mcp' && s.subtype === 'data_api';
      if (categoryTab === 'mcp_server') return s.category === 'api_mcp' && s.subtype === 'mcp_server';
      return true;
    });
    return filterAndSort(base);
  }, [suppliers, categoryTab, riskFilter, searchQuery, sortBy]);

  // Live Replenishment Projections (shared across KPI badges, Replenish Subpage, and Forecast Subpage)
  const baseIso = supplyDemand?.generatedAt || '';
  const supplierForecasts = supplyDemand?.supplierForecasts ?? [];

  const allEvaluatedSuppliers = useMemo(() => {
    const source = supplierForecasts.length > 0 ? supplierForecasts : suppliers.filter((s) => s.enabled !== false);
    const list = source.map((s) => ({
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
  }, [supplierForecasts, suppliers, growthMultiplier, leadTimeDays, targetBufferDays, burnBasis, baseIso]);

  const urgentReplenishCount = allEvaluatedSuppliers.filter((s) => s.liveProj.urgency === 'immediate').length;
  const soonReplenishCount = allEvaluatedSuppliers.filter((s) => s.liveProj.urgency === 'soon').length;
  const needActionReplenishCount = urgentReplenishCount + soonReplenishCount;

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
        setError(`「${supplier.name}」接口校准失败：${humanizeSyncError(failItem.error)}`);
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
    const target = supplier || suppliers[0] || null;
    if (!target) return;
    const isApiReady = Boolean(target.autoCalibrateReady);
    const defaultAction = isApiReady
      ? (target.quotaKind === 'unit_pack' ? 'pack_purchase' : 'topup')
      : (target.latestBalance == null ? 'calibrate' : (target.quotaKind === 'unit_pack' ? 'pack_purchase' : 'topup'));
    setTopupModal(target);
    setTopupForm({
      actionType: prefill?.actionType || defaultAction,
      addedQuota: prefill?.addedQuota != null && prefill?.addedQuota !== '' ? String(prefill.addedQuota) : '',
      paidMajor: prefill?.paidMajor != null && prefill?.paidMajor !== ''
        ? String(prefill.paidMajor)
        : (!isApiReady && target.latestBalance == null ? '0' : ''),
      paymentMethod: '企业支付宝',
      externalRef: '',
      newExpiresAt: target.expiresAt ? target.expiresAt.slice(0, 10) : '',
      invoiceStatus: 'pending',
      note: prefill?.note || '',
      recommendedQuota: Number(prefill?.recommendedQuota) || 0,
      recommendedCash: Number(prefill?.recommendedCash) || 0,
    });
  }

  async function submitTopup(e) {
    e.preventDefault();
    if (!topupModal || modalBusy) return;
    setModalBusy(true);
    setError('');
    try {
      const isApiReady = Boolean(topupModal.autoCalibrateReady);
      const paidMinor = Math.max(0, Math.round((Number(topupForm.paidMajor) || 0) * 100));
      await apiRequest(`/api/admin/suppliers/${topupModal.id}/topups`, {
        method: 'POST',
        csrf: session.csrf,
        body: {
          actionType: isApiReady && topupForm.actionType === 'calibrate'
            ? (topupModal.quotaKind === 'unit_pack' ? 'pack_purchase' : 'topup')
            : topupForm.actionType,
          addedQuota: topupForm.addedQuota === '' ? (isApiReady ? '' : NaN) : Number(topupForm.addedQuota),
          paidAmountMinor: paidMinor,
          paidCurrency: currency,
          paymentMethod: topupForm.paymentMethod,
          externalRef: topupForm.externalRef,
          newExpiresAt: topupForm.newExpiresAt || null,
          invoiceStatus: paidMinor === 0 && topupForm.actionType === 'calibrate' ? 'na' : topupForm.invoiceStatus,
          note: topupForm.note,
          ...(isApiReady ? { syncLiveBalance: true, preserveLiveBalance: true } : {}),
        },
      });
      const targetName = topupModal.name;
      setTopupModal(null);
      await loadAll(true);
      setNotice(
        isApiReady
          ? `已从官方接口同步「${targetName}」最新真实余量，并将采购支出与发票状态记入台账。`
          : `已登记「${targetName}」官网到账额度并更新可用水位与预计可用天数。`,
      );
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || '登记采购台账或校准余量失败，请检查输入。');
    } finally {
      setModalBusy(false);
    }
  }

  async function handleResetBalance(targetSupplier) {
    if (!targetSupplier || modalBusy) return;
    setModalBusy(true);
    setError('');
    try {
      await apiRequest(`/api/admin/suppliers/${targetSupplier.id}/reset-balance`, {
        method: 'POST',
        csrf: session.csrf,
        body: { purgeZeroPaidCalibrations: true },
      });
      const targetName = targetSupplier.name;
      setTopupModal(null);
      setConfigModal(null);
      setConfirmDeleteId('');
      await loadAll(true);
      setNotice(`已清空「${targetName}」未核实的占位余量，恢复为待取数 / 待校准状态。`);
    } catch (err) {
      setError(ERROR_MESSAGES[err?.code] || '重置占位余量失败。');
    } finally {
      setModalBusy(false);
    }
  }

  function openConfig(supplier) {
    setConfigModal(supplier);
    setConfirmDeleteId('');
    setConfigModalError('');
    setConnTestResult(null);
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
      dailyLimit: String(supplier.collectorConfig?.dailyLimit ?? 20000),
    });
  }

  async function submitConfig(e) {
    e.preventDefault();
    if (!configModal || modalBusy) return;
    setError('');
    setConfigModalError('');

    const akTrim = configForm.accessKeyId.trim();
    const skTrim = configForm.accessKeySecret.trim();
    const isCloudAkMode = ['aliyun_bss', 'volcengine_billing', 'tencent_billing', 'baidu_bce_billing'].includes(configForm.collectorType);
    if (isCloudAkMode && (akTrim || skTrim)) {
      if (!akTrim || !skTrim) {
        setConfigModalError(ERROR_MESSAGES.incomplete_cloud_access_key_pair);
        return;
      }
      if (akTrim.includes('@') || /\s/.test(akTrim)) {
        setConfigModalError(ERROR_MESSAGES.invalid_cloud_access_key_id);
        return;
      }
    }

    setModalBusy(true);
    try {
      const credentials = {};
      if (akTrim && skTrim) {
        credentials.accessKeyId = akTrim;
        credentials.accessKeySecret = skTrim;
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
      if (configForm.collectorType === 'aistudio_daily_quota') {
        collectorConfig.dailyLimit = Math.max(1, Number(configForm.dailyLimit) || 20000);
      }

      const shouldAutoCalibrate = !['ledger_deduction', 'subscription_watch'].includes(configForm.collectorType)
        && (Object.keys(credentials).length > 0 || configModal.credentialsMounted || ['apirouter_admin', 'aistudio_daily_quota'].includes(configForm.collectorType) || Boolean(collectorConfig.url));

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
      const failItem = patchRes.data?.calibrationReport?.failed?.[0];
      const targetName = configForm.name;
      await loadAll(true);

      if (failItem) {
        const readable = humanizeSyncError(failItem.error);
        if (patchRes.data?.supplier) setConfigModal(patchRes.data.supplier);
        setConfigForm((prev) => ({ ...prev, accessKeyId: '', accessKeySecret: '', apiKey: '', pat: '' }));
        setConfigModalError(`配置已保存，但自动连接上游财务接口失败：${readable}`);
        setError(`「${targetName}」自动连接失败：${readable}`);
        return;
      }

      setConfigModal(null);
      setConfirmDeleteId('');
      setConfigModalError('');
      if (calItem) {
        setNotice(`已保存配置并成功连接「${targetName}」官方接口，当前真实余量：${formatQuotaValue(calItem.latestBalance, calItem.unit)}。`);
      } else {
        setNotice(`已保存「${targetName}」的采集配置与预警水位线。`);
      }
    } catch (err) {
      const msg = ERROR_MESSAGES[err?.code] || '保存供货商配置失败。';
      setConfigModalError(msg);
      setError(msg);
    } finally {
      setModalBusy(false);
    }
  }

  async function handleClearCredentials() {
    if (!configModal || modalBusy) return;
    setModalBusy(true);
    setError('');
    setConfigModalError('');
    try {
      const patchRes = await apiRequest(`/api/admin/suppliers/${configModal.id}`, {
        method: 'PATCH',
        csrf: session.csrf,
        body: { clearCredentials: true, autoCalibrate: false },
      });
      await loadAll(true);
      if (patchRes.data?.supplier) setConfigModal(patchRes.data.supplier);
      setConfigForm((prev) => ({ ...prev, accessKeyId: '', accessKeySecret: '', apiKey: '', pat: '' }));
      setNotice(`已清空「${configModal.name}」的已存密钥，您可以重新粘贴只读财务密钥。`);
      setConnTestResult(null);
    } catch (err) {
      setConfigModalError(ERROR_MESSAGES[err?.code] || '清空密钥失败。');
    } finally {
      setModalBusy(false);
    }
  }

  async function handleTestConnection() {
    if (!configModal || testingConn || modalBusy) return;
    setTestingConn(true);
    setConfigModalError('');
    try {
      const credentials = {};
      const akTrim = configForm.accessKeyId.trim();
      const skTrim = configForm.accessKeySecret.trim();
      if (akTrim || skTrim) {
        credentials.accessKeyId = akTrim;
        credentials.accessKeySecret = skTrim;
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
      if (configForm.collectorType === 'aistudio_daily_quota') {
        collectorConfig.dailyLimit = Math.max(1, Number(configForm.dailyLimit) || 20000);
      }

      const res = await apiRequest(`/api/admin/suppliers/${configModal.id}/test-connection`, {
        method: 'POST',
        csrf: session.csrf,
        body: {
          collectorType: configForm.collectorType,
          collectorConfig,
          ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
        },
      });
      setConnTestResult(res.data);
    } catch (err) {
      setConnTestResult({
        ok: false,
        connectedToExternalPlatform: false,
        error: ERROR_MESSAGES[err?.code] || '测试连接请求失败。',
      });
    } finally {
      setTestingConn(false);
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

  function jumpToMailSettings() {
    hydrateMailFormFromSettings(dashboard?.alertSettings);
    setMailConfigOpen(true);
    switchSubpage('alerts');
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
      setMailConfigOpen(false);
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
      await loadLedgerPage(true);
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

  function jumpToSupplierForecast(supId) {
    setForecastScope(`supplier:${supId}`);
    setActiveSlotIdx(null);
    switchSubpage('forecast');
  }

  function jumpToSupplierLedger(supId) {
    setLedgerSupplierFilter(supId);
    setLedgerCatFilter('');
    setLedgerPage(1);
    switchSubpage('ledger');
  }

  function triggerQuickReplenish(supBase, rec) {
    const fullSup = suppliers.find((s) => s.id === supBase.id) || supBase;
    if (fullSup.latestBalance == null) {
      openTopup(fullSup);
      return;
    }
    const isApiReady = Boolean(fullSup.autoCalibrateReady);
    openTopup(fullSup, {
      actionType: fullSup.quotaKind === 'unit_pack' ? 'pack_purchase' : 'topup',
      addedQuota: isApiReady ? '' : (rec.recommendedTopupQuota || ''),
      paidMajor: isApiReady ? '' : (rec.recommendedTopupCashCurrency || ''),
      recommendedQuota: rec.recommendedTopupQuota || 0,
      recommendedCash: rec.recommendedTopupCashCurrency || 0,
      note: rec.recommendedTopupQuota > 0
        ? `按动态供需预测补足 ${rec.targetBufferDays} 天安全库存（流量预期 ${rec.growthMultiplier}x）`
        : '',
    });
  }

  const summary = dashboard?.summary;
  const shortest = summary?.shortestRunway;
  const recipientsLabel = dashboard?.alertSettings?.recipients || 'ffdeml@gmail.com';
  const pendingInvoicesCount = topupPageData.summary?.pendingInvoiceCount ?? 0;
  const activeAlertsCount = summary?.activeAlertEventsCount ?? 0;
  const unsentAlertsCount = summary?.unsentActiveAlertCount ?? 0;

  return (
    <div className="admin-page ops-page sup-page">
      <Header
        title="供货商额度与充值"
        description={`当前部署区 ${session.region} / ${currency} · 分层分页管理供货商水位、补货排期、供需推演、采购台账与邮件预警`}
      >
        <button type="button" className="admin-action" onClick={jumpToMailSettings}>
          <Mail size={15} aria-hidden="true" />
          <span>邮件预警：{recipientsLabel}</span>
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

      {unsentAlertsCount > 0 && (
        <p role="alert" className="ops-feedback warn">
          有 {unsentAlertsCount} 条活跃预警的最近一次邮件发送尚未确认。请检查发信配置和投递记录。
          {' '}<button type="button" className="admin-action sup-btn-sm" onClick={jumpToMailSettings}>检查邮件设置</button>
        </p>
      )}
      {error && <p role="alert" className="ops-feedback warn">{error}</p>}
      {notice && <p role="status" className="ops-feedback">{notice}</p>}

      {/* Level 1: Interactive Executive KPI Overview Strip */}
      <section className="sup-kpi-grid" aria-label="供货商分类核心指标">
        <button
          type="button"
          className="sup-kpi-card sup-kpi-btn"
          data-cat="llm"
          data-active={subpage === 'accounts' && categoryTab === 'llm'}
          onClick={() => {
            setCategoryTab('llm');
            switchSubpage('accounts');
          }}
        >
          <div className="sup-kpi-head">
            <span>LLM 模型供应商</span>
            <span className="sup-tag" data-kind="llm_model">{summary?.llm?.total ?? '—'} 家</span>
          </div>
          <div className="sup-kpi-val" data-tone={summary?.llm?.critical > 0 ? 'critical' : summary?.llm?.warning > 0 ? 'warning' : 'healthy'}>
            {summary ? `${summary.llm.healthy} 正常 · ${summary.llm.warning + summary.llm.critical} 待关注` : '读取中…'}
          </div>
          <div className="sup-kpi-sub">
            {summary
              ? `近 24h 模型算力采购实耗 ${formatMoney(Math.round((summary.llm.burn24hCurrency || 0) * 100), currency)}`
              : '推理 / 向量 / 生图 / 视频 / OCR'}
          </div>
        </button>

        <button
          type="button"
          className="sup-kpi-card sup-kpi-btn"
          data-cat="api_mcp"
          data-active={subpage === 'accounts' && categoryTab === 'api_mcp'}
          onClick={() => {
            setCategoryTab('api_mcp');
            switchSubpage('accounts');
          }}
        >
          <div className="sup-kpi-head">
            <span>API 与 MCP 供应商</span>
            <span className="sup-tag" data-kind="data_api">{summary?.apiMcp?.total ?? '—'} 家</span>
          </div>
          <div className="sup-kpi-val" data-tone={summary?.apiMcp?.critical > 0 ? 'critical' : summary?.apiMcp?.warning > 0 ? 'warning' : 'healthy'}>
            {summary ? `${summary.apiMcp.healthy} 正常 · ${summary.apiMcp.warning + summary.apiMcp.critical} 待关注` : '读取中…'}
          </div>
          <div className="sup-kpi-sub">
            {summary
              ? `近 24h 数据与 MCP 实耗 ${formatMoney(Math.round((summary.apiMcp.burn24hCurrency || 0) * 100), currency)}`
              : '第三方数据 API 与托管 MCP 服务'}
          </div>
        </button>

        <button
          type="button"
          className="sup-kpi-card sup-kpi-btn"
          data-active={subpage === 'replenish'}
          onClick={() => switchSubpage('replenish')}
        >
          <div className="sup-kpi-head">
            <span>最短可用时长 &amp; 补货预警</span>
            {needActionReplenishCount > 0 && (
              <span className="sup-tag" data-health={urgentReplenishCount > 0 ? 'critical' : 'warning'}>
                {needActionReplenishCount} 家需补
              </span>
            )}
          </div>
          <div className="sup-kpi-val" data-tone={shortest?.healthStatus === 'critical' ? 'critical' : shortest?.healthStatus === 'warning' ? 'warning' : undefined}>
            {shortest ? formatRunwayDays(shortest.estimatedRunwayDays, { withApprox: false }) : '待采样'}
          </div>
          <div className="sup-kpi-sub">
            {shortest
              ? `[${shortest.category === 'llm' ? 'LLM' : 'API/MCP'}] ${shortest.name}（余 ${formatQuotaValue(shortest.latestBalance, shortest.unit, shortest)}）`
              : '点击进入补货排期表查看各货源建议补货日'}
          </div>
        </button>

        <button
          type="button"
          className="sup-kpi-card sup-kpi-btn"
          data-active={subpage === 'ledger'}
          onClick={() => switchSubpage('ledger')}
        >
          <div className="sup-kpi-head">
            <span>分类累计充值 &amp; 进项票</span>
            {pendingInvoicesCount > 0 && (
              <span className="sup-tag" data-health="warning">{pendingInvoicesCount} 待收票</span>
            )}
          </div>
          <div className="sup-kpi-val">
            {summary
              ? formatMoney((summary.topupPaidMinorByCategory.llm || 0) + (summary.topupPaidMinorByCategory.api_mcp || 0), currency)
              : '读取中…'}
          </div>
          <div className="sup-kpi-sub">
            {summary
              ? `LLM ${formatMoney(summary.topupPaidMinorByCategory.llm || 0, currency)} · API/MCP ${formatMoney(summary.topupPaidMinorByCategory.api_mcp || 0, currency)}`
              : '点击查看分类充值与采购发票台账'}
          </div>
        </button>
      </section>

      {/* Level 2: Primary 5-Subpage Tab Navigation Bar */}
      <nav className="sup-subnav" role="tablist" aria-label="供货商管理功能分页">
        {[
          {
            id: 'accounts',
            icon: Wallet,
            title: '供货商账户与水位',
            subtitle: '分类监控余额、实耗与直达充值',
            badge: counts.alert > 0 ? `${counts.alert} 预警` : `${counts.all} 家`,
            badgeTone: counts.alert > 0 ? 'warning' : 'muted',
          },
          {
            id: 'replenish',
            icon: CalendarClock,
            title: '补货排期与建议',
            subtitle: '21 天安全库存排期与一键补货',
            badge: needActionReplenishCount > 0 ? `${needActionReplenishCount} 需补` : '排期平稳',
            badgeTone: urgentReplenishCount > 0 ? 'critical' : soonReplenishCount > 0 ? 'warning' : 'healthy',
          },
          {
            id: 'forecast',
            icon: TrendingUp,
            title: '供需动态推演',
            subtitle: '前端消耗 vs 后端供应趋势模拟',
            badge: '14d+14d',
            badgeTone: 'muted',
          },
          {
            id: 'ledger',
            icon: FileSpreadsheet,
            title: '充值与采购台账',
            subtitle: '实付采购分账、盘点流水与发票',
            badge: pendingInvoicesCount > 0 ? `${pendingInvoicesCount} 待收票` : `${topupPageData.total} 笔`,
            badgeTone: pendingInvoicesCount > 0 ? 'warning' : 'muted',
          },
          {
            id: 'alerts',
            icon: Bell,
            title: '邮件预警与通知',
            subtitle: '告警回执、静默确认与发信设置',
            badge: activeAlertsCount > 0 ? `${activeAlertsCount} 活跃` : '正常',
            badgeTone: activeAlertsCount > 0 ? 'critical' : 'healthy',
          },
        ].map((item) => {
          const Icon = item.icon;
          const selected = subpage === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={selected}
              className="sup-subnav-tab"
              onClick={() => switchSubpage(item.id)}
            >
              <div className="sup-subnav-top">
                <span className="sup-subnav-title">
                  <Icon size={15} aria-hidden="true" />
                  <span>{item.title}</span>
                </span>
                <span
                  className="sup-tag"
                  data-health={item.badgeTone !== 'muted' ? item.badgeTone : undefined}
                  data-tone={item.badgeTone === 'muted' ? 'muted' : undefined}
                >
                  {item.badge}
                </span>
              </div>
              <span className="sup-subnav-desc">{item.subtitle}</span>
            </button>
          );
        })}
      </nav>

      {/* ==================== SUBPAGE 1: SUPPLIER ACCOUNTS & QUOTA ==================== */}
      {subpage === 'accounts' && (
        <AccountsSubpage
          loading={loading}
          counts={counts}
          categoryTab={categoryTab}
          setCategoryTab={setCategoryTab}
          riskFilter={riskFilter}
          setRiskFilter={setRiskFilter}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          sortBy={sortBy}
          setSortBy={setSortBy}
          viewMode={accountsViewMode}
          setViewMode={setAccountsViewMode}
          llmFiltered={llmFiltered}
          apiMcpFiltered={apiMcpFiltered}
          combinedTableFiltered={combinedTableFiltered}
          llmPage={llmPage}
          setLlmPage={setLlmPage}
          apiPage={apiPage}
          setApiPage={setApiPage}
          sectionPageSize={sectionPageSize}
          setSectionPageSize={setSectionPageSize}
          singleCatPage={singleCatPage}
          setSingleCatPage={setSingleCatPage}
          singleCatPageSize={singleCatPageSize}
          setSingleCatPageSize={setSingleCatPageSize}
          tablePage={tablePage}
          setTablePage={setTablePage}
          tablePageSize={tablePageSize}
          setTablePageSize={setTablePageSize}
          syncingId={syncingId}
          calibratingId={calibratingId}
          onSyncOne={handleSyncOne}
          onAutoCalibrateOne={handleAutoCalibrateOne}
          onOpenTopup={openTopup}
          onOpenConfig={openConfig}
          onOpenAdd={() => setAddModalOpen(true)}
          onJumpForecast={jumpToSupplierForecast}
          onJumpLedger={jumpToSupplierLedger}
        />
      )}

      {/* ==================== SUBPAGE 2: REPLENISHMENT SCHEDULE & PLANNER ==================== */}
      {subpage === 'replenish' && (
        <ReplenishmentSubpage
          evaluatedSuppliers={allEvaluatedSuppliers}
          suppliers={suppliers}
          currency={currency}
          growthMultiplier={growthMultiplier}
          setGrowthMultiplier={setGrowthMultiplier}
          leadTimeDays={leadTimeDays}
          setLeadTimeDays={setLeadTimeDays}
          targetBufferDays={targetBufferDays}
          setTargetBufferDays={setTargetBufferDays}
          burnBasis={burnBasis}
          setBurnBasis={setBurnBasis}
          urgencyFilter={replenishUrgency}
          setUrgencyFilter={setReplenishUrgency}
          catFilter={replenishCat}
          setCatFilter={setReplenishCat}
          query={replenishQuery}
          setQuery={setReplenishQuery}
          page={replenishPage}
          setPage={setReplenishPage}
          pageSize={replenishPageSize}
          setPageSize={setReplenishPageSize}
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
          onQuickReplenish={triggerQuickReplenish}
          onJumpForecast={jumpToSupplierForecast}
        />
      )}

      {/* ==================== SUBPAGE 3: DYNAMIC SUPPLY-DEMAND FORECAST ==================== */}
      {subpage === 'forecast' && (
        <SupplyDemandForecastSubpage
          supplyDemand={supplyDemand}
          evaluatedSuppliers={allEvaluatedSuppliers}
          suppliers={suppliers}
          currency={currency}
          targetScope={forecastScope}
          setTargetScope={setForecastScope}
          growthMultiplier={growthMultiplier}
          setGrowthMultiplier={setGrowthMultiplier}
          leadTimeDays={leadTimeDays}
          setLeadTimeDays={setLeadTimeDays}
          targetBufferDays={targetBufferDays}
          setTargetBufferDays={setTargetBufferDays}
          burnBasis={burnBasis}
          setBurnBasis={setBurnBasis}
          activeSlotIdx={activeSlotIdx}
          setActiveSlotIdx={setActiveSlotIdx}
          appDriversPage={appDriversPage}
          setAppDriversPage={setAppDriversPage}
          appDriversPageSize={appDriversPageSize}
          setAppDriversPageSize={setAppDriversPageSize}
          onSwitchToReplenish={() => switchSubpage('replenish')}
          onOpenConfig={(supBase) => {
            const fullSup = suppliers.find((s) => s.id === supBase.id) || supBase;
            openConfig(fullSup);
          }}
          onQuickReplenish={triggerQuickReplenish}
        />
      )}

      {/* ==================== SUBPAGE 4: TOPUP & PROCUREMENT LEDGER ==================== */}
      {subpage === 'ledger' && (
        <LedgerSubpage
          summary={summary}
          suppliers={suppliers}
          currency={currency}
          loading={ledgerLoading}
          pageData={topupPageData}
          catFilter={ledgerCatFilter}
          setCatFilter={(v) => { setLedgerCatFilter(v); setLedgerPage(1); }}
          supplierFilter={ledgerSupplierFilter}
          setSupplierFilter={(v) => { setLedgerSupplierFilter(v); setLedgerPage(1); }}
          invoiceFilter={ledgerInvoiceFilter}
          setInvoiceFilter={(v) => { setLedgerInvoiceFilter(v); setLedgerPage(1); }}
          actionFilter={ledgerActionFilter}
          setActionFilter={(v) => { setLedgerActionFilter(v); setLedgerPage(1); }}
          page={ledgerPage}
          setPage={setLedgerPage}
          pageSize={ledgerPageSize}
          setPageSize={setLedgerPageSize}
          onToggleInvoice={handleToggleInvoice}
          onOpenRecordTopup={() => {
            const preselected = ledgerSupplierFilter
              ? suppliers.find((s) => s.id === ledgerSupplierFilter)
              : suppliers[0];
            openTopup(preselected);
          }}
        />
      )}

      {/* ==================== SUBPAGE 5: EMAIL ALERTS & NOTIFICATION SETTINGS ==================== */}
      {subpage === 'alerts' && (
        <AlertsSubpage
          alertSettings={dashboard?.alertSettings}
          suppliers={suppliers}
          loading={alertsLoading}
          pageData={alertPageData}
          catFilter={alertCatFilter}
          setCatFilter={(v) => { setAlertCatFilter(v); setAlertsPage(1); }}
          supplierFilter={alertSupplierFilter}
          setSupplierFilter={(v) => { setAlertSupplierFilter(v); setAlertsPage(1); }}
          levelFilter={alertLevelFilter}
          setLevelFilter={(v) => { setAlertLevelFilter(v); setAlertsPage(1); }}
          statusFilter={alertStatusFilter}
          setStatusFilter={(v) => { setAlertStatusFilter(v); setAlertsPage(1); }}
          page={alertsPage}
          setPage={setAlertsPage}
          pageSize={alertsPageSize}
          setPageSize={setAlertsPageSize}
          mailConfigOpen={mailConfigOpen}
          setMailConfigOpen={(open) => {
            if (open) hydrateMailFormFromSettings(dashboard?.alertSettings);
            setMailConfigOpen(open);
          }}
          mailForm={mailForm}
          setMailForm={setMailForm}
          modalBusy={modalBusy}
          onSubmitMailSettings={submitMailSettings}
          onSendTestMail={handleSendTestMail}
          onAckAlert={handleAckAlert}
        />
      )}

      {/* Modal 1: Two-Step Official Recharge Guide & Procurement Bookkeeping / Calibration */}
      {topupModal && (
        <div className="sup-modal-backdrop" role="dialog" aria-modal="true" aria-label="登记供货商充值或校准">
          <form className="sup-modal" onSubmit={submitTopup}>
            <div className="sup-modal-head">
              <div>
                <h3>
                  {topupModal.autoCalibrateReady
                    ? `官网充值指引 & 采购发票登记 · ${topupModal.name}`
                    : `官网充值指引 & 线下到账登记 / 校准 · ${topupModal.name}`}
                </h3>
                <p>[{SUBTYPE_LABELS[topupModal.subtype]}] 当前余量：{formatQuotaValue(topupModal.latestBalance, topupModal.unit, topupModal)}</p>
              </div>
              <button type="button" className="admin-action quiet sup-btn-sm" onClick={() => setTopupModal(null)} aria-label="关闭弹窗"><X size={16} /></button>
            </div>
            {suppliers.length > 1 && (
              <label className="admin-field">
                <span>目标供货商账户</span>
                <select
                  className="sup-select"
                  value={topupModal.id}
                  onChange={(e) => {
                    const nextSup = suppliers.find((s) => s.id === e.target.value);
                    if (nextSup) openTopup(nextSup);
                  }}
                >
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      [{s.category === 'llm' ? 'LLM' : 'API/MCP'}] {s.name}（{s.unit}）
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="sup-flow-steps">
              <div className="sup-step-card" data-step="1">
                <div className="sup-step-head">
                  <div className="sup-step-title">
                    <span className="sup-step-pill">第一步 · 官网实付</span>
                    <span>前往供货商官方平台完成真实支付或买包</span>
                  </div>
                  {topupModal.rechargeUrl && (
                    <a
                      href={topupModal.rechargeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="admin-action primary sup-btn-sm"
                    >
                      前往官方充值控制台 ↗
                    </a>
                  )}
                </div>
                <p className="sup-step-desc">
                  注：本系统不直接发起线上扣款，上游平台亦未开放 API 自动买包接口；所有资金充值与资源包采购均须在供货商官网完成（公有云可在其财务中心签约企业支付宝余额自动代扣）。
                </p>
                {topupForm.recommendedQuota > 0 && (
                  <div className="sup-step-rec">
                    建议官网采购量：+{formatQuotaValue(topupForm.recommendedQuota, topupModal.unit)}
                    {topupForm.recommendedCash > 0 && topupModal.unit !== currency
                      ? `（预估支出约 ${formatMoney(Math.round(topupForm.recommendedCash * 100), currency)}）`
                      : ''}
                  </div>
                )}
              </div>

              {topupModal.autoCalibrateReady ? (
                <div className="sup-step-card" data-step="2" data-mode="api">
                  <div className="sup-step-head">
                    <div className="sup-step-title">
                      <span className="sup-step-pill">第二步 · 同步与记票</span>
                      <span>⚡ 已接通官方实时余量接口（余量以官方接口为准，不手工虚增）</span>
                    </div>
                    <button
                      type="button"
                      className="admin-action sup-btn-sm"
                      disabled={modalBusy || calibratingId === topupModal.id}
                      onClick={async () => {
                        const target = topupModal;
                        setTopupModal(null);
                        await handleAutoCalibrateOne(target);
                      }}
                    >
                      已在官网付款 · 仅同步最新余量
                    </button>
                  </div>
                  <p className="sup-step-desc">
                    官网付款后点击上方按钮即可实时拉取最新余量（后台每 15 分钟亦会自动巡检感知到账）。若需统计采购现金支出或跟进待收进项发票，请填写下方实际付款信息并提交。
                  </p>
                </div>
              ) : (
                <div className="sup-step-card" data-step="2" data-mode="manual">
                  <div className="sup-step-head">
                    <div className="sup-step-title">
                      <span className="sup-step-pill">第二步 · 到账回填</span>
                      <span>已在官网实际到账后，录入本地监控锚点与财务发票台账</span>
                    </div>
                    {topupModal.supportsApiCalibration && (
                      <button
                        type="button"
                        className="admin-action sup-btn-sm"
                        disabled={modalBusy}
                        onClick={() => {
                          const target = topupModal;
                          setTopupModal(null);
                          openConfig(target);
                        }}
                      >
                        改配官方财务密钥（免手工记账）
                      </button>
                    )}
                  </div>
                  <p className="sup-step-desc">
                    {topupModal.supportsApiCalibration
                      ? '提示：推荐挂载只读财务密钥自动同步真实余额；手工录入仅更新本地监控基线，请务必确认官网已实际到账后再提交。'
                      : '提示：该供货商未开放余额查询 API，由 UniHub 按「录入基线 − 已结算实耗」实时核减。请务必确认已在官网购买到账或核对官网真实余量后再录入。'}
                  </p>
                </div>
              )}
            </div>

            {topupModal.autoCalibrateReady ? (
              <div className="sup-form-grid">
                <label className="admin-field">
                  <span>采购台账类型</span>
                  <select
                    className="sup-select"
                    value={topupForm.actionType === 'calibrate' ? (topupModal.quotaKind === 'unit_pack' ? 'pack_purchase' : 'topup') : topupForm.actionType}
                    onChange={(e) => setTopupForm({ ...topupForm, actionType: e.target.value })}
                  >
                    <option value="pack_purchase">官网购买资源包 / 续订配额</option>
                    <option value="topup">官网账户现金充值</option>
                  </select>
                </label>
                <label className="admin-field">
                  <span>本次官网实付现金（{currency} 元，必填）</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    placeholder="填官网实际付款金额，如 200"
                    value={topupForm.paidMajor}
                    onChange={(e) => setTopupForm({ ...topupForm, paidMajor: e.target.value })}
                  />
                </label>
                <label className="admin-field">
                  <span>进项发票状态</span>
                  <select
                    className="sup-select"
                    value={topupForm.invoiceStatus}
                    onChange={(e) => setTopupForm({ ...topupForm, invoiceStatus: e.target.value })}
                  >
                    <option value="pending">待收进项发票（跟进催票）</option>
                    <option value="received">已收到进项发票</option>
                    <option value="na">无需开票</option>
                  </select>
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
                  <span>官网购入规格备注（{topupModal.unit}，可选，不虚增接口余量）</span>
                  <input
                    type="number"
                    step="0.0001"
                    min="0"
                    placeholder="留空则按接口实测增量记录"
                    value={topupForm.addedQuota}
                    onChange={(e) => setTopupForm({ ...topupForm, addedQuota: e.target.value })}
                  />
                </label>
                <label className="admin-field">
                  <span>外部充值单号 / 合同号（可选）</span>
                  <input
                    type="text"
                    placeholder="如官网订单流水号"
                    value={topupForm.externalRef}
                    onChange={(e) => setTopupForm({ ...topupForm, externalRef: e.target.value })}
                  />
                </label>
              </div>
            ) : (
              <div className="sup-form-grid">
                <label className="admin-field">
                  <span>线下登记类型</span>
                  <select
                    className="sup-select"
                    value={topupForm.actionType}
                    onChange={(e) => setTopupForm({ ...topupForm, actionType: e.target.value })}
                  >
                    <option value="topup">已在官网充值（在现有锚点上累加）</option>
                    <option value="pack_purchase">已在官网新购资源包（在现有锚点上累加）</option>
                    <option value="calibrate">核对官网当前实际余量（重置锚点）</option>
                  </select>
                </label>
                <label className="admin-field">
                  <span>{topupForm.actionType === 'calibrate' ? `官网当前实际可用余量 (${topupModal.unit})` : `官网本次到账新增额度 (${topupModal.unit})`}</span>
                  <input
                    type="number"
                    step="0.0001"
                    required
                    placeholder={topupForm.actionType === 'calibrate' ? `请输入官网实测剩余 ${topupModal.unit}` : `请输入官网实际购买 ${topupModal.unit}`}
                    value={topupForm.addedQuota}
                    onChange={(e) => setTopupForm({ ...topupForm, addedQuota: e.target.value })}
                  />
                </label>
                <label className="admin-field">
                  <span>本次官网实付现金（{currency} 元）</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="盘点校准填 0，新购填实付金额"
                    value={topupForm.paidMajor}
                    onChange={(e) => setTopupForm({ ...topupForm, paidMajor: e.target.value })}
                  />
                </label>
                <label className="admin-field">
                  <span>进项发票状态</span>
                  <select
                    className="sup-select"
                    value={topupForm.invoiceStatus}
                    onChange={(e) => setTopupForm({ ...topupForm, invoiceStatus: e.target.value })}
                  >
                    <option value="pending">待收进项发票（跟进催票）</option>
                    <option value="received">已收到进项发票</option>
                    <option value="na">无需开票</option>
                  </select>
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
                    placeholder="如官网订单流水号"
                    value={topupForm.externalRef}
                    onChange={(e) => setTopupForm({ ...topupForm, externalRef: e.target.value })}
                  />
                </label>
              </div>
            )}
            <label className="admin-field">
              <span>采购 / 盘点备注（可选，记入台账）</span>
              <input
                type="text"
                placeholder="如季度框架增购、财务对公打款说明"
                value={topupForm.note}
                onChange={(e) => setTopupForm({ ...topupForm, note: e.target.value })}
              />
            </label>
            <div className="sup-modal-foot-split">
              <div className="sup-modal-foot-group">
                {topupModal.latestBalance != null && !topupModal.autoCalibrateReady && (
                  <button
                    type="button"
                    className="admin-action sup-btn-sm sup-btn-danger"
                    disabled={modalBusy}
                    onClick={() => handleResetBalance(topupModal)}
                  >
                    重置为待校准
                  </button>
                )}
              </div>
              <div className="sup-modal-foot-group">
                <button type="button" className="admin-action" onClick={() => setTopupModal(null)}>取消</button>
                <button type="submit" className="admin-action primary" disabled={modalBusy}>
                  {modalBusy
                    ? '正在处理…'
                    : topupModal.autoCalibrateReady
                      ? '同步官网余量并登记财务台账'
                      : '确认已在官网到账 · 入账并重算水位'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Modal 2: Config Credentials, Thresholds & Trend */}
      {configModal && (() => {
        const liveConnInfo = describeClientConnectionTarget(configForm.collectorType, configModal, configForm);
        const hasLastReceipt = configModal.extraQuota && Object.keys(configModal.extraQuota).length > 0;
        return (
        <div className="sup-modal-backdrop" role="dialog" aria-modal="true" aria-label="供货商采集配置与趋势">
          <form className="sup-modal" autoComplete="off" onSubmit={submitConfig}>
            <div className="sup-modal-head">
              <div>
                <h3>{configModal.name} · 高稳采集配置与水位趋势</h3>
                <p>
                  [{SUBTYPE_LABELS[configModal.subtype]}] 标识：<code>{configModal.slug}</code> · {formatConfigCredentialSubtitle(configModal, configForm.collectorType, configForm.providerId)}
                </p>
              </div>
              <button type="button" className="admin-action quiet sup-btn-sm" onClick={() => setConfigModal(null)} aria-label="关闭弹窗"><X size={16} /></button>
            </div>

            {(configModalError || configModal.lastSyncError) && (
              <div className="sup-error-line" role="alert">
                {configModalError || `最近连接报错：${humanizeSyncError(configModal.lastSyncError)}`}
              </div>
            )}

            <div className="sup-conn-box" data-external={String(liveConnInfo.external)}>
              <div className="sup-step-head">
                <div className="sup-step-title">
                  <span className="sup-step-pill">
                    {liveConnInfo.external ? '平台连接链路' : '本地核减模式（无外部连接）'}
                  </span>
                  <span>
                    {liveConnInfo.external
                      ? '实际直连端点、鉴权凭据与上游实时回执核验'
                      : '诚实说明：此采集方式不连接供货商后台，仅按本地已结算账单扣减'}
                  </span>
                </div>
                <button
                  type="button"
                  className="admin-action sup-btn-sm"
                  disabled={testingConn || modalBusy}
                  onClick={handleTestConnection}
                >
                  {testingConn
                    ? '正在实测请求…'
                    : liveConnInfo.external
                      ? '测试平台连通性 & 查看原始回执'
                      : '核验本地账本匹配规则'}
                </button>
              </div>

              <div className="sup-conn-kv">
                <div><strong>目标地址：</strong><code>{liveConnInfo.endpoint}</code></div>
                <div><strong>鉴权与原理：</strong>{liveConnInfo.protocol}</div>
                <div><strong>当前凭据状态：</strong>{formatConfigCredentialSubtitle(configModal, configForm.collectorType, configForm.providerId)}</div>
              </div>

              {connTestResult ? (
                <pre
                  className="sup-conn-receipt"
                  data-ok={String(Boolean(connTestResult.ok))}
                  data-external={String(Boolean(connTestResult.connectedToExternalPlatform))}
                >
                  {connTestResult.ok
                    ? connTestResult.connectedToExternalPlatform
                      ? `✓ 实测直连供货商接口成功（耗时 ${connTestResult.latencyMs} ms · ${connTestResult.credentialsSource}）\n实时返回余量：${formatQuotaValue(connTestResult.balance, connTestResult.unit)}\n上游原始核验回执：${JSON.stringify(connTestResult.verifiedReceipt, null, 2)}`
                      : `ℹ️ 本地账本规则核验通过（此模式无外部平台连接 · 耗时 ${connTestResult.latencyMs} ms）\n核验详情：${JSON.stringify(connTestResult.verifiedReceipt, null, 2)}`
                    : `✕ 连接测试未通过：${humanizeSyncError(connTestResult.error)}`}
                </pre>
              ) : (hasLastReceipt && liveConnInfo.external && configModal.latestBalance != null) ? (
                <pre className="sup-conn-receipt" data-ok="true" data-external="true">
                  {`最近一次同步自上游接口的真实回执（${configModal.lastSyncedAt ? formatDateTime(configModal.lastSyncedAt) : '已同步'}）：\n${JSON.stringify(configModal.extraQuota, null, 2)}`}
                </pre>
              ) : null}
            </div>

            <SnapshotTrendChart key={configModal.id} supplierId={configModal.id} unit={configModal.unit} />

            {['aliyun_bss', 'volcengine_billing'].includes(configForm.collectorType) && (
              <div className="sup-step-card" data-step="1">
                <div className="sup-step-head">
                  <div className="sup-step-title">
                    <span className="sup-step-pill">只读财务密钥说明</span>
                    <span>
                      {configForm.collectorType === 'aliyun_bss'
                        ? '请填写阿里云 RAM AccessKey（LTAI 开头），切勿填写控制台登录邮箱或登录密码'
                        : '请填写火山引擎 IAM 只读财务密钥，切勿填写登录邮箱或登录密码'}
                    </span>
                  </div>
                  <div className="sup-modal-foot-group">
                    {configModal.credentialsHint && (
                      <button
                        type="button"
                        className="admin-action sup-btn-sm sup-btn-danger"
                        disabled={modalBusy}
                        onClick={handleClearCredentials}
                      >
                        清空当前已存密钥
                      </button>
                    )}
                    <a
                      href={
                        configForm.collectorType === 'aliyun_bss'
                          ? 'https://ram.console.aliyun.com/users'
                          : 'https://console.volcengine.com/iam/keymanage/'
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      className="admin-action sup-btn-sm"
                    >
                      {configForm.collectorType === 'aliyun_bss' ? '打开阿里云 RAM 控制台 ↗' : '打开火山 IAM 密钥页 ↗'}
                    </a>
                  </div>
                </div>
                <p className="sup-step-desc">
                  {configForm.collectorType === 'aliyun_bss'
                    ? '获取步骤：① 在阿里云「RAM 访问控制 -> 用户」新建子账号并勾选 OpenAPI 调用访问；② 复制生成的 AccessKey ID（形如 LTAI5t...）与 Secret；③ 为该用户添加权限「AliyunBSSReadOnlyAccess」（只读管理费用权限，不可操作任何云资源）。'
                    : '获取步骤：在火山引擎「访问控制 IAM -> 密钥管理」为只读子用户创建 AccessKeyId 与 SecretAccessKey，并授予「BillingReadOnlyAccess」财务只读策略。'}
                </p>
              </div>
            )}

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
                    <span>只读财务 AccessKeyId / SecretId（如 LTAI5t...，留空保持原值）</span>
                    <input
                      type="text"
                      name="sup_readonly_ak_id"
                      autoComplete="off"
                      spellCheck={false}
                      data-1p-ignore="true"
                      data-lpignore="true"
                      placeholder={configModal.credentialsHint || '如 LTAI5t...（切勿填登录邮箱）'}
                      value={configForm.accessKeyId}
                      onChange={(e) => setConfigForm({ ...configForm, accessKeyId: e.target.value })}
                    />
                  </label>
                  <label className="admin-field">
                    <span>只读财务 AccessKeySecret / SecretKey（留空保持原值）</span>
                    <input
                      type="password"
                      name="sup_readonly_ak_secret"
                      autoComplete="new-password"
                      data-1p-ignore="true"
                      data-lpignore="true"
                      placeholder="填写 RAM AccessKeySecret（AES-256-GCM 加密存储）"
                      value={configForm.accessKeySecret}
                      onChange={(e) => setConfigForm({ ...configForm, accessKeySecret: e.target.value })}
                    />
                  </label>
                </>
              )}

              {configForm.collectorType === 'aistudio_daily_quota' && (
                <>
                  <label className="admin-field">
                    <span>每日自动重置免费配额上限（{configModal.unit}/天）</span>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      required
                      value={configForm.dailyLimit}
                      onChange={(e) => setConfigForm({ ...configForm, dailyLimit: e.target.value })}
                    />
                  </label>
                  <label className="admin-field">
                    <span>飞桨 AI Studio Access Token（在线存活直检，留空保持原值）</span>
                    <input
                      type="password"
                      name="sup_readonly_api_key"
                      autoComplete="new-password"
                      data-1p-ignore="true"
                      data-lpignore="true"
                      placeholder={configModal.credentialsHint || 'AI Studio Access Token'}
                      value={configForm.apiKey}
                      onChange={(e) => setConfigForm({ ...configForm, apiKey: e.target.value })}
                    />
                  </label>
                </>
              )}

              {['deepseek_official', 'moonshot_official', 'zhipu_official', 'openrouter_official', 'custom_http_probe'].includes(configForm.collectorType) && (
                <label className={`admin-field ${configForm.collectorType === 'custom_http_probe' ? 'sup-field-span2' : 'sup-field-span2'}`}>
                  <span>官方余额 / 配额查询 API Key（支持 Coding Plan Key，留空保持原值）</span>
                  <input
                    type="password"
                    name="sup_readonly_api_key"
                    autoComplete="new-password"
                    data-1p-ignore="true"
                    data-lpignore="true"
                    placeholder={configModal.credentialsHint || 'Bearer API Key'}
                    value={configForm.apiKey}
                    onChange={(e) => setConfigForm({ ...configForm, apiKey: e.target.value })}
                  />
                </label>
              )}

              {configForm.collectorType === 'llmrouter_pat' && (
                <label className="admin-field sup-field-span2">
                  <span>LLMRouter 只读运维 PAT（留空复用全局配置）</span>
                  <input
                    type="password"
                    name="sup_readonly_pat"
                    autoComplete="new-password"
                    data-1p-ignore="true"
                    data-lpignore="true"
                    placeholder="channel:read 权限令牌"
                    value={configForm.pat}
                    onChange={(e) => setConfigForm({ ...configForm, pat: e.target.value })}
                  />
                </label>
              )}

              {configForm.collectorType === 'apirouter_admin' && (
                <label className="admin-field sup-field-span2">
                  <span>绑定 APIRouter 上游 Provider ID（如 shibo）</span>
                  <input
                    type="text"
                    placeholder="如 shibo"
                    value={configForm.providerId}
                    onChange={(e) => setConfigForm({ ...configForm, providerId: e.target.value })}
                  />
                </label>
              )}

              {configForm.collectorType === 'ledger_deduction' && (
                <label className="admin-field sup-field-span2">
                  <span>本地账单匹配路由（只读展示，不连外部平台）</span>
                  <input
                    type="text"
                    readOnly
                    value={[...(configModal.collectorConfig?.routeIds || []), ...(configModal.collectorConfig?.routePrefixes || [])].join(', ') || configModal.slug}
                  />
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
                <div className="sup-inline-pair">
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
        );
      })()}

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
    </div>
  );
}

/* ==================== SUBPAGE 1: SUPPLIER ACCOUNTS & QUOTA ==================== */
function AccountsSubpage({
  loading,
  counts,
  categoryTab,
  setCategoryTab,
  riskFilter,
  setRiskFilter,
  searchQuery,
  setSearchQuery,
  sortBy,
  setSortBy,
  viewMode,
  setViewMode,
  llmFiltered,
  apiMcpFiltered,
  combinedTableFiltered,
  llmPage,
  setLlmPage,
  apiPage,
  setApiPage,
  sectionPageSize,
  setSectionPageSize,
  singleCatPage,
  setSingleCatPage,
  singleCatPageSize,
  setSingleCatPageSize,
  tablePage,
  setTablePage,
  tablePageSize,
  setTablePageSize,
  syncingId,
  calibratingId,
  onSyncOne,
  onAutoCalibrateOne,
  onOpenTopup,
  onOpenConfig,
  onOpenAdd,
  onJumpForecast,
  onJumpLedger,
}) {
  const showLlmSection = categoryTab === 'all' || categoryTab === 'llm';
  const showApiMcpSection = ['all', 'api_mcp', 'data_api', 'mcp_server'].includes(categoryTab);
  const isSplitAllView = categoryTab === 'all';
  const hasActiveFilter = categoryTab !== 'all' || riskFilter !== 'all' || Boolean(searchQuery.trim());

  const llmPageSize = isSplitAllView ? sectionPageSize : singleCatPageSize;
  const activeLlmPage = Math.min(isSplitAllView ? llmPage : singleCatPage, Math.max(1, Math.ceil(llmFiltered.length / llmPageSize)));
  const pagedLlm = llmFiltered.slice((activeLlmPage - 1) * llmPageSize, activeLlmPage * llmPageSize);

  const apiPageSize = isSplitAllView ? sectionPageSize : singleCatPageSize;
  const activeApiPage = Math.min(isSplitAllView ? apiPage : singleCatPage, Math.max(1, Math.ceil(apiMcpFiltered.length / apiPageSize)));
  const pagedApiMcp = apiMcpFiltered.slice((activeApiPage - 1) * apiPageSize, activeApiPage * apiPageSize);

  const activeTablePage = Math.min(tablePage, Math.max(1, Math.ceil(combinedTableFiltered.length / tablePageSize)));
  const pagedTableRows = combinedTableFiltered.slice((activeTablePage - 1) * tablePageSize, activeTablePage * tablePageSize);

  return (
    <div className="sup-subpage-stack">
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
              placeholder="搜索供应商、模型、API 或账号备注…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <select
              className="sup-select"
              aria-label="排序方式"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
            >
              <option value="risk">排序：断服风险 &amp; 可用天数优先</option>
              <option value="burn">排序：近 24h 采购成本降序</option>
              <option value="name">排序：按供货商名称</option>
            </select>

            <div className="sup-view-switch" role="group" aria-label="展示布局切换">
              <button
                type="button"
                className="sup-view-btn"
                aria-pressed={viewMode === 'cards'}
                onClick={() => setViewMode('cards')}
              >
                <LayoutGrid size={14} aria-hidden="true" />
                <span>卡片</span>
              </button>
              <button
                type="button"
                className="sup-view-btn"
                aria-pressed={viewMode === 'table'}
                onClick={() => setViewMode('table')}
              >
                <List size={14} aria-hidden="true" />
                <span>列表</span>
              </button>
            </div>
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
          {hasActiveFilter && (
            <button
              type="button"
              className="sup-reset-link"
              onClick={() => {
                setCategoryTab('all');
                setRiskFilter('all');
                setSearchQuery('');
              }}
            >
              重置筛选
            </button>
          )}
        </div>
      </section>

      {loading && <p role="status" className="ops-state">正在读取供货商额度与分类账本…</p>}

      {!loading && viewMode === 'table' && (
        <section className="sup-section" aria-label="供货商紧凑列表视图">
          <header className="sup-section-head">
            <div className="sup-section-title">
              <h2>供货商水位与快捷操作总表</h2>
              <span className="admin-count">{combinedTableFiltered.length}</span>
            </div>
            <small>一屏横向对比各上游账户余量、24h/7d 实耗与直达操作</small>
          </header>

          {combinedTableFiltered.length === 0 ? (
            <p className="admin-empty">当前筛选条件下没有匹配的供货商账户。</p>
          ) : (
            <>
              <div className="sup-table-wrap">
                <table className="sup-table">
                  <thead>
                    <tr>
                      <th>供货商账户 &amp; 主体备注</th>
                      <th>类别 / 风险</th>
                      <th>采集与校准模式</th>
                      <th>当前可用余量</th>
                      <th>24h / 7d 消耗</th>
                      <th>预计可用 / 状态</th>
                      <th>直接操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedTableRows.map((s) => (
                      <tr key={s.id}>
                        <td>
                          <div className="sup-tbl-primary">
                            <strong>{s.name}</strong>
                            {s.subjectNote && <small>{s.subjectNote}</small>}
                          </div>
                        </td>
                        <td>
                          <div className="sup-badges">
                            <span className="sup-tag" data-kind={s.subtype}>{SUBTYPE_LABELS[s.subtype]}</span>
                            <span className="sup-tag" data-risk={s.riskLevel}>{RISK_LABELS[s.riskLevel]}</span>
                          </div>
                        </td>
                        <td>
                          <div className="sup-tbl-primary">
                            <span
                              className="sup-auto-tag"
                              data-mode={s.autoCalibrateReady ? 'ready' : s.supportsApiCalibration ? 'pending' : 'manual'}
                            >
                              {formatCalibrationModeLabel(s)}
                            </span>
                            <small>{COLLECTOR_LABELS[s.collectorType] || s.collectorType}</small>
                          </div>
                        </td>
                        <td><strong>{formatQuotaValue(s.latestBalance, s.unit, s)}</strong></td>
                        <td>
                          <div className="sup-tbl-primary">
                            <span>24h：{formatQuotaValue(s.burn24h, s.unit === '%' ? 'CNY' : s.unit)}</span>
                            <small>7d 均：{formatQuotaValue(s.burn7dAvg, s.unit === '%' ? 'CNY' : s.unit)}</small>
                          </div>
                        </td>
                        <td>
                          <div className="sup-tbl-primary">
                            <span className="sup-tag" data-health={s.healthStatus}>{HEALTH_LABELS[s.healthStatus] || s.healthStatus}</span>
                            <small>
                              {s.estimatedRunwayDays != null
                                ? formatRunwayDays(s.estimatedRunwayDays)
                                : s.daysToExpiry != null
                                  ? `距到期 ${s.daysToExpiry} 天`
                                  : s.quotaKind === 'subscription_plan'
                                    ? '按套餐周期有效'
                                    : '—'}
                            </small>
                          </div>
                        </td>
                        <td>
                          <div className="sup-tbl-actions">
                            {s.autoCalibrateReady ? (
                              <button
                                type="button"
                                className="admin-action sup-btn-sm"
                                disabled={calibratingId === s.id || syncingId === s.id}
                                onClick={() => onAutoCalibrateOne(s)}
                              >
                                {calibratingId === s.id ? '校准中…' : '一键校准'}
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="admin-action sup-btn-sm"
                                disabled={syncingId === s.id}
                                onClick={() => onSyncOne(s)}
                              >
                                {syncingId === s.id ? '同步中…' : '刷新'}
                              </button>
                            )}
                            <button type="button" className="admin-action primary sup-btn-sm" onClick={() => onOpenTopup(s)}>
                              {s.autoCalibrateReady ? '充值指引 / 记台账' : '线下充值登记 / 校准'}
                            </button>
                            <button type="button" className="admin-action sup-btn-sm" onClick={() => onOpenConfig(s)}>
                              配置与趋势
                            </button>
                            {s.rechargeUrl && (
                              <a href={s.rechargeUrl} target="_blank" rel="noopener noreferrer" className="admin-action sup-btn-sm">
                                官网 ↗
                              </a>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <SupplierPager
                page={activeTablePage}
                pageSize={tablePageSize}
                total={combinedTableFiltered.length}
                unitLabel="家"
                pageSizeOptions={[8, 16, 32]}
                onPageChange={setTablePage}
                onPageSizeChange={setTablePageSize}
                ariaLabel="供货商总表分页"
              />
            </>
          )}
        </section>
      )}

      {/* Section 1: LLM Model Suppliers (Card View) */}
      {!loading && viewMode === 'cards' && showLlmSection && (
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
            <>
              <div className="sup-grid">
                {pagedLlm.map((s) => (
                  <SupplierCard
                    key={s.id}
                    supplier={s}
                    searchQuery={searchQuery}
                    syncing={syncingId === s.id}
                    calibrating={calibratingId === s.id}
                    onSync={() => onSyncOne(s)}
                    onAutoCalibrate={() => onAutoCalibrateOne(s)}
                    onOpenTopup={() => onOpenTopup(s)}
                    onOpenConfig={() => onOpenConfig(s)}
                    onJumpForecast={() => onJumpForecast(s.id)}
                    onJumpLedger={() => onJumpLedger(s.id)}
                  />
                ))}
              </div>
              <SupplierPager
                page={activeLlmPage}
                pageSize={llmPageSize}
                total={llmFiltered.length}
                unitLabel="家"
                pageSizeOptions={isSplitAllView ? [4, 6, 12] : [6, 12, 24]}
                onPageChange={isSplitAllView ? setLlmPage : setSingleCatPage}
                onPageSizeChange={isSplitAllView ? setSectionPageSize : setSingleCatPageSize}
                ariaLabel="LLM 模型供应商分页"
              />
            </>
          )}
        </section>
      )}

      {/* Section 2: API & MCP Suppliers (Card View) */}
      {!loading && viewMode === 'cards' && showApiMcpSection && (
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
            <div className="admin-empty sup-empty-row">
              <span>当前筛选条件下没有匹配的 API / MCP 供应商。</span>
              <button type="button" className="admin-action sup-btn-sm" onClick={onOpenAdd}>
                + 新增 API / MCP 供货商
              </button>
            </div>
          ) : (
            <>
              <div className="sup-grid">
                {pagedApiMcp.map((s) => (
                  <SupplierCard
                    key={s.id}
                    supplier={s}
                    searchQuery={searchQuery}
                    syncing={syncingId === s.id}
                    calibrating={calibratingId === s.id}
                    onSync={() => onSyncOne(s)}
                    onAutoCalibrate={() => onAutoCalibrateOne(s)}
                    onOpenTopup={() => onOpenTopup(s)}
                    onOpenConfig={() => onOpenConfig(s)}
                    onJumpForecast={() => onJumpForecast(s.id)}
                    onJumpLedger={() => onJumpLedger(s.id)}
                  />
                ))}
              </div>
              <SupplierPager
                page={activeApiPage}
                pageSize={apiPageSize}
                total={apiMcpFiltered.length}
                unitLabel="家"
                pageSizeOptions={isSplitAllView ? [4, 6, 12] : [6, 12, 24]}
                onPageChange={isSplitAllView ? setApiPage : setSingleCatPage}
                onPageSizeChange={isSplitAllView ? setSectionPageSize : setSingleCatPageSize}
                ariaLabel="API 与 MCP 供应商分页"
              />
            </>
          )}
        </section>
      )}
    </div>
  );
}

function SupplierCard({
  supplier,
  searchQuery = '',
  syncing,
  calibrating,
  onSync,
  onAutoCalibrate,
  onOpenTopup,
  onOpenConfig,
  onJumpForecast,
  onJumpLedger,
}) {
  const exclusiveRoutes = Array.isArray(supplier.collectorConfig?.exclusiveRoutes)
    ? supplier.collectorConfig.exclusiveRoutes
    : [];
  const sharedRoutes = Array.isArray(supplier.collectorConfig?.sharedRoutes)
    ? supplier.collectorConfig.sharedRoutes
    : [];
  const channels = Array.isArray(supplier.channels) ? supplier.channels : [];

  const q = searchQuery.trim().toLowerCase();
  const routeMatchesSearch = Boolean(
    q && [...exclusiveRoutes, ...sharedRoutes, ...channels.map((c) => c.name)].some((item) => String(item).toLowerCase().includes(q)),
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  const showTechDetails = detailsOpen || routeMatchesSearch;
  const hasTechDetails = exclusiveRoutes.length > 0 || sharedRoutes.length > 0 || channels.length > 0;

  const isDailyReset = supplier.collectorType === 'aistudio_daily_quota';
  const dailyCap = Math.max(1, Number(supplier.collectorConfig?.dailyLimit || supplier.extraQuota?.dailyLimit || 20000));
  const safeCap = Math.max((supplier.warnThreshold || 1) * 3, supplier.latestBalance || 0, 1);
  const progressVal = supplier.latestBalance == null
    ? 0
    : supplier.unit === '%'
      ? Math.max(4, Math.min(100, Math.round(supplier.latestBalance)))
      : isDailyReset
        ? Math.max(4, Math.min(100, Math.round((supplier.latestBalance / dailyCap) * 100)))
        : Math.max(4, Math.min(100, Math.round((supplier.latestBalance / safeCap) * 100)));
  const burnDisplayUnit = supplier.unit === '%' ? 'CNY' : supplier.unit;

  return (
    <article className="sup-card" data-health={supplier.healthStatus}>
      <div className="sup-card-body">
        <div className="sup-card-top">
          <div className="sup-card-title-wrap">
            <div className="sup-badges">
              <span className="sup-tag" data-kind={supplier.subtype}>{SUBTYPE_LABELS[supplier.subtype]}</span>
              <span className="sup-tag" data-risk={supplier.riskLevel}>{RISK_LABELS[supplier.riskLevel]}</span>
              <span
                className="sup-auto-tag"
                data-mode={supplier.autoCalibrateReady ? 'ready' : supplier.supportsApiCalibration ? 'pending' : 'manual'}
              >
                {formatCalibrationModeLabel(supplier, { compact: true })}
              </span>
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
              <small>
                {supplier.unit === '%'
                  ? '当前周期瓶颈剩余配额'
                  : isDailyReset
                    ? '今日剩余免费配额'
                    : supplier.quotaKind === 'unit_pack'
                      ? '当前剩余可用配额'
                      : supplier.quotaKind === 'subscription_plan' && supplier.latestBalance == null
                        ? '套餐与额度状态'
                        : '当前可用余额'}
              </small>
              <div className="sup-meter-num">{formatQuotaValue(supplier.latestBalance, supplier.unit, supplier)}</div>
            </div>
            <div>
              <small>
                {supplier.unit === '%' || isDailyReset
                  ? '配额恢复机制'
                  : supplier.quotaKind === 'subscription_plan' && supplier.daysToExpiry != null
                    ? '距离套餐续费'
                    : '按消耗速率预计可用'}
              </small>
              <div className="sup-runway-num" data-health={supplier.healthStatus}>
                {supplier.unit === '%' && supplier.latestBalance != null
                  ? '5h / 7d 自动重置'
                  : isDailyReset && supplier.latestBalance != null
                    ? '每日 00:00 重置'
                    : supplier.quotaKind === 'subscription_plan' && supplier.daysToExpiry != null
                    ? `${supplier.daysToExpiry} 天`
                    : supplier.estimatedRunwayDays != null
                      ? formatRunwayDays(supplier.estimatedRunwayDays)
                      : supplier.latestBalance != null
                        ? '充足（近期零消耗）'
                        : supplier.quotaKind === 'subscription_plan' && !supplier.supportsApiCalibration
                          ? '按套餐周期有效'
                          : supplier.supportsApiCalibration
                            ? '配好密钥后自动测算'
                            : '待首次取数'}
              </div>
            </div>
          </div>

          <progress className="sup-progress" max="100" value={progressVal} data-health={supplier.healthStatus} />

          {supplier.extraQuota?.planSummary && supplier.collectorType !== 'ledger_deduction' && (
            <div className="sup-plan-summary">{supplier.extraQuota.planSummary}</div>
          )}

          <div className="sup-meter-stats">
            <span>24h 实耗：<b>{formatQuotaValue(supplier.burn24h, burnDisplayUnit)}</b></span>
            <span>7d 日均：<b>{formatQuotaValue(supplier.burn7dAvg, burnDisplayUnit)}</b></span>
            <span>预警线：<b>&lt; {formatQuotaValue(supplier.warnThreshold, supplier.unit)}</b></span>
          </div>
        </div>

        {supplier.subjectNote && (
          <p className="sup-subject-note">{supplier.subjectNote}</p>
        )}

        {hasTechDetails && (
          <div className="sup-details-drawer">
            <button
              type="button"
              className="sup-details-toggle"
              aria-expanded={showTechDetails}
              onClick={() => setDetailsOpen((v) => !v)}
            >
              <span>
                绑定能力与渠道：
                {exclusiveRoutes.length > 0 ? ` 独占 ${exclusiveRoutes.length} 项` : ''}
                {sharedRoutes.length > 0 ? `${exclusiveRoutes.length > 0 ? ' ·' : ''} 互备 ${sharedRoutes.length} 项` : ''}
                {channels.length > 0 ? ` · 网关渠道 ${channels.length} 个` : ''}
              </span>
              <span className="sup-details-toggle-act">
                {showTechDetails ? '收起明细' : '展开路由与渠道'}
                {showTechDetails ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
              </span>
            </button>

            {showTechDetails && (
              <div className="sup-details-content">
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

                {channels.length > 0 && (
                  <div className="sup-channels">
                    {channels.map((ch) => (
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
            )}
          </div>
        )}
      </div>

      <div className="sup-card-foot">
        <div className="sup-foot-meta">
          <span>{supplier.lastSyncedAt ? `同步于 ${formatDateTime(supplier.lastSyncedAt)}` : '尚未执行巡检同步'}</span>
          <div className="sup-foot-links">
            <button type="button" className="sup-inline-link" onClick={onJumpForecast}>推演曲线</button>
            <span aria-hidden="true">·</span>
            <button type="button" className="sup-inline-link" onClick={onJumpLedger}>充值台账</button>
          </div>
        </div>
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
            {supplier.autoCalibrateReady ? '充值指引 / 记台账' : '线下充值登记 / 校准'}
          </button>
        </div>
      </div>
    </article>
  );
}

/* ==================== SHARED SCENARIO SIMULATOR BAR ==================== */
function ScenarioSimulatorControls({
  growthMultiplier,
  setGrowthMultiplier,
  leadTimeDays,
  setLeadTimeDays,
  targetBufferDays,
  setTargetBufferDays,
  burnBasis,
  setBurnBasis,
}) {
  return (
    <div className="sup-fc-controls" role="group" aria-label="补货情景推演参数">
      <div className="sup-fc-ctrl">
        <div className="sup-fc-ctrl-label">
          <span>预期前端消耗流量倍率</span>
          <strong>
            {growthMultiplier.toFixed(1)}x{' '}
            {growthMultiplier > 1
              ? `(+${Math.round((growthMultiplier - 1) * 100)}%)`
              : growthMultiplier < 1
                ? `(${Math.round((growthMultiplier - 1) * 100)}%)`
                : '(当前实测)'}
          </strong>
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
  );
}

/* ==================== SUBPAGE 2: REPLENISHMENT SCHEDULE & PLANNER ==================== */
function ReplenishmentSubpage({
  evaluatedSuppliers,
  suppliers,
  currency,
  growthMultiplier,
  setGrowthMultiplier,
  leadTimeDays,
  setLeadTimeDays,
  targetBufferDays,
  setTargetBufferDays,
  burnBasis,
  setBurnBasis,
  urgencyFilter,
  setUrgencyFilter,
  catFilter,
  setCatFilter,
  query,
  setQuery,
  page,
  setPage,
  pageSize,
  setPageSize,
  calibratingAll,
  calibratingId,
  onAutoCalibrateAll,
  onAutoCalibrateOne,
  onOpenConfig,
  onQuickReplenish,
  onJumpForecast,
}) {
  const urgencyCounts = useMemo(() => ({
    all: evaluatedSuppliers.length,
    immediate: evaluatedSuppliers.filter((s) => s.liveProj.urgency === 'immediate').length,
    soon: evaluatedSuppliers.filter((s) => s.liveProj.urgency === 'soon').length,
    watch: evaluatedSuppliers.filter((s) => s.liveProj.urgency === 'watch').length,
    ample: evaluatedSuppliers.filter((s) => s.liveProj.urgency === 'ample').length,
    unconfigured: evaluatedSuppliers.filter((s) => s.liveProj.urgency === 'unconfigured').length,
  }), [evaluatedSuppliers]);

  const recommendedBudgetCurrency = useMemo(() => (
    Math.round(
      evaluatedSuppliers
        .filter((s) => ['immediate', 'soon'].includes(s.liveProj.urgency))
        .reduce((acc, s) => acc + (s.liveProj.recommendedTopupCashCurrency || 0), 0) * 100,
    ) / 100
  ), [evaluatedSuppliers]);

  const readyAutoCount = evaluatedSuppliers.filter((s) => s.autoCalibrateReady).length;

  const filteredList = useMemo(() => {
    const q = query.trim().toLowerCase();
    return evaluatedSuppliers.filter((s) => {
      if (urgencyFilter !== 'all' && s.liveProj.urgency !== urgencyFilter) return false;
      if (catFilter !== 'all' && s.category !== catFilter) return false;
      if (q && ![s.name, s.slug, SUBTYPE_LABELS[s.subtype]].join(' ').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [evaluatedSuppliers, urgencyFilter, catFilter, query]);

  const safePage = Math.min(page, Math.max(1, Math.ceil(filteredList.length / pageSize)));
  const pagedRows = filteredList.slice((safePage - 1) * pageSize, safePage * pageSize);

  return (
    <section className="sup-forecast-panel" aria-label="后端货源补货时机排期与建议">
      <header className="sup-fc-head">
        <div className="sup-fc-title-group">
          <div className="sup-fc-title-row">
            <span className="sup-tag" data-kind="llm_model">采购排期专页</span>
            <h2>后端货源补货时机排期表（按最晚下单日与紧急度排序）</h2>
          </div>
          <p className="sup-fc-sub">
            全宽展示每一家上游货源的 21 天安全库存进度、采购审批提前期倒推下单日与建议补货额度；支持余额接口的货源可直接一键校准。
          </p>
        </div>

        <div className="sup-fc-head-actions">
          <button
            type="button"
            className="admin-action primary sup-btn-sm"
            disabled={calibratingAll}
            onClick={onAutoCalibrateAll}
          >
            <Zap size={14} aria-hidden="true" />
            <span>{calibratingAll ? '校准中…' : '一键校准接口货源'}</span>
          </button>
        </div>
      </header>

      <ScenarioSimulatorControls
        growthMultiplier={growthMultiplier}
        setGrowthMultiplier={setGrowthMultiplier}
        leadTimeDays={leadTimeDays}
        setLeadTimeDays={setLeadTimeDays}
        targetBufferDays={targetBufferDays}
        setTargetBufferDays={setTargetBufferDays}
        burnBasis={burnBasis}
        setBurnBasis={setBurnBasis}
      />

      <div className="sup-fc-metrics">
        <div className="sup-fc-metric">
          <span>需立即下单补货</span>
          <strong data-tone={urgencyCounts.immediate > 0 ? 'critical' : 'healthy'}>
            {urgencyCounts.immediate} 家
          </strong>
          <small>已进入 {leadTimeDays} 天采购审批提前期或低于紧急红线</small>
        </div>
        <div className="sup-fc-metric">
          <span>7 天内建议发起采购</span>
          <strong data-tone={urgencyCounts.soon > 0 ? 'warning' : 'healthy'}>
            {urgencyCounts.soon} 家
          </strong>
          <small>建议提前安排公对公打款或资源包续购</small>
        </div>
        <div className="sup-fc-metric">
          <span>近期建议采购资金预算</span>
          <strong>{formatMoney(Math.round(recommendedBudgetCurrency * 100), currency)}</strong>
          <small>按 {growthMultiplier.toFixed(1)}x 流量补足至 {targetBufferDays} 天安全库存测算</small>
        </div>
        <div className="sup-fc-metric">
          <span>接口自动校准覆盖度</span>
          <strong data-tone={readyAutoCount > 0 ? 'healthy' : undefined}>
            {readyAutoCount} / {evaluatedSuppliers.length} 家已就绪
          </strong>
          <small>后台每 15 分钟亦自动同步上游真实余量</small>
        </div>
      </div>

      <div className="sup-toolbar-row">
        <div className="sup-pill-bar">
          <span>紧急度筛选：</span>
          {[
            ['all', `全部 (${urgencyCounts.all})`],
            ['immediate', `立即补货 (${urgencyCounts.immediate})`],
            ['soon', `7天内需补 (${urgencyCounts.soon})`],
            ['watch', `14天内关注 (${urgencyCounts.watch})`],
            ['ample', `库存充裕 (${urgencyCounts.ample})`],
            ['unconfigured', `待首次校准 (${urgencyCounts.unconfigured})`],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="sup-pill"
              aria-pressed={urgencyFilter === id}
              onClick={() => setUrgencyFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="sup-controls">
          <select
            className="sup-select"
            aria-label="补货排期分类筛选"
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
          >
            <option value="all">全部供应商分类</option>
            <option value="llm">仅 LLM 模型供应商</option>
            <option value="api_mcp">仅 API / MCP 供应商</option>
          </select>
          <input
            type="search"
            className="sup-search"
            aria-label="搜索排期供货商"
            placeholder="搜索供货商名称…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      {filteredList.length === 0 ? (
        <p className="admin-empty">当前筛选条件下没有匹配的供货商补货排期记录。</p>
      ) : (
        <>
          <div className="sup-fc-plan-list-full">
            {pagedRows.map((sup) => {
              const p = sup.liveProj;
              const isCalibratingThis = calibratingId === sup.id;
              const fullSup = suppliers.find((s) => s.id === sup.id) || sup;
              return (
                <div
                  key={sup.id}
                  className="sup-fc-plan-row sup-fc-plan-row-wide"
                  data-urgency={p.urgency}
                >
                  <div className="sup-fc-plan-name">
                    <div className="sup-fc-plan-name-line">
                      <span className="sup-tag" data-kind={sup.subtype}>
                        {sup.category === 'llm' ? 'LLM' : sup.subtype === 'mcp_server' ? 'MCP' : 'API'}
                      </span>
                      <span className="sup-tag" data-risk={sup.riskLevel}>{RISK_LABELS[sup.riskLevel]}</span>
                      <button
                        type="button"
                        className="sup-fc-link-btn"
                        onClick={() => onJumpForecast(sup.id)}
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
                        {formatCalibrationModeLabel(sup)}
                      </span>
                    </div>
                  </div>

                  <div className="sup-fc-plan-bal">
                    <strong>当前：{formatQuotaValue(sup.latestBalance, sup.unit, sup)}</strong>
                    <small>推演日耗：{formatQuotaValue(p.projectedDailyBurn, sup.unit === '%' ? 'CNY' : sup.unit)} / 天</small>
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
                          补足至 {targetBufferDays} 天安全水位
                          {p.recommendedTopupCashCurrency > 0 && sup.unit !== currency
                            ? ` · 约 ${formatMoney(Math.round(p.recommendedTopupCashCurrency * 100), currency)}`
                            : ''}
                        </small>
                      </>
                    ) : sup.collectorType === 'aistudio_daily_quota' ? (
                      <>
                        <strong>每日 00:00 自动满额重置</strong>
                        <small>今日余 {formatQuotaValue(sup.latestBalance, sup.unit)} · 免费配额自动恢复</small>
                      </>
                    ) : sup.unit === '%' ? (
                      <>
                        <strong>5h / 7d 套餐周期自动重置</strong>
                        <small>当前周期余 {formatQuotaValue(sup.latestBalance, sup.unit)} · 订阅周期自动恢复</small>
                      </>
                    ) : (
                      <>
                        <strong>库存充裕 · 无需补货</strong>
                        <small>安全边际高于 {targetBufferDays} 天目标周期</small>
                      </>
                    )}
                  </div>

                  <div className="sup-fc-row-actions">
                    <button
                      type="button"
                      className="admin-action sup-btn-sm"
                      onClick={() => onJumpForecast(sup.id)}
                    >
                      推演曲线
                    </button>

                    {sup.autoCalibrateReady ? (
                      <>
                        <button
                          type="button"
                          className={`admin-action sup-btn-sm ${sup.latestBalance === null ? 'primary' : ''}`}
                          disabled={isCalibratingThis || calibratingAll}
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
                            {p.recommendedTopupQuota > 0 ? '去官网补货 & 记账' : '记采购发票台账'}
                          </button>
                        )}
                      </>
                    ) : sup.supportsApiCalibration && sup.latestBalance === null ? (
                      <button
                        type="button"
                        className="admin-action sup-btn-sm primary"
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
                            ? '手工盘点首校'
                            : p.recommendedTopupQuota > 0
                              ? '去官网补货 & 记账'
                              : '线下充值登记'}
                        </button>
                      </>
                    )}

                    {fullSup?.rechargeUrl && (
                      <a href={fullSup.rechargeUrl} target="_blank" rel="noopener noreferrer" className="admin-action sup-btn-sm">
                        官网 ↗
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <SupplierPager
            page={safePage}
            pageSize={pageSize}
            total={filteredList.length}
            unitLabel="家"
            pageSizeOptions={[6, 12, 24]}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            ariaLabel="补货排期列表分页"
          />
        </>
      )}
    </section>
  );
}

function shortSupplierNavName(rawName = '') {
  return String(rawName)
    .replace(/大模型服务平台|开放平台/g, '')
    .replace(/（PaddleOCR-VL）/g, ' OCR')
    .replace(/· 全国招投标大数据 API/g, '· 招投标 API')
    .replace(/& Coding Plan|Coding Plan &/g, 'Coding')
    .replace(/\s+/g, ' ')
    .trim();
}

function OverviewDailySpendChart({ dailySeries = [], aggKey = 'all', currency = 'CNY', recent7Avg = 0 }) {
  if (!dailySeries.length) return null;
  const W = 780;
  const H = 192;
  const padL = 52;
  const padR = 20;
  const padT = 26;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const baseY = padT + plotH;
  const n = dailySeries.length;
  const stepX = plotW / Math.max(1, n);
  const barW = Math.max(16, Math.min(34, stepX * 0.58));

  const points = dailySeries.map((d, idx) => {
    const llmCost = Number(d.llm?.upstreamCostCurrency || 0);
    const apiCost = Number(d.apiMcp?.upstreamCostCurrency || 0);
    const totalCost = aggKey === 'llm'
      ? llmCost
      : aggKey === 'apiMcp'
        ? apiCost
        : Number(d.all?.upstreamCostCurrency || (llmCost + apiCost));
    return {
      date: d.date,
      isToday: idx === n - 1,
      llmCost: aggKey === 'apiMcp' ? 0 : llmCost,
      apiCost: aggKey === 'llm' ? 0 : apiCost,
      totalCost,
      reqCount: Number((d[aggKey] || d.all)?.requestCount || 0),
    };
  });

  const rawMax = Math.max(0, ...points.map((p) => p.totalCost), recent7Avg);
  const maxVal = rawMax > 0 ? rawMax * 1.25 : 1;
  const hOf = (v) => Math.round(((Math.max(0, Math.min(maxVal, v)) / maxVal) * plotH) * 10) / 10;
  const avgY = recent7Avg > 0 ? Math.round((baseY - hOf(recent7Avg)) * 10) / 10 : null;

  return (
    <div className="sup-fc-pane">
      <div className="sup-fc-pane-head">
        <div className="sup-fc-pane-title">
          <strong>近 14 天每天花了多少钱（上游实际消耗 · {currency}）</strong>
        </div>
        <div className="sup-fc-legend-items">
          {aggKey !== 'apiMcp' && (
            <span className="sup-fc-legend-item"><i className="sup-fc-swatch" data-kind="llm" />LLM 模型花费</span>
          )}
          {aggKey !== 'llm' && (
            <span className="sup-fc-legend-item"><i className="sup-fc-swatch" data-kind="api" />API / MCP 花费</span>
          )}
          <span className="sup-fc-legend-item"><i className="sup-fc-swatch" data-kind="ma7" />近 7 天日均线 (¥{recent7Avg.toFixed(2)})</span>
        </div>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="sup-fc-pane-svg" role="img" aria-label="近14天每日花费柱状图">
        {[0, 0.5, 1].map((ratio) => {
          const y = Math.round(padT + plotH * (1 - ratio));
          const val = rawMax > 0 ? maxVal * ratio : 0;
          return (
            <g key={`ov-grid-${ratio}`}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} className="sup-fc-grid-line" />
              <text x={padL - 6} y={y + 4} textAnchor="end" className="sup-fc-svg-label">
                ¥{rawMax > 0 ? formatAxisTick(val, maxVal) : '0'}
              </text>
            </g>
          );
        })}

        {avgY !== null && (
          <g>
            <line x1={padL} y1={avgY} x2={W - padR} y2={avgY} className="sup-fc-ma-line" />
            <text x={W - padR - 4} y={Math.max(padT + 11, avgY - 5)} textAnchor="end" className="sup-fc-svg-order-label">
              近7天日均 ¥{recent7Avg.toFixed(2)}
            </text>
          </g>
        )}

        {points.map((p, idx) => {
          const cx = Math.round((padL + idx * stepX + stepX / 2) * 10) / 10;
          const hLlm = hOf(p.llmCost);
          const hApi = hOf(p.apiCost);
          const hTotal = hOf(p.totalCost);
          return (
            <g key={`ov-col-${p.date}`}>
              {p.totalCost <= 0 ? (
                <rect x={cx - barW / 2} y={baseY - 2.5} width={barW} height={2.5} rx={1} className="sup-fc-bar-zero" />
              ) : aggKey === 'all' ? (
                <>
                  {hLlm > 0 && (
                    <rect x={cx - barW / 2} y={baseY - hLlm} width={barW} height={Math.max(2, hLlm)} rx={3} className="sup-fc-bar-llm" />
                  )}
                  {hApi > 0 && (
                    <rect x={cx - barW / 2} y={baseY - hLlm - hApi} width={barW} height={Math.max(2, hApi)} rx={3} className="sup-fc-bar-api" />
                  )}
                </>
              ) : (
                <rect
                  x={cx - barW / 2}
                  y={baseY - hTotal}
                  width={barW}
                  height={Math.max(2.5, hTotal)}
                  rx={3}
                  className={aggKey === 'apiMcp' ? 'sup-fc-bar-api' : 'sup-fc-bar-llm'}
                />
              )}

              <text
                x={cx}
                y={p.totalCost > 0 ? Math.max(padT + 11, baseY - Math.max(hTotal, hLlm + hApi) - 5) : baseY - 6}
                textAnchor="middle"
                className={p.totalCost > 0 ? 'sup-fc-bar-val' : 'sup-fc-svg-label'}
              >
                {p.totalCost > 0 ? `¥${formatBarCallout(p.totalCost)}` : '0'}
              </text>

              <text
                x={cx}
                y={H - 8}
                textAnchor="middle"
                className={p.isToday ? 'sup-fc-svg-badge' : 'sup-fc-svg-label'}
              >
                {p.isToday ? `今日(${p.date.slice(5)})` : p.date.slice(5)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/* ==================== SUBPAGE 3: DYNAMIC SUPPLY-DEMAND FORECAST ==================== */
function SupplyDemandForecastSubpage({
  supplyDemand,
  evaluatedSuppliers,
  suppliers = [],
  currency,
  targetScope,
  setTargetScope,
  growthMultiplier,
  setGrowthMultiplier,
  leadTimeDays,
  setLeadTimeDays,
  targetBufferDays,
  setTargetBufferDays,
  burnBasis,
  setBurnBasis,
  activeSlotIdx,
  setActiveSlotIdx,
  appDriversPage,
  setAppDriversPage,
  appDriversPageSize,
  setAppDriversPageSize,
  onSwitchToReplenish,
  onOpenConfig,
  onQuickReplenish,
}) {
  const [zoomSupplyAxis, setZoomSupplyAxis] = useState(true);
  const [railCat, setRailCat] = useState('all');
  const baseIso = supplyDemand?.generatedAt || '';
  const supplierForecasts = supplyDemand?.supplierForecasts ?? [];
  const focusedSupplier = targetScope.startsWith('supplier:')
    ? supplierForecasts.find((s) => s.id === targetScope.slice(9)) || null
    : null;
  const aggKey = targetScope === 'scope:llm' ? 'llm' : targetScope === 'scope:apiMcp' ? 'apiMcp' : 'all';

  const railSuppliers = useMemo(() => (
    evaluatedSuppliers.filter((s) => {
      if (railCat === 'llm') return s.category === 'llm';
      if (railCat === 'apiMcp') return s.category === 'api_mcp';
      return true;
    })
  ), [evaluatedSuppliers, railCat]);

  const scopedEvaluated = useMemo(() => (
    evaluatedSuppliers.filter((s) => {
      if (focusedSupplier) return s.id === focusedSupplier.id;
      if (aggKey === 'llm') return s.category === 'llm';
      if (aggKey === 'apiMcp') return s.category === 'api_mcp';
      return true;
    })
  ), [evaluatedSuppliers, focusedSupplier, aggKey]);

  const llmTotalCount = useMemo(() => evaluatedSuppliers.filter((s) => s.category === 'llm').length, [evaluatedSuppliers]);
  const apiTotalCount = useMemo(() => evaluatedSuppliers.filter((s) => s.category === 'api_mcp').length, [evaluatedSuppliers]);

  // Single-supplier chart model (pure native unit, zero mixed-currency jargon!)
  const singleChartModel = useMemo(() => {
    if (!supplyDemand || !focusedSupplier) return null;
    const proj = computeClientReplenishment(focusedSupplier, {
      growthMultiplier,
      leadTimeDays,
      targetBufferDays,
      burnBasis,
      baseIso,
    });
    const isCyclic = focusedSupplier.unit === '%' || focusedSupplier.collectorType === 'aistudio_daily_quota';
    const dailyCap = focusedSupplier.collectorType === 'aistudio_daily_quota'
      ? Math.max(1, Number(focusedSupplier.dailyLimit || 20000))
      : null;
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
      isCyclic,
      dailyCap,
      unit: focusedSupplier.unit,
      title: `${focusedSupplier.name}（原生单位：${focusedSupplier.unit}${isCyclic ? ' · 到期自动恢复' : ''}）`,
      calibrated: focusedSupplier.latestBalance !== null,
      currentSupply: focusedSupplier.latestBalance,
      warnLine: focusedSupplier.warnThreshold,
      critLine: focusedSupplier.criticalThreshold,
      projectedDailyBurn: proj.projectedDailyBurn,
      daysToWarn: proj.daysToWarn,
      daysToCritical: proj.daysToCritical,
      daysToExhaustion: proj.daysToExhaustion,
      burnOnlyGapQuota: proj.burnOnlyGapQuota,
      burnOnlyGapCashCurrency: proj.burnOnlyGapCashCurrency,
      recommendedOrderInDays: proj.recommendedOrderInDays,
      recommendedOrderDate: proj.recommendedOrderDate,
      hist,
      fut,
    };
  }, [supplyDemand, focusedSupplier, growthMultiplier, leadTimeDays, targetBufferDays, burnBasis, baseIso]);

  // Overview plain-language summary metrics
  const overviewStats = useMemo(() => {
    const series = supplyDemand?.dailySeries ?? [];
    const prev7 = series.slice(0, Math.max(0, series.length - 7));
    const last7 = series.slice(-7);
    const getCost = (d) => Number((d?.[aggKey] || d?.all)?.upstreamCostCurrency || 0);
    const sum7d = Math.round(last7.reduce((a, d) => a + getCost(d), 0) * 100) / 100;
    const sumPrev7d = Math.round(prev7.reduce((a, d) => a + getCost(d), 0) * 100) / 100;
    const recent7Avg = last7.length > 0 ? Math.round((sum7d / last7.length) * 100) / 100 : 0;
    const todaySlot = series[series.length - 1];
    const yestSlot = series[series.length - 2];
    const todayCost = Math.round(getCost(todaySlot) * 100) / 100;
    const yestCost = Math.round(getCost(yestSlot) * 100) / 100;
    const todayReqs = Number((todaySlot?.[aggKey] || todaySlot?.all)?.requestCount || 0);
    const trendPct = sumPrev7d > 0.05 ? Math.round(((sum7d - sumPrev7d) / sumPrev7d) * 100) : null;

    const depletable = scopedEvaluated.filter((s) => !(s.unit === '%' || s.collectorType === 'aistudio_daily_quota'));
    const cyclic = scopedEvaluated.filter((s) => s.unit === '%' || s.collectorType === 'aistudio_daily_quota');

    let shortestSup = null;
    let shortestDays = null;
    let shortageCount = 0;
    let gapTotalCurrency = 0;
    for (const s of depletable) {
      if (s.latestBalance === null) continue;
      const d = s.liveProj.daysToExhaustion;
      if (d !== null && (shortestDays === null || d < shortestDays)) {
        shortestDays = d;
        shortestSup = s;
      }
      if (d !== null && d <= targetBufferDays) {
        shortageCount += 1;
      }
      gapTotalCurrency += Number(s.liveProj.burnOnlyGapCashCurrency || 0);
    }

    const catBe = supplyDemand?.backendSupplySummary?.byCategory?.[aggKey] ?? {};
    return {
      todayCost,
      yestCost,
      todayReqs,
      sum7d,
      sumPrev7d,
      recent7Avg,
      trendPct,
      depletable,
      cyclic,
      shortestSup,
      shortestDays,
      shortageCount,
      gapTotalCurrency: Math.round(gapTotalCurrency * 100) / 100,
      cashPool: Number(catBe.cashSupplyCurrency || 0),
      packPool: Number(catBe.packEquivalentCurrency || 0),
    };
  }, [supplyDemand, aggKey, scopedEvaluated, targetBufferDays]);

  // Single supplier 14d stats
  const singleStats = useMemo(() => {
    if (!singleChartModel) return null;
    const hist = singleChartModel.hist;
    const last7 = hist.slice(-7);
    const sum7d = Math.round(last7.reduce((a, d) => a + (Number(d.secondaryCost) || 0), 0) * 100) / 100;
    const sum14d = Math.round(hist.reduce((a, d) => a + (Number(d.secondaryCost) || 0), 0) * 100) / 100;
    const avg7d = last7.length > 0 ? Math.round((sum7d / last7.length) * 100) / 100 : 0;
    const todayUsed = Math.round(Number(hist[hist.length - 1]?.secondaryCost || 0) * 100) / 100;
    return { sum7d, sum14d, avg7d, todayUsed };
  }, [singleChartModel]);

  const appDrivers = supplyDemand?.appDrivers ?? [];
  const safeAppPage = Math.min(appDriversPage, Math.max(1, Math.ceil(appDrivers.length / appDriversPageSize)));
  const pagedApps = appDrivers.slice((safeAppPage - 1) * appDriversPageSize, safeAppPage * appDriversPageSize);

  function describeNavBadge(sup) {
    if (sup.collectorType === 'aistudio_daily_quota') {
      return { text: '每日0点重置', tone: 'healthy' };
    }
    if (sup.unit === '%') {
      const low = sup.latestBalance !== null && sup.latestBalance <= sup.warnThreshold;
      return { text: low ? `余 ${sup.latestBalance}%` : '周期自动恢复', tone: low ? 'warning' : 'healthy' };
    }
    if (sup.latestBalance === null) {
      return { text: '待校准', tone: 'muted' };
    }
    const d = sup.liveProj.daysToExhaustion;
    if (d === null) {
      return { text: '近期0消耗', tone: 'healthy' };
    }
    if (d > 365) {
      return { text: '够用 >1年', tone: 'healthy' };
    }
    const rounded = d >= 10 ? Math.round(d) : Math.round(d * 10) / 10;
    const tone = d <= 5 ? 'critical' : d <= targetBufferDays ? 'warning' : 'healthy';
    return { text: `够用 ${rounded} 天`, tone };
  }

  return (
    <div className="sup-subpage-stack">
      <section className="sup-forecast-panel" aria-label="前端消耗与后端供应动态预测">
        <header className="sup-fc-head">
          <div className="sup-fc-title-group">
            <div className="sup-fc-title-row">
              <h2>消耗趋势与供给充足度 · 动态供需推演与补货时机预测</h2>
            </div>
            <p className="sup-fc-sub">
              点击左侧卡片即可一键切换「全平台总览」或单家供货商，直观查看最近每天花了多少、现有余量还能用几天
            </p>
          </div>

          <button type="button" className="admin-action sup-btn-sm" onClick={onSwitchToReplenish}>
            前往补货排期表 →
          </button>
        </header>

        {/* ==================== 1-LINE SIMPLE SCENARIO PILL BAR (ZERO JARGON SLIDERS) ==================== */}
        <div className="sup-fc-quickbar" aria-label="流量与备货假设切换">
          <div className="sup-fc-quickgroup">
            <span>假设未来流量：</span>
            {[
              [1, '1x 当前速度'],
              [2, '2x 翻倍'],
              [3, '3x 三倍'],
              [5, '5x 五倍'],
            ].map(([mult, label]) => (
              <button
                key={mult}
                type="button"
                className="sup-fc-preset-btn"
                aria-pressed={Math.abs(growthMultiplier - mult) < 0.05}
                onClick={() => setGrowthMultiplier(mult)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="sup-fc-quickgroup">
            <span>期望至少够用：</span>
            {[15, 30, 60].map((days) => (
              <button
                key={days}
                type="button"
                className="sup-fc-preset-btn"
                aria-pressed={targetBufferDays === days}
                onClick={() => setTargetBufferDays(days)}
              >
                {days} 天
              </button>
            ))}
          </div>
        </div>

        {/* ==================== MASTER-DETAIL WORKSPACE (LEFT 1-CLICK SWITCHER + RIGHT VISUAL STAGE) ==================== */}
        <div className="sup-fc-workspace">
          <nav className="sup-fc-rail" aria-label="供货商一键切换导航">
            <div className="sup-fc-rail-cats" role="group" aria-label="按分类筛选列表">
              {[
                ['all', 'scope:all', `全部 (${evaluatedSuppliers.length})`],
                ['llm', 'scope:llm', `LLM (${llmTotalCount})`],
                ['apiMcp', 'scope:apiMcp', `API (${apiTotalCount})`],
              ].map(([catKey, scopeVal, label]) => (
                <button
                  key={catKey}
                  type="button"
                  className="sup-fc-rail-cat"
                  aria-pressed={railCat === catKey && !focusedSupplier}
                  onClick={() => {
                    setRailCat(catKey);
                    setTargetScope(scopeVal);
                    setActiveSlotIdx(null);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="sup-fc-rail-list">
              {/* Overview Card */}
              <button
                type="button"
                className="sup-fc-nav-card"
                data-tone={overviewStats.shortageCount > 0 ? 'warning' : 'healthy'}
                aria-pressed={!focusedSupplier}
                onClick={() => {
                  setTargetScope(railCat === 'llm' ? 'scope:llm' : railCat === 'apiMcp' ? 'scope:apiMcp' : 'scope:all');
                  setActiveSlotIdx(null);
                }}
              >
                <div className="sup-fc-nav-top">
                  <span className="sup-fc-nav-name">
                    {railCat === 'llm' ? 'LLM 消耗与续航总览' : railCat === 'apiMcp' ? 'API 消耗与续航总览' : '全平台消耗与续航总览'}
                  </span>
                  <span className="sup-fc-nav-pill" data-tone={overviewStats.shortageCount > 0 ? 'warning' : 'healthy'}>
                    {overviewStats.shortageCount > 0
                      ? `${overviewStats.shortageCount} 家需补`
                      : overviewStats.shortestDays !== null
                        ? `最短 ${Math.round(overviewStats.shortestDays)}天`
                        : '全部充足'}
                  </span>
                </div>
                <div className="sup-fc-nav-sub">
                  <span>今日 <strong>{formatMoney(Math.round(overviewStats.todayCost * 100), currency)}</strong></span>
                  <span>近7天 {formatMoney(Math.round(overviewStats.sum7d * 100), currency)}</span>
                </div>
              </button>

              {/* 1-Click Individual Supplier Cards */}
              {railSuppliers.map((sup) => {
                const badge = describeNavBadge(sup);
                const isSelected = focusedSupplier?.id === sup.id;
                return (
                  <button
                    key={sup.id}
                    type="button"
                    className="sup-fc-nav-card"
                    data-tone={badge.tone}
                    aria-pressed={isSelected}
                    title={sup.name}
                    onClick={() => {
                      setTargetScope(`supplier:${sup.id}`);
                      setActiveSlotIdx(null);
                    }}
                  >
                    <div className="sup-fc-nav-top">
                      <span className="sup-fc-nav-name">{shortSupplierNavName(sup.name)}</span>
                      <span className="sup-fc-nav-pill" data-tone={badge.tone}>{badge.text}</span>
                    </div>
                    <div className="sup-fc-nav-sub">
                      <span>
                        {sup.latestBalance === null
                          ? '尚未获取余量'
                          : <>余 <strong>{formatQuotaValue(sup.latestBalance, sup.unit)}</strong></>}
                      </span>
                      <span>
                        {sup.burn24h > 0
                          ? `今日 ${formatQuotaValue(sup.burn24h, sup.unit === '%' ? currency : sup.unit)}`
                          : '今日 0'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </nav>

          {/* ==================== RIGHT STAGE: OVERVIEW OR SINGLE SUPPLIER ==================== */}
          <div className="sup-fc-stage">
            {!focusedSupplier ? (
              <>
                <div className="sup-fc-metrics">
                  <div className="sup-fc-metric">
                    <span>今天花了多少</span>
                    <strong>{formatMoney(Math.round(overviewStats.todayCost * 100), currency)}</strong>
                    <small>
                      昨天 {formatMoney(Math.round(overviewStats.yestCost * 100), currency)}
                      {' · '}今日调用 {overviewStats.todayReqs.toLocaleString('zh-CN')} 次
                    </small>
                  </div>

                  <div className="sup-fc-metric">
                    <span>
                      近 7 天总花费
                      {overviewStats.trendPct !== null && (
                        <em className="sup-fc-trend-pill" data-tone={overviewStats.trendPct > 10 ? 'up' : overviewStats.trendPct < -10 ? 'down' : 'flat'}>
                          {overviewStats.trendPct > 0 ? `比前7天多 +${overviewStats.trendPct}%` : `比前7天少 ${overviewStats.trendPct}%`}
                        </em>
                      )}
                    </span>
                    <strong>{formatMoney(Math.round(overviewStats.sum7d * 100), currency)}</strong>
                    <small>
                      平均每天 {formatMoney(Math.round(overviewStats.recent7Avg * 100), currency)}
                      {' · '}前 7 天共花 {formatMoney(Math.round(overviewStats.sumPrev7d * 100), currency)}
                    </small>
                  </div>

                  <div className="sup-fc-metric">
                    <span>最短一家还能撑多久 ({growthMultiplier}x 流量)</span>
                    <strong
                      data-tone={
                        overviewStats.shortestDays !== null
                          ? (overviewStats.shortestDays <= 5 ? 'critical' : overviewStats.shortestDays <= targetBufferDays ? 'warning' : 'healthy')
                          : 'healthy'
                      }
                    >
                      {overviewStats.shortestDays !== null
                        ? `约 ${formatRunwayDays(overviewStats.shortestDays, { withApprox: false })}`
                        : '全部充足（无消耗流失）'}
                    </strong>
                    <small>
                      {overviewStats.shortestSup
                        ? `最短账户：${shortSupplierNavName(overviewStats.shortestSup.name)}（余 ${formatQuotaValue(overviewStats.shortestSup.latestBalance, overviewStats.shortestSup.unit)}）`
                        : '当前无按量消耗瓶颈'}
                    </small>
                  </div>

                  <div className="sup-fc-metric">
                    <span>按 {targetBufferDays} 天标准现在要充值吗</span>
                    <strong data-tone={overviewStats.shortageCount > 0 ? 'warning' : 'healthy'}>
                      {overviewStats.shortageCount > 0
                        ? `建议充 ${overviewStats.shortageCount} 家（差 ${formatMoney(Math.round(overviewStats.gapTotalCurrency * 100), currency)}）`
                        : '暂无需充值'}
                    </strong>
                    <small>
                      现金池共余 {formatMoney(Math.round(overviewStats.cashPool * 100), currency)}
                      {overviewStats.packPool > 0 ? ` · 次数包折算 ${formatMoney(Math.round(overviewStats.packPool * 100), currency)}` : ''}
                    </small>
                  </div>
                </div>

                <OverviewDailySpendChart
                  dailySeries={supplyDemand?.dailySeries ?? []}
                  aggKey={aggKey}
                  currency={currency}
                  recent7Avg={overviewStats.recent7Avg}
                />

                <div className="sup-fc-pane" aria-label="各家余量够用多久直观对比">
                  <div className="sup-fc-pane-head">
                    <div className="sup-fc-pane-title">
                      <strong>各家余量现在够不够用？（按 {growthMultiplier}x 流量测算 · 点击名称看单家 14 天走势）</strong>
                    </div>
                  </div>

                  {overviewStats.depletable.length > 0 && (
                    <div className="sup-fc-runway-group">
                      <div className="sup-fc-runway-group-title">
                        按量扣费账户（直接对比「还能用多少天」与 {targetBufferDays} 天安全目标）
                      </div>
                      {overviewStats.depletable.map((sup) => {
                        const proj = sup.liveProj;
                        const d = proj.daysToExhaustion;
                        const hasBal = sup.latestBalance !== null;
                        const barVal = !hasBal
                          ? 0
                          : d === null
                            ? 100
                            : Math.max(5, Math.min(100, Math.round((d / Math.max(1, targetBufferDays * 1.5)) * 100)));
                        const tone = !hasBal
                          ? 'unconfigured'
                          : d !== null && d <= 5
                            ? 'critical'
                            : d !== null && d <= targetBufferDays
                              ? 'warning'
                              : 'healthy';
                        const headline = !hasBal
                          ? '待校准余量'
                          : d === null
                            ? '近期 0 消耗 · 充足'
                            : d > targetBufferDays
                              ? `够用 ${formatRunwayDays(d, { withApprox: false })} · 充足`
                              : `仅够 ${formatRunwayDays(d, { withApprox: false })} · 差 +${formatQuotaValue(proj.burnOnlyGapQuota, sup.unit)}`;
                        const belowStaticOnly = hasBal && sup.latestBalance <= sup.warnThreshold && (d === null || d > targetBufferDays);

                        return (
                          <div key={sup.id} className="sup-fc-runway-row">
                            <div className="sup-fc-runway-info">
                              <button
                                type="button"
                                className="sup-fc-name-btn"
                                onClick={() => {
                                  setTargetScope(`supplier:${sup.id}`);
                                  setActiveSlotIdx(null);
                                }}
                              >
                                {sup.name}
                              </button>
                              <small>
                                当前余 <b>{formatQuotaValue(sup.latestBalance, sup.unit)}</b>
                                {' · '}
                                每天耗 {formatQuotaValue(proj.projectedDailyBurn, sup.unit)}
                              </small>
                            </div>

                            <div className="sup-fc-runway-meter">
                              <div className="sup-fc-runway-meter-top">
                                <strong data-tone={tone === 'unconfigured' ? undefined : tone}>{headline}</strong>
                                <span>目标 ≥ {targetBufferDays} 天</span>
                              </div>
                              <progress className="sup-progress" max={100} value={barVal} data-health={tone} />
                              {belowStaticOnly && (
                                <small>实际够用无需急充（仅预设警戒线 {formatQuotaValue(sup.warnThreshold, sup.unit)} 设得较高）</small>
                              )}
                            </div>

                            <div className="ops-actions">
                              <button
                                type="button"
                                className="admin-action sup-btn-sm"
                                onClick={() => {
                                  setTargetScope(`supplier:${sup.id}`);
                                  setActiveSlotIdx(null);
                                }}
                              >
                                看走势
                              </button>
                              {belowStaticOnly && onOpenConfig && (
                                <button type="button" className="admin-action sup-btn-sm" onClick={() => onOpenConfig(sup)}>
                                  改警戒线
                                </button>
                              )}
                              {proj.burnOnlyGapQuota > 0 && onQuickReplenish && (
                                <button
                                  type="button"
                                  className="admin-action primary sup-btn-sm"
                                  onClick={() => onQuickReplenish(sup, {
                                    ...proj,
                                    recommendedTopupQuota: proj.burnOnlyGapQuota,
                                    recommendedTopupCashCurrency: proj.burnOnlyGapCashCurrency,
                                    growthMultiplier,
                                    targetBufferDays,
                                  })}
                                >
                                  去补货
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {overviewStats.cyclic.length > 0 && (
                    <div className="sup-fc-runway-group">
                      <div className="sup-fc-runway-group-title">
                        自动恢复免费 / 包月套餐（到期自动回满 · 无需手工充值）
                      </div>
                      {overviewStats.cyclic.map((sup) => {
                        const isDaily = sup.collectorType === 'aistudio_daily_quota';
                        const dailyCap = isDaily ? Math.max(1, Number(sup.dailyLimit || 20000)) : 100;
                        const hasBal = sup.latestBalance !== null;
                        const pctRemain = !hasBal
                          ? 0
                          : isDaily
                            ? Math.max(4, Math.min(100, Math.round((sup.latestBalance / dailyCap) * 100)))
                            : Math.max(4, Math.min(100, Math.round(sup.latestBalance)));
                        const tone = !hasBal
                          ? 'unconfigured'
                          : sup.latestBalance <= sup.criticalThreshold
                            ? 'critical'
                            : sup.latestBalance <= sup.warnThreshold
                              ? 'warning'
                              : 'healthy';

                        return (
                          <div key={sup.id} className="sup-fc-runway-row">
                            <div className="sup-fc-runway-info">
                              <button
                                type="button"
                                className="sup-fc-name-btn"
                                onClick={() => {
                                  setTargetScope(`supplier:${sup.id}`);
                                  setActiveSlotIdx(null);
                                }}
                              >
                                {sup.name}
                              </button>
                              <small>
                                {isDaily
                                  ? `今日剩 ${formatQuotaValue(sup.latestBalance, '页')} / ${dailyCap.toLocaleString('zh-CN')} 页`
                                  : (sup.planSummary || `本周期剩 ${formatQuotaValue(sup.latestBalance, '%')}`)}
                              </small>
                            </div>

                            <div className="sup-fc-runway-meter">
                              <div className="sup-fc-runway-meter-top">
                                <strong data-tone={tone === 'unconfigured' ? undefined : tone}>
                                  {!hasBal
                                    ? '待校准'
                                    : isDaily
                                      ? `今日余量 ${pctRemain}% · 每天 00:00 自动满额`
                                      : `当前余量 ${sup.latestBalance}% · 每 5h / 7d 自动恢复`}
                                </strong>
                              </div>
                              <progress className="sup-progress" max={100} value={pctRemain} data-health={tone} />
                            </div>

                            <div className="ops-actions">
                              <button
                                type="button"
                                className="admin-action sup-btn-sm"
                                onClick={() => {
                                  setTargetScope(`supplier:${sup.id}`);
                                  setActiveSlotIdx(null);
                                }}
                              >
                                看走势
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : (
              /* ==================== SINGLE SUPPLIER DETAIL VIEW ==================== */
              <>
                <div className="sup-fc-stage-head">
                  <div className="sup-fc-stage-title">
                    <h3>{focusedSupplier.name}（原生单位：{focusedSupplier.unit}）</h3>
                    <span className="sup-fc-nav-pill" data-tone={describeNavBadge(evaluatedSuppliers.find((s) => s.id === focusedSupplier.id) || { ...focusedSupplier, liveProj: singleChartModel || {} }).tone}>
                      {describeNavBadge(evaluatedSuppliers.find((s) => s.id === focusedSupplier.id) || { ...focusedSupplier, liveProj: singleChartModel || {} }).text}
                    </span>
                  </div>
                  <div className="ops-actions">
                    <button
                      type="button"
                      className="admin-action sup-btn-sm"
                      onClick={() => {
                        setTargetScope(railCat === 'llm' ? 'scope:llm' : railCat === 'apiMcp' ? 'scope:apiMcp' : 'scope:all');
                        setActiveSlotIdx(null);
                      }}
                    >
                      ← 返回总览
                    </button>
                    {onOpenConfig && (
                      <button type="button" className="admin-action sup-btn-sm" onClick={() => onOpenConfig(focusedSupplier)}>
                        配置与警戒线
                      </button>
                    )}
                    {focusedSupplier.rechargeUrl && (
                      <a href={focusedSupplier.rechargeUrl} target="_blank" rel="noopener noreferrer" className="admin-action primary sup-btn-sm">
                        去官网充值 ↗
                      </a>
                    )}
                  </div>
                </div>

                <div className="sup-fc-metrics">
                  <div className="sup-fc-metric">
                    <span>当前真实剩余</span>
                    <strong>{formatQuotaValue(focusedSupplier.latestBalance, focusedSupplier.unit)}</strong>
                    <small>
                      {focusedSupplier.collectorType === 'aistudio_daily_quota'
                        ? `每日免费上限 ${Number(focusedSupplier.dailyLimit || 20000).toLocaleString('zh-CN')} 页`
                        : (focusedSupplier.planSummary || `预警线 ${formatQuotaValue(focusedSupplier.warnThreshold, focusedSupplier.unit)}`)}
                    </small>
                  </div>

                  <div className="sup-fc-metric">
                    <span>今日已用 / 近 7 天日均</span>
                    <strong>
                      {formatQuotaValue(singleStats?.todayUsed || 0, focusedSupplier.unit === '%' ? currency : focusedSupplier.unit)}
                    </strong>
                    <small>
                      近 7 天平均每天 {formatQuotaValue(singleStats?.avg7d || 0, focusedSupplier.unit === '%' ? currency : focusedSupplier.unit)}
                      {' · '}14天累计 {formatQuotaValue(singleStats?.sum14d || 0, focusedSupplier.unit === '%' ? currency : focusedSupplier.unit)}
                    </small>
                  </div>

                  <div className="sup-fc-metric">
                    <span>按 {growthMultiplier}x 速度还能用多久</span>
                    <strong
                      data-tone={
                        singleChartModel?.isCyclic
                          ? 'healthy'
                          : singleChartModel?.daysToExhaustion != null
                            ? (singleChartModel.daysToExhaustion <= 5 ? 'critical' : singleChartModel.daysToExhaustion <= targetBufferDays ? 'warning' : 'healthy')
                            : 'healthy'
                      }
                    >
                      {focusedSupplier.collectorType === 'aistudio_daily_quota'
                        ? '每天 00:00 自动满额'
                        : focusedSupplier.unit === '%'
                          ? '每 5h / 7d 自动恢复'
                          : singleChartModel?.daysToExhaustion != null
                            ? `约 ${formatRunwayDays(singleChartModel.daysToExhaustion, { withApprox: false })}`
                            : '近期 0 消耗'}
                    </strong>
                    <small>
                      推演日耗：{focusedSupplier.unit === '%' ? '按套餐限频' : `${formatQuotaValue(singleChartModel?.projectedDailyBurn || 0, focusedSupplier.unit)} / 天`}
                    </small>
                  </div>

                  <div className="sup-fc-metric">
                    <span>{targetBufferDays} 天备货建议</span>
                    <strong data-tone={singleChartModel?.burnOnlyGapQuota > 0 ? 'warning' : 'healthy'}>
                      {singleChartModel?.isCyclic
                        ? '自动恢复无需充值'
                        : singleChartModel?.burnOnlyGapQuota > 0
                          ? `建议补 +${formatQuotaValue(singleChartModel.burnOnlyGapQuota, focusedSupplier.unit)}`
                          : '暂无需充值'}
                    </strong>
                    <small>
                      {singleChartModel?.burnOnlyGapQuota > 0
                        ? `补足后可稳撑 ${targetBufferDays} 天`
                        : `现有余量足以支撑 ${targetBufferDays} 天以上`}
                    </small>
                  </div>
                </div>

                {singleChartModel && (
                  <SupplyDemandDualChart
                    chartModel={singleChartModel}
                    currency={currency}
                    growthMultiplier={growthMultiplier}
                    leadTimeDays={leadTimeDays}
                    zoomSupplyAxis={zoomSupplyAxis}
                    onToggleZoomAxis={() => setZoomSupplyAxis((v) => !v)}
                    activeSlotIdx={activeSlotIdx}
                    onSelectSlot={setActiveSlotIdx}
                  />
                )}
              </>
            )}
          </div>
        </div>
      </section>

      <Panel
        title="近 7 天是哪些前端应用在消耗？"
        note="按接入应用拆分近 7 天前端请求次数、结算积分与对应拉动的上游成本"
      >
        {appDrivers.length === 0 ? (
          <p className="ops-state">
            近 7 天暂无已结算前端请求记录；产生流量后将自动按接入应用拆分消耗占比。
          </p>
        ) : (
          <div className="sup-panel-body">
            <div className="sup-fc-app-grid">
              {pagedApps.map((app) => (
                <div key={app.appId} className="sup-fc-app-item">
                  <div className="sup-fc-app-top">
                    <strong>{app.appName}</strong>
                    <span>上游实耗 {formatMoney(Math.round(app.upstreamCostCurrency7d * 100), currency)} ({app.sharePct}%)</span>
                  </div>
                  <progress className="sup-progress" max={100} value={Math.max(3, Math.round(app.sharePct))} />
                  <div className="sup-fc-app-meta">
                    <span>近 7 天调用 {app.requestCount7d.toLocaleString('zh-CN')} 次 · 扣减 {Math.round(app.settledCredits7d).toLocaleString('zh-CN')} 积分</span>
                    <span>LLM {app.llmSharePct}% / API&amp;MCP {app.apiMcpSharePct}%</span>
                  </div>
                </div>
              ))}
            </div>
            <SupplierPager
              page={safeAppPage}
              pageSize={appDriversPageSize}
              total={appDrivers.length}
              unitLabel="个应用"
              pageSizeOptions={[6, 12, 24]}
              onPageChange={setAppDriversPage}
              onPageSizeChange={setAppDriversPageSize}
              ariaLabel="前端消耗应用分页"
            />
          </div>
        )}
      </Panel>
    </div>
  );
}

/* ==================== SUBPAGE 4: TOPUP & PROCUREMENT LEDGER ==================== */
function LedgerSubpage({
  summary,
  suppliers,
  currency,
  loading,
  pageData,
  catFilter,
  setCatFilter,
  supplierFilter,
  setSupplierFilter,
  invoiceFilter,
  setInvoiceFilter,
  actionFilter,
  setActionFilter,
  page,
  setPage,
  pageSize,
  setPageSize,
  onToggleInvoice,
  onOpenRecordTopup,
}) {
  const topups = pageData.topups ?? [];
  const filteredPaidMinor = Number(pageData.summary?.filteredPaidMinor ?? 0);
  const pendingInvCount = Number(pageData.summary?.pendingInvoiceCount ?? 0);
  const hasFilters = Boolean(catFilter || supplierFilter || invoiceFilter || actionFilter);

  return (
    <div className="sup-subpage-stack">
      <div className="sup-fc-metrics">
        <div className="sup-fc-metric">
          <span>LLM 算力累计实付采购</span>
          <strong>{summary ? formatMoney(summary.topupPaidMinorByCategory.llm || 0, currency) : '读取中…'}</strong>
          <small>推理、向量、语音、生图视频及 OCR 上游充值总额</small>
        </div>
        <div className="sup-fc-metric">
          <span>API / MCP 服务累计实付采购</span>
          <strong>{summary ? formatMoney(summary.topupPaidMinorByCategory.api_mcp || 0, currency) : '读取中…'}</strong>
          <small>第三方行业数据 API 与托管收费 MCP 配额包总额</small>
        </div>
        <div className="sup-fc-metric">
          <span>当前筛选结果实付小计</span>
          <strong>{formatMoney(filteredPaidMinor, currency)}</strong>
          <small>匹配共 {pageData.total} 条充值或余量盘点流水</small>
        </div>
        <div className="sup-fc-metric">
          <span>当前筛选待收进项发票</span>
          <strong data-tone={pendingInvCount > 0 ? 'warning' : 'healthy'}>
            {pendingInvCount} 笔
          </strong>
          <small>
            {pendingInvCount > 0 ? (
              <button
                type="button"
                className="sup-inline-link"
                onClick={() => setInvoiceFilter(invoiceFilter === 'pending' ? '' : 'pending')}
              >
                {invoiceFilter === 'pending' ? '恢复显示全部发票状态' : '点击仅筛选待收票记录'}
              </button>
            ) : '所有实付采购记录均已收齐发票'}
          </small>
        </div>
      </div>

      <Panel
        title="供货商充值与采购台账"
        note="完整记录每一次上游现金充值、资源包增购、接口自动感知到账与人工余量盘点校准，支持按分类、单账户与发票状态分页审计"
        action={
          <button type="button" className="admin-action primary sup-btn-sm" onClick={onOpenRecordTopup}>
            <Plus size={14} aria-hidden="true" />
            <span>线下充值登记 / 盘点校准</span>
          </button>
        }
      >
        <div className="sup-panel-body">
          <div className="sup-filter-bar">
            <select
              className="sup-select"
              aria-label="台账供应商分类筛选"
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
            >
              <option value="">全部分类台账</option>
              <option value="llm">仅 LLM 模型供应商</option>
              <option value="api_mcp">仅 API / MCP 供应商</option>
            </select>

            <select
              className="sup-select"
              aria-label="台账供货商账户筛选"
              value={supplierFilter}
              onChange={(e) => setSupplierFilter(e.target.value)}
            >
              <option value="">全部供货商账户</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  [{s.category === 'llm' ? 'LLM' : 'API/MCP'}] {s.name}
                </option>
              ))}
            </select>

            <select
              className="sup-select"
              aria-label="台账登记类型筛选"
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
            >
              <option value="">全部登记类型</option>
              <option value="topup">账户充值</option>
              <option value="pack_purchase">增购资源包</option>
              <option value="calibrate">盘点校准锚点</option>
            </select>

            <select
              className="sup-select"
              aria-label="台账进项发票状态筛选"
              value={invoiceFilter}
              onChange={(e) => setInvoiceFilter(e.target.value)}
            >
              <option value="">全部发票状态</option>
              <option value="pending">待收进项发票</option>
              <option value="received">已收进项发票</option>
              <option value="na">无需开票（校准/感知）</option>
            </select>

            {hasFilters && (
              <button
                type="button"
                className="sup-reset-link"
                onClick={() => {
                  setCatFilter('');
                  setSupplierFilter('');
                  setActionFilter('');
                  setInvoiceFilter('');
                }}
              >
                清除台账筛选
              </button>
            )}
          </div>

          {loading ? (
            <p role="status" className="ops-state">正在读取采购台账分页记录…</p>
          ) : topups.length === 0 ? (
            <p className="ops-state">当前筛选条件下暂无充值或校准记录。点击右上角「登记充值 / 盘点校准」即可记入台账。</p>
          ) : (
            <>
              <div className="sup-table-wrap">
                <table className="sup-table">
                  <thead>
                    <tr>
                      <th>登记时间</th>
                      <th>类别</th>
                      <th>供货商账户</th>
                      <th>登记类型</th>
                      <th>实付现金</th>
                      <th>入账 / 校准额度</th>
                      <th>操作后余量</th>
                      <th>付款方式 · 单号 · 备注</th>
                      <th>经办人</th>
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
                        <td>
                          {r.actionType === 'calibrate'
                            ? `校准为 ${formatQuotaValue(r.addedQuota, r.unit)}`
                            : r.addedQuota > 0
                              ? `+ ${formatQuotaValue(r.addedQuota, r.unit)}`
                              : '按官方接口实时余量'}
                        </td>
                        <td>{formatQuotaValue(r.balanceAfter, r.unit)}</td>
                        <td>
                          <div className="sup-tbl-primary">
                            <span>{[r.paymentMethod, r.externalRef].filter(Boolean).join(' · ') || '—'}</span>
                            {r.note && <small>{r.note}</small>}
                          </div>
                        </td>
                        <td>{r.operatorName || '系统自动'}</td>
                        <td>
                          {r.invoiceStatus === 'na' ? (
                            <span className="sup-tag" data-tone="muted">无需开票</span>
                          ) : (
                            <button
                              type="button"
                              className="admin-action sup-btn-sm"
                              onClick={() => onToggleInvoice(r)}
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

              <SupplierPager
                page={pageData.page || page}
                pageSize={pageData.pageSize || pageSize}
                total={pageData.total}
                unitLabel="条"
                pageSizeOptions={[10, 20, 50]}
                onPageChange={setPage}
                onPageSizeChange={setPageSize}
                ariaLabel="充值与采购台账分页"
              />
            </>
          )}
        </div>
      </Panel>
    </div>
  );
}

/* ==================== SUBPAGE 5: EMAIL ALERTS & NOTIFICATION SETTINGS ==================== */
function AlertsSubpage({
  alertSettings,
  suppliers,
  loading,
  pageData,
  catFilter,
  setCatFilter,
  supplierFilter,
  setSupplierFilter,
  levelFilter,
  setLevelFilter,
  statusFilter,
  setStatusFilter,
  page,
  setPage,
  pageSize,
  setPageSize,
  mailConfigOpen,
  setMailConfigOpen,
  mailForm,
  setMailForm,
  modalBusy,
  onSubmitMailSettings,
  onSendTestMail,
  onAckAlert,
}) {
  const events = pageData.events ?? [];
  const recipients = alertSettings?.recipients || 'ffdeml@gmail.com';
  const driverName = alertSettings?.driver === 'aliyun_directmail'
    ? '阿里云 DirectMail HTTPS API'
    : alertSettings?.driver === 'resend_api'
      ? 'Resend HTTPS API'
      : '标准 SMTP over TLS / STARTTLS';
  const hasFilters = Boolean(catFilter || supplierFilter || levelFilter || statusFilter);

  return (
    <div className="sup-subpage-stack">
      <Panel
        title="供货商邮件预警通道设置"
        note={`所有 P0 紧急、P1 预警、巡检失败与恢复回执自动区分 [LLM 供应商]、[API 供应商] 与 [MCP 供应商] 投递至 ${recipients}`}
        action={
          <div className="ops-actions">
            <button type="button" className="admin-action sup-btn-sm" disabled={modalBusy} onClick={onSendTestMail}>
              发送测试邮件
            </button>
            <button
              type="button"
              className={`admin-action sup-btn-sm ${mailConfigOpen ? '' : 'primary'}`}
              aria-expanded={mailConfigOpen}
              onClick={() => setMailConfigOpen(!mailConfigOpen)}
            >
              {mailConfigOpen ? '收起通道配置' : '编辑发信与收件配置'}
            </button>
          </div>
        }
      >
        <div className="sup-panel-body">
          <div className="sup-fc-metrics">
            <div className="sup-fc-metric">
              <span>预警发信总开关</span>
              <strong data-tone={alertSettings?.enabled !== false ? 'healthy' : 'warning'}>
                {alertSettings?.enabled !== false ? '已启用自动告警' : '已暂停邮件投递'}
              </strong>
              <small>活跃待确认告警：{pageData.summary?.activeCount ?? 0} 条</small>
            </div>
            <div className="sup-fc-metric">
              <span>告警收件人邮箱</span>
              <strong>{recipients}</strong>
              <small>支持多个邮箱逗号分隔同时接收</small>
            </div>
            <div className="sup-fc-metric">
              <span>当前发信驱动通道</span>
              <strong>{driverName}</strong>
              <small>{alertSettings?.secretHint ? `已挂载密钥（${alertSettings.secretHint}）` : '使用默认环境变量或待配发信密钥'}</small>
            </div>
            <div className="sup-fc-metric">
              <span>防骚扰重发冷却周期</span>
              <strong>P0 {alertSettings?.criticalRepeatMinutes || 120}m / P1 {alertSettings?.warningRepeatMinutes || 1440}m</strong>
              <small>点击「确认静默 (Ack)」后 24 小时内不再重复发信</small>
            </div>
          </div>

          {mailConfigOpen && (
            <form className="sup-inline-mail-form" onSubmit={onSubmitMailSettings}>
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
                  <span>发信密码 / 密钥（AES-256-GCM 加密保存，留空保持原值）</span>
                  <input type="password" placeholder={alertSettings?.secretHint || 'SMTP 密码或 API Secret'} value={mailForm.secretValue} onChange={(e) => setMailForm({ ...mailForm, secretValue: e.target.value })} />
                </label>

                <label className="admin-field">
                  <span>P0 紧急重发间隔 / P1 预警间隔（分钟）</span>
                  <div className="ops-actions">
                    <input type="number" min="15" value={mailForm.criticalRepeatMinutes} onChange={(e) => setMailForm({ ...mailForm, criticalRepeatMinutes: e.target.value })} aria-label="P0重发分钟" />
                    <input type="number" min="60" value={mailForm.warningRepeatMinutes} onChange={(e) => setMailForm({ ...mailForm, warningRepeatMinutes: e.target.value })} aria-label="P1重发分钟" />
                  </div>
                </label>
              </div>

              <div className="sup-inline-mail-foot">
                <label className="sup-toggle-check">
                  <input
                    type="checkbox"
                    checked={Boolean(mailForm.enabled)}
                    onChange={(e) => setMailForm({ ...mailForm, enabled: e.target.checked })}
                  />
                  <span>启用供货商水位预警与恢复邮件自动投递</span>
                </label>

                <div className="ops-actions">
                  <button type="button" className="admin-action sup-btn-sm" onClick={() => setMailConfigOpen(false)}>取消</button>
                  <button type="submit" className="admin-action primary sup-btn-sm" disabled={modalBusy}>保存邮件预警设置</button>
                </div>
              </div>
            </form>
          )}
        </div>
      </Panel>

      <Panel
        title="邮件预警与渠道熔断记录"
        note="按触发时间倒序分页展示所有 P0 紧急、P1 预警、巡检异常与恢复闭环事件"
      >
        <div className="sup-panel-body">
          <div className="sup-filter-bar">
            <div className="sup-pill-bar">
              {[
                ['', '全部状态'],
                ['active', '活跃待确认'],
                ['acked', '已确认静默'],
                ['resolved', '已恢复闭环'],
              ].map(([val, label]) => (
                <button
                  key={val || 'all'}
                  type="button"
                  className="sup-pill"
                  aria-pressed={statusFilter === val}
                  onClick={() => setStatusFilter(val)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="sup-controls">
              <select
                className="sup-select"
                aria-label="预警级别筛选"
                value={levelFilter}
                onChange={(e) => setLevelFilter(e.target.value)}
              >
                <option value="">全部告警级别</option>
                <option value="critical">P0 紧急待充</option>
                <option value="warning">P1 水位预警</option>
                <option value="sync_error">巡检同步异常</option>
                <option value="recovered">充值后已恢复</option>
              </select>

              <select
                className="sup-select"
                aria-label="预警分类筛选"
                value={catFilter}
                onChange={(e) => setCatFilter(e.target.value)}
              >
                <option value="">全部分类</option>
                <option value="llm">仅 LLM 模型供应商</option>
                <option value="api_mcp">仅 API / MCP 供应商</option>
              </select>

              <select
                className="sup-select"
                aria-label="预警供货商筛选"
                value={supplierFilter}
                onChange={(e) => setSupplierFilter(e.target.value)}
              >
                <option value="">全部供货商</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>

              {hasFilters && (
                <button
                  type="button"
                  className="sup-reset-link"
                  onClick={() => {
                    setStatusFilter('');
                    setLevelFilter('');
                    setCatFilter('');
                    setSupplierFilter('');
                  }}
                >
                  清除筛选
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <p role="status" className="ops-state">正在读取邮件预警分页记录…</p>
          ) : events.length === 0 ? (
            <p className="ops-state">当前筛选条件下暂无触发的预警或熔断事件。</p>
          ) : (
            <>
              <div className="sup-table-wrap">
                <table className="sup-table">
                  <thead>
                    <tr>
                      <th>触发时间</th>
                      <th>级别</th>
                      <th>类别</th>
                      <th>供货商账户</th>
                      <th>完整预警原因</th>
                      <th>最近一次邮件投递</th>
                      <th>状态与操作</th>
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
                        <td>
                          <div className="sup-tbl-primary">
                            <strong>{ev.deliveryStatus === 'sent' ? '已提交发送' : ev.deliveryStatus === 'failed' ? '发送失败' : ev.deliveryStatus === 'pending' ? '待确认' : '未发送'}</strong>
                            <span>{ev.deliveryDetail || ev.deliveryStatus}</span>
                          </div>
                        </td>
                        <td>
                          {ev.status === 'active' ? (
                            <button type="button" className="admin-action sup-btn-sm" onClick={() => onAckAlert(ev)}>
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

              <SupplierPager
                page={pageData.page || page}
                pageSize={pageData.pageSize || pageSize}
                total={pageData.total}
                unitLabel="条"
                pageSizeOptions={[10, 20, 50]}
                onPageChange={setPage}
                onPageSizeChange={setPageSize}
                ariaLabel="邮件预警记录分页"
              />
            </>
          )}
        </div>
      </Panel>
    </div>
  );
}

/* ==================== CHARTS & PROJECTION MATH HELPERS ==================== */
function SnapshotTrendChart({ supplierId, unit }) {
  const [snapshots, setSnapshots] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    apiRequest(`/api/admin/suppliers/${supplierId}/snapshots?days=14`)
      .then(res => { if (active) setSnapshots(res.data?.snapshots ?? []); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [supplierId]);

  const heading = <small>近期剩余额度水位趋势（单位：{unit}）</small>;
  if (!snapshots?.length) {
    const message = failed ? '加载水位趋势失败，请重新打开配置。'
      : snapshots === null ? '正在加载水位趋势…' : '暂无历史水位采样点，执行巡检或登记充值后将自动绘制剩余额度变化曲线。';
    return <div className="sup-chart-box">{heading}<p className="sup-chart-state" role="status">{message}</p></div>;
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
      {heading}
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

function niceCeilAmount(rawGap) {
  if (!Number.isFinite(rawGap) || rawGap <= 0) return 0;
  if (rawGap >= 10_000) return Math.ceil(rawGap / 1_000) * 1_000;
  if (rawGap >= 1_000) return Math.ceil(rawGap / 100) * 100;
  if (rawGap >= 200) return Math.ceil(rawGap / 50) * 50;
  return Math.ceil(rawGap / 10) * 10;
}

function addDaysIsoDate(baseIso, offsetDays) {
  if (!Number.isFinite(offsetDays) || offsetDays > 365) return null;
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

  const isCyclicPct = sup.unit === '%' || sup.collectorType === 'aistudio_daily_quota';
  let daysToWarn = null;
  let daysToCritical = null;
  let daysToExhaustion = null;

  if (latestBalance !== null && !isCyclicPct) {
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
  } else if (latestBalance !== null && isCyclicPct) {
    if (latestBalance <= criticalThreshold) {
      daysToCritical = 0;
      daysToWarn = 0;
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
  let burnOnlyGapQuota = 0;
  if (latestBalance !== null && !isCyclicPct) {
    const targetSafeStock = Math.max(
      warnThreshold * 1.2,
      criticalThreshold + projectedDailyBurn * targetBufferDays,
    );
    recommendedTopupQuota = niceCeilAmount(Math.max(0, targetSafeStock - latestBalance));
    burnOnlyGapQuota = projectedDailyBurn > 0.0001
      ? niceCeilAmount(Math.max(0, projectedDailyBurn * targetBufferDays - latestBalance))
      : 0;
  }
  const recommendedTopupCashCurrency = Math.round(recommendedTopupQuota * unitCostCurrency * 100) / 100;
  const burnOnlyGapCashCurrency = Math.round(burnOnlyGapQuota * unitCostCurrency * 100) / 100;

  const isDailyReset = sup.collectorType === 'aistudio_daily_quota';
  const dailyCap = isDailyReset ? Math.max(1, Number(sup.dailyLimit || sup.collectorConfig?.dailyLimit || 20000)) : null;

  const forecastPoints = [];
  if (latestBalance !== null) {
    for (let d = 1; d <= 14; d++) {
      if (isDailyReset && dailyCap !== null) {
        forecastPoints.push({
          dayOffset: d,
          date: addDaysIsoDate(baseIso, d),
          expectedBalance: Math.round(Math.max(0, dailyCap - projectedDailyBurn) * 100) / 100,
          optimisticBalance: Math.round(Math.max(0, dailyCap - projectedDailyBurn * 0.8) * 100) / 100,
          conservativeBalance: Math.round(Math.max(0, dailyCap - projectedDailyBurn * 1.25) * 100) / 100,
        });
      } else if (sup.unit === '%') {
        forecastPoints.push({
          dayOffset: d,
          date: addDaysIsoDate(baseIso, d),
          expectedBalance: Math.round(latestBalance * 100) / 100,
          optimisticBalance: Math.round(Math.min(100, latestBalance) * 100) / 100,
          conservativeBalance: Math.round(Math.max(0, latestBalance) * 100) / 100,
        });
      } else {
        forecastPoints.push({
          dayOffset: d,
          date: addDaysIsoDate(baseIso, d),
          expectedBalance: Math.round(Math.max(0, latestBalance - projectedDailyBurn * d) * 100) / 100,
          optimisticBalance: Math.round(Math.max(0, latestBalance - projectedDailyBurn * 0.8 * d) * 100) / 100,
          conservativeBalance: Math.round(Math.max(0, latestBalance - projectedDailyBurn * 1.25 * d) * 100) / 100,
        });
      }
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
    burnOnlyGapQuota,
    burnOnlyGapCashCurrency,
    dailyCapacityUsagePct: isDailyReset && dailyCap ? Math.round((projectedDailyBurn / dailyCap) * 10000) / 100 : null,
    forecastPoints,
  };
}

function formatAxisTick(val, span) {
  if (!Number.isFinite(val)) return '0';
  if (Math.abs(val) >= 10000) return `${(val / 1000).toFixed(val >= 100000 ? 0 : 1)}k`;
  if (span < 2) return val.toFixed(2);
  if (span < 25) return val.toFixed(1);
  return Math.round(val).toLocaleString('zh-CN');
}

function formatBarCallout(val) {
  const n = Number(val) || 0;
  if (n <= 0) return '';
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  if (n >= 100) return String(Math.round(n));
  if (n >= 10) return n.toFixed(1);
  return n.toFixed(2).replace(/\.?0+$/, '');
}

function SupplyDemandDualChart({
  chartModel,
  currency,
  growthMultiplier,
  leadTimeDays,
  zoomSupplyAxis = true,
  onToggleZoomAxis,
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
          <span>提示：完成任一供货商首次余额校准或云财务凭据巡检后，此处即自动生成「每日消耗趋势 + 后端供给衰减推演双图」。</span>
        </div>
      </div>
    );
  }

  const W = 880;
  const H1 = 185;
  const H2 = 205;
  const padL = 62;
  const padR = 26;
  const padT = 28;
  const padB1 = 26;
  const padB2 = 30;
  const plotW = W - padL - padR;
  const plotH1 = H1 - padT - padB1;
  const plotH2 = H2 - padT - padB2;
  const stepX = totalSlots > 1 ? plotW / (totalSlots - 1) : plotW;
  const colW = Math.max(9, Math.min(22, stepX * 0.64));
  const xOf = (idx) => Math.round((padL + idx * stepX) * 10) / 10;

  const todayIdx = Math.max(0, histCount - 1);
  const todayX = xOf(todayIdx);

  // ---------- Pane 1: Dedicated Daily Consumption & 7d Moving Average ----------
  const rawMaxDemand = Math.max(
    0,
    ...slots.map((p) => Math.max(Number(p.primaryDemand) || 0, Number(p.secondaryCost) || 0)),
  );
  const maxDemandVal = rawMaxDemand > 0 ? rawMaxDemand * 1.24 : 1;
  const baseY1 = padT + plotH1;
  const yOfDemand = (val) => {
    const clamped = Math.max(0, Math.min(maxDemandVal, Number(val) || 0));
    return Math.round((baseY1 - (clamped / maxDemandVal) * plotH1) * 10) / 10;
  };
  const hOfDemand = (val) => {
    const clamped = Math.max(0, Math.min(maxDemandVal, Number(val) || 0));
    return Math.round(((clamped / maxDemandVal) * plotH1) * 10) / 10;
  };

  // Compute 7-day rolling moving average across historical cost bars
  const ma7Points = hist
    .map((_, idx) => {
      const win = hist.slice(Math.max(0, idx - 6), idx + 1);
      const avg = win.reduce((acc, item) => acc + (Number(item.secondaryCost) || 0), 0) / Math.max(1, win.length);
      return `${xOf(idx)},${yOfDemand(avg)}`;
    })
    .join(' ');

  const projBurnY = chartModel.projectedDailyBurn > 0 ? yOfDemand(chartModel.projectedDailyBurn) : null;

  // ---------- Pane 2: Dedicated Supply Sufficiency & Adaptive-Zoom Decay ----------
  const supplyValues = [
    ...hist.map((p) => p.balance).filter((v) => v !== null && Number.isFinite(Number(v))).map(Number),
    ...fut.flatMap((p) => [p.balance, p.optimisticBalance, p.conservativeBalance]).filter((v) => v !== null && Number.isFinite(Number(v))).map(Number),
  ];
  const dataMin = supplyValues.length > 0 ? Math.min(...supplyValues) : 0;
  const dataMax = supplyValues.length > 0 ? Math.max(...supplyValues) : 1;
  const rawSpan = Math.max(dataMax - dataMin, dataMax * 0.08, 1);

  // Only expand Y-axis to include static critLine if it is reasonably near the actual balance range (prevents 10x oversized preset threshold from crushing curve flat!)
  const critNearRange = chartModel.critLine > 0 && chartModel.critLine <= dataMax * 1.35;
  const warnNearRange = chartModel.warnLine > 0 && chartModel.warnLine <= dataMax * 1.25;

  let yMin2 = 0;
  let yMax2 = Math.max(
    1,
    dataMax * 1.14,
    critNearRange ? chartModel.critLine * 1.1 : 0,
    warnNearRange ? chartModel.warnLine * 1.08 : 0,
  );
  if (zoomSupplyAxis && !chartModel.isCyclic && dataMin > rawSpan * 1.2) {
    yMin2 = Math.max(0, Math.floor((dataMin - rawSpan * 0.35) * 10) / 10);
    yMax2 = Math.ceil((dataMax + rawSpan * 0.32) * 10) / 10;
    if (chartModel.critLine >= yMin2 * 0.85 && chartModel.critLine <= yMax2 * 1.15) {
      yMin2 = Math.min(yMin2, chartModel.critLine * 0.9);
      yMax2 = Math.max(yMax2, chartModel.critLine * 1.08);
    }
  }
  const span2 = Math.max(0.01, yMax2 - yMin2);
  const baseY2 = padT + plotH2;
  const yOfSupply = (val) => {
    const num = Number(val) || 0;
    const clamped = Math.max(yMin2, Math.min(yMax2, num));
    return Math.round((baseY2 - ((clamped - yMin2) / span2) * plotH2) * 10) / 10;
  };

  const validHistSupply = hist
    .map((p, idx) => (p.balance === null ? null : { idx, x: xOf(idx), y: yOfSupply(p.balance), val: Number(p.balance) }))
    .filter(Boolean);
  const histPoints = validHistSupply.map((p) => `${p.x},${p.y}`).join(' ');
  const histAreaPolygon = validHistSupply.length > 1
    ? [
        `${validHistSupply[0].x},${baseY2}`,
        ...validHistSupply.map((p) => `${p.x},${p.y}`),
        `${validHistSupply[validHistSupply.length - 1].x},${baseY2}`,
      ].join(' ')
    : '';

  const anchorBalance = hist[todayIdx]?.balance ?? chartModel.currentSupply ?? 0;
  const anchorY = yOfSupply(anchorBalance);
  const anchorPoint = `${todayX},${anchorY}`;

  const projPolyline = fut.length > 0
    ? [anchorPoint, ...fut.map((p, i) => `${xOf(histCount + i)},${yOfSupply(p.balance)}`)].join(' ')
    : '';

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

  const warnVisible = chartModel.warnLine >= yMin2 && chartModel.warnLine <= yMax2;
  const critVisible = chartModel.critLine >= yMin2 && chartModel.critLine <= yMax2;
  const warnY = warnVisible ? yOfSupply(chartModel.warnLine) : null;
  const critY = critVisible ? yOfSupply(chartModel.critLine) : null;
  const critAboveChart = chartModel.critLine > yMax2;

  const firstHistSupply = validHistSupply[0] || null;
  const lastFutSupply = fut.length > 0
    ? { x: xOf(histCount + fut.length - 1), y: yOfSupply(fut[fut.length - 1].balance), val: Number(fut[fut.length - 1].balance) }
    : null;

  const inspectedIdx = activeSlotIdx !== null && slots[activeSlotIdx] ? activeSlotIdx : todayIdx;
  const inspected = slots[inspectedIdx];

  return (
    <div className="sup-fc-chart-wrap">
      <div className="sup-fc-pane-stack">
        {/* ==================== PANE 1: DEDICATED CONSUMPTION TREND ==================== */}
        <div className="sup-fc-pane">
          <div className="sup-fc-pane-head">
            <div className="sup-fc-pane-title">
              <strong>① 过去 14 天每天用了多少（单位：{chartModel.unit}/天）</strong>
            </div>
            <div className="sup-fc-legend-items">
              <span className="sup-fc-legend-item">
                <i className="sup-fc-swatch" data-kind="cost" />
                每天实际用量
              </span>
              <span className="sup-fc-legend-item">
                <i className="sup-fc-swatch" data-kind="ma7" />
                7天平均线
              </span>
              <span className="sup-fc-legend-item">
                <i className="sup-fc-swatch" data-kind="proj" />
                未来预计每天用量 ({growthMultiplier}x)
              </span>
            </div>
          </div>

          <svg
            viewBox={`0 0 ${W} ${H1}`}
            className="sup-fc-pane-svg"
            role="img"
            aria-label="近14天每日消耗趋势与7日均线图"
          >
            <rect x={padL} y={padT} width={Math.max(0, todayX - padL)} height={plotH1} className="sup-fc-zone-hist" />
            <rect x={todayX} y={padT} width={Math.max(0, W - padR - todayX)} height={plotH1} className="sup-fc-zone-proj" />

            {[0, 0.33, 0.67, 1].map((ratio) => {
              const y = Math.round(padT + plotH1 * (1 - ratio));
              const val = rawMaxDemand > 0 ? maxDemandVal * ratio : 0;
              return (
                <g key={`d-grid-${ratio}`}>
                  <line x1={padL} y1={y} x2={W - padR} y2={y} className="sup-fc-grid-line" />
                  <text x={padL - 6} y={y + 4} textAnchor="end" className="sup-fc-svg-label">
                    {rawMaxDemand > 0 ? formatAxisTick(val, maxDemandVal) : '0'}
                  </text>
                </g>
              );
            })}

            <text x={padL + 8} y={padT + 13} className="sup-fc-svg-label">
              {rawMaxDemand > 0 ? '← 过去 14 天每日实耗（柱顶数字为当日实耗）' : '← 过去 14 天暂无消耗记录'}
            </text>
            <text x={todayX + 8} y={padT + 13} className="sup-fc-svg-badge">
              推演日耗：{formatQuotaValue(chartModel.projectedDailyBurn, chartModel.unit)}/天 →
            </text>

            {slots.map((slot, idx) => {
              const cx = xOf(idx);
              const hPrimary = hOfDemand(slot.primaryDemand);
              const hCost = hOfDemand(slot.secondaryCost);
              const labelStr = !slot.isProjected ? formatBarCallout(slot.secondaryCost || slot.primaryDemand) : '';
              if (slot.isProjected) {
                return hCost > 0 ? (
                  <rect
                    key={`dbar-${slot.date}`}
                    x={cx - colW * 0.34}
                    y={baseY1 - hCost}
                    width={colW * 0.68}
                    height={Math.max(2, hCost)}
                    className="sup-fc-bar-proj"
                  />
                ) : null;
              }
              return (
                <g key={`dbar-${slot.date}`}>
                  {chartModel.mode === 'aggregate' && hPrimary > 0 && (
                    <rect
                      x={cx - colW * 0.42}
                      y={baseY1 - hPrimary}
                      width={colW * 0.84}
                      height={Math.max(2, hPrimary)}
                      className="sup-fc-bar-retail"
                    />
                  )}
                  {hCost > 0 && (
                    <rect
                      x={cx - colW * (chartModel.mode === 'aggregate' ? 0.26 : 0.38)}
                      y={baseY1 - hCost}
                      width={colW * (chartModel.mode === 'aggregate' ? 0.52 : 0.76)}
                      height={Math.max(2.5, hCost)}
                      className="sup-fc-bar-cost"
                    />
                  )}
                  {labelStr && (
                    <text
                      x={cx}
                      y={Math.max(padT + 11, baseY1 - Math.max(hCost, hPrimary) - 4)}
                      textAnchor="middle"
                      className="sup-fc-bar-val"
                    >
                      {labelStr}
                    </text>
                  )}
                </g>
              );
            })}

            {rawMaxDemand > 0 && ma7Points && <polyline points={ma7Points} className="sup-fc-ma-line" />}
            {projBurnY !== null && fut.length > 0 && (
              <line x1={todayX} y1={projBurnY} x2={W - padR} y2={projBurnY} className="sup-fc-proj-burn-line" />
            )}
            <line x1={todayX} y1={padT} x2={todayX} y2={baseY1} className="sup-fc-today-line" />

            {slots.map((slot, idx) => {
              const showLabel = idx === 0 || idx === todayIdx || idx === totalSlots - 1 || idx % 4 === 0;
              if (!showLabel) return null;
              return (
                <text
                  key={`dlbl-${slot.date}`}
                  x={xOf(idx)}
                  y={H1 - 7}
                  textAnchor="middle"
                  className={idx === todayIdx ? 'sup-fc-svg-badge' : 'sup-fc-svg-label'}
                >
                  {idx === todayIdx ? `今日(${slot.date.slice(5)})` : slot.date.slice(5)}
                </text>
              );
            })}

            {slots.map((slot, idx) => (
              <rect
                key={`dhit-${slot.date}-${idx}`}
                x={xOf(idx) - stepX / 2}
                y={padT}
                width={stepX}
                height={plotH1}
                data-active={inspectedIdx === idx}
                className="sup-fc-hit-col"
                onMouseEnter={() => onSelectSlot(idx)}
                onClick={() => onSelectSlot(idx)}
              />
            ))}
          </svg>
        </div>

        {/* ==================== PANE 2: DEDICATED SUPPLY SUFFICIENCY & DECAY ==================== */}
        <div className="sup-fc-pane">
          <div className="sup-fc-pane-head">
            <div className="sup-fc-pane-title">
              <strong>② 余量变化与未来 14 天剩余预测（单位：{chartModel.unit}）</strong>
            </div>
            <div className="sup-fc-pane-stats">
              {!chartModel.isCyclic && onToggleZoomAxis && (
                <button
                  type="button"
                  className="sup-fc-preset-btn"
                  aria-pressed={zoomSupplyAxis}
                  onClick={onToggleZoomAxis}
                >
                  {zoomSupplyAxis ? '纵轴：放大看变化细节' : '纵轴：从 0 看剩余比例'}
                </button>
              )}
            </div>
          </div>

          <svg
            viewBox={`0 0 ${W} ${H2}`}
            className="sup-fc-pane-svg"
            role="img"
            aria-label="前后端供需历史与未来14天补货推演图"
          >
            <rect x={padL} y={padT} width={Math.max(0, todayX - padL)} height={plotH2} className="sup-fc-zone-hist" />
            <rect x={todayX} y={padT} width={Math.max(0, W - padR - todayX)} height={plotH2} className="sup-fc-zone-proj" />

            {[0, 0.33, 0.67, 1].map((ratio) => {
              const y = Math.round(padT + plotH2 * (1 - ratio));
              const val = yMin2 + span2 * ratio;
              return (
                <g key={`s-grid-${ratio}`}>
                  <line x1={padL} y1={y} x2={W - padR} y2={y} className="sup-fc-grid-line" />
                  <text x={padL - 6} y={y + 4} textAnchor="end" className="sup-fc-svg-label">
                    {formatAxisTick(val, span2)}
                  </text>
                </g>
              );
            })}

            <text x={padL + 8} y={padT + 13} className="sup-fc-svg-label">
              ← 过去 14 天可用水位变化
            </text>
            <text x={todayX + 8} y={padT + 13} className="sup-fc-svg-badge">
              {chartModel.isCyclic
                ? '未来 14 天周期自动满额恢复水准 →'
                : `未来 14 天库存余量推演（${growthMultiplier.toFixed(1)}x 流速${chartModel.daysToExhaustion != null ? ` · 预计可撑 ${formatRunwayDays(chartModel.daysToExhaustion, { withApprox: false })}` : ''}）→`}
            </text>

            {warnY !== null && (
              <line x1={padL} y1={warnY} x2={W - padR} y2={warnY} className="sup-fc-warn-line" />
            )}
            {critY !== null && (
              <g>
                <line x1={padL} y1={critY} x2={W - padR} y2={critY} className="sup-fc-crit-line" />
                <text x={W - padR - 4} y={Math.max(padT + 12, critY - 4)} textAnchor="end" className="sup-fc-svg-crit-label">
                  红线 {formatQuotaValue(chartModel.critLine, chartModel.unit)}
                </text>
              </g>
            )}

            {histAreaPolygon && <polygon points={histAreaPolygon} className="sup-fc-area-fill" />}
            {bandPolygon && <polygon points={bandPolygon} className="sup-fc-band" />}
            {histPoints && <polyline points={histPoints} className="sup-fc-hist-line" />}
            {projPolyline && <polyline points={projPolyline} className="sup-fc-proj-line" />}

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

            <line x1={todayX} y1={padT} x2={todayX} y2={baseY2} className="sup-fc-today-line" />

            {/* Direct value callout dots at T-13, Today, and T+14 so balance delta is readable at a glance */}
            {firstHistSupply && firstHistSupply.idx < todayIdx && (
              <g>
                <circle cx={firstHistSupply.x} cy={firstHistSupply.y} r="3.5" className="sup-chart-dot" />
                <text x={firstHistSupply.x + 4} y={Math.max(padT + 24, firstHistSupply.y - 7)} textAnchor="start" className="sup-fc-point-val">
                  {formatQuotaValue(firstHistSupply.val, chartModel.unit)}
                </text>
              </g>
            )}

            <circle cx={todayX} cy={anchorY} r="4.5" className="sup-fc-anchor-dot" />
            <text x={todayX} y={Math.max(padT + 24, anchorY - 8)} textAnchor="middle" className="sup-fc-point-val">
              今日 {formatQuotaValue(anchorBalance, chartModel.unit)}
            </text>

            {lastFutSupply && (
              <g>
                <circle cx={lastFutSupply.x} cy={lastFutSupply.y} r="3.8" className="sup-chart-dot" />
                <text x={lastFutSupply.x - 4} y={Math.max(padT + 24, lastFutSupply.y - 7)} textAnchor="end" className="sup-fc-point-val">
                  14d后 {formatQuotaValue(lastFutSupply.val, chartModel.unit)}
                </text>
              </g>
            )}

            {slots.map((slot, idx) => {
              const showLabel = idx === 0 || idx === todayIdx || idx === totalSlots - 1 || idx % 4 === 0;
              if (!showLabel) return null;
              return (
                <text
                  key={`slbl-${slot.date}`}
                  x={xOf(idx)}
                  y={H2 - 8}
                  textAnchor="middle"
                  className={idx === todayIdx ? 'sup-fc-svg-badge' : 'sup-fc-svg-label'}
                >
                  {idx === todayIdx ? `今日(${slot.date.slice(5)})` : slot.date.slice(5)}
                </text>
              );
            })}

            {slots.map((slot, idx) => (
              <rect
                key={`shit-${slot.date}-${idx}`}
                x={xOf(idx) - stepX / 2}
                y={padT}
                width={stepX}
                height={plotH2}
                data-active={inspectedIdx === idx}
                className="sup-fc-hit-col"
                onMouseEnter={() => onSelectSlot(idx)}
                onClick={() => onSelectSlot(idx)}
              />
            ))}
          </svg>
        </div>
      </div>

      {inspected && (
        <div className="sup-fc-inspector" aria-live="polite">
          <strong>
            {inspected.isProjected
              ? `预测明细 · ${inspected.date}（${inspected.dayOffset} 天后，按 ${growthMultiplier}x 流量）`
              : `历史明细 · ${inspected.date}${inspectedIdx === todayIdx ? '（今日）' : ''}`}
          </strong>
          <div className="sup-fc-inspector-vals">
            {inspected.isProjected ? (
              <>
                <span>预计还剩：<strong>{formatQuotaValue(inspected.balance, chartModel.unit)}</strong></span>
                <span>预计范围：{formatQuotaValue(inspected.conservativeBalance, chartModel.unit)} ~ {formatQuotaValue(inspected.optimisticBalance, chartModel.unit)}</span>
                <span>预计每天用：{formatQuotaValue(inspected.secondaryCost, chartModel.unit)}</span>
              </>
            ) : (
              <>
                <span>当天剩余：<strong>{formatQuotaValue(inspected.balance, chartModel.unit)}</strong></span>
                <span>当天用了：<strong>{formatQuotaValue(inspected.primaryDemand, chartModel.unit)}</strong></span>
                <span>对应前端：{Math.round(inspected.frontendCredits || 0).toLocaleString('zh-CN')} 积分</span>
                {inspected.topupVal > 0 && (
                  <span>▲ 当天充值：{formatQuotaValue(inspected.topupVal, chartModel.unit)}</span>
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
          : `距红线 ${formatCompactDays(projection.daysToCritical)} · 距断粮 ${formatCompactDays(projection.daysToExhaustion)}`}
      </span>
    </div>
  );
}
