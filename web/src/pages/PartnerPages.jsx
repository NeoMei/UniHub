import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Boxes,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Crop,
  Download,
  Gift,
  ImagePlus,
  QrCode,
  RefreshCw,
  Trash2,
  Upload,
  Users,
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

const PARTNER_POLICY_ITEMS = [
  {
    step: '01 · 准入门槛',
    title: '0 元免费开通',
    body: '登录后台登记实名微信（附收款码）或支付宝账号即可秒级开通，生成专属邀请码、推广短链与二维码。',
  },
  {
    step: '02 · 锁客期限',
    title: '一旦锁定用户，终身分成',
    body: '新用户首次注册时通过推广短链（30 天有效追踪）、二维码或填写邀请码建号，即永久唯一绑定、永不过期。',
  },
  {
    step: '03 · 计佣公式',
    title: '实付净额 × 10%，上不封顶',
    body: '首充及后续所有续费、复购均按（个人现金实付 - 退费金额）× 10% 实时计算，无单笔上限与累计封顶。',
  },
  {
    step: '04 · 覆盖产品',
    title: '一次绑定，全生态互通',
    body: '用户在任一产品首注锁定后，在全部已接入应用、共享钱包及平台未来新上架产品中的个人充值均自动计佣。',
  },
  {
    step: '05 · 结算与退费',
    title: '7 天保护期自动入账',
    body: '支付成功实时生成待结算账单，满 7 天无退费自动转入可提现余额；退费按净额重算或由后续收益自动冲抵。',
  },
  {
    step: '06 · 提现规则',
    title: '满 ¥50.00 随时提现',
    body: '可提现余额满 ¥50.00 即可随时提交申请，支持微信收款码或支付宝直接打款，账单与打款记录全程透明。',
  },
];

const ELIGIBLE_RULES = [
  '被锁定用户的首次个人现金充值及后续无限次续费、复购',
  '在任意已接入生态应用或归一共享钱包发起的个人账户在线充值',
  '通过推广短链（30 天 Cookie）、专属二维码或注册页填写邀请码完成的首注新客',
  '已锁定用户在平台后续新增接入产品中产生的全部个人现金充值',
];

const EXCLUDED_RULES = [
  '历史已注册老用户不支持事后补绑或改绑（仅限全新账号首次注册瞬间锁定）',
  '合伙人自推自充不计佣（不可绑定本人账号，本人账户充值自动排除）',
  '企业账户充值、团队席位采购与他人代充不计佣（严格仅限用户本人个人账户充值）',
  '钱包既有余额二次消费与已退费金额不重复计佣（仅在现金充值入账时一次性计提）',
];

export function PartnerLandingPage({ session, publicApps = [], onNavigate }) {
  const appNames = publicApps.map((a) => a.name).filter(Boolean);
  return (
    <div className="mx-auto max-w-6xl space-y-10 px-4 py-8 sm:px-6 sm:py-10">
      {/* Clean Editorial Ad Hero */}
      <section
        data-testid="partner-ad-hero"
        className="rounded-3xl bg-gradient-to-br from-[#0B222C] via-[#0E313D] to-[#086974] px-7 py-9 text-white shadow-lg sm:px-11 sm:py-12"
      >
        <div className="grid items-center gap-8 lg:grid-cols-[1.18fr_0.82fr] lg:gap-10">
          <div>
            <div className="inline-flex items-center gap-2 text-xs font-semibold tracking-wider text-[#6EE7C8]">
              <span className="h-2 w-2 rounded-full bg-[#35C4A3]" />
              <span>归一（UniHub）全生态合伙人计划</span>
            </div>

            <h1 className="mt-4 tracking-tight">
              <span className="block text-3xl font-black leading-tight text-white sm:text-4xl lg:text-[44px]">
                一旦锁定用户，终身分成
              </span>
              <span className="mt-2.5 block text-lg font-bold text-[#6EE7C8] sm:text-2xl">
                全生态产品长期享 10% 现金充值返佣
              </span>
            </h1>

            <p className="mt-4 max-w-xl text-sm leading-relaxed text-white/80 sm:text-base">
              新用户首次注册绑定你的邀请码，即永久锁定归属关系。此后在全系接入应用与共享钱包的每笔个人现金充值，长期按实付净额 10% 自动为你分账。
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3.5">
              {session?.user ? (
                <NavLink
                  href="/console/partner"
                  onNavigate={onNavigate}
                  className="group inline-flex cursor-pointer items-center gap-3 rounded-xl bg-white py-3 pl-6 pr-3.5 text-sm font-bold text-[#0B222C] shadow-lg shadow-black/25 ring-4 ring-white/15 transition-all duration-150 hover:-translate-y-0.5 hover:bg-[#E6FAF5] hover:ring-white/30 hover:shadow-xl active:translate-y-0 active:scale-[0.99]"
                >
                  <span>进入分销合伙人后台</span>
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[#087F8C] text-white transition-all duration-150 group-hover:translate-x-0.5 group-hover:bg-[#066570]">
                    <ArrowRight className="h-4 w-4" />
                  </span>
                </NavLink>
              ) : (
                <>
                  <a
                    href="/register?return_to=%2Fconsole%2Fpartner"
                    className="group inline-flex cursor-pointer items-center gap-3 rounded-xl bg-white py-3 pl-6 pr-3.5 text-sm font-bold text-[#0B222C] shadow-lg shadow-black/25 ring-4 ring-white/15 transition-all duration-150 hover:-translate-y-0.5 hover:bg-[#E6FAF5] hover:ring-white/30 hover:shadow-xl active:translate-y-0 active:scale-[0.99]"
                  >
                    <span>立即免费开通合伙人</span>
                    <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[#087F8C] text-white transition-all duration-150 group-hover:translate-x-0.5 group-hover:bg-[#066570]">
                      <ArrowRight className="h-4 w-4" />
                    </span>
                  </a>
                  <a
                    href="/login?return_to=%2Fconsole%2Fpartner"
                    className="inline-flex cursor-pointer items-center rounded-xl border border-white/25 bg-white/[0.08] px-5 py-3.5 text-sm font-semibold text-white transition-all duration-150 hover:-translate-y-0.5 hover:border-white/55 hover:bg-white/18 active:translate-y-0"
                  >
                    已有账号登录
                  </a>
                </>
              )}
              <a
                href="#partner-policy"
                className="inline-flex cursor-pointer items-center rounded-xl border border-white/20 bg-white/[0.05] px-4 py-3.5 text-sm font-medium text-white/90 transition-all duration-150 hover:-translate-y-0.5 hover:border-white/45 hover:bg-white/12 hover:text-white active:translate-y-0"
              >
                代理政策细则 ↓
              </a>
            </div>
          </div>

          {/* Clean Big-Number Visual Focal Card */}
          <div className="rounded-2xl border border-white/15 bg-white/[0.07] p-6 sm:p-7">
            <div className="flex flex-wrap items-baseline gap-3">
              <span className="text-6xl font-black tracking-tight text-white tabular-nums sm:text-7xl">
                10%
              </span>
              <span className="whitespace-nowrap text-base font-bold text-[#6EE7C8]">
                终身净充值分成
              </span>
            </div>
            <p className="mt-1.5 text-xs text-white/65">
              单笔无上限 · 单客无封顶 · 比例长期稳定
            </p>
            <ul className="mt-5 space-y-2.5 border-t border-white/12 pt-5 text-sm text-white/90">
              <li className="flex items-center gap-2.5">
                <Check className="h-4 w-4 shrink-0 text-[#5EEAD4]" />
                <span>0 元开通，免加盟费与押金</span>
              </li>
              <li className="flex items-center gap-2.5">
                <Check className="h-4 w-4 shrink-0 text-[#5EEAD4]" />
                <span>首注绑定（30 天链接追踪），永久有效</span>
              </li>
              <li className="flex items-center gap-2.5">
                <Check className="h-4 w-4 shrink-0 text-[#5EEAD4]" />
                <span>全系接入应用、共享钱包及新品互通</span>
              </li>
              <li className="flex items-center gap-2.5">
                <Check className="h-4 w-4 shrink-0 text-[#5EEAD4]" />
                <span>7 天自动结算，满 ¥50 微信/支付宝提现</span>
              </li>
            </ul>
          </div>
        </div>
      </section>

      {/* Clean 6-Cell Hairline Policy Table */}
      <section id="partner-policy" className="scroll-mt-20 space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xl font-bold text-[#142B35] sm:text-2xl">代理政策核心规则</h2>
          <span className="text-xs font-medium text-[#536D77]">
            底层账本自动执行 · 账目逐笔透明可查
          </span>
        </div>

        <div className="grid grid-cols-1 gap-px overflow-hidden rounded-2xl border border-[#DEE8EC] bg-[#E5EEF1] sm:grid-cols-2 lg:grid-cols-3">
          {PARTNER_POLICY_ITEMS.map((item) => (
            <div key={item.step} className="bg-white p-6">
              <div className="text-xs font-semibold text-[#087F8C]">{item.step}</div>
              <h3 className="mt-1.5 text-base font-bold text-[#142B35]">{item.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-[#536D77]">{item.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Clean 2-Column Scope Checklist */}
      <section className="space-y-4">
        <h2 className="text-xl font-bold text-[#142B35] sm:text-2xl">计佣范围与合规边界说明</h2>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <div className="rounded-2xl border border-[#DEE8EC] bg-white p-6">
            <div className="flex items-center gap-2 text-base font-bold text-[#142B35]">
              <CheckCircle2 className="h-5 w-5 text-[#087F8C]" />
              <h3>计入 10% 终身分成</h3>
            </div>
            <ul className="mt-4 space-y-3 text-sm leading-relaxed text-[#142B35]/85">
              {ELIGIBLE_RULES.map((rule) => (
                <li key={rule} className="flex items-start gap-2.5">
                  <Check className="mt-1 h-4 w-4 shrink-0 text-[#087F8C]" />
                  <span>{rule}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-2xl border border-[#DEE8EC] bg-white p-6">
            <div className="flex items-center gap-2 text-base font-bold text-[#142B35]">
              <AlertCircle className="h-5 w-5 text-[#536D77]" />
              <h3>不计入分成范围</h3>
            </div>
            <ul className="mt-4 space-y-3 text-sm leading-relaxed text-[#536D77]">
              {EXCLUDED_RULES.map((rule) => (
                <li key={rule} className="flex items-start gap-2.5">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#94AEB8]" />
                  <span>{rule}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* Clean Compact Ecosystem Products & Bottom Action Card */}
      <section className="rounded-2xl border border-[#DEE8EC] bg-white p-6 sm:p-8">
        <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
          <div className="space-y-3">
            <h2 className="text-lg font-bold text-[#142B35]">
              一码通推全生态产品 · 一次锁定终身有效
            </h2>
            {appNames.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                {appNames.map((name) => (
                  <span
                    key={name}
                    className="rounded-lg border border-[#DEE8EC] bg-[#F6FAFB] px-3 py-1 text-xs font-semibold text-[#142B35]"
                  >
                    {name}
                  </span>
                ))}
                <span className="rounded-lg border border-[#DEE8EC] bg-[#F6FAFB] px-3 py-1 text-xs font-semibold text-[#087F8C]">
                  归一共享钱包
                </span>
                <span className="rounded-lg border border-dashed border-[#B6CBD2] px-3 py-1 text-xs text-[#536D77]">
                  + 后续新接入产品自动生效
                </span>
              </div>
            ) : (
              <p className="text-sm text-[#536D77]">
                覆盖归一（UniHub）全部已接入生态应用、共享钱包及后续新上架产品。
              </p>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-3">
            {session?.user ? (
              <NavLink
                href="/console/partner"
                onNavigate={onNavigate}
                className="group inline-flex cursor-pointer items-center gap-2.5 rounded-xl bg-[#087F8C] px-6 py-3 text-sm font-bold text-white shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:bg-[#066570] hover:shadow-md active:translate-y-0"
              >
                <span>进入分销合伙人后台</span>
                <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" />
              </NavLink>
            ) : (
              <>
                <a
                  href="/register?return_to=%2Fconsole%2Fpartner"
                  className="group inline-flex cursor-pointer items-center gap-2.5 rounded-xl bg-[#087F8C] px-6 py-3 text-sm font-bold text-white shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:bg-[#066570] hover:shadow-md active:translate-y-0"
                >
                  <span>立即免费开通合伙人</span>
                  <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" />
                </a>
                <a
                  href="/login?return_to=%2Fconsole%2Fpartner"
                  className="inline-flex cursor-pointer items-center rounded-xl border border-[#DEE8EC] bg-white px-5 py-3 text-sm font-semibold text-[#142B35] transition-all duration-150 hover:-translate-y-0.5 hover:border-[#087F8C] hover:text-[#087F8C] active:translate-y-0"
                >
                  已有账号登录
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
