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
  'tencent_billing',
  'deepseek_official',
  'moonshot_official',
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

export function mapSupplierRow(row, now = new Date()) {
  const latestBalance = row.latest_balance == null ? null : toNum(row.latest_balance, null);
  const expiresAt = row.expires_at ? new Date(row.expires_at).toISOString() : null;
  const daysToExpiry = expiresAt
    ? round2((new Date(expiresAt).getTime() - now.getTime()) / 86_400_000)
    : null;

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

  let runway = null;
  if (latestBalance !== null && effectiveDailyBurn > 0.0001) {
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

function matchHoldToSupplier(hold, cfg = {}) {
  const routeId = String(hold.routeId || '').trim();
  const modelId = String(hold.modelId || '').trim();

  if (Array.isArray(cfg.routeIds) && cfg.routeIds.length > 0) {
    if (cfg.routeIds.some((id) => id.toLowerCase() === routeId.toLowerCase())) return true;
  }
  if (Array.isArray(cfg.routePrefixes) && cfg.routePrefixes.length > 0) {
    if (cfg.routePrefixes.some((p) => routeId.toLowerCase().startsWith(p.toLowerCase()))) return true;
  }
  if (Array.isArray(cfg.modelIds) && cfg.modelIds.length > 0) {
    if (cfg.modelIds.some((m) => m.toLowerCase() === modelId.toLowerCase())) return true;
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
    collectorConfig: { exclusiveRoutes: ['text-embedding-v4', 'PaddleOCR-VL-1.6', 'shibo:bid:*'] },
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
    if (now.getTime() - lastSentMs < repeatMinutes * 60_000) {
      return { status: 'cooldown', eventId: topOpen.id };
    }

    // Cooldown expired: send repeat reminder on existing active event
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
         status = 'active',
         notification_count = notification_count + 1,
         last_notified_at = $4,
         delivery_status = $5,
         delivery_detail = $6
       WHERE id = $1`,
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
  allowLoopbackProbes = false,
  sendMailTransport = null,
  fetchImpl = fetch,
  now = new Date(),
} = {}) {
  await ensureDefaultSuppliersSeeded(pool, { region });

  const whereSql = supplierId ? 'WHERE id = $1' : 'WHERE enabled = true';
  const params = supplierId ? [supplierId] : [];
  const { rows: suppliers } = await pool.query(
    `SELECT * FROM supplier_accounts ${whereSql} ORDER BY created_at ASC`,
    params,
  );
  if (suppliers.length === 0) {
    if (supplierId) throw new BillingError('supplier_not_found', 404);
    return { syncedCount: 0, suppliers: [] };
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
  if (apirBaseUrl && apirToken && suppliers.some((s) => s.gateway_scope === 'apirouter' || s.collector_type === 'apirouter_admin')) {
    try {
      apiRouterSnapshot = await fetchApiRouterProvidersSnapshot({
        baseUrl: apirBaseUrl,
        adminToken: apirToken,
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
  const sevenDaysAgoMs = sevenDaysAgo.getTime();

  const alertSettingsRow = await readAlertSettingsRow(pool);
  const decryptedMailSecret = alertSettingsRow.encrypted_driver_secret && sessionKey
    ? unsealSupplierSecret(sessionKey, alertSettingsRow.encrypted_driver_secret)
    : null;

  const usdToCny = toNum(fxRates?.USD, 7.2);
  const updatedSuppliers = [];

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
    let qty24h = 0;
    let qty7d = 0;
    let cost24h = 0;
    let cost7d = 0;
    let deductionSinceAnchor = 0;
    const anchorMs = row.anchor_at ? new Date(row.anchor_at).getTime() : 0;
    const metricIsQty = row.quota_kind === 'unit_pack' || cfg.deductionMetric === 'usage_qty';

    for (const h of settledHolds) {
      if (!matchHoldToSupplier(h, cfg)) continue;
      const t = h.settledAt.getTime();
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
    let nextBalance = row.latest_balance == null ? null : toNum(row.latest_balance, null);
    let nextExtra = { ...(row.extra_quota_json ?? {}) };
    let syncError = null;
    let didQueryRemote = false;

    try {
      switch (row.collector_type) {
        case 'aliyun_bss': {
          if (creds?.accessKeyId && creds?.accessKeySecret) {
            didQueryRemote = true;
            const res = await queryAliyunBssBalance({
              accessKeyId: creds.accessKeyId,
              accessKeySecret: creds.accessKeySecret,
              endpoint: cfg.endpoint || 'https://bssopenapi.aliyuncs.com',
              queryResourcePackages: cfg.queryResourcePackages !== false,
              fetchImpl,
              now,
            });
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
            nextBalance = round4(res.balance);
            nextExtra = { ...nextExtra, ...res.extra, mode: 'official_api' };
          }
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
            nextBalance = round4(res.balance);
            nextExtra = { ...nextExtra, ...res.extra, mode: 'official_api' };
          } else if (matchedLlmChannels.length > 0 && llmSnapshot) {
            const sumUsd = matchedLlmChannels.reduce((acc, ch) => acc + (ch.balanceUsd || 0), 0);
            if (sumUsd > 0 || matchedLlmChannels.some((c) => c.balanceUpdatedTime > 0)) {
              didQueryRemote = true;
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
              fetchImpl,
            });
            nextBalance = round4(res.balance);
            nextExtra = { ...nextExtra, ...res.extra, mode: 'official_api' };
          } else if (matchedLlmChannels.length > 0 && llmSnapshot) {
            const moonChannels = matchedLlmChannels.filter((c) => c.type === 25);
            if (moonChannels.length > 0 && moonChannels.some((c) => c.balanceUpdatedTime > 0)) {
              didQueryRemote = true;
              const sumUsd = moonChannels.reduce((acc, ch) => acc + (ch.balanceUsd || 0), 0);
              nextBalance = round4(sumUsd * (row.unit === 'CNY' ? llmSnapshot.usdExchangeRate : 1));
              nextExtra = { ...nextExtra, mode: 'llmrouter_pat' };
            }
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
            nextBalance = round4(res.balance);
            nextExtra = { ...nextExtra, ...res.extra, mode: 'official_api' };
          } else if (matchedLlmChannels.length > 0 && llmSnapshot) {
            if (matchedLlmChannels.some((c) => c.balanceUpdatedTime > 0)) {
              didQueryRemote = true;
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
              refreshChannelIds: refreshGatewayBalances && Array.isArray(cfg.channelIds) ? cfg.channelIds.map(Number) : [],
              fetchImpl,
            });
          }
          const chs = matchLlmRouterChannels(row, snap);
          if (chs.length > 0 && snap) {
            didQueryRemote = true;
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
              refreshQuotas: refreshGatewayBalances,
              fetchImpl,
            });
          }
          if (snap) {
            didQueryRemote = true;
            const targetProvId = String(cfg.providerId || 'shibo').toLowerCase();
            const provKeys = snap.keys.filter((k) => String(k.providerId || '').toLowerCase() === targetProvId);
            let quotaSum = 0;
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
              }
            }
            if (quotaFound > 0) {
              nextBalance = round4(quotaSum);
              nextExtra = { ...nextExtra, mode: 'apirouter_quota_probe', activeKeys: provKeys.length };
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
    if (nextBalance !== null && !syncError) {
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

    const evaluation = evaluateSupplierHealth({
      enabled: Boolean(row.enabled),
      riskLevel: row.risk_level,
      quotaKind: row.quota_kind,
      unit: row.unit,
      latestBalance: nextBalance,
      burn24h,
      burn7dAvg,
      warnThreshold: toNum(row.warn_threshold, 0),
      criticalThreshold: toNum(row.critical_threshold, 0),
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
         updated_at = $13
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
      ],
    );

    if (nextBalance !== null && !syncError) {
      await pool.query(
        `INSERT INTO supplier_balance_snapshots (supplier_id, balance, burn_24h, health_status, sampled_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [row.id, nextBalance, burn24h, evaluation.healthStatus, now],
      );
    }

    const mapped = mapSupplierRow(updatedRow, now);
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
  };
}

export async function readSuppliersDashboard(pool, {
  region = 'cn',
  currency = 'CNY',
  now = new Date(),
} = {}) {
  await ensureDefaultSuppliersSeeded(pool, { region });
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
      `SELECT COUNT(*)::int AS active_count
       FROM supplier_alert_events
       WHERE status = 'active'`,
    ),
  ]);

  const suppliers = supplierRows.map((r) => mapSupplierRow(r, now));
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

  const quotaKind = input.quotaKind !== undefined ? input.quotaKind : current.quota_kind;
  if (!VALID_QUOTA_KINDS.has(quotaKind)) throw new BillingError('invalid_quota_kind', 400);

  const unit = input.unit !== undefined ? String(input.unit).trim().slice(0, 24) || current.unit : current.unit;
  const collectorType = input.collectorType !== undefined ? input.collectorType : current.collector_type;
  if (!VALID_COLLECTOR_TYPES.has(collectorType)) throw new BillingError('invalid_collector_type', 400);

  const collectorConfig = input.collectorConfig && typeof input.collectorConfig === 'object'
    ? { ...(current.collector_config_json ?? {}), ...input.collectorConfig }
    : (current.collector_config_json ?? {});

  let encryptedCredentials = current.encrypted_credentials;
  let credentialsHint = current.credentials_hint;
  if (input.credentials && typeof input.credentials === 'object' && Object.keys(input.credentials).length > 0) {
    encryptedCredentials = sealSupplierSecret(sessionKey, input.credentials);
    credentialsHint = buildCredentialsHint(collectorType, input.credentials);
  } else if (input.clearCredentials === true) {
    encryptedCredentials = null;
    credentialsHint = null;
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
    consecutiveSyncFailures: Number(current.consecutive_sync_failures ?? 0),
    lastSyncError: current.last_sync_error,
    now,
  });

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
       updated_at = $24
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
    ],
  );
  return mapSupplierRow(updated, now);
}

export async function recordSupplierTopup(pool, {
  supplierId,
  operatorUserId,
  currency = 'CNY',
  sessionKey,
  origin = '',
  envMailConfig = {},
  sendMailTransport = null,
  fetchImpl = fetch,
  input = {},
  now = new Date(),
}) {
  if (!isUuid(supplierId)) throw new BillingError('invalid_supplier_id', 400);
  const actionType = String(input.actionType || 'topup');
  if (!['topup', 'pack_purchase', 'calibrate'].includes(actionType)) {
    throw new BillingError('invalid_topup_action_type', 400);
  }
  const addedQuota = toNum(input.addedQuota, NaN);
  if (!Number.isFinite(addedQuota) || (actionType !== 'calibrate' && addedQuota <= 0) || (actionType === 'calibrate' && addedQuota < 0)) {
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

  const txResult = await transaction(pool, async (db) => {
    const { rows: [supplier] } = await db.query(
      'SELECT * FROM supplier_accounts WHERE id = $1 FOR UPDATE',
      [supplierId],
    );
    if (!supplier) throw new BillingError('supplier_not_found', 404);

    const baseBefore = supplier.latest_balance == null ? toNum(supplier.anchor_balance, 0) : toNum(supplier.latest_balance, 0);
    const balanceAfter = actionType === 'calibrate'
      ? round4(addedQuota)
      : round4(baseBefore + addedQuota);
    const effectiveExpiresAt = newExpiresAt || supplier.expires_at;

    const evaluation = evaluateSupplierHealth({
      enabled: Boolean(supplier.enabled),
      riskLevel: supplier.risk_level,
      quotaKind: supplier.quota_kind,
      unit: supplier.unit,
      latestBalance: balanceAfter,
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

    const { rows: [updatedSupplier] } = await db.query(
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
    );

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
        addedQuota,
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

    await db.query(
      `INSERT INTO supplier_balance_snapshots (supplier_id, balance, burn_24h, health_status, sampled_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [supplierId, balanceAfter, toNum(supplier.burn_24h, 0), evaluation.healthStatus, now],
    );

    return { updatedSupplier, record, evaluation };
  });

  const mappedSupplier = mapSupplierRow(txResult.updatedSupplier, now);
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

export async function listSupplierTopups(pool, {
  category = '',
  supplierId = '',
  invoiceStatus = '',
  limit = 50,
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
  const safeLimit = Math.min(200, Math.max(1, Math.trunc(Number(limit) || 50)));
  params.push(safeLimit);
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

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
     LIMIT $${params.length}`,
    params,
  );
  return rows.map((r) => mapTopupRow(r));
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

export async function listSupplierAlertEvents(pool, { category = '', limit = 50 } = {}) {
  const params = [];
  let whereSql = '';
  if (category && VALID_CATEGORIES.has(category)) {
    params.push(category);
    whereSql = 'WHERE e.category = $1';
  }
  const safeLimit = Math.min(200, Math.max(1, Math.trunc(Number(limit) || 50)));
  params.push(safeLimit);

  const { rows } = await pool.query(
    `SELECT
       e.*,
       s.name AS supplier_name
     FROM supplier_alert_events e
     JOIN supplier_accounts s ON s.id = e.supplier_id
     ${whereSql}
     ORDER BY e.created_at DESC, e.id DESC
     LIMIT $${params.length}`,
    params,
  );
  return rows.map((e) => ({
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
  }));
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
