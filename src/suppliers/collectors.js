import { createHash, createHmac, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';

function rfc3986Encode(str) {
  return encodeURIComponent(String(str)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function sha256Hex(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function hmacSha256(key, data, encoding) {
  const mac = createHmac('sha256', key).update(data, 'utf8');
  return encoding ? mac.digest(encoding) : mac.digest();
}

function parseCleanNumber(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/,/g, '').trim();
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function readDotPath(obj, dotPath) {
  if (!obj || typeof dotPath !== 'string' || !dotPath.trim()) return undefined;
  const segments = dotPath.trim().split('.').filter(Boolean);
  let cur = obj;
  for (const seg of segments) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[seg];
  }
  return cur;
}

function isBlockedPrivateIp(host, allowLoopback = false) {
  const ipVersion = isIP(host);
  if (!ipVersion) return false;
  if (host === '169.254.169.254' || host.startsWith('169.254.')) return true;
  if (host === '0.0.0.0' || host === '::') return true;
  if (host === '127.0.0.1' || host === '::1' || host.startsWith('127.')) {
    return !allowLoopback;
  }
  if (
    host.startsWith('10.')
    || host.startsWith('192.168.')
    || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    || /^f[cd][0-9a-f]{2}:/i.test(host)
    || /^fe80:/i.test(host)
  ) {
    return !allowLoopback;
  }
  return false;
}

export function validateProbeUrl(rawUrl, { allowLoopback = false } = {}) {
  if (!rawUrl || !URL.canParse(rawUrl)) {
    throw new Error('invalid_probe_url');
  }
  const parsed = new URL(rawUrl);
  if (parsed.username || parsed.password) {
    throw new Error('probe_url_credentials_forbidden');
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (hostname === 'metadata.google.internal' || hostname === 'metadata') {
    throw new Error('probe_url_ssrf_blocked');
  }
  if (isBlockedPrivateIp(hostname, allowLoopback)) {
    throw new Error('probe_url_private_ip_blocked');
  }
  if (parsed.protocol !== 'https:') {
    const isLocal = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
    if (!allowLoopback || !isLocal || parsed.protocol !== 'http:') {
      throw new Error('probe_url_https_required');
    }
  }
  return parsed.href;
}

/**
 * 1. Aliyun Official BssOpenApi (2017-12-14)
 * Queries QueryAccountBalance and optionally QueryResourcePackageInstances.
 */
export async function queryAliyunBssBalance({
  accessKeyId,
  accessKeySecret,
  endpoint = 'https://business.aliyuncs.com',
  queryResourcePackages = true,
  fetchImpl = fetch,
  now = new Date(),
}) {
  if (!accessKeyId || !accessKeySecret) {
    throw new Error('missing_aliyun_bss_credentials');
  }
  const effectiveEndpoint = String(endpoint || 'https://business.aliyuncs.com')
    .replace('://bssopenapi.aliyuncs.com', '://business.aliyuncs.com');

  async function callRpc(action, extraParams = {}) {
    const params = {
      Action: action,
      Format: 'JSON',
      Version: '2017-12-14',
      AccessKeyId: accessKeyId,
      SignatureMethod: 'HMAC-SHA1',
      Timestamp: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
      SignatureVersion: '1.0',
      SignatureNonce: randomUUID(),
      ...extraParams,
    };
    const canonicalized = Object.keys(params)
      .sort()
      .map((k) => `${rfc3986Encode(k)}=${rfc3986Encode(params[k])}`)
      .join('&');
    const stringToSign = `POST&${rfc3986Encode('/')}&${rfc3986Encode(canonicalized)}`;
    const signature = createHmac('sha1', `${accessKeySecret}&`).update(stringToSign, 'utf8').digest('base64');
    const body = `${canonicalized}&Signature=${rfc3986Encode(signature)}`;

    const base = effectiveEndpoint.replace(/\/+$/, '');
    const resp = await fetchImpl(`${base}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    const json = await resp.json().catch(() => null);
    if (!resp.ok || !json || (json.Success === false && json.Code !== '200')) {
      const code = json?.Code || `HTTP_${resp.status}`;
      const msg = json?.Message || 'Aliyun BssOpenApi query failed';
      throw new Error(`aliyun_bss_${code}: ${msg}`);
    }
    return json;
  }

  const balJson = await callRpc('QueryAccountBalance');
  const data = balJson?.Data ?? {};
  const available = parseCleanNumber(data.AvailableAmount ?? data.AvailableCashAmount);
  if (available === null) {
    throw new Error('aliyun_bss_missing_available_amount');
  }

  const extra = {
    requestId: balJson?.RequestId || null,
    endpointHost: new URL(effectiveEndpoint).host,
    currency: data.Currency || 'CNY',
    availableCashAmount: parseCleanNumber(data.AvailableCashAmount) ?? available,
    creditAmount: parseCleanNumber(data.CreditAmount) ?? 0,
  };

  if (queryResourcePackages) {
    try {
      const pkgJson = await callRpc('QueryResourcePackageInstances', { PageNum: '1', PageSize: '50' });
      const instances = pkgJson?.Data?.Instances?.Instance;
      if (Array.isArray(instances)) {
        const active = instances.filter((inst) => inst.Status === 'Available');
        extra.activeResourcePackagesCount = active.length;
        if (active.length > 0) {
          const sortedExpiry = active
            .map((inst) => inst.ExpiryTime)
            .filter(Boolean)
            .sort();
          extra.earliestPackageExpiry = sortedExpiry[0] || null;
          extra.packagesPreview = active.slice(0, 4).map((inst) => ({
            code: inst.PackageType || inst.CommodityCode || 'package',
            remaining: inst.RemainingAmount,
            total: inst.TotalAmount,
            unit: inst.RemainingAmountUnit || '',
            expiryTime: inst.ExpiryTime || null,
          }));
        }
      }
    } catch {
      // Resource package query is best-effort enrichment; cash balance remains authoritative.
    }
  }

  return {
    balance: available,
    unit: extra.currency,
    extra,
  };
}

/**
 * 2. Volcengine Official Billing V4 OpenAPI (QueryBalanceAcct 2022-01-01)
 */
export async function queryVolcengineBillingBalance({
  accessKeyId,
  accessKeySecret,
  endpoint = 'https://open.volcengineapi.com',
  region = 'cn-beijing',
  fetchImpl = fetch,
  now = new Date(),
}) {
  if (!accessKeyId || !accessKeySecret) {
    throw new Error('missing_volcengine_billing_credentials');
  }

  const iso = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const shortDate = iso.slice(0, 8);
  const service = 'billing';
  const query = 'Action=QueryBalanceAcct&Version=2022-01-01';
  const parsedUrl = new URL(endpoint);
  const host = parsedUrl.host;
  const emptyBodyHash = sha256Hex('');

  const canonicalHeaders = `host:${host}\nx-content-sha256:${emptyBodyHash}\nx-date:${iso}\n`;
  const signedHeaders = 'host;x-content-sha256;x-date';
  const canonicalRequest = ['GET', '/', query, canonicalHeaders, signedHeaders, emptyBodyHash].join('\n');

  const credentialScope = `${shortDate}/${region}/${service}/request`;
  const stringToSign = ['HMAC-SHA256', iso, credentialScope, sha256Hex(canonicalRequest)].join('\n');

  const kDate = hmacSha256(accessKeySecret, shortDate);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'request');
  const signature = hmacSha256(kSigning, stringToSign, 'hex');

  const authorization = `HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const url = `${endpoint.replace(/\/+$/, '')}/?${query}`;

  const resp = await fetchImpl(url, {
    method: 'GET',
    headers: {
      Host: host,
      'X-Date': iso,
      'X-Content-Sha256': emptyBodyHash,
      Authorization: authorization,
    },
    signal: AbortSignal.timeout(15_000),
  });

  const json = await resp.json().catch(() => null);
  const errObj = json?.ResponseMetadata?.Error;
  if (!resp.ok || !json || errObj) {
    const code = errObj?.Code || `HTTP_${resp.status}`;
    const msg = errObj?.Message || 'Volcengine QueryBalanceAcct failed';
    throw new Error(`volcengine_billing_${code}: ${msg}`);
  }

  const result = json.Result ?? {};
  const available = parseCleanNumber(result.AvailableBalance);
  if (available === null) {
    throw new Error('volcengine_billing_missing_available_balance');
  }
  const arrears = parseCleanNumber(result.ArrearsBalance) ?? 0;
  const netBalance = arrears > 0 && available <= 0 ? -arrears : available;

  return {
    balance: netBalance,
    unit: result.Currency || 'CNY',
    extra: {
      accountId: result.AccountID ?? null,
      availableBalance: available,
      cashBalance: parseCleanNumber(result.CashBalance) ?? available,
      arrearsBalance: arrears,
      creditLimit: parseCleanNumber(result.CreditLimit) ?? 0,
      freezeAmount: parseCleanNumber(result.FreezeAmount) ?? 0,
      currency: result.Currency || 'CNY',
    },
  };
}

/**
 * 3. Tencent Cloud Official Billing TC3-HMAC-SHA256 (DescribeAccountBalance 2018-07-09)
 */
export async function queryTencentBillingBalance({
  secretId,
  secretKey,
  accessKeyId,
  accessKeySecret,
  endpoint = 'https://billing.tencentcloudapi.com',
  fetchImpl = fetch,
  now = new Date(),
}) {
  const sid = secretId || accessKeyId;
  const skey = secretKey || accessKeySecret;
  if (!sid || !skey) throw new Error('missing_tencent_billing_credentials');

  const timestamp = Math.floor(now.getTime() / 1000);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const service = 'billing';
  const parsedUrl = new URL(endpoint);
  const host = parsedUrl.host;
  const payload = '{}';
  const hashedPayload = sha256Hex(payload);
  const contentType = 'application/json; charset=utf-8';

  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\nx-tc-action:describeaccountbalance\n`;
  const signedHeaders = 'content-type;host;x-tc-action';
  const canonicalRequest = ['POST', '/', '', canonicalHeaders, signedHeaders, hashedPayload].join('\n');
  const credentialScope = `${date}/${service}/tc3_request`;
  const stringToSign = ['TC3-HMAC-SHA256', String(timestamp), credentialScope, sha256Hex(canonicalRequest)].join('\n');

  const kDate = hmacSha256(`TC3${skey}`, date);
  const kService = hmacSha256(kDate, service);
  const kSigning = hmacSha256(kService, 'tc3_request');
  const signature = hmacSha256(kSigning, stringToSign, 'hex');

  const authorization = `TC3-HMAC-SHA256 Credential=${sid}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const resp = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': contentType,
      Host: host,
      'X-TC-Action': 'DescribeAccountBalance',
      'X-TC-Version': '2018-07-09',
      'X-TC-Timestamp': String(timestamp),
      Authorization: authorization,
    },
    body: payload,
    signal: AbortSignal.timeout(15_000),
  });
  const json = await resp.json().catch(() => null);
  const errObj = json?.Response?.Error;
  if (!resp.ok || !json?.Response || errObj) {
    throw new Error(`tencent_billing_${errObj?.Code || resp.status}: ${errObj?.Message || 'query failed'}`);
  }
  const cents = parseCleanNumber(json.Response.RealBalance ?? json.Response.Balance);
  if (cents === null) throw new Error('tencent_billing_missing_balance');
  return {
    balance: cents / 100,
    unit: 'CNY',
    extra: {
      realBalanceYuan: cents / 100,
      oweAmountYuan: (parseCleanNumber(json.Response.OweAmount) ?? 0) / 100,
    },
  };
}

/**
 * 4. Baidu Intelligent Cloud Official BCE V1 Finance API (/v1/finance/cash/balance)
 */
export async function queryBaiduBceBalance({
  accessKeyId,
  accessKeySecret,
  endpoint = 'https://billing.baidubce.com',
  fetchImpl = fetch,
  now = new Date(),
}) {
  if (!accessKeyId || !accessKeySecret) throw new Error('missing_baidu_bce_credentials');
  const timestamp = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const pathStr = '/v1/finance/cash/balance';
  const host = new URL(endpoint).host;
  const authStringPrefix = `bce-auth-v1/${accessKeyId}/${timestamp}/1800`;
  const signingKey = hmacSha256(accessKeySecret, authStringPrefix, 'hex');
  const canonicalRequest = ['POST', pathStr, '', `host:${rfc3986Encode(host)}`].join('\n');
  const signature = hmacSha256(signingKey, canonicalRequest, 'hex');
  const authorization = `${authStringPrefix}/host/${signature}`;

  const resp = await fetchImpl(`${endpoint.replace(/\/+$/, '')}${pathStr}`, {
    method: 'POST',
    headers: {
      Host: host,
      'Content-Type': 'application/json',
      Authorization: authorization,
    },
    body: '{}',
    signal: AbortSignal.timeout(15_000),
  });
  const json = await resp.json().catch(() => null);
  if (!resp.ok || !json) {
    throw new Error(`baidu_bce_HTTP_${resp.status}: ${json?.message || 'query failed'}`);
  }
  const bal = parseCleanNumber(json.balance ?? json.cashBalance);
  if (bal === null) throw new Error('baidu_bce_missing_balance');
  return {
    balance: bal,
    unit: 'CNY',
    extra: { cashBalance: bal },
  };
}

/**
 * 4b. Baidu AI Studio Official Access Token Liveness Probe
 * Verifies the AI Studio Access Token (used by paddleocr.aistudio-app.com) against
 * GET https://aistudio.baidu.com/llm/lmapi/v3/models (returns HTTP 200 + models list when valid).
 */
export async function verifyBaiduAiStudioToken({
  apiKey,
  endpoint = 'https://aistudio.baidu.com/llm/lmapi/v3/models',
  fetchImpl = fetch,
}) {
  if (!apiKey) throw new Error('missing_aistudio_access_token');
  const trimmedKey = String(apiKey).trim();
  const resp = await fetchImpl(endpoint, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${trimmedKey}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(12_000),
  });
  const json = await resp.json().catch(() => null);
  if (!resp.ok || !json || !Array.isArray(json.data)) {
    throw new Error(`aistudio_token_HTTP_${resp.status}`);
  }
  return {
    valid: true,
    endpointHost: new URL(endpoint).host,
    availableModelsCount: json.data.length,
  };
}

/**
 * 5. DeepSeek Official Balance API (GET https://api.deepseek.com/user/balance)
 */
export async function queryDeepSeekOfficialBalance({
  apiKey,
  endpoint = 'https://api.deepseek.com/user/balance',
  preferredCurrency = 'CNY',
  fetchImpl = fetch,
}) {
  if (!apiKey) throw new Error('missing_deepseek_api_key');
  const resp = await fetchImpl(endpoint, {
    method: 'GET',
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  const json = await resp.json().catch(() => null);
  if (!resp.ok || !json || !Array.isArray(json.balance_infos)) {
    throw new Error(`deepseek_balance_HTTP_${resp.status}`);
  }
  const info = json.balance_infos.find((b) => b.currency === preferredCurrency)
    || json.balance_infos.find((b) => b.currency === 'CNY')
    || json.balance_infos[0];
  if (!info) throw new Error('deepseek_balance_currency_not_found');
  const total = parseCleanNumber(info.total_balance);
  if (total === null) throw new Error('deepseek_balance_invalid_number');
  return {
    balance: total,
    unit: info.currency || preferredCurrency,
    extra: {
      isAvailable: Boolean(json.is_available),
      toppedUpBalance: parseCleanNumber(info.topped_up_balance) ?? 0,
      grantedBalance: parseCleanNumber(info.granted_balance) ?? 0,
      currency: info.currency || preferredCurrency,
    },
  };
}

/**
 * 6. Moonshot Open Platform Balance API + Kimi Coding Plan Official Quota API
 * - Moonshot Open Platform (sk-...): GET https://api.moonshot.cn/v1/users/me/balance -> CNY cash balance
 * - Kimi Coding Plan (sk-kimi-...): GET https://api.kimi.com/coding/v1/usages (+ /coding/v1/me) -> % remaining + booster wallet
 */
export async function queryMoonshotOfficialBalance({
  apiKey,
  endpoint = 'https://api.moonshot.cn/v1/users/me/balance',
  codingBaseUrl = 'https://api.kimi.com/coding/v1',
  fetchImpl = fetch,
}) {
  if (!apiKey) throw new Error('missing_moonshot_api_key');
  const trimmedKey = String(apiKey).trim();
  const isKimiCodingKey = trimmedKey.startsWith('sk-kimi-');

  async function queryKimiCodingPlan() {
    const base = String(codingBaseUrl || 'https://api.kimi.com/coding/v1').replace(/\/+$/, '');
    const headers = { Authorization: `Bearer ${trimmedKey}`, Accept: 'application/json' };
    const usagesResp = await fetchImpl(`${base}/usages`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    const usagesJson = await usagesResp.json().catch(() => null);
    if (!usagesResp.ok || !usagesJson) {
      throw new Error(`kimi_coding_usages_HTTP_${usagesResp.status}`);
    }

    let planLevel = '';
    let accountNickname = null;
    let accountUserId = null;
    let maskedPhone = null;
    try {
      const meResp = await fetchImpl(`${base}/me`, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(8_000),
      });
      const meJson = await meResp.json().catch(() => null);
      if (meResp.ok && meJson) {
        if (meJson.user_level_name) planLevel = String(meJson.user_level_name).trim();
        if (meJson.nickname) accountNickname = String(meJson.nickname).trim();
        if (meJson.user_id) accountUserId = String(meJson.user_id).trim();
        if (meJson.phone?.number) maskedPhone = String(meJson.phone.number).trim();
      }
    } catch {
      // Optional profile enrichment
    }

    let rem7d = parseCleanNumber(usagesJson?.usage?.remaining);
    if (rem7d === null && typeof usagesJson?.usages?.limit_7d?.used_ratio === 'number') {
      rem7d = Math.round(Math.max(0, 1 - usagesJson.usages.limit_7d.used_ratio) * 1000) / 10;
    }
    let rem5h = parseCleanNumber(usagesJson?.limits?.[0]?.detail?.remaining);
    if (rem5h === null && typeof usagesJson?.usages?.limit_5h?.used_ratio === 'number') {
      rem5h = Math.round(Math.max(0, 1 - usagesJson.usages.limit_5h.used_ratio) * 1000) / 10;
    }

    const candidates = [rem7d, rem5h].filter((v) => v !== null && Number.isFinite(v));
    if (candidates.length === 0) {
      throw new Error('kimi_coding_usages_missing_remaining');
    }
    const bottleneckPct = Math.max(0, Math.min(100, Math.min(...candidates)));
    const rawBooster = parseCleanNumber(usagesJson?.booster_wallet?.balance?.amount);
    const boosterBalanceYuan = rawBooster !== null && rawBooster > 0
      ? Math.round((rawBooster / 1e8) * 100) / 100
      : 0;
    const reset7dAt = usagesJson?.usage?.resetTime || usagesJson?.usages?.limit_7d?.reset_time || null;
    const reset5hAt = usagesJson?.limits?.[0]?.detail?.resetTime || usagesJson?.usages?.limit_5h?.reset_time || null;

    const summaryParts = [];
    if (planLevel) summaryParts.push(`${planLevel} 套餐`);
    if (rem7d !== null) summaryParts.push(`7d周配额剩 ${Math.round(rem7d)}%`);
    if (rem5h !== null) summaryParts.push(`5h限频剩 ${Math.round(rem5h)}%`);
    if (boosterBalanceYuan > 0) summaryParts.push(`加油包 ¥${boosterBalanceYuan.toFixed(2)}`);

    return {
      balance: bottleneckPct,
      unit: '%',
      quotaKind: 'subscription_plan',
      extra: {
        mode: 'kimi_coding_plan',
        endpointHost: new URL(base).host,
        accountNickname,
        accountUserId,
        maskedPhone,
        planLevel: planLevel || null,
        remaining7dPct: rem7d,
        remaining5hPct: rem5h,
        reset7dAt,
        reset5hAt,
        boosterBalanceYuan,
        planSummary: summaryParts.join(' · '),
      },
    };
  }

  if (isKimiCodingKey) {
    return queryKimiCodingPlan();
  }

  const resp = await fetchImpl(endpoint, {
    method: 'GET',
    headers: { Authorization: `Bearer ${trimmedKey}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  const json = await resp.json().catch(() => null);
  if (!resp.ok || !json?.data) {
    if (resp.status === 401 || resp.status === 403) {
      try {
        return await queryKimiCodingPlan();
      } catch {
        // Fall through to original error
      }
    }
    throw new Error(`moonshot_balance_HTTP_${resp.status}`);
  }
  const avail = parseCleanNumber(json.data.available_balance);
  if (avail === null) throw new Error('moonshot_balance_missing');
  return {
    balance: avail,
    unit: 'CNY',
    quotaKind: 'cash_balance',
    extra: {
      mode: 'moonshot_open_platform',
      availableBalance: avail,
      cashBalance: parseCleanNumber(json.data.cash_balance) ?? 0,
      voucherBalance: parseCleanNumber(json.data.voucher_balance) ?? 0,
    },
  };
}

/**
 * 6b. Zhipu BigModel / GLM Coding Plan Official Quota API
 * GET https://open.bigmodel.cn/api/monitor/usage/quota/limit
 */
export async function queryZhipuOfficialQuota({
  apiKey,
  endpoint = 'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
  fetchImpl = fetch,
}) {
  if (!apiKey) throw new Error('missing_zhipu_api_key');
  const trimmedKey = String(apiKey).trim();
  const resp = await fetchImpl(endpoint, {
    method: 'GET',
    headers: { Authorization: `Bearer ${trimmedKey}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  const json = await resp.json().catch(() => null);
  const limits = json?.data?.limits;
  if (!resp.ok || !json || json.success === false || !Array.isArray(limits) || limits.length === 0) {
    const code = json?.code || resp.status;
    const msg = json?.msg || 'Zhipu quota query failed';
    throw new Error(`zhipu_quota_${code}: ${msg}`);
  }

  let rem5h = null;
  let rem7d = null;
  let reset7dAt = null;
  let toolRemaining = null;
  let toolTotal = null;
  const tokenRemainingList = [];

  for (const item of limits) {
    const usedPct = parseCleanNumber(item?.percentage);
    const remPct = usedPct === null ? null : Math.max(0, Math.min(100, Math.round((100 - usedPct) * 10) / 10));
    if (item?.type === 'TOKENS_LIMIT' && remPct !== null) {
      tokenRemainingList.push(remPct);
      if (Number(item.unit) === 3) {
        rem5h = remPct;
      } else if (Number(item.unit) === 6) {
        rem7d = remPct;
        if (item.nextResetTime) reset7dAt = new Date(Number(item.nextResetTime)).toISOString();
      }
    } else if (item?.type === 'TIME_LIMIT') {
      toolRemaining = parseCleanNumber(item?.remaining);
      toolTotal = parseCleanNumber(item?.usage);
      if (remPct !== null && tokenRemainingList.length === 0) {
        tokenRemainingList.push(remPct);
      }
    }
  }

  if (tokenRemainingList.length === 0) {
    throw new Error('zhipu_quota_missing_limits');
  }

  const bottleneckPct = Math.min(...tokenRemainingList);
  const planLevel = json?.data?.level ? String(json.data.level).toUpperCase() : '';
  const summaryParts = [];
  if (planLevel) summaryParts.push(`GLM Coding ${planLevel}`);
  if (rem7d !== null) summaryParts.push(`7d周配额剩 ${Math.round(rem7d)}%`);
  if (rem5h !== null) summaryParts.push(`5h限频剩 ${Math.round(rem5h)}%`);
  if (toolRemaining !== null && toolTotal !== null) {
    summaryParts.push(`联网工具剩 ${Math.round(toolRemaining)}/${Math.round(toolTotal)} 次`);
  }

  return {
    balance: bottleneckPct,
    unit: '%',
    quotaKind: 'subscription_plan',
    extra: {
      mode: 'zhipu_coding_plan',
      planLevel: planLevel || null,
      remaining7dPct: rem7d,
      remaining5hPct: rem5h,
      reset7dAt,
      toolRemaining,
      toolTotal,
      planSummary: summaryParts.join(' · '),
    },
  };
}

/**
 * 7. OpenRouter Official Credits API (GET https://openrouter.ai/api/v1/credits)
 */
export async function queryOpenRouterOfficialBalance({
  apiKey,
  endpoint = 'https://openrouter.ai/api/v1/credits',
  fetchImpl = fetch,
}) {
  if (!apiKey) throw new Error('missing_openrouter_api_key');
  const resp = await fetchImpl(endpoint, {
    method: 'GET',
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  const json = await resp.json().catch(() => null);
  if (!resp.ok || !json?.data) {
    throw new Error(`openrouter_credits_HTTP_${resp.status}`);
  }
  const totalCredits = parseCleanNumber(json.data.total_credits);
  const totalUsage = parseCleanNumber(json.data.total_usage) ?? 0;
  if (totalCredits === null) throw new Error('openrouter_credits_missing');
  return {
    balance: Math.max(0, totalCredits - totalUsage),
    unit: 'USD',
    extra: { totalCredits, totalUsage },
  };
}

/**
 * 8. Universal Custom HTTP JSONPath Probe (for hosted paid MCPs & 3rd-party APIs)
 */
export async function queryCustomHttpProbeBalance({
  config = {},
  credentials = {},
  allowLoopback = false,
  fetchImpl = fetch,
}) {
  const safeUrl = validateProbeUrl(config.url, { allowLoopback });
  const method = String(config.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET';
  const headers = { Accept: 'application/json' };
  const secret = credentials.apiKey || credentials.adminToken || credentials.pat || '';
  const targetUrl = new URL(safeUrl);

  if (secret) {
    if (config.authQueryParam) {
      targetUrl.searchParams.set(config.authQueryParam, secret);
    } else {
      const headerName = config.authHeader || 'Authorization';
      const prefix = config.authPrefix !== undefined ? config.authPrefix : (headerName.toLowerCase() === 'authorization' ? 'Bearer ' : '');
      headers[headerName] = `${prefix}${secret}`;
    }
  }
  if (method === 'POST') headers['Content-Type'] = 'application/json';

  const resp = await fetchImpl(targetUrl.href, {
    method,
    headers,
    ...(method === 'POST' ? { body: config.requestBody ? JSON.stringify(config.requestBody) : '{}' } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  const json = await resp.json().catch(() => null);
  if (!resp.ok || !json || typeof json !== 'object') {
    throw new Error(`custom_probe_HTTP_${resp.status}`);
  }

  let balance = null;
  if (config.balancePath) {
    balance = parseCleanNumber(readDotPath(json, config.balancePath));
  } else if (config.limitPath && config.usedPath) {
    const limitVal = parseCleanNumber(readDotPath(json, config.limitPath));
    const usedVal = parseCleanNumber(readDotPath(json, config.usedPath)) ?? 0;
    if (limitVal !== null) balance = Math.max(0, limitVal - usedVal);
  }
  if (balance === null) {
    throw new Error('custom_probe_balance_path_not_found');
  }
  return {
    balance,
    extra: { probedUrl: targetUrl.origin + targetUrl.pathname },
  };
}

/**
 * 9. Fetch LLMRouter Native Channel Snapshot via Scoped PAT (channel:read [+ channel:operate])
 */
const NATIVE_BALANCE_CHANNEL_TYPES = new Set([20, 25, 43, 44]); // OpenRouter, Moonshot, DeepSeek, SiliconFlow

export async function fetchLlmRouterChannelsSnapshot({
  baseUrl,
  pat,
  userId,
  refreshBalances = false,
  refreshChannelIds = [],
  fetchImpl = fetch,
}) {
  if (!baseUrl || !pat) return null;
  const root = baseUrl.replace(/\/+$/, '');
  const headers = {
    Authorization: `Bearer ${pat}`,
    Accept: 'application/json',
    ...(userId ? { 'New-Api-User': String(userId) } : {}),
  };

  const [listResp, statusResp] = await Promise.all([
    fetchImpl(`${root}/api/channel/?p=1&page_size=200`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(15_000),
    }),
    fetchImpl(`${root}/api/status`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null),
  ]);

  if (!listResp.ok) {
    throw new Error(`llmrouter_pat_HTTP_${listResp.status}`);
  }
  const listJson = await listResp.json().catch(() => null);
  const items = Array.isArray(listJson?.data?.items)
    ? listJson.data.items
    : Array.isArray(listJson?.data)
      ? listJson.data
      : null;
  if (!items) {
    throw new Error('llmrouter_pat_invalid_channel_list');
  }

  let quotaPerUnit = 500_000;
  let usdExchangeRate = 7.2;
  if (statusResp?.ok) {
    const stJson = await statusResp.json().catch(() => null);
    const qpu = parseCleanNumber(stJson?.data?.quota_per_unit);
    const fx = parseCleanNumber(stJson?.data?.usd_exchange_rate ?? stJson?.data?.price);
    if (qpu && qpu > 0) quotaPerUnit = qpu;
    if (fx && fx > 0) usdExchangeRate = fx;
  }

  const channels = items.map((ch) => ({
    id: Number(ch.id),
    name: String(ch.name ?? `#${ch.id}`),
    type: Number(ch.type ?? 0),
    status: Number(ch.status ?? 0), // 1=enabled, 2=manual_disabled, 3=auto_disabled
    balanceUsd: parseCleanNumber(ch.balance) ?? 0,
    balanceDetail: ch.balance_detail ?? null,
    balanceUpdatedTime: Number(ch.balance_updated_time ?? 0),
    usedQuota: parseCleanNumber(ch.used_quota) ?? 0,
    models: typeof ch.models === 'string' ? ch.models.split(',').map((s) => s.trim()).filter(Boolean) : [],
    autoDisabledReason: ch.other_info?.admin_reason || ch.channel_info?.auto_disabled_reason || ch.reason || '',
  }));

  const targetRefreshIds = new Set(
    (Array.isArray(refreshChannelIds) ? refreshChannelIds : [])
      .map(Number)
      .filter((id) => Number.isInteger(id) && id > 0),
  );
  if (refreshBalances) {
    for (const ch of channels) {
      if (ch.status === 1 && NATIVE_BALANCE_CHANNEL_TYPES.has(ch.type)) {
        targetRefreshIds.add(ch.id);
      }
    }
  }

  for (const chId of targetRefreshIds) {
    const updResp = await fetchImpl(`${root}/api/channel/update_balance/${chId}`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (updResp?.ok) {
      const updJson = await updResp.json().catch(() => null);
      const refreshedBal = parseCleanNumber(updJson?.balance ?? updJson?.data?.balance);
      if (refreshedBal !== null) {
        const target = channels.find((c) => c.id === chId);
        if (target) {
          target.balanceUsd = refreshedBal;
          target.balanceDetail = updJson?.balance_detail ?? target.balanceDetail;
          target.balanceUpdatedTime = Math.floor(Date.now() / 1000);
        }
      }
    }
  }

  return {
    quotaPerUnit,
    usdExchangeRate,
    channels,
  };
}

function isLoopbackUrl(rawUrl) {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
  } catch {
    return false;
  }
}

/**
 * 10. Fetch APIRouter Native Provider & Key Quota Snapshot (zero changes to APIRouter)
 */
export async function fetchApiRouterProvidersSnapshot({
  baseUrl,
  adminToken = '',
  operatorSubject = '',
  refreshQuotas = false,
  fetchImpl = fetch,
}) {
  if (!baseUrl) return null;
  const loopback = isLoopbackUrl(baseUrl);
  const proxySubjectB64 = loopback && operatorSubject
    ? Buffer.from(String(operatorSubject), 'utf8').toString('base64url')
    : '';
  if (!adminToken && !proxySubjectB64) return null;

  const root = baseUrl.replace(/\/+$/, '');
  const makeHeaders = (useProxyHeader) => ({
    ...(useProxyHeader
      ? { 'X-UniHub-Operator-Subject': proxySubjectB64 }
      : { 'X-APIRouter-Admin-Token': adminToken }),
    Accept: 'application/json',
  });

  let useProxy = !adminToken && Boolean(proxySubjectB64);

  if (refreshQuotas) {
    const probeResp = await fetchImpl(`${root}/api/admin/quotas/probe`, {
      method: 'POST',
      headers: makeHeaders(useProxy),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (probeResp?.status === 401 && !useProxy && proxySubjectB64) {
      useProxy = true;
      await fetchImpl(`${root}/api/admin/quotas/probe`, {
        method: 'POST',
        headers: makeHeaders(true),
        signal: AbortSignal.timeout(20_000),
      }).catch(() => {});
    }
  }

  let resp = await fetchImpl(`${root}/api/admin/overview`, {
    method: 'GET',
    headers: makeHeaders(useProxy),
    signal: AbortSignal.timeout(15_000),
  });
  if (resp.status === 401 && !useProxy && proxySubjectB64) {
    useProxy = true;
    resp = await fetchImpl(`${root}/api/admin/overview`, {
      method: 'GET',
      headers: makeHeaders(true),
      signal: AbortSignal.timeout(15_000),
    });
  }
  if (!resp.ok) {
    throw new Error(`apirouter_admin_HTTP_${resp.status}`);
  }
  const json = await resp.json().catch(() => null);
  if (!json || !Array.isArray(json.providers)) {
    throw new Error('apirouter_admin_invalid_overview');
  }
  return {
    providers: json.providers,
    keys: Array.isArray(json.keys) ? json.keys : [],
    routes: Array.isArray(json.routes) ? json.routes : [],
    analytics: json.analytics ?? null,
  };
}

/**
 * Extracts a numeric quota from APIRouter's ProviderKey.remainingQuota JSON payload
 * (e.g. Shibo /bid/account/resources responses).
 */
export function extractNumericRemainingFromQuotaJson(quotaJson, customPath = '') {
  if (quotaJson == null) return null;
  if (typeof quotaJson === 'number' || typeof quotaJson === 'string') {
    return parseCleanNumber(quotaJson);
  }
  if (typeof quotaJson !== 'object') return null;

  if (customPath) {
    const val = parseCleanNumber(readDotPath(quotaJson, customPath));
    if (val !== null) return val;
  }

  const candidateKeys = [
    'packageRemainingQuota', 'packageRemainQuota', 'remainPackageQuota',
    'remainingCount', 'remainCount', 'remainingQuota', 'remainQuota',
    'availableQuota', 'remaining', 'surplus', 'surplusCount', 'availableCount',
    'available', 'leftCount', 'balance', 'totalRemaining', 'quota',
  ];
  for (const key of candidateKeys) {
    if (Object.hasOwn(quotaJson, key)) {
      const val = parseCleanNumber(quotaJson[key]);
      if (val !== null) return val;
    }
  }
  if (Array.isArray(quotaJson.resources)) {
    let sum = 0;
    let matched = 0;
    for (const item of quotaJson.resources) {
      const v = extractNumericRemainingFromQuotaJson(item);
      if (v !== null) {
        sum += v;
        matched++;
      }
    }
    if (matched > 0) return sum;
  }
  return null;
}
