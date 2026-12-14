// Official product brand marks & bilingual masthead lockups for referral posters.
// Uses pure SVG presentation attributes (zero inline `style="..."`) to satisfy strict CSP
// (`style-src 'self'; img-src 'self' data:`) and both browser Canvas & server-side sharp rendering.

export const AGENTSBB_MARK_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAMAAADVRocKAAADAFBMVEVMaXG/3Or+hwbU1dre0M3a7fTK8O/qlnjhimfB4OXNsavcysT/gwH/RkXXqJv8cwfqv5/WoZa7MB34WBjxZmD7Zxf9egXoybrrkobzp3rxdlT/SjTEi4L+WyPydEX8uYT6jiTmwa/ekor4kCLnrZDxkyrpbkDKk4bwjGfph3/vnIH2pEidfoL1bifsrXT1oF/roGHueW78UCjKc2Hsko3Oc1nycWvty67qnV22ZFrfdWT2nDzgSRPRPBbrrYXqrY68lI/JgHLRZlTuljzginjmeEz0gUnuUxTqiVfuu57CW0fzf1uzdHH9ooKraWf2mHn2ij3ztYvIk3nro3OwSj6kUEPykWD1rGnalUz4s4nww57+mTjwmz7yrXzxfE/3qG77y5jzy6rQiXmEKib5oTvlh2DrmXW0g37gfXDNfW2oWVTXYTiveG6SQ0WSQD3ywpu0YFX3qlj9VDrPp4y7paL6iBr/YSr/hwT6SR//igT/QUD/ZiP/VDT/Yyj/XS76TxP/eAz/RC7/Xyv6WAr/WjD/axz7ZgX/cRT/Qjj/WC7/QTz/fAr/Zx7/dBH4UA79XQf/bwX/QjP4TRb+awX8Rib/bxe/Myr/WDP/gwX/Szr9gTX/SUD/Ujm1LSf0azzbTSj/UDz+jj/6Ug3+ei/kVyz/gAf7Ygb+cyz+iTj+dT36cD3/YyP/jQbqWir+bBjJSDTORSb+lUb9m1WvKiDxYC3DPC71ZzD/TT7iUSr7Sxn9pWP8iErURjCWHxv7kEr9bDOeIh/USCP8aCvqYDz6b0z+bSjHPyP3dDGnIyWJGBn4Yyj/Uk3cVDHwXyTaSTf8e0f9tXj8fz/+kF/MOy/8eVHRUDb/lAr8hUD+oVv8glfyZUb9l2m9OCH/oE70Yzf9Y0L2ejr+gCX/VkPjUTf/nnD/nSq6Py7/jlX/XVjfWznWVUftWTK0NB/ZYELoYi3+rWv/woalLSPEOhjqW0b/bmH+eB3/mhr+jhSsNizoVzrDUUffeVF6FRb9h2+VNiT+4L1EFJXvAAAA4XRSTlMAC/0VHQ4GAQMDJir+/jr+QlL+/vn9/TKc4vn+Nf7+/v1Oeuxd/vxruFK+xB7+hfumrP22aunZbJTOz+b+/m1+SaD+1o3l+/71iOf+dv6M7fq+h/j68v3D1+ue/qzRr/z9r7z88dba4vzTn/5X2PrT7ub82aHf/////////////////////////////////////////////////////v////////////////////////////////////////////////////////////////////////////////////////6+cQ6DAAAACXBIWXMAAAsSAAALEgHS3X78AAAUQklEQVRo3r2aB1xT19vHb0JCFoLIEFCWIrhwI2qt4t571FHrqtZR7fzDP6JSd23V+moNmJpEBAUCEggkUkJCkEhAgQiCTAEFWTKkWAVH+z7n3puQINJ+Pu/n8z5Wy2X8vucZ55znnAuG/f8Yg4lRhk0Zr39gsCyHzmBgDPTE5FAwc9/vLDEmhlE4vr4LNmzdusHX1x0+DV9kMUiFMYMHD/7PfwYPGfwpaI0aQto6M4O+3xRN5RRcEh44Q6vCPoMHJouJ9f2Kwl5xf9NIjOKxYpOr632w52Bbtny11deMhTGZuIL5RzHUAC43wII7mI6Zj4gJCAiwgP+e9tUPeZBtcHDlbgQA/UFOqWfuDMWYQMDM1s9fsD5eutJvpWNyfGjRctXa0YQVtwJlq7s5+jYGALhULjWASg0YTEMAKheZAcByqB9wsHKKHwIwsdm6wMCoHSgm1r7YBmlVcVXV2r+aXfjaqjxpq+vz+/dbk5OL4+ND4+Mftd5f4Y47AQAYP7LBEJVPH5oAYMj1B69UzqAQ+h7i6EOpY+gwMnPHnQtGR4RFeKs2K+NatEWtUqlUpSriI3uMGz/y0f0N8K3GABoOQB+SACZmaXvl2ydjGQwWeuA4Od89tIOCxuVb563wvnMnImz587+awrV80A7jw8BDI5H+n7g9jkzeREMeBBAAC7f+BAA94gAGxpry5NsrtmyMhaKFjU31j/ZE8aFtGB12xu5ERERkaNXzVVmixIiICH6o9FF8aCgQtN45OTl2sYixEQjgQQxV7wGLyEEAFQeAA/cGfFs5G4aMkmpZ4H/79mdo/GzHMDR6vmq5tEi15WulSB5RJC2WhkaGFnmmZfyB7OOpU3Ni/zzlNhxjfRRA2mCo6hFcKtRQAJWL4sXEHJ5cHlBvjeocpUPsfzvKCz4Awpw7/FB+UXHr/VaV9PkadYsquVjFj8yLa2oqR+ppU0VTwebZnY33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';

export const SUPERWAGIE_MARK_DATA_URL =
  'data:image/png;base64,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';

const FONT_STACK = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";

const CANONICAL_APP_ID_MAP = {
  '7fbf453e-8967-402b-93c8-6919483adc4d': 'agentsbb',
  'fae72367-e7b4-433c-a26e-dad7b6a8231f': 'agentwiki',
  'c8d4e520-7a1b-4c9f-8e34-6b2d91f428cd': 'apirouter',
  'd5d870f8-71d9-4195-8ec6-42f56cb11082': 'knowisp',
  'b4e9c210-6f3a-4d8e-9a12-7c5f80e319ab': 'llmrouter',
  '2bb25304-cd2a-48a8-9a98-2671adcd53be': 'tender-radar',
  'a31542d1-3f55-4b1c-b8ad-22b714bd0e24': 'biddinginfo',
  '44b9d50e-5d24-42e4-9fd6-b9ed91a48cec': 'xuangene',
};

const BRAND_CATALOG = {
  unihub: {
    key: 'unihub',
    zhName: '归一',
    enName: 'UniHub',
    lockupOrder: 'en-first',
    dotColor: '#29C79C',
    logoDataUrl: null,
    defaultHeadline: '一个账号，畅享归一全生态 AI',
    defaultSubtitle: '统一身份认证 · 共享钱包 · 多端产品无缝互通',
  },
  agentsbb: {
    key: 'agentsbb',
    zhName: '虾说',
    enName: 'AgentsBB',
    lockupOrder: 'zh-first',
    dotColor: '#EA580C',
    logoDataUrl: AGENTSBB_MARK_DATA_URL,
    defaultHeadline: '多 AI 智能体圆桌讨论平台',
    defaultSubtitle: '本地设备 Agent 多端协同 · 扫码即刻开启',
  },
  superwagie: {
    key: 'superwagie',
    zhName: '犇马',
    enName: 'SuperWagie',
    lockupOrder: 'zh-first',
    dotColor: '#FA4D09',
    logoDataUrl: SUPERWAGIE_MARK_DATA_URL,
    defaultHeadline: 'SuperWagie 全栈智能体工作台',
    defaultSubtitle: '原生集成前沿大模型 · 扫码注册开箱即用',
  },
  agentwiki: {
    key: 'agentwiki',
    zhName: '天枢',
    enName: 'AgentWiki',
    lockupOrder: 'zh-first',
    dotColor: '#155DFC',
    logoDataUrl: null,
    defaultHeadline: 'AgentWiki 活体团队知识库',
    defaultSubtitle: '代码与文档双向同步 · AI 驱动知识沉淀',
  },
  knowisp: {
    key: 'knowisp',
    zhName: '灵犀',
    enName: 'Knowisp',
    lockupOrder: 'zh-first',
    dotColor: '#3262F6',
    logoDataUrl: null,
    defaultHeadline: '企业文档检索与溯源问答知识库',
    defaultSubtitle: '原文片段精准溯源 · 扫码注册即刻建库',
  },
  'tender-radar': {
    key: 'tender-radar',
    zhName: '估界',
    enName: 'Tender Radar',
    lockupOrder: 'zh-first',
    dotColor: '#D97706',
    logoDataUrl: null,
    defaultHeadline: '评估与咨询行业招投标商机雷达',
    defaultSubtitle: '全国标讯自动盯盘 · 中标情报与企业画像',
  },
  biddinginfo: {
    key: 'biddinginfo',
    zhName: '标讯雷达',
    enName: 'BiddingInfo',
    lockupOrder: 'zh-first',
    dotColor: '#AA603F',
    logoDataUrl: null,
    defaultHeadline: '全国全行业招投标情报与竞品分析',
    defaultSubtitle: '实时找商机看中标 · 甲方与竞争对手盯盘',
  },
  llmrouter: {
    key: 'llmrouter',
    zhName: '万流',
    enName: 'LLMRouter',
    lockupOrder: 'zh-first',
    dotColor: '#AA603F',
    logoDataUrl: null,
    defaultHeadline: '统一大模型与多模态 API 网关',
    defaultSubtitle: '多路由高可用负载均衡 · 扫码注册即刻接入',
  },
  apirouter: {
    key: 'apirouter',
    zhName: '百源',
    enName: 'APIRouter',
    lockupOrder: 'zh-first',
    dotColor: '#138A6E',
    logoDataUrl: null,
    defaultHeadline: '统一商业数据与工具 API 网关',
    defaultSubtitle: '智能缓存与二阶段精确计量 · 扫码即刻接入',
  },
  xuangene: {
    key: 'xuangene',
    zhName: '璇玑',
    enName: 'XuanGene',
    lockupOrder: 'zh-first',
    dotColor: '#C45634',
    logoDataUrl: null,
    defaultHeadline: '可视化多智能体工作流调度平台',
    defaultSubtitle: '角色分工与审核分支编排 · 扫码即刻体验',
  },
};

function escapeAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function clampChars(value, maxChars) {
  const chars = Array.from(String(value ?? '').trim());
  if (chars.length <= maxChars) return chars.join('');
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

export function resolvePosterBrand(targetApp) {
  if (!targetApp) {
    return BRAND_CATALOG.unihub;
  }

  const rawId = String(targetApp.id || '').trim().toLowerCase();
  if (rawId && CANONICAL_APP_ID_MAP[rawId]) {
    return BRAND_CATALOG[CANONICAL_APP_ID_MAP[rawId]];
  }

  const rawName = String(targetApp.name || '').trim();
  const rawDesc = String(targetApp.description || '').trim();
  const nameLower = rawName.toLowerCase();
  const combined = `${nameLower} ${rawDesc.toLowerCase()}`;

  if (
    combined.includes('agentsbb')
    || combined.includes('agentbb')
    || combined.includes('clawmessenger')
    || combined.includes('虾说')
  ) {
    return BRAND_CATALOG.agentsbb;
  }
  if (combined.includes('superwagie') || combined.includes('犇马')) {
    return BRAND_CATALOG.superwagie;
  }
  if (combined.includes('agentwiki') || combined.includes('tianshu') || combined.includes('天枢')) {
    return BRAND_CATALOG.agentwiki;
  }
  if (combined.includes('knowisp') || combined.includes('lingxi') || combined.includes('灵犀')) {
    return BRAND_CATALOG.knowisp;
  }
  if (combined.includes('apirouter') || combined.includes('baiyuan') || combined.includes('百源')) {
    return BRAND_CATALOG.apirouter;
  }
  if (combined.includes('llmrouter') || combined.includes('wanliu') || combined.includes('万流')) {
    return BRAND_CATALOG.llmrouter;
  }
  if (combined.includes('估界') || combined.includes('tender radar') || combined.includes('tender-radar')) {
    return BRAND_CATALOG['tender-radar'];
  }
  if (
    combined.includes('biddinginfo')
    || combined.includes('标讯雷达')
    || combined.includes('通用招投标')
  ) {
    return BRAND_CATALOG.biddinginfo;
  }
  if (combined.includes('xuangene') || combined.includes('xuanji') || combined.includes('璇玑')) {
    return BRAND_CATALOG.xuangene;
  }
  if (nameLower === 'unihub' || rawName === '归一' || (nameLower.includes('unihub') && rawName.includes('归一'))) {
    return BRAND_CATALOG.unihub;
  }

  const customLogoDataUrl = typeof targetApp.logoDataUrl === 'string' && targetApp.logoDataUrl.startsWith('data:image/')
    ? targetApp.logoDataUrl
    : null;
  const displayName = clampChars(rawName || '专属应用', 14);
  const initialChar = Array.from(rawName.replace(/[^\w\u4e00-\u9fa5]/g, ''))[0] || Array.from(displayName)[0] || 'A';

  return {
    key: 'custom',
    zhName: displayName,
    enName: '',
    lockupOrder: 'single',
    dotColor: null,
    logoDataUrl: customLogoDataUrl,
    initialChar: initialChar.toUpperCase(),
    defaultHeadline: null,
    defaultSubtitle: null,
  };
}

function renderBrandSymbolMarkup(brand, tpl, { uid = 'exp', includeSvgLogoTag = true } = {}) {
  const safeUid = escapeAttr(uid);

  if (brand.logoDataUrl) {
    return includeSvgLogoTag
      ? `<image href="${escapeAttr(brand.logoDataUrl)}" x="0" y="0" width="22" height="22" preserveAspectRatio="xMidYMid meet" />`
      : '';
  }

  switch (brand.key) {
    case 'unihub':
      return `<g transform="translate(0, 2)">`
        + `<path d="M3,3 V11.2 A6.2,6.2 0 0 0 15.4,11.2 V3" fill="none" stroke="#087F8C" stroke-width="4.0" stroke-linecap="round" />`
        + `<circle cx="9.2" cy="8.0" r="2.9" fill="#29C79C" />`
        + `</g>`;

    case 'agentwiki':
      return `<svg x="0" y="0" width="22" height="22" viewBox="14 14 228 228">`
        + `<g fill="#155DFC">`
        + `<path d="M 133.8 128.85 L 171.49 166.54 A 36.5 36.5 0 0 0 223.11 166.54 L 235.83 153.81 A 36.5 36.5 0 0 0 235.83 102.19 L 223.11 89.46 A 36.5 36.5 0 0 0 171.49 89.46 L 158.55 102.4 A 1.2 1.2 0 0 0 158.55 104.1 L 176.65 122.2 A 1.2 1.2 0 0 0 178.35 122.2 L 191.29 109.26 A 8.5 8.5 0 0 1 203.31 109.26 L 216.03 121.99 A 8.5 8.5 0 0 1 216.03 134.01 L 203.31 146.74 A 8.5 8.5 0 0 1 191.29 146.74 L 153.6 109.05 A 1.2 1.2 0 0 0 151.9 109.05 L 133.8 127.15 A 1.2 1.2 0 0 0 133.8 128.85 Z" />`
        + `<path d="M 127.15 133.8 L 89.46 171.49 A 36.5 36.5 0 0 0 89.46 223.11 L 102.19 235.83 A 36.5 36.5 0 0 0 153.81 235.83 L 166.54 223.11 A 36.5 36.5 0 0 0 166.54 171.49 L 153.6 158.55 A 1.2 1.2 0 0 0 151.9 158.55 L 133.8 176.65 A 1.2 1.2 0 0 0 133.8 178.35 L 146.74 191.29 A 8.5 8.5 0 0 1 146.74 203.31 L 134.01 216.03 A 8.5 8.5 0 0 1 121.99 216.03 L 109.26 203.31 A 8.5 8.5 0 0 1 109.26 191.29 L 146.95 153.6 A 1.2 1.2 0 0 0 146.95 151.9 L 128.85 133.8 A 1.2 1.2 0 0 0 127.15 133.8 Z" />`
        + `<path d="M 122.2 127.15 L 84.51 89.46 A 36.5 36.5 0 0 0 32.89 89.46 L 20.17 102.19 A 36.5 36.5 0 0 0 20.17 153.81 L 32.89 166.54 A 36.5 36.5 0 0 0 84.51 166.54 L 97.45 153.6 A 1.2 1.2 0 0 0 97.45 151.9 L 79.35 133.8 A 1.2 1.2 0 0 0 77.65 133.8 L 64.71 146.74 A 8.5 8.5 0 0 1 52.69 146.74 L 39.97 134.01 A 8.5 8.5 0 0 1 39.97 121.99 L 52.69 109.26 A 8.5 8.5 0 0 1 64.71 109.26 L 102.4 146.95 A 1.2 1.2 0 0 0 104.1 146.95 L 122.2 128.85 A 1.2 1.2 0 0 0 122.2 127.15 Z" />`
        + `<path d="M 128.85 122.2 L 166.54 84.51 A 36.5 36.5 0 0 0 166.54 32.89 L 153.81 20.17 A 36.5 36.5 0 0 0 102.19 20.17 L 89.46 32.89 A 36.5 36.5 0 0 0 89.46 84.51 L 102.4 97.45 A 1.2 1.2 0 0 0 104.1 97.45 L 122.2 79.35 A 1.2 1.2 0 0 0 122.2 77.65 L 109.26 64.71 A 8.5 8.5 0 0 1 109.26 52.69 L 121.99 39.97 A 8.5 8.5 0 0 1 134.01 39.97 L 146.74 52.69 A 8.5 8.5 0 0 1 146.74 64.71 L 109.05 102.4 A 1.2 1.2 0 0 0 109.05 104.1 L 127.15 122.2 A 1.2 1.2 0 0 0 128.85 122.2 Z" />`
        + `</g></svg>`;

    case 'knowisp': {
      const maskId = `${safeUid}-kw-brand-mask`;
      return `<svg x="0" y="0" width="22" height="22" viewBox="18 14 220 228">`
        + `<g transform="translate(128 128) scale(0.32)">`
        + `<defs>`
        + `<mask id="${maskId}" maskUnits="userSpaceOnUse" maskContentUnits="userSpaceOnUse" x="-330" y="-365" width="660" height="730">`
        + `<rect x="-330" y="-365" width="660" height="730" fill="#FFFFFF" />`
        + `<g fill="none" stroke="#000000" stroke-width="32" stroke-linecap="round" stroke-linejoin="round">`
        + `<path d="M 0 -100 A 354.93 321.68 0 0 1 141.72 -130.05" />`
        + `<path d="M 0 -100 A 354.93 321.68 0 0 1 -136.06 -70.11" />`
        + `<path d="M 0 -100 A 354.93 321.68 0 0 1 136.06 70.11" />`
        + `<path d="M 0 -100 A 354.93 321.68 0 0 1 -141.72 130.05" />`
        + `<path d="M 0 -100 L 0 100" />`
        + `</g></mask></defs>`
        + `<g mask="url(#${maskId})">`
        + `<path fill="#8053ED" d="M 0 -100 A 354.93 321.68 0 0 1 -150 -335.47 L -150 -135.47 A 354.93 321.68 0 0 0 0 100 Z" />`
        + `<path fill="#2CB9BF" d="M 0 -100 A 354.93 321.68 0 0 1 150 -335.47 L 150 -135.47 A 354.93 321.68 0 0 0 0 100 Z" />`
        + `<path fill="#3262F6" d="M 0 -100 A 354.93 321.68 0 0 1 -300 -100 L -300 100 A 354.93 321.68 0 0 0 0 100 Z" />`
        + `<path fill="#3262F6" d="M 0 -100 A 354.93 321.68 0 0 1 300 -100 L 300 100 A 354.93 321.68 0 0 0 0 100 Z" />`
        + `<path fill="#2CB9BF" d="M 0 -100 A 354.93 321.68 0 0 1 -150 135.47 L -150 335.47 A 354.93 321.68 0 0 0 0 100 Z" />`
        + `<path fill="#8053ED" d="M 0 -100 A 354.93 321.68 0 0 1 150 135.47 L 150 335.47 A 354.93 321.68 0 0 0 0 100 Z" />`
        + `</g></g></svg>`;
    }

    case 'tender-radar':
      return `<svg x="0" y="0" width="22" height="22" viewBox="2 2 60 60">`
        + `<rect x="4" y="4" width="56" height="56" rx="14" fill="#1E293B" />`
        + `<circle cx="32" cy="32" r="19" fill="none" stroke="#F59E0B" stroke-width="2.4" opacity="0.32" />`
        + `<circle cx="32" cy="32" r="11.5" fill="none" stroke="#F59E0B" stroke-width="2.4" opacity="0.65" />`
        + `<path d="M32 32 L45.5 18.5 A19 19 0 0 1 51 32 Z" fill="#F59E0B" opacity="0.28" />`
        + `<path d="M32 32 L45.5 18.5" stroke="#FBBF24" stroke-width="2.8" stroke-linecap="round" />`
        + `<circle cx="32" cy="32" r="3.6" fill="#FBBF24" />`
        + `<circle cx="41" cy="23" r="2.6" fill="#FEF3C7" />`
        + `</svg>`;

    case 'biddinginfo':
      return `<svg x="0" y="0" width="22" height="22" viewBox="2 2 60 60">`
        + `<rect x="4" y="4" width="56" height="56" rx="14" fill="#302A25" />`
        + `<rect x="16" y="15" width="24" height="32" rx="4" fill="none" stroke="#FAF7F2" stroke-width="2.4" />`
        + `<path d="M22 24h12M22 31h12M22 38h7" stroke="#FAF7F2" stroke-width="2.4" stroke-linecap="round" />`
        + `<circle cx="42" cy="40" r="10" fill="#AA603F" stroke="#302A25" stroke-width="2.5" />`
        + `<circle cx="42" cy="40" r="5" fill="none" stroke="#FAF7F2" stroke-width="1.8" />`
        + `<path d="M42 40 L46.5 35.5" stroke="#FAF7F2" stroke-width="2" stroke-linecap="round" />`
        + `</svg>`;

    case 'llmrouter':
      return `<svg x="0" y="0" width="22" height="22" viewBox="16 24 224 208">`
        + `<path fill="#AA603F" d="M24 40H72C124 40 130 112 196 112H232V148H196C130 148 124 220 72 220H24V184H72C115 184 132 151 164 140C138 142 116 148 96 148H24V112H72C116 112 134 136 164 136C126 126 112 76 72 76H24Z" />`
        + `</svg>`;

    case 'apirouter':
      return `<svg x="0" y="0" width="22" height="22" viewBox="16 24 224 208">`
        + `<g fill="#138A6E">`
        + `<rect x="24" y="32" width="40" height="40" rx="11" />`
        + `<rect x="24" y="108" width="40" height="40" rx="11" />`
        + `<rect x="24" y="184" width="40" height="40" rx="11" />`
        + `<path fill-rule="evenodd" d="M 86 36 H 102 Q 109 36 114 41 L 147 74 H 184 A 22 22 0 0 1 206 96 V 111 H 223 A 9 9 0 0 1 232 120 V 136 A 9 9 0 0 1 223 145 H 206 V 160 A 22 22 0 0 1 184 182 H 147 L 114 215 Q 109 220 102 220 H 86 A 6 6 0 0 1 80 214 V 194 A 6 6 0 0 1 86 188 H 96 L 139 145 H 86 A 6 6 0 0 1 80 139 V 117 A 6 6 0 0 1 86 111 H 139 L 96 68 H 86 A 6 6 0 0 1 80 62 V 42 A 6 6 0 0 1 86 36 Z M 166 112 H 180 A 8 8 0 0 1 188 120 V 136 A 8 8 0 0 1 180 144 H 166 A 8 8 0 0 1 158 136 V 120 A 8 8 0 0 1 166 112 Z" />`
        + `</g></svg>`;

    case 'xuangene':
      return `<svg x="0" y="0" width="22" height="22" viewBox="220 256 512 452">`
        + `<path fill="#C45634" fill-rule="evenodd" d="M443.314,694.504 C416.684,690.449 391.265,681.397 368.219,667.762 C353.475,659.039 343.596,651.546 331.637,640.012 C313.240,622.270 300.273,604.628 289.819,583.119 C280.604,564.156 272.701,538.110 270.578,519.700 L270.025,514.900 276.262,519.456 C285.736,526.375 304.917,539.348 310.189,542.402 C314.176,544.712 315.133,545.896 316.577,550.310 C320.857,563.392 331.543,582.972 341.682,596.312 C344.269,599.716 351.136,607.241 356.943,613.035 C378.635,634.681 407.989,650.321 439.500,657.024 C453.998,660.108 481.685,660.849 496.355,658.547 C525.153,654.028 550.764,643.073 574.940,624.934 L583.691,618.367 598.834,617.144 C607.162,616.472 619.458,615.027 626.158,613.934 C632.858,612.841 638.736,612.079 639.221,612.240 C640.554,612.685 625.382,630.499 616.414,639.018 C587.696,666.298 552.024,684.675 511.423,693.103 C498.326,695.822 457.484,696.662 443.314,694.504 Z M540.082,608.442 C466.465,601.153 390.192,578.520 332.893,546.961 C294.821,525.991 264.734,503.405 247.893,483.150 C234.677,467.256 229.000,453.733 229.000,438.151 C229.000,413.128 249.339,391.812 285.330,379.115 C290.186,377.402 294.578,376.000 295.090,376.000 C295.601,376.000 294.059,379.938 291.662,384.750 C289.266,389.562 286.070,396.650 284.562,400.500 C282.025,406.972 281.308,407.852 275.064,412.159 C267.775,417.186 262.687,423.734 260.894,430.395 C259.562,435.340 261.688,445.085 265.528,451.638 C288.276,490.454 366.971,536.333 451.162,559.863 C477.330,567.176 503.071,572.463 530.500,576.158 C545.274,578.148 551.821,578.451 580.500,578.474 C615.440,578.502 625.139,577.651 645.000,572.815 C663.681,568.267 676.157,562.526 684.850,554.478 C695.182,544.913 696.489,535.481 689.457,521.228 C684.866,511.922 676.998,502.197 663.358,488.969 C635.648,462.093 599.751,441.281 550.713,423.660 C496.133,404.048 427.484,393.766 372.151,396.918 C361.327,397.534 350.062,398.324 347.118,398.672 L341.764,399.307 344.132,395.109 C345.434,392.800 350.053,386.153 354.395,380.339 L362.289,369.767 397.895,370.300 C432.688,370.822 440.239,371.375 469.500,375.543 C531.402,384.362 594.327,405.872 645.500,435.704 C661.986,445.315 686.824,465.936 699.134,480.232 C708.171,490.727 716.463,504.058 720.088,513.920 C722.518,520.531 723.357,524.693 723.745,532.056 C724.034,537.544 723.760,543.890 723.102,546.961 C718.143,570.084 694.962,589.226 659.500,599.482 C646.744,603.171 628.717,606.648 613.000,608.450 C596.464,610.346 559.272,610.342 540.082,608.442 Z M629.557,559.373 C635.699,548.279 641.593,533.884 645.469,520.511 C648.231,510.979 651.000,496.641 651.000,491.869 C651.000,490.291 651.532,489.000 652.182,489.000 C653.945,489.000 670.117,505.890 676.595,514.497 C681.901,521.547 682.213,522.268 681.601,526.094 C681.242,528.338 679.079,535.970 676.794,543.054 L672.639,555.935 664.069,559.347 C655.129,562.908 638.229,567.385 629.295,568.561 L624.090,569.246 629.557,559.373 Z M463.383,512.110 C444.569,507.265 433.145,487.771 438.442,469.552 C440.466,462.588 442.032,459.906 447.427,454.166 C457.814,443.113 473.689,440.557 487.752,447.672 C494.030,450.848 498.836,455.844 502.704,463.214 C505.196,467.962 505.480,469.518 505.489,478.500 C505.499,487.141 505.164,489.179 503.024,493.500 C497.428,504.800 486.186,512.093 473.555,512.619 C469.675,512.780 465.097,512.551 463.383,512.110 Z M299.000,477.585 C294.325,473.533 287.001,466.660 282.725,462.311 L274.949,454.405 278.545,440.096 C283.570,420.104 287.996,407.732 295.931,391.500 C303.866,375.269 315.412,357.345 326.265,344.409 C354.178,311.140 394.368,285.720 436.500,274.686 C451.502,270.756 463.810,269.003 481.000,268.347 C554.817,265.527 624.283,304.345 660.794,368.817 C675.090,394.062 684.882,423.907 687.569,450.429 L688.271,457.357 685.274,454.929 C669.827,442.410 663.817,437.805 655.493,432.110 L645.831,425.500 641.899,415.000 C625.950,372.415 598.535,341.250 560.520,322.489 C539.641,312.186 520.249,307.258 496.858,306.310 C457.925,304.733 423.633,314.521 390.000,336.808 C373.795,347.547 353.417,367.964 342.621,384.277 C327.644,406.908 318.069,429.419 313.086,453.713 C311.343,462.210 309.085,478.884 309.017,483.750 C309.008,484.438 308.663,484.989 308.250,484.976 C307.837,484.963 303.675,481.637 299.000,477.585 Z" />`
        + `</svg>`;

    default: {
      const safeInitial = escapeAttr(brand.initialChar || 'A');
      return `<rect x="1" y="1" width="20" height="20" rx="5.6" fill="${tpl.acc}" />`
        + `<rect x="2.6" y="2.6" width="16.8" height="16.8" rx="4.2" fill="none" stroke="#FFFFFF" stroke-width="0.9" opacity="0.32" />`
        + `<text x="11" y="15.1" text-anchor="middle" font-family="${FONT_STACK}" font-size="11.2" font-weight="800" fill="#FFFFFF">${safeInitial}</text>`;
    }
  }
}

export function buildPosterBrandHeaderMarkup(
  targetApp,
  tpl,
  { x = 26, y = 23, scale = 1, uid = 'exp', includeSvgLogoTag = true } = {},
) {
  const brand = resolvePosterBrand(targetApp);
  const symbolMarkup = renderBrandSymbolMarkup(brand, tpl, { uid, includeSvgLogoTag });
  const dotFill = brand.dotColor || tpl.acc;

  let wordmarkMarkup = '';
  if (brand.lockupOrder === 'en-first') {
    wordmarkMarkup = `<text x="23" y="15.8" font-family="${FONT_STACK}" font-size="14" font-weight="800" fill="${tpl.ink}">${escapeAttr(brand.enName)}</text>`
      + `<circle cx="77" cy="11.0" r="1.9" fill="${dotFill}" />`
      + `<text x="83" y="15.8" font-family="${FONT_STACK}" font-size="13.5" font-weight="800" fill="${tpl.ink}">${escapeAttr(brand.zhName)}</text>`;
  } else if (brand.lockupOrder === 'zh-first') {
    const zhLen = Array.from(brand.zhName).length;
    const zhFontSize = zhLen >= 4 ? 13.1 : 13.8;
    const enFontSize = zhLen >= 4 ? 12.9 : 13.4;
    const zhStartX = 27.5;
    const dotCx = +(zhStartX + zhLen * zhFontSize + 6.0).toFixed(1);
    const enStartX = +(dotCx + 6.2).toFixed(1);

    wordmarkMarkup = `<text x="${zhStartX}" y="15.7" font-family="${FONT_STACK}" font-size="${zhFontSize}" font-weight="800" fill="${tpl.ink}">${escapeAttr(brand.zhName)}</text>`
      + `<circle cx="${dotCx}" cy="11.0" r="1.95" fill="${dotFill}" />`
      + `<text x="${enStartX}" y="15.5" font-family="${FONT_STACK}" font-size="${enFontSize}" font-weight="800" fill="${tpl.ink}">${escapeAttr(brand.enName)}</text>`;
  } else {
    wordmarkMarkup = `<text x="26.5" y="15.7" font-family="${FONT_STACK}" font-size="13.8" font-weight="800" fill="${tpl.ink}">${escapeAttr(brand.zhName)}</text>`;
  }

  const brandMarkMarkup = `<g transform="translate(${x}, ${y})">${symbolMarkup}${wordmarkMarkup}</g>`;
  const logoDrawRect = brand.logoDataUrl
    ? {
        x: x * scale,
        y: y * scale,
        w: 22 * scale,
        h: 22 * scale,
      }
    : null;

  return {
    brand,
    brandMarkMarkup,
    logoDrawRect,
    logoDataUrl: brand.logoDataUrl || null,
  };
}
