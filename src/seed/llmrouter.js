import { deepSeekFlashRoute, deepSeekProRoute } from '../commerce/deepseek-pricing.js';
import { readRouterCatalog } from '../commerce/router-catalog.js';
import { computeMinLedgerUnits } from '../commerce/validation.js';
import { applyDeclarativeSeed } from './apply-seed.js';

export const LLMROUTER_APP_ID = 'b4e9c210-6f3a-4d8e-9a12-7c5f80e319ab';
export const LLMROUTER_APP_NAME = 'LLMRouter';
export const LLMROUTER_APP_DESCRIPTION = '万流 · 统一 AI 模型与多模态 Token API 网关：一键接入 Claude Code、Codex、OpenCode 与自有应用 (https://llmrouter.quukk.com)';

export const LLMROUTER_REDIRECT_URIS = Object.freeze([
  'https://llmrouter.quukk.com/',
  'https://llmrouter.quukk.com',
  'https://llmrouter.quukk.com/docs',
  'https://llmrouter.quukk.com/api/auth/unihub/callback',
  'http://127.0.0.1:3000/',
  'http://127.0.0.1:3000/docs',
  'http://127.0.0.1:3000/api/auth/unihub/callback',
  'http://localhost:3000/',
  'http://localhost:3000/docs',
]);

export const LLMROUTER_TIER_ENTITLEMENTS = Object.freeze({
  free: Object.freeze([
    'tier=free',
    'quota:max_api_keys=5',
    'quota:rpm_tier=standard',
    'quota:concurrency_tier=standard',
    'quota:log_retention_days=7',
    'feature:openai_compatible=true',
    'feature:anthropic_messages=true',
    'feature:responses_api=true',
    'feature:multimodal_api=true',
  ]),
  plus: Object.freeze([
    'tier=plus',
    'quota:max_api_keys=10',
    'quota:rpm_tier=elevated',
    'quota:concurrency_tier=elevated',
    'quota:log_retention_days=30',
    'feature:openai_compatible=true',
    'feature:anthropic_messages=true',
    'feature:responses_api=true',
    'feature:multimodal_api=true',
    'feature:async_video_api=true',
    'feature:pack_member_discount=true',
  ]),
  pro: Object.freeze([
    'tier=pro',
    'quota:max_api_keys=25',
    'quota:rpm_tier=high',
    'quota:concurrency_tier=high',
    'quota:log_retention_days=90',
    'feature:openai_compatible=true',
    'feature:anthropic_messages=true',
    'feature:responses_api=true',
    'feature:multimodal_api=true',
    'feature:async_video_api=true',
    'feature:pack_member_discount=true',
  ]),
  max: Object.freeze([
    'tier=max',
    'quota:max_api_keys=50',
    'quota:rpm_tier=priority',
    'quota:concurrency_tier=priority',
    'quota:log_retention_days=365',
    'feature:openai_compatible=true',
    'feature:anthropic_messages=true',
    'feature:responses_api=true',
    'feature:multimodal_api=true',
    'feature:async_video_api=true',
    'feature:priority_routing=true',
    'feature:pack_member_discount=true',
  ]),
  enterprise: Object.freeze([
    'tier=enterprise',
    'quota:max_api_keys=100',
    'quota:rpm_tier=enterprise',
    'quota:concurrency_tier=enterprise',
    'quota:log_retention_days=365',
    'feature:openai_compatible=true',
    'feature:anthropic_messages=true',
    'feature:responses_api=true',
    'feature:multimodal_api=true',
    'feature:async_video_api=true',
    'feature:priority_routing=true',
    'feature:shared_credit_pool=true',
    'feature:member_cycle_limits=true',
    'feature:audit_log=true',
  ]),
});

const LEGACY_SUPERSEDED_ROUTES = new Map([
  ['volc:seedream-4.0', 'volc:doubao-seedream-5-5-261028'],
  ['baidu:paddleocr-vl', 'baidu:PaddleOCR-VL-1.8'],
  ['baidu:PaddleOCR-VL-1.6', 'baidu:PaddleOCR-VL-1.8'],
]);

const MULTIMODAL_OPERATIONS = new Set([
  'image_generation',
  'video',
  'video_generation',
  'ocr_parse',
  'ocr',
  'speech',
  'transcription',
]);

export function buildLLMRouterCards(isUs = false) {
  const personalCards = [
    {
      tierId: 'pack_2000',
      tierRank: 10,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 449 : 2900,
        memberPriceMinor: isUs ? 359 : 2300,
        packCredits: 2000,
        validDays: 30,
        packEligibility: 'any_user',
      },
      display: {
        name: '轻量尝鲜 Token 包 · 2,000 积分',
        description: '免订阅即买即用，一键签发 uh_live_ 密钥接入 Claude Code / Codex / OpenCode，30 天有效',
        benefits: [
          '2,000 万流通用 Token 积分（约 800 万 Flash 混合 Token）',
          '通用全量对话、编程、向量重排、语音、生图、视频与 OCR 接口',
          '有效订阅会员专享约 7.9 折加购价，独立批次先到期先扣',
        ],
      },
    },
    {
      tierId: 'pack_10000',
      tierRank: 20,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 1999 : 12800,
        memberPriceMinor: isUs ? 1599 : 10500,
        packCredits: 10000,
        validDays: 90,
        packEligibility: 'any_user',
      },
      display: {
        name: '主力开发 Token 包 · 10,000 积分',
        description: '日常 AI 辅助编程、Agent CLI 与多模型切换主力额度包，90 天有效',
        benefits: [
          '10,000 万流通用 Token 积分（约 4,000 万 Flash 混合 Token）',
          '有效订阅会员专享约 8.2 折加购优惠',
          '不限会员状态即买即用，支持同源 /v1/models 实时查询与逐笔对账',
        ],
      },
    },
    {
      tierId: 'pack_50000',
      tierRank: 30,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 8999 : 59800,
        memberPriceMinor: isUs ? 7199 : 49800,
        packCredits: 50000,
        validDays: 365,
        packEligibility: 'any_user',
      },
      display: {
        name: '专业长效 Token 包 · 50,000 积分',
        description: '高频代码重构、多模态文档解析与自动化业务管线储备，365 天长效有效',
        benefits: [
          '50,000 万流通用 Token 积分（约 2 亿 Flash 混合 Token）',
          '有效订阅会员专享约 8.3 折加购优惠',
          '全年 365 天长效不过期，不随月度订阅周期清零',
        ],
      },
    },
    {
      tierId: 'pack_200000',
      tierRank: 35,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 32999 : 228000,
        memberPriceMinor: isUs ? 26999 : 198000,
        packCredits: 200000,
        validDays: 365,
        packEligibility: 'any_user',
      },
      display: {
        name: '旗舰海量 Token 包 · 200,000 积分',
        description: '重度多智能体编排、大规模批量评测与生产级 API 调用海量储备，365 天有效',
        benefits: [
          '200,000 万流通用 Token 积分（约 8 亿 Flash 混合 Token）',
          '有效订阅会员专享立省 ¥300（约 8.7 折）',
          '365 天超长有效期，优先抵扣临期批次',
        ],
      },
    },
    {
      tierId: 'plus_monthly',
      tierRank: 40,
      productType: 'membership',
      rule: {
        billingCycle: 'monthly',
        priceMinor: isUs ? 799 : 4900,
        recurringPriceMinor: isUs ? 599 : 3900,
        baseCredits: 2400,
        bonusCredits: 600,
        entitlementKeys: [...LLMROUTER_TIER_ENTITLEMENTS.plus],
      },
      display: {
        name: '万流 Plus 月卡',
        description: '面向个人开发者日常 CLI 编程与多模型 API 调试，每月定额发放 3,000 Token 积分',
        benefits: [
          '每月 2,400 基础 + 600 赠送积分（共 3,000 积分，约 1,200 万 Flash 混合 Token）',
          '统一 OpenAI / Responses / Anthropic 兼容协议，最多签发 10 个活跃 API Key',
          '畅享全量对话、编程、向量、语音、生图、视频与 OCR 路由，加购 Token 包享 8 折起',
        ],
      },
    },
    {
      tierId: 'plus_yearly',
      tierRank: 45,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 6999 : 49900,
        recurringPriceMinor: isUs ? 6099 : 45900,
        baseCredits: 2400,
        bonusCredits: 600,
        entitlementKeys: [...LLMROUTER_TIER_ENTITLEMENTS.plus],
      },
      display: {
        name: '万流 Plus 年卡',
        description: '分 12 期按月发放 3,000 Token 积分，个人常驻开发工具与自动化脚本高性价比方案',
        benefits: [
          '连续 12 个月每月 3,000 积分（全年共 36,000 积分），年付折合月均大幅节省',
          '支持随时按未用基础积分精确折算升级至 Pro / Max 档位',
          '最多 10 个活跃 API Key 与 30 天调用审计，加购 Token 包享会员专享折扣',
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
        recurringPriceMinor: isUs ? 1999 : 12900,
        baseCredits: 8000,
        bonusCredits: 2000,
        entitlementKeys: [...LLMROUTER_TIER_ENTITLEMENTS.pro],
      },
      display: {
        name: '万流 Pro 月卡',
        description: '主推方案：面向全职工程师重度 Claude Code / Codex / OpenCode 编程与多模态生产调用',
        benefits: [
          '每月 8,000 基础 + 2,000 赠送积分（共 10,000 积分，约 4,000 万 Flash 混合 Token）',
          '高并发 RPM 配额，最多 25 个分场景 API Key 与 90 天逐笔预扣结算明细',
          '全面覆盖 DeepSeek / Kimi Code / Qwen / GLM 及异步视频与 OCR，加购 Token 包享会员折扣',
        ],
      },
    },
    {
      tierId: 'pro_yearly',
      tierRank: 65,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 23999 : 168000,
        recurringPriceMinor: isUs ? 20999 : 152000,
        baseCredits: 8000,
        bonusCredits: 2000,
        entitlementKeys: [...LLMROUTER_TIER_ENTITLEMENTS.pro],
      },
      display: {
        name: '万流 Pro 年卡',
        description: '核心开发者主力年付方案，分 12 期按月发放 10,000 Token 积分，长效稳定供能',
        benefits: [
          '连续 12 个月每月 10,000 积分（全年共 120,000 积分），年付月均立省',
          '高并发调度配额、25 个活跃 API Key 与 90 天账务追溯',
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
        baseCredits: 24000,
        bonusCredits: 6000,
        entitlementKeys: [...LLMROUTER_TIER_ENTITLEMENTS.max],
      },
      display: {
        name: '万流 Max 月卡',
        description: '旗舰个人工作站档位：支撑多 Agent 并行长任务、高频生图视频与大批量文档解析',
        benefits: [
          '每月 24,000 基础 + 6,000 赠送积分（共 30,000 积分，约 1.2 亿 Flash 混合 Token）',
          '优先路由与高并发吞吐保障，最多 50 个 API Key 与 365 天完整日志留存',
          '加购全系海量 Token 包享会员专享优惠价',
        ],
      },
    },
    {
      tierId: 'max_yearly',
      tierRank: 85,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 68999 : 498000,
        recurringPriceMinor: isUs ? 60999 : 456000,
        baseCredits: 24000,
        bonusCredits: 6000,
        entitlementKeys: [...LLMROUTER_TIER_ENTITLEMENTS.max],
      },
      display: {
        name: '万流 Max 年卡',
        description: '独立开发者与重度 AI 创作者年度旗舰方案，分 12 期按月发放 30,000 Token 积分',
        benefits: [
          '连续 12 个月每月 30,000 积分（全年共 360,000 积分），全天候高并发优先调度',
          '最多 50 个活跃 API Key 与 365 天完整账务追溯',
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
        priceMinor: isUs ? 2499 : 16800,
        baseCredits: 9500,
        bonusCredits: 2500,
        entitlementKeys: [...LLMROUTER_TIER_ENTITLEMENTS.enterprise],
      },
      display: {
        name: '企业研发 Token 席位（月付）',
        description: '按席位订阅团队共享 Token 积分池，统一管控全团队 Claude Code / Codex / 自研服务密钥与限额',
        benefits: [
          '每席每月 9,500 基础 + 2,500 赠送积分（共 12,000 积分）注入企业万流共享池',
          '按成员精准分配席位、独立签发/吊销个人专属 uh_live_ Key 并设定成员周期消费上限',
          '企业级高并发路由、分组治理与逐笔可审计对账单',
        ],
      },
    },
    {
      tierId: 'ent_seat_yearly',
      tierRank: 110,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 24990 : 180000,
        baseCredits: 9500,
        bonusCredits: 2500,
        entitlementKeys: [...LLMROUTER_TIER_ENTITLEMENTS.enterprise],
      },
      display: {
        name: '企业研发 Token 席位（年付）',
        description: '年度企业研发团队合同价，12 期按月向企业共享 Token 池发放额度，支持随时增席自动折算',
        benefits: [
          '连续 12 个月每席发放 12,000 共享积分（全年每席共 144,000 积分）',
          '中途增购席位自动按剩余周期精确折算补差并即时补发当期共享积分',
          '离职或调岗收回席位后对应成员 API Key 即刻失效，保障企业资产安全',
        ],
      },
    },
    {
      tierId: 'ent_pack_50000',
      tierRank: 150,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 7499 : 52800,
        packCredits: 50000,
        validDays: 180,
        packEligibility: 'active_member',
      },
      display: {
        name: '企业共享池 Token 加量包 · 50,000 积分',
        description: '研发冲刺期、集中代码迁移与批量数据处理专项共享补充包，180 天有效',
        benefits: [
          '50,000 通用 Token 积分直接注入企业万流共享池',
          '所有已分配万流席位的团队成员共用，独立 180 天有效期、先到期先扣',
        ],
      },
    },
    {
      tierId: 'ent_pack_200000',
      tierRank: 160,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 27999 : 198000,
        packCredits: 200000,
        validDays: 365,
        packEligibility: 'active_member',
      },
      display: {
        name: '企业共享池海量 Token 包 · 200,000 积分',
        description: '规模化产研团队与生产级 AI 应用高性价比年度共享算力储备，365 天有效',
        benefits: [
          '200,000 通用 Token 积分注入企业共享池（约 8 亿 Flash 混合 Token）',
          '全团队授权席位共享调用，全年 365 天有效、先到期先扣',
        ],
      },
    },
  ];

  return { personalCards, enterpriseCards };
}

export function buildLLMRouterRoutes(isUs = false) {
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
      modelId: 'doubao-seedream-5-5-261028',
      routeId: 'volc:doubao-seedream-5-5-261028',
      operation: 'image_generation',
      unit: '张',
      minBillableQty: '1',
      meterVersion: 'm_volc_seedream_55_v1',
      routerRateVersion: 'r_volc_v1',
      baseAmountDecimal: isUs ? '0.03' : '0.20',
      unihubMultiplier: '1.15',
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
      modelId: 'doubao-tts',
      routeId: 'volc:doubao-tts',
      operation: 'speech',
      unit: '1K 字符',
      minBillableQty: '0.01',
      meterVersion: 'm_volc_tts_v1',
      routerRateVersion: 'r_volc_v1',
      baseAmountDecimal: isUs ? '0.065' : '0.45',
      unihubMultiplier: '1.15',
    },
    {
      modelId: 'doubao-asr',
      routeId: 'volc:doubao-asr',
      operation: 'transcription',
      unit: '秒',
      minBillableQty: '1',
      meterVersion: 'm_volc_asr_v1',
      routerRateVersion: 'r_volc_v1',
      baseAmountDecimal: isUs ? '0.0002' : '0.0012',
      unihubMultiplier: '1.15',
    },
  ];
}

function defaultMultiplierForLiveRoute(route) {
  const op = String(route?.operation ?? '').toLowerCase();
  if (op === 'embedding') return '1.00';
  if (MULTIMODAL_OPERATIONS.has(op)) return '1.15';
  return '1.10';
}

function isApiRouterRoute(route) {
  return route?.meterVersion === 'm_apir_dynamic_v1'
    || route?.routerRateVersion === 'r_apir_dynamic_v1'
    || route?.operation === 'api_call';
}

/**
 * Merge deterministic baseline routes with live metered routes discovered from
 * LLMRouter's `/api/internal/unihub/route-catalog` (including `m_native_quota_v1`
 * coding/chat/image/video models such as Kimi, Qwen, GLM, Wan3.0, Seedance, etc.).
 */
export function mergeLLMRouterCatalogRoutes(baselineRoutes, liveRoutes = [], { creditsPerCurrency = 200 } = {}) {
  if (!Array.isArray(liveRoutes) || liveRoutes.length === 0) {
    return baselineRoutes.map((r) => ({ ...r }));
  }

  const liveByRouteId = new Map();
  for (const item of liveRoutes) {
    if (!item || typeof item.routeId !== 'string' || isApiRouterRoute(item)) continue;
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
      const supersededBy = LEGACY_SUPERSEDED_ROUTES.get(item.routeId);
      if (supersededBy && (seen.has(supersededBy) || liveByRouteId.has(supersededBy))) {
        return false;
      }
      return true;
    })
    .sort((a, b) => a.routeId.localeCompare(b.routeId));

  for (const item of extraLive) {
    if (merged.length >= 200) break;
    const mult = defaultMultiplierForLiveRoute(item);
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

export async function seedLLMRouter(pool, {
  operatorUserId,
  region,
  currency,
  appId = process.env.LLMROUTER_APP_ID || LLMROUTER_APP_ID,
  syncAppDescription = true,
  mergeRedirectUris = true,
  discoverLiveRoutes = true,
  routeCatalogUrl = process.env.LLMROUTER_ROUTE_CATALOG_URL,
  routeCatalogToken = process.env.LLMROUTER_ROUTE_CATALOG_TOKEN,
  catalogReader = readRouterCatalog,
}) {
  const isUs = region === 'us';
  const creditsPerCurrency = isUs ? 1500 : 200;
  const { personalCards, enterpriseCards } = buildLLMRouterCards(isUs);
  let routes = buildLLMRouterRoutes(isUs);

  if (discoverLiveRoutes && routeCatalogUrl) {
    try {
      const liveCatalog = await catalogReader({
        appId,
        kind: 'personal',
        region,
        currency,
        gateway: 'llmrouter',
        routeCatalogUrl,
        routeCatalogToken,
      });
      if (Array.isArray(liveCatalog?.routes) && liveCatalog.routes.length > 0) {
        routes = mergeLLMRouterCatalogRoutes(routes, liveCatalog.routes, { creditsPerCurrency });
      }
    } catch {
      // Fall back cleanly to deterministic baseline routes when the bridge is offline.
    }
  }

  return applyDeclarativeSeed(pool, {
    appId,
    appName: LLMROUTER_APP_NAME,
    appDescription: LLMROUTER_APP_DESCRIPTION,
    redirectUris: [...LLMROUTER_REDIRECT_URIS],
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
