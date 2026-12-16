import { deepSeekFlashRoute, deepSeekProRoute } from '../commerce/deepseek-pricing.js';
import { applyDeclarativeSeed } from './apply-seed.js';

export const APPRAISAL_TENDER_APP_ID = '2bb25304-cd2a-48a8-9a98-2671adcd53be';
export const GENERAL_TENDER_APP_ID = 'a31542d1-3f55-4b1c-b8ad-22b714bd0e24';

export function buildShiboRoutes(isUs = false) {
  const rate = (cny, usd) => (isUs ? usd : cny);
  const spec = (routeId, modelId, baseCny, baseUsd) => ({
    routeId,
    modelId,
    operation: 'api_call',
    unit: '次',
    minBillableQty: '1',
    meterVersion: 'm_apir_dynamic_v1',
    routerRateVersion: 'r_apir_dynamic_v1',
    baseAmountDecimal: rate(baseCny, baseUsd),
    unihubMultiplier: '1.00',
  });
  return [
    spec('shibo:bid:search', 'shibo/bid-search', '0.1', '0.015'),
    spec('shibo:bid:detail_content', 'shibo/bid-detail-content', '0.1', '0.015'),
    spec('shibo:bid:detail_struct1', 'shibo/bid-detail-struct1', '0.2', '0.03'),
    spec('shibo:bid:detail_struct2', 'shibo/bid-detail-struct2', '0.3', '0.045'),
    spec('shibo:bid:project_files', 'shibo/bid-project-files', '0.1', '0.015'),
    spec('shibo:bid:project_timeline', 'shibo/bid-project-timeline', '0.15', '0.0225'),
    spec('shibo:bid:ai_search', 'shibo/bid-ai-search', '0.4', '0.06'),
    spec('shibo:company:buyer_search', 'shibo/company-search', '0.1', '0.015'),
    spec('shibo:company:supplier_search', 'shibo/company-search', '0.1', '0.015'),
    spec('shibo:company:summary', 'shibo/company-summary', '0.25', '0.0375'),
    spec('shibo:company:projects', 'shibo/company-projects', '0.15', '0.0225'),
    spec('shibo:company:suppliers', 'shibo/company-relations', '0.2', '0.03'),
    spec('shibo:company:customers', 'shibo/company-relations', '0.2', '0.03'),
    spec('shibo:company:contacts', 'shibo/company-contacts', '0.5', '0.075'),
  ];
}

/**
 * DeepSeek 最新模型路由（通过 UniHub billing-bridge / LLMRouter 统一计量）：
 * - deepseek:deepseek-flash -> 最新 DeepSeek V4.1 Flash（含 1214 路由），12x 倍率覆盖模型推理 + 并发全网搜索引擎成本并保证 >500% 利润率
 * - deepseek:deepseek-v4-pro -> DeepSeek V4 Pro 旗舰推理路由，6x 倍率
 * - native:34511351b0320ab94e5b02d5ceb0d18e -> deepseek-v4.1-flash-1214 原生网关计量兼容路由
 */
export function buildTenderDeepSeekRoutes(isUs = false) {
  if (isUs) {
    return [
      {
        ...deepSeekFlashRoute,
        baseAmountDecimal: '0.0012',
        unihubMultiplier: '12.00',
      },
      {
        ...deepSeekProRoute,
        baseAmountDecimal: '0.004',
        unihubMultiplier: '6.00',
      },
    ];
  }
  return [
    {
      ...deepSeekFlashRoute,
      unihubMultiplier: '12.00',
    },
    {
      ...deepSeekProRoute,
      unihubMultiplier: '6.00',
    },
    {
      routeId: 'native:34511351b0320ab94e5b02d5ceb0d18e',
      modelId: 'deepseek-v4.1-flash-1214',
      operation: 'chat',
      unit: '网关消费额度',
      minBillableQty: '1',
      meterVersion: 'm_native_quota_v1',
      routerRateVersion: 'b69bba17aea36126efd2c2366baeeacb43932a15cf4f24f77fc2c51620645f08',
      baseAmountDecimal: '0.0000146',
      unihubMultiplier: '12.00',
    },
  ];
}

/**
 * 含「标讯查询积分 + DeepSeek 最新模型积分」的统一套餐矩阵：
 * - 世舶标讯裸采购成本 ¥3.704 / 1,000 积分；DeepSeek + 搜索综合成本约 ¥1.92 / 1,000 积分；综合成本 ¥3.166 / 1,000 积分
 * - 全系售价折合 ¥22.50 ~ ¥27.50 / 1,000 积分：
 *   * 最坏口径（0%缓存全耗尽于标讯）：毛利率 +507% ~ +643%
 *   * 综合口径（标讯 + DeepSeek 尽调/速评）：毛利率 +611% ~ +768%（扣渠道与分销后仍稳超 +500%）
 *   * 严格零倒挂：按量包标准价 > 按量包会员价 > 月卡续费 > 年卡标准 > 年卡续费
 */
export function buildTenderCards(isUs = false) {
  const personalCards = [
    {
      tierId: 'pack_3000', tierRank: 10, productType: 'credit_pack',
      rule: { priceMinor: isUs ? 1499 : 9900, memberPriceMinor: isUs ? 1299 : 8800, packCredits: 3600, validDays: 30, packEligibility: 'any_user' },
      display: {
        name: '轻量全能包 · 3,600 积分',
        description: '3,600 通用积分，30 天有效，标讯查询与深度背调通用',
        benefits: [
          '共 3,600 积分，可用于标讯检索、企业深度背调与投标研判',
          '支持全国标讯搜索、企业画像与邀标单位深度背调',
          '有效会员专享约 8.9 折加购优惠，先到期先扣',
        ],
      },
    },
    {
      tierId: 'pack_10000', tierRank: 20, productType: 'credit_pack',
      rule: { priceMinor: isUs ? 4799 : 31800, memberPriceMinor: isUs ? 4299 : 28800, packCredits: 12000, validDays: 90, packEligibility: 'any_user' },
      display: {
        name: '商机加速包 · 12,000 积分',
        description: '12,000 通用积分，90 天有效，高频找标与背调优选',
        benefits: [
          '共 12,000 积分，标讯查询、深度背调与智能研判自由调配',
          '有效会员专享约 9 折加购优惠',
          '支持结构化招评标解读、联系人情报与邀标单位背调研报',
        ],
      },
    },
    {
      tierId: 'pack_30000', tierRank: 30, productType: 'credit_pack',
      rule: { priceMinor: isUs ? 13999 : 91800, memberPriceMinor: isUs ? 12499 : 82800, packCredits: 36000, validDays: 365, packEligibility: 'any_user' },
      display: {
        name: '年度海量包 · 36,000 积分',
        description: '36,000 通用积分，365 天长效有效',
        benefits: [
          '共 36,000 积分，标讯检索、企业深度背调与投标研判通用',
          '有效会员加购立省 ¥90（9 折专享）',
          '全年 365 天长效不过期，高频市场开发首选',
        ],
      },
    },
    {
      tierId: 'pro_monthly', tierRank: 50, productType: 'membership',
      rule: { billingCycle: 'monthly', priceMinor: isUs ? 1699 : 10800, recurringPriceMinor: isUs ? 1499 : 9600, baseCredits: 3000, bonusCredits: 1000 },
      display: {
        name: '专业版月卡',
        description: '每月发放 4,000 通用积分（含 1,000 赠送积分）',
        benefits: [
          '每月 4,000 通用积分，标讯查询与深度背调通用',
          '全国全量招中标、企业深度背调与智能速评全权限',
          '加购积分包享会员专享折上折',
        ],
      },
    },
    {
      tierId: 'pro_yearly', tierRank: 60, productType: 'membership',
      rule: { billingCycle: 'yearly', priceMinor: isUs ? 16999 : 112800, recurringPriceMinor: isUs ? 15999 : 108000, baseCredits: 3000, bonusCredits: 1000 },
      display: {
        name: '专业版年卡',
        description: '分 12 期每月发放 4,000 通用积分，全年共 48,000 积分',
        benefits: [
          '全年共 48,000 通用积分，标讯查询与深度背调通用',
          '企业客商关系图谱、关键联系人直查与投标决策研报',
          '折合 ¥23.5/千积分（续费 ¥22.5/千积分），老板长期盯盘首选',
        ],
      },
    },
  ];

  const enterpriseCards = [
    {
      tierId: 'ent_seat_monthly', tierRank: 100, productType: 'membership',
      rule: { billingCycle: 'monthly', priceMinor: isUs ? 3799 : 24800, baseCredits: 8000, bonusCredits: 2000 },
      display: {
        name: '企业团队席位 · 月付',
        description: '每席每月 10,000 通用积分汇入企业共享池',
        benefits: [
          '每席每月发放 10,000 通用积分（含 2,000 赠送积分）',
          '全团队共享标讯查询、企业背调与投标研报额度',
          '支持按成员分配席位与周期消费限额',
        ],
      },
    },
    {
      tierId: 'ent_pack_50000', tierRank: 150, productType: 'credit_pack',
      rule: { priceMinor: isUs ? 20999 : 139800, packCredits: 60000, validDays: 180, packEligibility: 'active_member' },
      display: {
        name: '企业共享加量包 · 60,000 积分',
        description: '60,000 企业共享通用积分，180 天有效',
        benefits: [
          '共 60,000 共享积分，标讯检索、深度背调与智能研判通用',
          '全团队授权席位共用，支持标书旺季高频深度尽调，先到期先扣',
        ],
      },
    },
  ];

  return { personalCards, enterpriseCards };
}

export async function seedTenderApps(pool, { operatorUserId, region, currency }) {
  const isUs = region === 'us';
  // 1 CNY = 100 credits (standard 10 credits/search = 0.10 CNY retail value vs 0.03704 CNY upstream cost)
  const creditsPerCurrency = isUs ? 700 : 100;
  const routes = [...buildShiboRoutes(isUs), ...buildTenderDeepSeekRoutes(isUs)];
  const { personalCards, enterpriseCards } = buildTenderCards(isUs);

  const appraisal = await applyDeclarativeSeed(pool, {
    appId: APPRAISAL_TENDER_APP_ID,
    appName: '估界·招投标商机雷达',
    appDescription: '面向评估与咨询机构的全国招投标商机盯盘、中标情报、深度背调与企业画像系统',
    redirectUris: [
      'https://tender.quukk.com/api/auth/unihub/callback',
      'http://127.0.0.1:3456/api/auth/unihub/callback',
    ],
    operatorUserId,
    region,
    currency,
    creditsPerCurrency,
    personalCards,
    enterpriseCards,
    routes,
    replaceCards: true,
  });

  const general = await applyDeclarativeSeed(pool, {
    appId: GENERAL_TENDER_APP_ID,
    appName: '通用招投标信息查询',
    appDescription: '全国全行业招投标大数据检索、生命周期追踪、企业深度背调与竞争对手分析平台',
    redirectUris: [
      'https://biddinginfo.quukk.com/api/auth/unihub/callback',
      'http://127.0.0.1:3457/api/auth/unihub/callback',
    ],
    operatorUserId,
    region,
    currency,
    creditsPerCurrency,
    personalCards,
    enterpriseCards,
    routes,
    replaceCards: true,
  });

  return [appraisal, general];
}
