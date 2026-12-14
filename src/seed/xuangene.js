import { deepSeekFlashRoute, deepSeekProRoute } from '../commerce/deepseek-pricing.js';
import { readRouterCatalog } from '../commerce/router-catalog.js';
import { computeMinLedgerUnits } from '../commerce/validation.js';
import { applyDeclarativeSeed } from './apply-seed.js';

export const XUANGENE_APP_ID = '44b9d50e-5d24-42e4-9fd6-b9ed91a48cec';
export const XUANGENE_APP_NAME = 'XuanGene';
export const XUANGENE_APP_DESCRIPTION =
  '璇玑 · 事件驱动的多机多智能体工作流引擎：编排智能体、脚本与人工审批，让多台机器像一支团队一样协作 (https://www.xuangene.com)';

export const XUANGENE_DEFAULT_REDIRECT_URIS = Object.freeze([
  'https://www.xuangene.com/api/auth/unihub/callback',
  'https://www.xuangene.com/auth/unihub/callback',
  'https://www.xuangene.com/',
  'https://www.xuangene.com',
  'https://xuangene.com/api/auth/unihub/callback',
  'https://xuangene.com/',
  'https://192.168.3.14:3000',
  'https://192.168.3.14:3000/api/auth/unihub/callback',
  'http://localhost:3000',
  'http://localhost:3000/',
  'http://localhost:3000/api/auth/unihub/callback',
  'http://localhost:3000/auth/unihub/callback',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:3000/',
  'http://127.0.0.1:3000/api/auth/unihub/callback',
  'http://127.0.0.1:3000/auth/unihub/callback',
]);

export const XUANGENE_TIER_ENTITLEMENTS = Object.freeze({
  free: Object.freeze([
    'tier=free',
    'quota:max_machines=2',
    'quota:max_workflows=3',
    'quota:max_concurrent_runs=1',
    'quota:max_monthly_runs=50',
    'quota:max_autopilots=1',
    'quota:max_artifact_storage_mb=500',
    'quota:max_artifact_file_mb=20',
    'quota:max_bandwidth_gb=2',
    'quota:history_days=7',
    'quota:max_access_tokens=1',
    'feature:human_approval=true',
    'feature:danger_command_guard=true',
  ]),
  plus: Object.freeze([
    'tier=plus',
    'quota:max_machines=5',
    'quota:max_workflows=15',
    'quota:max_concurrent_runs=3',
    'quota:max_monthly_runs=500',
    'quota:max_autopilots=5',
    'quota:max_artifact_storage_mb=3072',
    'quota:max_artifact_file_mb=50',
    'quota:max_bandwidth_gb=20',
    'quota:history_days=90',
    'quota:max_access_tokens=5',
    'feature:human_approval=true',
    'feature:danger_command_guard=true',
    'feature:subworkflow_reuse=true',
    'feature:pack_member_discount=true',
  ]),
  pro: Object.freeze([
    'tier=pro',
    'quota:max_machines=15',
    'quota:max_workflows=unlimited',
    'quota:max_concurrent_runs=10',
    'quota:max_monthly_runs=3000',
    'quota:max_autopilots=30',
    'quota:max_artifact_storage_mb=15360',
    'quota:max_artifact_file_mb=100',
    'quota:max_bandwidth_gb=60',
    'quota:history_days=unlimited',
    'quota:max_access_tokens=20',
    'feature:human_approval=true',
    'feature:danger_command_guard=true',
    'feature:subworkflow_reuse=true',
    'feature:template_publish=true',
    'feature:webhook_trigger=true',
    'feature:approval_timeout_policy=true',
    'feature:pack_member_discount=true',
  ]),
  enterprise: Object.freeze([
    'tier=enterprise',
    'quota:max_machines=unlimited',
    'quota:max_workflows=unlimited',
    'quota:max_concurrent_runs_per_seat=5',
    'quota:max_monthly_runs=unlimited',
    'quota:max_autopilots=unlimited',
    'quota:max_artifact_storage_mb_per_seat=30720',
    'quota:max_artifact_file_mb=200',
    'quota:max_bandwidth_gb_per_seat=100',
    'quota:history_days=unlimited',
    'quota:max_access_tokens=unlimited',
    'feature:human_approval=true',
    'feature:danger_command_guard=true',
    'feature:subworkflow_reuse=true',
    'feature:template_publish=true',
    'feature:webhook_trigger=true',
    'feature:approval_timeout_policy=true',
    'feature:shared_machine_pool=true',
    'feature:shared_skill_library=true',
    'feature:multi_stage_approval=true',
    'feature:member_cycle_limits=true',
    'feature:audit_log=true',
  ]),
});

export function buildXuanGeneCards(isUs = false) {
  const personalCards = [
    {
      tierId: 'plus_monthly',
      tierRank: 20,
      productType: 'membership',
      rule: {
        billingCycle: 'monthly',
        priceMinor: isUs ? 699 : 3900,
        recurringPriceMinor: isUs ? 599 : 3200,
        baseCredits: 600,
        bonusCredits: 150,
        entitlementKeys: [...XUANGENE_TIER_ENTITLEMENTS.plus],
      },
      display: {
        name: '璇玑 Plus 月卡',
        description: '适合个人开发者与一人公司多机巡检、日常自动化流水线与子流程复用',
        benefits: [
          '支持 5 台在线机器（Win/macOS/Linux）、15 条活跃工作流、3 路并发与 500 次/月运行',
          '含 5 个 Autopilot 定时任务，解锁子流程嵌套与压缩包跨环境导入导出',
          '每月 600 基础 + 150 赠送积分（共 750 积分），支持流程内云端智能体聊天节点调用',
          '含 3 GB 产物归档（单文件 50 MB）、20 GB/月传输流量、90 天轨迹/版本回溯与加量包 8 折起',
        ],
      },
    },
    {
      tierId: 'plus_yearly',
      tierRank: 25,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 5999 : 34900,
        recurringPriceMinor: isUs ? 5399 : 31900,
        baseCredits: 600,
        bonusCredits: 150,
        entitlementKeys: [...XUANGENE_TIER_ENTITLEMENTS.plus],
      },
      display: {
        name: '璇玑 Plus 年卡',
        description: '分 12 期按月发放 750 智能体积分，高性价比常驻你的跨机自动化工作流引擎',
        benefits: [
          '支持 5 台在线机器、15 条活跃工作流、3 路并发、500 次/月运行与 5 个定时任务',
          '连续 12 个月每月发放 750 积分（全年共 9,000 积分），年付折合月均大幅节省',
          '含 3 GB 产物归档、20 GB/月流量、90 天版本回溯、子流程复用与加量包会员优惠',
        ],
      },
    },
    {
      tierId: 'pro_monthly',
      tierRank: 40,
      productType: 'membership',
      rule: {
        billingCycle: 'monthly',
        priceMinor: isUs ? 1499 : 8900,
        recurringPriceMinor: isUs ? 1299 : 7500,
        baseCredits: 1450,
        bonusCredits: 350,
        entitlementKeys: [...XUANGENE_TIER_ENTITLEMENTS.pro],
      },
      display: {
        name: '璇玑 Pro 月卡',
        description: '面向重度自动化工程师与多机研发流水线，不限工作流条数并解锁模板与 Webhook 触发',
        benefits: [
          '支持 15 台在线机器、不限工作流条数、10 路并发、3,000 次/月运行与 30 个定时任务',
          '解锁模板沉淀发布、Webhook 外部事件触发、审批超时自定义策略与 20 个 Access Token',
          '每月 1,450 基础 + 350 赠送积分（共 1,800 积分），畅享全系主流云端聊天模型',
          '含 15 GB 产物归档（单文件 100 MB）、60 GB/月传输流量与永久运行轨迹/版本回溯',
        ],
      },
    },
    {
      tierId: 'pro_yearly',
      tierRank: 45,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 13499 : 81900,
        recurringPriceMinor: isUs ? 12499 : 75900,
        baseCredits: 1450,
        bonusCredits: 350,
        entitlementKeys: [...XUANGENE_TIER_ENTITLEMENTS.pro],
      },
      display: {
        name: '璇玑 Pro 年卡',
        description: '全年 21,600 智能体积分分月到账，打造高韧性全自动跨平台多机生产线',
        benefits: [
          '支持 15 台在线机器、不限工作流条数、10 路并发、3,000 次/月运行与 30 个定时任务',
          '连续 12 个月每月发放 1,800 积分（全年共 21,600 积分），支持永久版本与运行轨迹归档',
          '解锁流程模板发布、Webhook 触发、审批超时策略、15 GB 产物归档与加量包 8 折起',
        ],
      },
    },
    {
      tierId: 'pack_1000',
      tierRank: 70,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 399 : 2500,
        memberPriceMinor: isUs ? 319 : 2000,
        packCredits: 1000,
        validDays: 30,
        packEligibility: 'any_user',
      },
      display: {
        name: '智能体体验包 · 1,000 积分',
        description: '免订阅即买即用，随时为璇玑工作流中的云端智能体节点补充对话与报告算力，30 天有效',
        benefits: [
          '1,000 璇玑云端智能体积分，覆盖全系已接入聊天模型',
          '有效会员专享 8 折加购优惠',
          '不限会员资格，独立批次先到期先扣',
        ],
      },
    },
    {
      tierId: 'pack_5000',
      tierRank: 80,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 1899 : 11800,
        memberPriceMinor: isUs ? 1499 : 9600,
        packCredits: 5000,
        validDays: 90,
        packEligibility: 'any_user',
      },
      display: {
        name: '流水线加速包 · 5,000 积分',
        description: '适合高频定时巡检分析、批量内容生产与多智能体深度协作，90 天有效',
        benefits: [
          '5,000 璇玑云端智能体积分，支持所有已发布聊天模型路由',
          '有效会员专享约 8.1 折加购优惠',
          '独立 90 天有效期，先到期先扣',
        ],
      },
    },
    {
      tierId: 'pack_20000',
      tierRank: 90,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 6999 : 44800,
        memberPriceMinor: isUs ? 5599 : 36800,
        packCredits: 20000,
        validDays: 365,
        packEligibility: 'any_user',
      },
      display: {
        name: '年度算力加油包 · 20,000 积分',
        description: '重度多机智能体流水线超值长效补充包，365 天有效、全年随用随扣',
        benefits: [
          '20,000 璇玑云端智能体积分，单价最优',
          '有效会员专享约 8.2 折加购优惠',
          '长达 365 天有效期，先到期先扣',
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
        priceMinor: isUs ? 2299 : 13900,
        baseCredits: 2500,
        bonusCredits: 700,
        entitlementKeys: [...XUANGENE_TIER_ENTITLEMENTS.enterprise],
      },
      display: {
        name: '璇玑企业席位 · 月付',
        description: '按席位开通企业共享机器池、共享模板与 Skill 库、多级审批与高危命令全量审计',
        benefits: [
          '不限在线机器数、工作流条数、月运行次数与定时任务，每席叠加 5 路共享并发运行',
          '每席每月 2,500 基础 + 700 赠送积分（共 3,200 积分）注入企业共享池',
          '每席含 30 GB 共享产物归档（单文件 200 MB）与 100 GB/月共享流量，永久轨迹留痕',
          '解锁团队共享 Skill/模板库、多级与角色审批流、成员周期额度管控及高危命令审计日志',
        ],
      },
    },
    {
      tierId: 'ent_seat_yearly',
      tierRank: 110,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 22990 : 139000,
        baseCredits: 2500,
        bonusCredits: 700,
        entitlementKeys: [...XUANGENE_TIER_ENTITLEMENTS.enterprise],
      },
      display: {
        name: '璇玑企业席位 · 年付',
        description: '年度企业席位合同价（买 10 个月享全年），分 12 期按月注入企业共享积分池',
        benefits: [
          '每席全年共 38,400 企业共享积分（3,200/月），支持中途增席按剩余周期自动折算',
          '不限机器池、工作流、运行次数与定时任务，每席叠加 5 路并发与 30 GB 共享产物存储',
          '完整包含共享 Skill/模板库、多级审批、成员周期限额与高危命令全量审计日志',
        ],
      },
    },
    {
      tierId: 'ent_pack_30000',
      tierRank: 150,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 8299 : 54800,
        packCredits: 30000,
        validDays: 180,
        packEligibility: 'active_member',
      },
      display: {
        name: '企业共享池加量包 · 30,000 积分',
        description: '团队大促发布、集中巡检与批量智能体报告任务专项补充，180 天有效',
        benefits: [
          '30,000 智能体积分直接注入企业共享积分池',
          '全团队已分配璇玑席位成员共用，独立 180 天有效期、先到期先扣',
        ],
      },
    },
  ];

  return { personalCards, enterpriseCards };
}

const XUANGENE_EXCLUDED_CHAT_MODELS = new Set([
  'qwen-vl-ocr',
]);

function isApiRouterRoute(route) {
  return route?.meterVersion === 'm_apir_dynamic_v1'
    || route?.routerRateVersion === 'r_apir_dynamic_v1'
    || route?.operation === 'api_call';
}

/**
 * Deterministic chat-only baseline routes for XuanGene workflow Agent nodes.
 * XuanGene only consumes chat completion models (no OCR/ASR/TTS/embedding/image/video).
 */
export function buildXuanGeneRoutes(isUs = false) {
  if (!isUs) {
    return [
      { ...deepSeekFlashRoute },
      { ...deepSeekProRoute },
    ];
  }
  return [
    {
      modelId: 'deepseek-flash',
      routeId: 'deepseek:deepseek-flash',
      operation: 'chat',
      unit: '1K tokens',
      minBillableQty: '0.001',
      meterVersion: 'deepseek-v4.1-flash-chat-v1',
      routerRateVersion: 'deepseek-v4.1-flash-us-20261017-v1',
      baseAmountDecimal: '0.0012',
      unihubMultiplier: '1.10',
    },
  ];
}

/**
 * Merge deterministic chat baseline routes with live canonical chat models
 * discovered from LLMRouter, strictly keeping `operation === 'chat'` models
 * and excluding specialized OCR routes, APIRouter data routes, and compatibility aliases.
 */
export function mergeXuanGeneCatalogRoutes(
  baselineRoutes,
  liveRoutes = [],
  { creditsPerCurrency = 200, compatibilityRouteIds = null } = {},
) {
  if (!Array.isArray(liveRoutes) || liveRoutes.length === 0) {
    return baselineRoutes.map((r) => ({ ...r }));
  }

  const compatSet = compatibilityRouteIds instanceof Set
    ? compatibilityRouteIds
    : new Set(Array.isArray(compatibilityRouteIds) ? compatibilityRouteIds : []);

  const liveByRouteId = new Map();
  for (const item of liveRoutes) {
    if (!item || typeof item.routeId !== 'string' || isApiRouterRoute(item)) continue;
    if (compatSet.has(item.routeId)) continue;
    if (String(item.operation ?? '').toLowerCase() !== 'chat') continue;
    if (XUANGENE_EXCLUDED_CHAT_MODELS.has(String(item.modelId ?? '').toLowerCase())) continue;
    liveByRouteId.set(item.routeId, item);
  }

  const merged = [];
  const seen = new Set();

  for (const base of baselineRoutes) {
    const live = liveByRouteId.get(base.routeId);
    const candidate = live
      ? {
          modelId: live.modelId,
          routeId: live.routeId,
          operation: live.operation,
          unit: live.unit,
          minBillableQty: live.minBillableQty,
          meterVersion: live.meterVersion,
          routerRateVersion: live.routerRateVersion,
          baseAmountDecimal: live.baseAmountDecimal,
          unihubMultiplier: String(base.unihubMultiplier),
        }
      : { ...base };
    merged.push(candidate);
    seen.add(candidate.routeId);
  }

  const extraLive = [...liveByRouteId.values()]
    .filter((item) => {
      if (seen.has(item.routeId)) return false;
      if (typeof item.modelId === 'string' && item.modelId.includes('/')) return false;
      return true;
    })
    .sort((a, b) => a.routeId.localeCompare(b.routeId));

  for (const item of extraLive) {
    if (merged.length >= 200) break;
    const mult = '1.10';
    const minUnits = computeMinLedgerUnits({
      baseAmountDecimal: String(item.baseAmountDecimal),
      unihubMultiplier: mult,
      creditsPerCurrency,
      minBillableQty: String(item.minBillableQty ?? '1'),
    });
    if (minUnits === null || minUnits < 1n) continue;
    merged.push({
      modelId: item.modelId,
      routeId: item.routeId,
      operation: item.operation,
      unit: item.unit,
      minBillableQty: String(item.minBillableQty ?? '1'),
      meterVersion: item.meterVersion,
      routerRateVersion: item.routerRateVersion,
      baseAmountDecimal: String(item.baseAmountDecimal),
      unihubMultiplier: mult,
    });
    seen.add(item.routeId);
  }

  return merged;
}

export async function seedXuanGene(pool, {
  operatorUserId,
  region,
  currency,
  appId = process.env.XUANGENE_APP_ID || XUANGENE_APP_ID,
  syncAppDescription = false,
  mergeRedirectUris = false,
  replaceCards = true,
  discoverLiveRoutes = true,
  routeCatalogUrl = process.env.LLMROUTER_ROUTE_CATALOG_URL,
  routeCatalogToken = process.env.LLMROUTER_ROUTE_CATALOG_TOKEN,
  catalogReader = readRouterCatalog,
}) {
  const isUs = region === 'us';
  const creditsPerCurrency = isUs ? 1500 : 200;
  const { personalCards, enterpriseCards } = buildXuanGeneCards(isUs);
  let routes = buildXuanGeneRoutes(isUs);

  if (discoverLiveRoutes && routeCatalogUrl) {
    try {
      let liveCatalog = await catalogReader({
        appId,
        kind: 'personal',
        region,
        currency,
        gateway: 'llmrouter',
        managed: true,
        routeCatalogUrl,
        routeCatalogToken,
      });
      if (liveCatalog?.error) {
        liveCatalog = await catalogReader({
          appId,
          kind: 'personal',
          region,
          currency,
          gateway: 'llmrouter',
          managed: false,
          routeCatalogUrl,
          routeCatalogToken,
        });
      }
      const discovered = [
        ...(Array.isArray(liveCatalog?.routes) ? liveCatalog.routes : []),
        ...(Array.isArray(liveCatalog?.independentRoutes) ? liveCatalog.independentRoutes : []),
      ];
      const compatibilityRouteIds = Array.isArray(liveCatalog?.compatibilityRoutes)
        ? liveCatalog.compatibilityRoutes.map((r) => r.routeId)
        : [];
      if (discovered.length > 0) {
        routes = mergeXuanGeneCatalogRoutes(routes, discovered, {
          creditsPerCurrency,
          compatibilityRouteIds,
        });
      }
    } catch {
      // Fall back cleanly to deterministic baseline chat routes when the bridge is offline.
    }
  }

  return applyDeclarativeSeed(pool, {
    appId,
    appName: XUANGENE_APP_NAME,
    appDescription: XUANGENE_APP_DESCRIPTION,
    redirectUris: [...XUANGENE_DEFAULT_REDIRECT_URIS],
    operatorUserId,
    region,
    currency,
    creditsPerCurrency,
    personalCards,
    enterpriseCards,
    routes,
    replaceCards,
    syncAppDescription,
    mergeRedirectUris,
  });
}
