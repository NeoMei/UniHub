import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Crop,
  Hand,
  Maximize2,
  RotateCcw,
  RotateCw,
  Scan,
  Square,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

const STAGE_W = 780;
const STAGE_H = 560;
const STAGE_PAD = 28;
const MIN_VISIBLE_CANVAS_PX = 100;
const PREVIEW_SIZE = 220;
const CORNER_HIT_RADIUS = 22;
const EDGE_HIT_BAND = 14;
const MIN_ZOOM = 1;
const MAX_ZOOM = 5;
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

function computeBaseScale(imgW, imgH) {
  const availW = STAGE_W - STAGE_PAD * 2;
  const availH = STAGE_H - STAGE_PAD * 2;
  return Math.min(availW / imgW, availH / imgH);
}

function clampView(nextZoom, rawPanX, rawPanY, imgW, imgH) {
  const zoom = clamp(Number(nextZoom) || 1, MIN_ZOOM, MAX_ZOOM);
  if (zoom <= 1.001) {
    return { zoom: 1, panX: 0, panY: 0 };
  }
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

function zoomViewAroundImagePoint(imgW, imgH, nextZoomRaw, anchorImgX, anchorImgY, targetCanvasX, targetCanvasY) {
  const zoom = clamp(nextZoomRaw, MIN_ZOOM, MAX_ZOOM);
  if (zoom <= 1.001) {
    return { zoom: 1, panX: 0, panY: 0 };
  }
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

function detectHitMode(cx, cy, crop, metrics, forcePanTool) {
  if (forcePanTool) return 'pan';

  const rx = metrics.offsetX + crop.x * metrics.scale;
  const ry = metrics.offsetY + crop.y * metrics.scale;
  const rw = crop.w * metrics.scale;
  const rh = crop.h * metrics.scale;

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

function snapCropToSquare(crop, imgW, imgH) {
  const minSide = Math.max(16, Math.min(48, imgW, imgH));
  const maxPossible = Math.min(imgW, imgH);
  const side = clamp(Math.round(Math.min(Math.max(crop.w, crop.h), maxPossible)), Math.min(minSide, maxPossible), maxPossible);
  const cx = crop.x + crop.w / 2;
  const cy = crop.y + crop.h / 2;
  const x = clamp(Math.round(cx - side / 2), 0, imgW - side);
  const y = clamp(Math.round(cy - side / 2), 0, imgH - side);
  return { x, y, w: side, h: side };
}

function computeNextCrop(drag, ix, iy, imgW, imgH, aspectMode) {
  const minSide = Math.max(16, Math.min(48, imgW, imgH));
  const { mode, startX, startY, startCrop } = drag;
  const dx = ix - startX;
  const dy = iy - startY;

  if (mode === 'move') {
    return {
      x: clamp(Math.round(startCrop.x + dx), 0, Math.max(0, imgW - startCrop.w)),
      y: clamp(Math.round(startCrop.y + dy), 0, Math.max(0, imgH - startCrop.h)),
      w: startCrop.w,
      h: startCrop.h,
    };
  }

  let left = startCrop.x;
  let right = startCrop.x + startCrop.w;
  let top = startCrop.y;
  let bottom = startCrop.y + startCrop.h;

  if (aspectMode !== '1:1') {
    if (mode.includes('w')) left = clamp(startCrop.x + dx, 0, right - minSide);
    if (mode.includes('e')) right = clamp(startCrop.x + startCrop.w + dx, left + minSide, imgW);
    if (mode.includes('n')) top = clamp(startCrop.y + dy, 0, bottom - minSide);
    if (mode.includes('s')) bottom = clamp(startCrop.y + startCrop.h + dy, top + minSide, imgH);
    return {
      x: Math.round(left),
      y: Math.round(top),
      w: Math.max(1, Math.round(right - left)),
      h: Math.max(1, Math.round(bottom - top)),
    };
  }

  // 1:1 locked aspect resize
  if (mode === 'se' || mode === 'nw' || mode === 'ne' || mode === 'sw') {
    const anchorX = mode.includes('w') ? right : left;
    const anchorY = mode.includes('n') ? bottom : top;
    const dirX = mode.includes('w') ? -1 : 1;
    const dirY = mode.includes('n') ? -1 : 1;
    const maxW = dirX > 0 ? imgW - anchorX : anchorX;
    const maxH = dirY > 0 ? imgH - anchorY : anchorY;
    const targetW = dirX > 0 ? ix - anchorX : anchorX - ix;
    const targetH = dirY > 0 ? iy - anchorY : anchorY - iy;
    const maxBound = Math.min(maxW, maxH);
    const side = clamp(Math.round(Math.max(targetW, targetH)), Math.min(minSide, maxBound), maxBound);
    return {
      x: Math.round(dirX > 0 ? anchorX : anchorX - side),
      y: Math.round(dirY > 0 ? anchorY : anchorY - side),
      w: Math.max(1, side),
      h: Math.max(1, side),
    };
  }

  if (mode === 'e' || mode === 'w') {
    const anchorX = mode === 'w' ? right : left;
    const centerY = (top + bottom) / 2;
    const dirX = mode === 'w' ? -1 : 1;
    const maxHoriz = dirX > 0 ? imgW - anchorX : anchorX;
    const maxBound = Math.min(maxHoriz, imgH);
    const rawSide = dirX > 0 ? ix - anchorX : anchorX - ix;
    const side = clamp(Math.round(rawSide), Math.min(minSide, maxBound), maxBound);
    const ny = clamp(Math.round(centerY - side / 2), 0, imgH - side);
    return {
      x: Math.round(dirX > 0 ? anchorX : anchorX - side),
      y: ny,
      w: Math.max(1, side),
      h: Math.max(1, side),
    };
  }

  const anchorY = mode === 'n' ? bottom : top;
  const centerX = (left + right) / 2;
  const dirY = mode === 'n' ? -1 : 1;
  const maxVert = dirY > 0 ? imgH - anchorY : anchorY;
  const maxBound = Math.min(maxVert, imgW);
  const rawSide = dirY > 0 ? iy - anchorY : anchorY - iy;
  const side = clamp(Math.round(rawSide), Math.min(minSide, maxBound), maxBound);
  const nx = clamp(Math.round(centerX - side / 2), 0, imgW - side);
  return {
    x: nx,
    y: Math.round(dirY > 0 ? anchorY : anchorY - side),
    w: Math.max(1, side),
    h: Math.max(1, side),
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
  onConfirm,
  onCancel,
}) {
  const stageCanvasRef = useRef(null);
  const previewCanvasRef = useRef(null);
  const dragRef = useRef(null);
  const latestStateRef = useRef(null);

  const [workDataUrl, setWorkDataUrl] = useState(sourceDataUrl);
  const [imgEl, setImgEl] = useState(null);
  const [crop, setCrop] = useState(initialCrop);
  const [view, setView] = useState({ zoom: 1, panX: 0, panY: 0 });
  const [aspectMode, setAspectMode] = useState('free');
  const [panToolActive, setPanToolActive] = useState(false);
  const [spacePressed, setSpacePressed] = useState(false);
  const [hoverMode, setHoverMode] = useState('move');
  const [busy, setBusy] = useState(false);
  const [cropError, setCropError] = useState('');

  const forcePanTool = panToolActive || spacePressed;
  latestStateRef.current = { imgEl, crop, view };

  useEffect(() => {
    let cancelled = false;
    loadImageFromDataUrl(workDataUrl)
      .then((loaded) => {
        if (cancelled) return;
        const w = loaded.naturalWidth || loaded.width;
        const h = loaded.naturalHeight || loaded.height;
        setImgEl(loaded);
        setView({ zoom: 1, panX: 0, panY: 0 });
        setCrop((prev) => {
          if (prev && prev.imgW === w && prev.imgH === h && prev.w > 0 && prev.h > 0) {
            return prev;
          }
          const smart = computeSmartDefaultCrop(w, h);
          return { ...smart, imgW: w, imgH: h };
        });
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

  // Wheel / trackpad pinch zoom directly over the stage canvas
  useEffect(() => {
    const canvas = stageCanvasRef.current;
    if (!canvas) return undefined;

    function handleWheel(e) {
      const state = latestStateRef.current;
      if (!state?.imgEl || !state?.crop) return;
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

  // Paint main interactive crop stage + live cropped preview canvas
  useEffect(() => {
    const canvas = stageCanvasRef.current;
    if (!canvas || !imgEl || !crop) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const imgW = imgEl.naturalWidth || imgEl.width;
    const imgH = imgEl.naturalHeight || imgEl.height;
    const metrics = computeStageMetrics(imgW, imgH, view);

    ctx.clearRect(0, 0, STAGE_W, STAGE_H);
    ctx.fillStyle = '#10222A';
    ctx.fillRect(0, 0, STAGE_W, STAGE_H);

    // Draw zoomed & panned base image
    ctx.drawImage(imgEl, metrics.offsetX, metrics.offsetY, metrics.drawW, metrics.drawH);

    // Darken area outside crop rectangle across the drawn image
    const rx = metrics.offsetX + crop.x * metrics.scale;
    const ry = metrics.offsetY + crop.y * metrics.scale;
    const rw = crop.w * metrics.scale;
    const rh = crop.h * metrics.scale;

    ctx.fillStyle = 'rgba(12, 26, 33, 0.64)';
    ctx.fillRect(metrics.offsetX, metrics.offsetY, metrics.drawW, Math.max(0, ry - metrics.offsetY));
    const bottomStart = ry + rh;
    const imgBottom = metrics.offsetY + metrics.drawH;
    ctx.fillRect(metrics.offsetX, bottomStart, metrics.drawW, Math.max(0, imgBottom - bottomStart));
    ctx.fillRect(metrics.offsetX, ry, Math.max(0, rx - metrics.offsetX), rh);
    const rightStart = rx + rw;
    const imgRight = metrics.offsetX + metrics.drawW;
    ctx.fillRect(rightStart, ry, Math.max(0, imgRight - rightStart), rh);

    // Rule-of-thirds subtle guide grid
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

    // Crisp dual crop border
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.strokeStyle = '#087F8C';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(rx - 1.5, ry - 1.5, rw + 3, rh + 3);

    // 8 interactive drag handles (4 corners + 4 mid-edges)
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

    // Paint live cropped preview
    const pCanvas = previewCanvasRef.current;
    if (pCanvas) {
      const pCtx = pCanvas.getContext('2d');
      if (pCtx) {
        pCtx.clearRect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
        pCtx.fillStyle = '#FFFFFF';
        pCtx.fillRect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
        const pad = 10;
        const maxBox = PREVIEW_SIZE - pad * 2;
        const pScale = Math.min(maxBox / Math.max(1, crop.w), maxBox / Math.max(1, crop.h));
        const pw = crop.w * pScale;
        const ph = crop.h * pScale;
        const px = (PREVIEW_SIZE - pw) / 2;
        const py = (PREVIEW_SIZE - ph) / 2;
        pCtx.drawImage(imgEl, crop.x, crop.y, crop.w, crop.h, px, py, pw, ph);
      }
    }
  }, [imgEl, crop, view]);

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
    if (!imgEl || !crop) return;
    e.preventDefault();
    const imgW = imgEl.naturalWidth || imgEl.width;
    const imgH = imgEl.naturalHeight || imgEl.height;
    const metrics = computeStageMetrics(imgW, imgH, view);
    const { cx, cy } = pointerToCanvas(e);
    const mode = detectHitMode(cx, cy, crop, metrics, forcePanTool);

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

    const ix = (cx - metrics.offsetX) / metrics.scale;
    const iy = (cy - metrics.offsetY) / metrics.scale;

    dragRef.current = {
      pointerId: e.pointerId,
      mode,
      startX: ix,
      startY: iy,
      startCrop: { ...crop },
    };
    setHoverMode(mode);
    stageCanvasRef.current?.setPointerCapture?.(e.pointerId);
  }

  function handlePointerMove(e) {
    if (!imgEl || !crop) return;
    const imgW = imgEl.naturalWidth || imgEl.width;
    const imgH = imgEl.naturalHeight || imgEl.height;
    const metrics = computeStageMetrics(imgW, imgH, view);
    const { cx, cy } = pointerToCanvas(e);

    if (!dragRef.current) {
      setHoverMode(detectHitMode(cx, cy, crop, metrics, forcePanTool));
      return;
    }

    e.preventDefault();
    if (dragRef.current.mode === 'pan') {
      const dCx = cx - dragRef.current.startCx;
      const dCy = cy - dragRef.current.startCy;
      const nextView = clampView(
        dragRef.current.startView.zoom,
        dragRef.current.startView.panX + dCx,
        dragRef.current.startView.panY + dCy,
        imgW,
        imgH,
      );
      setView(nextView);
      return;
    }

    const ix = (cx - metrics.offsetX) / metrics.scale;
    const iy = (cy - metrics.offsetY) / metrics.scale;
    const next = computeNextCrop(dragRef.current, ix, iy, imgW, imgH, aspectMode);
    setCrop({ ...next, imgW, imgH });
  }

  function handlePointerUp(e) {
    if (!dragRef.current) return;
    try {
      stageCanvasRef.current?.releasePointerCapture?.(dragRef.current.pointerId);
    } catch {
      // ignore if already released
    }
    dragRef.current = null;
    if (imgEl && crop) {
      const imgW = imgEl.naturalWidth || imgEl.width;
      const imgH = imgEl.naturalHeight || imgEl.height;
      const metrics = computeStageMetrics(imgW, imgH, view);
      const { cx, cy } = pointerToCanvas(e);
      setHoverMode(detectHitMode(cx, cy, crop, metrics, forcePanTool));
    }
  }

  function applyControlZoom(nextZoomRaw) {
    if (!imgEl || !crop) return;
    const imgW = imgEl.naturalWidth || imgEl.width;
    const imgH = imgEl.naturalHeight || imgEl.height;
    const nextZoom = clamp(nextZoomRaw, MIN_ZOOM, MAX_ZOOM);

    if (nextZoom <= 1.001) {
      setView({ zoom: 1, panX: 0, panY: 0 });
      return;
    }

    // When zooming in from 100%, automatically anchor & center onto the crop selection!
    // When already zoomed & panned to inspect an edge, zoom smoothly around the stage center.
    if (view.zoom <= 1.02 && Math.abs(view.panX) < 1 && Math.abs(view.panY) < 1) {
      const cropCenterX = crop.x + crop.w / 2;
      const cropCenterY = crop.y + crop.h / 2;
      setView(zoomViewAroundImagePoint(imgW, imgH, nextZoom, cropCenterX, cropCenterY, STAGE_W / 2, STAGE_H / 2));
      return;
    }

    const metrics = computeStageMetrics(imgW, imgH, view);
    const stageCenterImgX = (STAGE_W / 2 - metrics.offsetX) / metrics.scale;
    const stageCenterImgY = (STAGE_H / 2 - metrics.offsetY) / metrics.scale;
    setView(zoomViewAroundImagePoint(imgW, imgH, nextZoom, stageCenterImgX, stageCenterImgY, STAGE_W / 2, STAGE_H / 2));
  }

  function handleFocusZoomSelection() {
    if (!imgEl || !crop) return;
    const imgW = imgEl.naturalWidth || imgEl.width;
    const imgH = imgEl.naturalHeight || imgEl.height;
    const baseScale = computeBaseScale(imgW, imgH);
    const cropBaseW = Math.max(1, crop.w * baseScale);
    const cropBaseH = Math.max(1, crop.h * baseScale);
    const idealZoom = clamp(
      Math.min((STAGE_W * 0.74) / cropBaseW, (STAGE_H * 0.74) / cropBaseH),
      1.8,
      MAX_ZOOM,
    );
    const cropCenterX = crop.x + crop.w / 2;
    const cropCenterY = crop.y + crop.h / 2;
    setView(zoomViewAroundImagePoint(imgW, imgH, idealZoom, cropCenterX, cropCenterY, STAGE_W / 2, STAGE_H / 2));
  }

  function handleResetZoom() {
    setView({ zoom: 1, panX: 0, panY: 0 });
    setPanToolActive(false);
  }

  function handleSwitchAspect(nextMode) {
    setAspectMode(nextMode);
    if (nextMode === '1:1' && imgEl && crop) {
      const imgW = imgEl.naturalWidth || imgEl.width;
      const imgH = imgEl.naturalHeight || imgEl.height;
      setCrop({ ...snapCropToSquare(crop, imgW, imgH), imgW, imgH });
    }
  }

  function handleSelectSmartCenter() {
    if (!imgEl) return;
    const imgW = imgEl.naturalWidth || imgEl.width;
    const imgH = imgEl.naturalHeight || imgEl.height;
    const smart = computeSmartDefaultCrop(imgW, imgH);
    const next = aspectMode === '1:1' ? snapCropToSquare(smart, imgW, imgH) : smart;
    setCrop({ ...next, imgW, imgH });
  }

  function handleSelectFullImage() {
    if (!imgEl) return;
    const imgW = imgEl.naturalWidth || imgEl.width;
    const imgH = imgEl.naturalHeight || imgEl.height;
    setAspectMode('free');
    setView({ zoom: 1, panX: 0, panY: 0 });
    setCrop({ x: 0, y: 0, w: imgW, h: imgH, imgW, imgH });
  }

  function handleRotate(direction) {
    if (!imgEl) return;
    const rotatedUrl = rotateImageQuarterTurn(imgEl, direction);
    if (!rotatedUrl) return;
    setCrop(null);
    setView({ zoom: 1, panX: 0, panY: 0 });
    setWorkDataUrl(rotatedUrl);
  }

  function handleConfirmCrop(useFull = false) {
    if (!imgEl || !crop) return;
    setCropError('');
    setBusy(true);
    try {
      const imgW = imgEl.naturalWidth || imgEl.width;
      const imgH = imgEl.naturalHeight || imgEl.height;
      const effectiveCrop = useFull
        ? { x: 0, y: 0, w: imgW, h: imgH, imgW, imgH }
        : crop;
      const exported = exportCroppedImagePayload(imgEl, effectiveCrop, fileName);
      onConfirm?.({
        ...exported,
        rawSourceDataUrl: workDataUrl,
        lastCrop: effectiveCrop,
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
              裁剪收款二维码图片
            </h3>
            <p className="mt-0.5 text-xs text-[#536D77]">
              滚轮或下方滑块可放大底图，拖动暗区（或切换「平移底图」）移动画面，精细框选二维码主体区域。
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
              onClick={handleFocusZoomSelection}
              className="inline-flex items-center gap-1 rounded-lg border border-[#087F8C]/40 bg-[#087F8C]/5 px-2.5 py-1.5 text-xs font-semibold text-[#087F8C] transition hover:border-[#087F8C] hover:bg-[#087F8C]/10"
            >
              <Scan className="h-3.5 w-3.5" />
              <span>放大选区</span>
            </button>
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
                  onClick={() => applyControlZoom(view.zoom - 0.35)}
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
                  max={500}
                  step={5}
                  value={zoomPercent}
                  onChange={(e) => applyControlZoom(Number(e.target.value) / 100)}
                  className="h-1.5 w-full min-w-[120px] cursor-pointer accent-[#087F8C]"
                />
                <button
                  type="button"
                  onClick={() => applyControlZoom(view.zoom + 0.35)}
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
              <span className="text-xs font-semibold text-[#142B35]">裁剪后扫码效果预览</span>
              <div className="mt-2.5 flex items-center justify-center rounded-xl border border-[#DEE8EC] bg-white p-2">
                <canvas
                  ref={previewCanvasRef}
                  data-testid="qr-crop-preview"
                  width={PREVIEW_SIZE}
                  height={PREVIEW_SIZE}
                  className="h-36 w-36 rounded object-contain"
                />
              </div>
              {crop && (
                <p className="mt-2 text-[11px] text-[#536D77]">
                  选区像素：{Math.round(crop.w)} × {Math.round(crop.h)} px
                </p>
              )}
            </div>

            <p className="mt-3 text-center text-[11px] leading-relaxed text-[#536D77]">
              提示：点击「放大选区」或滚动滚轮放大底图后，拖拽边框更容易精准对齐二维码白边。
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
              <span>{busy ? '正在处理...' : '确认裁剪并使用'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
