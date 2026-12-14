import { randomUUID } from 'node:crypto';
import { BillingError } from '../billing/errors.js';
import { isUuid, transaction } from '../database.js';
import {
  extractNumericRemainingFromQuotaJson,
  fetchApiRouterProvidersSnapshot,
  fetchLlmRouterChannelsSnapshot,
  queryAliyunBssBalance,
  queryBaiduBceBalance,
  queryCustomHttpProbeBalance,
  queryDeepSeekOfficialBalance,
  queryMoonshotOfficialBalance,
  queryOpenRouterOfficialBalance,
  queryTencentBillingBalance,
  queryVolcengineBillingBalance,
  queryZhipuOfficialQuota,
  verifyBaiduAiStudioToken,
} from './collectors.js';
import { buildCredentialsHint, sealSupplierSecret, unsealSupplierSecret } from './crypto.js';
import {
  buildSupplierAlertEmailContent,
  dispatchSupplierAlertEmail,
  parseAlertRecipients,
} from './mailer.js';
import {
  DEFAULT_ALERT_RECIPIENT,
  ensureDefaultSuppliersSeeded,
  SUPPLIER_TEMPLATES,
} from './presets.js';

const VALID_CATEGORIES = new Set(['llm', 'api_mcp']);
const VALID_SUBTYPES = new Set(['llm_model', 'data_api', 'mcp_server']);
const VALID_GATEWAY_SCOPES = new Set(['llmrouter', 'independent', 'apirouter', 'mcp_gateway']);
const VALID_RISK_LEVELS = new Set(['p0', 'p1', 'p2']);
const VALID_QUOTA_KINDS = new Set(['cash_balance', 'unit_pack', 'subscription_plan']);
const VALID_COLLECTOR_TYPES = new Set([
  'aliyun_bss',
  'volcengine_billing',
  'baidu_bce_billing',
  'aistudio_daily_quota',
  'tencent_billing',
  'deepseek_official',
  'moonshot_official',
  'zhipu_official',
  'openrouter_official',
  'llmrouter_pat',
  'apirouter_admin',
  'custom_http_probe',
  'ledger_deduction',
  'subscription_watch',
]);

function toNum(val, fallback = 0) {
  if (val == null) return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function startOfRegionDayMs(now = new Date(), region = 'cn') {
  const offsetMs = region === 'cn' ? 8 * 3_600_000 : 0;
  const localDayMs = Math.floor((now.getTime() + offsetMs) / 86_400_000) * 86_400_000;
  return localDayMs - offsetMs;
}

function validateCategoryAndSubtype(category, subtype) {
  if (!VALID_CATEGORIES.has(category) || !VALID_SUBTYPES.has(subtype)) {
    throw new BillingError('invalid_supplier_category', 400);
  }
  if (category === 'llm' && subtype !== 'llm_model') {
    throw new BillingError('invalid_supplier_category_subtype_pair', 400);
  }
  if (category === 'api_mcp' && !['data_api', 'mcp_server'].includes(subtype)) {
    throw new BillingError('invalid_supplier_category_subtype_pair', 400);
  }
}

export function resolveAutoCalibrateCapability(row, {
  routerAdminConfig = {},
  apiRouterAdminConfig = {},
} = {}) {
  const type = row.collector_type;
  const cfg = row.collector_config_json ?? {};
  const hasCreds = Boolean(row.encrypted_credentials);
  const hasLlmPat = Boolean((routerAdminConfig?.statusBaseUrl || routerAdminConfig?.baseUrl) && routerAdminConfig?.monitorPat);
  const hasApir = Boolean(cfg.baseUrl || apiRouterAdminConfig?.baseUrl || apiRouterAdminConfig?.statusBaseUrl);

  switch (type) {
    case 'aliyun_bss':
    case 'volcengine_billing':
    case 'baidu_bce_billing':
    case 'tencent_billing':
      return {
        supportsApiCalibration: true,
        autoCalibrateReady: hasCreds,
        autoCalibrateHint: hasCreds
          ? '已配云厂商只读财务密钥，支持一键与定时自动校准'
          : '配一次云厂商只读财务 AK/SK 即可开启一键与定时自动校准',
      };
    case 'aistudio_daily_quota':
      return {
        supportsApiCalibration: true,
        autoCalibrateReady: true,
        autoCalibrateHint: hasCreds
          ? '百度 AI Studio Token 存活直检 + 每日 00:00 自动重置配额已就绪'
          : '按每日 00:00 自动重置配额与今日实耗核减（挂载 Token 可启用在线存活直检）',
      };
    case 'deepseek_official':
    case 'moonshot_official':
    case 'zhipu_official':
    case 'openrouter_official': {
      const ready = hasCreds || (type !== 'zhipu_official' && hasLlmPat);
      return {
        supportsApiCalibration: true,
        autoCalibrateReady: ready,
        autoCalibrateHint: ready
          ? '官方配额 / 余额查询接口已就绪，支持一键与定时自动校准'
          : '配入官方 API Key（支持 Coding Plan Key）即可开启自动校准',
      };
    }
    case 'llmrouter_pat': {
      const ready = Boolean((cfg.baseUrl || routerAdminConfig?.statusBaseUrl || routerAdminConfig?.baseUrl) && (hasCreds || routerAdminConfig?.monitorPat));
      return {
        supportsApiCalibration: true,
        autoCalibrateReady: ready,
        autoCalibrateHint: ready
          ? 'LLMRouter 渠道同步已就绪，支持自动校准'
          : '配置 LLMRouter 只读监控 PAT 后即可自动校准',
      };
    }
    case 'apirouter_admin':
      return {
        supportsApiCalibration: true,
        autoCalibrateReady: Boolean(hasCreds || hasApir),
        autoCalibrateHint: (hasCreds || hasApir)
          ? 'APIRouter 原生配额探针已就绪，支持一键与定时自动校准'
          : '连接 APIRouter 管理端点后即可自动校准',
      };
    case 'custom_http_probe': {
      const ready = Boolean(cfg.url && (hasCreds || !cfg.requireAuth));
      return {
        supportsApiCalibration: true,
        autoCalibrateReady: ready,
        autoCalibrateHint: ready
          ? '自定义 HTTPS 余额探针已就绪，支持一键与定时自动校准'
          : '填写供应商余额接口 URL 与密钥即可开启自动校准',
      };
    }
    case 'subscription_watch':
      return {
        supportsApiCalibration: false,
        autoCalibrateReady: false,
        autoCalibrateHint: '固定周期订阅通道（自动监控到期日与网关存活）',
      };
    case 'ledger_deduction':
    default:
      return {
        supportsApiCalibration: false,
        autoCalibrateReady: false,
        autoCalibrateHint: '上游无查余量接口（首校锚点后按实耗 1:1 自动核减）',
      };
  }
}

export function mapSupplierRow(row, now = new Date(), gatewayCtx = {}) {
  const latestBalance = row.latest_balance == null ? null : toNum(row.latest_balance, null);
  const expiresAt = row.expires_at ? new Date(row.expires_at).toISOString() : null;
  const daysToExpiry = expiresAt
    ? round2((new Date(expiresAt).getTime() - now.getTime()) / 86_400_000)
    : null;
  const cap = resolveAutoCalibrateCapability(row, gatewayCtx);

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    category: row.category,
    subtype: row.subtype,
    gatewayScope: row.gateway_scope,
    riskLevel: row.risk_level,
    quotaKind: row.quota_kind,
    unit: row.unit,
    collectorType: row.collector_type,
    collectorConfig: row.collector_config_json ?? {},
    credentialsMounted: Boolean(row.encrypted_credentials),
    credentialsHint: row.credentials_hint || null,
    supportsApiCalibration: cap.supportsApiCalibration,
    autoCalibrateReady: cap.autoCalibrateReady,
    autoCalibrateHint: cap.autoCalibrateHint,
    connectionTarget: describeCollectorConnectionTarget(row.collector_type, row.collector_config_json ?? {}, gatewayCtx),
    subjectNote: row.subject_note || '',
    rechargeUrl: row.recharge_url || '',
    warnThreshold: toNum(row.warn_threshold, 0),
    criticalThreshold: toNum(row.critical_threshold, 0),
    warnRunwayDays: Number(row.warn_runway_days ?? 5),
    criticalRunwayDays: Number(row.critical_runway_days ?? 2),
    warnExpiryDays: Number(row.warn_expiry_days ?? 7),
    anchorBalance: toNum(row.anchor_balance, 0),
    anchorAt: row.anchor_at ? new Date(row.anchor_at).toISOString() : null,
    latestBalance,
    extraQuota: row.extra_quota_json ?? {},
    burn24h: toNum(row.burn_24h, 0),
    burn7dAvg: toNum(row.burn_7d_avg, 0),
    cost24hCurrency: toNum(row.cost_24h_currency, 0),
    estimatedRunwayDays: row.estimated_runway_days == null ? null : toNum(row.estimated_runway_days, null),
    expiresAt,
    daysToExpiry,
    channels: Array.isArray(row.channels_snapshot_json) ? row.channels_snapshot_json : [],
    healthStatus: row.health_status,
    consecutiveSyncFailures: Number(row.consecutive_sync_failures ?? 0),
    lastSyncedAt: row.last_synced_at ? new Date(row.last_synced_at).toISOString() : null,
    lastSyncError: row.last_sync_error || null,
    enabled: Boolean(row.enabled),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

export function evaluateSupplierHealth({
  enabled = true,
  riskLevel = 'p1',
  quotaKind = 'cash_balance',
  unit = 'CNY',
  latestBalance = null,
  burn24h = 0,
  burn7dAvg = 0,
  warnThreshold = 0,
  criticalThreshold = 0,
  warnRunwayDays = 5,
  criticalRunwayDays = 2,
  warnExpiryDays = 7,
  expiresAt = null,
  collectorType = '',
  channels = [],
  consecutiveSyncFailures = 0,
  lastSyncError = null,
  now = new Date(),
}) {
  if (!enabled) {
    return { healthStatus: 'disabled', estimatedRunwayDays: null, alertReason: null };
  }

  const daysToExpiry = expiresAt
    ? (new Date(expiresAt).getTime() - now.getTime()) / 86_400_000
    : null;
  const effectiveDailyBurn = Math.max(toNum(burn24h, 0), toNum(burn7dAvg, 0));

  const isCyclicQuota = unit === '%' || collectorType === 'aistudio_daily_quota';
  let runway = null;
  if (latestBalance !== null && !isCyclicQuota && effectiveDailyBurn > 0.0001) {
    runway = Math.max(0, latestBalance / effectiveDailyBurn);
  }
  if (daysToExpiry !== null) {
    const clampedExpiry = Math.max(0, daysToExpiry);
    runway = runway === null ? clampedExpiry : Math.min(runway, clampedExpiry);
  }
  const estimatedRunwayDays = runway === null ? null : round2(runway);

  const disabledChannels = channels.filter((c) => c.status === 'auto_disabled' || c.status === 'error');
  const onlineChannels = channels.filter((c) => c.status === 'online');

  if (disabledChannels.length > 0 && (riskLevel === 'p0' || onlineChannels.length === 0)) {
    const chNames = disabledChannels.map((c) => c.name).join('、');
    return {
      healthStatus: 'critical',
      estimatedRunwayDays,
      alertReason: `关联网关通道触发自动禁用/异常（${chNames}），存在立即断服风险`,
    };
  }

  if (daysToExpiry !== null && daysToExpiry <= criticalRunwayDays) {
    return {
      healthStatus: 'critical',
      estimatedRunwayDays,
      alertReason: daysToExpiry <= 0
        ? `套餐或资源包已过期（到期日 ${new Date(expiresAt).toISOString().slice(0, 10)}）`
        : `距离套餐/资源包到期仅剩 ${round2(daysToExpiry)} 天（≤ ${criticalRunwayDays} 天紧急线）`,
    };
  }

  if (latestBalance === null) {
    if (consecutiveSyncFailures >= 3 && lastSyncError) {
      return {
        healthStatus: 'sync_error',
        estimatedRunwayDays,
        alertReason: `连续 ${consecutiveSyncFailures} 次采集额度失败：${lastSyncError}`,
      };
    }
    if (quotaKind === 'subscription_plan' && daysToExpiry !== null) {
      if (daysToExpiry <= warnExpiryDays) {
        return {
          healthStatus: 'warning',
          estimatedRunwayDays,
          alertReason: `订阅套餐距到期剩余 ${round2(daysToExpiry)} 天（≤ ${warnExpiryDays} 天预警线）`,
        };
      }
      return { healthStatus: 'healthy', estimatedRunwayDays, alertReason: null };
    }
    return { healthStatus: 'unconfigured', estimatedRunwayDays, alertReason: null };
  }

  if (latestBalance <= criticalThreshold) {
    return {
      healthStatus: 'critical',
      estimatedRunwayDays,
      alertReason: `当前可用余量 ${latestBalance} ${unit} 已触及紧急阈值（≤ ${criticalThreshold} ${unit}）`,
    };
  }
  if (estimatedRunwayDays !== null && effectiveDailyBurn > 0 && estimatedRunwayDays <= criticalRunwayDays) {
    return {
      healthStatus: 'critical',
      estimatedRunwayDays,
      alertReason: `按近 24h/7d 消耗速率预计仅够支撑 ${estimatedRunwayDays} 天（≤ ${criticalRunwayDays} 天紧急线，余 ${latestBalance} ${unit}）`,
    };
  }

  if (disabledChannels.length > 0) {
    const chNames = disabledChannels.map((c) => c.name).join('、');
    return {
      healthStatus: 'warning',
      estimatedRunwayDays,
      alertReason: `部分互备渠道自动禁用（${chNames}），当前由备用渠道承载`,
    };
  }
  if (latestBalance <= warnThreshold) {
    return {
      healthStatus: 'warning',
      estimatedRunwayDays,
      alertReason: `当前可用余量 ${latestBalance} ${unit} 低于预警阈值（≤ ${warnThreshold} ${unit}）`,
    };
  }
  if (estimatedRunwayDays !== null && effectiveDailyBurn > 0 && estimatedRunwayDays <= warnRunwayDays) {
    return {
      healthStatus: 'warning',
      estimatedRunwayDays,
      alertReason: `按近期消耗速率预计剩余可用 ${estimatedRunwayDays} 天（≤ ${warnRunwayDays} 天预警线，余 ${latestBalance} ${unit}）`,
    };
  }
  if (daysToExpiry !== null && daysToExpiry <= warnExpiryDays) {
    return {
      healthStatus: 'warning',
      estimatedRunwayDays,
      alertReason: `套餐或资源包距到期剩余 ${round2(daysToExpiry)} 天（≤ ${warnExpiryDays} 天预警线）`,
    };
  }
  if (consecutiveSyncFailures >= 3 && lastSyncError) {
    return {
      healthStatus: 'sync_error',
      estimatedRunwayDays,
      alertReason: `连续 ${consecutiveSyncFailures} 次同步失败：${lastSyncError}`,
    };
  }

  return { healthStatus: 'healthy', estimatedRunwayDays, alertReason: null };
}

const DEFAULT_SLUG_MODEL_PREFIXES = Object.freeze({
  'aliyun-bailian': ['qwen', 'wan', 'gte-', 'text-embedding-', 'cosyvoice', 'paraformer', 'minimax'],
  'volcengine-ark': ['doubao', 'seedream', 'seedance'],
  'baidu-paddleocr': ['paddleocr'],
  'deepseek-official': ['deepseek', 'vanchin/deepseek'],
  'kimi-moonshot': ['kimi', 'moonshot', 'k3', 'k2'],
  'zhipu-bigmodel': ['glm', 'zhipu/', 'cogview', 'charglm'],
  'shibo-tender-api': ['shibo/'],
});

const EXPLICIT_VENDOR_ROUTE_PREFIXES = [
  'ali:', 'aliyun:', 'dashscope:', 'qwen:',
  'volc:', 'volcengine:', 'doubao:',
  'baidu:', 'deepseek:', 'moonshot:', 'kimi:',
  'zhipu:', 'glm:', 'shibo:', 'apir:', 'mcp:',
  'openrouter:', 'openai:', 'anthropic:',
];

export function matchHoldToSupplier(hold, cfg = {}, slug = '') {
  const routeId = String(
    hold?.routeId ?? hold?.actual_usage_json?.routeId ?? hold?.pricing_snapshot?.routeId ?? '',
  ).trim();
  const lowerRoute = routeId.toLowerCase();
  const modelId = String(
    hold?.modelId ?? hold?.actual_usage_json?.modelId ?? hold?.pricing_snapshot?.modelId ?? '',
  ).trim();
  const lowerModel = modelId.toLowerCase();

  if (Array.isArray(cfg.routeIds) && cfg.routeIds.length > 0) {
    if (cfg.routeIds.some((id) => String(id).toLowerCase() === lowerRoute)) return true;
  }
  const routePrefixes = [
    ...(Array.isArray(cfg.routePrefixes) ? cfg.routePrefixes : []),
    ...(slug === 'baidu-paddleocr' ? ['baidu:paddleocr'] : []),
  ];
  if (routePrefixes.length > 0) {
    if (routePrefixes.some((p) => lowerRoute.startsWith(String(p).toLowerCase()))) return true;
  }

  // If routeId explicitly names a vendor prefix (not generic 'native:<hash>'), do not bleed into another vendor by modelId
  if (EXPLICIT_VENDOR_ROUTE_PREFIXES.some((vp) => lowerRoute.startsWith(vp))) {
    return false;
  }

  if (Array.isArray(cfg.modelIds) && cfg.modelIds.length > 0) {
    if (cfg.modelIds.some((m) => String(m).toLowerCase() === lowerModel)) return true;
  }

  const prefixes = [
    ...(Array.isArray(cfg.modelPrefixes) ? cfg.modelPrefixes : []),
    ...(DEFAULT_SLUG_MODEL_PREFIXES[slug] ?? []),
  ];
  if (lowerModel && prefixes.length > 0) {
    if (prefixes.some((p) => lowerModel.startsWith(String(p).toLowerCase()))) return true;
  }
  return false;
}

async function querySettledHoldsSince(pool, sinceDate) {
  const { rows } = await pool.query(
    `SELECT
       settled_at,
       settled_units,
       pricing_snapshot,
       official_amount_json,
       base_amount_json,
       actual_usage_json
     FROM credit_holds
     WHERE status = 'settled' AND settled_at >= $1`,
    [sinceDate],
  );
  return rows.map((r) => {
    const snap = r.pricing_snapshot ?? {};
    const usage = r.actual_usage_json ?? {};
    const official = r.official_amount_json ?? {};
    const base = r.base_amount_json ?? {};
    const routeId = usage.routeId || snap.routeId || '';
    const modelId = usage.modelId || snap.modelId || '';
    const qty = toNum(usage.qty ?? official.actualQty ?? 1, 1);
    let officialCost = toNum(official.amount ?? base.amount, null);
    if (officialCost === null && official.rateDecimal != null) {
      officialCost = qty * toNum(official.rateDecimal, 0);
    }
    if (officialCost === null && snap.baseAmountDecimal != null) {
      officialCost = qty * toNum(snap.baseAmountDecimal, 0);
    }
    return {
      settledAt: new Date(r.settled_at),
      settledUnits: BigInt(r.settled_units ?? 0),
      routeId,
      modelId,
      qty,
      officialCost: officialCost ?? 0,
    };
  });
}

function matchLlmRouterChannels(supplier, llmSnapshot) {
  if (!llmSnapshot || !Array.isArray(llmSnapshot.channels)) return [];
  const cfg = supplier.collector_config_json ?? {};
  const explicitIds = Array.isArray(cfg.channelIds) ? cfg.channelIds.map(Number) : [];
  if (explicitIds.length > 0) {
    return llmSnapshot.channels.filter((ch) => explicitIds.includes(ch.id));
  }
  const types = Array.isArray(cfg.channelTypes) ? cfg.channelTypes.map(Number) : [];
  const keywords = Array.isArray(cfg.channelNameKeywords)
    ? cfg.channelNameKeywords.map((k) => String(k).toLowerCase())
    : [];

  return llmSnapshot.channels.filter((ch) => {
    if (types.length > 0 && types.includes(ch.type)) return true;
    const lowerName = ch.name.toLowerCase();
    if (keywords.length > 0 && keywords.some((kw) => lowerName.includes(kw))) return true;
    return false;
  });
}

async function readAlertSettingsRow(pool) {
  await pool.query(
    `INSERT INTO supplier_alert_settings (singleton, enabled, recipients)
     VALUES (true, true, $1)
     ON CONFLICT (singleton) DO NOTHING`,
    [DEFAULT_ALERT_RECIPIENT],
  );
  const { rows: [row] } = await pool.query('SELECT * FROM supplier_alert_settings WHERE singleton = true');
  return row;
}

export async function getSupplierAlertSettings(pool) {
  const row = await readAlertSettingsRow(pool);
  return {
    enabled: Boolean(row.enabled),
    recipients: row.recipients || DEFAULT_ALERT_RECIPIENT,
    driver: row.driver || 'smtp',
    senderAddress: row.sender_address || '',
    senderName: row.sender_name || 'UniHub 供货商额度监控',
    driverConfig: row.driver_config_json ?? {},
    secretMounted: Boolean(row.encrypted_driver_secret),
    secretHint: row.secret_hint || null,
    criticalRepeatMinutes: Number(row.critical_repeat_minutes ?? 120),
    warningRepeatMinutes: Number(row.warning_repeat_minutes ?? 1440),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

export async function updateSupplierAlertSettings(pool, {
  sessionKey,
  operatorUserId,
  input = {},
}) {
  const current = await readAlertSettingsRow(pool);
  const recipientsList = parseAlertRecipients(String(input.recipients ?? current.recipients));
  if (recipientsList.length === 0) {
    throw new BillingError('invalid_alert_recipients', 400);
  }
  const driver = input.driver ?? current.driver;
  if (!['smtp', 'aliyun_directmail', 'resend_api'].includes(driver)) {
    throw new BillingError('invalid_alert_driver', 400);
  }

  const enabled = input.enabled !== undefined ? Boolean(input.enabled) : Boolean(current.enabled);
  const senderAddress = input.senderAddress !== undefined
    ? String(input.senderAddress).trim()
    : current.sender_address;
  const senderName = input.senderName !== undefined
    ? String(input.senderName).trim() || 'UniHub 供货商额度监控'
    : current.sender_name;
  const driverConfig = input.driverConfig && typeof input.driverConfig === 'object'
    ? { ...(current.driver_config_json ?? {}), ...input.driverConfig }
    : (current.driver_config_json ?? {});

  let encryptedSecret = current.encrypted_driver_secret;
  let secretHint = current.secret_hint;
  if (input.secret && typeof input.secret === 'object' && Object.keys(input.secret).length > 0) {
    encryptedSecret = sealSupplierSecret(sessionKey, input.secret);
    const sample = input.secret.password || input.secret.accessKeyId || input.secret.apiKey || '';
    secretHint = sample ? `${String(sample).slice(0, 3)}****` : '已配置发信密钥';
  } else if (input.clearSecret === true) {
    encryptedSecret = null;
    secretHint = null;
  }

  const critRepeat = Math.min(1440, Math.max(15, Number(input.criticalRepeatMinutes ?? current.critical_repeat_minutes ?? 120)));
  const warnRepeat = Math.min(10080, Math.max(60, Number(input.warningRepeatMinutes ?? current.warning_repeat_minutes ?? 1440)));

  await pool.query(
    `UPDATE supplier_alert_settings SET
       enabled = $1,
       recipients = $2,
       driver = $3,
       sender_address = $4,
       sender_name = $5,
       driver_config_json = $6::jsonb,
       encrypted_driver_secret = $7,
       secret_hint = $8,
       critical_repeat_minutes = $9,
       warning_repeat_minutes = $10,
       updated_by = $11,
       updated_at = statement_timestamp()
     WHERE singleton = true`,
    [
      enabled,
      recipientsList.join(', '),
      driver,
      senderAddress,
      senderName,
      JSON.stringify(driverConfig),
      encryptedSecret,
      secretHint,
      critRepeat,
      warnRepeat,
      operatorUserId || null,
    ],
  );

  return getSupplierAlertSettings(pool);
}

export async function sendTestSupplierAlertEmail(pool, {
  sessionKey,
  origin = '',
  envMailConfig = {},
  sendMailTransport = null,
  fetchImpl = fetch,
}) {
  const row = await readAlertSettingsRow(pool);
  const recipients = parseAlertRecipients(row.recipients || DEFAULT_ALERT_RECIPIENT);
  if (recipients.length === 0) {
    throw new BillingError('invalid_alert_recipients', 400);
  }
  const decryptedSecret = row.encrypted_driver_secret
    ? unsealSupplierSecret(sessionKey, row.encrypted_driver_secret)
    : null;
  const settings = {
    enabled: Boolean(row.enabled),
    driver: row.driver,
    senderAddress: row.sender_address,
    senderName: row.sender_name,
    driverConfig: row.driver_config_json ?? {},
  };

  const sampleSupplier = {
    name: '测试供货商 · 阿里云百炼 / 世舶 API',
    category: 'llm',
    subtype: 'llm_model',
    latestBalance: '8420.00',
    unit: 'CNY',
    burn24h: '418.60',
    estimatedRunwayDays: '20.12',
    subjectNote: '此邮件为归一（UniHub）供货商额度与充值监控通道连通性验证',
    rechargeUrl: origin ? `${String(origin).replace(/\/+$/, '')}/admin/suppliers` : '',
    collectorConfig: { exclusiveRoutes: ['text-embedding-v4', 'PaddleOCR-VL-1.8', 'shibo:bid:*'] },
  };
  const { subject, text, html } = buildSupplierAlertEmailContent({
    level: 'warning',
    supplier: sampleSupplier,
    reason: '邮件预警通道测试（LLM 供应商与 API/MCP 供应商监控已激活）',
    adminOrigin: origin ? String(origin) : '',
  });

  const delivery = await dispatchSupplierAlertEmail({
    alertSettings: settings,
    decryptedSecret,
    envMailConfig,
    recipients,
    subject,
    text,
    html,
    sendMailTransport,
    fetchImpl,
  });
  return {
    recipients,
    subject,
    delivery,
  };
}

async function processAlertTransitionForSupplier(pool, {
  supplierRow,
  mappedSupplier,
  alertReason,
  alertSettingsRow,
  decryptedMailSecret,
  origin = '',
  envMailConfig = {},
  sendMailTransport = null,
  fetchImpl = fetch,
  now = new Date(),
}) {
  const status = mappedSupplier.healthStatus;
  const { rows: openEvents } = await pool.query(
    `SELECT * FROM supplier_alert_events
     WHERE supplier_id = $1 AND status IN ('active', 'acked')
     ORDER BY created_at DESC`,
    [supplierRow.id],
  );

  // 1. Recovery transition
  if (status === 'healthy') {
    if (openEvents.length === 0) return null;
    await pool.query(
      `UPDATE supplier_alert_events
       SET status = 'resolved', resolved_at = $2
       WHERE supplier_id = $1 AND status IN ('active', 'acked')`,
      [supplierRow.id, now],
    );

    const recReason = `额度水位与通道状态已恢复正常（当前可用 ${mappedSupplier.latestBalance ?? '—'} ${mappedSupplier.unit}）`;
    const mailContent = buildSupplierAlertEmailContent({
      level: 'recovered',
      supplier: mappedSupplier,
      reason: recReason,
      adminOrigin: origin ? String(origin) : '',
    });

    let delivery = { status: 'skipped_disabled', detail: '邮件告警开关已关闭' };
    if (alertSettingsRow.enabled) {
      const recipients = parseAlertRecipients(alertSettingsRow.recipients || DEFAULT_ALERT_RECIPIENT);
      try {
        delivery = await dispatchSupplierAlertEmail({
          alertSettings: {
            driver: alertSettingsRow.driver,
            senderAddress: alertSettingsRow.sender_address,
            senderName: alertSettingsRow.sender_name,
            driverConfig: alertSettingsRow.driver_config_json ?? {},
          },
          decryptedSecret: decryptedMailSecret,
          envMailConfig,
          recipients,
          ...mailContent,
          sendMailTransport,
          fetchImpl,
        });
      } catch (err) {
        delivery = { status: 'failed', detail: String(err?.message || err).slice(0, 240) };
      }
    }

    await pool.query(
      `INSERT INTO supplier_alert_events (
        id, supplier_id, category, subtype, level, subject, reason,
        status, notification_count, last_notified_at, delivery_status, delivery_detail, created_at, resolved_at
      ) VALUES ($1, $2, $3, $4, 'recovered', $5, $6, 'resolved', 1, $7, $8, $9, $7, $7)`,
      [
        randomUUID(),
        supplierRow.id,
        supplierRow.category,
        supplierRow.subtype,
        mailContent.subject,
        recReason,
        now,
        delivery.status,
        delivery.detail,
      ],
    );
    return delivery;
  }

  // Only alert on critical, warning, sync_error
  if (!['critical', 'warning', 'sync_error'].includes(status) || !alertReason) {
    return null;
  }

  const rank = { sync_error: 1, warning: 2, critical: 3 };
  const topOpen = openEvents[0] || null;

  // Check if an existing unresolved alert of >= severity exists
  if (topOpen && rank[topOpen.level] >= rank[status]) {
    if (topOpen.status === 'acked') {
      const ackAgeMs = topOpen.acked_at ? now.getTime() - new Date(topOpen.acked_at).getTime() : 0;
      if (ackAgeMs < 24 * 3600_000) {
        return { status: 'cooldown_acked', eventId: topOpen.id };
      }
    }
    const repeatMinutes = status === 'critical'
      ? Number(alertSettingsRow.critical_repeat_minutes ?? 120)
      : Number(alertSettingsRow.warning_repeat_minutes ?? 1440);
    const lastSentMs = topOpen.last_notified_at ? new Date(topOpen.last_notified_at).getTime() : 0;
    // A skipped delivery never contacted a provider. Allow one early retry after
    // the operator saves settings, but keep throttling sent or uncertain mail.
    const retrySkipped = alertSettingsRow.enabled
      && topOpen.delivery_status.startsWith('skipped_')
      && new Date(alertSettingsRow.updated_at).getTime() > lastSentMs;
    if (!retrySkipped && now.getTime() - lastSentMs < repeatMinutes * 60_000) {
      return { status: 'cooldown', eventId: topOpen.id };
    }

    // A manual sync can overlap the background worker. Claim the reminder
    // before sending and do not undo an acknowledgement made during delivery.
    const claim = await pool.query(
      `UPDATE supplier_alert_events SET last_notified_at = $2, status = 'active',
         delivery_status = 'pending', delivery_detail = ''
       WHERE id = $1 AND status = $3 AND notification_count = $4
         AND date_trunc('milliseconds', last_notified_at) IS NOT DISTINCT FROM $5 AND delivery_status = $6`,
      [topOpen.id, now, topOpen.status, topOpen.notification_count, topOpen.last_notified_at, topOpen.delivery_status],
    );
    if (claim.rowCount !== 1) return { status: 'cooldown', eventId: topOpen.id };

    const mailContent = buildSupplierAlertEmailContent({
      level: status,
      supplier: mappedSupplier,
      reason: alertReason,
      adminOrigin: origin ? String(origin) : '',
    });
    let delivery = { status: 'skipped_disabled', detail: '邮件告警已关闭' };
    if (alertSettingsRow.enabled) {
      const recipients = parseAlertRecipients(alertSettingsRow.recipients || DEFAULT_ALERT_RECIPIENT);
      try {
        delivery = await dispatchSupplierAlertEmail({
          alertSettings: {
            driver: alertSettingsRow.driver,
            senderAddress: alertSettingsRow.sender_address,
            senderName: alertSettingsRow.sender_name,
            driverConfig: alertSettingsRow.driver_config_json ?? {},
          },
          decryptedSecret: decryptedMailSecret,
          envMailConfig,
          recipients,
          ...mailContent,
          sendMailTransport,
          fetchImpl,
        });
      } catch (err) {
        delivery = { status: 'failed', detail: String(err?.message || err).slice(0, 240) };
      }
    }
    await pool.query(
      `UPDATE supplier_alert_events SET
         subject = $2,
         reason = $3,
         notification_count = notification_count + 1,
         delivery_status = $5,
         delivery_detail = $6
       WHERE id = $1 AND last_notified_at = $4 AND delivery_status = 'pending'`,
      [topOpen.id, mailContent.subject, alertReason, now, delivery.status, delivery.detail],
    );
    return delivery;
  }

  // Escalation or brand-new alert: close any lower-severity open event and open a new one
  if (openEvents.length > 0) {
    await pool.query(
      `UPDATE supplier_alert_events
       SET status = 'resolved', resolved_at = $2
       WHERE supplier_id = $1 AND status IN ('active', 'acked')`,
      [supplierRow.id, now],
    );
  }

  const mailContent = buildSupplierAlertEmailContent({
    level: status,
    supplier: mappedSupplier,
    reason: alertReason,
    adminOrigin: origin ? String(origin) : '',
  });
  let delivery = { status: 'skipped_disabled', detail: '邮件告警已关闭' };
  if (alertSettingsRow.enabled) {
    const recipients = parseAlertRecipients(alertSettingsRow.recipients || DEFAULT_ALERT_RECIPIENT);
    try {
      delivery = await dispatchSupplierAlertEmail({
        alertSettings: {
          driver: alertSettingsRow.driver,
          senderAddress: alertSettingsRow.sender_address,
          senderName: alertSettingsRow.sender_name,
          driverConfig: alertSettingsRow.driver_config_json ?? {},
        },
        decryptedSecret: decryptedMailSecret,
        envMailConfig,
        recipients,
        ...mailContent,
        sendMailTransport,
        fetchImpl,
      });
    } catch (err) {
      delivery = { status: 'failed', detail: String(err?.message || err).slice(0, 240) };
    }
  }

  await pool.query(
    `INSERT INTO supplier_alert_events (
      id, supplier_id, category, subtype, level, subject, reason,
      status, notification_count, last_notified_at, delivery_status, delivery_detail, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', 1, $8, $9, $10, $8)`,
    [
      randomUUID(),
      supplierRow.id,
      supplierRow.category,
      supplierRow.subtype,
      status,
      mailContent.subject,
      alertReason,
      now,
      delivery.status,
      delivery.detail,
    ],
  );
  return delivery;
}

/**
 * Executes a monitoring sync cycle across one or all suppliers.
 */
export async function runSupplierMonitoringCycle(pool, {
  region = 'cn',
  currency = 'CNY',
  sessionKey,
  origin = '',
  routerAdminConfig = {},
  apiRouterAdminConfig = {},
  fxRates = null,
  envMailConfig = {},
  supplierId = null,
  refreshGatewayBalances = false,
  calibrateMode = false,
  skipAutoLedgerRecord = false,
  operatorUserId = null,
  operatorSubject = '',
  allowLoopbackProbes = false,
  sendMailTransport = null,
  fetchImpl = fetch,
  now = new Date(),
} = {}) {
  await ensureDefaultSuppliersSeeded(pool, { region });
  const gatewayCtx = { routerAdminConfig, apiRouterAdminConfig };

  const whereSql = supplierId ? 'WHERE id = $1' : 'WHERE enabled = true';
  const params = supplierId ? [supplierId] : [];
  const { rows: suppliers } = await pool.query(
    `SELECT * FROM supplier_accounts ${whereSql} ORDER BY created_at ASC`,
    params,
  );
  if (suppliers.length === 0) {
    if (supplierId) throw new BillingError('supplier_not_found', 404);
    return {
      syncedCount: 0,
      suppliers: [],
      calibrationReport: { calibrated: [], needsCredentials: [], manualOnly: [], failed: [] },
    };
  }

  // 1. Pre-fetch shared LLMRouter & APIRouter snapshots once per cycle if configured
  let llmSnapshot = null;
  const globalPat = routerAdminConfig?.monitorPat || '';
  const llmBaseUrl = routerAdminConfig?.statusBaseUrl || routerAdminConfig?.baseUrl || '';
  if (llmBaseUrl && globalPat) {
    const refreshIds = [];
    if (refreshGatewayBalances) {
      for (const s of suppliers) {
        const ids = s.collector_config_json?.channelIds;
        if (Array.isArray(ids)) refreshIds.push(...ids.map(Number));
      }
    }
    try {
      llmSnapshot = await fetchLlmRouterChannelsSnapshot({
        baseUrl: llmBaseUrl,
        pat: globalPat,
        userId: routerAdminConfig?.monitorUserId,
        refreshBalances: refreshGatewayBalances,
        refreshChannelIds: refreshIds,
        fetchImpl,
      });
    } catch {
      llmSnapshot = null;
    }
  }

  let apiRouterSnapshot = null;
  const apirBaseUrl = apiRouterAdminConfig?.baseUrl || apiRouterAdminConfig?.statusBaseUrl || '';
  const apirToken = apiRouterAdminConfig?.token || '';
  if (apirBaseUrl && suppliers.some((s) => s.gateway_scope === 'apirouter' || s.collector_type === 'apirouter_admin')) {
    try {
      apiRouterSnapshot = await fetchApiRouterProvidersSnapshot({
        baseUrl: apirBaseUrl,
        adminToken: apirToken,
        operatorSubject: operatorSubject || 'unihub-monitor',
        refreshQuotas: refreshGatewayBalances,
        fetchImpl,
      });
    } catch {
      apiRouterSnapshot = null;
    }
  }

  // 2. Query settled credit_holds for burn rate & ledger deduction
  const sevenDaysAgo = new Date(now.getTime() - 7 * 86_400_000);
  let earliestSince = sevenDaysAgo;
  for (const s of suppliers) {
    if (s.collector_type === 'ledger_deduction' && s.anchor_at) {
      const anchorDate = new Date(s.anchor_at);
      if (anchorDate < earliestSince) earliestSince = anchorDate;
    }
  }
  const settledHolds = await querySettledHoldsSince(pool, earliestSince);
  const oneDayAgoMs = now.getTime() - 86_400_000;
  const todayStartMs = startOfRegionDayMs(now, region);
  const sevenDaysAgoMs = sevenDaysAgo.getTime();

  const alertSettingsRow = await readAlertSettingsRow(pool);
  const decryptedMailSecret = alertSettingsRow.encrypted_driver_secret && sessionKey
    ? unsealSupplierSecret(sessionKey, alertSettingsRow.encrypted_driver_secret)
    : null;

  const usdToCny = toNum(fxRates?.USD, 7.2);
  const updatedSuppliers = [];
  const calibrationReport = {
    calibrated: [],
    needsCredentials: [],
    manualOnly: [],
    failed: [],
  };

  for (const row of suppliers) {
    const cfg = row.collector_config_json ?? {};
    let creds = null;
    if (row.encrypted_credentials && sessionKey) {
      try {
        creds = unsealSupplierSecret(sessionKey, row.encrypted_credentials);
      } catch {
        creds = null;
      }
    }

    // Compute settled holds burn & anchor deduction for this supplier
    let qtyToday = 0;
    let qty24h = 0;
    let qty7d = 0;
    let cost24h = 0;
    let cost7d = 0;
    let deductionSinceAnchor = 0;
    const anchorMs = row.anchor_at ? new Date(row.anchor_at).getTime() : 0;
    const metricIsQty = row.collector_type === 'aistudio_daily_quota'
      || row.quota_kind === 'unit_pack'
      || cfg.deductionMetric === 'usage_qty';

    for (const h of settledHolds) {
      if (!matchHoldToSupplier(h, cfg, row.slug)) continue;
      const t = h.settledAt.getTime();
      if (t >= todayStartMs) {
        qtyToday += h.qty;
      }
      if (t >= sevenDaysAgoMs) {
        qty7d += h.qty;
        cost7d += h.officialCost;
      }
      if (t >= oneDayAgoMs) {
        qty24h += h.qty;
        cost24h += h.officialCost;
      }
      if (t > anchorMs) {
        deductionSinceAnchor += metricIsQty ? h.qty : h.officialCost;
      }
    }

    let burn24h = round4(metricIsQty ? qty24h : cost24h);
    let burn7dAvg = round4((metricIsQty ? qty7d : cost7d) / 7);
    const unitCost = toNum(cfg.unitCostCurrencyDecimal, 0);
    let cost24hCurrency = cost24h > 0 ? cost24h : (metricIsQty && unitCost > 0 ? qty24h * unitCost : 0);
    if (row.unit === 'USD' && currency === 'CNY' && cost24hCurrency > 0) {
      cost24hCurrency *= usdToCny;
    }

    // Match gateway channels health
    const channelsSnapshot = [];
    const matchedLlmChannels = matchLlmRouterChannels(row, llmSnapshot);
    for (const ch of matchedLlmChannels) {
      const statusStr = ch.status === 1 ? 'online' : ch.status === 3 ? 'auto_disabled' : 'manual_disabled';
      channelsSnapshot.push({
        id: `llm-ch-${ch.id}`,
        name: `#${ch.id} ${ch.name}`,
        status: statusStr,
        note: statusStr === 'auto_disabled'
          ? (ch.autoDisabledReason || '网关自动禁用')
          : `累计消耗额度 ${Math.round(ch.usedQuota).toLocaleString('zh-CN')}`,
      });
    }

    // Run collector for latest balance
    const prevBalance = row.latest_balance == null ? null : toNum(row.latest_balance, null);
    const cap = resolveAutoCalibrateCapability(row, gatewayCtx);
    let nextBalance = prevBalance;
    let nextUnit = row.unit;
    let nextQuotaKind = row.quota_kind;
    let nextWarnThreshold = toNum(row.warn_threshold, 0);
    let nextCritThreshold = toNum(row.critical_threshold, 0);
    let nextExtra = { ...(row.extra_quota_json ?? {}) };
    let syncError = null;
    let didQueryRemote = false;
    let didObtainRemoteBalance = false;

    try {
      switch (row.collector_type) {
        case 'aliyun_bss': {
          if (creds?.accessKeyId && creds?.accessKeySecret) {
            didQueryRemote = true;
            const res = await queryAliyunBssBalance({
              accessKeyId: creds.accessKeyId,
              accessKeySecret: creds.accessKeySecret,
              endpoint: cfg.endpoint || 'https://business.aliyuncs.com',
              queryResourcePackages: cfg.queryResourcePackages !== false,
              fetchImpl,
              now,
            });
            didObtainRemoteBalance = true;
            nextBalance = round4(res.balance);
            nextExtra = { ...nextExtra, ...res.extra, mode: 'official_api' };
          } else if (toNum(row.anchor_balance, 0) > 0) {
            nextBalance = round4(Math.max(0, toNum(row.anchor_balance, 0) - deductionSinceAnchor));
            nextExtra = { ...nextExtra, mode: 'anchor_fallback' };
          }
          break;
        }
        case 'volcengine_billing': {
          if (creds?.accessKeyId && creds?.accessKeySecret) {
            didQueryRemote = true;
            const res = await queryVolcengineBillingBalance({
              accessKeyId: creds.accessKeyId,
              accessKeySecret: creds.accessKeySecret,
              endpoint: cfg.endpoint || 'https://open.volcengineapi.com',
              region: cfg.region || 'cn-beijing',
              fetchImpl,
              now,
            });
            didObtainRemoteBalance = true;
            nextBalance = round4(res.balance);
            nextExtra = { ...nextExtra, ...res.extra, mode: 'official_api' };
          } else if (toNum(row.anchor_balance, 0) > 0) {
            nextBalance = round4(Math.max(0, toNum(row.anchor_balance, 0) - deductionSinceAnchor));
            nextExtra = { ...nextExtra, mode: 'anchor_fallback' };
          }
          break;
        }
        case 'tencent_billing': {
          if ((creds?.secretId || creds?.accessKeyId) && (creds?.secretKey || creds?.accessKeySecret)) {
            didQueryRemote = true;
            const res = await queryTencentBillingBalance({
              ...creds,
              endpoint: cfg.endpoint || 'https://billing.tencentcloudapi.com',
              fetchImpl,
              now,
            });
            didObtainRemoteBalance = true;
            nextBalance = round4(res.balance);
            nextExtra = { ...nextExtra, ...res.extra, mode: 'official_api' };
          }
          break;
        }
        case 'baidu_bce_billing': {
          if (creds?.accessKeyId && creds?.accessKeySecret) {
            didQueryRemote = true;
            const res = await queryBaiduBceBalance({
              ...creds,
              endpoint: cfg.endpoint || 'https://billing.baidubce.com',
              fetchImpl,
              now,
            });
            didObtainRemoteBalance = true;
            nextBalance = round4(res.balance);
            nextExtra = { ...nextExtra, ...res.extra, mode: 'official_api' };
          }
          break;
        }
        case 'aistudio_daily_quota': {
          const dailyLimit = Math.max(1, toNum(cfg.dailyLimit, 20000));
          let tokenVerified = false;
          let tokenCheck = null;
          if (creds?.apiKey) {
            didQueryRemote = true;
            tokenCheck = await verifyBaiduAiStudioToken({
              apiKey: creds.apiKey,
              endpoint: cfg.endpoint || 'https://aistudio.baidu.com/llm/lmapi/v3/models',
              fetchImpl,
            });
            tokenVerified = Boolean(tokenCheck?.valid);
          }
          didObtainRemoteBalance = true;
          nextQuotaKind = 'subscription_plan';
          nextBalance = round4(Math.max(0, dailyLimit - qtyToday));
          nextExtra = {
            ...nextExtra,
            mode: 'aistudio_daily_quota',
            dailyAutoReset: true,
            dailyLimit,
            todayUsed: round4(qtyToday),
            tokenVerified,
            ...(tokenCheck ? { endpointHost: tokenCheck.endpointHost, availableModelsCount: tokenCheck.availableModelsCount } : {}),
            planSummary: `AI Studio 每日免费额度 ${Math.round(dailyLimit).toLocaleString('zh-CN')} ${nextUnit} · 今日已用 ${round2(qtyToday)} ${nextUnit}${tokenVerified ? ' · Token 在线核验通过' : ''}`,
          };
          break;
        }
        case 'deepseek_official': {
          if (creds?.apiKey) {
            didQueryRemote = true;
            const res = await queryDeepSeekOfficialBalance({
              apiKey: creds.apiKey,
              endpoint: cfg.endpoint || 'https://api.deepseek.com/user/balance',
              preferredCurrency: row.unit || 'CNY',
              fetchImpl,
            });
            didObtainRemoteBalance = true;
            nextBalance = round4(res.balance);
            nextExtra = { ...nextExtra, ...res.extra, mode: 'official_api' };
          } else if (matchedLlmChannels.length > 0 && llmSnapshot) {
            const sumUsd = matchedLlmChannels.reduce((acc, ch) => acc + (ch.balanceUsd || 0), 0);
            if (sumUsd > 0 || matchedLlmChannels.some((c) => c.balanceUpdatedTime > 0)) {
              didQueryRemote = true;
              didObtainRemoteBalance = true;
              const rate = row.unit === 'CNY' ? llmSnapshot.usdExchangeRate : 1;
              nextBalance = round4(sumUsd * rate);
              nextExtra = { ...nextExtra, mode: 'llmrouter_pat' };
            }
          } else if (toNum(row.anchor_balance, 0) > 0) {
            nextBalance = round4(Math.max(0, toNum(row.anchor_balance, 0) - deductionSinceAnchor));
          }
          break;
        }
        case 'moonshot_official': {
          if (creds?.apiKey) {
            didQueryRemote = true;
            const res = await queryMoonshotOfficialBalance({
              apiKey: creds.apiKey,
              endpoint: cfg.endpoint || 'https://api.moonshot.cn/v1/users/me/balance',
              codingBaseUrl: cfg.codingBaseUrl || 'https://api.kimi.com/coding/v1',
              fetchImpl,
            });
            didObtainRemoteBalance = true;
            nextBalance = round4(res.balance);
            if (res.unit && res.unit !== nextUnit) {
              nextUnit = res.unit;
              if (res.quotaKind) nextQuotaKind = res.quotaKind;
              if (res.unit === '%' && nextWarnThreshold > 100) {
                nextWarnThreshold = 20;
                nextCritThreshold = 5;
              } else if (res.unit === 'CNY' && nextWarnThreshold <= 25) {
                nextWarnThreshold = 300;
                nextCritThreshold = 100;
              }
            }
            nextExtra = { ...nextExtra, ...res.extra, mode: res.extra?.mode || 'official_api' };
          } else if (matchedLlmChannels.length > 0 && llmSnapshot) {
            const moonChannels = matchedLlmChannels.filter((c) => c.type === 25);
            if (moonChannels.length > 0 && moonChannels.some((c) => c.balanceUpdatedTime > 0)) {
              didQueryRemote = true;
              didObtainRemoteBalance = true;
              const sumUsd = moonChannels.reduce((acc, ch) => acc + (ch.balanceUsd || 0), 0);
              nextBalance = round4(sumUsd * (row.unit === 'CNY' ? llmSnapshot.usdExchangeRate : 1));
              nextExtra = { ...nextExtra, mode: 'llmrouter_pat' };
            }
          } else if (toNum(row.anchor_balance, 0) > 0) {
            nextBalance = round4(Math.max(0, toNum(row.anchor_balance, 0) - deductionSinceAnchor));
          }
          break;
        }
        case 'zhipu_official': {
          if (creds?.apiKey) {
            didQueryRemote = true;
            const res = await queryZhipuOfficialQuota({
              apiKey: creds.apiKey,
              endpoint: cfg.endpoint || 'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
              fetchImpl,
            });
            didObtainRemoteBalance = true;
            nextBalance = round4(res.balance);
            if (res.unit && res.unit !== nextUnit) {
              nextUnit = res.unit;
              if (res.quotaKind) nextQuotaKind = res.quotaKind;
              if (res.unit === '%' && nextWarnThreshold > 100) {
                nextWarnThreshold = 20;
                nextCritThreshold = 5;
              }
            }
            nextExtra = { ...nextExtra, ...res.extra, mode: res.extra?.mode || 'zhipu_coding_plan' };
          } else if (toNum(row.anchor_balance, 0) > 0) {
            nextBalance = round4(Math.max(0, toNum(row.anchor_balance, 0) - deductionSinceAnchor));
          }
          break;
        }
        case 'openrouter_official': {
          if (creds?.apiKey) {
            didQueryRemote = true;
            const res = await queryOpenRouterOfficialBalance({
              apiKey: creds.apiKey,
              endpoint: cfg.endpoint || 'https://openrouter.ai/api/v1/credits',
              fetchImpl,
            });
            didObtainRemoteBalance = true;
            nextBalance = round4(res.balance);
            nextExtra = { ...nextExtra, ...res.extra, mode: 'official_api' };
          } else if (matchedLlmChannels.length > 0 && llmSnapshot) {
            if (matchedLlmChannels.some((c) => c.balanceUpdatedTime > 0)) {
              didQueryRemote = true;
              didObtainRemoteBalance = true;
              nextBalance = round4(matchedLlmChannels.reduce((acc, ch) => acc + (ch.balanceUsd || 0), 0));
            }
          }
          break;
        }
        case 'llmrouter_pat': {
          let snap = llmSnapshot;
          if (creds?.pat && (cfg.baseUrl || llmBaseUrl)) {
            didQueryRemote = true;
            snap = await fetchLlmRouterChannelsSnapshot({
              baseUrl: cfg.baseUrl || llmBaseUrl,
              pat: creds.pat,
              userId: cfg.userId,
              refreshBalances: refreshGatewayBalances,
              refreshChannelIds: refreshGatewayBalances && Array.isArray(cfg.channelIds) ? cfg.channelIds.map(Number) : [],
              fetchImpl,
            });
          }
          const chs = matchLlmRouterChannels(row, snap);
          if (chs.length > 0 && snap && chs.some((c) => c.balanceUpdatedTime > 0 || (c.balanceUsd || 0) > 0)) {
            didQueryRemote = true;
            didObtainRemoteBalance = true;
            const sumUsd = chs.reduce((acc, ch) => acc + (ch.balanceUsd || 0), 0);
            nextBalance = round4(sumUsd * (row.unit === 'CNY' ? snap.usdExchangeRate : 1));
          }
          break;
        }
        case 'apirouter_admin': {
          let snap = apiRouterSnapshot;
          if (creds?.adminToken && (cfg.baseUrl || apirBaseUrl)) {
            didQueryRemote = true;
            snap = await fetchApiRouterProvidersSnapshot({
              baseUrl: cfg.baseUrl || apirBaseUrl,
              adminToken: creds.adminToken,
              operatorSubject: operatorSubject || 'unihub-monitor',
              refreshQuotas: refreshGatewayBalances,
              fetchImpl,
            });
          }
          if (snap) {
            didQueryRemote = true;
            const targetProvId = String(cfg.providerId || 'shibo').toLowerCase();
            const provKeys = snap.keys.filter((k) => String(k.providerId || '').toLowerCase() === targetProvId);
            let quotaSum = 0;
            let totalPkgSum = 0;
            let quotaFound = 0;
            for (const pk of provKeys) {
              const st = pk.status === 'active' ? 'online' : pk.status === 'cooldown' ? 'auto_disabled' : 'manual_disabled';
              channelsSnapshot.push({
                id: `apir-key-${pk.id}`,
                name: `${pk.label || pk.maskedSecret || pk.id}`,
                status: st,
                note: pk.lastError ? `错误: ${pk.lastError}` : `状态: ${pk.status}`,
              });
              const extracted = extractNumericRemainingFromQuotaJson(pk.remainingQuota, cfg.quotaJsonPath || '');
              if (extracted !== null && pk.status !== 'disabled') {
                quotaSum += extracted;
                quotaFound++;
                const pkgTotal = toNum(pk.remainingQuota?.packageTotalQuota, 0);
                if (pkgTotal > 0) totalPkgSum += pkgTotal;
              }
            }
            if (quotaFound > 0) {
              didObtainRemoteBalance = true;
              nextBalance = round4(quotaSum);
              nextExtra = {
                ...nextExtra,
                mode: 'apirouter_quota_probe',
                activeKeys: provKeys.length,
                ...(totalPkgSum > 0 ? { packageTotalQuota: totalPkgSum } : {}),
              };
            } else if (toNum(row.anchor_balance, 0) > 0) {
              nextBalance = round4(Math.max(0, toNum(row.anchor_balance, 0) - deductionSinceAnchor));
              nextExtra = { ...nextExtra, mode: 'anchor_fallback', activeKeys: provKeys.length };
            }
          } else if (toNum(row.anchor_balance, 0) > 0) {
            nextBalance = round4(Math.max(0, toNum(row.anchor_balance, 0) - deductionSinceAnchor));
          }
          break;
        }
        case 'custom_http_probe': {
          if (cfg.url && (creds || !cfg.requireAuth)) {
            didQueryRemote = true;
            const res = await queryCustomHttpProbeBalance({
              config: cfg,
              credentials: creds ?? {},
              allowLoopback: allowLoopbackProbes,
              fetchImpl,
            });
            didObtainRemoteBalance = true;
            nextBalance = round4(res.balance);
            nextExtra = { ...nextExtra, ...res.extra, mode: 'custom_http_probe' };
          } else if (toNum(row.anchor_balance, 0) > 0) {
            nextBalance = round4(Math.max(0, toNum(row.anchor_balance, 0) - deductionSinceAnchor));
          }
          break;
        }
        case 'ledger_deduction': {
          if (row.latest_balance !== null || toNum(row.anchor_balance, 0) > 0) {
            nextBalance = round4(Math.max(0, toNum(row.anchor_balance, 0) - deductionSinceAnchor));
            nextExtra = {
              ...nextExtra,
              mode: 'ledger_deduction',
              deductedSinceAnchor: round4(deductionSinceAnchor),
            };
          }
          break;
        }
        case 'subscription_watch': {
          if (toNum(row.anchor_balance, 0) > 0) {
            nextBalance = round4(Math.max(0, toNum(row.anchor_balance, 0) - deductionSinceAnchor));
          }
          break;
        }
        default:
          break;
      }
    } catch (err) {
      syncError = String(err?.message || err).slice(0, 300);
    }

    // Refine burn24h using snapshot balance drop if snapshot exists from ~24h ago (captures external wallet drain)
    const isCyclicQuotaCollector = row.collector_type === 'aistudio_daily_quota' || nextUnit === '%';
    if (nextBalance !== null && !syncError && !isCyclicQuotaCollector) {
      const { rows: [snap24] } = await pool.query(
        `SELECT balance, sampled_at FROM supplier_balance_snapshots
         WHERE supplier_id = $1 AND sampled_at <= $2
         ORDER BY sampled_at DESC LIMIT 1`,
        [row.id, new Date(now.getTime() - 18 * 3600_000)],
      );
      if (snap24) {
        const hoursElapsed = Math.max(1, (now.getTime() - new Date(snap24.sampled_at).getTime()) / 3600_000);
        const { rows: [topupWindow] } = await pool.query(
          `SELECT COALESCE(SUM(added_quota), 0) AS added
           FROM supplier_topup_records
           WHERE supplier_id = $1 AND action_type IN ('topup', 'pack_purchase') AND created_at > $2`,
          [row.id, snap24.sampled_at],
        );
        const rawDrop = toNum(snap24.balance, 0) + toNum(topupWindow?.added, 0) - nextBalance;
        if (rawDrop > 0) {
          const drop24h = round4((rawDrop / hoursElapsed) * 24);
          if (drop24h > burn24h) {
            burn24h = drop24h;
            if (row.unit === 'CNY' && currency === 'CNY') cost24hCurrency = Math.max(cost24hCurrency, drop24h);
          }
        }
      }
    }

    const consecutiveFailures = syncError
      ? Number(row.consecutive_sync_failures ?? 0) + 1
      : 0;

    if (
      nextUnit !== row.unit
      || nextQuotaKind !== row.quota_kind
      || nextWarnThreshold !== toNum(row.warn_threshold, 0)
      || nextCritThreshold !== toNum(row.critical_threshold, 0)
    ) {
      await pool.query(
        `UPDATE supplier_accounts
         SET unit = $2, quota_kind = $3, warn_threshold = $4, critical_threshold = $5
         WHERE id = $1`,
        [row.id, nextUnit, nextQuotaKind, nextWarnThreshold, nextCritThreshold],
      );
      row.unit = nextUnit;
      row.quota_kind = nextQuotaKind;
      row.warn_threshold = nextWarnThreshold;
      row.critical_threshold = nextCritThreshold;
    }

    const evaluation = evaluateSupplierHealth({
      enabled: Boolean(row.enabled),
      riskLevel: row.risk_level,
      quotaKind: nextQuotaKind,
      unit: nextUnit,
      collectorType: row.collector_type,
      latestBalance: nextBalance,
      burn24h,
      burn7dAvg,
      warnThreshold: nextWarnThreshold,
      criticalThreshold: nextCritThreshold,
      warnRunwayDays: Number(row.warn_runway_days ?? 5),
      criticalRunwayDays: Number(row.critical_runway_days ?? 2),
      warnExpiryDays: Number(row.warn_expiry_days ?? 7),
      expiresAt: row.expires_at,
      channels: channelsSnapshot,
      consecutiveSyncFailures: consecutiveFailures,
      lastSyncError: syncError,
      now,
    });

    const syncedTimestamp = (didQueryRemote || nextBalance !== null || syncError) ? now : row.last_synced_at;
    const nextAnchorBalance = (didObtainRemoteBalance && !syncError && nextBalance !== null)
      ? nextBalance
      : toNum(row.anchor_balance, 0);
    const nextAnchorAt = (didObtainRemoteBalance && !syncError && nextBalance !== null)
      ? now
      : row.anchor_at;

    const { rows: [updatedRow] } = await pool.query(
      `UPDATE supplier_accounts SET
         latest_balance = $2,
         extra_quota_json = $3::jsonb,
         burn_24h = $4,
         burn_7d_avg = $5,
         cost_24h_currency = $6,
         estimated_runway_days = $7,
         channels_snapshot_json = $8::jsonb,
         health_status = $9,
         consecutive_sync_failures = $10,
         last_synced_at = $11,
         last_sync_error = $12,
         updated_at = $13,
         anchor_balance = $14,
         anchor_at = $15
       WHERE id = $1
       RETURNING *`,
      [
        row.id,
        nextBalance,
        JSON.stringify(nextExtra),
        burn24h,
        burn7dAvg,
        round4(cost24hCurrency),
        evaluation.estimatedRunwayDays,
        JSON.stringify(channelsSnapshot),
        evaluation.healthStatus,
        consecutiveFailures,
        syncedTimestamp,
        syncError,
        now,
        nextAnchorBalance,
        nextAnchorAt,
      ],
    );

    if (nextBalance !== null && !syncError) {
      await pool.query(
        `INSERT INTO supplier_balance_snapshots (supplier_id, balance, burn_24h, health_status, sampled_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [row.id, nextBalance, burn24h, evaluation.healthStatus, now],
      );
    }

    if (didObtainRemoteBalance && !syncError && nextBalance !== null) {
      const balanceDelta = prevBalance === null ? nextBalance : round4(nextBalance - prevBalance);
      const changed = prevBalance === null || Math.abs(balanceDelta) >= 0.01;
      const isCyclicResetCollector = row.collector_type === 'aistudio_daily_quota'
        || nextUnit === '%';
      const autoDetectedTopup = !calibrateMode
        && !isCyclicResetCollector
        && prevBalance !== null
        && balanceDelta >= Math.max(1, Math.abs(prevBalance) * 0.02);

      if (!skipAutoLedgerRecord && ((calibrateMode && changed) || autoDetectedTopup)) {
        const autoNote = autoDetectedTopup
          ? `检测到上游充值到账，接口自动校准上调水位（${prevBalance} → ${nextBalance} ${row.unit}）`
          : prevBalance === null
            ? `接口一键校准写入首次真实余量（${nextBalance} ${row.unit}）`
            : `接口一键校准同步远端真实余量（${prevBalance} → ${nextBalance} ${row.unit}）`;
        await pool.query(
          `INSERT INTO supplier_topup_records (
            id, supplier_id, action_type, paid_amount_minor, paid_currency,
            added_quota, balance_after, new_expires_at, payment_method,
            external_ref, invoice_status, note, created_by, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9,
            $10, $11, $12, $13, $14, $14
          )`,
          [
            randomUUID(),
            row.id,
            'calibrate',
            0,
            currency,
            nextBalance,
            nextBalance,
            null,
            autoDetectedTopup ? '接口自动感知到账' : '接口一键校准',
            '',
            'na',
            autoNote,
            operatorUserId || null,
            now,
          ],
        );
      }

      calibrationReport.calibrated.push({
        id: row.id,
        slug: row.slug,
        name: row.name,
        category: row.category,
        unit: row.unit,
        previousBalance: prevBalance,
        latestBalance: nextBalance,
        delta: balanceDelta,
        changed,
      });
    } else if (syncError) {
      calibrationReport.failed.push({
        id: row.id,
        slug: row.slug,
        name: row.name,
        category: row.category,
        error: syncError,
      });
    } else if (cap.supportsApiCalibration) {
      calibrationReport.needsCredentials.push({
        id: row.id,
        slug: row.slug,
        name: row.name,
        category: row.category,
        collectorType: row.collector_type,
        hint: cap.autoCalibrateHint,
      });
    } else {
      calibrationReport.manualOnly.push({
        id: row.id,
        slug: row.slug,
        name: row.name,
        category: row.category,
        collectorType: row.collector_type,
        hint: cap.autoCalibrateHint,
      });
    }

    const mapped = mapSupplierRow(updatedRow, now, gatewayCtx);
    await processAlertTransitionForSupplier(pool, {
      supplierRow: updatedRow,
      mappedSupplier: mapped,
      alertReason: evaluation.alertReason,
      alertSettingsRow,
      decryptedMailSecret,
      origin,
      envMailConfig,
      sendMailTransport,
      fetchImpl,
      now,
    });

    updatedSuppliers.push(mapped);
  }

  return {
    syncedCount: updatedSuppliers.length,
    checkedAt: now.toISOString(),
    suppliers: updatedSuppliers,
    calibrationReport,
  };
}

export async function autoCalibrateSuppliers(pool, options = {}) {
  return runSupplierMonitoringCycle(pool, {
    ...options,
    calibrateMode: true,
    refreshGatewayBalances: true,
  });
}

export function describeCollectorConnectionTarget(collectorType, cfg = {}, { apiRouterAdminConfig = {}, routerAdminConfig = {} } = {}) {
  switch (collectorType) {
    case 'aliyun_bss': {
      const ep = String(cfg.endpoint || 'https://business.aliyuncs.com').replace('://bssopenapi.aliyuncs.com', '://business.aliyuncs.com');
      return {
        connectedToExternalPlatform: true,
        method: 'POST',
        endpointUrl: ep,
        authProtocol: '阿里云 RAM AccessKey HMAC-SHA1 RPC 签名 (Action=QueryAccountBalance)',
      };
    }
    case 'volcengine_billing':
      return {
        connectedToExternalPlatform: true,
        method: 'GET',
        endpointUrl: `${String(cfg.endpoint || 'https://open.volcengineapi.com').replace(/\/+$/, '')}/?Action=QueryBalanceAcct&Version=2022-01-01`,
        authProtocol: '火山引擎 IAM V4 HMAC-SHA256 签名',
      };
    case 'tencent_billing':
      return {
        connectedToExternalPlatform: true,
        method: 'POST',
        endpointUrl: cfg.endpoint || 'https://billing.tencentcloudapi.com',
        authProtocol: '腾讯云 TC3-HMAC-SHA256 (Action=DescribeAccountBalance)',
      };
    case 'baidu_bce_billing':
      return {
        connectedToExternalPlatform: true,
        method: 'POST',
        endpointUrl: `${String(cfg.endpoint || 'https://billing.baidubce.com').replace(/\/+$/, '')}/v1/finance/cash/balance`,
        authProtocol: '百度智能云 BCE-AUTH-V1 签名（仅企业云现金池，不含 AI Studio 页数）',
      };
    case 'aistudio_daily_quota':
      return {
        connectedToExternalPlatform: true,
        method: 'GET',
        endpointUrl: cfg.endpoint || 'https://aistudio.baidu.com/llm/lmapi/v3/models',
        authProtocol: `Bearer <AI Studio Access Token> 在线存活直检 + 每日 00:00 自动满额 (${Math.max(1, toNum(cfg.dailyLimit, 20000))} 页/天 − 今日已结算页数)`,
      };
    case 'deepseek_official':
      return {
        connectedToExternalPlatform: true,
        method: 'GET',
        endpointUrl: cfg.endpoint || 'https://api.deepseek.com/user/balance',
        authProtocol: 'Authorization: Bearer <DeepSeek API Key>',
      };
    case 'moonshot_official':
      return {
        connectedToExternalPlatform: true,
        method: 'GET',
        endpointUrl: `${String(cfg.codingBaseUrl || 'https://api.kimi.com/coding/v1').replace(/\/+$/, '')}/usages (+ /me) 或 ${cfg.endpoint || 'https://api.moonshot.cn/v1/users/me/balance'}`,
        authProtocol: 'Authorization: Bearer <sk-kimi-... Coding Plan Key 或 Moonshot Key>',
      };
    case 'zhipu_official':
      return {
        connectedToExternalPlatform: true,
        method: 'GET',
        endpointUrl: cfg.endpoint || 'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
        authProtocol: 'Authorization: Bearer <智谱 BigModel / GLM Coding Plan API Key>',
      };
    case 'openrouter_official':
      return {
        connectedToExternalPlatform: true,
        method: 'GET',
        endpointUrl: cfg.endpoint || 'https://openrouter.ai/api/v1/credits',
        authProtocol: 'Authorization: Bearer <OpenRouter API Key>',
      };
    case 'apirouter_admin':
      return {
        connectedToExternalPlatform: true,
        method: 'GET',
        endpointUrl: `${String(cfg.baseUrl || apiRouterAdminConfig?.baseUrl || apiRouterAdminConfig?.statusBaseUrl || '内部 APIRouter').replace(/\/+$/, '')}/api/admin/overview (providerId=${cfg.providerId || 'shibo'})`,
        authProtocol: '内部 APIRouter 管理鉴权 → 代理调用上游实测余量探针（如世舶 /bid/account/resources）',
      };
    case 'llmrouter_pat':
      return {
        connectedToExternalPlatform: true,
        method: 'GET',
        endpointUrl: `${String(cfg.baseUrl || routerAdminConfig?.statusBaseUrl || routerAdminConfig?.baseUrl || '内部 LLMRouter').replace(/\/+$/, '')}/api/channel/`,
        authProtocol: 'LLMRouter 只读运维 PAT 同步网关渠道余额',
      };
    case 'custom_http_probe':
      return {
        connectedToExternalPlatform: Boolean(cfg.url),
        method: cfg.method || 'GET',
        endpointUrl: cfg.url || '待填写供应商余额探测 HTTPS URL',
        authProtocol: `${cfg.authHeader || 'Authorization'}: ${cfg.authPrefix ?? 'Bearer '}<API Key>`,
      };
    case 'subscription_watch':
      return {
        connectedToExternalPlatform: false,
        method: 'LOCAL',
        endpointUrl: '无外部供货商查账连接（仅监控本地配置的套餐到期日与网关渠道存活状态）',
        authProtocol: '无需外部查账密钥',
      };
    case 'ledger_deduction':
    default:
      return {
        connectedToExternalPlatform: false,
        method: 'LOCAL',
        endpointUrl: '无外部供货商查账连接（仅统计 UniHub 本地 credit_holds 已结算账单扣减锚点）',
        authProtocol: '无需外部查账密钥（上游未开放余量查询 API）',
      };
  }
}

export async function testSupplierConnection(pool, {
  supplierId,
  sessionKey,
  input = {},
  routerAdminConfig = {},
  apiRouterAdminConfig = {},
  operatorSubject = '',
  allowLoopbackProbes = false,
  fetchImpl = fetch,
  now = new Date(),
} = {}) {
  if (!isUuid(supplierId)) throw new BillingError('invalid_supplier_id', 400);
  const { rows: [row] } = await pool.query('SELECT * FROM supplier_accounts WHERE id = $1', [supplierId]);
  if (!row) throw new BillingError('supplier_not_found', 404);

  const collectorType = input.collectorType || row.collector_type;
  const cfg = {
    ...(row.collector_config_json ?? {}),
    ...(input.collectorConfig && typeof input.collectorConfig === 'object' ? input.collectorConfig : {}),
  };
  const targetMeta = describeCollectorConnectionTarget(collectorType, cfg, { apiRouterAdminConfig, routerAdminConfig });

  let creds = null;
  let credentialsSource = '尚未挂载外部密钥';
  const inputCreds = input.credentials && typeof input.credentials === 'object' && Object.keys(input.credentials).length > 0
    ? input.credentials
    : null;
  if (inputCreds) {
    validateSupplierCredentialsInput(collectorType, inputCreds);
    creds = inputCreds;
    credentialsSource = `本次表单新填凭据（${buildCredentialsHint(collectorType, inputCreds)}）`;
  } else if (row.encrypted_credentials && sessionKey) {
    creds = unsealSupplierSecret(sessionKey, row.encrypted_credentials);
    credentialsSource = `已加密保存凭据（${row.credentials_hint || '已挂载'}）`;
  }

  const startedAt = Date.now();
  try {
    switch (collectorType) {
      case 'aliyun_bss': {
        if (!creds?.accessKeyId || !creds?.accessKeySecret) {
          return {
            ok: false,
            ...targetMeta,
            connectedToExternalPlatform: false,
            credentialsSource,
            latencyMs: 0,
            balance: null,
            unit: row.unit,
            verifiedReceipt: null,
            error: '尚未配置阿里云只读财务 AccessKeyId 与 AccessKeySecret，无法连接阿里云费用中心。',
          };
        }
        const res = await queryAliyunBssBalance({
          accessKeyId: creds.accessKeyId,
          accessKeySecret: creds.accessKeySecret,
          endpoint: cfg.endpoint || 'https://business.aliyuncs.com',
          queryResourcePackages: cfg.queryResourcePackages !== false,
          fetchImpl,
          now,
        });
        return {
          ok: true,
          ...targetMeta,
          credentialsSource,
          latencyMs: Date.now() - startedAt,
          balance: res.balance,
          unit: res.unit || row.unit,
          verifiedReceipt: res.extra,
          checkedAt: new Date().toISOString(),
          error: null,
        };
      }
      case 'volcengine_billing': {
        if (!creds?.accessKeyId || !creds?.accessKeySecret) {
          return {
            ok: false,
            ...targetMeta,
            connectedToExternalPlatform: false,
            credentialsSource,
            latencyMs: 0,
            balance: null,
            unit: row.unit,
            verifiedReceipt: null,
            error: '尚未配置火山引擎 IAM 只读财务 AccessKeyId 与 SecretAccessKey，无法连接火山账单网关。',
          };
        }
        const res = await queryVolcengineBillingBalance({
          accessKeyId: creds.accessKeyId,
          accessKeySecret: creds.accessKeySecret,
          endpoint: cfg.endpoint || 'https://open.volcengineapi.com',
          region: cfg.region || 'cn-beijing',
          fetchImpl,
          now,
        });
        return {
          ok: true,
          ...targetMeta,
          credentialsSource,
          latencyMs: Date.now() - startedAt,
          balance: res.balance,
          unit: res.unit || row.unit,
          verifiedReceipt: res.extra,
          checkedAt: new Date().toISOString(),
          error: null,
        };
      }
      case 'tencent_billing': {
        if (!(creds?.secretId || creds?.accessKeyId) || !(creds?.secretKey || creds?.accessKeySecret)) {
          return {
            ok: false,
            ...targetMeta,
            connectedToExternalPlatform: false,
            credentialsSource,
            latencyMs: 0,
            balance: null,
            unit: row.unit,
            verifiedReceipt: null,
            error: '尚未配置腾讯云 CAM SecretId / SecretKey。',
          };
        }
        const res = await queryTencentBillingBalance({ ...creds, endpoint: cfg.endpoint, fetchImpl, now });
        return {
          ok: true,
          ...targetMeta,
          credentialsSource,
          latencyMs: Date.now() - startedAt,
          balance: res.balance,
          unit: res.unit || row.unit,
          verifiedReceipt: res.extra,
          checkedAt: new Date().toISOString(),
          error: null,
        };
      }
      case 'baidu_bce_billing': {
        if (!creds?.accessKeyId || !creds?.accessKeySecret) {
          return {
            ok: false,
            ...targetMeta,
            connectedToExternalPlatform: false,
            credentialsSource,
            latencyMs: 0,
            balance: null,
            unit: row.unit,
            verifiedReceipt: null,
            error: '尚未配置百度智能云 BCE AccessKey / SecretKey（注：仅适用于企业云现金池，不可查 AI Studio 页数）。',
          };
        }
        const res = await queryBaiduBceBalance({ ...creds, endpoint: cfg.endpoint, fetchImpl, now });
        return {
          ok: true,
          ...targetMeta,
          credentialsSource,
          latencyMs: Date.now() - startedAt,
          balance: res.balance,
          unit: res.unit || row.unit,
          verifiedReceipt: res.extra,
          checkedAt: new Date().toISOString(),
          error: null,
        };
      }
      case 'aistudio_daily_quota': {
        const dailyLimit = Math.max(1, toNum(cfg.dailyLimit, 20000));
        const todayStart = new Date(startOfRegionDayMs(now, 'cn'));
        const { rows: holdRows } = await pool.query(
          `SELECT pricing_snapshot, official_amount_json, base_amount_json, actual_usage_json, settled_at
           FROM credit_holds WHERE status = 'settled' AND settled_at >= $1`,
          [todayStart],
        );
        let todayUsed = 0;
        for (const rawHold of holdRows) {
          if (!matchHoldToSupplier(rawHold, cfg, row.slug)) continue;
          todayUsed += toNum(rawHold.actual_usage_json?.qty ?? rawHold.official_amount_json?.actualQty, 1);
        }
        const remainingToday = round4(Math.max(0, dailyLimit - todayUsed));

        if (!creds?.apiKey) {
          return {
            ok: true,
            ...targetMeta,
            connectedToExternalPlatform: false,
            credentialsSource: '尚未挂载 AI Studio Token（当前仅计算每日自动重置余量，挂载后可实时直检 Token 有效性）',
            latencyMs: Date.now() - startedAt,
            balance: remainingToday,
            unit: row.unit,
            verifiedReceipt: {
              mode: 'aistudio_daily_quota_no_token',
              dailyLimit,
              todayUsedPages: round4(todayUsed),
              remainingTodayPages: remainingToday,
              resetPolicy: '每日 00:00 (UTC+8) 自动重置满额',
            },
            checkedAt: new Date().toISOString(),
            error: null,
          };
        }

        const tokenCheck = await verifyBaiduAiStudioToken({
          apiKey: creds.apiKey,
          endpoint: cfg.endpoint || 'https://aistudio.baidu.com/llm/lmapi/v3/models',
          fetchImpl,
        });
        return {
          ok: true,
          ...targetMeta,
          connectedToExternalPlatform: true,
          credentialsSource,
          latencyMs: Date.now() - startedAt,
          balance: remainingToday,
          unit: row.unit,
          verifiedReceipt: {
            mode: 'aistudio_daily_quota',
            tokenValidOnBaiduAiStudio: tokenCheck.valid,
            endpointHost: tokenCheck.endpointHost,
            availableAiStudioModelsCount: tokenCheck.availableModelsCount,
            ocrServiceEndpoint: cfg.ocrUpstreamUrl || 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs',
            dailyLimitPages: dailyLimit,
            todayUsedPages: round4(todayUsed),
            remainingTodayPages: remainingToday,
            resetPolicy: '每日 00:00 (UTC+8) 自动恢复至每日免费额度上限',
          },
          checkedAt: new Date().toISOString(),
          error: null,
        };
      }
      case 'deepseek_official': {
        if (!creds?.apiKey) {
          return {
            ok: false,
            ...targetMeta,
            connectedToExternalPlatform: false,
            credentialsSource,
            latencyMs: 0,
            balance: null,
            unit: row.unit,
            verifiedReceipt: null,
            error: '尚未配置 DeepSeek 官方 API Key。',
          };
        }
        const res = await queryDeepSeekOfficialBalance({
          apiKey: creds.apiKey,
          endpoint: cfg.endpoint || 'https://api.deepseek.com/user/balance',
          preferredCurrency: row.unit || 'CNY',
          fetchImpl,
        });
        return {
          ok: true,
          ...targetMeta,
          credentialsSource,
          latencyMs: Date.now() - startedAt,
          balance: res.balance,
          unit: res.unit || row.unit,
          verifiedReceipt: res.extra,
          checkedAt: new Date().toISOString(),
          error: null,
        };
      }
      case 'moonshot_official': {
        if (!creds?.apiKey) {
          return {
            ok: false,
            ...targetMeta,
            connectedToExternalPlatform: false,
            credentialsSource,
            latencyMs: 0,
            balance: null,
            unit: row.unit,
            verifiedReceipt: null,
            error: '尚未配置 Kimi Coding Plan (sk-kimi-...) 或 Moonshot 开放平台 API Key。',
          };
        }
        const res = await queryMoonshotOfficialBalance({
          apiKey: creds.apiKey,
          endpoint: cfg.endpoint || 'https://api.moonshot.cn/v1/users/me/balance',
          codingBaseUrl: cfg.codingBaseUrl || 'https://api.kimi.com/coding/v1',
          fetchImpl,
        });
        return {
          ok: true,
          ...targetMeta,
          credentialsSource,
          latencyMs: Date.now() - startedAt,
          balance: res.balance,
          unit: res.unit || row.unit,
          verifiedReceipt: res.extra,
          checkedAt: new Date().toISOString(),
          error: null,
        };
      }
      case 'zhipu_official': {
        if (!creds?.apiKey) {
          return {
            ok: false,
            ...targetMeta,
            connectedToExternalPlatform: false,
            credentialsSource,
            latencyMs: 0,
            balance: null,
            unit: row.unit,
            verifiedReceipt: null,
            error: '尚未配置智谱 BigModel / GLM Coding Plan API Key。',
          };
        }
        const res = await queryZhipuOfficialQuota({
          apiKey: creds.apiKey,
          endpoint: cfg.endpoint || 'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
          fetchImpl,
        });
        return {
          ok: true,
          ...targetMeta,
          credentialsSource,
          latencyMs: Date.now() - startedAt,
          balance: res.balance,
          unit: res.unit || row.unit,
          verifiedReceipt: res.extra,
          checkedAt: new Date().toISOString(),
          error: null,
        };
      }
      case 'openrouter_official': {
        if (!creds?.apiKey) {
          return {
            ok: false,
            ...targetMeta,
            connectedToExternalPlatform: false,
            credentialsSource,
            latencyMs: 0,
            balance: null,
            unit: row.unit,
            verifiedReceipt: null,
            error: '尚未配置 OpenRouter API Key。',
          };
        }
        const res = await queryOpenRouterOfficialBalance({
          apiKey: creds.apiKey,
          endpoint: cfg.endpoint || 'https://openrouter.ai/api/v1/credits',
          fetchImpl,
        });
        return {
          ok: true,
          ...targetMeta,
          credentialsSource,
          latencyMs: Date.now() - startedAt,
          balance: res.balance,
          unit: res.unit || row.unit,
          verifiedReceipt: res.extra,
          checkedAt: new Date().toISOString(),
          error: null,
        };
      }
      case 'custom_http_probe': {
        if (!cfg.url) {
          return {
            ok: false,
            ...targetMeta,
            connectedToExternalPlatform: false,
            credentialsSource,
            latencyMs: 0,
            balance: null,
            unit: row.unit,
            verifiedReceipt: null,
            error: '尚未填写自定义余额探测 HTTPS URL。',
          };
        }
        const res = await queryCustomHttpProbeBalance({
          config: cfg,
          credentials: creds || {},
          allowLoopback: allowLoopbackProbes,
          fetchImpl,
        });
        return {
          ok: true,
          ...targetMeta,
          credentialsSource,
          latencyMs: Date.now() - startedAt,
          balance: res.balance,
          unit: row.unit,
          verifiedReceipt: res.extra,
          checkedAt: new Date().toISOString(),
          error: null,
        };
      }
      case 'apirouter_admin': {
        const apirBaseUrl = cfg.baseUrl || apiRouterAdminConfig?.baseUrl || apiRouterAdminConfig?.statusBaseUrl || '';
        if (!apirBaseUrl) {
          return {
            ok: false,
            ...targetMeta,
            connectedToExternalPlatform: false,
            credentialsSource: '未配置 APIRouter 内部管理地址',
            latencyMs: 0,
            balance: null,
            unit: row.unit,
            verifiedReceipt: null,
            error: '当前环境未配置 APIROUTER_ADMIN_URL。',
          };
        }
        const snap = await fetchApiRouterProvidersSnapshot({
          baseUrl: apirBaseUrl,
          adminToken: creds?.adminToken || apiRouterAdminConfig?.token || '',
          operatorSubject: operatorSubject || 'unihub-monitor',
          refreshQuotas: true,
          fetchImpl,
        });
        const targetProvId = String(cfg.providerId || 'shibo').toLowerCase();
        const provKeys = snap.keys.filter((k) => String(k.providerId || '').toLowerCase() === targetProvId);
        let quotaSum = 0;
        let totalPkgSum = 0;
        let quotaFound = 0;
        for (const pk of provKeys) {
          const extracted = extractNumericRemainingFromQuotaJson(pk.remainingQuota, cfg.quotaJsonPath || '');
          if (extracted !== null && pk.status !== 'disabled') {
            quotaSum += extracted;
            quotaFound++;
            totalPkgSum += toNum(pk.remainingQuota?.packageTotalQuota, 0);
          }
        }
        return {
          ok: quotaFound > 0,
          ...targetMeta,
          credentialsSource: `APIRouter 网关已托管 ${provKeys.length} 把「${targetProvId}」上游密钥`,
          latencyMs: Date.now() - startedAt,
          balance: quotaFound > 0 ? quotaSum : null,
          unit: row.unit,
          verifiedReceipt: {
            providerId: targetProvId,
            activeKeysCount: provKeys.length,
            packageRemainingQuota: quotaSum,
            packageTotalQuota: totalPkgSum || null,
            keys: provKeys.map((k) => ({
              label: k.label || k.id,
              status: k.status,
              remainingQuota: k.remainingQuota,
            })),
          },
          checkedAt: new Date().toISOString(),
          error: quotaFound > 0 ? null : `在 APIRouter 中未找到 providerId="${targetProvId}" 的有效配额回执。`,
        };
      }
      case 'ledger_deduction':
      case 'subscription_watch':
      default: {
        const sevenDaysAgo = new Date(now.getTime() - 7 * 86_400_000);
        const { rows: holdRows } = await pool.query(
          `SELECT pricing_snapshot, official_amount_json, base_amount_json, actual_usage_json, settled_at
           FROM credit_holds WHERE status = 'settled' AND settled_at >= $1`,
          [sevenDaysAgo],
        );
        const metricIsQty = row.quota_kind === 'unit_pack' || cfg.deductionMetric === 'usage_qty';
        let matchedCount = 0;
        let matchedSum = 0;
        for (const rawHold of holdRows) {
          if (!matchHoldToSupplier(rawHold, cfg, row.slug)) continue;
          matchedCount++;
          const qty = toNum(rawHold.actual_usage_json?.qty ?? rawHold.official_amount_json?.actualQty, 1);
          const cost = toNum(rawHold.official_amount_json?.amount ?? rawHold.base_amount_json?.amount, 0);
          matchedSum += metricIsQty ? qty : cost;
        }
        return {
          ok: true,
          ...targetMeta,
          connectedToExternalPlatform: false,
          credentialsSource: '无外部连接（无需挂载供货商密钥）',
          latencyMs: Date.now() - startedAt,
          balance: row.latest_balance == null ? null : toNum(row.latest_balance, null),
          unit: row.unit,
          verifiedReceipt: {
            mode: 'local_unihub_ledger_only',
            statement: '此模式不连接外部供货商平台，仅根据本地已结算账单扣减手工录入的初始余量锚点',
            matchedRouteIds: cfg.routeIds || [],
            matchedRoutePrefixes: cfg.routePrefixes || [],
            matchedModelIds: cfg.modelIds || [],
            settledRequestsLast7d: matchedCount,
            settledUsageLast7d: `${round4(matchedSum)} ${row.unit}`,
          },
          checkedAt: new Date().toISOString(),
          error: null,
        };
      }
    }
  } catch (err) {
    return {
      ok: false,
      ...targetMeta,
      credentialsSource,
      latencyMs: Date.now() - startedAt,
      balance: null,
      unit: row.unit,
      verifiedReceipt: null,
      checkedAt: new Date().toISOString(),
      error: String(err?.message || err).slice(0, 320),
    };
  }
}

export async function readSuppliersDashboard(pool, {
  region = 'cn',
  currency = 'CNY',
  routerAdminConfig = {},
  apiRouterAdminConfig = {},
  now = new Date(),
} = {}) {
  await ensureDefaultSuppliersSeeded(pool, { region });
  const gatewayCtx = { routerAdminConfig, apiRouterAdminConfig };
  const [{ rows: supplierRows }, alertSettings, { rows: topupAggRows }, { rows: activeAlertsRows }] = await Promise.all([
    pool.query('SELECT * FROM supplier_accounts ORDER BY created_at ASC'),
    getSupplierAlertSettings(pool),
    pool.query(
      `SELECT s.category, COALESCE(SUM(t.paid_amount_minor), 0)::bigint AS total_paid_minor
       FROM supplier_topup_records t
       JOIN supplier_accounts s ON s.id = t.supplier_id
       WHERE t.paid_currency = $1
       GROUP BY s.category`,
      [currency],
    ),
    pool.query(
      `SELECT COUNT(*)::int AS active_count,
              COUNT(*) FILTER (WHERE delivery_status <> 'sent')::int AS unsent_count
       FROM supplier_alert_events
       WHERE status = 'active'`,
    ),
  ]);

  const suppliers = supplierRows.map((r) => mapSupplierRow(r, now, gatewayCtx));
  const llmSuppliers = suppliers.filter((s) => s.category === 'llm');
  const apiMcpSuppliers = suppliers.filter((s) => s.category === 'api_mcp');

  const countStatus = (list) => ({
    total: list.length,
    healthy: list.filter((s) => s.healthStatus === 'healthy').length,
    warning: list.filter((s) => s.healthStatus === 'warning' || s.healthStatus === 'sync_error').length,
    critical: list.filter((s) => s.healthStatus === 'critical').length,
    unconfigured: list.filter((s) => s.healthStatus === 'unconfigured').length,
    burn24hCurrency: round2(list.reduce((acc, s) => acc + (s.cost24hCurrency || 0), 0)),
  });

  let shortestRunway = null;
  for (const s of suppliers) {
    if (!s.enabled) continue;
    if (s.estimatedRunwayDays !== null) {
      if (!shortestRunway || s.estimatedRunwayDays < shortestRunway.estimatedRunwayDays) {
        shortestRunway = {
          id: s.id,
          name: s.name,
          category: s.category,
          subtype: s.subtype,
          estimatedRunwayDays: s.estimatedRunwayDays,
          latestBalance: s.latestBalance,
          unit: s.unit,
          healthStatus: s.healthStatus,
        };
      }
    }
  }

  const topupByCat = { llm: 0, api_mcp: 0 };
  for (const r of topupAggRows) {
    if (r.category === 'llm' || r.category === 'api_mcp') {
      topupByCat[r.category] = Number(r.total_paid_minor ?? 0);
    }
  }

  return {
    region,
    currency,
    templates: SUPPLIER_TEMPLATES,
    alertSettings,
    summary: {
      llm: countStatus(llmSuppliers),
      apiMcp: countStatus(apiMcpSuppliers),
      shortestRunway,
      topupPaidMinorByCategory: topupByCat,
      activeAlertEventsCount: Number(activeAlertsRows[0]?.active_count ?? 0),
      unsentActiveAlertCount: Number(activeAlertsRows[0]?.unsent_count ?? 0),
    },
    suppliers,
  };
}

export async function readOverviewSupplierAlertsSummary(pool, { region = 'cn' } = {}) {
  const { rows: exists } = await pool.query("SELECT to_regclass('supplier_accounts') IS NOT NULL AS present");
  if (!exists[0]?.present) {
    return { suppliersAlertCount: 0, suppliersCriticalCount: 0, shortestRunwaySupplier: null };
  }
  await ensureDefaultSuppliersSeeded(pool, { region });
  const { rows } = await pool.query(
    `SELECT id, name, category, subtype, health_status, estimated_runway_days, latest_balance, unit
     FROM supplier_accounts
     WHERE enabled = true`,
  );
  let alertCount = 0;
  let criticalCount = 0;
  let shortest = null;
  for (const r of rows) {
    if (r.health_status === 'critical') {
      criticalCount++;
      alertCount++;
    } else if (r.health_status === 'warning' || r.health_status === 'sync_error') {
      alertCount++;
    }
    if (r.estimated_runway_days != null) {
      const days = Number(r.estimated_runway_days);
      if (!shortest || days < shortest.estimatedRunwayDays) {
        shortest = {
          id: r.id,
          name: r.name,
          category: r.category,
          subtype: r.subtype,
          healthStatus: r.health_status,
          estimatedRunwayDays: days,
          latestBalance: r.latest_balance == null ? null : Number(r.latest_balance),
          unit: r.unit,
        };
      }
    }
  }
  return {
    suppliersAlertCount: alertCount,
    suppliersCriticalCount: criticalCount,
    shortestRunwaySupplier: shortest,
  };
}

const CLOUD_AK_COLLECTOR_TYPES = new Set([
  'aliyun_bss',
  'volcengine_billing',
  'tencent_billing',
  'baidu_bce_billing',
]);

function validateSupplierCredentialsInput(collectorType, credentials) {
  if (!credentials || typeof credentials !== 'object' || Object.keys(credentials).length === 0) {
    return;
  }
  if (CLOUD_AK_COLLECTOR_TYPES.has(collectorType)) {
    const ak = String(credentials.accessKeyId ?? credentials.secretId ?? '').trim();
    const sk = String(credentials.accessKeySecret ?? credentials.secretKey ?? '').trim();
    if (!ak || !sk) {
      throw new BillingError('incomplete_cloud_access_key_pair', 400);
    }
    if (ak.includes('@') || /\s/.test(ak)) {
      throw new BillingError('invalid_cloud_access_key_id', 400);
    }
  }
}

export async function createSupplierAccount(pool, {
  sessionKey,
  input = {},
  now = new Date(),
}) {
  const slug = String(input.slug || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(slug)) {
    throw new BillingError('invalid_supplier_slug', 400);
  }
  const name = String(input.name || '').trim();
  if (!name || name.length > 120) {
    throw new BillingError('invalid_supplier_name', 400);
  }
  const category = String(input.category || '').trim();
  const subtype = String(input.subtype || (category === 'llm' ? 'llm_model' : 'data_api')).trim();
  validateCategoryAndSubtype(category, subtype);

  const gatewayScope = input.gatewayScope || (category === 'llm' ? 'llmrouter' : subtype === 'mcp_server' ? 'mcp_gateway' : 'apirouter');
  if (!VALID_GATEWAY_SCOPES.has(gatewayScope)) throw new BillingError('invalid_gateway_scope', 400);

  const riskLevel = input.riskLevel || 'p1';
  if (!VALID_RISK_LEVELS.has(riskLevel)) throw new BillingError('invalid_risk_level', 400);

  const quotaKind = input.quotaKind || 'cash_balance';
  if (!VALID_QUOTA_KINDS.has(quotaKind)) throw new BillingError('invalid_quota_kind', 400);

  const unit = String(input.unit || 'CNY').trim().slice(0, 24) || 'CNY';
  const collectorType = input.collectorType || 'ledger_deduction';
  if (!VALID_COLLECTOR_TYPES.has(collectorType)) throw new BillingError('invalid_collector_type', 400);

  const warnThreshold = Math.max(0, toNum(input.warnThreshold, 0));
  const criticalThreshold = Math.max(0, toNum(input.criticalThreshold, 0));
  const warnRunwayDays = Math.max(0, Math.trunc(toNum(input.warnRunwayDays, 5)));
  const criticalRunwayDays = Math.max(0, Math.trunc(toNum(input.criticalRunwayDays, 2)));
  const warnExpiryDays = Math.max(0, Math.trunc(toNum(input.warnExpiryDays, 7)));

  const initialBalance = input.initialBalance !== undefined && input.initialBalance !== '' && input.initialBalance !== null
    ? Math.max(0, toNum(input.initialBalance, 0))
    : null;
  const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
  if (expiresAt && Number.isNaN(expiresAt.getTime())) {
    throw new BillingError('invalid_expires_at', 400);
  }

  let encryptedCredentials = null;
  let credentialsHint = null;
  if (input.credentials && typeof input.credentials === 'object' && Object.keys(input.credentials).length > 0) {
    validateSupplierCredentialsInput(collectorType, input.credentials);
    encryptedCredentials = sealSupplierSecret(sessionKey, input.credentials);
    credentialsHint = buildCredentialsHint(collectorType, input.credentials);
  }

  const evalInit = evaluateSupplierHealth({
    enabled: input.enabled !== false,
    riskLevel,
    quotaKind,
    unit,
    latestBalance: initialBalance,
    warnThreshold,
    criticalThreshold,
    warnRunwayDays,
    criticalRunwayDays,
    warnExpiryDays,
    expiresAt,
    now,
  });

  try {
    const { rows: [created] } = await pool.query(
      `INSERT INTO supplier_accounts (
        id, slug, name, category, subtype, gateway_scope, risk_level,
        quota_kind, unit, collector_type, collector_config_json,
        encrypted_credentials, credentials_hint, subject_note, recharge_url,
        warn_threshold, critical_threshold, warn_runway_days, critical_runway_days, warn_expiry_days,
        anchor_balance, anchor_at, latest_balance, estimated_runway_days, expires_at,
        health_status, enabled, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11::jsonb,
        $12, $13, $14, $15,
        $16, $17, $18, $19, $20,
        $21, $22, $23, $24, $25,
        $26, $27, $22, $22
      ) RETURNING *`,
      [
        randomUUID(),
        slug,
        name,
        category,
        subtype,
        gatewayScope,
        riskLevel,
        quotaKind,
        unit,
        collectorType,
        JSON.stringify(input.collectorConfig ?? {}),
        encryptedCredentials,
        credentialsHint,
        String(input.subjectNote ?? '').trim(),
        String(input.rechargeUrl ?? '').trim(),
        warnThreshold,
        criticalThreshold,
        warnRunwayDays,
        criticalRunwayDays,
        warnExpiryDays,
        initialBalance ?? 0,
        now,
        initialBalance,
        evalInit.estimatedRunwayDays,
        expiresAt,
        evalInit.healthStatus,
        input.enabled !== false,
      ],
    );
    return mapSupplierRow(created, now);
  } catch (err) {
    if (err?.code === '23505') {
      throw new BillingError('supplier_slug_already_exists', 409);
    }
    throw err;
  }
}

export async function updateSupplierAccount(pool, {
  supplierId,
  sessionKey,
  input = {},
  now = new Date(),
}) {
  if (!isUuid(supplierId)) throw new BillingError('invalid_supplier_id', 400);
  const { rows: [current] } = await pool.query('SELECT * FROM supplier_accounts WHERE id = $1', [supplierId]);
  if (!current) throw new BillingError('supplier_not_found', 404);

  const name = input.name !== undefined ? String(input.name).trim() : current.name;
  if (!name || name.length > 120) throw new BillingError('invalid_supplier_name', 400);

  const category = input.category !== undefined ? String(input.category).trim() : current.category;
  const subtype = input.subtype !== undefined ? String(input.subtype).trim() : current.subtype;
  validateCategoryAndSubtype(category, subtype);

  const gatewayScope = input.gatewayScope !== undefined ? input.gatewayScope : current.gateway_scope;
  if (!VALID_GATEWAY_SCOPES.has(gatewayScope)) throw new BillingError('invalid_gateway_scope', 400);

  const riskLevel = input.riskLevel !== undefined ? input.riskLevel : current.risk_level;
  if (!VALID_RISK_LEVELS.has(riskLevel)) throw new BillingError('invalid_risk_level', 400);

  const unit = input.unit !== undefined ? String(input.unit).trim().slice(0, 24) || current.unit : current.unit;
  const collectorType = input.collectorType !== undefined ? input.collectorType : current.collector_type;
  if (!VALID_COLLECTOR_TYPES.has(collectorType)) throw new BillingError('invalid_collector_type', 400);

  let quotaKind = input.quotaKind !== undefined ? input.quotaKind : current.quota_kind;
  if (input.quotaKind === undefined && collectorType !== current.collector_type) {
    if (collectorType === 'aistudio_daily_quota' || collectorType === 'subscription_watch') {
      quotaKind = 'subscription_plan';
    } else if (current.collector_type === 'aistudio_daily_quota') {
      quotaKind = ['CNY', 'USD'].includes(unit) ? 'cash_balance' : 'unit_pack';
    }
  }
  if (!VALID_QUOTA_KINDS.has(quotaKind)) throw new BillingError('invalid_quota_kind', 400);

  const collectorConfig = input.collectorConfig && typeof input.collectorConfig === 'object'
    ? { ...(current.collector_config_json ?? {}), ...input.collectorConfig }
    : (current.collector_config_json ?? {});

  let encryptedCredentials = current.encrypted_credentials;
  let credentialsHint = current.credentials_hint;
  let didChangeCredentials = false;
  if (input.credentials && typeof input.credentials === 'object' && Object.keys(input.credentials).length > 0) {
    validateSupplierCredentialsInput(collectorType, input.credentials);
    encryptedCredentials = sealSupplierSecret(sessionKey, input.credentials);
    credentialsHint = buildCredentialsHint(collectorType, input.credentials);
    didChangeCredentials = true;
  } else if (input.clearCredentials === true) {
    encryptedCredentials = null;
    credentialsHint = null;
    didChangeCredentials = true;
  }

  const warnThreshold = input.warnThreshold !== undefined ? Math.max(0, toNum(input.warnThreshold, 0)) : toNum(current.warn_threshold, 0);
  const criticalThreshold = input.criticalThreshold !== undefined ? Math.max(0, toNum(input.criticalThreshold, 0)) : toNum(current.critical_threshold, 0);
  const warnRunwayDays = input.warnRunwayDays !== undefined ? Math.max(0, Math.trunc(toNum(input.warnRunwayDays, 5))) : Number(current.warn_runway_days);
  const criticalRunwayDays = input.criticalRunwayDays !== undefined ? Math.max(0, Math.trunc(toNum(input.criticalRunwayDays, 2))) : Number(current.critical_runway_days);
  const warnExpiryDays = input.warnExpiryDays !== undefined ? Math.max(0, Math.trunc(toNum(input.warnExpiryDays, 7))) : Number(current.warn_expiry_days);
  const enabled = input.enabled !== undefined ? Boolean(input.enabled) : Boolean(current.enabled);

  let expiresAt = current.expires_at;
  if (input.expiresAt !== undefined) {
    if (!input.expiresAt) {
      expiresAt = null;
    } else {
      const parsed = new Date(input.expiresAt);
      if (Number.isNaN(parsed.getTime())) throw new BillingError('invalid_expires_at', 400);
      expiresAt = parsed;
    }
  }

  const latestBalance = current.latest_balance == null ? null : toNum(current.latest_balance, null);
  const evaluation = evaluateSupplierHealth({
    enabled,
    riskLevel,
    quotaKind,
    unit,
    collectorType,
    latestBalance,
    burn24h: toNum(current.burn_24h, 0),
    burn7dAvg: toNum(current.burn_7d_avg, 0),
    warnThreshold,
    criticalThreshold,
    warnRunwayDays,
    criticalRunwayDays,
    warnExpiryDays,
    expiresAt,
    channels: Array.isArray(current.channels_snapshot_json) ? current.channels_snapshot_json : [],
    consecutiveSyncFailures: didChangeCredentials ? 0 : Number(current.consecutive_sync_failures ?? 0),
    lastSyncError: didChangeCredentials ? null : current.last_sync_error,
    now,
  });

  const nextConsecutiveFailures = didChangeCredentials ? 0 : Number(current.consecutive_sync_failures ?? 0);
  const nextSyncError = didChangeCredentials ? null : current.last_sync_error;

  const { rows: [updated] } = await pool.query(
    `UPDATE supplier_accounts SET
       name = $2,
       category = $3,
       subtype = $4,
       gateway_scope = $5,
       risk_level = $6,
       quota_kind = $7,
       unit = $8,
       collector_type = $9,
       collector_config_json = $10::jsonb,
       encrypted_credentials = $11,
       credentials_hint = $12,
       subject_note = $13,
       recharge_url = $14,
       warn_threshold = $15,
       critical_threshold = $16,
       warn_runway_days = $17,
       critical_runway_days = $18,
       warn_expiry_days = $19,
       expires_at = $20,
       estimated_runway_days = $21,
       health_status = $22,
       enabled = $23,
       updated_at = $24,
       consecutive_sync_failures = $25,
       last_sync_error = $26
     WHERE id = $1
     RETURNING *`,
    [
      supplierId,
      name,
      category,
      subtype,
      gatewayScope,
      riskLevel,
      quotaKind,
      unit,
      collectorType,
      JSON.stringify(collectorConfig),
      encryptedCredentials,
      credentialsHint,
      input.subjectNote !== undefined ? String(input.subjectNote).trim() : current.subject_note,
      input.rechargeUrl !== undefined ? String(input.rechargeUrl).trim() : current.recharge_url,
      warnThreshold,
      criticalThreshold,
      warnRunwayDays,
      criticalRunwayDays,
      warnExpiryDays,
      expiresAt,
      evaluation.estimatedRunwayDays,
      evaluation.healthStatus,
      enabled,
      now,
      nextConsecutiveFailures,
      nextSyncError,
    ],
  );
  return mapSupplierRow(updated, now);
}

export async function deleteSupplierAccount(pool, { supplierId }) {
  if (!isUuid(supplierId)) throw new BillingError('invalid_supplier_id', 400);
  return transaction(pool, async (db) => {
    const { rows: [existing] } = await db.query(
      'SELECT id, slug, name FROM supplier_accounts WHERE id = $1 FOR UPDATE',
      [supplierId],
    );
    if (!existing) throw new BillingError('supplier_not_found', 404);

    const { rows: [paidRow] } = await db.query(
      'SELECT COUNT(*)::int AS paid_count FROM supplier_topup_records WHERE supplier_id = $1 AND paid_amount_minor > 0',
      [supplierId],
    );
    if (Number(paidRow?.paid_count ?? 0) > 0) {
      throw new BillingError('supplier_has_paid_records', 409);
    }

    await db.query('DELETE FROM supplier_accounts WHERE id = $1', [supplierId]);
    return {
      id: existing.id,
      slug: existing.slug,
      name: existing.name,
      deleted: true,
    };
  });
}

export async function resetSupplierBalance(pool, {
  supplierId,
  purgeZeroPaidCalibrations = true,
  routerAdminConfig = {},
  apiRouterAdminConfig = {},
  now = new Date(),
} = {}) {
  if (!isUuid(supplierId)) throw new BillingError('invalid_supplier_id', 400);
  const gatewayCtx = { routerAdminConfig, apiRouterAdminConfig };

  const updated = await transaction(pool, async (db) => {
    const { rows: [current] } = await db.query(
      'SELECT * FROM supplier_accounts WHERE id = $1 FOR UPDATE',
      [supplierId],
    );
    if (!current) throw new BillingError('supplier_not_found', 404);

    if (purgeZeroPaidCalibrations) {
      await db.query(
        `DELETE FROM supplier_topup_records
         WHERE supplier_id = $1 AND action_type = 'calibrate' AND paid_amount_minor = 0`,
        [supplierId],
      );
      const { rows: [paidRow] } = await db.query(
        'SELECT COUNT(*)::int AS paid_count FROM supplier_topup_records WHERE supplier_id = $1 AND paid_amount_minor > 0',
        [supplierId],
      );
      if (Number(paidRow?.paid_count ?? 0) === 0) {
        await db.query('DELETE FROM supplier_balance_snapshots WHERE supplier_id = $1', [supplierId]);
      }
    }

    const evaluation = evaluateSupplierHealth({
      enabled: Boolean(current.enabled),
      riskLevel: current.risk_level,
      quotaKind: current.quota_kind,
      unit: current.unit,
      latestBalance: null,
      burn24h: toNum(current.burn_24h, 0),
      burn7dAvg: toNum(current.burn_7d_avg, 0),
      warnThreshold: toNum(current.warn_threshold, 0),
      criticalThreshold: toNum(current.critical_threshold, 0),
      warnRunwayDays: Number(current.warn_runway_days ?? 5),
      criticalRunwayDays: Number(current.critical_runway_days ?? 2),
      warnExpiryDays: Number(current.warn_expiry_days ?? 7),
      expiresAt: current.expires_at,
      channels: Array.isArray(current.channels_snapshot_json) ? current.channels_snapshot_json : [],
      consecutiveSyncFailures: 0,
      lastSyncError: null,
      now,
    });

    const { rows: [saved] } = await db.query(
      `UPDATE supplier_accounts SET
         anchor_balance = 0,
         anchor_at = $2,
         latest_balance = NULL,
         estimated_runway_days = $3,
         health_status = $4,
         consecutive_sync_failures = 0,
         last_sync_error = NULL,
         updated_at = $2
       WHERE id = $1
       RETURNING *`,
      [supplierId, now, evaluation.estimatedRunwayDays, evaluation.healthStatus],
    );
    return saved;
  });

  return mapSupplierRow(updated, now, gatewayCtx);
}

export async function recordSupplierTopup(pool, {
  supplierId,
  operatorUserId,
  currency = 'CNY',
  sessionKey,
  origin = '',
  routerAdminConfig = {},
  apiRouterAdminConfig = {},
  envMailConfig = {},
  sendMailTransport = null,
  fetchImpl = fetch,
  input = {},
  liveDeltaQuota = 0,
  now = new Date(),
}) {
  if (!isUuid(supplierId)) throw new BillingError('invalid_supplier_id', 400);
  const actionType = String(input.actionType || 'topup');
  if (!['topup', 'pack_purchase', 'calibrate'].includes(actionType)) {
    throw new BillingError('invalid_topup_action_type', 400);
  }
  const preserveLiveBalance = Boolean(input.preserveLiveBalance);
  const rawAdded = input.addedQuota === '' || input.addedQuota == null
    ? (preserveLiveBalance ? Math.max(0, toNum(liveDeltaQuota, 0)) : NaN)
    : toNum(input.addedQuota, NaN);
  const addedQuota = rawAdded;
  if (
    !Number.isFinite(addedQuota)
    || (!preserveLiveBalance && actionType !== 'calibrate' && addedQuota <= 0)
    || ((preserveLiveBalance || actionType === 'calibrate') && addedQuota < 0)
  ) {
    throw new BillingError('invalid_topup_quota', 400);
  }
  const paidAmountMinor = Math.max(0, Math.round(toNum(input.paidAmountMinor, 0)));
  const paidCurrency = String(input.paidCurrency || currency).trim() || currency;
  const invoiceStatus = input.invoiceStatus || (paidAmountMinor > 0 ? 'pending' : 'na');
  if (!['pending', 'received', 'na'].includes(invoiceStatus)) {
    throw new BillingError('invalid_invoice_status', 400);
  }

  let newExpiresAt = null;
  if (input.newExpiresAt) {
    newExpiresAt = new Date(input.newExpiresAt);
    if (Number.isNaN(newExpiresAt.getTime())) throw new BillingError('invalid_expires_at', 400);
  }
  if (preserveLiveBalance && paidAmountMinor <= 0 && !String(input.externalRef ?? '').trim() && !newExpiresAt) {
    throw new BillingError('invalid_topup_paid_amount', 400);
  }

  const txResult = await transaction(pool, async (db) => {
    const { rows: [supplier] } = await db.query(
      'SELECT * FROM supplier_accounts WHERE id = $1 FOR UPDATE',
      [supplierId],
    );
    if (!supplier) throw new BillingError('supplier_not_found', 404);

    const baseBefore = supplier.latest_balance == null ? toNum(supplier.anchor_balance, 0) : toNum(supplier.latest_balance, 0);
    const balanceAfter = preserveLiveBalance
      ? round4(baseBefore)
      : actionType === 'calibrate'
        ? round4(addedQuota)
        : round4(baseBefore + addedQuota);
    const effectiveLatestBalance = preserveLiveBalance && supplier.latest_balance == null
      ? null
      : balanceAfter;
    const effectiveExpiresAt = newExpiresAt || supplier.expires_at;

    const evaluation = evaluateSupplierHealth({
      enabled: Boolean(supplier.enabled),
      riskLevel: supplier.risk_level,
      quotaKind: supplier.quota_kind,
      unit: supplier.unit,
      latestBalance: effectiveLatestBalance,
      burn24h: toNum(supplier.burn_24h, 0),
      burn7dAvg: toNum(supplier.burn_7d_avg, 0),
      warnThreshold: toNum(supplier.warn_threshold, 0),
      criticalThreshold: toNum(supplier.critical_threshold, 0),
      warnRunwayDays: Number(supplier.warn_runway_days ?? 5),
      criticalRunwayDays: Number(supplier.critical_runway_days ?? 2),
      warnExpiryDays: Number(supplier.warn_expiry_days ?? 7),
      expiresAt: effectiveExpiresAt,
      channels: Array.isArray(supplier.channels_snapshot_json) ? supplier.channels_snapshot_json : [],
      consecutiveSyncFailures: 0,
      lastSyncError: null,
      now,
    });

    let updatedSupplier = supplier;
    if (!preserveLiveBalance || supplier.latest_balance != null) {
      ({ rows: [updatedSupplier] } = await db.query(
        `UPDATE supplier_accounts SET
           anchor_balance = $2,
           anchor_at = $3,
           latest_balance = $2,
           expires_at = $4,
           estimated_runway_days = $5,
           health_status = $6,
           consecutive_sync_failures = 0,
           last_sync_error = NULL,
           last_synced_at = COALESCE(last_synced_at, $3),
           updated_at = $3
         WHERE id = $1
         RETURNING *`,
        [
          supplierId,
          balanceAfter,
          now,
          effectiveExpiresAt,
          evaluation.estimatedRunwayDays,
          evaluation.healthStatus,
        ],
      ));
    }

    const recordId = randomUUID();
    const { rows: [record] } = await db.query(
      `INSERT INTO supplier_topup_records (
        id, supplier_id, action_type, paid_amount_minor, paid_currency,
        added_quota, balance_after, new_expires_at, payment_method,
        external_ref, invoice_status, note, created_by, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8, $9,
        $10, $11, $12, $13, $14, $14
      ) RETURNING *`,
      [
        recordId,
        supplierId,
        actionType,
        paidAmountMinor,
        paidCurrency,
        round4(addedQuota),
        balanceAfter,
        newExpiresAt,
        String(input.paymentMethod ?? '').trim(),
        String(input.externalRef ?? '').trim(),
        invoiceStatus,
        String(input.note ?? '').trim(),
        operatorUserId || null,
        now,
      ],
    );

    if (effectiveLatestBalance !== null && !preserveLiveBalance) {
      await db.query(
        `INSERT INTO supplier_balance_snapshots (supplier_id, balance, burn_24h, health_status, sampled_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [supplierId, balanceAfter, toNum(supplier.burn_24h, 0), evaluation.healthStatus, now],
      );
    }

    return { updatedSupplier, record, evaluation };
  });

  const mappedSupplier = mapSupplierRow(txResult.updatedSupplier, now, { routerAdminConfig, apiRouterAdminConfig });
  const alertSettingsRow = await readAlertSettingsRow(pool);
  const decryptedMailSecret = alertSettingsRow.encrypted_driver_secret && sessionKey
    ? unsealSupplierSecret(sessionKey, alertSettingsRow.encrypted_driver_secret)
    : null;

  await processAlertTransitionForSupplier(pool, {
    supplierRow: txResult.updatedSupplier,
    mappedSupplier,
    alertReason: txResult.evaluation.alertReason,
    alertSettingsRow,
    decryptedMailSecret,
    origin,
    envMailConfig,
    sendMailTransport,
    fetchImpl,
    now,
  });

  return {
    supplier: mappedSupplier,
    topup: mapTopupRow(txResult.record, txResult.updatedSupplier),
  };
}

function mapTopupRow(r, s = {}) {
  return {
    id: r.id,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name || s.name || '',
    category: r.supplier_category || s.category || 'llm',
    subtype: r.supplier_subtype || s.subtype || 'llm_model',
    unit: r.supplier_unit || s.unit || 'CNY',
    actionType: r.action_type,
    paidAmountMinor: Number(r.paid_amount_minor ?? 0),
    paidCurrency: r.paid_currency,
    addedQuota: toNum(r.added_quota, 0),
    balanceAfter: toNum(r.balance_after, 0),
    newExpiresAt: r.new_expires_at ? new Date(r.new_expires_at).toISOString() : null,
    paymentMethod: r.payment_method || '',
    externalRef: r.external_ref || '',
    invoiceStatus: r.invoice_status,
    note: r.note || '',
    operatorName: r.operator_name || null,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function buildSupplierTopupWhere({
  category = '',
  supplierId = '',
  invoiceStatus = '',
  actionType = '',
} = {}) {
  const clauses = [];
  const params = [];
  if (category && VALID_CATEGORIES.has(category)) {
    params.push(category);
    clauses.push(`s.category = $${params.length}`);
  }
  if (supplierId && isUuid(supplierId)) {
    params.push(supplierId);
    clauses.push(`t.supplier_id = $${params.length}`);
  }
  if (invoiceStatus && ['pending', 'received', 'na'].includes(invoiceStatus)) {
    params.push(invoiceStatus);
    clauses.push(`t.invoice_status = $${params.length}`);
  }
  if (actionType && ['topup', 'pack_purchase', 'calibrate'].includes(actionType)) {
    params.push(actionType);
    clauses.push(`t.action_type = $${params.length}`);
  }
  return {
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

export async function readSupplierTopupsPage(pool, {
  category = '',
  supplierId = '',
  invoiceStatus = '',
  actionType = '',
  page = 1,
  pageSize,
  limit,
} = {}) {
  const { whereSql, params: filterParams } = buildSupplierTopupWhere({
    category,
    supplierId,
    invoiceStatus,
    actionType,
  });
  const effectiveSize = pageSize ?? limit ?? 50;
  const safePageSize = Math.min(200, Math.max(1, Math.trunc(Number(effectiveSize) || 50)));
  const safePage = Math.max(1, Math.trunc(Number(page) || 1));

  const { rows: [aggRow] } = await pool.query(
    `SELECT
       COUNT(*)::int AS total_count,
       COALESCE(SUM(t.paid_amount_minor), 0)::bigint AS total_paid_minor,
       COUNT(*) FILTER (WHERE t.invoice_status = 'pending')::int AS pending_invoice_count
     FROM supplier_topup_records t
     JOIN supplier_accounts s ON s.id = t.supplier_id
     ${whereSql}`,
    filterParams,
  );
  const total = Number(aggRow?.total_count ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const clampedPage = Math.min(safePage, totalPages);
  const offset = (clampedPage - 1) * safePageSize;

  const listParams = [...filterParams, safePageSize, offset];
  const { rows } = await pool.query(
    `SELECT
       t.*,
       s.name AS supplier_name,
       s.category AS supplier_category,
       s.subtype AS supplier_subtype,
       s.unit AS supplier_unit,
       COALESCE(NULLIF(u.name, ''), u.email) AS operator_name
     FROM supplier_topup_records t
     JOIN supplier_accounts s ON s.id = t.supplier_id
     LEFT JOIN users u ON u.id = t.created_by
     ${whereSql}
     ORDER BY t.created_at DESC, t.id DESC
     LIMIT $${filterParams.length + 1} OFFSET $${filterParams.length + 2}`,
    listParams,
  );

  return {
    topups: rows.map((r) => mapTopupRow(r)),
    total,
    page: clampedPage,
    pageSize: safePageSize,
    totalPages,
    hasNext: clampedPage < totalPages,
    summary: {
      filteredPaidMinor: String(aggRow?.total_paid_minor ?? '0'),
      pendingInvoiceCount: Number(aggRow?.pending_invoice_count ?? 0),
    },
  };
}

export async function listSupplierTopups(pool, options = {}) {
  const pageData = await readSupplierTopupsPage(pool, options);
  return pageData.topups;
}

export async function updateSupplierTopupInvoice(pool, {
  topupId,
  invoiceStatus,
  externalRef,
}) {
  if (!isUuid(topupId)) throw new BillingError('invalid_topup_id', 400);
  if (!['pending', 'received', 'na'].includes(invoiceStatus)) {
    throw new BillingError('invalid_invoice_status', 400);
  }
  const { rows: [updated] } = await pool.query(
    `UPDATE supplier_topup_records t SET
       invoice_status = $2,
       external_ref = COALESCE($3, t.external_ref),
       updated_at = statement_timestamp()
     FROM supplier_accounts s
     WHERE t.id = $1 AND s.id = t.supplier_id
     RETURNING t.*, s.name AS supplier_name, s.category AS supplier_category, s.subtype AS supplier_subtype, s.unit AS supplier_unit`,
    [topupId, invoiceStatus, externalRef !== undefined ? String(externalRef).trim() : null],
  );
  if (!updated) throw new BillingError('topup_not_found', 404);
  return mapTopupRow(updated);
}

export async function listSupplierSnapshots(pool, supplierId, { days = 14 } = {}) {
  if (!isUuid(supplierId)) throw new BillingError('invalid_supplier_id', 400);
  const safeDays = Math.min(90, Math.max(1, Math.trunc(Number(days) || 14)));
  const since = new Date(Date.now() - safeDays * 86_400_000);
  const { rows } = await pool.query(
    `SELECT balance, burn_24h, health_status, sampled_at
     FROM supplier_balance_snapshots
     WHERE supplier_id = $1 AND sampled_at >= $2
     ORDER BY sampled_at ASC`,
    [supplierId, since],
  );
  return rows.map((r) => ({
    balance: toNum(r.balance, 0),
    burn24h: toNum(r.burn_24h, 0),
    healthStatus: r.health_status,
    sampledAt: new Date(r.sampled_at).toISOString(),
  }));
}

function buildSupplierAlertsWhere({
  category = '',
  supplierId = '',
  level = '',
  status = '',
} = {}) {
  const clauses = [];
  const params = [];
  if (category && VALID_CATEGORIES.has(category)) {
    params.push(category);
    clauses.push(`e.category = $${params.length}`);
  }
  if (supplierId && isUuid(supplierId)) {
    params.push(supplierId);
    clauses.push(`e.supplier_id = $${params.length}`);
  }
  if (level && ['critical', 'warning', 'sync_error', 'recovered'].includes(level)) {
    params.push(level);
    clauses.push(`e.level = $${params.length}`);
  }
  if (status && ['active', 'acked', 'resolved'].includes(status)) {
    params.push(status);
    clauses.push(`e.status = $${params.length}`);
  }
  return {
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

function mapAlertEventRow(e) {
  return {
    id: e.id,
    supplierId: e.supplier_id,
    supplierName: e.supplier_name,
    category: e.category,
    subtype: e.subtype,
    level: e.level,
    subject: e.subject,
    reason: e.reason,
    status: e.status,
    ackedAt: e.acked_at ? new Date(e.acked_at).toISOString() : null,
    notificationCount: Number(e.notification_count ?? 0),
    lastNotifiedAt: e.last_notified_at ? new Date(e.last_notified_at).toISOString() : null,
    deliveryStatus: e.delivery_status,
    deliveryDetail: e.delivery_detail || '',
    createdAt: new Date(e.created_at).toISOString(),
    resolvedAt: e.resolved_at ? new Date(e.resolved_at).toISOString() : null,
  };
}

export async function readSupplierAlertEventsPage(pool, {
  category = '',
  supplierId = '',
  level = '',
  status = '',
  page = 1,
  pageSize,
  limit,
} = {}) {
  const { whereSql, params: filterParams } = buildSupplierAlertsWhere({
    category,
    supplierId,
    level,
    status,
  });
  const effectiveSize = pageSize ?? limit ?? 50;
  const safePageSize = Math.min(200, Math.max(1, Math.trunc(Number(effectiveSize) || 50)));
  const safePage = Math.max(1, Math.trunc(Number(page) || 1));

  const { rows: [aggRow] } = await pool.query(
    `SELECT
       COUNT(*)::int AS total_count,
       COUNT(*) FILTER (WHERE e.status = 'active')::int AS active_count,
       COUNT(*) FILTER (WHERE e.status = 'active' AND e.level = 'critical')::int AS critical_active_count
     FROM supplier_alert_events e
     JOIN supplier_accounts s ON s.id = e.supplier_id
     ${whereSql}`,
    filterParams,
  );
  const total = Number(aggRow?.total_count ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const clampedPage = Math.min(safePage, totalPages);
  const offset = (clampedPage - 1) * safePageSize;

  const listParams = [...filterParams, safePageSize, offset];
  const { rows } = await pool.query(
    `SELECT
       e.*,
       s.name AS supplier_name
     FROM supplier_alert_events e
     JOIN supplier_accounts s ON s.id = e.supplier_id
     ${whereSql}
     ORDER BY e.created_at DESC, e.id DESC
     LIMIT $${filterParams.length + 1} OFFSET $${filterParams.length + 2}`,
    listParams,
  );

  return {
    events: rows.map((e) => mapAlertEventRow(e)),
    total,
    page: clampedPage,
    pageSize: safePageSize,
    totalPages,
    hasNext: clampedPage < totalPages,
    summary: {
      activeCount: Number(aggRow?.active_count ?? 0),
      criticalActiveCount: Number(aggRow?.critical_active_count ?? 0),
    },
  };
}

export async function listSupplierAlertEvents(pool, options = {}) {
  const pageData = await readSupplierAlertEventsPage(pool, options);
  return pageData.events;
}

export async function ackSupplierAlertEvent(pool, { eventId, operatorUserId, now = new Date() }) {
  if (!isUuid(eventId)) throw new BillingError('invalid_alert_event_id', 400);
  const { rows: [row] } = await pool.query(
    `UPDATE supplier_alert_events
     SET status = 'acked', acked_at = $2, acked_by = $3
     WHERE id = $1 AND status = 'active'
     RETURNING id, status, acked_at`,
    [eventId, now, operatorUserId || null],
  );
  if (!row) throw new BillingError('alert_event_not_active', 409);
  return {
    id: row.id,
    status: row.status,
    ackedAt: new Date(row.acked_at).toISOString(),
  };
}

function formatDayKey(date, region = 'cn') {
  const offsetMs = region === 'cn' ? 8 * 3_600_000 : 0;
  return new Date(date.getTime() + offsetMs).toISOString().slice(0, 10);
}

function niceCeilReplenishAmount(rawGap) {
  if (!Number.isFinite(rawGap) || rawGap <= 0) return 0;
  if (rawGap >= 10_000) return Math.ceil(rawGap / 1_000) * 1_000;
  if (rawGap >= 1_000) return Math.ceil(rawGap / 100) * 100;
  if (rawGap >= 200) return Math.ceil(rawGap / 50) * 50;
  return Math.ceil(rawGap / 10) * 10;
}

export function projectSupplierReplenishment(supplierBaseline, {
  growthMultiplier = 1.0,
  leadTimeDays = 3,
  targetBufferDays = 30,
  burnBasis = 'peak',
  horizonDays = 14,
  now = new Date(),
} = {}) {
  const mult = Math.min(5, Math.max(0.1, toNum(growthMultiplier, 1)));
  const leadDays = Math.min(30, Math.max(0, toNum(leadTimeDays, 3)));
  const bufferDays = Math.min(180, Math.max(3, toNum(targetBufferDays, 30)));
  const hDays = Math.min(30, Math.max(7, Math.trunc(toNum(horizonDays, 14))));

  const latestBalance = supplierBaseline.latestBalance == null ? null : toNum(supplierBaseline.latestBalance, null);
  const daysToExpiry = supplierBaseline.daysToExpiry == null ? null : toNum(supplierBaseline.daysToExpiry, null);
  const burn24h = toNum(supplierBaseline.burn24h, 0);
  const burn7dAvg = toNum(supplierBaseline.burn7dAvg, 0);
  const rawBaseBurn = burnBasis === 'avg7d'
    ? (burn7dAvg > 0 ? burn7dAvg : burn24h)
    : Math.max(burn24h, burn7dAvg);
  const projectedDailyBurn = round4(rawBaseBurn * mult);

  const warnThreshold = toNum(supplierBaseline.warnThreshold, 0);
  const criticalThreshold = toNum(supplierBaseline.criticalThreshold, 0);
  const warnRunwayDays = toNum(supplierBaseline.warnRunwayDays, 5);
  const criticalRunwayDays = toNum(supplierBaseline.criticalRunwayDays, 2);
  const warnExpiryDays = toNum(supplierBaseline.warnExpiryDays, 7);
  const unitCostCurrency = toNum(supplierBaseline.unitCostCurrency, 0);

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

  const isCyclicPct = supplierBaseline.unit === '%' || supplierBaseline.collectorType === 'aistudio_daily_quota';
  let daysToWarn = null;
  let daysToCritical = null;
  let daysToExhaustion = null;

  if (latestBalance !== null && !isCyclicPct) {
    if (latestBalance <= criticalThreshold) {
      daysToCritical = 0;
      daysToWarn = 0;
      daysToExhaustion = projectedDailyBurn > 0.0001 ? round2(Math.max(0, latestBalance / projectedDailyBurn)) : null;
    } else if (projectedDailyBurn > 0.0001) {
      const critFloor = Math.max(criticalThreshold, projectedDailyBurn * criticalRunwayDays);
      const warnFloor = Math.max(warnThreshold, projectedDailyBurn * warnRunwayDays);
      daysToCritical = round2(Math.max(0, (latestBalance - critFloor) / projectedDailyBurn));
      daysToWarn = latestBalance <= warnThreshold
        ? 0
        : round2(Math.max(0, (latestBalance - warnFloor) / projectedDailyBurn));
      daysToExhaustion = round2(Math.max(0, latestBalance / projectedDailyBurn));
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
    const expCrit = round2(Math.max(0, daysToExpiry - criticalRunwayDays));
    const expWarn = round2(Math.max(0, daysToExpiry - warnExpiryDays));
    const expZero = round2(Math.max(0, daysToExpiry));
    daysToCritical = daysToCritical === null ? expCrit : Math.min(daysToCritical, expCrit);
    daysToWarn = daysToWarn === null ? expWarn : Math.min(daysToWarn, expWarn);
    daysToExhaustion = daysToExhaustion === null ? expZero : Math.min(daysToExhaustion, expZero);
  }

  const recommendedOrderInDays = daysToCritical === null
    ? null
    : round2(Math.max(0, daysToCritical - leadDays));
  const recommendedOrderDate = recommendedOrderInDays === null || recommendedOrderInDays > 365
    ? null
    : new Date(now.getTime() + recommendedOrderInDays * 86_400_000).toISOString().slice(0, 10);

  let urgency = 'ample';
  if (
    (daysToCritical !== null && daysToCritical <= leadDays)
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
      criticalThreshold + projectedDailyBurn * bufferDays,
    );
    recommendedTopupQuota = niceCeilReplenishAmount(Math.max(0, targetSafeStock - latestBalance));
    burnOnlyGapQuota = projectedDailyBurn > 0.0001
      ? niceCeilReplenishAmount(Math.max(0, projectedDailyBurn * bufferDays - latestBalance))
      : 0;
  }
  const recommendedTopupCashCurrency = round2(recommendedTopupQuota * unitCostCurrency);
  const burnOnlyGapCashCurrency = round2(burnOnlyGapQuota * unitCostCurrency);

  const isDailyReset = supplierBaseline.collectorType === 'aistudio_daily_quota';
  const dailyCap = isDailyReset
    ? Math.max(1, toNum(supplierBaseline.dailyLimit ?? supplierBaseline.collectorConfig?.dailyLimit, 20000))
    : null;

  const forecastPoints = [];
  if (latestBalance !== null) {
    for (let d = 1; d <= hDays; d++) {
      const pointDate = new Date(now.getTime() + d * 86_400_000).toISOString().slice(0, 10);
      if (isDailyReset && dailyCap !== null) {
        forecastPoints.push({
          dayOffset: d,
          date: pointDate,
          expectedBalance: round2(Math.max(0, dailyCap - projectedDailyBurn)),
          optimisticBalance: round2(Math.max(0, dailyCap - projectedDailyBurn * 0.8)),
          conservativeBalance: round2(Math.max(0, dailyCap - projectedDailyBurn * 1.25)),
        });
      } else if (supplierBaseline.unit === '%') {
        forecastPoints.push({
          dayOffset: d,
          date: pointDate,
          expectedBalance: round2(latestBalance),
          optimisticBalance: round2(Math.min(100, latestBalance)),
          conservativeBalance: round2(Math.max(0, latestBalance)),
        });
      } else {
        forecastPoints.push({
          dayOffset: d,
          date: pointDate,
          expectedBalance: round2(Math.max(0, latestBalance - projectedDailyBurn * d)),
          optimisticBalance: round2(Math.max(0, latestBalance - projectedDailyBurn * 0.8 * d)),
          conservativeBalance: round2(Math.max(0, latestBalance - projectedDailyBurn * 1.25 * d)),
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
    dailyCapacityUsagePct: isDailyReset && dailyCap ? round2((projectedDailyBurn / dailyCap) * 100) : null,
    forecastPoints,
  };
}

function inferUnmatchedHoldCategory(routeId, snap = {}) {
  const rid = String(routeId || '').toLowerCase();
  if (
    snap.gateway === 'apirouter'
    || rid.startsWith('apir:')
    || rid.startsWith('shibo:')
    || rid.startsWith('mcp:')
    || rid.startsWith('api:')
  ) {
    return 'api_mcp';
  }
  return 'llm';
}

export async function readSupplyDemandForecast(pool, {
  region = 'cn',
  currency = 'CNY',
  days = 14,
  fxRates = null,
  routerAdminConfig = {},
  apiRouterAdminConfig = {},
  now = new Date(),
} = {}) {
  await ensureDefaultSuppliersSeeded(pool, { region });
  const gatewayCtx = { routerAdminConfig, apiRouterAdminConfig };
  const safeDays = Math.min(30, Math.max(7, Math.trunc(toNum(days, 14))));
  const usdToCny = toNum(fxRates?.USD, 7.2);

  const dayKeys = [];
  for (let i = safeDays - 1; i >= 0; i--) {
    dayKeys.push(formatDayKey(new Date(now.getTime() - i * 86_400_000), region));
  }
  const dayIndexByKey = new Map(dayKeys.map((k, idx) => [k, idx]));
  const sinceDate = new Date(now.getTime() - safeDays * 86_400_000);
  const sevenDaysAgoMs = now.getTime() - 7 * 86_400_000;
  const oneDayAgoMs = now.getTime() - 86_400_000;

  const [
    suppliersRes,
    holdsRes,
    batchesRes,
    walletsRes,
    snapshotsRes,
    topupsRes,
  ] = await Promise.all([
    pool.query('SELECT * FROM supplier_accounts WHERE enabled = true ORDER BY created_at ASC'),
    pool.query(
      `SELECT
         h.app_id,
         COALESCE(NULLIF(a.name, ''), h.app_id::text) AS app_name,
         h.status,
         h.authorized_units,
         h.settled_units,
         h.pricing_snapshot,
         h.official_amount_json,
         h.base_amount_json,
         h.actual_usage_json,
         h.created_at,
         h.settled_at
       FROM credit_holds h
       LEFT JOIN apps a ON a.id = h.app_id
       WHERE (h.status = 'settled' AND h.settled_at >= $1)
          OR h.status IN ('reserved', 'dispatching', 'in_flight', 'reconciling')`,
      [sinceDate],
    ),
    pool.query(
      `SELECT
         COALESCE(SUM(available_units), 0) AS available_units,
         COALESCE(SUM(held_units), 0) AS held_units,
         COUNT(*) AS active_batch_count
       FROM credit_batches
       WHERE (available_units > 0 OR held_units > 0)
         AND NOT frozen_for_new_holds
         AND expires_at > $1`,
      [now],
    ),
    pool.query(
      `SELECT COALESCE(SUM(available_minor), 0) AS wallet_available_minor
       FROM wallet_accounts
       WHERE region = $1`,
      [region],
    ),
    pool.query(
      `SELECT supplier_id, balance, burn_24h, sampled_at
       FROM supplier_balance_snapshots
       WHERE sampled_at >= $1
       ORDER BY sampled_at ASC`,
      [sinceDate],
    ),
    pool.query(
      `SELECT supplier_id, action_type, paid_amount_minor, paid_currency, added_quota, balance_after, created_at
       FROM supplier_topup_records
       WHERE created_at >= $1
       ORDER BY created_at ASC`,
      [sinceDate],
    ),
  ]);

  const supplierRows = suppliersRes.rows;
  const mappedSuppliers = supplierRows.map((r) => mapSupplierRow(r, now, gatewayCtx));

  const supplierUnitCost = new Map();
  for (const row of supplierRows) {
    const cfg = row.collector_config_json ?? {};
    let unitCost = toNum(cfg.unitCostCurrencyDecimal, 0);
    if (unitCost <= 0 && row.unit === currency) unitCost = 1;
    else if (unitCost <= 0 && row.unit === 'USD' && currency === 'CNY') unitCost = usdToCny;
    else if (unitCost <= 0 && row.unit === 'CNY' && currency === 'USD') unitCost = 1 / usdToCny;
    supplierUnitCost.set(row.id, unitCost);
  }

  const makeEmptyBucket = () => ({
    frontendCredits: 0,
    frontendRetailCurrency: 0,
    upstreamCostCurrency: 0,
    requestCount: 0,
    cashSupplyBalance: null,
    equivalentSupplyBalance: null,
    topupCurrency: 0,
  });

  const dailySeries = dayKeys.map((date) => ({
    date,
    all: makeEmptyBucket(),
    llm: makeEmptyBucket(),
    apiMcp: makeEmptyBucket(),
  }));

  const supplierDailyHistoryMap = new Map();
  for (const row of supplierRows) {
    supplierDailyHistoryMap.set(
      row.id,
      dayKeys.map((date) => ({
        date,
        balance: null,
        burn: 0,
        costCurrency: 0,
        topupAdded: 0,
        frontendCredits: 0,
      })),
    );
  }

  let inFlightHoldCount = 0;
  let inFlightAuthorizedCredits = 0;
  let inFlightRetailCurrency = 0;

  let settledCredits24h = 0;
  let settledCredits7d = 0;
  let settledCredits14d = 0;
  let retailCurrency24h = 0;
  let retailCurrency7d = 0;
  let retailCurrency14d = 0;
  let upstreamCostCurrency24h = 0;
  let upstreamCostCurrency7d = 0;
  let upstreamCostCurrency14d = 0;

  const appDriverMap = new Map();

  for (const h of holdsRes.rows) {
    const snap = h.pricing_snapshot ?? {};
    const creditsPerCurrency = toNum(snap.creditsPerCurrency, 100) || 100;

    if (h.status !== 'settled') {
      const authCredits = Number(BigInt(h.authorized_units ?? 0)) / 1_000_000;
      inFlightHoldCount += 1;
      inFlightAuthorizedCredits += authCredits;
      inFlightRetailCurrency += authCredits / creditsPerCurrency;
      continue;
    }

    const settledAt = new Date(h.settled_at);
    const settledMs = settledAt.getTime();
    const settledCredits = Number(BigInt(h.settled_units ?? 0)) / 1_000_000;
    const retailVal = settledCredits / creditsPerCurrency;

    const usage = h.actual_usage_json ?? {};
    const official = h.official_amount_json ?? {};
    const base = h.base_amount_json ?? {};
    const routeId = usage.routeId || snap.routeId || '';
    const modelId = usage.modelId || snap.modelId || '';
    const qty = toNum(usage.qty ?? official.actualQty ?? 1, 1);

    let officialCost = toNum(official.amount ?? base.amount, null);
    if (officialCost === null && official.rateDecimal != null) {
      officialCost = qty * toNum(official.rateDecimal, 0);
    }
    if (officialCost === null && snap.baseAmountDecimal != null) {
      officialCost = qty * toNum(snap.baseAmountDecimal, 0);
    }

    const holdProbe = { routeId, modelId, qty, officialCost: officialCost ?? 0 };
    const matchedSupplierRow = supplierRows.find((s) => matchHoldToSupplier(holdProbe, s.collector_config_json ?? {}, s.slug)) ?? null;
    const category = matchedSupplierRow ? matchedSupplierRow.category : inferUnmatchedHoldCategory(routeId, snap);
    const scopeKey = category === 'api_mcp' ? 'apiMcp' : 'llm';

    let costVal = officialCost ?? 0;
    if (matchedSupplierRow) {
      const cfg = matchedSupplierRow.collector_config_json ?? {};
      const metricIsQty = matchedSupplierRow.quota_kind === 'unit_pack' || cfg.deductionMetric === 'usage_qty';
      const uCost = supplierUnitCost.get(matchedSupplierRow.id) ?? 0;
      if (costVal <= 0 && metricIsQty && uCost > 0) {
        costVal = qty * uCost;
      } else if (matchedSupplierRow.unit === 'USD' && currency === 'CNY') {
        costVal *= usdToCny;
      }
    }

    settledCredits14d += settledCredits;
    retailCurrency14d += retailVal;
    upstreamCostCurrency14d += costVal;

    if (settledMs >= sevenDaysAgoMs) {
      settledCredits7d += settledCredits;
      retailCurrency7d += retailVal;
      upstreamCostCurrency7d += costVal;

      const appId = String(h.app_id || 'unknown');
      const appName = String(h.app_name || appId);
      const prevApp = appDriverMap.get(appId) ?? {
        appId,
        appName,
        requestCount7d: 0,
        settledCredits24h: 0,
        settledCredits7d: 0,
        retailCurrency7d: 0,
        upstreamCostCurrency7d: 0,
        llmCredits7d: 0,
        apiMcpCredits7d: 0,
      };
      prevApp.requestCount7d += 1;
      prevApp.settledCredits7d += settledCredits;
      prevApp.retailCurrency7d += retailVal;
      prevApp.upstreamCostCurrency7d += costVal;
      if (category === 'api_mcp') prevApp.apiMcpCredits7d += settledCredits;
      else prevApp.llmCredits7d += settledCredits;
      if (settledMs >= oneDayAgoMs) {
        prevApp.settledCredits24h += settledCredits;
      }
      appDriverMap.set(appId, prevApp);
    }
    if (settledMs >= oneDayAgoMs) {
      settledCredits24h += settledCredits;
      retailCurrency24h += retailVal;
      upstreamCostCurrency24h += costVal;
    }

    const dKey = formatDayKey(settledAt, region);
    const dIdx = dayIndexByKey.get(dKey);
    if (dIdx !== undefined) {
      for (const bucket of [dailySeries[dIdx].all, dailySeries[dIdx][scopeKey]]) {
        bucket.frontendCredits += settledCredits;
        bucket.frontendRetailCurrency += retailVal;
        bucket.upstreamCostCurrency += costVal;
        bucket.requestCount += 1;
      }
      if (matchedSupplierRow) {
        const cfg = matchedSupplierRow.collector_config_json ?? {};
        const metricIsQty = matchedSupplierRow.quota_kind === 'unit_pack' || cfg.deductionMetric === 'usage_qty';
        const supDay = supplierDailyHistoryMap.get(matchedSupplierRow.id)[dIdx];
        supDay.burn += metricIsQty ? qty : (officialCost ?? costVal);
        supDay.costCurrency += costVal;
        supDay.frontendCredits += settledCredits;
      }
    }
  }

  // Record topups per day & per supplier
  for (const t of topupsRes.rows) {
    const sup = supplierRows.find((s) => s.id === t.supplier_id);
    if (!sup) continue;
    const dKey = formatDayKey(new Date(t.created_at), region);
    const dIdx = dayIndexByKey.get(dKey);
    if (dIdx === undefined) continue;

    let paidCurrencyVal = toNum(t.paid_amount_minor, 0) / 100;
    if (t.paid_currency === 'USD' && currency === 'CNY') paidCurrencyVal *= usdToCny;
    const scopeKey = sup.category === 'api_mcp' ? 'apiMcp' : 'llm';

    if (t.action_type !== 'calibrate') {
      dailySeries[dIdx].all.topupCurrency += paidCurrencyVal;
      dailySeries[dIdx][scopeKey].topupCurrency += paidCurrencyVal;
      const supDay = supplierDailyHistoryMap.get(sup.id)?.[dIdx];
      if (supDay) supDay.topupAdded += toNum(t.added_quota, 0);
    }
  }

  // Build end-of-day balance trajectory for each calibrated supplier
  const snapsBySupplier = new Map();
  for (const snap of snapshotsRes.rows) {
    const arr = snapsBySupplier.get(snap.supplier_id) ?? [];
    arr.push(snap);
    snapsBySupplier.set(snap.supplier_id, arr);
  }

  for (const row of supplierRows) {
    if (row.latest_balance == null) continue;
    const currentBal = toNum(row.latest_balance, 0);
    const supHistory = supplierDailyHistoryMap.get(row.id);
    const snaps = snapsBySupplier.get(row.id) ?? [];

    for (const snap of snaps) {
      const dKey = formatDayKey(new Date(snap.sampled_at), region);
      const dIdx = dayIndexByKey.get(dKey);
      if (dIdx !== undefined) {
        supHistory[dIdx].balance = toNum(snap.balance, 0);
      }
    }
    supHistory[safeDays - 1].balance = currentBal;

    // Forward-fill gaps after first known snapshot
    let firstKnownIdx = supHistory.findIndex((p) => p.balance !== null);
    if (firstKnownIdx === -1) firstKnownIdx = safeDays - 1;
    const isRowPct = row.unit === '%';
    const isRowDailyReset = row.collector_type === 'aistudio_daily_quota';
    const rowDailyCap = isRowDailyReset ? Math.max(1, toNum(row.collector_config_json?.dailyLimit, 20000)) : null;
    for (let i = firstKnownIdx + 1; i < safeDays; i++) {
      if (supHistory[i].balance === null) {
        supHistory[i].balance = isRowDailyReset
          ? round2(Math.max(0, rowDailyCap - supHistory[i].burn))
          : isRowPct
            ? supHistory[i - 1].balance
            : Math.max(0, supHistory[i - 1].balance + supHistory[i].topupAdded - supHistory[i].burn);
      }
    }
    // Back-reconstruct days prior to first known snapshot using real burn & topup deltas
    for (let i = firstKnownIdx - 1; i >= 0; i--) {
      const nextDay = supHistory[i + 1];
      supHistory[i].balance = isRowDailyReset
        ? round2(Math.max(0, rowDailyCap - supHistory[i].burn))
        : isRowPct
          ? nextDay.balance
          : round2(Math.max(0, nextDay.balance + nextDay.burn - nextDay.topupAdded));
    }
  }

  // Aggregate daily cash & total equivalent PAID backend supply curves across all / llm / apiMcp
  // Free/subscription cyclic auto-reset quotas (e.g. Baidu AI Studio 20k pages/day, Coding Plan %) are non-fungible and must NOT inflate cash/prepaid supply pools.
  for (let i = 0; i < safeDays; i++) {
    for (const row of supplierRows) {
      if (row.latest_balance == null) continue;
      const isCyclicAutoReset = row.collector_type === 'aistudio_daily_quota' || row.unit === '%';
      if (isCyclicAutoReset) continue;
      const supDay = supplierDailyHistoryMap.get(row.id)[i];
      if (supDay.balance === null) continue;
      const uCost = supplierUnitCost.get(row.id) ?? 0;
      const equivVal = supDay.balance * uCost;
      const isCash = row.quota_kind !== 'unit_pack' && (row.unit === currency || row.unit === 'CNY' || row.unit === 'USD');
      const scopeKey = row.category === 'api_mcp' ? 'apiMcp' : 'llm';

      for (const bucket of [dailySeries[i].all, dailySeries[i][scopeKey]]) {
        if (uCost > 0) {
          bucket.equivalentSupplyBalance = (bucket.equivalentSupplyBalance ?? 0) + equivVal;
        }
        if (isCash) {
          bucket.cashSupplyBalance = (bucket.cashSupplyBalance ?? 0) + equivVal;
        }
      }
    }
    for (const scopeKey of ['all', 'llm', 'apiMcp']) {
      const b = dailySeries[i][scopeKey];
      b.frontendCredits = round2(b.frontendCredits);
      b.frontendRetailCurrency = round2(b.frontendRetailCurrency);
      b.upstreamCostCurrency = round2(b.upstreamCostCurrency);
      b.topupCurrency = round2(b.topupCurrency);
      if (b.cashSupplyBalance !== null) b.cashSupplyBalance = round2(b.cashSupplyBalance);
      if (b.equivalentSupplyBalance !== null) b.equivalentSupplyBalance = round2(b.equivalentSupplyBalance);
    }
  }

  // Pending frontend liability (active credit_batches + wallet_accounts)
  const batchRow = batchesRes.rows[0] ?? {};
  const walletRow = walletsRes.rows[0] ?? {};
  const unconsumedCredits = round2(Number(BigInt(batchRow.available_units ?? 0)) / 1_000_000);
  const heldBatchCredits = round2(Number(BigInt(batchRow.held_units ?? 0)) / 1_000_000);
  const unconsumedCreditsRetailCurrency = round2(unconsumedCredits / 100);
  const walletBalanceCurrency = round2(Number(BigInt(walletRow.wallet_available_minor ?? 0)) / 100);
  const totalRetailLiabilityCurrency = round2(unconsumedCreditsRetailCurrency + walletBalanceCurrency);

  const observedCostToRetailRatio = retailCurrency7d > 0.01
    ? round4(Math.min(0.9, Math.max(0.2, upstreamCostCurrency7d / retailCurrency7d)))
    : 0.5;
  const estimatedUpstreamCostNeededCurrency = round2(totalRetailLiabilityCurrency * observedCostToRetailRatio);

  // Build category supply summary & supplier replenishment baselines
  const makeCatSupply = () => ({
    calibratedCount: 0,
    depletableCalibratedCount: 0,
    cyclicCalibratedCount: 0,
    cashSupplyCurrency: 0,
    packEquivalentCurrency: 0,
    totalEquivalentCurrency: 0,
    warnEquivalentCurrency: 0,
    criticalEquivalentCurrency: 0,
    baseDailyCostCurrency: 0,
    avg7dDailyCostCurrency: 0,
    baseDailyRetailCurrency: 0,
    shortestExhaustionDays: null,
    shortestExhaustionSupplierName: null,
    belowStaticCritCount: 0,
    belowStaticWarnCount: 0,
    burnGap30dCurrency: 0,
    burnTrend: null,
  });
  const byCategory = {
    all: makeCatSupply(),
    llm: makeCatSupply(),
    apiMcp: makeCatSupply(),
  };

  const supplierForecasts = mappedSuppliers.map((sup) => {
    const uCost = supplierUnitCost.get(sup.id) ?? 0;
    const isCyclicQuota = sup.collectorType === 'aistudio_daily_quota' || sup.unit === '%';
    const dailyLimit = sup.collectorType === 'aistudio_daily_quota'
      ? Math.max(1, toNum(sup.collectorConfig?.dailyLimit, 20000))
      : null;
    const isCash = !isCyclicQuota && sup.quotaKind !== 'unit_pack' && (sup.unit === currency || sup.unit === 'CNY' || sup.unit === 'USD');
    const scopeKey = sup.category === 'api_mcp' ? 'apiMcp' : 'llm';
    const peakBurn = Math.max(sup.burn24h, sup.burn7dAvg);
    const baseDailyCostCurrency = isCyclicQuota
      ? round2(sup.cost24hCurrency || 0)
      : (sup.cost24hCurrency > 0
        ? Math.max(sup.cost24hCurrency, sup.burn7dAvg * uCost)
        : round2(peakBurn * uCost));
    const avg7dDailyCostCurrency = isCyclicQuota
      ? 0
      : round2((sup.burn7dAvg > 0 ? sup.burn7dAvg : sup.burn24h) * uCost);
    const actualExhaustionDays = !isCyclicQuota && sup.latestBalance !== null && peakBurn > 0.0001
      ? round2(Math.max(0, sup.latestBalance / peakBurn))
      : null;

    if (sup.latestBalance !== null) {
      for (const bucket of [byCategory.all, byCategory[scopeKey]]) {
        bucket.calibratedCount += 1;
        if (isCyclicQuota) {
          bucket.cyclicCalibratedCount += 1;
        } else {
          bucket.depletableCalibratedCount += 1;
          const equiv = sup.latestBalance * uCost;
          const warnEquiv = sup.warnThreshold * uCost;
          const critEquiv = sup.criticalThreshold * uCost;
          if (isCash) bucket.cashSupplyCurrency += equiv;
          else bucket.packEquivalentCurrency += equiv;
          bucket.totalEquivalentCurrency += equiv;
          bucket.warnEquivalentCurrency += warnEquiv;
          bucket.criticalEquivalentCurrency += critEquiv;
          bucket.baseDailyCostCurrency += baseDailyCostCurrency;
          bucket.avg7dDailyCostCurrency += avg7dDailyCostCurrency;
          if (sup.latestBalance <= sup.criticalThreshold) bucket.belowStaticCritCount += 1;
          else if (sup.latestBalance <= sup.warnThreshold) bucket.belowStaticWarnCount += 1;
          if (actualExhaustionDays !== null && (bucket.shortestExhaustionDays === null || actualExhaustionDays < bucket.shortestExhaustionDays)) {
            bucket.shortestExhaustionDays = actualExhaustionDays;
            bucket.shortestExhaustionSupplierName = sup.name;
          }
          if (peakBurn > 0.0001) {
            const gap30 = Math.max(0, peakBurn * 30 - sup.latestBalance) * uCost;
            bucket.burnGap30dCurrency += gap30;
          }
        }
      }
    }

    const dailyHistory = (supplierDailyHistoryMap.get(sup.id) ?? []).map((p) => ({
      date: p.date,
      balance: p.balance === null ? null : round2(p.balance),
      burn: round2(p.burn),
      costCurrency: round2(p.costCurrency),
      topupAdded: round2(p.topupAdded),
      frontendCredits: round2(p.frontendCredits),
    }));

    const baseline = {
      id: sup.id,
      slug: sup.slug,
      name: sup.name,
      category: sup.category,
      subtype: sup.subtype,
      riskLevel: sup.riskLevel,
      quotaKind: sup.quotaKind,
      unit: sup.unit,
      rechargeUrl: sup.rechargeUrl,
      healthStatus: sup.healthStatus,
      collectorType: sup.collectorType,
      isCyclicQuota,
      dailyLimit,
      planSummary: sup.extraQuota?.planSummary || null,
      supportsApiCalibration: sup.supportsApiCalibration,
      autoCalibrateReady: sup.autoCalibrateReady,
      autoCalibrateHint: sup.autoCalibrateHint,
      latestBalance: sup.latestBalance,
      expiresAt: sup.expiresAt,
      daysToExpiry: sup.daysToExpiry,
      burn24h: sup.burn24h,
      burn7dAvg: sup.burn7dAvg,
      baseDailyBurn: round4(peakBurn),
      baseDailyCostCurrency: round2(baseDailyCostCurrency),
      unitCostCurrency: round4(uCost),
      actualExhaustionDays,
      warnThreshold: sup.warnThreshold,
      criticalThreshold: sup.criticalThreshold,
      warnRunwayDays: sup.warnRunwayDays,
      criticalRunwayDays: sup.criticalRunwayDays,
      warnExpiryDays: sup.warnExpiryDays,
      dailyHistory,
    };

    const defaultProjection = projectSupplierReplenishment(baseline, { now });
    return {
      ...baseline,
      defaultProjection,
    };
  });

  // Populate daily retail & burn trend summaries per category
  const prev7Days = dailySeries.slice(0, Math.max(0, safeDays - 7));
  const last7Days = dailySeries.slice(-7);
  for (const scopeKey of ['all', 'llm', 'apiMcp']) {
    const b = byCategory[scopeKey];
    const sumRetail7d = last7Days.reduce((acc, d) => acc + d[scopeKey].frontendRetailCurrency, 0);
    const sumCost7d = last7Days.reduce((acc, d) => acc + d[scopeKey].upstreamCostCurrency, 0);
    const sumCostPrev7d = prev7Days.reduce((acc, d) => acc + d[scopeKey].upstreamCostCurrency, 0);
    const sumRetailPrev7d = prev7Days.reduce((acc, d) => acc + d[scopeKey].frontendRetailCurrency, 0);
    const todayBucket = dailySeries[safeDays - 1]?.[scopeKey];
    const todayRetail = todayBucket?.frontendRetailCurrency ?? 0;
    const todayCost = todayBucket?.upstreamCostCurrency ?? 0;
    const recent7dAvgCost = round2(sumCost7d / Math.max(1, last7Days.length));
    const prev7dAvgCost = prev7Days.length > 0 ? round2(sumCostPrev7d / prev7Days.length) : 0;
    const recent7dAvgRetail = round2(sumRetail7d / Math.max(1, last7Days.length));
    const prev7dAvgRetail = prev7Days.length > 0 ? round2(sumRetailPrev7d / prev7Days.length) : 0;

    let peak14dCost = 0;
    let peak14dDate = null;
    let activeDays14d = 0;
    for (const d of dailySeries) {
      const c = d[scopeKey].upstreamCostCurrency;
      const r = d[scopeKey].frontendRetailCurrency;
      const effectiveVal = Math.max(c, r);
      if (d[scopeKey].requestCount > 0 || effectiveVal > 0) activeDays14d += 1;
      if (c > peak14dCost) {
        peak14dCost = c;
        peak14dDate = d.date;
      }
    }

    b.cashSupplyCurrency = round2(b.cashSupplyCurrency);
    b.packEquivalentCurrency = round2(b.packEquivalentCurrency);
    b.totalEquivalentCurrency = round2(b.totalEquivalentCurrency);
    b.warnEquivalentCurrency = round2(b.warnEquivalentCurrency);
    b.criticalEquivalentCurrency = round2(b.criticalEquivalentCurrency);
    b.baseDailyCostCurrency = round2(b.baseDailyCostCurrency);
    b.avg7dDailyCostCurrency = round2(b.avg7dDailyCostCurrency);
    b.baseDailyRetailCurrency = round2(Math.max(todayRetail, sumRetail7d / 7));
    b.burnGap30dCurrency = round2(b.burnGap30dCurrency);
    b.burnTrend = {
      recent7dAvgCostCurrency: recent7dAvgCost,
      prev7dAvgCostCurrency: prev7dAvgCost,
      todayCostCurrency: round2(todayCost),
      sumCost7dCurrency: round2(sumCost7d),
      sumCostPrev7dCurrency: round2(sumCostPrev7d),
      costTrendPct: prev7dAvgCost > 0.01
        ? round2(((recent7dAvgCost - prev7dAvgCost) / prev7dAvgCost) * 100)
        : null,
      recent7dAvgRetailCurrency: recent7dAvgRetail,
      prev7dAvgRetailCurrency: prev7dAvgRetail,
      todayRetailCurrency: round2(todayRetail),
      peak14dCostCurrency: round2(peak14dCost),
      peak14dDate,
      activeDays14d,
    };
  }

  const urgencyRank = { immediate: 0, soon: 1, watch: 2, ample: 3, unconfigured: 4 };
  supplierForecasts.sort((a, b) => {
    const ua = urgencyRank[a.defaultProjection.urgency] ?? 9;
    const ub = urgencyRank[b.defaultProjection.urgency] ?? 9;
    if (ua !== ub) return ua - ub;
    const da = a.defaultProjection.recommendedOrderInDays ?? 9999;
    const db = b.defaultProjection.recommendedOrderInDays ?? 9999;
    if (da !== db) return da - db;
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  const appDrivers = [...appDriverMap.values()]
    .sort((a, b) => b.settledCredits7d - a.settledCredits7d)
    .map((app) => ({
      appId: app.appId,
      appName: app.appName,
      requestCount7d: app.requestCount7d,
      settledCredits24h: round2(app.settledCredits24h),
      settledCredits7d: round2(app.settledCredits7d),
      retailCurrency7d: round2(app.retailCurrency7d),
      upstreamCostCurrency7d: round2(app.upstreamCostCurrency7d),
      sharePct: settledCredits7d > 0 ? round2((app.settledCredits7d / settledCredits7d) * 100) : 0,
      llmSharePct: app.settledCredits7d > 0 ? round2((app.llmCredits7d / app.settledCredits7d) * 100) : 0,
      apiMcpSharePct: app.settledCredits7d > 0 ? round2((app.apiMcpCredits7d / app.settledCredits7d) * 100) : 0,
    }));

  const liabilityCoveragePct = estimatedUpstreamCostNeededCurrency > 0.01
    ? round2((byCategory.all.totalEquivalentCurrency / estimatedUpstreamCostNeededCurrency) * 100)
    : null;

  return {
    region,
    currency,
    days: safeDays,
    dayKeys,
    generatedAt: now.toISOString(),
    frontendSummary: {
      settledCredits24h: round2(settledCredits24h),
      settledCredits7d: round2(settledCredits7d),
      settledCredits14d: round2(settledCredits14d),
      retailCurrency24h: round2(retailCurrency24h),
      retailCurrency7d: round2(retailCurrency7d),
      retailCurrency14d: round2(retailCurrency14d),
      upstreamCostCurrency24h: round2(upstreamCostCurrency24h),
      upstreamCostCurrency7d: round2(upstreamCostCurrency7d),
      upstreamCostCurrency14d: round2(upstreamCostCurrency14d),
      observedCostToRetailRatio,
      grossMarginPct7d: retailCurrency7d > 0.01
        ? round2(((retailCurrency7d - upstreamCostCurrency7d) / retailCurrency7d) * 100)
        : null,
      inFlight: {
        activeHoldCount: inFlightHoldCount,
        authorizedCredits: round2(inFlightAuthorizedCredits),
        estimatedRetailCurrency: round2(inFlightRetailCurrency),
      },
      pendingLiability: {
        activeBatchCount: Number(batchRow.active_batch_count ?? 0),
        unconsumedCredits,
        heldBatchCredits,
        unconsumedCreditsRetailCurrency,
        walletBalanceCurrency,
        totalRetailLiabilityCurrency,
        estimatedUpstreamCostNeededCurrency,
      },
    },
    backendSupplySummary: {
      totalCashPoolCurrency: byCategory.all.cashSupplyCurrency,
      totalPackEquivalentCurrency: byCategory.all.packEquivalentCurrency,
      totalEquivalentSupplyCurrency: byCategory.all.totalEquivalentCurrency,
      liabilityCoveragePct,
      byCategory,
    },
    dailySeries,
    appDrivers,
    supplierForecasts,
  };
}
