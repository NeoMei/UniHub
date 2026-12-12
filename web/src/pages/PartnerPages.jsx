import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Award,
  Boxes,
  Check,
  CheckCircle2,
  CircleOff,
  Clock,
  Coins,
  Copy,
  Crop,
  Download,
  FileText,
  Gift,
  ImagePlus,
  Layers,
  Lock,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingUp,
  Upload,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { ConnectedAppSwitcher } from '../components/ConnectedAppSwitcher.jsx';
import { NavLink } from '../components/Layout.jsx';
import { QrImageCropModal, loadImageFromDataUrl } from '../components/QrImageCropModal.jsx';
import { apiRequest, formatDateTime, formatMoney } from '../lib/api.js';

const CHANNEL_LABELS = {
  wechat: '微信收款',
  alipay: '支付宝收款',
};

const COMMISSION_STATUS_META = {
  pending: { label: '待结算（7天保护期）', badgeClass: 'bg-amber-50 text-amber-800 border-amber-200' },
  settled: { label: '已结算入账', badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  partially_reversed: { label: '部分退费冲销', badgeClass: 'bg-orange-50 text-orange-800 border-orange-200' },
  reversed: { label: '已全额退费关闭', badgeClass: 'bg-slate-100 text-slate-600 border-slate-200' },
};

const WITHDRAWAL_STATUS_META = {
  pending: { label: '待管理员打款', badgeClass: 'bg-amber-50 text-amber-800 border-amber-200' },
  paid: { label: '已打款', badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  rejected: { label: '已驳回', badgeClass: 'bg-red-50 text-red-700 border-red-200' },
};

const ATTRIBUTION_SOURCE_LABELS = {
  link_cookie: '推广链接 / 扫码注册',
  web_register: '网页填写分销码注册',
  device_register: '客户端填写分销码注册',
};

const REFERRAL_CONVERSION_META = {
  converted: { label: '已充值转化', badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  registered: { label: '已注册未充值', badgeClass: 'bg-sky-50 text-sky-800 border-sky-200' },
  refunded: { label: '已全额退费', badgeClass: 'bg-slate-100 text-slate-600 border-slate-200' },
};

const EMPTY_LIST = [];
const ACCEPTED_QR_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_RAW_QR_FILE_BYTES = 10 * 1024 * 1024; // 10 MB raw phone screenshot limit

const ERROR_MESSAGES = {
  wechat_qr_required: '微信收款方式必须上传清晰的原图收款二维码（支持 PNG / JPG / WebP）。',
  invalid_qr_image: '收款二维码图片格式无效或无法解析，请上传清晰的 PNG、JPG 或 WebP 图片。',
  invalid_qr_avatar: '二维码头像图片格式无效或无法解析，请上传清晰的 PNG、JPG 或 WebP 图片。',
  profile_avatar_not_found: '当前账号尚未设置个人头像，请直接上传一张头像图片。',
  qr_image_too_large: '原图超过 10MB，请裁剪或压缩后上传。',
  invalid_recipient_name: '请填写有效的收款人真实姓名（1~80 字）。',
  invalid_account_identifier: '请填写有效的微信或支付宝账号。',
  invalid_payout_channel: '请选择微信或支付宝作为收款方式。',
  invalid_withdrawal_amount: '请输入有效的提现金额（精确到分）。',
  withdrawal_below_minimum: '单次提现金额需不少于 ¥50.00。',
  insufficient_available_commission: '输入金额超过当前可提现余额。',
  withdrawal_already_pending: '你有一笔提现申请正在等待管理员打款，处理完成后可再次申请。',
  partner_has_clawback_arrears: '当前账户存在因用户退费产生的待抵扣佣金，待后续结算收益自动抵扣清零后可申请提现。',
  partner_suspended: '当前分销合伙人资格已被暂停，如有疑问请联系平台管理员。',
  payout_method_not_configured: '所选收款方式尚未完成配置，请先保存收款信息。',
};

function mapPartnerError(err) {
  return ERROR_MESSAGES[err?.code] || '操作未完成，请检查输入或稍后重试。';
}

function makeQrError(code = 'invalid_qr_image') {
  const err = new Error(code);
  err.code = code;
  return err;
}

function readBlobAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      if (!result.startsWith('data:image/') || !result.includes(',')) {
        reject(makeQrError('invalid_qr_image'));
        return;
      }
      resolve(result);
    };
    reader.onerror = () => reject(makeQrError('invalid_qr_image'));
    reader.readAsDataURL(blob);
  });
}

async function readRawQrSourceForCrop(file) {
  if (!file) throw makeQrError('invalid_qr_image');
  if (!ACCEPTED_QR_TYPES.has(file.type)) {
    throw makeQrError('invalid_qr_image');
  }
  if (file.size > MAX_RAW_QR_FILE_BYTES) {
    throw makeQrError('qr_image_too_large');
  }

  const dataUrl = await readBlobAsDataUrl(file);
  const img = await loadImageFromDataUrl(dataUrl);
  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;
  if (!srcWidth || !srcHeight) {
    throw makeQrError('invalid_qr_image');
  }
  return {
    sourceDataUrl: dataUrl,
    fileName: file.name || 'qrcode.png',
  };
}

function parseYuanToMinorString(input) {
  const trimmed = String(input ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, frac = ''] = trimmed.split('.');
  const minor = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
  return minor > 0n ? minor.toString() : null;
}

function formatMinorToInputYuan(minorStr) {
  const raw = BigInt(minorStr ?? '0');
  if (raw <= 0n) return '';
  const whole = raw / 100n;
  const frac = (raw % 100n).toString().padStart(2, '0');
  return `${whole}.${frac}`;
}

function formatPartnerRateBps(rateBps) {
  const bps = Number(rateBps ?? 1000);
  if (!Number.isFinite(bps)) return '10%';
  const whole = Math.trunc(bps / 100);
  const rem = Math.abs(bps % 100);
  if (rem === 0) return `${whole}%`;
  if (rem % 10 === 0) return `${whole}.${rem / 10}%`;
  return `${whole}.${String(rem).padStart(2, '0')}%`;
}

const PARTNER_POLICY_CLAUSES = [
  {
    badge: '条款 01 · 准入与开通',
    icon: Gift,
    title: '0 元零门槛入驻，即刻取链',
    highlight: '免加盟费 · 免押金 · 免人工审批等待',
    body: '注册或登录归一（UniHub）账号，在合伙人后台实名登记微信收款（需上传收款二维码）或支付宝账号，保存即刻开通并生成 8 位专属邀请码、推广短链及可嵌入个人/品牌头像的推广二维码。',
  },
  {
    badge: '条款 02 · 锁客与有效期',
    icon: Lock,
    title: '一旦锁定用户，终身分成',
    highlight: '新用户首次注册唯一锁定 · 永久有效不过期',
    body: '新用户在首次注册归一或任一接入产品时，通过你的推广链接（自动写入 30 天加密归因 Cookie）、专属二维码或手动填入邀请码完成建号，归属关系即永久锁定，不可篡改、永不失效。',
  },
  {
    badge: '条款 03 · 比例与计佣公式',
    icon: Coins,
    title: '统一 10% 现金返佣，上不封顶',
    highlight: '实际返佣 = (个人现金实付 - 退费金额) × 10%',
    body: '被锁定用户的首笔充值与后续无限次续费、复购统一按 10% 计算现金返佣。不设单笔上限、不设单客累计封顶、不设业绩阶梯门槛，分成比例长期稳定不随时间递减。',
  },
  {
    badge: '条款 04 · 跨产品互通范围',
    icon: Layers,
    title: '一次绑定，全生态应用与新品通享',
    highlight: '全系接入应用 + 归一共享钱包 + 未来新增产品',
    body: '依托归一统一身份与计费底座，用户哪怕从单一产品推广链接注册锁定，后续在全部已接入生态产品、共享钱包以及平台未来新上架的所有产品中发起个人现金充值，均自动为你计佣。',
  },
  {
    badge: '条款 05 · 结算与退费冲销',
    icon: Clock,
    title: '实时出账，7 天保护期自动结算',
    highlight: '支付秒级可见 · 满 7 天无在途退费自动入账',
    body: '充值成功即刻生成待结算账单；满 7 天退费保护期自动转入可提现余额。保护期内退费按净额重算；已结算订单若后续退费，优先扣减可用余额，不足部分由后续新收益自动冲抵，无需额外补缴。',
  },
  {
    badge: '条款 06 · 提现门槛与打款',
    icon: Wallet,
    title: '满 ¥50.00 随时提现，微信 / 支付宝直打',
    highlight: '精确到分自由提现 · 账单与打款凭证全程可查',
    body: '可提现余额满 ¥50.00（且无待抵扣退费差额）即可随时发起提现，支持自由选择已配置的微信或支付宝收款账户。平台管理员核对后直接扫码或转账打款，资金直达个人账户。',
  },
];

const ELIGIBLE_COMMISSION_RULES = [
  {
    title: '新客首充及终身无限次续费复购',
    detail: '被锁定用户本人在应用内直充购买会员订阅、算力/积分包，或在归一共享钱包充值现金余额，首单与后续每一笔复购均按 10% 计佣。',
  },
  {
    title: '跨生态多产品交叉充值消费',
    detail: '从 A 产品注册锁定的用户，后续使用同一归一账号登录 B 产品、C 产品或共享钱包产生的全部个人现金充值，系统自动识别并归因到你名下。',
  },
  {
    title: '全渠道首次注册归因（链接 / 扫码 / 邀请码）',
    detail: '点击 /r/邀请码 短链（30 天内同浏览器注册自动绑定）、扫描专属海报二维码注册、或在网页与桌面客户端注册页填写邀请码，均享受同等终身锁定权益。',
  },
  {
    title: '平台后续新接入生态产品自动覆盖',
    detail: '无需重新申请代理资格或让老客二次绑定；平台未来新上架接入归一计费体系的全部应用，你已锁定的存量用户充值自动享有 10% 分成。',
  },
];

const INELIGIBLE_BOUNDARY_RULES = [
  {
    title: '历史已注册老用户不支持事后补绑或改绑',
    detail: '锁客仅在全新用户首次注册建号瞬间生效；已拥有归一账号或从历史系统迁移的老用户登录、切换应用或充值，均无法补填或变更邀请人。',
  },
  {
    title: '合伙人自推自充不计佣',
    detail: '合伙人不可使用自己的推广链接或邀请码绑定本人账号，本人名下个人账户的充值订单系统自动识别排除，不计入返佣。',
  },
  {
    title: '企业账户充值、团队席位采购与他人代充不计佣',
    detail: '分销返佣严格限定为被锁定用户本人对其「个人账户」发起的现金充值；企业团队账户充值、企业采购或非本人账户代充不纳入个人分销计佣。',
  },
  {
    title: '钱包既有余额二次划扣与已退费金额不重复计佣',
    detail: '佣金已在「个人现金充值到账」环节一次性按 10% 计提；后续消耗钱包既有余额兑换套餐、使用赠送额度，以及发生退款的金额不再计佣。',
  },
];

const PARTNER_WORKFLOW_STEPS = [
  {
    step: '01',
    title: '登记收款，秒级开通',
    desc: '登录合伙人后台配置微信（附收款码）或支付宝实名收款信息，即刻生成专属邀请码、推广链接与二维码。',
  },
  {
    step: '02',
    title: '单品定向或全系分发',
    desc: '可按目标客群一键切换具体产品生成定向推广短链与带头像二维码海报，也可直接分发全生态通用链接。',
  },
  {
    step: '03',
    title: '首注锁客，实时追踪',
    desc: '新用户首次注册即永久锁定归属；后台实时展示「已注册未充值」与「已充值转化」用户名单及各产品转化数据。',
  },
  {
    step: '04',
    title: '自动结算，满 ¥50 提现',
    desc: '每笔个人现金充值实时生成 10% 待结算账单，满 7 天保护期自动入账，满 ¥50.00 随时申请微信或支付宝提现。',
  },
];

const REVENUE_PROJECTIONS = [
  {
    tier: '个人推荐 / 技术与行业博主',
    lockedUsers: '累计锁定 50 位活跃付费用户',
    assumption: '跨产品年均个人净充值 ¥600 / 人',
    annualCommission: '¥3,000 / 年',
    note: '一次分享长期有效，用户次年续订会员或加购积分继续自动分账',
  },
  {
    tier: '垂直社群主理人 / 自媒体 KOL',
    lockedUsers: '累计锁定 200 位高频付费用户',
    assumption: '跨产品年均个人净充值 ¥1,000 / 人',
    annualCommission: '¥20,000 / 年',
    note: '多款 AI 工具与标讯应用交叉复购，单客生命周期价值持续放大',
    featured: true,
  },
  {
    tier: '行业咨询机构 / 深度渠道合伙人',
    lockedUsers: '累计锁定 500 位深度付费用户',
    assumption: '跨产品年均个人净充值 ¥2,000 / 人',
    annualCommission: '¥100,000 / 年',
    note: '存量锁定客群逐年沉淀叠加，长尾被动分成现金流上不封顶',
  },
];

export function PartnerLandingPage({ session, publicApps = [], onNavigate }) {
  const appNames = publicApps.map((a) => a.name).filter(Boolean);
  return (
    <div className="mx-auto max-w-6xl space-y-12 px-4 py-10 sm:px-6 sm:py-12">
      {/* Ad-Poster Campaign Hero Banner */}
      <section
        data-testid="partner-ad-hero"
        className="relative overflow-hidden rounded-3xl border border-[#0E3F4B] bg-gradient-to-br from-[#061820] via-[#0B2D39] to-[#087F8C] text-white shadow-xl"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 1200 640"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <defs>
            <radialGradient id="partner-hero-gold" cx="18%" cy="18%" r="52%">
              <stop offset="0%" stopColor="#FBBF24" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#FBBF24" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="partner-hero-mint" cx="86%" cy="26%" r="54%">
              <stop offset="0%" stopColor="#35C4A3" stopOpacity="0.30" />
              <stop offset="100%" stopColor="#35C4A3" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="partner-hero-beam" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.08" />
              <stop offset="50%" stopColor="#35C4A3" stopOpacity="0.05" />
              <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
            </linearGradient>
          </defs>
          <rect width="1200" height="640" fill="url(#partner-hero-gold)" />
          <rect width="1200" height="640" fill="url(#partner-hero-mint)" />
          <polygon points="640,0 920,0 560,640 280,640" fill="url(#partner-hero-beam)" />
          <circle cx="1030" cy="140" r="210" fill="none" stroke="#5CE6C4" strokeOpacity="0.14" strokeWidth="1.5" />
          <circle cx="1030" cy="140" r="310" fill="none" stroke="#FCD34D" strokeOpacity="0.10" strokeWidth="1" />
          <path d="M0 520 H1200" stroke="#FFFFFF" strokeOpacity="0.06" strokeWidth="1" />
        </svg>

        <div className="relative z-10 grid items-center gap-8 px-7 py-7 sm:px-10 sm:py-9 lg:grid-cols-[1.15fr_0.85fr] lg:gap-10 lg:px-12 lg:py-10">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300/45 bg-amber-300/15 px-3.5 py-1 text-xs font-bold tracking-wide text-amber-200">
                <Sparkles className="h-3.5 w-3.5 text-amber-300" />
                归一（UniHub）全生态代理合伙人招募
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-[#35C4A3]/45 bg-[#35C4A3]/15 px-3 py-1 text-xs font-semibold text-[#8AF5DA]">
                0 元入驻 · 官方直结
              </span>
            </div>

            <h1 className="mt-5 tracking-tight">
              <span className="block bg-gradient-to-r from-amber-200 via-amber-300 to-[#5CE6C4] bg-clip-text text-3xl font-black leading-[1.18] text-transparent sm:text-5xl">
                一旦锁定用户，终身分成
              </span>
              <span className="mt-3 block text-2xl font-extrabold leading-snug text-white sm:text-[34px]">
                全生态产品长期享{' '}
                <span className="text-amber-200 underline decoration-amber-300/80 decoration-4 underline-offset-8">
                  10% 现金充值返佣
                </span>
              </span>
            </h1>

            <p className="mt-5 max-w-2xl text-sm leading-relaxed text-white/85 sm:text-base">
              新用户在首次注册时通过你的<strong className="font-semibold text-white">推广链接、专属二维码或邀请码</strong>完成一次绑定，归属关系即刻永久锁定。此后该用户在<strong className="font-semibold text-white">归一（UniHub）全部已接入生态产品与共享钱包</strong>中的每一笔个人现金充值、续订与复购，均按实付净额的 <strong className="font-bold text-amber-200">10%</strong> 自动为你分账——不限次数、不设封顶、比例永不衰减。
            </p>

            <div className="mt-5 flex flex-wrap items-center gap-2 text-xs font-semibold">
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-1.5 text-white">
                <Lock className="h-3.5 w-3.5 text-amber-300" />
                首注一次锁定 · 永久归属
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-1.5 text-white">
                <Layers className="h-3.5 w-3.5 text-[#5CE6C4]" />
                一码通推全系应用与新品
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-1.5 text-white">
                <ShieldCheck className="h-3.5 w-3.5 text-[#5CE6C4]" />
                7 天自动结算 · 满 ¥50 提现
              </span>
            </div>

            <div className="mt-8 flex flex-wrap items-center gap-3.5">
              {session?.user ? (
                <NavLink
                  href="/console/partner"
                  onNavigate={onNavigate}
                  className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-amber-300 via-amber-200 to-[#35C4A3] px-6 py-3.5 text-sm font-extrabold text-[#072029] shadow-lg transition hover:brightness-105"
                >
                  <span>进入分销合伙人后台</span>
                  <ArrowRight className="h-4 w-4" />
                </NavLink>
              ) : (
                <>
                  <a
                    href="/register?return_to=%2Fconsole%2Fpartner"
                    className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-amber-300 via-amber-200 to-[#35C4A3] px-6 py-3.5 text-sm font-extrabold text-[#072029] shadow-lg transition hover:brightness-105"
                  >
                    <span>立即免费注册成为合伙人</span>
                    <ArrowRight className="h-4 w-4" />
                  </a>
                  <a
                    href="/login?return_to=%2Fconsole%2Fpartner"
                    className="inline-flex items-center gap-2 rounded-xl border border-white/30 bg-white/10 px-5 py-3.5 text-sm font-semibold text-white backdrop-blur-xs transition hover:border-white/55 hover:bg-white/20"
                  >
                    已有账号，登录开通取链
                  </a>
                </>
              )}
              <a
                href="#partner-policy"
                className="inline-flex items-center gap-1 px-2 py-2 text-xs font-semibold text-white/80 underline-offset-4 transition hover:text-amber-200 hover:underline"
              >
                查看完整代理政策条款 ↓
              </a>
            </div>
          </div>

          {/* Right Poster Visual Showcase Card */}
          <div className="rounded-2xl border border-white/20 bg-[#05161D]/80 p-6 shadow-2xl backdrop-blur-md sm:p-7">
            <div className="flex items-center justify-between gap-2 border-b border-white/12 pb-4">
              <div className="flex items-center gap-2 text-xs font-bold tracking-wide text-[#8AF5DA]">
                <Award className="h-4 w-4 text-amber-300" />
                <span>代理收益核心机制</span>
              </div>
              <span className="rounded-full bg-amber-300 px-2.5 py-0.5 text-[11px] font-extrabold text-[#072029]">
                终身分成保障
              </span>
            </div>

            <div className="mt-5 flex items-baseline justify-between gap-4 rounded-2xl border border-amber-300/30 bg-gradient-to-r from-amber-300/15 via-amber-200/10 to-[#35C4A3]/15 px-5 py-4">
              <div>
                <div className="text-xs font-semibold text-amber-200">全生态个人现金净充值返佣</div>
                <div className="mt-1 text-5xl font-black tracking-tight text-amber-300 sm:text-6xl">
                  10<span className="text-3xl sm:text-4xl">%</span>
                </div>
              </div>
              <div className="space-y-1 text-right text-xs text-white/85">
                <div className="font-bold text-white">单笔无上限 · 单客无封顶</div>
                <div>首充与后续复购同享 10%</div>
                <div className="text-[#8AF5DA]">底层账本逐笔实时核算</div>
              </div>
            </div>

            <div className="mt-4 space-y-2.5">
              <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white">1. 新客首次注册绑定你的邀请码</div>
                  <div className="mt-0.5 text-[11px] text-white/65">支持 30 天短链自动追踪 / 扫码 / 手填邀请码</div>
                </div>
                <span className="shrink-0 rounded-md border border-amber-300/40 bg-amber-300/15 px-2 py-0.5 text-[11px] font-bold text-amber-200">
                  永久锁定
                </span>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white">2. 在任意接入产品或钱包个人充值</div>
                  <div className="mt-0.5 text-[11px] text-white/65">订阅会员、买算力积分包、钱包续费全部归因</div>
                </div>
                <span className="shrink-0 rounded-md border border-[#35C4A3]/40 bg-[#35C4A3]/20 px-2 py-0.5 text-[11px] font-bold text-[#8AF5DA]">
                  笔笔 +10%
                </span>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white">3. 未来新上架产品自动纳入分成</div>
                  <div className="mt-0.5 text-[11px] text-white/65">无需二次推广绑定，长尾复利持续躺赚</div>
                </div>
                <span className="shrink-0 rounded-md border border-amber-300/40 bg-amber-300/15 px-2 py-0.5 text-[11px] font-bold text-amber-200">
                  终身分成
                </span>
              </div>
            </div>

            <div className="mt-4 rounded-xl border border-amber-300/35 bg-amber-300/12 px-4 py-2.5 text-center text-xs font-semibold text-amber-100">
              核心承诺：一旦锁定用户，终身分成 · 收益长期有效
            </div>
          </div>
        </div>

        {/* Hero Bottom KPI & Ecosystem Strip */}
        <div className="relative z-10 border-t border-white/15 bg-[#041218]/65 px-7 py-5 sm:px-10 lg:px-12">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <div className="text-lg font-extrabold text-amber-300 sm:text-xl">0 元免费开通</div>
              <div className="mt-0.5 text-xs text-white/70">登记微信或支付宝即刻成为合伙人</div>
            </div>
            <div>
              <div className="text-lg font-extrabold text-[#7CF3D4] sm:text-xl">30 天防丢追踪</div>
              <div className="mt-0.5 text-xs text-white/70">推广链接签名 Cookie 自动归因锁客</div>
            </div>
            <div>
              <div className="text-lg font-extrabold text-white sm:text-xl">7 天自动结算</div>
              <div className="mt-0.5 text-xs text-white/70">退费保护期满自动转入可提现余额</div>
            </div>
            <div>
              <div className="text-lg font-extrabold text-amber-300 sm:text-xl">¥50.00 起提</div>
              <div className="mt-0.5 text-xs text-white/70">支持微信收款码与支付宝快速打款</div>
            </div>
          </div>

          {appNames.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/10 pt-4">
              <span className="text-xs font-semibold text-white/75">一码通推已接入产品：</span>
              {appNames.map((name) => (
                <span
                  key={name}
                  className="rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs font-semibold text-white"
                >
                  {name}
                </span>
              ))}
              <span className="rounded-full border border-[#35C4A3]/40 bg-[#35C4A3]/15 px-3 py-1 text-xs font-semibold text-[#8AF5DA]">
                归一共享钱包
              </span>
              <span className="rounded-full border border-dashed border-amber-300/45 bg-amber-300/10 px-3 py-1 text-xs font-medium text-amber-200">
                + 后续新增接入的全部产品自动生效
              </span>
            </div>
          )}
        </div>
      </section>

      {/* Section 2: Complete & Explicit Agency Policy Clauses */}
      <section id="partner-policy" className="scroll-mt-20 space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-[#087F8C]/10 px-3 py-1 text-xs font-semibold text-[#087F8C]">
              <FileText className="h-3.5 w-3.5" />
              官方代理政策细则
            </div>
            <h2 className="mt-2.5 text-2xl font-bold tracking-tight text-[#142B35] sm:text-3xl">
              六大代理政策条款，规则清晰透明
            </h2>
            <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-[#536D77]">
              从准入门槛、永久锁客机制、分成计算公式到退费冲销与提现打款，所有代理政策均固化于归一底层不可变结算账本，系统自动执行、逐笔可查。
            </p>
          </div>
          <div className="rounded-xl border border-[#087F8C]/25 bg-[#087F8C]/[0.06] px-4 py-2.5 text-xs font-semibold text-[#087F8C]">
            核心原则：一旦锁定用户，终身分成 · 全生态统一 10% 净充值返佣
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
          {PARTNER_POLICY_CLAUSES.map((clause) => {
            const Icon = clause.icon;
            return (
              <article
                key={clause.title}
                className="flex flex-col justify-between rounded-2xl border border-[#DEE8EC] bg-white p-6 shadow-xs transition hover:border-[#087F8C]/45"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-md bg-[#F3F8FA] px-2.5 py-1 text-[11px] font-bold text-[#087F8C]">
                      {clause.badge}
                    </span>
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#087F8C]/10 text-[#087F8C]">
                      <Icon className="h-4 w-4" />
                    </span>
                  </div>
                  <h3 className="mt-4 text-base font-bold text-[#142B35]">{clause.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#536D77]">{clause.body}</p>
                </div>
                <div className="mt-4 border-t border-[#EFF4F6] pt-3 text-xs font-semibold text-[#087F8C]">
                  {clause.highlight}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Section 3: Explicit Commission Scope vs Boundary Checklist */}
      <section className="space-y-5">
        <div>
          <h2 className="text-xl font-bold text-[#142B35] sm:text-2xl">
            计佣范围与合规边界说明（哪些计佣 · 哪些不计佣）
          </h2>
          <p className="mt-1 text-sm text-[#536D77]">
            事前把计佣口径与排除边界讲清楚，不玩文字游戏，方便个人推广者与渠道团队精准规划获客策略。
          </p>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="rounded-2xl border border-emerald-200 bg-white p-6 shadow-xs">
            <div className="flex items-center gap-2.5 border-b border-emerald-100 pb-4">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
                <CheckCircle2 className="h-4 w-4" />
              </span>
              <div>
                <h3 className="text-base font-bold text-[#142B35]">明确计入 10% 终身分成的情形</h3>
                <p className="text-xs text-emerald-700">满足新客首次注册锁定后，以下个人现金充值自动全额纳入计佣基数</p>
              </div>
            </div>
            <ul className="mt-4 space-y-3.5">
              {ELIGIBLE_COMMISSION_RULES.map((item) => (
                <li key={item.title} className="flex items-start gap-2.5">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                  <div className="text-sm">
                    <div className="font-bold text-[#142B35]">{item.title}</div>
                    <p className="mt-0.5 text-xs leading-relaxed text-[#536D77]">{item.detail}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-2xl border border-[#DEE8EC] bg-white p-6 shadow-xs">
            <div className="flex items-center gap-2.5 border-b border-[#EFF4F6] pb-4">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-amber-50 text-amber-700">
                <CircleOff className="h-4 w-4" />
              </span>
              <div>
                <h3 className="text-base font-bold text-[#142B35]">不计入分成的边界与风控红线</h3>
                <p className="text-xs text-[#536D77]">系统自动识别以下非个人新客充值场景，保障分销体系长期健康可持续</p>
              </div>
            </div>
            <ul className="mt-4 space-y-3.5">
              {INELIGIBLE_BOUNDARY_RULES.map((item) => (
                <li key={item.title} className="flex items-start gap-2.5">
                  <span className="mt-1 inline-block h-2 w-2 shrink-0 rounded-full bg-amber-500" />
                  <div className="text-sm">
                    <div className="font-bold text-[#142B35]">{item.title}</div>
                    <p className="mt-0.5 text-xs leading-relaxed text-[#536D77]">{item.detail}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* Section 4: 4-Step Workflow */}
      <section className="rounded-3xl border border-[#DEE8EC] bg-white p-6 shadow-xs sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-[#142B35] sm:text-2xl">四步开启全生态代理分成</h2>
            <p className="mt-1 text-sm text-[#536D77]">
              无需技术对接，全程自助开通，推广转化与账单结算在合伙人后台一目了然。
            </p>
          </div>
          <span className="rounded-full bg-[#F3F8FA] px-3.5 py-1 text-xs font-semibold text-[#087F8C]">
            平均 1 分钟完成入驻开通
          </span>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {PARTNER_WORKFLOW_STEPS.map((item) => (
            <div
              key={item.step}
              className="rounded-2xl border border-[#DEE8EC] bg-[#F6FAFB] p-5"
            >
              <div className="flex items-center justify-between">
                <span className="text-2xl font-black tracking-tight text-[#087F8C]">{item.step}</span>
                <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-semibold text-[#536D77] border border-[#DEE8EC]">
                  步骤 {item.step}
                </span>
              </div>
              <h3 className="mt-3 text-base font-bold text-[#142B35]">{item.title}</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#536D77]">{item.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Section 5: Lifetime Revenue Compounding Projection */}
      <section className="space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-[#087F8C]/10 px-3 py-1 text-xs font-semibold text-[#087F8C]">
              <TrendingUp className="h-3.5 w-3.5" />
              长尾复利价值测算
            </div>
            <h2 className="mt-2 text-xl font-bold text-[#142B35] sm:text-2xl">
              为什么「一旦锁定用户，终身分成」远胜一次性拉新返现？
            </h2>
            <p className="mt-1 max-w-3xl text-sm text-[#536D77]">
              AI 生产力工具与招投标商业数据属于高频刚需消耗品。你锁定的每一位新用户，随着日常持续充值积分、续订会员以及使用更多新接入产品，都在源源不断为你创造被动现金流：
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
          {REVENUE_PROJECTIONS.map((proj) => (
            <div
              key={proj.tier}
              className={`flex flex-col justify-between rounded-2xl border p-6 ${
                proj.featured
                  ? 'border-[#087F8C] bg-white shadow-md'
                  : 'border-[#DEE8EC] bg-white shadow-xs'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#087F8C]">{proj.tier}</span>
                  {proj.featured && (
                    <span className="rounded-full bg-[#087F8C] px-2.5 py-0.5 text-[11px] font-bold text-white">
                      主流渠道模型
                    </span>
                  )}
                </div>
                <div className="mt-3 text-sm font-bold text-[#142B35]">{proj.lockedUsers}</div>
                <div className="mt-0.5 text-xs text-[#536D77]">{proj.assumption}</div>
                <div className="mt-4 rounded-xl bg-[#F3F8FA] px-4 py-3">
                  <div className="text-[11px] font-semibold text-[#536D77]">预计年化持续分成（10%）</div>
                  <div className="mt-0.5 text-2xl font-black text-[#087F8C]">{proj.annualCommission}</div>
                </div>
              </div>
              <p className="mt-4 text-xs leading-relaxed text-[#536D77]">{proj.note}</p>
            </div>
          ))}
        </div>
        <p className="text-xs text-[#536D77]">
          * 注：以上数据为基于 10% 返佣比例的收益测算示例，不构成固定收益承诺；实际收益按名下已锁定用户真实发生的个人现金净充值金额 × 10% 实时入账，上不封顶。
        </p>
      </section>

      {/* Section 6: Live Distributable Ecosystem Apps Directory (if apps exist) */}
      {publicApps.length > 0 && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-bold text-[#142B35] sm:text-2xl">
                当前可代理推广的全生态产品（{publicApps.length} 款接入应用 + 共享钱包）
              </h2>
              <p className="mt-1 text-sm text-[#536D77]">
                开通合伙人后，可在后台为以下任意单品一键生成专属定向推广链接与二维码海报，锁客后跨全系产品共享终身分成。
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {publicApps.map((app) => (
              <div
                key={app.id || app.name}
                className="flex flex-col justify-between rounded-2xl border border-[#DEE8EC] bg-white p-5 shadow-xs"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Boxes className="h-4 w-4 shrink-0 text-[#087F8C]" />
                      <h3 className="text-base font-bold text-[#142B35]">{app.name}</h3>
                    </div>
                    <span className="shrink-0 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                      10% 终身分成
                    </span>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-[#536D77]">
                    {app.description || '已接入归一（UniHub）统一身份与计费中心，支持推广短链、海报二维码与邀请码首次注册永久锁定。'}
                  </p>
                </div>
                <div className="mt-4 border-t border-[#EFF4F6] pt-2.5 text-[11px] font-medium text-[#087F8C]">
                  支持单品定向推广链接 · 跨全生态个人充值互通计佣
                </div>
              </div>
            ))}

            <div className="flex flex-col justify-between rounded-2xl border border-dashed border-[#087F8C]/40 bg-[#F3F8FA] p-5">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Wallet className="h-4 w-4 shrink-0 text-[#087F8C]" />
                    <h3 className="text-base font-bold text-[#142B35]">归一共享钱包与后续新品</h3>
                  </div>
                  <span className="shrink-0 rounded-full border border-[#087F8C]/30 bg-white px-2.5 py-0.5 text-[11px] font-bold text-[#087F8C]">
                    自动生效
                  </span>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-[#536D77]">
                  被锁定用户在归一门户共享钱包发起的个人余额充值，以及平台后续新增接入的全部产品，均自动纳入你的 10% 终身分成范围。
                </p>
              </div>
              <div className="mt-4 border-t border-[#DEE8EC] pt-2.5 text-[11px] font-medium text-[#536D77]">
                无需重复申请代理权限 · 一次锁定终身受益
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Bottom Ad Conversion Banner */}
      <section className="rounded-3xl border border-[#0E3F4B] bg-gradient-to-r from-[#071D26] via-[#0C3340] to-[#087F8C] p-8 text-white shadow-lg sm:p-10">
        <div className="flex flex-col items-start justify-between gap-6 lg:flex-row lg:items-center">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-300">
              <Sparkles className="h-3.5 w-3.5" />
              <span>一旦锁定用户，终身分成</span>
            </div>
            <h2 className="text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
              现在开通归一合伙人，抢先锁定你的首批终身收益用户
            </h2>
            <p className="max-w-2xl text-sm text-white/80">
              新用户首注归属具有唯一性——越早分享你的专属推广链接或二维码，越早将目标客群永久锁定在你的分销名下，长期共享全生态 10% 现金充值分成。
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-3">
            {session?.user ? (
              <NavLink
                href="/console/partner"
                onNavigate={onNavigate}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-amber-300 via-amber-200 to-[#35C4A3] px-6 py-3.5 text-sm font-extrabold text-[#072029] shadow-md transition hover:brightness-105"
              >
                <span>进入分销合伙人后台</span>
                <ArrowRight className="h-4 w-4" />
              </NavLink>
            ) : (
              <>
                <a
                  href="/register?return_to=%2Fconsole%2Fpartner"
                  className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-amber-300 via-amber-200 to-[#35C4A3] px-6 py-3.5 text-sm font-extrabold text-[#072029] shadow-md transition hover:brightness-105"
                >
                  <span>免费注册并开通合伙人</span>
                  <ArrowRight className="h-4 w-4" />
                </a>
                <a
                  href="/login?return_to=%2Fconsole%2Fpartner"
                  className="inline-flex items-center gap-2 rounded-xl border border-white/30 bg-white/10 px-5 py-3.5 text-sm font-semibold text-white transition hover:bg-white/20"
                >
                  登录已有账号
                </a>
              </>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

function PayoutMethodEditor({
  csrf,
  existingMethods = EMPTY_LIST,
  defaultChannel = 'wechat',
  initialSelectedChannel = null,
  isOnboarding = false,
  onSaved,
  onCancel,
}) {
  const initialChannel = initialSelectedChannel || defaultChannel || existingMethods[0]?.channel || 'wechat';
  const [channel, setChannel] = useState(initialChannel);
  const currentExisting = existingMethods.find((m) => m.channel === channel) || null;
  const hasOtherConfigured = existingMethods.some((m) => m.channel !== channel);
  const [recipientName, setRecipientName] = useState(() => {
    const matched = existingMethods.find((m) => m.channel === initialChannel) || null;
    return matched?.recipientName || existingMethods[0]?.recipientName || '';
  });
  const [accountIdentifier, setAccountIdentifier] = useState(() => {
    const matched = existingMethods.find((m) => m.channel === initialChannel) || null;
    return matched?.accountIdentifier ?? '';
  });
  const [setAsDefault, setSetAsDefault] = useState(() => (
    isOnboarding || existingMethods.length === 0 ? true : initialChannel === defaultChannel
  ));
  const [qrUpload, setQrUpload] = useState(null);
  const [cropSession, setCropSession] = useState(null);
  const [processingQr, setProcessingQr] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  function handleSelectChannel(nextChannel) {
    if (nextChannel === channel) return;
    const matched = existingMethods.find((m) => m.channel === nextChannel) || null;
    setChannel(nextChannel);
    setRecipientName((prev) => matched?.recipientName || prev || existingMethods[0]?.recipientName || '');
    setAccountIdentifier(matched?.accountIdentifier ?? '');
    setSetAsDefault(isOnboarding || existingMethods.length === 0 ? true : nextChannel === defaultChannel);
    setQrUpload(null);
    setCropSession(null);
    setError('');
    setSuccess('');
  }

  async function handleFileChange(e) {
    const input = e.target;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setError('');
    setSuccess('');
    setProcessingQr(true);
    try {
      const rawSource = await readRawQrSourceForCrop(file);
      setCropSession({
        sourceDataUrl: rawSource.sourceDataUrl,
        fileName: rawSource.fileName,
        initialCrop: null,
      });
    } catch (err) {
      setError(mapPartnerError(err));
    } finally {
      setProcessingQr(false);
    }
  }

  async function handleReopenCrop() {
    setError('');
    if (qrUpload?.rawSourceDataUrl) {
      setCropSession({
        sourceDataUrl: qrUpload.rawSourceDataUrl,
        fileName: qrUpload.fileName || 'qrcode.png',
        initialCrop: qrUpload.lastCrop || null,
      });
      return;
    }
    if (currentExisting?.qrUrl) {
      setProcessingQr(true);
      try {
        const resp = await fetch(currentExisting.qrUrl, { credentials: 'same-origin' });
        if (!resp.ok) throw makeQrError('invalid_qr_image');
        const blob = await resp.blob();
        const dataUrl = await readBlobAsDataUrl(blob);
        setCropSession({
          sourceDataUrl: dataUrl,
          fileName: `${channel}-qrcode.png`,
          initialCrop: null,
        });
      } catch (err) {
        setError(mapPartnerError(err));
      } finally {
        setProcessingQr(false);
      }
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSuccess('');
    const trimmedName = recipientName.trim();
    const trimmedAccount = accountIdentifier.trim();
    if (!trimmedName) {
      setError(ERROR_MESSAGES.invalid_recipient_name);
      return;
    }
    if (!trimmedAccount) {
      setError(ERROR_MESSAGES.invalid_account_identifier);
      return;
    }
    if (channel === 'wechat' && !qrUpload && !currentExisting?.hasQr) {
      setError(ERROR_MESSAGES.wechat_qr_required);
      return;
    }
    setSaving(true);
    try {
      const res = await apiRequest('/api/partner/payout-methods', {
        method: 'POST',
        csrf,
        body: {
          channel,
          recipientName: trimmedName,
          accountIdentifier: trimmedAccount,
          qrImage: qrUpload ? { contentType: qrUpload.contentType, dataBase64: qrUpload.dataBase64 } : null,
          setAsDefault,
        },
      });
      setQrUpload(null);
      setSuccess(isOnboarding ? '分销合伙人已开通！' : '收款方式已保存更新。');
      onSaved?.(res.data);
    } catch (err) {
      setError(mapPartnerError(err));
    } finally {
      setSaving(false);
    }
  }

  const previewSrc = qrUpload?.previewUrl || currentExisting?.qrUrl || null;

  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-4">
      <div className="flex flex-wrap gap-2.5">
        {['wechat', 'alipay'].map((ch) => {
          const configured = existingMethods.some((m) => m.channel === ch);
          const isCurrentDefault = !isOnboarding && existingMethods.length > 0 && defaultChannel === ch;
          const active = channel === ch;
          return (
            <button
              key={ch}
              type="button"
              onClick={() => handleSelectChannel(ch)}
              className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition ${
                active
                  ? 'border-[#087F8C] bg-[#087F8C]/10 text-[#087F8C]'
                  : 'border-[#DEE8EC] bg-white text-[#142B35]/80 hover:border-[#087F8C]/50'
              }`}
            >
              <span>{CHANNEL_LABELS[ch]}</span>
              {configured && (
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                  已配置
                </span>
              )}
              {isCurrentDefault && (
                <span className="rounded-full bg-[#087F8C]/15 px-2 py-0.5 text-[11px] font-bold text-[#087F8C]">
                  默认
                </span>
              )}
            </button>
          );
        })}
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {success && (
        <div role="status" className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{success}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="partner-recipient-name" className="block text-xs font-semibold text-[#142B35]">
            收款人真实姓名 <span className="text-red-600">*</span>
          </label>
          <input
            id="partner-recipient-name"
            type="text"
            required
            maxLength={80}
            value={recipientName}
            onChange={(e) => setRecipientName(e.target.value)}
            placeholder="需与微信/支付宝实名一致"
            className="mt-1.5 w-full rounded-xl border border-[#DEE8EC] bg-white px-3.5 py-2 text-sm text-[#142B35] focus:border-[#087F8C] focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="partner-account-id" className="block text-xs font-semibold text-[#142B35]">
            {channel === 'wechat' ? '微信号或绑定手机号' : '支付宝账号（手机号或邮箱）'} <span className="text-red-600">*</span>
          </label>
          <input
            id="partner-account-id"
            type="text"
            required
            maxLength={160}
            value={accountIdentifier}
            onChange={(e) => setAccountIdentifier(e.target.value)}
            placeholder={channel === 'wechat' ? '用于核对及异常联系' : '如 13800138000 或 name@example.com'}
            className="mt-1.5 w-full rounded-xl border border-[#DEE8EC] bg-white px-3.5 py-2 text-sm text-[#142B35] focus:border-[#087F8C] focus:outline-none"
          />
        </div>
      </div>

      <div className="rounded-xl border border-dashed border-[#B6CBD2] bg-[#F6FAFB] p-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <p className="text-xs font-semibold text-[#142B35]">
              {channel === 'wechat' ? '微信收款二维码图片' : '支付宝收款二维码图片'}{' '}
              {channel === 'wechat' ? (
                <span className="text-red-600">*（必填，用于管理员扫码打款）</span>
              ) : (
                <span className="text-[#536D77]">（选填，上传可加速扫码打款）</span>
              )}
            </p>
            <p className="text-xs text-[#536D77]">
              {channel === 'wechat'
                ? '请上传微信「收付款 → 二维码收款 → 保存收款码」生成的图片或截图（支持在线裁剪，自动适配 PNG / JPG / WebP）。'
                : '请上传支付宝「收付 → 二维码收钱 → 保存图片」生成的图片或截图（支持在线裁剪，自动适配 PNG / JPG / WebP）。'}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2.5">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#DEE8EC] bg-white px-3 py-1.5 text-xs font-semibold text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C]">
                <Upload className="h-3.5 w-3.5" />
                <span>{processingQr ? '正在读取图片...' : previewSrc ? '更换收款码图片' : '选择收款码图片'}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleFileChange}
                  disabled={processingQr || saving}
                  className="sr-only"
                />
              </label>
              {previewSrc && (
                <button
                  type="button"
                  disabled={processingQr || saving}
                  onClick={handleReopenCrop}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#DEE8EC] bg-white px-3 py-1.5 text-xs font-semibold text-[#087F8C] transition hover:border-[#087F8C] hover:bg-[#087F8C]/5 disabled:opacity-50"
                >
                  <Crop className="h-3.5 w-3.5" />
                  <span>{qrUpload ? '重新裁剪' : '裁剪收款码'}</span>
                </button>
              )}
              {qrUpload && (
                <>
                  <span className="max-w-[200px] truncate text-xs text-[#536D77]" title={qrUpload.fileName}>
                    已选择：{qrUpload.fileName}
                  </span>
                  <button
                    type="button"
                    onClick={() => setQrUpload(null)}
                    className="text-xs font-medium text-[#536D77] underline hover:text-[#142B35]"
                  >
                    移除
                  </button>
                </>
              )}
            </div>
          </div>
          {previewSrc && (
            <div className="shrink-0 rounded-xl border border-[#DEE8EC] bg-white p-2 text-center">
              <button
                type="button"
                onClick={handleReopenCrop}
                title="点击裁剪收款码"
                className="group relative block rounded focus:outline-none"
              >
                <img
                  src={previewSrc}
                  alt="已配置的收款二维码预览"
                  className="h-32 w-32 rounded object-contain"
                />
              </button>
              <span className="mt-1 block text-[11px] text-[#536D77]">
                {qrUpload ? '待保存新收款码' : '当前已存收款码'}
              </span>
            </div>
          )}
        </div>
      </div>

      {cropSession && (
        <QrImageCropModal
          sourceDataUrl={cropSession.sourceDataUrl}
          fileName={cropSession.fileName}
          initialCrop={cropSession.initialCrop}
          onCancel={() => setCropSession(null)}
          onConfirm={(croppedPayload) => {
            setQrUpload(croppedPayload);
            setCropSession(null);
          }}
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="inline-flex items-center gap-2 text-xs font-medium text-[#142B35]/85">
          <input
            type="checkbox"
            checked={!isOnboarding && !hasOtherConfigured && currentExisting ? true : setAsDefault}
            disabled={!isOnboarding && !hasOtherConfigured && Boolean(currentExisting)}
            onChange={(e) => setSetAsDefault(e.target.checked)}
            className="rounded border-[#B6CBD2] text-[#087F8C]"
          />
          <span>
            设为默认提现收款方式
            {!isOnboarding && hasOtherConfigured && channel === defaultChannel && !setAsDefault
              ? '（保存后将切换另一已配置方式为默认）'
              : ''}
          </span>
        </label>

        <div className="flex flex-wrap items-center gap-2.5">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              disabled={saving}
              className="rounded-xl border border-[#DEE8EC] bg-white px-4 py-2.5 text-sm font-semibold text-[#536D77] transition hover:text-[#142B35]"
            >
              取消
            </button>
          )}
          <button
            type="submit"
            disabled={saving || processingQr}
            className="inline-flex items-center justify-center rounded-xl bg-[#087F8C] px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-[#066973] disabled:opacity-50"
          >
            {saving ? '正在保存...' : isOnboarding ? '保存并立即开通分销合伙人' : '保存收款设置'}
          </button>
        </div>
      </div>
    </form>
  );
}

export function PartnerConsolePage({ session, publicApps = EMPTY_LIST }) {
  const [overview, setOverview] = useState(null);
  const [referrals, setReferrals] = useState([]);
  const [productStats, setProductStats] = useState([]);
  const [commissions, setCommissions] = useState([]);
  const [withdrawals, setWithdrawals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [activeTab, setActiveTab] = useState('referrals');
  const [referralFilter, setReferralFilter] = useState('all');
  const [selectedTargetAppId, setSelectedTargetAppId] = useState('all');
  const [payoutModalChannel, setPayoutModalChannel] = useState(null);
  const [payoutNotice, setPayoutNotice] = useState('');
  const [showWithdrawForm, setShowWithdrawForm] = useState(false);
  const [withdrawChannel, setWithdrawChannel] = useState('');
  const [withdrawAmountYuan, setWithdrawAmountYuan] = useState('');
  const [withdrawBusy, setWithdrawBusy] = useState(false);
  const [withdrawError, setWithdrawError] = useState('');
  const [withdrawNotice, setWithdrawNotice] = useState('');
  const [copiedKey, setCopiedKey] = useState('');
  const [qrAvatarCropSession, setQrAvatarCropSession] = useState(null);
  const [qrAvatarBusy, setQrAvatarBusy] = useState(false);
  const [qrAvatarError, setQrAvatarError] = useState('');
  const referralQrSvgRef = useRef(null);

  async function loadAll() {
    setLoading(true);
    setLoadError('');
    try {
      const ovRes = await apiRequest('/api/partner/overview');
      setOverview(ovRes.data);
      if (ovRes.data?.isPartner) {
        const [refRes, commRes, wdRes] = await Promise.all([
          apiRequest('/api/partner/referrals'),
          apiRequest('/api/partner/commissions'),
          apiRequest('/api/partner/withdrawals'),
        ]);
        setReferrals(refRes.data?.referrals ?? []);
        setProductStats(refRes.data?.productStats ?? []);
        setCommissions(commRes.data?.commissions ?? []);
        setWithdrawals(wdRes.data?.withdrawals ?? []);
      }
    } catch {
      setLoadError('无法加载分销合伙人数据，请稍后重试。');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  function copyText(key, text) {
    if (!text || !navigator.clipboard) return;
    navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 2000);
    }).catch(() => {});
  }

  function openPayoutEditor(preferredChannel = null) {
    setPayoutNotice('');
    const target = preferredChannel
      || overview?.partner?.defaultPayoutChannel
      || overview?.payoutMethods?.[0]?.channel
      || 'wechat';
    setPayoutModalChannel(target);
  }

  async function handleQrAvatarFileChange(e) {
    const input = e.target;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setQrAvatarError('');
    setPayoutNotice('');
    try {
      const rawSource = await readRawQrSourceForCrop(file);
      setQrAvatarCropSession({
        sourceDataUrl: rawSource.sourceDataUrl,
        fileName: rawSource.fileName,
      });
    } catch (err) {
      setQrAvatarError(mapPartnerError(err));
    }
  }

  async function saveQrAvatarPayload(payload) {
    setQrAvatarError('');
    setQrAvatarBusy(true);
    try {
      const res = await apiRequest('/api/partner/qr-avatar', {
        method: 'PUT',
        csrf: session.csrf,
        body: payload,
      });
      setOverview(res.data);
      setQrAvatarCropSession(null);
      setPayoutNotice('推广二维码中心头像已更新。');
    } catch (err) {
      setQrAvatarError(mapPartnerError(err));
    } finally {
      setQrAvatarBusy(false);
    }
  }

  async function removeQrAvatar() {
    setQrAvatarError('');
    setQrAvatarBusy(true);
    try {
      const res = await apiRequest('/api/partner/qr-avatar', {
        method: 'DELETE',
        csrf: session.csrf,
      });
      setOverview(res.data);
      setPayoutNotice('已移除推广二维码中心头像。');
    } catch (err) {
      setQrAvatarError(mapPartnerError(err));
    } finally {
      setQrAvatarBusy(false);
    }
  }

  async function downloadReferralQrCode() {
    const svgEl = referralQrSvgRef.current;
    const code = overview?.partner?.referralCode;
    const avatarDataUrl = overview?.partner?.qrAvatarDataUrl || null;
    if (!svgEl || !code) return;

    const targetApp = selectedTargetAppId !== 'all'
      ? publicApps.find((app) => app.id === selectedTargetAppId) ?? null
      : null;

    const clone = svgEl.cloneNode(true);
    const vbParts = String(clone.getAttribute('viewBox') || '').trim().split(/\s+/).map(Number);
    const vbW = vbParts[2] || 0;
    const vbH = vbParts[3] || 0;
    const embeddedImageEl = clone.querySelector('image');
    let overlayGeom = null;
    if (embeddedImageEl && vbW > 0 && vbH > 0) {
      overlayGeom = {
        xRatio: Number(embeddedImageEl.getAttribute('x') || 0) / vbW,
        yRatio: Number(embeddedImageEl.getAttribute('y') || 0) / vbH,
        wRatio: Number(embeddedImageEl.getAttribute('width') || 0) / vbW,
        hRatio: Number(embeddedImageEl.getAttribute('height') || 0) / vbH,
      };
      embeddedImageEl.remove();
    }

    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', '520');
    clone.setAttribute('height', '520');
    const svgMarkup = new XMLSerializer().serializeToString(clone);
    const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;

    let qrImg;
    let avatarImg = null;
    try {
      qrImg = await loadImageFromDataUrl(svgDataUrl);
      if (avatarDataUrl && overlayGeom) {
        avatarImg = await loadImageFromDataUrl(avatarDataUrl);
      }
    } catch {
      return;
    }

    const cardW = 640;
    const cardH = 740;
    const qrSize = 520;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = cardW;
    outCanvas.height = cardH;
    const ctx = outCanvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, cardW, cardH);

    const qrX = Math.round((cardW - qrSize) / 2);
    const qrY = 48;
    ctx.drawImage(qrImg, qrX, qrY, qrSize, qrSize);

    if (avatarImg && overlayGeom) {
      ctx.drawImage(
        avatarImg,
        Math.round(qrX + overlayGeom.xRatio * qrSize),
        Math.round(qrY + overlayGeom.yRatio * qrSize),
        Math.round(overlayGeom.wRatio * qrSize),
        Math.round(overlayGeom.hRatio * qrSize),
      );
    }

    ctx.fillStyle = '#142B35';
    ctx.font = 'bold 24px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`邀请码：${code}`, cardW / 2, qrY + qrSize + 56);

    ctx.fillStyle = '#536D77';
    ctx.font = '18px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(
      targetApp ? `扫码注册「${targetApp.name}」自动绑定` : '归一（UniHub）全生态扫码注册自动绑定',
      cardW / 2,
      qrY + qrSize + 94,
    );

    const pngDataUrl = outCanvas.toDataURL('image/png');
    const suffix = targetApp ? `-${targetApp.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '')}` : '';
    const link = document.createElement('a');
    link.href = pngDataUrl;
    link.download = `unihub-partner-${code}${suffix}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function openWithdrawModal() {
    if (!overview?.partner) return;
    const configured = overview.payoutMethods ?? [];
    const preferred = configured.find((m) => m.channel === overview.partner.defaultPayoutChannel)?.channel
      || configured[0]?.channel
      || 'wechat';
    setWithdrawChannel(preferred);
    setWithdrawAmountYuan(formatMinorToInputYuan(overview.partner.availableMinor));
    setWithdrawError('');
    setShowWithdrawForm(true);
  }

  async function submitWithdrawal(e) {
    e.preventDefault();
    setWithdrawError('');
    setWithdrawNotice('');
    const amountMinor = parseYuanToMinorString(withdrawAmountYuan);
    if (!amountMinor) {
      setWithdrawError(ERROR_MESSAGES.invalid_withdrawal_amount);
      return;
    }
    setWithdrawBusy(true);
    try {
      await apiRequest('/api/partner/withdrawals', {
        method: 'POST',
        csrf: session.csrf,
        body: {
          channel: withdrawChannel,
          amountMinor,
        },
      });
      setShowWithdrawForm(false);
      setActiveTab('withdrawals');
      setWithdrawNotice('提现申请已提交，请等待管理员核对并打款。');
      await loadAll();
    } catch (err) {
      setWithdrawError(mapPartnerError(err));
    } finally {
      setWithdrawBusy(false);
    }
  }

  if (loading && !overview) {
    return (
      <div className="rounded-2xl border border-[#DEE8EC] bg-white p-8 text-center text-sm text-[#536D77]">
        正在加载分销中心...
      </div>
    );
  }

  if (loadError && !overview) {
    return (
      <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-800">
        <p>{loadError}</p>
        <button
          type="button"
          onClick={loadAll}
          className="mt-3 rounded-lg border border-red-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-red-800"
        >
          重试
        </button>
      </div>
    );
  }

  if (!overview?.isPartner) {
    return (
      <div className="space-y-6">
        <section className="rounded-2xl border border-[#DEE8EC] bg-white p-6 sm:p-8">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-[#087F8C]/10 px-3 py-1 text-xs font-semibold text-[#087F8C]">
            <Gift className="h-3.5 w-3.5" />
            分销合伙人入驻
          </div>
          <h1 className="mt-3 text-2xl font-bold text-[#142B35]">开通 UniHub 分销合伙人</h1>
          <p className="mt-2 text-sm leading-relaxed text-[#536D77]">
            登记你的微信（需附微信收款码）或支付宝收款信息，即可立即生成专属分销码与推广链接。新用户在首次注册时绑定你的分销码后，其在<strong>归一（UniHub）接入的全部产品与共享钱包</strong>中的个人现金充值长期按 <strong>10%</strong> 计入你的分销收益，可提现余额满 <strong>¥50.00</strong> 即可申请提现。
          </p>
          {publicApps.length > 0 && (
            <div className="mt-4 rounded-xl border border-[#DEE8EC] bg-[#F6FAFB] p-4">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#142B35]">
                <Boxes className="h-3.5 w-3.5 text-[#087F8C]" />
                <span>开通后可立即代理以下全生态产品（统一 10% 长期现金充值返佣）：</span>
              </div>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {publicApps.map((app) => (
                  <span
                    key={app.id}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#DEE8EC] bg-white px-3 py-1 text-xs font-medium text-[#142B35]"
                  >
                    <span>{app.name}</span>
                    <span className="text-[10px] font-bold text-[#087F8C]">10%</span>
                  </span>
                ))}
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-[#B6CBD2] bg-white px-3 py-1 text-xs text-[#536D77]">
                  <span>归一共享钱包及后续接入产品自动生效</span>
                </span>
              </div>
            </div>
          )}
          <div className="mt-6 border-t border-[#DEE8EC] pt-6">
            <PayoutMethodEditor
              csrf={session.csrf}
              existingMethods={overview?.payoutMethods ?? EMPTY_LIST}
              isOnboarding
              onSaved={(nextOverview) => {
                setOverview(nextOverview);
                setReferrals([]);
                setProductStats([]);
                setCommissions([]);
                setWithdrawals([]);
              }}
            />
          </div>
        </section>
      </div>
    );
  }

  const { partner, payoutMethods, stats } = overview;
  const currency = partner.currency || 'CNY';
  const availableBig = BigInt(partner.availableMinor);
  const arrearsBig = BigInt(partner.arrearsMinor);
  const minWithdrawBig = BigInt(partner.minWithdrawalMinor);
  const hasPendingWithdrawal = (stats?.pendingWithdrawals ?? 0) > 0;
  const selectedProduct = selectedTargetAppId !== 'all'
    ? publicApps.find((app) => app.id === selectedTargetAppId) ?? null
    : null;
  const effectiveShareUrl = selectedProduct
    ? `${partner.shareUrl}${partner.shareUrl.includes('?') ? '&' : '?'}app=${encodeURIComponent(selectedProduct.id)}`
    : partner.shareUrl;
  const commissionPercentLabel = formatPartnerRateBps(partner.commissionRateBps);

  const statsByAppKey = new Map(
    productStats.map((item) => [item.appId || '__wallet__', item]),
  );
  const distributableProducts = [
    ...publicApps.map((app) => ({
      key: app.id,
      appId: app.id,
      name: app.name,
      description: app.description || '已接入归一（UniHub）统一账户与计费体系，支持专属推广链接与分销码注册归因。',
      shareUrl: `${partner.shareUrl}${partner.shareUrl.includes('?') ? '&' : '?'}app=${encodeURIComponent(app.id)}`,
      isWallet: false,
    })),
    {
      key: '__wallet__',
      appId: null,
      name: '归一（UniHub）共享钱包',
      description: '被推荐用户在 UniHub 共享钱包发起的个人余额现金充值，同样自动计入长期分销返佣。',
      shareUrl: partner.shareUrl,
      isWallet: true,
    },
  ];

  const convertedReferralCount = referrals.filter((r) => r.conversionStatus === 'converted').length;
  const registeredOnlyCount = referrals.filter((r) => r.conversionStatus === 'registered').length;
  const filteredReferrals = referrals.filter((r) => {
    if (referralFilter === 'converted') return r.conversionStatus === 'converted';
    if (referralFilter === 'registered') return r.conversionStatus === 'registered';
    return true;
  });

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[#142B35]">分销合伙人后台</h1>
          <p className="mt-1 text-sm text-[#536D77]">
            个人现金充值享 {commissionPercentLabel} 长期返佣 · 7 天退费保护期自动结算 · 满 ¥50.00 申请提现
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => openPayoutEditor()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#DEE8EC] bg-white px-3.5 py-2 text-xs font-semibold text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C]"
          >
            收款方式设置
          </button>
          <button
            type="button"
            onClick={loadAll}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#DEE8EC] bg-white px-3 py-2 text-xs font-semibold text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新
          </button>
        </div>
      </header>

      {partner.status === 'suspended' && (
        <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          当前合伙人资格已被管理员暂停，暂停期间分销码无法绑定新用户且无法发起提现。
        </div>
      )}

      {arrearsBig > 0n && (
        <div role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          由于被推荐用户的历史已结算充值订单发生了退费冲销，当前存在{' '}
          <strong>{formatMoney(partner.arrearsMinor, currency)}</strong>{' '}
          待抵扣佣金。后续新结算的分账收益将自动优先抵扣该差额，抵扣清零且满 ¥50.00 后可恢复提现。
        </div>
      )}

      {withdrawNotice && (
        <div role="status" className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {withdrawNotice}
        </div>
      )}

      {payoutNotice && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{payoutNotice}</span>
          </span>
          <button
            type="button"
            onClick={() => setPayoutNotice('')}
            aria-label="关闭提示"
            className="text-xs font-medium text-emerald-700 hover:text-emerald-950"
          >
            关闭
          </button>
        </div>
      )}

      {/* 4 Core Metric Cards */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl border border-[#087F8C]/30 bg-white p-5 shadow-xs">
          <span className="text-xs font-semibold text-[#536D77]">可提现余额</span>
          <div className="mt-2 text-2xl font-bold text-[#087F8C]">
            {formatMoney(partner.availableMinor, currency)}
          </div>
          <div className="mt-3">
            {partner.canWithdraw && !hasPendingWithdrawal ? (
              <button
                type="button"
                onClick={openWithdrawModal}
                className="w-full rounded-xl bg-[#087F8C] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#066973]"
              >
                申请提现
              </button>
            ) : (
              <p className="text-xs text-[#536D77]">
                {hasPendingWithdrawal
                  ? `提现处理中（锁定 ${formatMoney(partner.withdrawingMinor, currency)}）`
                  : arrearsBig > 0n
                    ? `待抵扣退费佣金 ${formatMoney(partner.arrearsMinor, currency)}`
                    : `还差 ${formatMoney((minWithdrawBig - availableBig).toString(), currency)} 可申请提现`}
              </p>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#536D77]">待结算收益（保护期）</span>
            <Clock className="h-4 w-4 text-amber-600" />
          </div>
          <div className="mt-2 text-2xl font-bold text-[#142B35]">
            {formatMoney(partner.pendingMinor, currency)}
          </div>
          <p className="mt-3 text-xs text-[#536D77]">
            充值满 {partner.freezeDays} 天无退费自动转入可提现余额
          </p>
        </div>

        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-5">
          <span className="text-xs font-semibold text-[#536D77]">累计分销净收益</span>
          <div className="mt-2 text-2xl font-bold text-[#142B35]">
            {formatMoney(partner.totalEarnedMinor, currency)}
          </div>
          <p className="mt-3 text-xs text-[#536D77]">
            累计已提现到账：{formatMoney(partner.totalWithdrawnMinor, currency)}
          </p>
        </div>

        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#536D77]">推广注册与转化</span>
            <Users className="h-4 w-4 text-[#087F8C]" />
          </div>
          <div className="mt-2 text-2xl font-bold text-[#142B35]">
            {stats.referredUsers} <span className="text-sm font-medium text-[#536D77]">人已绑定</span>
          </div>
          <p className="mt-3 text-xs text-[#536D77]">
            其中已现金充值转化：{stats.payingUsers} 人
          </p>
        </div>
      </section>

      {/* Withdrawal Form Panel */}
      {showWithdrawForm && (
        <section className="rounded-2xl border border-[#087F8C] bg-white p-6 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-[#142B35]">发起提现申请</h2>
            <button
              type="button"
              onClick={() => setShowWithdrawForm(false)}
              className="text-xs font-medium text-[#536D77] hover:text-[#142B35]"
            >
              取消
            </button>
          </div>
          <p className="mt-1 text-xs text-[#536D77]">
            提交后相应金额将被锁定，平台管理员核对后通过微信或支付宝手动打款至你选定的收款账户。
          </p>

          {withdrawError && (
            <div role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
              {withdrawError}
            </div>
          )}

          <form onSubmit={submitWithdrawal} className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="withdraw-channel" className="block text-xs font-semibold text-[#142B35]">
                到账收款方式
              </label>
              <select
                id="withdraw-channel"
                value={withdrawChannel}
                onChange={(e) => setWithdrawChannel(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-[#DEE8EC] bg-white px-3.5 py-2 text-sm text-[#142B35] focus:border-[#087F8C] focus:outline-none"
              >
                {payoutMethods.map((m) => (
                  <option key={m.channel} value={m.channel}>
                    {CHANNEL_LABELS[m.channel]} · {m.recipientName}（{m.accountIdentifier}）
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="withdraw-amount" className="block text-xs font-semibold text-[#142B35]">
                提现金额（元，最低 50.00，最高 {formatMinorToInputYuan(partner.availableMinor)}）
              </label>
              <input
                id="withdraw-amount"
                type="text"
                inputMode="decimal"
                required
                value={withdrawAmountYuan}
                onChange={(e) => setWithdrawAmountYuan(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-[#DEE8EC] bg-white px-3.5 py-2 text-sm text-[#142B35] focus:border-[#087F8C] focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setShowWithdrawForm(false)}
                className="rounded-xl border border-[#DEE8EC] bg-white px-4 py-2 text-xs font-semibold text-[#142B35]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={withdrawBusy}
                className="rounded-xl bg-[#087F8C] px-5 py-2 text-xs font-semibold text-white hover:bg-[#066973] disabled:opacity-50"
              >
                {withdrawBusy ? '正在提交...' : '确认提交提现申请'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Payout Method Editor Modal */}
      {payoutModalChannel && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="payout-settings-modal-title"
          className="fixed inset-0 z-40 flex items-center justify-center bg-[#142B35]/60 p-4"
        >
          <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[#DEE8EC] bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-start justify-between gap-3 border-b border-[#DEE8EC] pb-3.5">
              <div>
                <h2 id="payout-settings-modal-title" className="text-base font-bold text-[#142B35]">
                  收款账户管理（微信 / 支付宝）
                </h2>
                <p className="mt-0.5 text-xs text-[#536D77]">
                  修改收款信息或默认收款方式将用于今后的新提现申请；已提交的提现单保留申请当时的收款快照。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPayoutModalChannel(null)}
                aria-label="关闭收款账户管理"
                className="rounded-lg p-1.5 text-[#536D77] transition hover:bg-[#F3F8FA] hover:text-[#142B35]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <PayoutMethodEditor
              key={`${payoutModalChannel}-${partner.defaultPayoutChannel}-${payoutMethods.length}`}
              csrf={session.csrf}
              existingMethods={payoutMethods}
              defaultChannel={partner.defaultPayoutChannel}
              initialSelectedChannel={payoutModalChannel}
              onCancel={() => setPayoutModalChannel(null)}
              onSaved={(nextOverview) => {
                setOverview(nextOverview);
                setPayoutModalChannel(null);
                setPayoutNotice('收款方式设置已保存更新。');
              }}
            />
          </div>
        </div>
      )}

      {/* Exclusive Referral Code & Link Card */}
      <section className="rounded-2xl border border-[#DEE8EC] bg-white p-6">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_auto]">
          <div className="space-y-4">
            <div>
              <h2 className="text-base font-bold text-[#142B35]">我的专属分销码与全生态分销链接</h2>
              <p className="mt-1 text-xs text-[#536D77]">
                注意：用户绑定仅限<strong>新用户首次注册</strong>时生效（注册完成后无法补绑）。一次注册绑定后，该用户在 UniHub 已接入的全部产品中的个人现金充值均自动为你计 {commissionPercentLabel} 返佣。
              </p>
            </div>

            {publicApps.length > 0 && (
              <ConnectedAppSwitcher
                variant="pills"
                apps={publicApps}
                value={selectedTargetAppId}
                onChange={setSelectedTargetAppId}
                label="推广目标产品"
                allOption={{ id: 'all', label: '全生态通用链接' }}
              />
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-[#DEE8EC] bg-[#F6FAFB] p-3.5">
                <span className="text-[11px] font-semibold text-[#536D77]">专属分销码</span>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <code className="text-lg font-bold tracking-wider text-[#142B35]">{partner.referralCode}</code>
                  <button
                    type="button"
                    onClick={() => copyText('code', partner.referralCode)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#DEE8EC] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C]"
                  >
                    {copiedKey === 'code' ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copiedKey === 'code' ? '已复制' : '复制'}</span>
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-[#DEE8EC] bg-[#F6FAFB] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[#536D77]">已配置收款方式</span>
                  <button
                    type="button"
                    onClick={() => openPayoutEditor()}
                    className="inline-flex items-center rounded-lg border border-[#DEE8EC] bg-white px-2.5 py-1 text-xs font-semibold text-[#087F8C] transition hover:border-[#087F8C] hover:bg-[#087F8C]/5"
                  >
                    编辑
                  </button>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  {payoutMethods.map((m) => (
                    <button
                      key={m.channel}
                      type="button"
                      onClick={() => openPayoutEditor(m.channel)}
                      title={`点击编辑${CHANNEL_LABELS[m.channel]}（${m.recipientName} · ${m.accountIdentifier}）`}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[#DEE8EC] bg-white px-2.5 py-1 text-xs font-medium text-[#142B35] transition hover:border-[#087F8C]"
                    >
                      <span className="shrink-0">{CHANNEL_LABELS[m.channel]}</span>
                      <span className="max-w-[130px] truncate text-[#536D77]">
                        {m.accountIdentifier}
                      </span>
                      {partner.defaultPayoutChannel === m.channel && (
                        <span className="shrink-0 rounded bg-[#087F8C]/10 px-1.5 py-0.5 text-[10px] font-bold text-[#087F8C]">
                          默认
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[#DEE8EC] bg-[#F6FAFB] p-3.5">
              <span className="text-[11px] font-semibold text-[#536D77]">
                {selectedProduct ? `专属分销链接（定向推广：${selectedProduct.name}）` : '专属分销链接（全生态通用）'}
              </span>
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                <code className="break-all text-xs font-medium text-[#142B35]">{effectiveShareUrl}</code>
                <button
                  type="button"
                  onClick={() => copyText('link', effectiveShareUrl)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#DEE8EC] bg-white px-3 py-1.5 text-xs font-semibold text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C]"
                >
                  {copiedKey === 'link' ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copiedKey === 'link' ? '已复制链接' : '复制推广链接'}</span>
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-col items-center justify-center rounded-2xl border border-[#DEE8EC] bg-[#F6FAFB] p-4">
            <QRCodeSVG
              ref={referralQrSvgRef}
              value={effectiveShareUrl}
              size={136}
              level={partner.qrAvatarDataUrl ? 'H' : 'M'}
              marginSize={2}
              imageSettings={
                partner.qrAvatarDataUrl
                  ? {
                      src: partner.qrAvatarDataUrl,
                      width: 34,
                      height: 34,
                      excavate: true,
                    }
                  : undefined
              }
              role="img"
              aria-label="专属推广注册二维码"
              className="rounded-lg bg-white p-1"
            />
            <span className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-[#536D77]">
              <QrCode className="h-3 w-3" />
              扫码注册自动绑定
            </span>

            {qrAvatarError && (
              <p role="alert" className="mt-1.5 max-w-[180px] text-center text-[11px] text-red-700">
                {qrAvatarError}
              </p>
            )}

            <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5">
              <button
                type="button"
                onClick={downloadReferralQrCode}
                className="inline-flex items-center gap-1 rounded-lg border border-[#DEE8EC] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>下载二维码</span>
              </button>

              <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#DEE8EC] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#087F8C] transition hover:border-[#087F8C] hover:bg-[#087F8C]/5">
                <ImagePlus className="h-3.5 w-3.5" />
                <span>{qrAvatarBusy ? '处理中...' : partner.hasQrAvatar ? '更换头像' : '二维码加头像'}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  data-testid="qr-avatar-file-input"
                  disabled={qrAvatarBusy}
                  onChange={handleQrAvatarFileChange}
                  className="sr-only"
                />
              </label>
            </div>

            {(partner.hasQrAvatar || session?.profile?.avatarAvailable) && (
              <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5 text-[11px]">
                {session?.profile?.avatarAvailable && (
                  <button
                    type="button"
                    disabled={qrAvatarBusy}
                    onClick={() => saveQrAvatarPayload({ useProfileAvatar: true })}
                    className="font-medium text-[#087F8C] hover:underline disabled:opacity-50"
                  >
                    使用账号头像
                  </button>
                )}
                {partner.hasQrAvatar && (
                  <button
                    type="button"
                    disabled={qrAvatarBusy}
                    onClick={removeQrAvatar}
                    className="inline-flex items-center gap-0.5 font-medium text-[#536D77] hover:text-red-700 disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>移除头像</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {qrAvatarCropSession && (
            <QrImageCropModal
              sourceDataUrl={qrAvatarCropSession.sourceDataUrl}
              fileName={qrAvatarCropSession.fileName}
              defaultAspectMode="1:1"
              title="裁剪二维码中心头像"
              subtitle="建议使用清晰的正方形头像或品牌图标，系统将自动添加圆角白边并开启高容错率确保扫码顺畅。"
              previewTitle="二维码头像预览"
              confirmLabel="确认嵌入二维码"
              onCancel={() => setQrAvatarCropSession(null)}
              onConfirm={(cropped) =>
                saveQrAvatarPayload({
                  avatarImage: {
                    contentType: cropped.contentType,
                    dataBase64: cropped.dataBase64,
                  },
                })
              }
            />
          )}
        </div>
      </section>

      {/* Distributable Ecosystem Products Catalog */}
      <section data-testid="partner-distributable-products" className="rounded-2xl border border-[#DEE8EC] bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Boxes className="h-5 w-5 text-[#087F8C]" />
              <h2 className="text-base font-bold text-[#142B35]">
                目前可代理推广产品（{publicApps.length > 0 ? `${publicApps.length} 款接入产品 + 共享钱包` : '全生态共享钱包'}）
              </h2>
            </div>
            <p className="mt-1 text-xs text-[#536D77]">
              一次绑定，全生态通用：新用户通过任一产品推广链接或填写分销码完成首次注册后，在以下全部产品中的个人现金充值均按 <strong>{commissionPercentLabel}</strong> 持续为你计佣。
            </p>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {distributableProducts.map((prod) => {
            const stat = statsByAppKey.get(prod.key);
            const targetVal = prod.appId || 'all';
            const qrSelected = selectedTargetAppId === targetVal;
            const copyKey = `prod-${prod.key}`;
            return (
              <div
                key={prod.key}
                className={`flex flex-col justify-between rounded-xl border p-4 transition ${
                  qrSelected
                    ? 'border-[#087F8C] bg-[#087F8C]/[0.03]'
                    : 'border-[#DEE8EC] bg-[#F6FAFB]/70 hover:border-[#087F8C]/40'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-bold text-[#142B35]">{prod.name}</h3>
                    <span className="shrink-0 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800 border border-emerald-200">
                      {commissionPercentLabel} 长期返佣
                    </span>
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[#536D77]">
                    {prod.description}
                  </p>
                </div>

                <div className="mt-4 space-y-3 border-t border-[#DEE8EC] pt-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#536D77]">
                      已充值转化：<strong className="text-[#142B35]">{stat?.payingUsers ?? 0}</strong> 人（{stat?.orderCount ?? 0} 笔）
                    </span>
                    <span className="font-semibold text-[#087F8C]">
                      返佣 {formatMoney(stat?.effectiveCommissionMinor ?? '0', currency)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => copyText(copyKey, prod.shareUrl)}
                      className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[#DEE8EC] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C]"
                    >
                      {copiedKey === copyKey ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>{copiedKey === copyKey ? '已复制链接' : '复制推广链接'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedTargetAppId(targetVal)}
                      className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                        qrSelected
                          ? 'border-[#087F8C] bg-[#087F8C] text-white'
                          : 'border-[#DEE8EC] bg-white text-[#536D77] hover:border-[#087F8C] hover:text-[#087F8C]'
                      }`}
                    >
                      <QrCode className="h-3.5 w-3.5" />
                      <span>{qrSelected ? '当前二维码' : '切换二维码'}</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Referrals, Bills & Withdrawals Tabs */}
      <section className="rounded-2xl border border-[#DEE8EC] bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#DEE8EC] pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('referrals')}
              className={`rounded-lg px-3.5 py-1.5 text-sm font-semibold transition ${
                activeTab === 'referrals'
                  ? 'bg-[#087F8C] text-white'
                  : 'text-[#536D77] hover:bg-[#F3F8FA] hover:text-[#142B35]'
              }`}
            >
              已吸引注册用户（{referrals.length}）
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('commissions')}
              className={`rounded-lg px-3.5 py-1.5 text-sm font-semibold transition ${
                activeTab === 'commissions'
                  ? 'bg-[#087F8C] text-white'
                  : 'text-[#536D77] hover:bg-[#F3F8FA] hover:text-[#142B35]'
              }`}
            >
              分销账单明细（{commissions.length}）
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('withdrawals')}
              className={`rounded-lg px-3.5 py-1.5 text-sm font-semibold transition ${
                activeTab === 'withdrawals'
                  ? 'bg-[#087F8C] text-white'
                  : 'text-[#536D77] hover:bg-[#F3F8FA] hover:text-[#142B35]'
              }`}
            >
              提现记录（{withdrawals.length}）
            </button>
          </div>

          {activeTab === 'referrals' && referrals.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                ['all', `全部（${referrals.length}）`],
                ['converted', `已充值转化（${convertedReferralCount}）`],
                ['registered', `已注册未充值（${registeredOnlyCount}）`],
              ].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setReferralFilter(key)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                    referralFilter === key
                      ? 'border-[#087F8C] bg-[#087F8C]/10 text-[#087F8C]'
                      : 'border-[#DEE8EC] bg-white text-[#536D77] hover:border-[#087F8C]/50 hover:text-[#142B35]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {activeTab === 'referrals' ? (
          filteredReferrals.length === 0 ? (
            <p className="py-10 text-center text-sm text-[#536D77]">
              {referrals.length === 0
                ? '暂无通过你的分销码或推广链接注册的新用户。分享上方专属推广链接或二维码邀请新用户注册后，将实时显示在此处。'
                : '当前筛选条件下暂无注册用户记录。'}
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[780px] text-left text-sm">
                <thead>
                  <tr className="border-b border-[#DEE8EC] text-xs font-semibold text-[#536D77]">
                    <th className="py-2.5 pr-4">被推荐注册用户</th>
                    <th className="py-2.5 pr-4">注册绑定时间 / 归因方式</th>
                    <th className="py-2.5 pr-4">转化状态</th>
                    <th className="py-2.5 pr-4">已充值产品与笔数</th>
                    <th className="py-2.5 pr-4">累计净充值金额</th>
                    <th className="py-2.5 pr-4">贡献分账收益</th>
                    <th className="py-2.5">最近充值时间</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFF4F6]">
                  {filteredReferrals.map((refItem) => {
                    const meta = REFERRAL_CONVERSION_META[refItem.conversionStatus] || REFERRAL_CONVERSION_META.registered;
                    const hasRefund = BigInt(refItem.totalRefundedBaseMinor) > 0n;
                    const hasCommission = BigInt(refItem.effectiveCommissionMinor) > 0n;
                    return (
                      <tr key={refItem.key}>
                        <td className="py-3 pr-4 font-semibold text-[#142B35]">
                          {refItem.referredUserMasked}
                        </td>
                        <td className="py-3 pr-4">
                          <div className="text-xs text-[#142B35]">{formatDateTime(refItem.boundAt)}</div>
                          <div className="mt-0.5 text-[11px] text-[#536D77]">
                            {ATTRIBUTION_SOURCE_LABELS[refItem.attributionSource] || refItem.attributionSource}
                          </div>
                        </td>
                        <td className="py-3 pr-4">
                          <span className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-medium ${meta.badgeClass}`}>
                            {meta.label}
                          </span>
                        </td>
                        <td className="py-3 pr-4 text-xs text-[#142B35]">
                          {refItem.orderCount > 0 ? (
                            <span>
                              {(refItem.rechargedAppNames?.length
                                ? refItem.rechargedAppNames.join('、')
                                : '归一共享钱包')}
                              <span className="ml-1 text-[#536D77]">（{refItem.orderCount} 笔）</span>
                            </span>
                          ) : (
                            <span className="text-[#536D77]">暂未充值</span>
                          )}
                        </td>
                        <td className="py-3 pr-4 font-medium text-[#142B35]">
                          {formatMoney(refItem.netRechargeMinor, refItem.currency)}
                          {hasRefund && (
                            <div className="mt-0.5 text-[11px] text-orange-700">
                              含退费 -{formatMoney(refItem.totalRefundedBaseMinor, refItem.currency)}
                            </div>
                          )}
                        </td>
                        <td className="py-3 pr-4">
                          <div className="font-bold text-[#087F8C]">
                            {formatMoney(refItem.effectiveCommissionMinor, refItem.currency)}
                          </div>
                          {hasCommission && (
                            <div className="mt-0.5 text-[11px] text-[#536D77]">
                              已结算 {formatMoney(refItem.settledCommissionMinor, refItem.currency)} · 待解冻 {formatMoney(refItem.pendingCommissionMinor, refItem.currency)}
                            </div>
                          )}
                        </td>
                        <td className="py-3 text-xs text-[#536D77]">
                          {refItem.lastRechargeAt ? formatDateTime(refItem.lastRechargeAt) : '-'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : activeTab === 'commissions' ? (
          commissions.length === 0 ? (
            <p className="py-10 text-center text-sm text-[#536D77]">
              暂无分销账单记录。分享你的专属分销码或推广链接邀请新用户注册，其现金充值将实时显示在此处。
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead>
                  <tr className="border-b border-[#DEE8EC] text-xs font-semibold text-[#536D77]">
                    <th className="py-2.5 pr-4">充值时间</th>
                    <th className="py-2.5 pr-4">来源产品</th>
                    <th className="py-2.5 pr-4">被推荐用户</th>
                    <th className="py-2.5 pr-4">实付充值</th>
                    <th className="py-2.5 pr-4">退费金额</th>
                    <th className="py-2.5 pr-4">返佣比例</th>
                    <th className="py-2.5 pr-4">分账收益</th>
                    <th className="py-2.5">结算状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFF4F6]">
                  {commissions.map((item) => {
                    const meta = COMMISSION_STATUS_META[item.status] || COMMISSION_STATUS_META.pending;
                    const hasRefund = BigInt(item.refundedBaseMinor) > 0n;
                    return (
                      <tr key={item.id}>
                        <td className="py-3 pr-4 text-xs text-[#536D77]">{formatDateTime(item.paidAt)}</td>
                        <td className="py-3 pr-4 text-xs font-medium text-[#142B35]">
                          {item.sourceAppName || '归一共享钱包'}
                        </td>
                        <td className="py-3 pr-4 font-medium text-[#142B35]">{item.referredUserMasked}</td>
                        <td className="py-3 pr-4 font-medium text-[#142B35]">
                          {formatMoney(item.paidBaseMinor, item.currency)}
                        </td>
                        <td className="py-3 pr-4 text-xs">
                          {hasRefund ? (
                            <span className="font-semibold text-orange-700">
                              -{formatMoney(item.refundedBaseMinor, item.currency)}
                            </span>
                          ) : (
                            <span className="text-[#536D77]">-</span>
                          )}
                        </td>
                        <td className="py-3 pr-4 text-xs text-[#536D77]">
                          {formatPartnerRateBps(item.rateBps)}
                        </td>
                        <td className="py-3 pr-4 font-bold text-[#087F8C]">
                          {formatMoney(item.effectiveCommissionMinor, item.currency)}
                          {BigInt(item.reversedCommissionMinor) > 0n && (
                            <span className="ml-1 text-[11px] font-normal text-orange-700">
                              （已冲销 {formatMoney(item.reversedCommissionMinor, item.currency)}）
                            </span>
                          )}
                        </td>
                        <td className="py-3">
                          <span className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-medium ${meta.badgeClass}`}>
                            {meta.label}
                          </span>
                          {item.status === 'pending' && item.settleAfter && (
                            <div className="mt-1 text-[11px] text-[#536D77]">
                              预计解冻：{formatDateTime(item.settleAfter)}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : withdrawals.length === 0 ? (
          <p className="py-10 text-center text-sm text-[#536D77]">
            暂无提现申请记录。可提现余额满 ¥50.00 即可随时发起提现。
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead>
                <tr className="border-b border-[#DEE8EC] text-xs font-semibold text-[#536D77]">
                  <th className="py-2.5 pr-4">提现单号 / 时间</th>
                  <th className="py-2.5 pr-4">提现金额</th>
                  <th className="py-2.5 pr-4">收款账户快照</th>
                  <th className="py-2.5 pr-4">状态</th>
                  <th className="py-2.5">打款凭证 / 说明</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFF4F6]">
                {withdrawals.map((wd) => {
                  const meta = WITHDRAWAL_STATUS_META[wd.status] || WITHDRAWAL_STATUS_META.pending;
                  return (
                    <tr key={wd.id}>
                      <td className="py-3 pr-4">
                        <div className="font-mono text-xs font-semibold text-[#142B35]">{wd.withdrawalNo}</div>
                        <div className="text-[11px] text-[#536D77]">{formatDateTime(wd.createdAt)}</div>
                      </td>
                      <td className="py-3 pr-4 font-bold text-[#142B35]">
                        {formatMoney(wd.amountMinor, wd.currency)}
                      </td>
                      <td className="py-3 pr-4 text-xs text-[#142B35]">
                        <span className="font-semibold">{CHANNEL_LABELS[wd.payoutChannel] || wd.payoutChannel}</span>
                        {' · '}
                        {wd.recipientName}（{wd.accountIdentifierMasked}）
                      </td>
                      <td className="py-3 pr-4">
                        <span className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-medium ${meta.badgeClass}`}>
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-3 text-xs text-[#536D77]">
                        {wd.payoutReference && <div>流水号：{wd.payoutReference}</div>}
                        {wd.adminNote && <div>备注：{wd.adminNote}</div>}
                        {wd.processedAt && <div>处理时间：{formatDateTime(wd.processedAt)}</div>}
                        {!wd.payoutReference && !wd.adminNote && !wd.processedAt && '-'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
