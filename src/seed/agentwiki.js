import { deepSeekFlashRoute, deepSeekProRoute } from '../commerce/deepseek-pricing.js';
import { applyDeclarativeSeed } from './apply-seed.js';

export const AGENTWIKI_APP_ID = 'fae72367-e7b4-433c-a26e-dad7b6a8231f';

export const AGENTWIKI_TIER_ENTITLEMENTS = Object.freeze({
  free: Object.freeze([
    'tier=free',
    'quota:max_spaces=2',
    'quota:max_pages_per_space=100',
    'quota:max_total_pages=200',
    'quota:max_storage_mb=100',
    'quota:max_file_mb=5',
    'quota:max_bandwidth_gb=1',
    'quota:max_agents=1',
    'quota:history_days=7',
  ]),
  plus: Object.freeze([
    'tier=plus',
    'quota:max_spaces=8',
    'quota:max_pages_per_space=1000',
    'quota:max_total_pages=4000',
    'quota:max_storage_mb=1024',
    'quota:max_file_mb=10',
    'quota:max_bandwidth_gb=10',
    'quota:max_agents=5',
    'quota:history_days=90',
  ]),
  pro: Object.freeze([
    'tier=pro',
    'quota:max_spaces=30',
    'quota:max_pages_per_space=5000',
    'quota:max_total_pages=unlimited',
    'quota:max_storage_mb=5120',
    'quota:max_file_mb=25',
    'quota:max_bandwidth_gb=30',
    'quota:max_agents=20',
    'quota:history_days=unlimited',
  ]),
  enterprise: Object.freeze([
    'tier=enterprise',
    'quota:max_spaces=unlimited',
    'quota:max_pages_per_space=unlimited',
    'quota:max_total_pages=unlimited',
    'quota:max_storage_mb_per_seat=10240',
    'quota:max_file_mb=50',
    'quota:max_bandwidth_gb_per_seat=50',
    'quota:max_agents=unlimited',
    'quota:history_days=unlimited',
    'feature:review_queue=true',
    'feature:audit_log=true',
  ]),
});

export function buildAgentWikiCards(isUs = false) {
  const personalCards = [
    {
      tierId: 'pack_1000',
      tierRank: 10,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 249 : 1500,
        memberPriceMinor: isUs ? 199 : 1200,
        packCredits: 1000,
        validDays: 30,
        packEligibility: 'any_user',
      },
      display: {
        name: '轻量体验包 · 1,000 积分',
        description: '即买即用，免订阅快速补充 AI 协同编辑与问答额度，30 天有效',
        benefits: [
          '1,000 天枢 AI 协作积分（约 400 万 Flash 混合 Token）',
          '有效会员专享 8 折加购优惠',
          '不限会员资格，先到期先扣',
        ],
      },
    },
    {
      tierId: 'pack_5000',
      tierRank: 20,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 1099 : 6800,
        memberPriceMinor: isUs ? 899 : 5500,
        packCredits: 5000,
        validDays: 90,
        packEligibility: 'any_user',
      },
      display: {
        name: '知识加速包 · 5,000 积分',
        description: '季度知识整理与深度长文写作优选，90 天有效',
        benefits: [
          '5,000 天枢 AI 协作积分（约 2,000 万 Flash 混合 Token）',
          '有效会员专享约 8.1 折加购优惠',
          '支持全空间语义检索、OCR 解析与多文档综合重构',
        ],
      },
    },
    {
      tierId: 'pack_20000',
      tierRank: 30,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 3999 : 24800,
        memberPriceMinor: isUs ? 3199 : 19800,
        packCredits: 20000,
        validDays: 365,
        packEligibility: 'any_user',
      },
      display: {
        name: '长效创作包 · 20,000 积分',
        description: '高频知识库沉淀与重度 Agent 写作，365 天长效有效',
        benefits: [
          '20,000 天枢 AI 协作积分（约 8,000 万 Flash 混合 Token）',
          '有效会员专享 8 折加购优惠',
          '全年 365 天长效不过期',
        ],
      },
    },
    {
      tierId: 'plus_monthly',
      tierRank: 40,
      productType: 'membership',
      rule: {
        billingCycle: 'monthly',
        priceMinor: isUs ? 699 : 3900,
        recurringPriceMinor: isUs ? 599 : 3200,
        baseCredits: 1200,
        bonusCredits: 300,
        entitlementKeys: [...AGENTWIKI_TIER_ENTITLEMENTS.plus],
      },
      display: {
        name: '天枢 Plus 月卡',
        description: '面向个人开发者与多项目托管，含独立云存储、带宽保障与日常 AI 协作',
        benefits: [
          '最多 8 个 Space，单 Space 至多 1,000 篇（总计 4,000 篇），含 1 GB 附件存储与 10 GB/月流量',
          '每月 1,200 基础 + 300 赠送积分（共 1,500 积分，约 600 万 Flash 混合 Token）',
          '支持 5 个 Agent 凭据与 90 天版本历史，加购积分包享 8 折起',
        ],
      },
    },
    {
      tierId: 'plus_yearly',
      tierRank: 45,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 5999 : 32900,
        recurringPriceMinor: isUs ? 4999 : 29900,
        baseCredits: 1200,
        bonusCredits: 300,
        entitlementKeys: [...AGENTWIKI_TIER_ENTITLEMENTS.plus],
      },
      display: {
        name: '天枢 Plus 年卡',
        description: '分 12 期按月发放 1,500 积分，高性价比长期托管个人与代码库知识空间',
        benefits: [
          '最多 8 个 Space，单 Space 至多 1,000 篇（总计 4,000 篇），含 1 GB 附件存储与 10 GB/月流量',
          '连续 12 个月每月 1,500 积分（全年共 18,000 积分），年付折合月均大幅节省',
          '支持 5 个 Agent 凭据与 90 天版本历史，加购积分包享 8 折起',
        ],
      },
    },
    {
      tierId: 'pro_monthly',
      tierRank: 50,
      productType: 'membership',
      rule: {
        billingCycle: 'monthly',
        priceMinor: isUs ? 1499 : 8900,
        recurringPriceMinor: isUs ? 1299 : 7500,
        baseCredits: 3000,
        bonusCredits: 1000,
        entitlementKeys: [...AGENTWIKI_TIER_ENTITLEMENTS.pro],
      },
      display: {
        name: '天枢 Pro 月卡',
        description: '主推方案：大空间容量、高速附件流量与高额 AI 协作积分，满足多仓库知识化与重度写作',
        benefits: [
          '最多 30 个 Space，不限总文章数（单 Space 5,000 篇），含 5 GB 附件存储与 30 GB/月流量',
          '每月 3,000 基础 + 1,000 赠送积分（共 4,000 积分，约 1,600 万 Flash 混合 Token）',
          '支持 20 个 Agent 凭据与永久版本历史，加购积分包享 8 折起',
        ],
      },
    },
    {
      tierId: 'pro_yearly',
      tierRank: 60,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 12999 : 74900,
        recurringPriceMinor: isUs ? 11999 : 69900,
        baseCredits: 3000,
        bonusCredits: 1000,
        entitlementKeys: [...AGENTWIKI_TIER_ENTITLEMENTS.pro],
      },
      display: {
        name: '天枢 Pro 年卡',
        description: '分 12 期按月发放 4,000 积分，长期构建个人知识大脑与高流量托管首选',
        benefits: [
          '最多 30 个 Space，不限总文章数（单 Space 5,000 篇），含 5 GB 附件存储与 30 GB/月流量',
          '连续 12 个月每月 4,000 积分（全年共 48,000 积分），年付月均大幅节省',
          '支持 20 个 Agent 凭据与永久版本历史，加购积分包享 8 折起',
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
        priceMinor: isUs ? 2199 : 12900,
        baseCredits: 4500,
        bonusCredits: 1500,
        entitlementKeys: [...AGENTWIKI_TIER_ENTITLEMENTS.enterprise],
      },
      display: {
        name: '企业协作席位（月付）',
        description: '不限 Space 与文章容量，含企业共享存储/带宽池、多 Agent 协作积分池及权限治理',
        benefits: [
          '不限 Space、文章与 Agent 凭据，每席含 10 GB 存储池 + 50 GB/月企业流量池',
          '每席每月 4,500 基础 + 1,500 赠送积分（共 6,000 积分）汇入企业共享池',
          '含审核发布队列、审计日志及按成员分配席位与周期消费限额',
        ],
      },
    },
    {
      tierId: 'ent_seat_yearly',
      tierRank: 110,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 21990 : 129000,
        baseCredits: 4500,
        bonusCredits: 1500,
        entitlementKeys: [...AGENTWIKI_TIER_ENTITLEMENTS.enterprise],
      },
      display: {
        name: '企业协作席位（年付）',
        description: '年度企业团队协作合同价，12 期按月注入共享池',
        benefits: [
          '不限 Space、文章与 Agent 凭据，每席含 10 GB 存储池 + 50 GB/月企业流量池',
          '连续 12 个月每席发放 6,000 共享积分（全年每席 72,000 积分）',
          '随时增购席位按剩余周期自动折算',
        ],
      },
    },
    {
      tierId: 'ent_pack_30000',
      tierRank: 150,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 4999 : 32800,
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
