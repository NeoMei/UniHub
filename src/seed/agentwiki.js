import { deepSeekFlashRoute, deepSeekProRoute } from '../commerce/deepseek-pricing.js';
import { applyDeclarativeSeed } from './apply-seed.js';

export const AGENTWIKI_APP_ID = 'fae72367-e7b4-433c-a26e-dad7b6a8231f';

export function buildAgentWikiCards(isUs = false) {
  const personalCards = [
    {
      tierId: 'pack_1000',
      tierRank: 10,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 199 : 990,
        packCredits: 1000,
        validDays: 30,
        packEligibility: 'any_user',
      },
      display: {
        name: '轻量体验包 · 1,000 积分',
        description: '即买即用，免订阅快速体验 AI 协同编辑与问答，30 天有效',
        benefits: [
          '1,000 天枢 AI 协作积分',
          '支持文档 AI 润色、目录跨页分析与智能问答',
          '不限会员资格，先到期先扣',
        ],
      },
    },
    {
      tierId: 'pack_5000',
      tierRank: 20,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 699 : 3900,
        memberPriceMinor: isUs ? 549 : 3200,
        packCredits: 5000,
        validDays: 90,
        packEligibility: 'any_user',
      },
      display: {
        name: '知识加速包 · 5,000 积分',
        description: '季度知识整理与深度长文写作优选，90 天有效',
        benefits: [
          '5,000 天枢 AI 协作积分',
          '有效会员专享约 8.2 折加购优惠',
          '支持全空间语义检索与多文档综合重构',
        ],
      },
    },
    {
      tierId: 'pack_20000',
      tierRank: 30,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 2199 : 12800,
        memberPriceMinor: isUs ? 1699 : 9900,
        packCredits: 20000,
        validDays: 365,
        packEligibility: 'any_user',
      },
      display: {
        name: '长效创作包 · 20,000 积分',
        description: '高频知识库沉淀与重度 Agent 写作，365 天长效有效',
        benefits: [
          '20,000 天枢 AI 协作积分',
          '有效会员专享低至 7.7 折加购优惠',
          '全年 365 天长效不过期',
        ],
      },
    },
    {
      tierId: 'pro_monthly',
      tierRank: 50,
      productType: 'membership',
      rule: {
        billingCycle: 'monthly',
        priceMinor: isUs ? 899 : 4900,
        recurringPriceMinor: isUs ? 699 : 3900,
        baseCredits: 8000,
        bonusCredits: 2000,
      },
      display: {
        name: '天枢 Pro 月卡',
        description: '每月自动发放高额 AI 协作积分，加购积分包享会员折扣',
        benefits: [
          '每月 8,000 基础 + 2,000 赠送积分（共 10,000 积分）',
          '解锁全模型 AI 写作助手、知识图谱与语义向量能力',
          '加购积分包享会员专享折上折',
        ],
      },
    },
    {
      tierId: 'pro_yearly',
      tierRank: 60,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 6999 : 39900,
        recurringPriceMinor: isUs ? 5999 : 34900,
        baseCredits: 9000,
        bonusCredits: 3000,
      },
      display: {
        name: '天枢 Pro 年卡',
        description: '分 12 期按月发放 12,000 积分，长期构建个人知识大脑首选',
        benefits: [
          '每月 9,000 基础 + 3,000 赠送积分（全年共 144,000 积分）',
          '等价月均大幅节省，持续享全模型调度能力',
          '加购长效创作积分包享最低会员价',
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
        priceMinor: isUs ? 1699 : 9900,
        baseCredits: 16000,
        bonusCredits: 4000,
      },
      display: {
        name: '企业协作席位（月付）',
        description: '团队多成员与多 Agent 共享企业知识积分池及席位管控',
        benefits: [
          '每席每月 16,000 基础 + 4,000 赠送积分汇入企业共享池',
          '支持企业管理员按成员分配席位与周期消费限额',
        ],
      },
    },
    {
      tierId: 'ent_seat_yearly',
      tierRank: 110,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 16990 : 99000,
        baseCredits: 16000,
        bonusCredits: 4000,
      },
      display: {
        name: '企业协作席位（年付）',
        description: '年度企业团队协作合同价，12 期按月注入共享池',
        benefits: [
          '连续 12 个月每席发放 20,000 共享积分',
          '随时增购席位按剩余周期自动折算',
        ],
      },
    },
    {
      tierId: 'ent_pack_30000',
      tierRank: 150,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 2799 : 16800,
        packCredits: 30000,
        validDays: 180,
        packEligibility: 'active_member',
      },
      display: {
        name: '企业共享池加量包 · 30,000 积分',
        description: '团队大规模文档摄取与多智能体协作专项补充，180 天有效',
        benefits: [
          '30,000 积分注入企业共享池',
          '全团队已授权席位成员共用，先到期先扣',
        ],
      },
    },
  ];

  return { personalCards, enterpriseCards };
}

export function buildAgentWikiRoutes(isUs = false) {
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
      modelId: 'PaddleOCR-VL-1.6',
      routeId: 'baidu:PaddleOCR-VL-1.6',
      operation: 'ocr_parse',
      unit: '页',
      minBillableQty: '1',
      meterVersion: 'm_baidu_ocr_16_v1',
      routerRateVersion: 'r_baidu_v1',
      baseAmountDecimal: isUs ? '0.005' : '0.03',
      unihubMultiplier: '1.15',
    },
  ];
}

export async function seedAgentWiki(pool, {
  operatorUserId,
  region,
  currency,
  appId = process.env.AGENTWIKI_APP_ID || AGENTWIKI_APP_ID,
}) {
  const isUs = region === 'us';
  const creditsPerCurrency = isUs ? 1500 : 200;
  const { personalCards, enterpriseCards } = buildAgentWikiCards(isUs);
  const routes = buildAgentWikiRoutes(isUs);

  return applyDeclarativeSeed(pool, {
    appId,
    appName: 'AgentWiki',
    appDescription: '天枢（AgentWiki）：人与多智能体共享知识的协作空间与知识图谱平台',
    redirectUris: [
      'https://agentwiki.quukk.com/api/auth/unihub/callback',
      'http://127.0.0.1:3000/api/auth/unihub/callback',
    ],
    operatorUserId,
    region,
    currency,
    creditsPerCurrency,
    personalCards,
    enterpriseCards,
    routes,
  });
}
