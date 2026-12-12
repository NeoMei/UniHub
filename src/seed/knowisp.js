import { deepSeekFlashRoute, deepSeekProRoute } from '../commerce/deepseek-pricing.js';
import { readRouterCatalog } from '../commerce/router-catalog.js';
import { computeMinLedgerUnits } from '../commerce/validation.js';
import { applyDeclarativeSeed } from './apply-seed.js';

export const KNOWISP_APP_ID = 'd5d870f8-71d9-4195-8ec6-42f56cb11082';
export const KNOWISP_APP_NAME = 'Knowisp';
export const KNOWISP_APP_DESCRIPTION = '灵犀知识库';
export const KNOWISP_DEFAULT_REDIRECT_URIS = Object.freeze([
  'https://115.57.141.130',
]);

export const KNOWISP_TIER_ENTITLEMENTS = Object.freeze({
  free: Object.freeze([
    'tier=free',
    'quota:max_knowledge_bases=2',
    'quota:max_docs_per_kb=50',
    'quota:max_total_docs=100',
    'quota:max_storage_mb=200',
    'quota:max_file_mb=10',
    'quota:max_bandwidth_gb=1',
    'quota:max_api_keys=1',
    'quota:history_days=7',
    'feature:cited_qa=true',
    'feature:batch_upload=true',
  ]),
  plus: Object.freeze([
    'tier=plus',
    'quota:max_knowledge_bases=10',
    'quota:max_docs_per_kb=500',
    'quota:max_total_docs=2000',
    'quota:max_storage_mb=2048',
    'quota:max_file_mb=25',
    'quota:max_bandwidth_gb=15',
    'quota:max_api_keys=5',
    'quota:history_days=90',
    'feature:cited_qa=true',
    'feature:batch_upload=true',
    'feature:web_search_agent=true',
    'feature:artifact_generation=true',
    'feature:pack_member_discount=true',
  ]),
  pro: Object.freeze([
    'tier=pro',
    'quota:max_knowledge_bases=30',
    'quota:max_docs_per_kb=3000',
    'quota:max_total_docs=unlimited',
    'quota:max_storage_mb=10240',
    'quota:max_file_mb=50',
    'quota:max_bandwidth_gb=50',
    'quota:max_api_keys=20',
    'quota:history_days=unlimited',
    'feature:cited_qa=true',
    'feature:batch_upload=true',
    'feature:web_search_agent=true',
    'feature:artifact_generation=true',
    'feature:wiki_graph_synthesis=true',
    'feature:pack_member_discount=true',
  ]),
  enterprise: Object.freeze([
    'tier=enterprise',
    'quota:max_knowledge_bases=unlimited',
    'quota:max_docs_per_kb=unlimited',
    'quota:max_total_docs=unlimited',
    'quota:max_storage_mb_per_seat=20480',
    'quota:max_file_mb=100',
    'quota:max_bandwidth_gb_per_seat=80',
    'quota:max_api_keys=unlimited',
    'quota:history_days=unlimited',
    'feature:cited_qa=true',
    'feature:batch_upload=true',
    'feature:web_search_agent=true',
    'feature:artifact_generation=true',
    'feature:wiki_graph_synthesis=true',
    'feature:shared_kb_pool=true',
    'feature:member_cycle_limits=true',
    'feature:audit_log=true',
  ]),
});

export function buildKnowispCards(isUs = false) {
  const personalCards = [
    {
      tierId: 'pack_1000',
      tierRank: 10,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 399 : 2500,
        memberPriceMinor: isUs ? 319 : 2000,
        packCredits: 1000,
        validDays: 30,
        packEligibility: 'any_user',
      },
      display: {
        name: '轻量体验包 · 1,000 积分',
        description: '免订阅即买即用，快速补充文档 OCR 解析、语义建库与溯源问答额度，30 天有效',
        benefits: [
          '1,000 灵犀知识库积分（约可解析 140+ 页扫描 PDF 或 400 万 Flash 问答 Token）',
          '有效会员专享 8 折加购优惠',
          '不限会员资格，独立批次先到期先扣',
        ],
      },
    },
    {
      tierId: 'pack_5000',
      tierRank: 20,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 1899 : 11800,
        memberPriceMinor: isUs ? 1499 : 9600,
        packCredits: 5000,
        validDays: 90,
        packEligibility: 'any_user',
      },
      display: {
        name: '资料解析加速包 · 5,000 积分',
        description: '适合批量合同/制度/研报入库解析与报告、演示文稿、思维导图生成，90 天有效',
        benefits: [
          '5,000 灵犀知识库积分（约可解析 720+ 页扫描 PDF 或 2,000 万 Flash 混合 Token）',
          '有效会员专享约 8.1 折加购优惠',
          '通用于 20+ 格式文档解析、语义重排、联网 Agent 问答与内容生成',
        ],
      },
    },
    {
      tierId: 'pack_20000',
      tierRank: 30,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 6999 : 44800,
        memberPriceMinor: isUs ? 5599 : 36800,
        packCredits: 20000,
        validDays: 365,
        packEligibility: 'any_user',
      },
      display: {
        name: '长效文献库包 · 20,000 积分',
        description: '大规模历史档案批量建库、Wiki 综述合成与高频溯源问答长效储备，365 天有效',
        benefits: [
          '20,000 灵犀知识库积分（约可解析 2,890+ 页扫描 PDF 或 8,000 万 Flash 混合 Token）',
          '有效会员专享约 8.2 折加购优惠',
          '全年 365 天长效不过期，不随月度订阅周期清零',
        ],
      },
    },
    {
      tierId: 'plus_monthly',
      tierRank: 40,
      productType: 'membership',
      rule: {
        billingCycle: 'monthly',
        priceMinor: isUs ? 799 : 4500,
        recurringPriceMinor: isUs ? 649 : 3600,
        baseCredits: 680,
        bonusCredits: 170,
        entitlementKeys: [...KNOWISP_TIER_ENTITLEMENTS.plus],
      },
      display: {
        name: '灵犀 Plus 月卡',
        description: '面向个人研究者与业务骨干，20+ 格式文档集中建库、逐句引用溯源与报告初稿一键生成',
        benefits: [
          '最多 10 个知识库，单库至多 500 份文档（总计 2,000 份），含 2 GB 存储（单文件 25 MB）与 15 GB/月流量',
          '每月 680 基础 + 170 赠送积分（共 850 积分），解锁联网检索 Agent 与报告/演示/思维导图生成',
          '支持 5 个 API Key 接入与 90 天问答/生成记录回溯，加购积分包享 8 折起',
        ],
      },
    },
    {
      tierId: 'plus_yearly',
      tierRank: 45,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 6899 : 38900,
        recurringPriceMinor: isUs ? 5999 : 35900,
        baseCredits: 680,
        bonusCredits: 170,
        entitlementKeys: [...KNOWISP_TIER_ENTITLEMENTS.plus],
      },
      display: {
        name: '灵犀 Plus 年卡',
        description: '分 12 期按月发放 850 积分，高性价比长期沉淀个人研报、规章与项目资料库',
        benefits: [
          '最多 10 个知识库，单库至多 500 份文档（总计 2,000 份），含 2 GB 存储（单文件 25 MB）与 15 GB/月流量',
          '连续 12 个月每月 850 积分（全年共 10,200 积分），年付折合月均大幅节省',
          '支持 5 个 API Key 接入、联网 Agent 编排与 90 天生成记录回溯，加购积分包享 8 折起',
        ],
      },
    },
    {
      tierId: 'pro_monthly',
      tierRank: 50,
      productType: 'membership',
      rule: {
        billingCycle: 'monthly',
        priceMinor: isUs ? 1699 : 9900,
        recurringPriceMinor: isUs ? 1449 : 8500,
        baseCredits: 1680,
        bonusCredits: 420,
        entitlementKeys: [...KNOWISP_TIER_ENTITLEMENTS.pro],
      },
      display: {
        name: '灵犀 Pro 月卡',
        description: '主推方案：10 GB 大容量多格式文献库、Wiki/图谱深度合成与高频溯源问答、报告生成',
        benefits: [
          '最多 30 个知识库，不限总文档数（单库 3,000 份），含 10 GB 存储（单文件 50 MB）与 50 GB/月流量',
          '每月 1,680 基础 + 420 赠送积分（共 2,100 积分），解锁 Wiki 自动综述与知识图谱关联合成',
          '支持 20 个 API Key 与永久问答/报告/演示/导图生成记录归档，加购积分包享 8 折起',
        ],
      },
    },
    {
      tierId: 'pro_yearly',
      tierRank: 60,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 14999 : 88900,
        recurringPriceMinor: isUs ? 13999 : 83900,
        baseCredits: 1680,
        bonusCredits: 420,
        entitlementKeys: [...KNOWISP_TIER_ENTITLEMENTS.pro],
      },
      display: {
        name: '灵犀 Pro 年卡',
        description: '分 12 期按月发放 2,100 积分，法务合规、研究咨询与重度专业资料库长期首选',
        benefits: [
          '最多 30 个知识库，不限总文档数（单库 3,000 份），含 10 GB 存储（单文件 50 MB）与 50 GB/月流量',
          '连续 12 个月每月 2,100 积分（全年共 25,200 积分），年付折合月均大幅优惠',
          '支持 20 个 API Key、Wiki/图谱合成与永久记录归档，加购积分包享 8 折起',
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
        priceMinor: isUs ? 2399 : 13900,
        baseCredits: 2700,
        bonusCredits: 700,
        entitlementKeys: [...KNOWISP_TIER_ENTITLEMENTS.enterprise],
      },
      display: {
        name: '企业公共资料库席位（月付）',
        description: '面向法务、客服培训与职能团队共建组织公共资料库，不限库与文档数，含共享池与审计治理',
        benefits: [
          '不限知识库、文档数与 API Key，每席含 20 GB 共享文档存储池（单文件 100 MB）+ 80 GB/月企业流量池',
          '每席每月 2,700 基础 + 700 赠送积分（共 3,400 积分）注入企业共享积分池',
          '含跨部门公共资料库分权共享、按成员分配席位与周期消费限额及企业操作审计日志',
        ],
      },
    },
    {
      tierId: 'ent_seat_yearly',
      tierRank: 110,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 23990 : 139000,
        baseCredits: 2700,
        bonusCredits: 700,
        entitlementKeys: [...KNOWISP_TIER_ENTITLEMENTS.enterprise],
      },
      display: {
        name: '企业公共资料库席位（年付）',
        description: '年度企业组织知识底座合同价（买 10 个月享全年），12 期按月向企业共享池发放积分',
        benefits: [
          '不限知识库、文档数与 API Key，每席含 20 GB 共享存储池（单文件 100 MB）+ 80 GB/月企业流量池',
          '连续 12 个月每席发放 3,400 共享积分（全年每席共 40,800 积分），年付立省 2 个月费用',
          '支持中途随时增购席位（按剩余周期自动折算补差）及全团队操作审计与限额管控',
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
        description: '企业历史制度/合同集中 OCR 入库建档与密集培训材料生成专项补充，180 天有效',
        benefits: [
          '30,000 积分直接注入企业共享积分池（约可批量解析 4,340+ 页扫描 PDF）',
          '全团队已授权席位成员共用，独立 180 天有效期、先到期先扣',
        ],
      },
    },
  ];

  return { personalCards, enterpriseCards };
}

export const KNOWISP_KNOWLEDGE_OPERATIONS = new Set([
  'embedding',
  'rerank',
  'multimodal_embedding',
  'ocr_parse',
  'ocr',
  'transcription',
  'speech',
  'chat',
  'vision',
]);

const LEGACY_SUPERSEDED_ROUTES = new Map([
  ['volc:seedream-4.0', 'volc:doubao-seedream-5-5-261028'],
  ['baidu:paddleocr-vl', 'baidu:PaddleOCR-VL-1.8'],
  ['baidu:PaddleOCR-VL-1.6', 'baidu:PaddleOCR-VL-1.8'],
]);

const MULTIMODAL_PARSE_AUDIO_OPS = new Set([
  'ocr_parse',
  'ocr',
  'speech',
  'transcription',
]);

function isApiRouterRoute(route) {
  return route?.meterVersion === 'm_apir_dynamic_v1'
    || route?.routerRateVersion === 'r_apir_dynamic_v1'
    || route?.operation === 'api_call';
}

function defaultMultiplierForKnowispRoute(route) {
  const op = String(route?.operation ?? '').toLowerCase();
  if (op === 'embedding') return '1.00';
  if (MULTIMODAL_PARSE_AUDIO_OPS.has(op)) return '1.15';
  return '1.10';
}

/**
 * Deterministic baseline routes aligned with SuperWagie Knowledge Library
 * (WeKnora) model requirements:
 * - Embedding: text-embedding-v4 (1024-dim vector indexing & retrieval)
 * - Rerank: gte-rerank-v2 (hybrid search reranking)
 * - Multimodal Embedding: qwen3-vl-embedding (cross-modal vector indexing)
 * - Document OCR: PaddleOCR-VL-1.8 (PDF/image layout, table & formula parsing)
 * - ASR / TTS: qwen3-asr-flash & qwen3-tts-flash (audio ingest & read-aloud)
 * - KnowledgeQA & Wiki/Graph Synthesis: deepseek-flash & deepseek-v4-pro (CN)
 */
export function buildKnowispRoutes(isUs = false) {
  return [
    ...(!isUs ? [
      { ...deepSeekFlashRoute },
      { ...deepSeekProRoute },
    ] : []),
    {
      modelId: 'text-embedding-v4',
      routeId: 'ali:text-embedding-v4',
      operation: 'embedding',
      unit: '1K tokens',
      minBillableQty: '0.04',
      meterVersion: 'm_ali_emb_v4',
      routerRateVersion: 'r_ali_v1',
      baseAmountDecimal: isUs ? '0.00007' : '0.0005',
      unihubMultiplier: '1.00',
    },
    {
      modelId: 'gte-rerank-v2',
      routeId: 'ali:gte-rerank-v2',
      operation: 'rerank',
      unit: '1K tokens',
      minBillableQty: '0.1',
      meterVersion: 'm_ali_rerank_v2',
      routerRateVersion: 'r_ali_v1',
      baseAmountDecimal: isUs ? '0.00014' : '0.001',
      unihubMultiplier: '1.10',
    },
    {
      modelId: 'qwen3-vl-embedding',
      routeId: 'ali:qwen3-vl-embedding',
      operation: 'multimodal_embedding',
      unit: '1K tokens',
      minBillableQty: '0.1',
      meterVersion: 'm_ali_vl_emb_v1',
      routerRateVersion: 'r_ali_v1',
      baseAmountDecimal: isUs ? '0.00028' : '0.002',
      unihubMultiplier: '1.10',
    },
    {
      modelId: 'PaddleOCR-VL-1.8',
      routeId: 'baidu:PaddleOCR-VL-1.8',
      operation: 'ocr_parse',
      unit: '页',
      minBillableQty: '1',
      meterVersion: 'm_baidu_ocr_18_v1',
      routerRateVersion: 'r_baidu_v1',
      baseAmountDecimal: isUs ? '0.005' : '0.03',
      unihubMultiplier: '1.15',
    },
    {
      modelId: 'qwen3-asr-flash',
      routeId: 'ali:qwen3-asr-flash',
      operation: 'transcription',
      unit: '秒',
      minBillableQty: '1',
      meterVersion: 'm_ali_asr_flash_v1',
      routerRateVersion: 'r_ali_v1',
      baseAmountDecimal: isUs ? '0.000035' : '0.00022',
      unihubMultiplier: '1.15',
    },
    {
      modelId: 'qwen3-tts-flash',
      routeId: 'ali:qwen3-tts-flash',
      operation: 'speech',
      unit: '1K 字符',
      minBillableQty: '0.01',
      meterVersion: 'm_ali_tts_flash_v1',
      routerRateVersion: 'r_ali_v1',
      baseAmountDecimal: isUs ? '0.014' : '0.08',
      unihubMultiplier: '1.15',
    },
  ];
}

/**
 * Merge deterministic baseline routes with live canonical knowledge-base models
 * discovered from LLMRouter (such as VLM vision models `qwen3-vl-plus` and
 * `qwen-vl-ocr` for WeKnora image description, and canonical `KnowledgeQA` /
 * Wiki synthesis chat models), while excluding APIRouter data routes, duplicate
 * compatibility aliases, and unrelated image/video generation routes.
 */
export function mergeKnowispCatalogRoutes(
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
      const op = String(item.operation ?? '').toLowerCase();
      if (!KNOWISP_KNOWLEDGE_OPERATIONS.has(op)) return false;
      // Guard against vendor-prefixed raw channel aliases when managed catalog metadata is absent
      if (typeof item.modelId === 'string' && item.modelId.includes('/')) return false;
      const supersededBy = LEGACY_SUPERSEDED_ROUTES.get(item.routeId);
      if (supersededBy && (seen.has(supersededBy) || liveByRouteId.has(supersededBy))) {
        return false;
      }
      return true;
    })
    .sort((a, b) => a.routeId.localeCompare(b.routeId));

  for (const item of extraLive) {
    if (merged.length >= 200) break;
    const mult = defaultMultiplierForKnowispRoute(item);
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

export async function seedKnowisp(pool, {
  operatorUserId,
  region,
  currency,
  appId = process.env.KNOWISP_APP_ID || KNOWISP_APP_ID,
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
  const { personalCards, enterpriseCards } = buildKnowispCards(isUs);
  let routes = buildKnowispRoutes(isUs);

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
        routes = mergeKnowispCatalogRoutes(routes, discovered, {
          creditsPerCurrency,
          compatibilityRouteIds,
        });
      }
    } catch {
      // Fall back cleanly to deterministic baseline routes when the bridge is offline.
    }
  }

  return applyDeclarativeSeed(pool, {
    appId,
    appName: KNOWISP_APP_NAME,
    appDescription: KNOWISP_APP_DESCRIPTION,
    redirectUris: [...KNOWISP_DEFAULT_REDIRECT_URIS],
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
