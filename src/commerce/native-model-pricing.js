const SCALE18 = 1_000_000_000_000_000_000n;
const NATIVE_CACHE_TTL_MS = 30_000;
const snapshotCache = new Map();

function parseScaled18(raw) {
  const str = String(raw ?? '').trim();
  const m = /^(\d+)(?:\.(\d+))?$/.exec(str);
  if (!m) return null;
  const whole = BigInt(m[1]);
  const fracStr = (m[2] ?? '').slice(0, 18).padEnd(18, '0');
  return whole * SCALE18 + BigInt(fracStr || '0');
}

function formatCreditNumber(units) {
  const whole = units / 1_000_000n;
  const frac = (units % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

function coeffToLedgerUnits(coeffStr, quota18, groupMax18, unitLedger) {
  const coeff18 = parseScaled18(coeffStr);
  if (!coeff18 || coeff18 <= 0n) return null;
  const den = SCALE18 * SCALE18 * SCALE18;
  const raw = (coeff18 * quota18 * groupMax18 * unitLedger + den / 2n) / den;
  if (raw <= 0n) return null;
  // Snap sub-0.0001-credit IEEE/15-digit division dust (e.g. 0.8/7.3*7.3 = 439,999,999 -> 440,000,000)
  return raw >= 10_000n ? ((raw + 50n) / 100n) * 100n : raw;
}

function collectMultiplierCoeffs(expr, prefixRegex) {
  const coeffs = [];
  const re = new RegExp(prefixRegex.source, 'g');
  let match;
  while ((match = re.exec(expr)) !== null) {
    const tail = expr.slice(match.index + match[0].length).trimStart();
    const directNum = /^(\d+(?:\.\d+)?)/.exec(tail);
    if (directNum) {
      coeffs.push(directNum[1]);
      continue;
    }
    if (tail.startsWith('(')) {
      let depth = 0;
      let inQuote = false;
      let end = tail.length;
      for (let i = 0; i < tail.length; i += 1) {
        const ch = tail[i];
        if (inQuote) {
          if (ch === '\\') i += 1;
          else if (ch === '"') inQuote = false;
          continue;
        }
        if (ch === '"') inQuote = true;
        else if (ch === '(') depth += 1;
        else if (ch === ')') {
          depth -= 1;
          if (depth === 0) {
            end = i + 1;
            break;
          }
        }
      }
      const group = tail.slice(0, end);
      for (const branchMatch of group.matchAll(/[?:]\s*(\d+(?:\.\d+)?)/g)) {
        coeffs.push(branchMatch[1]);
      }
    }
  }
  return coeffs;
}

function rangeFromCoeffs(coeffs, quota18, groupMax18, unitLedger) {
  const values = coeffs
    .map((c) => coeffToLedgerUnits(c, quota18, groupMax18, unitLedger))
    .filter((v) => v !== null && v > 0n);
  if (!values.length) return null;
  values.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { min: values[0], max: values[values.length - 1] };
}

/**
 * Translate a native gateway `tiered_expr` into pure customer-facing Credit rates
 * without exposing upstream base currency, exchange rate, quota_per_unit, or unihubMultiplier.
 */
export function deriveNativeModelCreditPricing({
  expr,
  operation,
  unitLedgerUnits,
  quotaPerUnit,
  groupMaxRatio,
}) {
  const quota18 = parseScaled18(quotaPerUnit);
  const groupMax18 = parseScaled18(groupMaxRatio);
  const unitLedger = BigInt(unitLedgerUnits || '0');
  if (!expr || typeof expr !== 'string' || !quota18 || !groupMax18 || unitLedger <= 0n) {
    return null;
  }
  const src = expr.replace(/^v1:/, '');

  if (operation === 'chat') {
    const crCoeffs = collectMultiplierCoeffs(src, /\bcr\s*\*\s*/);
    const pCoeffs = collectMultiplierCoeffs(src, /\bp\s*\*\s*/);
    const cCoeffs = collectMultiplierCoeffs(src, /\bc\s*\*\s*/);

    const crRange = rangeFromCoeffs(crCoeffs, quota18, groupMax18, unitLedger);
    const pRange = rangeFromCoeffs(pCoeffs, quota18, groupMax18, unitLedger);
    const cRange = rangeFromCoeffs(cCoeffs, quota18, groupMax18, unitLedger);
    if (!pRange || !cRange) return null;

    const isTimeOfDay = /\b(?:hour|weekday)\s*\(/.test(src);
    const pLabel = crRange ? '缓存未命中输入' : '输入';
    const items = [];
    for (const [label, range] of [
      ...(crRange ? [['缓存命中输入', crRange]] : []),
      [pLabel, pRange],
      ['输出', cRange],
    ]) {
      const minText = formatCreditNumber(range.min);
      const maxText = formatCreditNumber(range.max);
      let display;
      if (range.min === range.max) {
        display = `${label}每百万 tokens ${minText} 积分`;
      } else if (isTimeOfDay) {
        display = `${label}每百万 tokens，空闲 ${minText} 积分，高峰 ${maxText} 积分`;
      } else {
        display = `${label}每百万 tokens ${minText} ~ ${maxText} 积分`;
      }
      items.push({
        unit: '百万 tokens',
        component: label,
        minLedgerUnits: range.min.toString(),
        maxLedgerUnits: range.max.toString(),
        display,
      });
    }
    return items;
  }

  if (operation === 'image_generation') {
    const imgCoeffs = [
      ...collectMultiplierCoeffs(src, /u\(\s*"image_count"\s*\)\s*\*\s*/),
    ];
    for (const fm of src.matchAll(/fixed\(\s*(\d+(?:\.\d+)?)\s*\)/g)) {
      imgCoeffs.push(fm[1]);
    }
    const range = rangeFromCoeffs(imgCoeffs, quota18, groupMax18, unitLedger);
    if (!range) return null;
    const minText = formatCreditNumber(range.min);
    const maxText = formatCreditNumber(range.max);
    return [{
      unit: '张',
      minLedgerUnits: range.min.toString(),
      maxLedgerUnits: range.max.toString(),
      display: range.min === range.max
        ? `${minText} 积分 / 张`
        : `${minText} ~ ${maxText} 积分 / 张`,
    }];
  }

  if (operation === 'video_generation') {
    const secCoeffs = collectMultiplierCoeffs(src, /u\(\s*"seconds"\s*\)\s*\*\s*/);
    const secRange = rangeFromCoeffs(secCoeffs, quota18, groupMax18, unitLedger);
    if (secRange) {
      const minText = formatCreditNumber(secRange.min);
      const maxText = formatCreditNumber(secRange.max);
      return [{
        unit: '秒',
        minLedgerUnits: secRange.min.toString(),
        maxLedgerUnits: secRange.max.toString(),
        display: secRange.min === secRange.max
          ? `${minText} 积分 / 秒`
          : `${minText} ~ ${maxText} 积分 / 秒`,
      }];
    }
    const tokCoeffs = [...src.matchAll(/u\(\s*"tokens"\s*\)\s*\*\s*(\d+(?:\.\d+)?)\s*\/\s*1000000/g)].map((m) => m[1]);
    const tokRange = rangeFromCoeffs(tokCoeffs, quota18, groupMax18, unitLedger);
    if (tokRange) {
      const minText = formatCreditNumber(tokRange.min);
      const maxText = formatCreditNumber(tokRange.max);
      return [{
        unit: '百万 tokens',
        minLedgerUnits: tokRange.min.toString(),
        maxLedgerUnits: tokRange.max.toString(),
        display: tokRange.min === tokRange.max
          ? `${minText} 积分 / 百万 tokens`
          : `${minText} ~ ${maxText} 积分 / 百万 tokens`,
      }];
    }
  }

  return null;
}

export async function readNativePricingSnapshot(baseUrl, fetchImpl = fetch) {
  const cleanBase = typeof baseUrl === 'string' ? baseUrl.trim().replace(/\/+$/, '') : '';
  if (!cleanBase) return null;
  const cached = snapshotCache.get(cleanBase);
  if (cached && Date.now() - cached.ts < NATIVE_CACHE_TTL_MS) {
    return cached.snapshot;
  }
  try {
    const [statusRes, pricingRes] = await Promise.all([
      fetchImpl(`${cleanBase}/api/status`, {
        headers: { accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      }),
      fetchImpl(`${cleanBase}/api/pricing`, {
        headers: { accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      }),
    ]);
    if (!statusRes.ok || !pricingRes.ok) return null;
    const [statusPayload, pricingPayload] = await Promise.all([
      statusRes.json(),
      pricingRes.json(),
    ]);
    const quotaPerUnit = statusPayload?.data?.quota_per_unit;
    const groupRatios = pricingPayload?.group_ratio ?? {};
    const rows = Array.isArray(pricingPayload?.data) ? pricingPayload.data : [];
    if (!quotaPerUnit || !rows.length) return null;

    let groupMax = 1;
    for (const val of Object.values(groupRatios)) {
      const n = Number(val);
      if (Number.isFinite(n) && n > groupMax) groupMax = n;
    }
    const exprByModel = new Map();
    for (const row of rows) {
      if (typeof row?.model_name === 'string' && typeof row?.billing_expr === 'string') {
        exprByModel.set(row.model_name, row.billing_expr);
      }
    }
    const snapshot = {
      quotaPerUnit: String(quotaPerUnit),
      groupMaxRatio: String(groupMax),
      exprByModel,
    };
    snapshotCache.set(cleanBase, { ts: Date.now(), snapshot });
    return snapshot;
  } catch {
    return null;
  }
}
