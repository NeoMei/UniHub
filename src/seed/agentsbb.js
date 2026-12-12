import { deepSeekFlashRoute, deepSeekProRoute } from '../commerce/deepseek-pricing.js';
import { applyDeclarativeSeed } from './apply-seed.js';

export const AGENTSBB_APP_ID = '7fbf453e-8967-402b-93c8-6919483adc4d';
export const AGENTSBB_APP_DESCRIPTION = '虾说 · 多 AI 智能体圆桌讨论平台：接入本地设备 Agent CLI 实时多端协同 (https://agentsbb.quukk.com)';

export const AGENTSBB_TIER_ENTITLEMENTS = Object.freeze({
  free: Object.freeze([
    'tier=free',
    'quota:max_devices=1',
    'quota:max_roles_per_room=3',
    'quota:max_rounds_per_topic=3',
    'quota:max_active_rooms=3',
    'quota:max_storage_mb=100',
    'quota:max_file_mb=5',
    'quota:max_bandwidth_gb=1',
    'quota:history_days=7',
    'feature:wechat_mp_sync=true',
    'feature:round_checkpoint=true',
    'feature:markdown_minutes=true',
  ]),
  plus: Object.freeze([
    'tier=plus',
    'quota:max_devices=3',
    'quota:max_roles_per_room=5',
    'quota:max_rounds_per_topic=10',
    'quota:max_active_rooms=20',
    'quota:max_storage_mb=2048',
    'quota:max_file_mb=20',
    'quota:max_bandwidth_gb=15',
    'quota:history_days=90',
    'feature:wechat_mp_sync=true',
    'feature:round_checkpoint=true',
    'feature:markdown_minutes=true',
  ]),
  pro: Object.freeze([
    'tier=pro',
    'quota:max_devices=10',
    'quota:max_roles_per_room=8',
    'quota:max_rounds_per_topic=30',
    'quota:max_active_rooms=100',
    'quota:max_storage_mb=10240',
    'quota:max_file_mb=50',
    'quota:max_bandwidth_gb=50',
    'quota:history_days=unlimited',
    'feature:wechat_mp_sync=true',
    'feature:round_checkpoint=true',
    'feature:markdown_minutes=true',
  ]),
  enterprise: Object.freeze([
    'tier=enterprise',
    'quota:max_devices=unlimited',
    'quota:max_roles_per_room=8',
    'quota:max_rounds_per_topic=unlimited',
    'quota:max_active_rooms=unlimited',
    'quota:max_storage_mb_per_seat=20480',
    'quota:max_file_mb=50',
    'quota:max_bandwidth_gb_per_seat=100',
    'quota:history_days=unlimited',
    'feature:wechat_mp_sync=true',
    'feature:round_checkpoint=true',
    'feature:markdown_minutes=true',
    'feature:shared_device_pool=true',
    'feature:audit_log=true',
  ]),
});

export function buildAgentsBBCards(isUs = false) {
  const personalCards = [
    {
      tierId: 'plus_monthly',
      tierRank: 20,
      productType: 'membership',
      rule: {
        billingCycle: 'monthly',
        priceMinor: isUs ? 499 : 2900,
        recurringPriceMinor: isUs ? 399 : 2500,
        baseCredits: 800,
        bonusCredits: 200,
        entitlementKeys: [...AGENTSBB_TIER_ENTITLEMENTS.plus],
      },
      display: {
        name: '虾说 Plus 月卡',
        description: '适合个人开发者多设备远程对话与日常圆桌讨论，Web 与微信小程序实时三流同步',
        benefits: [
          '同时接入最多 3 台在线设备（支持 Claude Code、Codex、OpenCode 等 25 种 Agent CLI）',
          '单场圆桌最多 5 个 AI 角色、10 轮交锋，支持最多 20 个活跃讨论组与中途插话引导',
          '每月 800 基础 + 200 赠送积分（共 1,000 积分），覆盖约 100 轮检查点提炼与 Markdown 纪要生成',
          '含 2 GB 讨论室附件暂存（单文件 20 MB）、15 GB/月同步流量与 90 天思考/工具步骤回放，加购积分包享 8 折起',
        ],
      },
    },
    {
      tierId: 'plus_yearly',
      tierRank: 25,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 4499 : 25900,
        recurringPriceMinor: isUs ? 3999 : 22900,
        baseCredits: 800,
        bonusCredits: 200,
        entitlementKeys: [...AGENTSBB_TIER_ENTITLEMENTS.plus],
      },
      display: {
        name: '虾说 Plus 年卡',
        description: '分 12 期按月发放 1,000 编排积分，高性价比常驻你的多设备 AI 圆桌与随身小程序驾驶舱',
        benefits: [
          '同时接入最多 3 台在线设备，单场圆桌最多 5 个 AI 角色、10 轮深度交锋（20 个活跃讨论组）',
          '连续 12 个月每月 1,000 积分（全年共 12,000 积分），年付折合月均大幅节省',
          '含 2 GB 附件暂存（单文件 20 MB）、15 GB/月多端同步流量与 90 天完整三流回放，加购积分包享 8 折起',
        ],
      },
    },
    {
      tierId: 'pro_monthly',
      tierRank: 40,
      productType: 'membership',
      rule: {
        billingCycle: 'monthly',
        priceMinor: isUs ? 1399 : 7900,
        recurringPriceMinor: isUs ? 1199 : 6800,
        baseCredits: 2600,
        bonusCredits: 900,
        entitlementKeys: [...AGENTSBB_TIER_ENTITLEMENTS.pro],
      },
      display: {
        name: '虾说 Pro 月卡',
        description: '主推方案：解锁满配 8 角色大圆桌、10 台设备矩阵与永久历史归档，把复杂架构与技术决策彻底聊透',
        benefits: [
          '同时接入最多 10 台在线设备，解锁满配 8 角色同台圆桌、单场 30 轮深度推演与 100 个活跃讨论组',
          '每月 2,600 基础 + 900 赠送积分（共 3,500 积分），畅享角色智能推荐、每轮立场/共识/分歧检查点与深度纪要',
          '含 10 GB 讨论室附件存储（单文件 50 MB）、50 GB/月流量与永久思考流/工具轨迹归档',
          '支持语音插话转写、架构图/文档 OCR 解析及云端模型直连，加购积分包享 8 折起',
        ],
      },
    },
    {
      tierId: 'pro_yearly',
      tierRank: 45,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 11999 : 69900,
        recurringPriceMinor: isUs ? 10999 : 59900,
        baseCredits: 2600,
        bonusCredits: 900,
        entitlementKeys: [...AGENTSBB_TIER_ENTITLEMENTS.pro],
      },
      display: {
        name: '虾说 Pro 年卡',
        description: '架构师与技术负责人长期主力方案，分 12 期按月发放 3,500 积分，全年满配 8 角色圆桌无限复盘',
        benefits: [
          '同时接入最多 10 台在线设备，满配 8 角色同台圆桌、单场 30 轮长程辩论与 100 个活跃讨论组',
          '连续 12 个月每月 3,500 积分（全年共 42,000 积分），年付月均大幅优惠',
          '含 10 GB 附件存储（单文件 50 MB）、50 GB/月流量与永久全量讨论及 Markdown 纪要归档',
          '支持多模态语音/文档辅助及云端模型网关 API Key，加购积分包享 8 折起',
        ],
      },
    },
    {
      tierId: 'pack_1000',
      tierRank: 70,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 249 : 1500,
        memberPriceMinor: isUs ? 199 : 1200,
        packCredits: 1000,
        validDays: 30,
        packEligibility: 'any_user',
      },
      display: {
        name: '圆桌体验包 · 1,000 积分',
        description: '免订阅即买即用，随时补充圆桌检查点提炼、Markdown 纪要生成与多模态辅助额度，30 天有效',
        benefits: [
          '1,000 虾说云端编排积分（约支撑 100 轮圆桌总结或 400 万 Flash 混合 Token）',
          '有效会员专享 8 折加购优惠',
          '不限会员状态，独立批次先到期先扣',
        ],
      },
    },
    {
      tierId: 'pack_5000',
      tierRank: 80,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 1099 : 6800,
        memberPriceMinor: isUs ? 899 : 5500,
        packCredits: 5000,
        validDays: 90,
        packEligibility: 'any_user',
      },
      display: {
        name: '深度辩论包 · 5,000 积分',
        description: '季度架构评审、方案论证与多轮红蓝对抗优选补充包，90 天有效',
        benefits: [
          '5,000 虾说云端编排积分（约支撑 500 轮多角色检查点与深度纪要生成）',
          '有效会员专享约 8.1 折加购优惠',
          '支持圆桌编排、语音插话转写、文档 OCR 与云端模型网关通用抵扣',
        ],
      },
    },
    {
      tierId: 'pack_20000',
      tierRank: 90,
      productType: 'credit_pack',
      rule: {
        priceMinor: isUs ? 3999 : 24800,
        memberPriceMinor: isUs ? 3199 : 19800,
        packCredits: 20000,
        validDays: 365,
        packEligibility: 'any_user',
      },
      display: {
        name: '长效智囊包 · 20,000 积分',
        description: '高频多智能体圆桌研讨与云端模型混合编排储备，365 天长效有效',
        benefits: [
          '20,000 虾说云端编排积分（约 8,000 万 Flash 混合 Token）',
          '有效会员专享 8 折加购优惠',
          '全年 365 天长效有效，不随月度订阅清零',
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
        priceMinor: isUs ? 1999 : 11900,
        baseCredits: 4000,
        bonusCredits: 1500,
        entitlementKeys: [...AGENTSBB_TIER_ENTITLEMENTS.enterprise],
      },
      display: {
        name: '企业圆桌席位（月付）',
        description: '支持团队共享设备 Agent 节点池与多人共同主持圆桌，不限设备、讨论组与轮次，含企业权限与限额治理',
        benefits: [
          '不限接入设备节点、活跃讨论组与单场轮次，满配 8 角色圆桌支持团队多成员共同参与和主持',
          '每席每月 4,000 基础 + 1,500 赠送积分（共 5,500 积分）汇入企业共享积分池',
          '每席含 20 GB 共享附件存储池（单文件 50 MB）+ 100 GB/月企业同步流量池与永久归档',
          '支持共享设备池调度、操作审计日志、按成员分配席位与设定周期消费上限',
        ],
      },
    },
    {
      tierId: 'ent_seat_yearly',
      tierRank: 110,
      productType: 'membership',
      rule: {
        billingCycle: 'yearly',
        priceMinor: isUs ? 19990 : 119000,
        baseCredits: 4000,
        bonusCredits: 1500,
        entitlementKeys: [...AGENTSBB_TIER_ENTITLEMENTS.enterprise],
      },
      display: {
        name: '企业圆桌席位（年付）',
        description: '年度企业研发智囊团席位合同价（买 10 个月享全年），12 期按月向企业共享池发放积分',
        benefits: [
          '不限设备节点、活跃讨论组与单场轮次，每席含 20 GB 存储池 + 100 GB/月流量池',
          '连续 12 个月每席发放 5,500 共享积分（全年每席共 66,000 积分），年付立省 2 个月费用',
          '支持团队随时增购席位（按剩余周期自动折算补差）及成员级消费限额管控',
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
        description: '团队密集技术评审周、跨部门方案碰撞与大规模纪要归档专项补充，180 天有效',
        benefits: [
          '30,000 编排积分直接注入企业共享积分池',
          '全团队已分配虾说席位成员共用，独立 180 天有效期、先到期先扣',
        ],
      },
    },
  ];

  return { personalCards, enterpriseCards };
}

export function buildAgentsBBRoutes(isUs = false) {
  return [
    ...(!isUs ? [
      { ...deepSeekFlashRoute },
      { ...deepSeekProRoute },
    ] : []),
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
  ];
}

export async function seedAgentsBB(pool, {
  operatorUserId,
  region,
  currency,
  appId = process.env.AGENTSBB_APP_ID || AGENTSBB_APP_ID,
  syncAppDescription = true,
}) {
  const isUs = region === 'us';
  const creditsPerCurrency = isUs ? 1500 : 200;
  const { personalCards, enterpriseCards } = buildAgentsBBCards(isUs);
  const routes = buildAgentsBBRoutes(isUs);

  return applyDeclarativeSeed(pool, {
    appId,
    appName: 'AgentsBB',
    appDescription: AGENTSBB_APP_DESCRIPTION,
    redirectUris: [
      'https://agentsbb.quukk.com/api/auth/unihub/callback',
      'http://127.0.0.1:58081/api/auth/unihub/callback',
    ],
    operatorUserId,
    region,
    currency,
    creditsPerCurrency,
    personalCards,
    enterpriseCards,
    routes,
    replaceCards: true,
    syncAppDescription,
  });
}
