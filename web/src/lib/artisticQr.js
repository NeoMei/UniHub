import { QrCode } from './qrcodegen.js';

export const DEFAULT_QR_TEMPLATE_ID = 'celadon';
export const QR_TEMPLATE_STORAGE_KEY = 'unihub.partner.qrTemplateId';

export const POSTER_FORMATS = [
  {
    id: 'poster',
    label: '3:4 社交海报',
    resolutionLabel: '1080 × 1440',
    hint: '朋友圈 / 小红书单图不裁切',
    viewW: 360,
    viewH: 480,
    exportW: 1080,
    exportH: 1440,
    fileSuffix: '',
  },
  {
    id: 'square',
    label: '1:1 社群方卡',
    resolutionLabel: '1080 × 1080',
    hint: '文章末尾 / 群聊名片',
    viewW: 360,
    viewH: 360,
    exportW: 1080,
    exportH: 1080,
    fileSuffix: '-card',
  },
  {
    id: 'pure',
    label: '纯净艺术码',
    resolutionLabel: '1024 × 1024',
    hint: 'PPT / 视频角标 / 印刷物料',
    viewW: 256,
    viewH: 256,
    exportW: 1024,
    exportH: 1024,
    fileSuffix: '-qr',
  },
];

export const ARTISTIC_QR_TEMPLATES = [
  {
    id: 'celadon',
    name: '青瓷花窗',
    tagline: '东方海棠花窗 · 归一主视觉',
    dotClass: 'bg-[#087F8C]',
    chipActiveClass: 'border-[#087F8C] bg-[#087F8C]/10 text-[#087F8C]',
    qrBg: '#F8FEFF',
    bgStops: ['#E4F6F8', '#FAFDFE', '#DCF0F4'],
    border: '#B4DCE2',
    ink: '#102A32',
    sub: '#4B6A73',
    acc: '#087F8C',
    soft: '#DFF5F7',
    gold: '#0D9488',
  },
  {
    id: 'bauhaus',
    name: '流金包豪斯',
    tagline: '现代几何版画 · 私域尊享名片',
    dotClass: 'bg-[#B45309]',
    chipActiveClass: 'border-[#B45309] bg-[#FEF3C7]/70 text-[#92400E]',
    qrBg: '#FFFDF9',
    bgStops: ['#FAF3E3', '#FFFDF9', '#F5E6C8'],
    border: '#E5CFA3',
    ink: '#1C1917',
    sub: '#6B5E4C',
    acc: '#B45309',
    soft: '#FEF3C7',
    gold: '#B45309',
  },
  {
    id: 'voxel',
    name: '立体键帽',
    tagline: '2.5D 体素机械键帽 · 桌搭触感',
    dotClass: 'bg-[#1D3557]',
    chipActiveClass: 'border-[#1D3557] bg-[#E2ECF7] text-[#1D3557]',
    qrBg: '#FFFFFF',
    bgStops: ['#E9EFF6', '#F9FBFE', '#E1ECF4'],
    border: '#C4D3E3',
    ink: '#0F1E32',
    sub: '#4A5F75',
    acc: '#087F8C',
    soft: '#E2F3F6',
    gold: '#087F8C',
  },
  {
    id: 'pcb',
    name: '硅基母版',
    tagline: '芯片引脚与母板总线 · 极客之选',
    dotClass: 'bg-[#0F766E]',
    chipActiveClass: 'border-[#0F766E] bg-[#CCFBF1]/60 text-[#0F766E]',
    qrBg: '#FFFFFF',
    bgStops: ['#E8F1F8', '#F9FBFE', '#E0F1F4'],
    border: '#BFD3E0',
    ink: '#14222E',
    sub: '#4A6070',
    acc: '#087F8C',
    soft: '#E3F5F7',
    gold: '#B45309',
  },
  {
    id: 'orbital',
    name: '星轨星盘',
    tagline: '极坐标同心黑胶音轨 · 星图罗盘',
    dotClass: 'bg-[#0284C7]',
    chipActiveClass: 'border-[#0284C7] bg-[#E0F2FE] text-[#0369A1]',
    qrBg: '#FFFFFF',
    bgStops: ['#E8F4FA', '#FAFDFE', '#FBF3E4'],
    border: '#C2DCE8',
    ink: '#112236',
    sub: '#4B6375',
    acc: '#087F8C',
    soft: '#E0F2FE',
    gold: '#C27803',
  },
  {
    id: 'sakura',
    name: '繁花星语',
    tagline: '四瓣樱花与星芒爱心 · 创作者款',
    dotClass: 'bg-[#BE185D]',
    chipActiveClass: 'border-[#BE185D] bg-[#FCE7F3] text-[#BE185D]',
    qrBg: '#FFFBFD',
    bgStops: ['#FDF2F7', '#FFFBFD', '#FCE7F2'],
    border: '#F3C0D6',
    ink: '#23192D',
    sub: '#6B4C5E',
    acc: '#BE185D',
    soft: '#FCE7F3',
    gold: '#E11D48',
  },
];

export function getArtisticTemplateById(id) {
  return ARTISTIC_QR_TEMPLATES.find((t) => t.id === id) || ARTISTIC_QR_TEMPLATES[0];
}

export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function clampPosterText(value, maxChars) {
  const chars = Array.from(String(value ?? '').trim());
  if (chars.length <= maxChars) return chars.join('');
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

export function resolvePosterCopy(targetApp) {
  if (!targetApp) {
    return {
      badge: '官方伙伴邀请',
      headline: '一个账号，畅享归一全生态 AI',
      subtitle: '统一身份认证 · 共享钱包 · 多端产品无缝互通',
    };
  }
  const rawName = String(targetApp.name || '').trim();
  const lower = rawName.toLowerCase();
  const badge = clampPosterText(rawName || '专属邀请', 12);

  if (lower.includes('superwagie')) {
    return {
      badge,
      headline: 'SuperWagie 全栈智能体工作台',
      subtitle: '原生集成前沿大模型 · 扫码注册开箱即用',
    };
  }
  if (lower.includes('agentwiki')) {
    return {
      badge,
      headline: 'AgentWiki 活体团队知识库',
      subtitle: '代码与文档双向同步 · AI 驱动知识沉淀',
    };
  }
  if (lower.includes('router') || rawName.includes('万流')) {
    return {
      badge,
      headline: clampPosterText(`${rawName} 统一模型网关`, 18),
      subtitle: '多路由高可用负载均衡 · 扫码注册即刻接入',
    };
  }

  const headline = Array.from(rawName).length <= 12
    ? `${rawName} 专属注册邀请`
    : clampPosterText(rawName, 17);
  const rawDesc = String(targetApp.description || '').replace(/\s+/g, ' ').trim();
  const subtitle = rawDesc
    ? clampPosterText(rawDesc, 24)
    : '扫码首次注册自动绑定专属权益 · 全生态互通';

  return { badge, headline, subtitle };
}

// --- SVG Path Geometry Primitives ---

function roundedRectD(x, y, w, h, tl, tr, br, bl) {
  return [
    `M${(x + tl).toFixed(2)},${y.toFixed(2)}`,
    `H${(x + w - tr).toFixed(2)}`,
    tr > 0 ? `A${tr},${tr} 0 0 1 ${(x + w).toFixed(2)},${(y + tr).toFixed(2)}` : '',
    `V${(y + h - br).toFixed(2)}`,
    br > 0 ? `A${br},${br} 0 0 1 ${(x + w - br).toFixed(2)},${(y + h).toFixed(2)}` : '',
    `H${(x + bl).toFixed(2)}`,
    bl > 0 ? `A${bl},${bl} 0 0 1 ${x.toFixed(2)},${(y + h - bl).toFixed(2)}` : '',
    `V${(y + tl).toFixed(2)}`,
    tl > 0 ? `A${tl},${tl} 0 0 1 ${(x + tl).toFixed(2)},${y.toFixed(2)}` : '',
    'Z',
  ].join('');
}

function sparklePath(cx, cy, r = 0.58, c = 0.16) {
  return `M${cx.toFixed(2)},${(cy - r).toFixed(2)} Q${(cx + c).toFixed(2)},${(cy - c).toFixed(2)} ${(cx + r).toFixed(2)},${cy.toFixed(2)} Q${(cx + c).toFixed(2)},${(cy + c).toFixed(2)} ${cx.toFixed(2)},${(cy + r).toFixed(2)} Q${(cx - c).toFixed(2)},${(cy + c).toFixed(2)} ${(cx - r).toFixed(2)},${cy.toFixed(2)} Q${(cx - c).toFixed(2)},${(cy - c).toFixed(2)} ${cx.toFixed(2)},${(cy - r).toFixed(2)} Z`;
}

function diamondPath(cx, cy, r) {
  return `M${cx.toFixed(2)},${(cy - r).toFixed(2)} L${(cx + r).toFixed(2)},${cy.toFixed(2)} L${cx.toFixed(2)},${(cy + r).toFixed(2)} L${(cx - r).toFixed(2)},${cy.toFixed(2)} Z`;
}

function octPath(x, y, s, c) {
  return `M${(x + c).toFixed(2)},${y.toFixed(2)} H${(x + s - c).toFixed(2)} L${(x + s).toFixed(2)},${(y + c).toFixed(2)} V${(y + s - c).toFixed(2)} L${(x + s - c).toFixed(2)},${(y + s).toFixed(2)} H${(x + c).toFixed(2)} L${x.toFixed(2)},${(y + s - c).toFixed(2)} V${(y + c).toFixed(2)} Z`;
}

function heartPath(cx, cy, s = 0.46) {
  const sy = cy - s * 0.14;
  const topY = sy - s * 0.28;
  const botY = sy + s * 0.96;
  return `M${cx.toFixed(2)},${botY.toFixed(2)} C${(cx - s * 1.18).toFixed(2)},${(sy + s * 0.28).toFixed(2)} ${(cx - s * 1.08).toFixed(2)},${(sy - s * 0.92).toFixed(2)} ${cx.toFixed(2)},${topY.toFixed(2)} C${(cx + s * 1.08).toFixed(2)},${(sy - s * 0.92).toFixed(2)} ${(cx + s * 1.18).toFixed(2)},${(sy + s * 0.28).toFixed(2)} ${cx.toFixed(2)},${botY.toFixed(2)} Z`;
}

// --- Matrix Layout & Zone Analyzer ---

export function analyzeQrLayout(value, { hasAvatar = false, margin = 2.1 } = {}) {
  const safeText = String(value || 'https://unihub.cn');
  const qr = QrCode.encodeText(safeText, QrCode.Ecc.HIGH);
  const N = qr.size;
  const V = N + margin * 2;

  let avatarGeom = null;
  if (hasAvatar) {
    let med = Math.max(7, Math.round(N * 0.21));
    if (med % 2 === 0) med += 1;
    const start = (N - med) / 2;
    const end = start + med - 1;
    const padX = start + 0.38;
    const padSize = med - 0.76;
    const ringX = start + 0.62;
    const ringSize = med - 1.24;
    const imgX = start + 0.86;
    const imgSize = med - 1.72;
    avatarGeom = {
      med,
      start,
      end,
      padX,
      padSize,
      padRx: +(padSize * 0.29).toFixed(2),
      ringX,
      ringSize,
      ringRx: +(ringSize * 0.28).toFixed(2),
      imgX,
      imgSize,
      imgRx: +(imgSize * 0.26).toFixed(2),
      normX: (imgX + margin) / V,
      normY: (imgX + margin) / V,
      normSize: imgSize / V,
      normRx: imgSize * 0.26 / V,
    };
  }

  const rawAlign = qr.getAlignmentPatternPositions();
  const alignCenters = [];
  for (const ay of rawAlign) {
    for (const ax of rawAlign) {
      const overlapsFinder =
        (ax === 6 && ay === 6)
        || (ax === N - 7 && ay === 6)
        || (ax === 6 && ay === N - 7);
      if (overlapsFinder) continue;
      if (avatarGeom) {
        const overlapsAvatar = !(
          ax + 2 < avatarGeom.start
          || ax - 2 > avatarGeom.end
          || ay + 2 < avatarGeom.start
          || ay - 2 > avatarGeom.end
        );
        if (overlapsAvatar) continue;
      }
      alignCenters.push({ ax, ay, ox: ax - 2, oy: ay - 2 });
    }
  }

  const isFinderZone = (x, y) =>
    (x <= 7 && y <= 7) || (x >= N - 8 && y <= 7) || (x <= 7 && y >= N - 8);
  const isAvatarZone = (x, y) =>
    Boolean(avatarGeom && x >= avatarGeom.start && x <= avatarGeom.end && y >= avatarGeom.start && y <= avatarGeom.end);
  const isAlignZone = (x, y) =>
    alignCenters.some((c) => Math.abs(x - c.ax) <= 2 && Math.abs(y - c.ay) <= 2);

  const hasData = (x, y) => {
    if (x < 0 || y < 0 || x >= N || y >= N) return false;
    if (isFinderZone(x, y) || isAlignZone(x, y) || isAvatarZone(x, y)) return false;
    return qr.getModule(x, y);
  };

  return { qr, N, margin, V, avatarGeom, alignCenters, hasData };
}

// --- 6 Artistic Shape Renderers (Pure SVG Presentation Attributes, Zero Inline CSS) ---

function renderBauhausShapes(layout, tpl) {
  const { N, alignCenters, hasData } = layout;
  const { ink, acc, qrBg } = tpl;
  const used = Array.from({ length: N }, () => Array(N).fill(false));
  const els = [];
  let k = 0;

  for (let y = 0; y < N - 1; y++) {
    for (let x = 0; x < N - 1; x++) {
      if (used[y][x] || used[y][x + 1] || used[y + 1][x] || used[y + 1][x + 1]) continue;
      if (hasData(x, y) && hasData(x + 1, y) && hasData(x, y + 1) && hasData(x + 1, y + 1)) {
        used[y][x] = used[y][x + 1] = used[y + 1][x] = used[y + 1][x + 1] = true;
        const v = k++ % 3;
        const f = v === 1 ? acc : ink;
        if (v === 0) {
          els.push(
            `<circle cx="${x + 0.52}" cy="${y + 0.52}" r="0.45" fill="${f}" />`
            + `<circle cx="${x + 1.48}" cy="${y + 0.52}" r="0.45" fill="${f}" />`
            + `<circle cx="${x + 0.52}" cy="${y + 1.48}" r="0.45" fill="${f}" />`
            + `<circle cx="${x + 1.48}" cy="${y + 1.48}" r="0.45" fill="${f}" />`
            + `<rect x="${x + 0.52}" y="${y + 0.52}" width="0.96" height="0.96" fill="${f}" />`
            + `<path d="${diamondPath(x + 1, y + 1, 0.25)}" fill="${qrBg}" />`,
          );
        } else if (v === 1) {
          els.push(
            `<path d="${roundedRectD(x + 0.08, y + 0.08, 1.84, 1.84, 0.92, 0.22, 0.92, 0.22)}" fill="${f}" />`
            + `<circle cx="${x + 1}" cy="${y + 1}" r="0.21" fill="${qrBg}" />`,
          );
        } else {
          els.push(
            `<path d="${roundedRectD(x + 0.08, y + 0.08, 1.84, 1.84, 0.92, 0.92, 0.22, 0.22)}" fill="${f}" />`
            + `<rect x="${x + 0.83}" y="${y + 0.83}" width="0.34" height="0.34" rx="0.08" fill="${qrBg}" />`,
          );
        }
      }
    }
  }

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!hasData(x, y) || used[y][x]) continue;
      if (x + 1 < N && hasData(x + 1, y) && !used[y][x + 1]) {
        used[y][x] = used[y][x + 1] = true;
        els.push(
          `<circle cx="${x + 0.5}" cy="${y + 0.5}" r="0.42" fill="${ink}" />`
          + `<circle cx="${x + 1.5}" cy="${y + 0.5}" r="0.42" fill="${ink}" />`
          + `<path d="M${x + 0.5},${y + 0.13} Q${x + 1.0},${y + 0.34} ${x + 1.5},${y + 0.13} L${x + 1.5},${y + 0.87} Q${x + 1.0},${y + 0.66} ${x + 0.5},${y + 0.87} Z" fill="${ink}" />`,
        );
      } else if (y + 1 < N && hasData(x, y + 1) && !used[y + 1][x]) {
        used[y][x] = used[y + 1][x] = true;
        els.push(
          `<circle cx="${x + 0.5}" cy="${y + 0.5}" r="0.42" fill="${ink}" />`
          + `<circle cx="${x + 0.5}" cy="${y + 1.5}" r="0.42" fill="${ink}" />`
          + `<path d="M${x + 0.13},${y + 0.5} Q${x + 0.34},${y + 1.0} ${x + 0.13},${y + 1.5} L${x + 0.87},${y + 1.5} Q${x + 0.66},${y + 1.0} ${x + 0.87},${y + 0.5} Z" fill="${ink}" />`,
        );
      }
    }
  }

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!hasData(x, y) || used[y][x]) continue;
      const cx = x + 0.5;
      const cy = y + 0.5;
      const m = (x * 7 + y * 13) % 4;
      if (m === 0) {
        els.push(`<path d="${sparklePath(cx, cy, 0.58, 0.18)}" fill="${acc}" /><circle cx="${cx}" cy="${cy}" r="0.23" fill="${acc}" />`);
      } else if (m === 1) {
        els.push(`<path d="${diamondPath(cx, cy, 0.47)}" fill="${acc}" />`);
      } else if (m === 2) {
        els.push(`<path d="${diamondPath(cx, cy, 0.44)}" fill="${ink}" />`);
      } else {
        els.push(`<circle cx="${cx}" cy="${cy}" r="0.40" fill="${ink}" />`);
      }
    }
  }

  const eye = (ox, oy, corner) => {
    const r = corner === 'tl' ? [2.6, 0.55, 2.6, 0.55] : [0.55, 2.6, 0.55, 2.6];
    const ir = r.map((v) => Math.max(0.28, v * 0.68));
    return `<path d="${roundedRectD(ox, oy, 7, 7, ...r)} ${roundedRectD(ox + 1, oy + 1, 5, 5, ...ir)}" fill="${ink}" fill-rule="evenodd" /><path d="${diamondPath(ox + 3.5, oy + 3.5, 1.66)}" fill="${acc}" />`;
  };
  const aligns = alignCenters
    .map(({ ox, oy }) => `<path d="${roundedRectD(ox, oy, 5, 5, 1.85, 0.45, 1.85, 0.45)} ${roundedRectD(ox + 1, oy + 1, 3, 3, 1.15, 0.25, 1.15, 0.25)}" fill="${ink}" fill-rule="evenodd" /><path d="${diamondPath(ox + 2.5, oy + 2.5, 0.68)}" fill="${acc}" />`)
    .join('');

  return els.join('') + eye(0, 0, 'tl') + eye(N - 7, 0, 'tr') + eye(0, N - 7, 'bl') + aligns;
}

function renderCeladonShapes(layout, tpl) {
  const { N, alignCenters, hasData } = layout;
  const { ink, acc, qrBg } = tpl;
  const used = Array.from({ length: N }, () => Array(N).fill(false));
  const els = [];
  let k = 0;

  for (let y = 0; y < N - 1; y++) {
    for (let x = 0; x < N - 1; x++) {
      if (used[y][x] || used[y][x + 1] || used[y + 1][x] || used[y + 1][x + 1]) continue;
      if (hasData(x, y) && hasData(x + 1, y) && hasData(x, y + 1) && hasData(x + 1, y + 1)) {
        used[y][x] = used[y][x + 1] = used[y + 1][x] = used[y + 1][x + 1] = true;
        if (k++ % 2 === 0) {
          els.push(
            `<rect x="${x + 0.12}" y="${y + 0.36}" width="1.76" height="1.28" rx="0.64" fill="${acc}" />`
            + `<rect x="${x + 0.36}" y="${y + 0.12}" width="1.28" height="1.76" rx="0.64" fill="${acc}" />`
            + `<circle cx="${x + 0.52}" cy="${y + 0.52}" r="0.43" fill="${acc}" />`
            + `<circle cx="${x + 1.48}" cy="${y + 0.52}" r="0.43" fill="${acc}" />`
            + `<circle cx="${x + 0.52}" cy="${y + 1.48}" r="0.43" fill="${acc}" />`
            + `<circle cx="${x + 1.48}" cy="${y + 1.48}" r="0.43" fill="${acc}" />`
            + `<path d="${sparklePath(x + 1, y + 1, 0.36, 0.09)}" fill="${qrBg}" />`,
          );
        } else {
          els.push(
            `<path d="${octPath(x + 0.1, y + 0.1, 1.8, 0.52)}" fill="${ink}" />`
            + `<path d="${octPath(x + 0.78, y + 0.78, 0.44, 0.13)}" fill="${qrBg}" />`,
          );
        }
      }
    }
  }

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!hasData(x, y) || used[y][x]) continue;
      if (x + 1 < N && hasData(x + 1, y) && !used[y][x + 1]) {
        used[y][x] = used[y][x + 1] = true;
        els.push(
          `<rect x="${x + 0.1}" y="${y + 0.16}" width="1.8" height="0.68" rx="0.34" fill="${ink}" />`
          + `<line x1="${x + 1.0}" y1="${y + 0.14}" x2="${x + 1.0}" y2="${y + 0.32}" stroke="${qrBg}" stroke-width="0.12" stroke-linecap="round" />`
          + `<line x1="${x + 1.0}" y1="${y + 0.68}" x2="${x + 1.0}" y2="${y + 0.86}" stroke="${qrBg}" stroke-width="0.12" stroke-linecap="round" />`,
        );
      } else if (y + 1 < N && hasData(x, y + 1) && !used[y + 1][x]) {
        used[y][x] = used[y + 1][x] = true;
        els.push(
          `<rect x="${x + 0.16}" y="${y + 0.1}" width="0.68" height="1.8" rx="0.34" fill="${ink}" />`
          + `<line x1="${x + 0.14}" y1="${y + 1.0}" x2="${x + 0.32}" y2="${y + 1.0}" stroke="${qrBg}" stroke-width="0.12" stroke-linecap="round" />`
          + `<line x1="${x + 0.68}" y1="${y + 1.0}" x2="${x + 0.86}" y2="${y + 1.0}" stroke="${qrBg}" stroke-width="0.12" stroke-linecap="round" />`,
        );
      }
    }
  }

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!hasData(x, y) || used[y][x]) continue;
      const cx = x + 0.5;
      const cy = y + 0.5;
      const m = (x * 5 + y * 9) % 4;
      if (m === 0) {
        els.push(`<path d="${roundedRectD(x + 0.11, y + 0.11, 0.78, 0.78, 0.42, 0.1, 0.42, 0.1)}" fill="${acc}" />`);
      } else if (m === 1) {
        els.push(`<path d="${sparklePath(cx, cy, 0.56, 0.18)}" fill="${acc}" /><circle cx="${cx}" cy="${cy}" r="0.23" fill="${acc}" />`);
      } else {
        els.push(`<circle cx="${cx}" cy="${cy}" r="0.39" fill="${ink}" />`);
      }
    }
  }

  const eye = (ox, oy) =>
    `<path d="${octPath(ox, oy, 7, 1.85)} ${octPath(ox + 1, oy + 1, 5, 1.32)}" fill="${ink}" fill-rule="evenodd" />`
    + `<rect x="${ox + 2.05}" y="${oy + 2.55}" width="2.9" height="1.9" rx="0.95" fill="${acc}" />`
    + `<rect x="${ox + 2.55}" y="${oy + 2.05}" width="1.9" height="2.9" rx="0.95" fill="${acc}" />`;
  const aligns = alignCenters
    .map(({ ox, oy }) => `<path d="${octPath(ox, oy, 5, 1.35)} ${octPath(ox + 1, oy + 1, 3, 0.82)}" fill="${ink}" fill-rule="evenodd" /><circle cx="${ox + 2.5}" cy="${oy + 2.5}" r="0.64" fill="${acc}" />`)
    .join('');

  return els.join('') + eye(0, 0) + eye(N - 7, 0) + eye(0, N - 7) + aligns;
}

function renderVoxelShapes(layout) {
  const { N, alignCenters, hasData } = layout;
  const tc = '#1D3557';
  const rc = '#102138';
  const bc = '#081220';
  const at = '#087F8C';
  const ar = '#055A64';
  const d = 0.21;
  const s = 0.75;
  const off = 0.05;
  const els = [];

  const cube = (x, y, t, r, b, hi) => {
    const x0 = x + off;
    const y0 = y + off;
    const x1 = x0 + s;
    const y1 = y0 + s;
    return `<polygon points="${x1.toFixed(2)},${y0.toFixed(2)} ${(x1 + d).toFixed(2)},${(y0 + d).toFixed(2)} ${(x1 + d).toFixed(2)},${(y1 + d).toFixed(2)} ${x1.toFixed(2)},${y1.toFixed(2)}" fill="${r}" />`
      + `<polygon points="${x0.toFixed(2)},${y1.toFixed(2)} ${x1.toFixed(2)},${y1.toFixed(2)} ${(x1 + d).toFixed(2)},${(y1 + d).toFixed(2)} ${(x0 + d).toFixed(2)},${(y1 + d).toFixed(2)}" fill="${b}" />`
      + `<rect x="${x0.toFixed(2)}" y="${y0.toFixed(2)}" width="${s}" height="${s}" rx="0.09" fill="${t}" />`
      + `<line x1="${(x0 + 0.08).toFixed(2)}" y1="${(y0 + 0.09).toFixed(2)}" x2="${(x1 - 0.08).toFixed(2)}" y2="${(y0 + 0.09).toFixed(2)}" stroke="#FFFFFF" stroke-width="0.055" stroke-linecap="round" opacity="${hi ? '0.38' : '0.22'}" />`;
  };

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!hasData(x, y)) continue;
      const hi = (x * 5 + y * 11) % 7 === 0;
      els.push(cube(x, y, hi ? at : tc, hi ? ar : rc, bc, hi));
    }
  }

  const eye = (ox, oy) => {
    const p = [];
    for (let dy = 0; dy < 7; dy++) {
      for (let dx = 0; dx < 7; dx++) {
        if (dx === 0 || dx === 6 || dy === 0 || dy === 6) p.push(cube(ox + dx, oy + dy, tc, rc, bc, false));
        else if (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4) p.push(cube(ox + dx, oy + dy, at, ar, bc, true));
      }
    }
    return p.join('');
  };

  const aligns = alignCenters
    .map(({ ox, oy }) => {
      const al = [];
      for (let dy = 0; dy < 5; dy++) {
        for (let dx = 0; dx < 5; dx++) {
          const ctr = dx === 2 && dy === 2;
          if (dx === 0 || dx === 4 || dy === 0 || dy === 4 || ctr) {
            al.push(cube(ox + dx, oy + dy, ctr ? at : tc, ctr ? ar : rc, bc, ctr));
          }
        }
      }
      return al.join('');
    })
    .join('');

  return els.join('') + eye(0, 0) + eye(N - 7, 0) + eye(0, N - 7) + aligns;
}

function renderPcbShapes(layout, tpl) {
  const { N, alignCenters, hasData } = layout;
  const { ink, acc, gold, qrBg } = tpl;
  const isChip = Array.from({ length: N }, () => Array(N).fill(false));
  const chips = [];
  let k = 0;

  for (let y = 0; y < N - 1; y++) {
    for (let x = 0; x < N - 1; x++) {
      if (isChip[y][x] || isChip[y][x + 1] || isChip[y + 1][x] || isChip[y + 1][x + 1]) continue;
      if (hasData(x, y) && hasData(x + 1, y) && hasData(x, y + 1) && hasData(x + 1, y + 1)) {
        isChip[y][x] = isChip[y][x + 1] = isChip[y + 1][x] = isChip[y + 1][x + 1] = true;
        const f = k++ % 3 === 0 ? acc : ink;
        for (const o of [0.52, 1.48]) {
          chips.push(
            `<line x1="${x + o}" y1="${y + 0.02}" x2="${x + o}" y2="${y + 1.98}" stroke="${gold}" stroke-width="0.22" stroke-linecap="round" />`
            + `<line x1="${x + 0.02}" y1="${y + o}" x2="${x + 1.98}" y2="${y + o}" stroke="${gold}" stroke-width="0.22" stroke-linecap="round" />`,
          );
        }
        chips.push(
          `<rect x="${(x + 0.17).toFixed(2)}" y="${(y + 0.17).toFixed(2)}" width="1.66" height="1.66" rx="0.26" fill="${f}" />`
          + `<rect x="${(x + 0.77).toFixed(2)}" y="${(y + 0.77).toFixed(2)}" width="0.46" height="0.46" rx="0.09" fill="none" stroke="${qrBg}" stroke-width="0.13" />`,
        );
      }
    }
  }

  const deg = Array.from({ length: N }, () => Array(N).fill(0));
  const lines = [];
  const pads = [];

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!hasData(x, y)) continue;
      if (hasData(x + 1, y) && !(isChip[y][x] && isChip[y][x + 1])) {
        lines.push(`<line x1="${x + 0.5}" y1="${y + 0.5}" x2="${x + 1.5}" y2="${y + 0.5}" stroke="${ink}" stroke-width="0.52" stroke-linecap="round" />`);
        deg[y][x]++;
        deg[y][x + 1]++;
      }
      const cyc = hasData(x, y + 1) && hasData(x - 1, y) && hasData(x - 1, y + 1) && !isChip[y][x];
      if (hasData(x, y + 1) && !(isChip[y][x] && isChip[y + 1][x]) && !cyc) {
        lines.push(`<line x1="${x + 0.5}" y1="${y + 0.5}" x2="${x + 0.5}" y2="${y + 1.5}" stroke="${ink}" stroke-width="0.52" stroke-linecap="round" />`);
        deg[y][x]++;
        deg[y + 1][x]++;
      }
      if (hasData(x + 1, y + 1) && !hasData(x + 1, y) && !hasData(x, y + 1)) {
        lines.push(`<line x1="${x + 0.5}" y1="${y + 0.5}" x2="${x + 1.5}" y2="${y + 1.5}" stroke="${ink}" stroke-width="0.44" stroke-linecap="round" />`);
        deg[y][x]++;
        deg[y + 1][x + 1]++;
      } else if (hasData(x - 1, y + 1) && !hasData(x - 1, y) && !hasData(x, y + 1)) {
        lines.push(`<line x1="${x + 0.5}" y1="${y + 0.5}" x2="${x - 0.5}" y2="${y + 1.5}" stroke="${ink}" stroke-width="0.44" stroke-linecap="round" />`);
        deg[y][x]++;
        deg[y + 1][x - 1]++;
      }
    }
  }

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!hasData(x, y) || isChip[y][x]) continue;
      const cx = x + 0.5;
      const cy = y + 0.5;
      if (deg[y][x] === 0) {
        pads.push(`<circle cx="${cx}" cy="${cy}" r="0.42" fill="${(x + y) % 2 === 0 ? gold : acc}" /><circle cx="${cx}" cy="${cy}" r="0.24" fill="none" stroke="${qrBg}" stroke-width="0.09" />`);
      } else if (deg[y][x] === 1) {
        pads.push(`<circle cx="${cx}" cy="${cy}" r="0.41" fill="${ink}" /><circle cx="${cx}" cy="${cy}" r="0.23" fill="none" stroke="${qrBg}" stroke-width="0.09" />`);
      } else {
        pads.push(`<circle cx="${cx}" cy="${cy}" r="0.28" fill="${ink}" />`);
      }
    }
  }

  const eye = (ox, oy) =>
    `<path d="${octPath(ox, oy, 7, 1.45)} ${octPath(ox + 1, oy + 1, 5, 1.0)}" fill="${ink}" fill-rule="evenodd" />`
    + `<path d="${octPath(ox + 2, oy + 2, 3, 0.72)}" fill="${acc}" />`;
  const aligns = alignCenters
    .map(({ ox, oy }) => `<path d="${octPath(ox, oy, 5, 1.05)} ${octPath(ox + 1, oy + 1, 3, 0.62)}" fill="${ink}" fill-rule="evenodd" /><rect x="${(ox + 1.95).toFixed(2)}" y="${(oy + 1.95).toFixed(2)}" width="1.1" height="1.1" rx="0.24" fill="${gold}" />`)
    .join('');

  return lines.join('') + chips.join('') + pads.join('') + eye(0, 0) + eye(N - 7, 0) + eye(0, N - 7) + aligns;
}

function renderOrbitalShapes(layout, tpl) {
  const { N, alignCenters, hasData } = layout;
  const { ink, acc, gold } = tpl;
  const cx = N / 2;
  const cy = N / 2;
  const orbitRadii = [N * 0.19, N * 0.28, N * 0.37, N * 0.46];
  const guides = orbitRadii
    .map((r) => `<circle cx="${cx}" cy="${cy}" r="${r.toFixed(2)}" fill="none" stroke="${acc}" stroke-width="0.09" stroke-dasharray="0.45 0.75" opacity="0.26" />`)
    .join('');
  const els = [];

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!hasData(x, y)) continue;
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const r = Math.hypot(dx, dy);
      if (r < 1.1) {
        els.push(`<circle cx="${x + 0.5}" cy="${y + 0.5}" r="0.39" fill="${ink}" />`);
        continue;
      }
      const theta = Math.atan2(dy, dx);
      const tx = -Math.sin(theta);
      const ty = Math.cos(theta);
      const nxF = Math.round(x + tx);
      const nyF = Math.round(y + ty);
      const nxB = Math.round(x - tx);
      const nyB = Math.round(y - ty);
      const fwd = (nxF !== x || nyF !== y) && hasData(nxF, nyF) && Math.abs(Math.hypot(nxF + 0.5 - cx, nyF + 0.5 - cy) - r) < 0.28;
      const bwd = (nxB !== x || nyB !== y) && hasData(nxB, nyB) && Math.abs(Math.hypot(nxB + 0.5 - cx, nyB + 0.5 - cy) - r) < 0.28;

      if (!fwd && !bwd) {
        const m = (x * 11 + y * 7) % 5;
        if (m === 0) {
          els.push(`<path d="${sparklePath(x + 0.5, y + 0.5, 0.58, 0.17)}" fill="${gold}" /><circle cx="${x + 0.5}" cy="${y + 0.5}" r="0.23" fill="${gold}" />`);
        } else if (m === 1) {
          els.push(`<circle cx="${x + 0.5}" cy="${y + 0.5}" r="0.39" fill="${acc}" />`);
        } else {
          const dT = 0.27 / r;
          els.push(`<path d="M${(cx + r * Math.cos(theta - dT)).toFixed(2)},${(cy + r * Math.sin(theta - dT)).toFixed(2)} A${r.toFixed(2)},${r.toFixed(2)} 0 0 1 ${(cx + r * Math.cos(theta + dT)).toFixed(2)},${(cy + r * Math.sin(theta + dT)).toFixed(2)}" fill="none" stroke="${ink}" stroke-width="0.54" stroke-linecap="round" />`);
        }
      } else {
        const dTF = (fwd ? 0.5 : 0.25) / r;
        const dTB = (bwd ? 0.5 : 0.25) / r;
        const sc = Math.round(r) % 4 === 0 && fwd && bwd ? acc : ink;
        els.push(`<path d="M${(cx + r * Math.cos(theta - dTB)).toFixed(2)},${(cy + r * Math.sin(theta - dTB)).toFixed(2)} A${r.toFixed(2)},${r.toFixed(2)} 0 0 1 ${(cx + r * Math.cos(theta + dTF)).toFixed(2)},${(cy + r * Math.sin(theta + dTF)).toFixed(2)}" fill="none" stroke="${sc}" stroke-width="0.55" stroke-linecap="round" />`);
      }
    }
  }

  const eye = (ox, oy) =>
    `<circle cx="${ox + 3.5}" cy="${oy + 3.5}" r="3.02" fill="none" stroke="${ink}" stroke-width="0.96" />`
    + `<circle cx="${ox + 3.5}" cy="${oy + 3.5}" r="2.12" fill="none" stroke="${acc}" stroke-width="0.10" stroke-dasharray="0.5 0.5" opacity="0.55" />`
    + `<circle cx="${ox + 3.5}" cy="${oy + 3.5}" r="1.48" fill="${acc}" />`
    + `<circle cx="${ox + 5.64}" cy="${oy + 1.36}" r="0.40" fill="${gold}" />`;
  const aligns = alignCenters
    .map(({ ox, oy }) => `<circle cx="${ox + 2.5}" cy="${oy + 2.5}" r="2.0" fill="none" stroke="${ink}" stroke-width="0.92" /><circle cx="${ox + 2.5}" cy="${oy + 2.5}" r="0.64" fill="${gold}" />`)
    .join('');

  return guides + els.join('') + eye(0, 0) + eye(N - 7, 0) + eye(0, N - 7) + aligns;
}

function renderSakuraShapes(layout, tpl) {
  const { N, alignCenters, hasData } = layout;
  const { ink, acc, gold: soft, qrBg } = tpl;
  const used = Array.from({ length: N }, () => Array(N).fill(false));
  const els = [];
  let k = 0;

  for (let y = 0; y < N - 1; y++) {
    for (let x = 0; x < N - 1; x++) {
      if (used[y][x] || used[y][x + 1] || used[y + 1][x] || used[y + 1][x + 1]) continue;
      if (hasData(x, y) && hasData(x + 1, y) && hasData(x, y + 1) && hasData(x + 1, y + 1)) {
        used[y][x] = used[y][x + 1] = used[y + 1][x] = used[y + 1][x + 1] = true;
        const f = k++ % 2 === 0 ? acc : ink;
        els.push(
          `<path d="${roundedRectD(x + 0.1, y + 0.1, 0.88, 0.88, 0.48, 0.44, 0.08, 0.44)}" fill="${f}" />`
          + `<path d="${roundedRectD(x + 1.02, y + 0.1, 0.88, 0.88, 0.44, 0.48, 0.44, 0.08)}" fill="${f}" />`
          + `<path d="${roundedRectD(x + 0.1, y + 1.02, 0.88, 0.88, 0.44, 0.08, 0.44, 0.48)}" fill="${f}" />`
          + `<path d="${roundedRectD(x + 1.02, y + 1.02, 0.88, 0.88, 0.08, 0.44, 0.48, 0.44)}" fill="${f}" />`
          + `<circle cx="${x + 1}" cy="${y + 1}" r="0.18" fill="${qrBg}" />`,
        );
      }
    }
  }

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!hasData(x, y) || used[y][x]) continue;
      if (x + 1 < N && hasData(x + 1, y) && !used[y][x + 1]) {
        used[y][x] = used[y][x + 1] = true;
        els.push(
          `<path d="${roundedRectD(x + 0.09, y + 0.13, 0.86, 0.74, 0.42, 0.14, 0.42, 0.14)}" fill="${ink}" />`
          + `<path d="${roundedRectD(x + 1.05, y + 0.13, 0.86, 0.74, 0.14, 0.42, 0.14, 0.42)}" fill="${ink}" />`
          + `<circle cx="${x + 1.0}" cy="${y + 0.5}" r="0.16" fill="${ink}" />`,
        );
      } else if (y + 1 < N && hasData(x, y + 1) && !used[y + 1][x]) {
        used[y][x] = used[y + 1][x] = true;
        els.push(
          `<path d="${roundedRectD(x + 0.13, y + 0.09, 0.74, 0.86, 0.42, 0.14, 0.42, 0.14)}" fill="${ink}" />`
          + `<path d="${roundedRectD(x + 0.13, y + 1.05, 0.74, 0.86, 0.14, 0.42, 0.14, 0.42)}" fill="${ink}" />`
          + `<circle cx="${x + 0.5}" cy="${y + 1.0}" r="0.16" fill="${ink}" />`,
        );
      }
    }
  }

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!hasData(x, y) || used[y][x]) continue;
      const cx = x + 0.5;
      const cy = y + 0.5;
      const m = (x * 7 + y * 11) % 4;
      if (m === 0) {
        els.push(`<path d="${heartPath(cx, cy, 0.47)}" fill="${soft}" />`);
      } else if (m === 1) {
        els.push(`<path d="${sparklePath(cx, cy, 0.58, 0.18)}" fill="${acc}" /><circle cx="${cx}" cy="${cy}" r="0.23" fill="${acc}" />`);
      } else {
        els.push(`<circle cx="${cx}" cy="${cy}" r="0.39" fill="${ink}" />`);
      }
    }
  }

  const eye = (ox, oy, corner) => {
    const cx = ox + 3.5;
    const cy = oy + 3.5;
    const r = corner === 'tl' ? [2.8, 2.8, 0.65, 2.8] : corner === 'tr' ? [2.8, 2.8, 2.8, 0.65] : [2.8, 0.65, 2.8, 2.8];
    const ir = r.map((v) => Math.max(0.32, v * 0.68));
    return `<path d="${roundedRectD(ox, oy, 7, 7, ...r)} ${roundedRectD(ox + 1, oy + 1, 5, 5, ...ir)}" fill="${ink}" fill-rule="evenodd" />`
      + `<circle cx="${cx - 0.55}" cy="${cy - 0.55}" r="0.92" fill="${acc}" />`
      + `<circle cx="${cx + 0.55}" cy="${cy - 0.55}" r="0.92" fill="${acc}" />`
      + `<circle cx="${cx - 0.55}" cy="${cy + 0.55}" r="0.92" fill="${acc}" />`
      + `<circle cx="${cx + 0.55}" cy="${cy + 0.55}" r="0.92" fill="${acc}" />`
      + `<rect x="${cx - 0.85}" y="${cy - 0.85}" width="1.7" height="1.7" fill="${acc}" />`;
  };
  const aligns = alignCenters
    .map(({ ox, oy }) => `<circle cx="${ox + 2.5}" cy="${oy + 2.5}" r="2.0" fill="none" stroke="${ink}" stroke-width="0.92" /><circle cx="${ox + 2.5}" cy="${oy + 2.5}" r="0.65" fill="${acc}" />`)
    .join('');

  return els.join('') + eye(0, 0, 'tl') + eye(N - 7, 0, 'tr') + eye(0, N - 7, 'bl') + aligns;
}

export function buildArtisticQrShapesMarkup(layout, templateId) {
  const tpl = getArtisticTemplateById(templateId);
  switch (tpl.id) {
    case 'bauhaus':
      return renderBauhausShapes(layout, tpl);
    case 'voxel':
      return renderVoxelShapes(layout, tpl);
    case 'pcb':
      return renderPcbShapes(layout, tpl);
    case 'orbital':
      return renderOrbitalShapes(layout, tpl);
    case 'sakura':
      return renderSakuraShapes(layout, tpl);
    case 'celadon':
    default:
      return renderCeladonShapes(layout, tpl);
  }
}

export function buildMedallionFrameMarkup(layout, tpl, { avatarDataUrl = null, clipId = 'qr-av-clip', includeImageTag = true } = {}) {
  const g = layout.avatarGeom;
  if (!g) return '';
  const imageMarkup = includeImageTag && avatarDataUrl
    ? `<defs><clipPath id="${escapeXml(clipId)}"><rect x="${g.imgX}" y="${g.imgX}" width="${g.imgSize}" height="${g.imgSize}" rx="${g.imgRx}" /></clipPath></defs>`
      + `<image href="${escapeXml(avatarDataUrl)}" x="${g.imgX}" y="${g.imgX}" width="${g.imgSize}" height="${g.imgSize}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${escapeXml(clipId)})" />`
    : '';
  return `<rect x="${g.padX}" y="${g.padX}" width="${g.padSize}" height="${g.padSize}" rx="${g.padRx}" fill="${tpl.qrBg}" />`
    + `<rect x="${g.ringX}" y="${g.ringX}" width="${g.ringSize}" height="${g.ringSize}" rx="${g.ringRx}" fill="#FFFFFF" stroke="${tpl.acc}" stroke-width="0.34" />`
    + imageMarkup;
}

// --- Unified Pure Vector Poster / Card / Pure QR SVG Serializer ---

export function buildShareExportSvg({
  value,
  templateId = DEFAULT_QR_TEMPLATE_ID,
  formatId = 'poster',
  referralCode = '',
  targetApp = null,
  customSubtitle = '',
  inviterName = '',
  showInviter = true,
  avatarDataUrl = null,
  includeSvgAvatarTag = false,
  uid = 'exp',
}) {
  const tpl = getArtisticTemplateById(templateId);
  const fmt = POSTER_FORMATS.find((f) => f.id === formatId) || POSTER_FORMATS[0];
  const hasAvatar = Boolean(avatarDataUrl);
  const layout = analyzeQrLayout(value, { hasAvatar, margin: 2.1 });
  const { margin: M, V } = layout;
  const qrShapes = buildArtisticQrShapesMarkup(layout, tpl.id);
  const medallion = buildMedallionFrameMarkup(layout, tpl, {
    avatarDataUrl,
    clipId: `${uid}-av-clip`,
    includeImageTag: includeSvgAvatarTag,
  });

  if (fmt.id === 'pure') {
    const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-M} ${-M} ${V} ${V}" width="${fmt.exportW}" height="${fmt.exportH}">`
      + `<rect x="${-M}" y="${-M}" width="${V}" height="${V}" rx="2.2" fill="${tpl.qrBg}" />`
      + qrShapes
      + medallion
      + `</svg>`;

    const avatarDrawRect = hasAvatar && layout.avatarGeom
      ? {
          x: layout.avatarGeom.normX * fmt.exportW,
          y: layout.avatarGeom.normY * fmt.exportH,
          size: layout.avatarGeom.normSize * fmt.exportW,
          rx: layout.avatarGeom.normRx * fmt.exportW,
        }
      : null;

    return { svgMarkup, fmt, tpl, avatarDrawRect };
  }

  const copy = resolvePosterCopy(targetApp);
  const headline = escapeXml(copy.headline);
  const subtitleText = String(customSubtitle || '').trim()
    ? clampPosterText(customSubtitle, 26)
    : copy.subtitle;
  const subtitle = escapeXml(subtitleText);
  const badge = escapeXml(copy.badge);
  const safeCode = escapeXml(referralCode);
  const cleanInviter = showInviter ? clampPosterText(inviterName, 12) : '';
  const inviterInitial = escapeXml(Array.from(cleanInviter)[0] || 'U');
  const safeInviterLine = cleanInviter ? escapeXml(`来自 ${cleanInviter} 的专属邀请`) : '';

  const brandMark = `<g transform="translate(26, 23)">`
    + `<path d="M3,3 V11.2 A6.2,6.2 0 0 0 15.4,11.2 V3" fill="none" stroke="#087F8C" stroke-width="4.0" stroke-linecap="round" />`
    + `<circle cx="9.2" cy="8.0" r="2.9" fill="#29C79C" />`
    + `<text x="23" y="14.5" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="14" font-weight="800" fill="${tpl.ink}">UniHub</text>`
    + `<circle cx="77" cy="9.8" r="1.9" fill="#29C79C" />`
    + `<text x="83" y="14.5" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="13.5" font-weight="800" fill="${tpl.ink}">归一</text>`
    + `</g>`;

  if (fmt.id === 'square') {
    const W = 360;
    const H = 360;
    const scale = fmt.exportW / W;
    const qrBox = 198;
    const qrIn = 182;
    const qrBoxX = (W - qrBox) / 2;
    const qrBoxY = 56;
    const qrInX = (W - qrIn) / 2;
    const qrInY = qrBoxY + (qrBox - qrIn) / 2;

    const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${fmt.exportW}" height="${fmt.exportH}">`
      + `<defs><linearGradient id="${uid}-sqbg" x1="0%" y1="0%" x2="100%" y2="100%">`
      + `<stop offset="0%" stop-color="${tpl.bgStops[0]}" /><stop offset="55%" stop-color="${tpl.bgStops[1]}" /><stop offset="100%" stop-color="${tpl.bgStops[2]}" />`
      + `</linearGradient></defs>`
      + `<rect width="${W}" height="${H}" rx="22" fill="url(#${uid}-sqbg)" />`
      + `<rect x="12" y="12" width="336" height="336" rx="16" fill="none" stroke="${tpl.border}" stroke-width="1.15" />`
      + brandMark
      + `<g transform="translate(334, 23)">`
      + `<rect x="-92" y="0" width="92" height="21" rx="10.5" fill="${tpl.soft}" stroke="${tpl.border}" stroke-width="0.8" />`
      + `<text x="-46" y="14.2" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="10.2" font-weight="700" fill="${tpl.acc}">${badge}</text>`
      + `</g>`
      + `<rect x="${qrBoxX}" y="${qrBoxY}" width="${qrBox}" height="${qrBox}" rx="18" fill="${tpl.qrBg}" stroke="${tpl.border}" stroke-width="1.05" />`
      + `<svg x="${qrInX}" y="${qrInY}" width="${qrIn}" height="${qrIn}" viewBox="${-M} ${-M} ${V} ${V}">`
      + `<rect x="${-M}" y="${-M}" width="${V}" height="${V}" fill="${tpl.qrBg}" />`
      + qrShapes
      + medallion
      + `</svg>`
      + `<text x="180" y="278" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="14" font-weight="800" fill="${tpl.ink}">${headline}</text>`
      + `<text x="180" y="295" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="10.2" font-weight="500" fill="${tpl.sub}">${subtitle}</text>`
      + `<line x1="26" y1="308" x2="334" y2="308" stroke="${tpl.border}" stroke-width="1" stroke-dasharray="4 4" />`
      + `<text x="28" y="333" font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'PingFang SC', sans-serif" font-size="14.5" font-weight="800" fill="${tpl.ink}" letter-spacing="0.8">邀请码 ${safeCode}</text>`
      + `<rect x="216" y="316" width="116" height="22" rx="11" fill="${tpl.acc}" />`
      + `<text x="274" y="330.6" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="10.2" font-weight="700" fill="#FFFFFF">扫码注册自动绑定</text>`
      + `</svg>`;

    const avatarDrawRect = hasAvatar && layout.avatarGeom
      ? {
          x: (qrInX + layout.avatarGeom.normX * qrIn) * scale,
          y: (qrInY + layout.avatarGeom.normY * qrIn) * scale,
          size: layout.avatarGeom.normSize * qrIn * scale,
          rx: layout.avatarGeom.normRx * qrIn * scale,
        }
      : null;

    return { svgMarkup, fmt, tpl, avatarDrawRect };
  }

  // Default 3:4 Vertical Social Poster (360 x 480 -> 1080 x 1440)
  const W = 360;
  const H = 480;
  const scale = fmt.exportW / W;
  const qrBox = cleanInviter ? 232 : 242;
  const qrIn = qrBox - 18;
  const qrBoxX = (W - qrBox) / 2;
  const qrBoxY = cleanInviter ? 148 : 136;
  const qrInX = (W - qrIn) / 2;
  const qrInY = qrBoxY + 9;

  let decor = `<rect x="13" y="13" width="334" height="454" rx="18" fill="none" stroke="${tpl.border}" stroke-width="1.15" />`;
  if (tpl.id === 'bauhaus') {
    decor = `<path d="M360,0 L360,82 A82,82 0 0 1 278,0 Z" fill="${tpl.acc}" opacity="0.10" />`
      + `<path d="M0,480 L0,410 A70,70 0 0 1 70,480 Z" fill="${tpl.ink}" opacity="0.05" />`
      + decor;
  } else if (tpl.id === 'celadon' || tpl.id === 'orbital') {
    decor = `<circle cx="330" cy="40" r="88" fill="none" stroke="${tpl.acc}" stroke-width="0.7" stroke-dasharray="3 4" opacity="0.18" />`
      + decor
      + `<rect x="17" y="17" width="326" height="446" rx="15" fill="none" stroke="${tpl.border}" stroke-width="0.5" opacity="0.6" />`;
  } else if (tpl.id === 'pcb' || tpl.id === 'voxel') {
    decor = `<g stroke="${tpl.acc}" stroke-opacity="0.38" stroke-width="1.2" stroke-linecap="round">`
      + `<path d="M19,23 H27 M23,19 V27" /><path d="M333,23 H341 M337,19 V27" />`
      + `<path d="M19,457 H27 M23,453 V461" /><path d="M333,457 H341 M337,453 V461" /></g>`
      + decor;
  } else if (tpl.id === 'sakura') {
    decor = `<path d="${sparklePath(330, 56, 7, 2)}" fill="${tpl.acc}" opacity="0.18" />`
      + `<path d="${sparklePath(32, 386, 5.5, 1.6)}" fill="${tpl.acc}" opacity="0.16" />`
      + decor;
  }

  const inviterChipW = Math.max(138, Math.min(220, 74 + Array.from(cleanInviter).length * 10));
  const inviterHalf = inviterChipW / 2;

  const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${fmt.exportW}" height="${fmt.exportH}">`
    + `<defs>`
    + `<linearGradient id="${uid}-pbg" x1="0%" y1="0%" x2="100%" y2="100%">`
    + `<stop offset="0%" stop-color="${tpl.bgStops[0]}" /><stop offset="52%" stop-color="${tpl.bgStops[1]}" /><stop offset="100%" stop-color="${tpl.bgStops[2]}" />`
    + `</linearGradient>`
    + `<filter id="${uid}-qsh" x="-10%" y="-8%" width="120%" height="120%">`
    + `<feDropShadow dx="0" dy="5" stdDeviation="8" flood-color="${tpl.ink}" flood-opacity="0.07" />`
    + `</filter>`
    + `</defs>`
    + `<rect width="${W}" height="${H}" rx="24" fill="url(#${uid}-pbg)" />`
    + decor
    + brandMark
    + `<g transform="translate(334, 24)">`
    + `<rect x="-92" y="0" width="92" height="22" rx="11" fill="${tpl.soft}" stroke="${tpl.border}" stroke-width="0.8" />`
    + `<text x="-46" y="14.8" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="10.2" font-weight="700" fill="${tpl.acc}">${badge}</text>`
    + `</g>`
    + `<text x="180" y="80" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="18.5" font-weight="800" fill="${tpl.ink}" letter-spacing="-0.2">${headline}</text>`
    + `<text x="180" y="101" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="11.2" font-weight="500" fill="${tpl.sub}">${subtitle}</text>`
    + (cleanInviter
      ? `<g transform="translate(180, 114)">`
        + `<rect x="${-inviterHalf}" y="0" width="${inviterChipW}" height="20" rx="10" fill="#FFFFFF" fill-opacity="0.86" stroke="${tpl.border}" stroke-width="0.8" />`
        + `<circle cx="${-inviterHalf + 13}" cy="10" r="5.5" fill="${tpl.acc}" />`
        + `<text x="${-inviterHalf + 13}" y="13.2" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, sans-serif" font-size="8.5" font-weight="700" fill="#FFFFFF">${inviterInitial}</text>`
        + `<text x="7" y="13.6" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="10" font-weight="600" fill="${tpl.ink}">${safeInviterLine}</text>`
        + `</g>`
      : '')
    + `<g filter="url(#${uid}-qsh)">`
    + `<rect x="${qrBoxX}" y="${qrBoxY}" width="${qrBox}" height="${qrBox}" rx="22" fill="${tpl.qrBg}" stroke="${tpl.border}" stroke-width="1.1" />`
    + `</g>`
    + `<svg x="${qrInX}" y="${qrInY}" width="${qrIn}" height="${qrIn}" viewBox="${-M} ${-M} ${V} ${V}">`
    + `<rect x="${-M}" y="${-M}" width="${V}" height="${V}" fill="${tpl.qrBg}" />`
    + qrShapes
    + medallion
    + `</svg>`
    + `<line x1="28" y1="402" x2="332" y2="402" stroke="${tpl.border}" stroke-width="1.1" stroke-dasharray="4 4" />`
    + `<circle cx="13" cy="402" r="5.8" fill="${tpl.bgStops[1]}" stroke="${tpl.border}" stroke-width="1.1" />`
    + `<circle cx="347" cy="402" r="5.8" fill="${tpl.bgStops[1]}" stroke="${tpl.border}" stroke-width="1.1" />`
    + `<g transform="translate(30, 415)">`
    + `<text x="0" y="12" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="10" font-weight="600" fill="${tpl.sub}">专属邀请码</text>`
    + `<text x="0" y="34" font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Helvetica Neue', sans-serif" font-size="20" font-weight="800" fill="${tpl.ink}" letter-spacing="1.4">${safeCode}</text>`
    + `</g>`
    + `<g transform="translate(330, 416)">`
    + `<rect x="-132" y="2" width="132" height="22" rx="11" fill="${tpl.acc}" />`
    + `<text x="-66" y="16.8" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="10.5" font-weight="700" fill="#FFFFFF">微信 / 相机扫码即绑</text>`
    + `<text x="-66" y="37" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="9.5" font-weight="500" fill="${tpl.sub}">新客首次注册自动锁定权益</text>`
    + `</g>`
    + `</svg>`;

  const avatarDrawRect = hasAvatar && layout.avatarGeom
    ? {
        x: (qrInX + layout.avatarGeom.normX * qrIn) * scale,
        y: (qrInY + layout.avatarGeom.normY * qrIn) * scale,
        size: layout.avatarGeom.normSize * qrIn * scale,
        rx: layout.avatarGeom.normRx * qrIn * scale,
      }
    : null;

  return { svgMarkup, fmt, tpl, avatarDrawRect };
}
