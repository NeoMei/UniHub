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

export function buildTenderCards(isUs = false) {
  const personalCards = [
    {
      tierId: 'pack_3000', tierRank: 10, productType: 'credit_pack',
      rule: { priceMinor: isUs ? 1149 : 7500, memberPriceMinor: isUs ? 969 : 6300, packCredits: 3000, validDays: 30, packEligibility: 'any_user' },
      display: {
        name: '轻量尝鲜包 · 3,000 积分',
        description: '即买即用，免订阅短期验证商机，30 天有效',
        benefits: ['3,000 标讯查询积分（约可检索 300 次）', '支持标讯搜索、详情、企业画像全接口', '有效会员专享约 8.4 折加购优惠，先到期先扣'],
      },
    },
    {
      tierId: 'pack_10000', tierRank: 20, productType: 'credit_pack',
      rule: { priceMinor: isUs ? 3599 : 23800, memberPriceMinor: isUs ? 2999 : 19800, packCredits: 10000, validDays: 90, packEligibility: 'any_user' },
      display: {
        name: '商机加速包 · 10,000 积分',
        description: '季度日常盯盘与同行追踪优选，90 天有效',
        benefits: ['10,000 标讯查询积分（约可检索 1,000 次）', '有效会员专享约 8.3 折加购优惠', '支持二期深度结构化评标与联系人情报'],
      },
    },
    {
      tierId: 'pack_30000', tierRank: 30, productType: 'credit_pack',
      rule: { priceMinor: isUs ? 10499 : 68800, memberPriceMinor: isUs ? 8799 : 57800, packCredits: 30000, validDays: 365, packEligibility: 'any_user' },
      display: {
        name: '年度海量包 · 30,000 积分',
        description: '高频市场开发与竞争对手复盘，365 天长效有效',
        benefits: ['30,000 标讯查询积分（约可检索 3,000 次）', '有效会员加购立省 ¥110（约 8.4 折）', '全年 365 天长效不过期'],
      },
    },
    {
      tierId: 'pro_monthly', tierRank: 50, productType: 'membership',
      rule: { billingCycle: 'monthly', priceMinor: isUs ? 1399 : 8800, recurringPriceMinor: isUs ? 1099 : 6800, baseCredits: 2900, bonusCredits: 700 },
      display: {
        name: '专业版月卡',
        description: '每月自动发放标讯积分，加购积分包享会员专享折扣',
        benefits: ['每月 2,900 基础 + 700 赠送积分（共 3,600 积分，约可检索 360 次）', '全国全量招中标、AI 找标与企业画像权限', '加购积分包享会员专享折上折'],
      },
    },
    {
      tierId: 'pro_yearly', tierRank: 60, productType: 'membership',
      rule: { billingCycle: 'yearly', priceMinor: isUs ? 11499 : 73800, recurringPriceMinor: isUs ? 10599 : 68800, baseCredits: 2900, bonusCredits: 700 },
      display: {
        name: '专业版年卡',
        description: '分 12 期按月发放标讯积分，企业负责人长期盯盘首选',
        benefits: ['每月 2,900 基础 + 700 赠送积分（全年共 43,200 积分，约 4,320 次检索）', '企业客商关系图谱与关键联系人直查', '加购海量积分包享会员专享优惠价'],
      },
    },
  ];

  const enterpriseCards = [
    {
      tierId: 'ent_seat_monthly', tierRank: 100, productType: 'membership',
      rule: { billingCycle: 'monthly', priceMinor: isUs ? 2999 : 19900, baseCredits: 8000, bonusCredits: 2000 },
      display: {
        name: '企业团队席位（月付）',
        description: '多成员共享企业标讯积分池与席位权限管控',
        benefits: ['每席每月 8,000 基础 + 2,000 赠送积分（共 10,000 积分）汇入企业共享池', '支持按成员分配席位与周期消费限额'],
      },
    },
    {
      tierId: 'ent_pack_50000', tierRank: 150, productType: 'credit_pack',
      rule: { priceMinor: isUs ? 14499 : 95800, packCredits: 50000, validDays: 180, packEligibility: 'active_member' },
      display: {
        name: '企业共享池加量包 · 50,000 积分',
        description: '团队投标旺季专项补充，180 天有效',
        benefits: ['50,000 企业共享积分（约可检索 5,000 次）', '全团队授权席位共用，先到期先扣'],
      },
    },
  ];

  return { personalCards, enterpriseCards };
}

export async function seedTenderApps(pool, { operatorUserId, region, currency }) {
  const isUs = region === 'us';
  // 1 CNY = 100 credits (standard 10 credits/search = 0.10 CNY retail value vs 0.03704 CNY upstream cost)
  const creditsPerCurrency = isUs ? 700 : 100;
  const routes = buildShiboRoutes(isUs);
  const { personalCards, enterpriseCards } = buildTenderCards(isUs);

  const appraisal = await applyDeclarativeSeed(pool, {
    appId: APPRAISAL_TENDER_APP_ID,
    appName: '估界·招投标商机雷达',
    appDescription: '面向评估与咨询机构的全国招投标商机盯盘、中标情报与企业画像系统',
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
    appDescription: '全国全行业招投标大数据检索、生命周期追踪与竞争对手分析平台',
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
