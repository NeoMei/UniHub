import { readRouterCatalog } from '../commerce/router-catalog.js';
import { computeMinLedgerUnits } from '../commerce/validation.js';
import { applyDeclarativeSeed } from './apply-seed.js';
import { buildShiboRoutes } from './tender.js';

export const APIROUTER_APP_ID = 'c8d4e520-7a1b-4c9f-8e34-6b2d91f428cd';
export const APIROUTER_APP_NAME = 'APIRouter';
export const APIROUTER_APP_DESCRIPTION = '百源 · 统一商业数据 API 与 MCP 工具服务网关：一把 uh_live_ 令牌直连 REST API (/v1/*) 与 Streamable HTTP MCP (/mcp) (https://apirouter.quukk.com)';

export const APIROUTER_REDIRECT_URIS = Object.freeze([
  'https://apirouter.quukk.com/',
  'https://apirouter.quukk.com',
  'https://apirouter.quukk.com/docs/',
  'https://apirouter.quukk.com/docs',
  'https://apirouter.quukk.com/brand/',
  'https://apirouter.quukk.com/en/',
  'https://apirouter.quukk.com/en/docs/',
  'https://apirouter.quukk.com/en/brand/',
  'https://apirouter.quukk.com/api/auth/unihub/callback',
  'http://127.0.0.1:14200/',
  'http://127.0.0.1:14200/docs/',
  'http://127.0.0.1:14200/api/auth/unihub/callback',
  'http://localhost:14200/',
  'http://localhost:14200/docs/',
]);

export const APIROUTER_TIER_ENTITLEMENTS = Object.freeze({
  free: Object.freeze([
    'tier=free',
    'quota:max_api_keys=5',
    'quota:rpm_tier=standard',
    'quota:concurrency_tier=standard',
    'quota:log_retention_days=7',
    'feature:rest_json_api=true',
    'feature:streamable_http_mcp=true',
    'feature:response_cache=true',
    'feature:coalesced_ai_polling=true',
  ]),
  plus: Object.freeze([
    'tier=plus',
    'quota:max_api_keys=10',
    'quota:rpm_tier=elevated',
    'quota:concurrency_tier=elevated',
    'quota:log_retention_days=30',
    'feature:rest_json_api=true',
    'feature:streamable_http_mcp=true',
    'feature:response_cache=true',
    'feature:coalesced_ai_polling=true',
    'feature:pack_member_discount=true',
  ]),
  pro: Object.freeze([
    'tier=pro',
    'quota:max_api_keys=25',
    'quota:rpm_tier=high',
    'quota:concurrency_tier=high',
    'quota:log_retention_days=90',
    'feature:rest_json_api=true',
    'feature:streamable_http_mcp=true',
    'feature:response_cache=true',
    'feature:coalesced_ai_polling=true',
    'feature:pack_member_discount=true',
  ]),
  max: Object.freeze([
    'tier=max',
    'quota:max_api_keys=50',
    'quota:rpm_tier=priority',
    'quota:concurrency_tier=priority',
    'quota:log_retention_days=365',
    'feature:rest_json_api=true',
    'feature:streamable_http_mcp=true',
    'feature:response_cache=true',
    'feature:coalesced_ai_polling=true',
    'feature:priority_routing=true',
    'feature:pack_member_discount=true',
  ]),
  enterprise: Object.freeze([
    'tier=enterprise',
    'quota:max_api_keys=100',
    'quota:rpm_tier=enterprise',
    'quota:concurrency_tier=enterprise',
    'quota:log_retention_days=365',
    'feature:rest_json_api=true',
    'feature:streamable_http_mcp=true',
    'feature:response_cache=true',
    'feature:coalesced_ai_polling=true',
    'feature:priority_routing=true',
    'feature:shared_credit_pool=true',
    'feature:member_cycle_limits=true',
    'feature:audit_log=true',
  ]),
});

export const APIROUTER_DEFAULT_MULTIPLIER = '2.00';

export function buildAPIRouterCards(isUs = false) {
  const personalCards = [
    {
      tierId: 'pack_3000',
      tierRank: 10,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 599 : 3900,
        memberPriceMinor: isUs ? 499 : 3300,
        packCredits: 3000,
        validDays: 30,
        packEligibility: 'any_user',
      },
      display: {
        name: '轻量尝鲜 Token 包 · 3,000 积分',
        description: '免订阅即买即用，一键签发 uh_live_ 密钥直连百源 REST API 与 MCP 工具服务，30 天有效',
        benefits: [
          '3,000 百源通用 API / MCP 积分（约可调用 150 次标准商业数据接口）',
          '同时通行 /v1/* REST JSON 接口与 /mcp Streamable HTTP 智能体工具服务',
          '有效订阅会员专享约 8.5 折加购价，调用异常 100% 自动退回预扣积分',
        ],
      },
    },
    {
      tierId: 'pack_10000',
      tierRank: 20,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 1799 : 11800,
        memberPriceMinor: isUs ? 1549 : 10200,
        packCredits: 10000,
        validDays: 90,
        packEligibility: 'any_user',
      },
      display: {
        name: '主力开发 Token 包 · 10,000 积分',
        description: '面向 AI 智能体 MCP 挂载、日常商机检索与企业画像自动化脚本主力额度包，90 天有效',
        benefits: [
          '10,000 百源通用 API / MCP 积分（约可调用 500 次标准商业数据接口）',
          '有效订阅会员专享约 8.6 折加购优惠',
          '不限会员状态即买即用，支持 SuperWagie / Cursor / Claude Desktop 即插即用',
        ],
      },
    },
    {
      tierId: 'pack_50000',
      tierRank: 30,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 8299 : 54800,
        memberPriceMinor: isUs ? 7299 : 47800,
        packCredits: 50000,
        validDays: 365,
        packEligibility: 'any_user',
      },
      display: {
        name: '专业长效 Token 包 · 50,000 积分',
        description: '高频招投标情报分析、结构化评标抽取与客户供应商图谱数据管线储备，365 天长效有效',
        benefits: [
          '50,000 百源通用 API / MCP 积分（约可调用 2,500 次标准商业数据接口）',
          '有效订阅会员专享约 8.7 折加购优惠',
          '全年 365 天长效不过期，不随月度订阅周期清零，独立批次先到期先扣',
        ],
      },
    },
    {
      tierId: 'pack_200000',
      tierRank: 35,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 31900 : 208000,
        memberPriceMinor: isUs ? 27900 : 184000,
        packCredits: 200000,
        validDays: 365,
        packEligibility: 'any_user',
      },
      display: {
        name: '旗舰海量 Token 包 · 200,000 积分',
        description: '规模化企业应用后端、多智能体并发调研与全行业商业数据监测海量储备，365 天有效',
        benefits: [
          '200,000 百源通用 API / MCP 积分（约可调用 10,000 次标准商业数据接口）',
          '有效订阅会员专享立省 ¥240（约 8.8 折）',
          '365 天超长有效期，内置 Singleflight 高并发合并与逐笔 Hold 对账',
        ],
      },
    },
    {
      tierId: 'plus_monthly',
      tierRank: 40,
      productType: 'membership',
      rule: {
        billingCycle: 'monthly',
        priceMinor: isUs ? 749 : 4900,
        recurringPriceMinor: isUs ? 599 : 3900,
        baseCredits: 3200,
        bonusCredits: 800,
        entitlementKeys: [...APIROUTER_TIER_ENTITLEMENTS.plus],
      },
      display: {
        name: '百源 Plus 月卡',
        description: '面向个人开发者与桌面智能体日常 MCP 工具调用，每月定额发放 4,000 API / MCP 积分',
        benefits: [
          '每月 3,200 基础 + 800 赠送积分（共 4,000 积分，约可调用 200 次标准接口）',
          'REST JSON (/v1/*) 与 Streamable HTTP MCP (/mcp) 双协议通行，最多 10 个活跃 API Key',
          '全量开放 14 项招投标检索、评标解析与企业画像工具，加购 Token 包享会员折扣',
        ],
      },
    },
    {
      tierId: 'plus_yearly',
      tierRank: 45,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 6499 : 42900,
        recurringPriceMinor: isUs ? 5999 : 39900,
        baseCredits: 3200,
        bonusCredits: 800,
        entitlementKeys: [...APIROUTER_TIER_ENTITLEMENTS.plus],
      },
      display: {
        name: '百源 Plus 年卡',
        description: '分 12 期按月发放 4,000 API / MCP 积分，个人常驻商机盯盘与办公智能体高性价比方案',
        benefits: [
          '连续 12 个月每月 4,000 积分（全年共 48,000 积分，约 2,400 次标准调用），年付比连续包月更省',
          '支持随时按未用基础积分精确折算升级至 Pro / Max 档位',
          '最多 10 个活跃 API Key 与 30 天调用审计，加购 Token 包享会员专享优惠',
        ],
      },
    },
    {
      tierId: 'pro_monthly',
      tierRank: 60,
      productType: 'membership',
      rule: {
        billingCycle: 'monthly',
        priceMinor: isUs ? 2499 : 15900,
        recurringPriceMinor: isUs ? 2099 : 13500,
        baseCredits: 11500,
        bonusCredits: 3000,
        entitlementKeys: [...APIROUTER_TIER_ENTITLEMENTS.pro],
      },
      display: {
        name: '百源 Pro 月卡',
        description: '主推方案：面向业务系统开发、深度竞品中标分析与高频 AI 智能体商业情报工作流',
        benefits: [
          '每月 11,500 基础 + 3,000 赠送积分（共 14,500 积分，约可调用 725 次标准接口）',
          '高并发 RPM 配额，最多 25 个分环境 API Key 与 90 天逐笔预扣结算明细',
          '畅享结构化评标报价、AI 语义找标、客商关系图谱与关键联系人直查，加购享会员折扣',
        ],
      },
    },
    {
      tierId: 'pro_yearly',
      tierRank: 65,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 22900 : 148000,
        recurringPriceMinor: isUs ? 21400 : 139900,
        baseCredits: 11500,
        bonusCredits: 3000,
        entitlementKeys: [...APIROUTER_TIER_ENTITLEMENTS.pro],
      },
      display: {
        name: '百源 Pro 年卡',
        description: '核心开发者与咨询顾问主力年付方案，分 12 期按月发放 14,500 API / MCP 积分',
        benefits: [
          '连续 12 个月每月 14,500 积分（全年共 174,000 积分，约 8,700 次标准调用），年付月均大幅立省',
          '高并发网关限流配额、25 个活跃 API Key 与 90 天账务追溯',
          '全年锁定会员资格，随时加购长效 Token 包均享会员专享折上折',
        ],
      },
    },
    {
      tierId: 'max_monthly',
      tierRank: 80,
      productType: 'membership',
      rule: {
        billingCycle: 'monthly',
        priceMinor: isUs ? 6999 : 45900,
        recurringPriceMinor: isUs ? 5999 : 38900,
        baseCredits: 34800,
        bonusCredits: 8700,
        entitlementKeys: [...APIROUTER_TIER_ENTITLEMENTS.max],
      },
      display: {
        name: '百源 Max 月卡',
        description: '旗舰高吞吐档位：支撑生产级 SaaS 数据同步、多 Agent 并行商业尽调与全量图谱挖掘',
        benefits: [
          '每月 34,800 基础 + 8,700 赠送积分（共 43,500 积分，约可调用 2,175 次标准接口）',
          '优先通道调度与高并发保障，最多 50 个 API Key 与 365 天完整日志留存',
          '加购全系海量 Token 包享会员专享最低价',
        ],
      },
    },
    {
      tierId: 'max_yearly',
      tierRank: 85,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 65900 : 428000,
        recurringPriceMinor: isUs ? 63900 : 418000,
        baseCredits: 34800,
        bonusCredits: 8700,
        entitlementKeys: [...APIROUTER_TIER_ENTITLEMENTS.max],
      },
      display: {
        name: '百源 Max 年卡',
        description: '重度商业数据集成与智能体工作室年度旗舰方案，分 12 期按月发放 43,500 API / MCP 积分',
        benefits: [
          '连续 12 个月每月 43,500 积分（全年共 522,000 积分，约 26,100 次标准调用），全天候高并发优先路由',
          '最多 50 个活跃 API Key 与 365 天完整二阶段账本追溯',
          '全年享海量 Token 加量包会员最低折扣',
        ],
      },
    },
  ];

  const enterpriseCards = [
    {
      tierId: 'ent_seat_monthly',
      tierRank: 100,
      productType: 'membership',
      rule: {
        billingCycle: 'monthly',
        priceMinor: isUs ? 2599 : 16800,
        baseCredits: 12800,
        bonusCredits: 3200,
        entitlementKeys: [...APIROUTER_TIER_ENTITLEMENTS.enterprise],
      },
      display: {
        name: '企业商业数据 Token 席位（月付）',
        description: '按席位订阅团队共享 API / MCP 积分池，统一管控业务研发与员工智能体的数据调用密钥与限额',
        benefits: [
          '每席每月 12,800 基础 + 3,200 赠送积分（共 16,000 积分，约 800 次标准调用）注入企业百源共享池',
          '按成员精准分配席位、独立签发/吊销专属 uh_live_ Key 并设定成员周期消费上限',
          '企业级高并发 REST / MCP 吞吐、分组治理与逐笔可审计对账单',
        ],
      },
    },
    {
      tierId: 'ent_seat_yearly',
      tierRank: 110,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 27900 : 180000,
        baseCredits: 12800,
        bonusCredits: 3200,
        entitlementKeys: [...APIROUTER_TIER_ENTITLEMENTS.enterprise],
      },
      display: {
        name: '企业商业数据 Token 席位（年付）',
        description: '年度企业产研与市场情报团队合同价，12 期按月向企业共享池发放积分，支持随时增席自动折算',
        benefits: [
          '连续 12 个月每席发放 16,000 共享积分（全年每席共 192,000 积分，约 9,600 次标准调用）',
          '中途增购席位自动按剩余周期精确折算补差并即时补发当期共享积分',
          '离职或调岗收回席位后对应成员 API Key 即刻失效，保障企业数据凭据安全',
        ],
      },
    },
    {
      tierId: 'ent_pack_50000',
      tierRank: 150,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 7299 : 47800,
        packCredits: 50000,
        validDays: 180,
        packEligibility: 'active_member',
      },
      display: {
        name: '企业共享池 Token 加量包 · 50,000 积分',
        description: '投标旺季盯盘、行业专项调研与批量企业画像同步补充包，180 天有效',
        benefits: [
          '50,000 通用 API / MCP 积分直接注入企业百源共享池（约 2,500 次标准调用）',
          '所有已分配百源席位的团队成员共用，独立 180 天有效期、先到期先扣',
        ],
      },
    },
    {
      tierId: 'ent_pack_200000',
      tierRank: 160,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 27900 : 184000,
        packCredits: 200000,
        validDays: 365,
        packEligibility: 'active_member',
      },
      display: {
        name: '企业共享池海量 Token 包 · 200,000 积分',
        description: '规模化企业后端与多团队智能体高性价比年度共享商业数据额度储备，365 天有效',
        benefits: [
          '200,000 通用 API / MCP 积分注入企业共享池（约 10,000 次标准调用）',
          '全团队授权席位共享调用，全年 365 天有效、先到期先扣',
        ],
      },
    },
  ];

  return { personalCards, enterpriseCards };
}

export function buildAPIRouterRoutes(isUs = false) {
  return buildShiboRoutes(isUs).map((route) => ({
    ...route,
    unihubMultiplier: APIROUTER_DEFAULT_MULTIPLIER,
  }));
}

export function isAPIRouterCatalogRoute(route) {
  return route?.meterVersion === 'm_apir_dynamic_v1'
    || route?.routerRateVersion === 'r_apir_dynamic_v1'
    || route?.operation === 'api_call';
}

/**
 * Merge deterministic 14-route baseline with live metered API/MCP routes discovered from
 * APIRouter's `/api/internal/unihub/route-catalog` while strictly excluding non-APIRouter LLM routes.
 */
export function mergeAPIRouterCatalogRoutes(baselineRoutes, liveRoutes = [], { creditsPerCurrency = 100 } = {}) {
  if (!Array.isArray(liveRoutes) || liveRoutes.length === 0) {
    return baselineRoutes.map((r) => ({ ...r }));
  }

  const liveByRouteId = new Map();
  for (const item of liveRoutes) {
    if (!item || typeof item.routeId !== 'string' || !isAPIRouterCatalogRoute(item)) continue;
    liveByRouteId.set(item.routeId, item);
  }

  const merged = [];
  const seen = new Set();

  for (const base of baselineRoutes) {
    const live = liveByRouteId.get(base.routeId);
    let candidate = { ...base };
    if (live) {
      const mult = String(base.unihubMultiplier ?? APIROUTER_DEFAULT_MULTIPLIER);
      const minQty = String(live.minBillableQty ?? base.minBillableQty ?? '1');
      const minUnits = computeMinLedgerUnits({
        baseAmountDecimal: String(live.baseAmountDecimal),
        unihubMultiplier: mult,
        creditsPerCurrency,
        minBillableQty: minQty,
      });
      if (minUnits !== null && minUnits >= 1n) {
        candidate = {
          modelId: live.modelId,
          routeId: live.routeId,
          operation: live.operation,
          unit: live.unit,
          minBillableQty: minQty,
          meterVersion: live.meterVersion,
          routerRateVersion: live.routerRateVersion,
          baseAmountDecimal: String(live.baseAmountDecimal),
          unihubMultiplier: mult,
        };
      }
    }
    merged.push(candidate);
    seen.add(candidate.routeId);
  }

  const extraLive = [...liveByRouteId.values()]
    .filter((item) => !seen.has(item.routeId))
    .sort((a, b) => a.routeId.localeCompare(b.routeId));

  for (const item of extraLive) {
    if (merged.length >= 200) break;
    const mult = APIROUTER_DEFAULT_MULTIPLIER;
    const minQty = String(item.minBillableQty ?? '1');
    const minUnits = computeMinLedgerUnits({
      baseAmountDecimal: String(item.baseAmountDecimal),
      unihubMultiplier: mult,
      creditsPerCurrency,
      minBillableQty: minQty,
    });
    if (minUnits === null || minUnits < 1n) continue;
    merged.push({
      modelId: item.modelId,
      routeId: item.routeId,
      operation: item.operation,
      unit: item.unit,
      minBillableQty: minQty,
      meterVersion: item.meterVersion,
      routerRateVersion: item.routerRateVersion,
      baseAmountDecimal: String(item.baseAmountDecimal),
      unihubMultiplier: mult,
    });
    seen.add(item.routeId);
  }

  return merged;
}

export async function seedAPIRouter(pool, {
  operatorUserId,
  region,
  currency,
  appId = process.env.APIROUTER_APP_ID || APIROUTER_APP_ID,
  syncAppDescription = true,
  mergeRedirectUris = true,
  discoverLiveRoutes = true,
  apiRouterCatalogUrl = process.env.APIROUTER_ROUTE_CATALOG_URL,
  apiRouterCatalogToken = process.env.APIROUTER_ROUTE_CATALOG_TOKEN ?? process.env.UNIHUB_GATEWAY_SERVICE_TOKEN,
  catalogReader = readRouterCatalog,
}) {
  const isUs = region === 'us';
  // 1 CNY = 100 credits; with unihubMultiplier = 2.00, standard 20 credits/call = 0.20 CNY retail base (~5.4x of 0.03704 CNY upstream cost)
  const creditsPerCurrency = isUs ? 700 : 100;
  const { personalCards, enterpriseCards } = buildAPIRouterCards(isUs);
  let routes = buildAPIRouterRoutes(isUs);

  if (discoverLiveRoutes && apiRouterCatalogUrl) {
    try {
      const liveCatalog = await catalogReader({
        appId,
        kind: 'personal',
        region,
        currency,
        gateway: 'apirouter',
        apiRouterCatalogUrl,
        apiRouterCatalogToken,
      });
      if (Array.isArray(liveCatalog?.routes) && liveCatalog.routes.length > 0) {
        routes = mergeAPIRouterCatalogRoutes(routes, liveCatalog.routes, { creditsPerCurrency });
      }
    } catch {
      // Fall back cleanly to deterministic 14-route baseline when APIRouter is offline.
    }
  }

  return applyDeclarativeSeed(pool, {
    appId,
    appName: APIROUTER_APP_NAME,
    appDescription: APIROUTER_APP_DESCRIPTION,
    redirectUris: [...APIROUTER_REDIRECT_URIS],
    operatorUserId,
    region,
    currency,
    creditsPerCurrency,
    personalCards,
    enterpriseCards,
    routes,
    replaceCards: true,
    syncAppDescription,
    mergeRedirectUris,
  });
}
