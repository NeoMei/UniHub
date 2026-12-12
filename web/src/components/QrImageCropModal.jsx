import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Crop,
  Hand,
  Maximize2,
  RotateCcw,
  RotateCw,
  Square,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

const STAGE_W = 780;
const STAGE_H = 560;
const STAGE_PAD = 28;
const DEFAULT_CENTER_BOX_SIDE = 410; // 410x410 = 168,100 sq px (> 38.4% of 780x560 stage area, strictly > 1/3)
const STAGE_BOX_MARGIN = 14;
const MIN_STAGE_BOX_SIZE = 44;
const MIN_VISIBLE_CANVAS_PX = 80;
const PREVIEW_SIZE = 220;
const CORNER_HIT_RADIUS = 22;
const EDGE_HIT_BAND = 14;
const MIN_ZOOM = 1;
const MAX_ZOOM = 6;
const MAX_EXPORT_DIMENSION = 1200;
const TARGET_COMPRESSED_QR_BYTES = 850 * 1024;

const CURSOR_CLASS_BY_MODE = {
  move: 'cursor-move',
  pan: 'cursor-grab',
  panning: 'cursor-grabbing',
  nw: 'cursor-nwse-resize',
  se: 'cursor-nwse-resize',
  ne: 'cursor-nesw-resize',
  sw: 'cursor-nesw-resize',
  n: 'cursor-ns-resize',
  s: 'cursor-ns-resize',
  e: 'cursor-ew-resize',
  w: 'cursor-ew-resize',
};

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

export function parseDataUrlBytes(dataUrl) {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return { base64: '', byteLength: 0 };
  const base64 = dataUrl.slice(comma + 1);
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return {
    base64,
    byteLength: Math.floor((base64.length * 3) / 4) - padding,
  };
}

export function loadImageFromDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => {
      const err = new Error('invalid_qr_image');
      err.code = 'invalid_qr_image';
      reject(err);
    };
    img.src = dataUrl;
  });
}

export function computeSmartDefaultCrop(imgW, imgH) {
  if (!imgW || !imgH) return { x: 0, y: 0, w: 1, h: 1 };
  // Tall phone screenshot (e.g. WeChat / Alipay 9:19.5 collection QR page):
  // pre-frame the centered QR card area so status bar & bottom bar are excluded by default.
  if (imgH > imgW * 1.3) {
    const side = Math.max(1, Math.round(imgW * 0.78));
    const x = Math.round((imgW - side) / 2);
    const y = clamp(Math.round(imgH * 0.47 - side / 2), 0, Math.max(0, imgH - side));
    return { x, y, w: side, h: Math.min(side, imgH) };
  }
  // Wide desktop screenshot: pre-frame centered square
  if (imgW > imgH * 1.3) {
    const side = Math.max(1, Math.round(imgH * 0.82));
    const x = clamp(Math.round((imgW - side) / 2), 0, Math.max(0, imgW - side));
    const y = Math.round((imgH - side) / 2);
    return { x, y, w: Math.min(side, imgW), h: side };
  }
  // Already near-square saved QR code: select full image by default
  return { x: 0, y: 0, w: imgW, h: imgH };
}

function computeBaseScale(imgW, imgH) {
  const availW = STAGE_W - STAGE_PAD * 2;
  const availH = STAGE_H - STAGE_PAD * 2;
  return Math.min(availW / imgW, availH / imgH);
}

function computeStageMetrics(imgW, imgH, view) {
  const baseScale = computeBaseScale(imgW, imgH);
  const zoom = view?.zoom ?? 1;
  const panX = view?.panX ?? 0;
  const panY = view?.panY ?? 0;
  const scale = baseScale * zoom;
  const drawW = imgW * scale;
  const drawH = imgH * scale;
  const offsetX = (STAGE_W - drawW) / 2 + panX;
  const offsetY = (STAGE_H - drawH) / 2 + panY;
  return { baseScale, zoom, scale, drawW, drawH, offsetX, offsetY };
}

function computeInitialCropState(imgW, imgH) {
  const baseMetrics = computeStageMetrics(imgW, imgH, { zoom: 1, panX: 0, panY: 0 });
  const aspect = imgW / imgH;

  // Already near-square saved QR image: fitted image occupies ~45%~58% (>> 1/3) of stage area
  if (aspect >= 0.78 && aspect <= 1.28) {
    return {
      stageBox: {
        rx: baseMetrics.offsetX,
        ry: baseMetrics.offsetY,
        rw: baseMetrics.drawW,
        rh: baseMetrics.drawH,
      },
      view: { zoom: 1, panX: 0, panY: 0 },
    };
  }

  // Tall phone screenshot or wide desktop screenshot:
  // Frame a large 410x410 centered box (> 1/3 of reserved stage area) and pre-zoom the
  // base image so the QR card region fills that stationary selection box cleanly on open.
  const stageBox = {
    rx: (STAGE_W - DEFAULT_CENTER_BOX_SIDE) / 2,
    ry: (STAGE_H - DEFAULT_CENTER_BOX_SIDE) / 2,
    rw: DEFAULT_CENTER_BOX_SIDE,
    rh: DEFAULT_CENTER_BOX_SIDE,
  };
  const smart = computeSmartDefaultCrop(imgW, imgH);
  const smartBaseSide = Math.max(1, Math.min(smart.w, smart.h) * baseMetrics.baseScale);
  const initialZoom = clamp(DEFAULT_CENTER_BOX_SIDE / smartBaseSide, MIN_ZOOM, MAX_ZOOM);
  const anchorImgX = smart.x + smart.w / 2;
  const anchorImgY = smart.y + smart.h / 2;
  const view = zoomViewAroundImagePoint(
    imgW,
    imgH,
    initialZoom,
    anchorImgX,
    anchorImgY,
    stageBox.rx + stageBox.rw / 2,
    stageBox.ry + stageBox.rh / 2,
  );
  return { stageBox, view };
}

function clampView(nextZoom, rawPanX, rawPanY, imgW, imgH) {
  const zoom = clamp(Number(nextZoom) || 1, MIN_ZOOM, MAX_ZOOM);
  const baseScale = computeBaseScale(imgW, imgH);
  const scale = baseScale * zoom;
  const drawW = imgW * scale;
  const drawH = imgH * scale;
  const centerOffsetX = (STAGE_W - drawW) / 2;
  const centerOffsetY = (STAGE_H - drawH) / 2;

  const minOffsetX = MIN_VISIBLE_CANVAS_PX - drawW;
  const maxOffsetX = STAGE_W - MIN_VISIBLE_CANVAS_PX;
  const minOffsetY = MIN_VISIBLE_CANVAS_PX - drawH;
  const maxOffsetY = STAGE_H - MIN_VISIBLE_CANVAS_PX;

  const clampedOffsetX = clamp(centerOffsetX + rawPanX, minOffsetX, maxOffsetX);
  const clampedOffsetY = clamp(centerOffsetY + rawPanY, minOffsetY, maxOffsetY);

  return {
    zoom: Math.round(zoom * 1000) / 1000,
    panX: clampedOffsetX - centerOffsetX,
    panY: clampedOffsetY - centerOffsetY,
  };
}

function zoomViewAroundImagePoint(imgW, imgH, nextZoomRaw, anchorImgX, anchorImgY, targetCanvasX, targetCanvasY) {
  const zoom = clamp(nextZoomRaw, MIN_ZOOM, MAX_ZOOM);
  const baseScale = computeBaseScale(imgW, imgH);
  const nextScale = baseScale * zoom;
  const nextDrawW = imgW * nextScale;
  const nextDrawH = imgH * nextScale;
  const desiredOffsetX = targetCanvasX - anchorImgX * nextScale;
  const desiredOffsetY = targetCanvasY - anchorImgY * nextScale;
  const rawPanX = desiredOffsetX - (STAGE_W - nextDrawW) / 2;
  const rawPanY = desiredOffsetY - (STAGE_H - nextDrawH) / 2;
  return clampView(zoom, rawPanX, rawPanY, imgW, imgH);
}

/**
 * Maps the stationary on-screen `stageBox` ({ rx, ry, rw, rh }) onto the
 * currently zoomed & panned base image to obtain exact source image pixels.
 */
function resolveImageCropFromStageBox(stageBox, metrics, imgW, imgH) {
  if (!stageBox || !metrics || !imgW || !imgH) {
    return { x: 0, y: 0, w: imgW || 1, h: imgH || 1 };
  }
  const imgLeft = metrics.offsetX;
  const imgTop = metrics.offsetY;
  const imgRight = metrics.offsetX + metrics.drawW;
  const imgBottom = metrics.offsetY + metrics.drawH;

  const interLeft = clamp(stageBox.rx, imgLeft, imgRight);
  const interRight = clamp(stageBox.rx + stageBox.rw, imgLeft, imgRight);
  const interTop = clamp(stageBox.ry, imgTop, imgBottom);
  const interBottom = clamp(stageBox.ry + stageBox.rh, imgTop, imgBottom);

  if (interRight <= interLeft + 0.5 || interBottom <= interTop + 0.5) {
    // Fallback if image was panned completely away from box
    const cx = clamp((stageBox.rx + stageBox.rw / 2 - imgLeft) / metrics.scale, 0, imgW - 1);
    const cy = clamp((stageBox.ry + stageBox.rh / 2 - imgTop) / metrics.scale, 0, imgH - 1);
    return { x: Math.round(cx), y: Math.round(cy), w: 1, h: 1 };
  }

  const rawX = (interLeft - imgLeft) / metrics.scale;
  const rawY = (interTop - imgTop) / metrics.scale;
  const rawW = (interRight - interLeft) / metrics.scale;
  const rawH = (interBottom - interTop) / metrics.scale;

  const x = clamp(Math.round(rawX), 0, Math.max(0, imgW - 1));
  const y = clamp(Math.round(rawY), 0, Math.max(0, imgH - 1));
  const w = clamp(Math.round(rawW), 1, imgW - x);
  const h = clamp(Math.round(rawH), 1, imgH - y);
  return { x, y, w, h };
}

export function exportCroppedImagePayload(imgEl, cropRect, fileName = 'qrcode.png') {
  const srcW = imgEl.naturalWidth || imgEl.width;
  const srcH = imgEl.naturalHeight || imgEl.height;
  const sx = clamp(Math.round(cropRect.x), 0, Math.max(0, srcW - 1));
  const sy = clamp(Math.round(cropRect.y), 0, Math.max(0, srcH - 1));
  const sw = clamp(Math.round(cropRect.w), 1, srcW - sx);
  const sh = clamp(Math.round(cropRect.h), 1, srcH - sy);

  const scale = Math.min(1, MAX_EXPORT_DIMENSION / Math.max(sw, sh));
  const targetW = Math.max(1, Math.round(sw * scale));
  const targetH = Math.max(1, Math.round(sh * scale));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = targetW;
  outCanvas.height = targetH;
  const ctx = outCanvas.getContext('2d');
  if (!ctx) {
    const err = new Error('invalid_qr_image');
    err.code = 'invalid_qr_image';
    throw err;
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(imgEl, sx, sy, sw, sh, 0, 0, targetW, targetH);

  const pngUrl = outCanvas.toDataURL('image/png');
  const pngPayload = parseDataUrlBytes(pngUrl);
  if (pngPayload.byteLength > 0 && pngPayload.byteLength <= TARGET_COMPRESSED_QR_BYTES) {
    return {
      contentType: 'image/png',
      dataBase64: pngPayload.base64,
      previewUrl: pngUrl,
      fileName,
      cropWidth: sw,
      cropHeight: sh,
    };
  }

  for (const quality of [0.9, 0.82, 0.72]) {
    const jpegUrl = outCanvas.toDataURL('image/jpeg', quality);
    const jpegPayload = parseDataUrlBytes(jpegUrl);
    if (jpegPayload.byteLength > 0 && jpegPayload.byteLength <= TARGET_COMPRESSED_QR_BYTES) {
      return {
        contentType: 'image/jpeg',
        dataBase64: jpegPayload.base64,
        previewUrl: jpegUrl,
        fileName,
        cropWidth: sw,
        cropHeight: sh,
      };
    }
  }

  const err = new Error('qr_image_too_large');
  err.code = 'qr_image_too_large';
  throw err;
}

function detectStageBoxHitMode(cx, cy, stageBox, forcePanTool) {
  if (forcePanTool) return 'pan';
  const { rx, ry, rw, rh } = stageBox;

  const corners = [
    ['nw', rx, ry],
    ['ne', rx + rw, ry],
    ['sw', rx, ry + rh],
    ['se', rx + rw, ry + rh],
  ];
  for (const [mode, hx, hy] of corners) {
    if (Math.hypot(cx - hx, cy - hy) <= CORNER_HIT_RADIUS) {
      return mode;
    }
  }

  const midEdges = [
    ['n', rx + rw / 2, ry],
    ['s', rx + rw / 2, ry + rh],
    ['w', rx, ry + rh / 2],
    ['e', rx + rw, ry + rh / 2],
  ];
  for (const [mode, hx, hy] of midEdges) {
    if (Math.hypot(cx - hx, cy - hy) <= CORNER_HIT_RADIUS) {
      return mode;
    }
  }

  if (Math.abs(cy - ry) <= EDGE_HIT_BAND && cx >= rx - EDGE_HIT_BAND && cx <= rx + rw + EDGE_HIT_BAND) return 'n';
  if (Math.abs(cy - (ry + rh)) <= EDGE_HIT_BAND && cx >= rx - EDGE_HIT_BAND && cx <= rx + rw + EDGE_HIT_BAND) return 's';
  if (Math.abs(cx - rx) <= EDGE_HIT_BAND && cy >= ry - EDGE_HIT_BAND && cy <= ry + rh + EDGE_HIT_BAND) return 'w';
  if (Math.abs(cx - (rx + rw)) <= EDGE_HIT_BAND && cy >= ry - EDGE_HIT_BAND && cy <= ry + rh + EDGE_HIT_BAND) return 'e';

  if (cx > rx && cx < rx + rw && cy > ry && cy < ry + rh) {
    return 'move';
  }
  return 'pan';
}

function snapStageBoxToSquare(stageBox) {
  const minX = STAGE_BOX_MARGIN;
  const maxX = STAGE_W - STAGE_BOX_MARGIN;
  const minY = STAGE_BOX_MARGIN;
  const maxY = STAGE_H - STAGE_BOX_MARGIN;
  const maxPossible = Math.min(maxX - minX, maxY - minY);
  const side = clamp(Math.max(stageBox.rw, stageBox.rh), MIN_STAGE_BOX_SIZE, maxPossible);
  const cx = stageBox.rx + stageBox.rw / 2;
  const cy = stageBox.ry + stageBox.rh / 2;
  return {
    rx: clamp(cx - side / 2, minX, maxX - side),
    ry: clamp(cy - side / 2, minY, maxY - side),
    rw: side,
    rh: side,
  };
}

function computeNextStageBox(drag, cx, cy, aspectMode) {
  const minX = STAGE_BOX_MARGIN;
  const maxX = STAGE_W - STAGE_BOX_MARGIN;
  const minY = STAGE_BOX_MARGIN;
  const maxY = STAGE_H - STAGE_BOX_MARGIN;
  const { mode, startCx, startCy, startBox } = drag;
  const dx = cx - startCx;
  const dy = cy - startCy;

  if (mode === 'move') {
    return {
      rx: clamp(startBox.rx + dx, minX, Math.max(minX, maxX - startBox.rw)),
      ry: clamp(startBox.ry + dy, minY, Math.max(minY, maxY - startBox.rh)),
      rw: startBox.rw,
      rh: startBox.rh,
    };
  }

  let left = startBox.rx;
  let right = startBox.rx + startBox.rw;
  let top = startBox.ry;
  let bottom = startBox.ry + startBox.rh;

  if (aspectMode !== '1:1') {
    if (mode.includes('w')) left = clamp(startBox.rx + dx, minX, right - MIN_STAGE_BOX_SIZE);
    if (mode.includes('e')) right = clamp(startBox.rx + startBox.rw + dx, left + MIN_STAGE_BOX_SIZE, maxX);
    if (mode.includes('n')) top = clamp(startBox.ry + dy, minY, bottom - MIN_STAGE_BOX_SIZE);
    if (mode.includes('s')) bottom = clamp(startBox.ry + startBox.rh + dy, top + MIN_STAGE_BOX_SIZE, maxY);
    return {
      rx: left,
      ry: top,
      rw: Math.max(MIN_STAGE_BOX_SIZE, right - left),
      rh: Math.max(MIN_STAGE_BOX_SIZE, bottom - top),
    };
  }

  // 1:1 locked aspect resize in stage canvas coordinates
  if (mode === 'se' || mode === 'nw' || mode === 'ne' || mode === 'sw') {
    const anchorX = mode.includes('w') ? right : left;
    const anchorY = mode.includes('n') ? bottom : top;
    const dirX = mode.includes('w') ? -1 : 1;
    const dirY = mode.includes('n') ? -1 : 1;
    const maxW = dirX > 0 ? maxX - anchorX : anchorX - minX;
    const maxH = dirY > 0 ? maxY - anchorY : anchorY - minY;
    const targetW = dirX > 0 ? cx - anchorX : anchorX - cx;
    const targetH = dirY > 0 ? cy - anchorY : anchorY - cy;
    const maxBound = Math.max(MIN_STAGE_BOX_SIZE, Math.min(maxW, maxH));
    const side = clamp(Math.max(targetW, targetH), MIN_STAGE_BOX_SIZE, maxBound);
    return {
      rx: dirX > 0 ? anchorX : anchorX - side,
      ry: dirY > 0 ? anchorY : anchorY - side,
      rw: side,
      rh: side,
    };
  }

  if (mode === 'e' || mode === 'w') {
    const anchorX = mode === 'w' ? right : left;
    const centerY = (top + bottom) / 2;
    const dirX = mode === 'w' ? -1 : 1;
    const maxHoriz = dirX > 0 ? maxX - anchorX : anchorX - minX;
    const maxBound = Math.max(MIN_STAGE_BOX_SIZE, Math.min(maxHoriz, maxY - minY));
    const rawSide = dirX > 0 ? cx - anchorX : anchorX - cx;
    const side = clamp(rawSide, MIN_STAGE_BOX_SIZE, maxBound);
    return {
      rx: dirX > 0 ? anchorX : anchorX - side,
      ry: clamp(centerY - side / 2, minY, maxY - side),
      rw: side,
      rh: side,
    };
  }

  const anchorY = mode === 'n' ? bottom : top;
  const centerX = (left + right) / 2;
  const dirY = mode === 'n' ? -1 : 1;
  const maxVert = dirY > 0 ? maxY - anchorY : anchorY - minY;
  const maxBound = Math.max(MIN_STAGE_BOX_SIZE, Math.min(maxVert, maxX - minX));
  const rawSide = dirY > 0 ? cy - anchorY : anchorY - cy;
  const side = clamp(rawSide, MIN_STAGE_BOX_SIZE, maxBound);
  return {
    rx: clamp(centerX - side / 2, minX, maxX - side),
    ry: dirY > 0 ? anchorY : anchorY - side,
    rw: side,
    rh: side,
  };
}

function rotateImageQuarterTurn(imgEl, direction) {
  const srcW = imgEl.naturalWidth || imgEl.width;
  const srcH = imgEl.naturalHeight || imgEl.height;
  const canvas = document.createElement('canvas');
  canvas.width = srcH;
  canvas.height = srcW;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((direction * Math.PI) / 2);
  ctx.drawImage(imgEl, -srcW / 2, -srcH / 2);
  return canvas.toDataURL('image/png');
}

export function QrImageCropModal({
  sourceDataUrl,
  fileName = 'qrcode.png',
  initialCrop = null,
  defaultAspectMode = 'free',
  title = '裁剪收款二维码图片',
  subtitle = '滚轮或下方滑块可独立放大底图（选框尺寸保持不变），拖动暗区或切换「平移底图」将二维码移入选框。',
  previewTitle = '裁剪后扫码效果预览',
  confirmLabel = '确认裁剪并使用',
  onConfirm,
  onCancel,
}) {
  const stageCanvasRef = useRef(null);
  const previewCanvasRef = useRef(null);
  const dragRef = useRef(null);
  const latestStateRef = useRef(null);

  const [workDataUrl, setWorkDataUrl] = useState(sourceDataUrl);
  const [imgEl, setImgEl] = useState(null);
  const [stageBox, setStageBox] = useState(initialCrop?.stageBox ?? null);
  const [view, setView] = useState(initialCrop?.view ?? { zoom: 1, panX: 0, panY: 0 });
  const [aspectMode, setAspectMode] = useState(defaultAspectMode);
  const [panToolActive, setPanToolActive] = useState(false);
  const [spacePressed, setSpacePressed] = useState(false);
  const [hoverMode, setHoverMode] = useState('move');
  const [busy, setBusy] = useState(false);
  const [cropError, setCropError] = useState('');

  const forcePanTool = panToolActive || spacePressed;
  latestStateRef.current = { imgEl, stageBox, view };

  useEffect(() => {
    let cancelled = false;
    loadImageFromDataUrl(workDataUrl)
      .then((loaded) => {
        if (cancelled) return;
        const w = loaded.naturalWidth || loaded.width;
        const h = loaded.naturalHeight || loaded.height;
        setImgEl(loaded);
        if (
          initialCrop?.stageBox
          && initialCrop?.imgW === w
          && initialCrop?.imgH === h
          && workDataUrl === sourceDataUrl
        ) {
          setStageBox(initialCrop.stageBox);
          setView(initialCrop.view ?? { zoom: 1, panX: 0, panY: 0 });
        } else {
          const initial = computeInitialCropState(w, h);
          setView(initial.view);
          setStageBox(defaultAspectMode === '1:1' ? snapStageBoxToSquare(initial.stageBox) : initial.stageBox);
        }
      })
      .catch(() => {
        if (!cancelled) setCropError('图片加载失败，请重新选择图片。');
      });
    return () => {
      cancelled = true;
    };
  }, [workDataUrl]);

  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel?.();
        return;
      }
      if (e.code === 'Space' && e.target?.tagName !== 'INPUT' && e.target?.tagName !== 'BUTTON') {
        e.preventDefault();
        setSpacePressed(true);
      }
    }
    function onKeyUp(e) {
      if (e.code === 'Space') {
        setSpacePressed(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [onCancel]);

  // Wheel / trackpad pinch zoom: zooms ONLY the underlying base image; `stageBox` never changes!
  useEffect(() => {
    const canvas = stageCanvasRef.current;
    if (!canvas) return undefined;

    function handleWheel(e) {
      const state = latestStateRef.current;
      if (!state?.imgEl || !state?.stageBox) return;
      e.preventDefault();

      const imgW = state.imgEl.naturalWidth || state.imgEl.width;
      const imgH = state.imgEl.naturalHeight || state.imgEl.height;
      const rect = canvas.getBoundingClientRect();
      const cx = (e.clientX - rect.left) * (canvas.width / Math.max(1, rect.width));
      const cy = (e.clientY - rect.top) * (canvas.height / Math.max(1, rect.height));

      const metrics = computeStageMetrics(imgW, imgH, state.view);
      const anchorImgX = (cx - metrics.offsetX) / metrics.scale;
      const anchorImgY = (cy - metrics.offsetY) / metrics.scale;

      const sensitivity = e.ctrlKey ? 0.01 : 0.0024;
      const factor = Math.exp(-e.deltaY * sensitivity);
      const nextZoom = clamp(state.view.zoom * factor, MIN_ZOOM, MAX_ZOOM);

      setView(zoomViewAroundImagePoint(imgW, imgH, nextZoom, anchorImgX, anchorImgY, cx, cy));
    }

    canvas.addEventListener('wheel', handleWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', handleWheel);
  }, []);

  const imgW = imgEl ? (imgEl.naturalWidth || imgEl.width) : 0;
  const imgH = imgEl ? (imgEl.naturalHeight || imgEl.height) : 0;
  const currentMetrics = imgW && imgH ? computeStageMetrics(imgW, imgH, view) : null;
  const resolvedCrop = stageBox && currentMetrics
    ? resolveImageCropFromStageBox(stageBox, currentMetrics, imgW, imgH)
    : null;

  // Paint main interactive crop stage + live cropped preview canvas
  useEffect(() => {
    const canvas = stageCanvasRef.current;
    if (!canvas || !imgEl || !stageBox || !currentMetrics || !resolvedCrop) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, STAGE_W, STAGE_H);
    ctx.fillStyle = '#10222A';
    ctx.fillRect(0, 0, STAGE_W, STAGE_H);

    // 1. Draw zoomed & panned base image
    ctx.drawImage(imgEl, currentMetrics.offsetX, currentMetrics.offsetY, currentMetrics.drawW, currentMetrics.drawH);

    // 2. Darken everything on stage outside the stationary `stageBox`
    const { rx, ry, rw, rh } = stageBox;
    ctx.fillStyle = 'rgba(12, 26, 33, 0.64)';
    ctx.fillRect(0, 0, STAGE_W, Math.max(0, ry));
    ctx.fillRect(0, ry + rh, STAGE_W, Math.max(0, STAGE_H - (ry + rh)));
    ctx.fillRect(0, ry, Math.max(0, rx), rh);
    ctx.fillRect(rx + rw, ry, Math.max(0, STAGE_W - (rx + rw)), rh);

    // 3. Rule-of-thirds subtle guide grid inside `stageBox`
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(rx + rw / 3, ry);
    ctx.lineTo(rx + rw / 3, ry + rh);
    ctx.moveTo(rx + (rw * 2) / 3, ry);
    ctx.lineTo(rx + (rw * 2) / 3, ry + rh);
    ctx.moveTo(rx, ry + rh / 3);
    ctx.lineTo(rx + rw, ry + rh / 3);
    ctx.moveTo(rx, ry + (rh * 2) / 3);
    ctx.lineTo(rx + rw, ry + (rh * 2) / 3);
    ctx.stroke();

    // 4. Crisp dual crop border (stays fixed in screen size when base image zooms!)
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.strokeStyle = '#087F8C';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(rx - 1.5, ry - 1.5, rw + 3, rh + 3);

    // 5. 8 interactive drag handles (4 corners + 4 mid-edges)
    const handlePoints = [
      [rx, ry, true],
      [rx + rw, ry, true],
      [rx, ry + rh, true],
      [rx + rw, ry + rh, true],
      [rx + rw / 2, ry, false],
      [rx + rw / 2, ry + rh, false],
      [rx, ry + rh / 2, false],
      [rx + rw, ry + rh / 2, false],
    ];
    for (const [hx, hy, isCorner] of handlePoints) {
      const half = isCorner ? 7.5 : 6;
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#087F8C';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.rect(hx - half, hy - half, half * 2, half * 2);
      ctx.fill();
      ctx.stroke();
    }

    // 6. Paint live cropped preview from `resolvedCrop`
    const pCanvas = previewCanvasRef.current;
    if (pCanvas) {
      const pCtx = pCanvas.getContext('2d');
      if (pCtx) {
        pCtx.clearRect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
        pCtx.fillStyle = '#FFFFFF';
        pCtx.fillRect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
        const pad = 10;
        const maxBox = PREVIEW_SIZE - pad * 2;
        const pScale = Math.min(maxBox / Math.max(1, resolvedCrop.w), maxBox / Math.max(1, resolvedCrop.h));
        const pw = resolvedCrop.w * pScale;
        const ph = resolvedCrop.h * pScale;
        const px = (PREVIEW_SIZE - pw) / 2;
        const py = (PREVIEW_SIZE - ph) / 2;
        pCtx.drawImage(
          imgEl,
          resolvedCrop.x,
          resolvedCrop.y,
          resolvedCrop.w,
          resolvedCrop.h,
          px,
          py,
          pw,
          ph,
        );
      }
    }
  }, [imgEl, stageBox, view]);

  function pointerToCanvas(e) {
    const canvas = stageCanvasRef.current;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    return {
      cx: (e.clientX - rect.left) * scaleX,
      cy: (e.clientY - rect.top) * scaleY,
    };
  }

  function handlePointerDown(e) {
    if (!imgEl || !stageBox) return;
    e.preventDefault();
    const { cx, cy } = pointerToCanvas(e);
    const mode = detectStageBoxHitMode(cx, cy, stageBox, forcePanTool);

    if (mode === 'pan') {
      dragRef.current = {
        pointerId: e.pointerId,
        mode: 'pan',
        startCx: cx,
        startCy: cy,
        startView: { ...view },
      };
      setHoverMode('panning');
      stageCanvasRef.current?.setPointerCapture?.(e.pointerId);
      return;
    }

    dragRef.current = {
      pointerId: e.pointerId,
      mode,
      startCx: cx,
      startCy: cy,
      startBox: { ...stageBox },
    };
    setHoverMode(mode);
    stageCanvasRef.current?.setPointerCapture?.(e.pointerId);
  }

  function handlePointerMove(e) {
    if (!imgEl || !stageBox) return;
    const { cx, cy } = pointerToCanvas(e);

    if (!dragRef.current) {
      setHoverMode(detectStageBoxHitMode(cx, cy, stageBox, forcePanTool));
      return;
    }

    e.preventDefault();
    if (dragRef.current.mode === 'pan') {
      const dCx = cx - dragRef.current.startCx;
      const dCy = cy - dragRef.current.startCy;
      setView(
        clampView(
          dragRef.current.startView.zoom,
          dragRef.current.startView.panX + dCx,
          dragRef.current.startView.panY + dCy,
          imgW,
          imgH,
        ),
      );
      return;
    }

    setStageBox(computeNextStageBox(dragRef.current, cx, cy, aspectMode));
  }

  function handlePointerUp(e) {
    if (!dragRef.current) return;
    try {
      stageCanvasRef.current?.releasePointerCapture?.(dragRef.current.pointerId);
    } catch {
      // ignore if already released
    }
    dragRef.current = null;
    if (imgEl && stageBox) {
      const { cx, cy } = pointerToCanvas(e);
      setHoverMode(detectStageBoxHitMode(cx, cy, stageBox, forcePanTool));
    }
  }

  function applyControlZoom(nextZoomRaw) {
    if (!imgEl || !stageBox || !currentMetrics) return;
    const nextZoom = clamp(nextZoomRaw, MIN_ZOOM, MAX_ZOOM);

    // Zoom ONLY the underlying base image, anchored right at the center of the stationary `stageBox`!
    const boxCenterX = stageBox.rx + stageBox.rw / 2;
    const boxCenterY = stageBox.ry + stageBox.rh / 2;
    const anchorImgX = (boxCenterX - currentMetrics.offsetX) / currentMetrics.scale;
    const anchorImgY = (boxCenterY - currentMetrics.offsetY) / currentMetrics.scale;

    setView(zoomViewAroundImagePoint(imgW, imgH, nextZoom, anchorImgX, anchorImgY, boxCenterX, boxCenterY));
  }

  function handleResetZoom() {
    setView({ zoom: 1, panX: 0, panY: 0 });
    setPanToolActive(false);
  }

  function handleSwitchAspect(nextMode) {
    setAspectMode(nextMode);
    if (nextMode === '1:1' && stageBox) {
      setStageBox(snapStageBoxToSquare(stageBox));
    }
  }

  function handleSelectSmartCenter() {
    if (!imgEl) return;
    const initial = computeInitialCropState(imgW, imgH);
    setView(initial.view);
    setStageBox(aspectMode === '1:1' ? snapStageBoxToSquare(initial.stageBox) : initial.stageBox);
  }

  function handleSelectFullImage() {
    if (!imgEl) return;
    setAspectMode('free');
    const resetView = { zoom: 1, panX: 0, panY: 0 };
    const baseMetrics = computeStageMetrics(imgW, imgH, resetView);
    setView(resetView);
    setStageBox({
      rx: baseMetrics.offsetX,
      ry: baseMetrics.offsetY,
      rw: baseMetrics.drawW,
      rh: baseMetrics.drawH,
    });
  }

  function handleRotate(direction) {
    if (!imgEl) return;
    const rotatedUrl = rotateImageQuarterTurn(imgEl, direction);
    if (!rotatedUrl) return;
    setStageBox(null);
    setView({ zoom: 1, panX: 0, panY: 0 });
    setWorkDataUrl(rotatedUrl);
  }

  function handleConfirmCrop(useFull = false) {
    if (!imgEl || !stageBox || !currentMetrics || !resolvedCrop) return;
    setCropError('');
    setBusy(true);
    try {
      const effectiveCrop = useFull
        ? { x: 0, y: 0, w: imgW, h: imgH }
        : resolvedCrop;
      const exported = exportCroppedImagePayload(imgEl, effectiveCrop, fileName);
      onConfirm?.({
        ...exported,
        rawSourceDataUrl: workDataUrl,
        lastCrop: useFull
          ? null
          : {
              stageBox: { ...stageBox },
              view: { ...view },
              imgW,
              imgH,
            },
      });
    } catch {
      setCropError('裁剪导出失败，请调整裁剪范围或更换图片重试。');
    } finally {
      setBusy(false);
    }
  }

  const effectiveCursorKey = forcePanTool && hoverMode !== 'panning' ? 'pan' : hoverMode;
  const cursorClass = CURSOR_CLASS_BY_MODE[effectiveCursorKey] || 'cursor-move';
  const zoomPercent = Math.round(view.zoom * 100);
  const stageBoxAttr = stageBox
    ? `${Math.round(stageBox.rx)},${Math.round(stageBox.ry)},${Math.round(stageBox.rw)},${Math.round(stageBox.rh)}`
    : '';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-crop-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#142B35]/65 p-3 sm:p-5"
    >
      <div className="max-h-[95vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-[#DEE8EC] bg-white p-5 shadow-xl sm:p-6">
        <div className="flex items-start justify-between gap-3 border-b border-[#DEE8EC] pb-3.5">
          <div>
            <h3 id="qr-crop-modal-title" className="text-base font-bold text-[#142B35]">
              {title}
            </h3>
            <p className="mt-0.5 text-xs text-[#536D77]">
              {subtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="关闭裁剪窗口"
            className="rounded-lg p-1.5 text-[#536D77] transition hover:bg-[#F3F8FA] hover:text-[#142B35]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Top Toolbar */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setPanToolActive(false);
                handleSwitchAspect('free');
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                !panToolActive && aspectMode === 'free'
                  ? 'border-[#087F8C] bg-[#087F8C]/10 text-[#087F8C]'
                  : 'border-[#DEE8EC] bg-white text-[#142B35]/80 hover:border-[#087F8C]/50'
              }`}
            >
              <Crop className="h-3.5 w-3.5" />
              <span>自由裁剪</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPanToolActive(false);
                handleSwitchAspect('1:1');
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                !panToolActive && aspectMode === '1:1'
                  ? 'border-[#087F8C] bg-[#087F8C]/10 text-[#087F8C]'
                  : 'border-[#DEE8EC] bg-white text-[#142B35]/80 hover:border-[#087F8C]/50'
              }`}
            >
              <Square className="h-3.5 w-3.5" />
              <span>1:1 正方形</span>
            </button>
            <button
              type="button"
              onClick={() => setPanToolActive((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                panToolActive
                  ? 'border-[#087F8C] bg-[#087F8C] text-white'
                  : 'border-[#DEE8EC] bg-white text-[#142B35]/80 hover:border-[#087F8C]/50'
              }`}
            >
              <Hand className="h-3.5 w-3.5" />
              <span>平移底图</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleSelectSmartCenter}
              className="inline-flex items-center gap-1 rounded-lg border border-[#DEE8EC] bg-white px-2.5 py-1.5 text-xs font-medium text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C]"
            >
              <span>居中框选</span>
            </button>
            <button
              type="button"
              onClick={handleSelectFullImage}
              className="inline-flex items-center gap-1 rounded-lg border border-[#DEE8EC] bg-white px-2.5 py-1.5 text-xs font-medium text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C]"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              <span>全选原图</span>
            </button>
            <button
              type="button"
              onClick={() => handleRotate(-1)}
              aria-label="向左旋转 90 度"
              className="inline-flex items-center gap-1 rounded-lg border border-[#DEE8EC] bg-white px-2 py-1.5 text-xs font-medium text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>左转</span>
            </button>
            <button
              type="button"
              onClick={() => handleRotate(1)}
              aria-label="向右旋转 90 度"
              className="inline-flex items-center gap-1 rounded-lg border border-[#DEE8EC] bg-white px-2 py-1.5 text-xs font-medium text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C]"
            >
              <RotateCw className="h-3.5 w-3.5" />
              <span>右转</span>
            </button>
          </div>
        </div>

        {cropError && (
          <div role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-800">
            {cropError}
          </div>
        )}

        {/* Stage + Live Preview */}
        <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-[1fr_196px]">
          <div className="space-y-2.5">
            <div className="overflow-hidden rounded-xl border border-[#DEE8EC] bg-[#10222A]">
              <canvas
                ref={stageCanvasRef}
                data-testid="qr-crop-stage"
                data-stage-box={stageBoxAttr}
                width={STAGE_W}
                height={STAGE_H}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                className={`block aspect-[780/560] w-full touch-none select-none ${cursorClass}`}
              />
            </div>

            {/* Base Image Zoom Control Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#DEE8EC] bg-[#F6FAFB] px-3 py-2">
              <div className="flex flex-1 items-center gap-2">
                <button
                  type="button"
                  onClick={() => applyControlZoom(view.zoom - 0.25)}
                  disabled={view.zoom <= MIN_ZOOM}
                  aria-label="缩小底图"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#DEE8EC] bg-white text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C] disabled:opacity-40"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <input
                  type="range"
                  aria-label="底图缩放比例"
                  min={100}
                  max={600}
                  step={5}
                  value={zoomPercent}
                  onChange={(e) => applyControlZoom(Number(e.target.value) / 100)}
                  className="h-1.5 w-full min-w-[120px] cursor-pointer accent-[#087F8C]"
                />
                <button
                  type="button"
                  onClick={() => applyControlZoom(view.zoom + 0.25)}
                  disabled={view.zoom >= MAX_ZOOM}
                  aria-label="放大底图"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#DEE8EC] bg-white text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C] disabled:opacity-40"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <span
                  data-testid="qr-crop-zoom-value"
                  className="min-w-[44px] text-right font-mono text-xs font-semibold text-[#142B35]"
                >
                  {zoomPercent}%
                </span>
              </div>

              <button
                type="button"
                onClick={handleResetZoom}
                disabled={zoomPercent === 100 && Math.abs(view.panX) < 1 && Math.abs(view.panY) < 1}
                className="rounded-lg border border-[#DEE8EC] bg-white px-2.5 py-1 text-xs font-medium text-[#536D77] transition hover:border-[#087F8C] hover:text-[#087F8C] disabled:opacity-40"
              >
                复位 100%
              </button>
            </div>
          </div>

          <div className="flex flex-col items-center justify-between rounded-xl border border-[#DEE8EC] bg-[#F6FAFB] p-3.5">
            <div className="w-full text-center">
              <span className="text-xs font-semibold text-[#142B35]">{previewTitle}</span>
              <div className="mt-2.5 flex items-center justify-center rounded-xl border border-[#DEE8EC] bg-white p-2">
                <canvas
                  ref={previewCanvasRef}
                  data-testid="qr-crop-preview"
                  width={PREVIEW_SIZE}
                  height={PREVIEW_SIZE}
                  className="h-36 w-36 rounded object-contain"
                />
              </div>
              {resolvedCrop && (
                <p data-testid="qr-crop-pixel-size" className="mt-2 text-[11px] text-[#536D77]">
                  选区像素：{resolvedCrop.w} × {resolvedCrop.h} px
                </p>
              )}
            </div>

            <p className="mt-3 text-center text-[11px] leading-relaxed text-[#536D77]">
              提示：放大底图将二维码充满选框，拖动暗区或边角控制点对齐二维码四周白边。
            </p>
          </div>
        </div>

        {/* Footer actions */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2.5 border-t border-[#DEE8EC] pt-4">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-[#DEE8EC] bg-white px-4 py-2 text-xs font-semibold text-[#536D77] transition hover:text-[#142B35]"
          >
            取消
          </button>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={!imgEl || busy}
              onClick={() => handleConfirmCrop(true)}
              className="rounded-xl border border-[#DEE8EC] bg-white px-4 py-2 text-xs font-semibold text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C] disabled:opacity-50"
            >
              使用原图（不裁剪）
            </button>
            <button
              type="button"
              disabled={!imgEl || busy}
              onClick={() => handleConfirmCrop(false)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#087F8C] px-5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-[#066973] disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              <span>{busy ? '正在处理...' : confirmLabel}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
