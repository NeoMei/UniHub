import React, { useId, useMemo, useState } from 'react';
import { Check, Download, RotateCcw, Sparkles, X } from 'lucide-react';
import {
  ARTISTIC_QR_TEMPLATES,
  DEFAULT_QR_TEMPLATE_ID,
  POSTER_FORMATS,
  analyzeQrLayout,
  buildArtisticQrShapesMarkup,
  buildShareExportSvg,
  getArtisticTemplateById,
  resolvePosterCopy,
} from '../lib/artisticQr.js';
import { loadImageFromDataUrl } from './QrImageCropModal.jsx';

function clipRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
  ctx.clip();
}

export async function exportReferralSharePng({
  value,
  templateId = DEFAULT_QR_TEMPLATE_ID,
  formatId = 'poster',
  referralCode,
  targetApp = null,
  customSubtitle = '',
  inviterName = '',
  showInviter = true,
  avatarDataUrl = null,
}) {
  if (!referralCode || !value) return false;

  const { svgMarkup, fmt, avatarDrawRect, logoDrawRect, logoDataUrl } = buildShareExportSvg({
    value,
    templateId,
    formatId,
    referralCode,
    targetApp,
    customSubtitle,
    inviterName,
    showInviter,
    avatarDataUrl,
    includeSvgAvatarTag: false,
    includeSvgLogoTag: false,
    uid: 'export',
  });

  const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
  let baseImg;
  let logoImg = null;
  let avatarImg = null;
  try {
    baseImg = await loadImageFromDataUrl(svgDataUrl);
    if (logoDataUrl && logoDrawRect) {
      logoImg = await loadImageFromDataUrl(logoDataUrl);
    }
    if (avatarDataUrl && avatarDrawRect) {
      avatarImg = await loadImageFromDataUrl(avatarDataUrl);
    }
  } catch {
    return false;
  }

  const outCanvas = document.createElement('canvas');
  outCanvas.width = fmt.exportW;
  outCanvas.height = fmt.exportH;
  const ctx = outCanvas.getContext('2d');
  if (!ctx) return false;

  ctx.drawImage(baseImg, 0, 0, fmt.exportW, fmt.exportH);

  if (logoImg && logoDrawRect) {
    ctx.drawImage(logoImg, logoDrawRect.x, logoDrawRect.y, logoDrawRect.w, logoDrawRect.h);
  }

  if (avatarImg && avatarDrawRect) {
    ctx.save();
    clipRoundedRect(
      ctx,
      avatarDrawRect.x,
      avatarDrawRect.y,
      avatarDrawRect.size,
      avatarDrawRect.size,
      avatarDrawRect.rx,
    );
    ctx.drawImage(
      avatarImg,
      avatarDrawRect.x,
      avatarDrawRect.y,
      avatarDrawRect.size,
      avatarDrawRect.size,
    );
    ctx.restore();
  }

  const pngDataUrl = outCanvas.toDataURL('image/png');
  const appSuffix = targetApp ? `-${targetApp.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '')}` : '';
  const link = document.createElement('a');
  link.href = pngDataUrl;
  link.download = `unihub-partner-${referralCode}${appSuffix}${fmt.fileSuffix}.png`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  return true;
}

export function ArtisticQrCodeSvg({
  value,
  templateId = DEFAULT_QR_TEMPLATE_ID,
  size = 152,
  avatarDataUrl = null,
  ariaLabel = '专属推广注册二维码',
  className = '',
}) {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const clipId = `qr-medallion-${reactId}`;
  const tpl = getArtisticTemplateById(templateId);
  const hasAvatar = Boolean(avatarDataUrl);

  const { layout, shapesMarkup } = useMemo(() => {
    const nextLayout = analyzeQrLayout(value, { hasAvatar, margin: 2.1 });
    return {
      layout: nextLayout,
      shapesMarkup: buildArtisticQrShapesMarkup(nextLayout, tpl.id),
    };
  }, [value, hasAvatar, tpl.id]);

  const { margin: M, V, avatarGeom } = layout;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`${-M} ${-M} ${V} ${V}`}
      width={size}
      height={size}
      role="img"
      aria-label={ariaLabel}
      data-qr-template={tpl.id}
      className={className}
    >
      {hasAvatar && avatarGeom && (
        <defs>
          <clipPath id={clipId}>
            <rect
              x={avatarGeom.imgX}
              y={avatarGeom.imgX}
              width={avatarGeom.imgSize}
              height={avatarGeom.imgSize}
              rx={avatarGeom.imgRx}
            />
          </clipPath>
        </defs>
      )}
      <rect x={-M} y={-M} width={V} height={V} rx="2.3" fill={tpl.qrBg} />
      <g dangerouslySetInnerHTML={{ __html: shapesMarkup }} />
      {hasAvatar && avatarGeom && (
        <g>
          <rect
            x={avatarGeom.padX}
            y={avatarGeom.padX}
            width={avatarGeom.padSize}
            height={avatarGeom.padSize}
            rx={avatarGeom.padRx}
            fill={tpl.qrBg}
          />
          <rect
            x={avatarGeom.ringX}
            y={avatarGeom.ringX}
            width={avatarGeom.ringSize}
            height={avatarGeom.ringSize}
            rx={avatarGeom.ringRx}
            fill="#FFFFFF"
            stroke={tpl.acc}
            strokeWidth="0.34"
          />
          <image
            href={avatarDataUrl}
            x={avatarGeom.imgX}
            y={avatarGeom.imgX}
            width={avatarGeom.imgSize}
            height={avatarGeom.imgSize}
            preserveAspectRatio="xMidYMid slice"
            clipPath={`url(#${clipId})`}
          />
        </g>
      )}
    </svg>
  );
}

export function QrTemplateQuickPicker({ value, onChange }) {
  return (
    <div
      role="radiogroup"
      aria-label="二维码艺术风格模板"
      className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5"
    >
      {ARTISTIC_QR_TEMPLATES.map((tpl) => {
        const active = tpl.id === value;
        return (
          <button
            key={tpl.id}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={`二维码风格：${tpl.name}`}
            title={`${tpl.name}（${tpl.tagline}）`}
            onClick={() => onChange(tpl.id)}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold transition ${
              active
                ? tpl.chipActiveClass
                : 'border-[#DEE8EC] bg-white text-[#536D77] hover:border-[#B6CBD2] hover:text-[#142B35]'
            }`}
          >
            <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${tpl.dotClass}`} />
            <span>{tpl.name}</span>
          </button>
        );
      })}
    </div>
  );
}

export function ReferralPosterStudioModal({
  value,
  referralCode,
  targetApp = null,
  inviterName = '',
  avatarDataUrl = null,
  templateId,
  onSelectTemplate,
  onClose,
}) {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [formatId, setFormatId] = useState('poster');
  const [showInviter, setShowInviter] = useState(Boolean(inviterName));
  const [customSubtitle, setCustomSubtitle] = useState('');
  const [downloading, setDownloading] = useState(false);

  const defaultCopy = useMemo(() => resolvePosterCopy(targetApp), [targetApp]);
  const activeFormat = POSTER_FORMATS.find((f) => f.id === formatId) || POSTER_FORMATS[0];
  const activeTemplate = getArtisticTemplateById(templateId);

  const previewSvgMarkup = useMemo(() => {
    const { svgMarkup } = buildShareExportSvg({
      value,
      templateId: activeTemplate.id,
      formatId: activeFormat.id,
      referralCode,
      targetApp,
      customSubtitle,
      inviterName,
      showInviter,
      avatarDataUrl,
      includeSvgAvatarTag: true,
      uid: `studio-${reactId}`,
    });
    const previewW = activeFormat.id === 'pure' ? 256 : 270;
    const previewH = activeFormat.id === 'poster' ? 360 : activeFormat.id === 'square' ? 270 : 256;
    return svgMarkup
      .replace(`width="${activeFormat.exportW}"`, `width="${previewW}"`)
      .replace(`height="${activeFormat.exportH}"`, `height="${previewH}"`);
  }, [
    value,
    activeTemplate.id,
    activeFormat,
    referralCode,
    targetApp,
    customSubtitle,
    inviterName,
    showInviter,
    avatarDataUrl,
    reactId,
  ]);

  async function handleDownload() {
    setDownloading(true);
    try {
      await exportReferralSharePng({
        value,
        templateId: activeTemplate.id,
        formatId: activeFormat.id,
        referralCode,
        targetApp,
        customSubtitle,
        inviterName,
        showInviter,
        avatarDataUrl,
      });
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="referral-poster-studio-title"
      className="fixed inset-0 z-40 flex items-center justify-center bg-[#142B35]/60 p-4"
    >
      <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-[#DEE8EC] bg-white p-5 shadow-xl sm:p-6">
        <div className="mb-4 flex items-start justify-between gap-3 border-b border-[#DEE8EC] pb-3.5">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#087F8C]">
              <Sparkles className="h-3.5 w-3.5" />
              <span>高转化传播物料生成</span>
            </div>
            <h2 id="referral-poster-studio-title" className="mt-0.5 text-base font-bold text-[#142B35]">
              定制与下载推广名片海报
            </h2>
            <p className="mt-0.5 text-xs text-[#536D77]">
              当前推广目标：<strong>{targetApp ? targetApp.name : '归一（UniHub）全生态通用'}</strong> · H 级高容错矢量艺术码确保微信长按与手机相机秒扫
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭推广海报定制弹窗"
            className="rounded-lg p-1.5 text-[#536D77] transition hover:bg-[#F3F8FA] hover:text-[#142B35]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-6 md:grid-cols-[296px_1fr]">
          {/* Live Poster / Card Preview Stage */}
          <div className="flex flex-col items-center justify-center rounded-2xl border border-[#DEE8EC] bg-[#F3F8FA] p-4">
            <div
              data-testid="poster-studio-preview"
              className="flex items-center justify-center overflow-hidden rounded-2xl shadow-md"
              dangerouslySetInnerHTML={{ __html: previewSvgMarkup }}
            />
            <span className="mt-3 text-[11px] font-medium text-[#536D77]">
              导出分辨率：{activeFormat.resolutionLabel} PNG（3x 超清采样）
            </span>
          </div>

          {/* Controls */}
          <div className="flex flex-col justify-between space-y-4">
            <div className="space-y-4">
              {/* 1. Artistic Shape Templates */}
              <div>
                <span className="block text-xs font-semibold text-[#142B35]">
                  1. 选择艺术二维码与装帧风格
                </span>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {ARTISTIC_QR_TEMPLATES.map((tpl) => {
                    const active = tpl.id === activeTemplate.id;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => onSelectTemplate(tpl.id)}
                        className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition ${
                          active
                            ? 'border-[#087F8C] bg-[#087F8C]/5 ring-1 ring-[#087F8C]'
                            : 'border-[#DEE8EC] bg-white hover:border-[#B6CBD2]'
                        }`}
                      >
                        <span className="inline-flex w-full items-center justify-between gap-1.5 text-xs font-bold text-[#142B35]">
                          <span className="inline-flex items-center gap-1.5">
                            <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${tpl.dotClass}`} />
                            <span>{tpl.name}</span>
                          </span>
                          {active && <Check className="h-3.5 w-3.5 text-[#087F8C]" />}
                        </span>
                        <span className="mt-0.5 line-clamp-1 text-[11px] text-[#536D77]">
                          {tpl.tagline}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. Export Aspect Ratio */}
              <div>
                <span className="block text-xs font-semibold text-[#142B35]">
                  2. 选择传播画幅规格
                </span>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {POSTER_FORMATS.map((fmt) => {
                    const active = fmt.id === activeFormat.id;
                    return (
                      <button
                        key={fmt.id}
                        type="button"
                        onClick={() => setFormatId(fmt.id)}
                        className={`rounded-xl border px-2.5 py-2 text-left transition ${
                          active
                            ? 'border-[#087F8C] bg-[#087F8C]/5 ring-1 ring-[#087F8C]'
                            : 'border-[#DEE8EC] bg-white hover:border-[#B6CBD2]'
                        }`}
                      >
                        <div className="text-xs font-bold text-[#142B35]">{fmt.label}</div>
                        <div className="mt-0.5 text-[11px] text-[#536D77]">{fmt.hint}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 3. Poster Copy & Inviter Signature */}
              {activeFormat.id !== 'pure' && (
                <div className="space-y-3 rounded-xl border border-[#DEE8EC] bg-[#F6FAFB] p-3.5">
                  {inviterName && (
                    <label className="flex cursor-pointer items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-semibold text-[#142B35]">
                          展示邀请人署名（来自 {inviterName} 的专属邀请）
                        </div>
                        <div className="text-[11px] text-[#536D77]">
                          熟人朋友圈与私域群开启更具信任感；公域投放可关闭
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={showInviter}
                        onChange={(e) => setShowInviter(e.target.checked)}
                        className="h-4 w-4 rounded border-[#B6CBD2] accent-[#087F8C]"
                      />
                    </label>
                  )}

                  {activeFormat.id === 'poster' && !inviterName && (
                    <p className="text-[11px] text-[#536D77]">
                      在「个人资料」设置显示昵称后，海报可开启个人署名背书。
                    </p>
                  )}

                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="poster-custom-subtitle" className="text-xs font-semibold text-[#142B35]">
                        海报推荐语（最多 26 字）
                      </label>
                      {customSubtitle && (
                        <button
                          type="button"
                          onClick={() => setCustomSubtitle('')}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#087F8C] hover:underline"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>恢复默认</span>
                        </button>
                      )}
                    </div>
                    <input
                      id="poster-custom-subtitle"
                      type="text"
                      maxLength={26}
                      value={customSubtitle}
                      onChange={(e) => setCustomSubtitle(e.target.value)}
                      placeholder={defaultCopy.subtitle}
                      className="mt-1.5 w-full rounded-lg border border-[#DEE8EC] bg-white px-3 py-1.5 text-xs text-[#142B35] focus:border-[#087F8C] focus:outline-none"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[#DEE8EC] pt-4">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-[#DEE8EC] bg-white px-4 py-2 text-xs font-semibold text-[#142B35] transition hover:border-[#B6CBD2]"
              >
                关闭
              </button>
              <button
                type="button"
                disabled={downloading}
                onClick={handleDownload}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#087F8C] px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-[#066973] disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                <span>
                  {downloading
                    ? '正在生成超清图...'
                    : `下载${activeFormat.label}（${activeFormat.resolutionLabel}）`}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
