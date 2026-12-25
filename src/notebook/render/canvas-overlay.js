/**
 * @module features/render/canvas-overlay
 *
 * Gestione della singola surface live su viewport (`#viewportLiveCanvas`):
 * ospita il tratto in corso (matita/penna/evidenziatore), le anteprime forme,
 * la selezione/trascinamento Lazo e la cornice/maniglie della casella testo attiva,
 * garantendo pulizia chirurgica O(1) sul bounding box sporco e ri-sincronia
 * automatica durante pan/zoom.
 */

import { state, viewport } from '../../shared/core/state.js';
import { setNonEnumerable } from '../../shared/core/helpers.js';
import { getStartupDevicePerfTier, getTierPipelineConfig } from '../platform/profiles/index.js';
import { PAGE_WIDTH, PAGE_HEIGHT, getStrokeBaseSize } from './canvas-helpers.js';
import { getRawStrokeBBox, mergeDirtyBBox } from './stroke-geometry.js';
import { computeViewportBackingDpr } from '../editor/viewport-compositor-helpers.js';

const _redrawCallbacks = new Map();
let _testLiveSurface = null;
let _lastVpScaleHint = 0;

let _cachedVpEl = null;
let _cachedCanvas = null;
let _cachedCtx = null;
let _cachedPrewarmedCanvas = null;
let _cachedVpRect = null;
let _cachedBackingDpr = 1;
let _cachedDeviceDpr = 0;
let _cachedPerfTier = '';
let _cachedFamily = '';
let _cachedVpScale = NaN;
let _cachedVpX = NaN;
let _cachedVpY = NaN;
let _cachedWinW = -1;
let _cachedWinH = -1;
let _cachedStyleOpacity = null;
let _cachedStyleBlendMode = null;
let _cachedPageEl = null;
let _cachedPageRect = null;
let _cachedDesyncRequested = null;
let _pendingDeferredClear = null;

function _invalidateOverlayLayoutCache() {
  _cachedVpRect = null;
  _cachedPageEl = null;
  _cachedPageRect = null;
}

function _applyStyleIfChanged(canvas, opacity, blendMode) {
  if (!canvas || !canvas.style) return;
  const nextOpacity = opacity < 1 ? String(opacity) : '';
  const nextBlend = blendMode || '';
  if (_cachedCanvas !== canvas || _cachedStyleOpacity !== nextOpacity) {
    canvas.style.opacity = nextOpacity;
    _cachedStyleOpacity = nextOpacity;
  }
  if (_cachedCanvas !== canvas || _cachedStyleBlendMode !== nextBlend) {
    canvas.style.mixBlendMode = nextBlend;
    _cachedStyleBlendMode = nextBlend;
  }
}

/**
 * Solo per test unitari Node senza DOM completo.
 */
export function setTestViewportLiveSurface(surface) {
  _testLiveSurface = surface || null;
}

export function registerLiveSurfaceRedrawCallback(id, fn) {
  if (!id) return;
  if (typeof fn === 'function') _redrawCallbacks.set(id, fn);
  else _redrawCallbacks.delete(id);
}

export function unregisterLiveSurfaceRedrawCallback(id) {
  if (id) _redrawCallbacks.delete(id);
}

export function redrawActiveLiveOverlays() {
  if (state.isDrawing || state.currentStroke) return false;
  if (_redrawCallbacks.size === 0) return false;
  for (const fn of _redrawCallbacks.values()) {
    try {
      fn();
    } catch {}
  }
  return true;
}

// Read the actual attributes without creating or resizing a canvas for telemetry.
export function readLiveCanvasAttributes() {
  if (!_cachedCtx || !_cachedCanvas?.width || !_cachedCanvas?.height) return null;
  try {
    const attrs = _cachedCtx.getContextAttributes?.();
    return {
      width: _cachedCanvas.width, height: _cachedCanvas.height,
      desynchronized: attrs?.desynchronized ?? null,
      willReadFrequently: attrs?.willReadFrequently ?? null
    };
  } catch {
    return null;
  }
}

function _shouldUseDesynchronizedLiveCanvas(family = 'desktop', isSafari = false) {
  return state.settings?.useDesynchronizedLiveCanvas !== false && family === 'desktop' && !isSafari;
}

function _replaceLiveCanvasElement(canvas) {
  if (!canvas || typeof canvas.cloneNode !== 'function' || typeof canvas.replaceWith !== 'function') {
    return canvas;
  }
  const fresh = canvas.cloneNode(false);
  fresh.width = 0;
  fresh.height = 0;
  canvas.replaceWith(fresh);
  _cachedCanvas = null;
  _cachedCtx = null;
  _cachedPrewarmedCanvas = null;
  _cachedStyleOpacity = null;
  _cachedStyleBlendMode = null;
  _cachedDesyncRequested = null;
  return fresh;
}

export function syncViewportLiveCanvasMode() {
  if (_testLiveSurface || typeof document === 'undefined') return false;
  if (state.isDrawing || state.currentStroke) return false;
  const canvas = (_cachedCanvas && _cachedCanvas.isConnected)
    ? _cachedCanvas
    : document.getElementById('viewportLiveCanvas');
  if (!canvas) return false;
  const family = state.platform?.family || 'desktop';
  const isSafari = Boolean(state.platform?.isSafari);
  const wantDesync = _shouldUseDesynchronizedLiveCanvas(family, isSafari);
  if (_cachedCanvas === canvas && _cachedCtx && _cachedDesyncRequested !== null && _cachedDesyncRequested !== wantDesync) {
    _replaceLiveCanvasElement(canvas);
    return true;
  }
  if (!_cachedCtx) {
    _cachedDesyncRequested = null;
  }
  return false;
}

export function acquireViewportLiveContext(canvas, { family = 'desktop', isSafari = false, desynchronized = true } = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  const allowDesync = Boolean(desynchronized) && family === 'desktop' && !isSafari;
  if (allowDesync) {
    try {
      const desyncCtx = canvas.getContext('2d', { desynchronized: true });
      if (desyncCtx) return desyncCtx;
    } catch {}
  }
  try {
    return canvas.getContext('2d') || null;
  } catch {
    return null;
  }
}

export function getViewportLiveSurface({ createIfNeeded = true } = {}) {
  if (_testLiveSurface) return _testLiveSurface;
  if (typeof document === 'undefined') return null;

  const vpEl = (_cachedVpEl && _cachedVpEl.isConnected)
    ? _cachedVpEl
    : document.getElementById('viewport');
  let canvas = (_cachedCanvas && _cachedCanvas.isConnected)
    ? _cachedCanvas
    : document.getElementById('viewportLiveCanvas');
  if (!vpEl || !canvas) {
    _cachedVpEl = null;
    _cachedCanvas = null;
    _cachedCtx = null;
    _cachedDesyncRequested = null;
    _invalidateOverlayLayoutCache();
    return null;
  }

  const isDrawing = Boolean(state.isDrawing && state.currentStroke);
  const winW = typeof window !== 'undefined' ? window.innerWidth : 0;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 0;
  const vpScale = viewport?.scale ?? 1;
  const vpX = viewport?.x ?? 0;
  const vpY = viewport?.y ?? 0;

  let vpRect;
  if (isDrawing &&
      _cachedVpRect &&
      _cachedVpEl === vpEl &&
      _cachedCanvas === canvas &&
      _cachedVpScale === vpScale &&
      _cachedVpX === vpX &&
      _cachedVpY === vpY &&
      _cachedWinW === winW &&
      _cachedWinH === winH) {
    vpRect = _cachedVpRect;
  } else {
    vpRect = vpEl.getBoundingClientRect();
    if (!(vpRect.width > 0) || !(vpRect.height > 0)) return null;
    _cachedVpRect = vpRect;
    _cachedVpScale = vpScale;
    _cachedVpX = vpX;
    _cachedVpY = vpY;
    _cachedWinW = winW;
    _cachedWinH = winH;
    _cachedPageEl = null;
    _cachedPageRect = null;
  }

  const deviceDpr = state.platform?.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
  const family = state.platform?.family || 'desktop';
  const isSafari = Boolean(state.platform?.isSafari);
  const perfTier = getStartupDevicePerfTier();
  let backingDpr = _cachedBackingDpr;
  if (_cachedVpEl !== vpEl ||
      _cachedCanvas !== canvas ||
      _cachedDeviceDpr !== deviceDpr ||
      _cachedPerfTier !== perfTier ||
      _cachedFamily !== family ||
      _cachedVpRect.width !== vpRect.width ||
      _cachedVpRect.height !== vpRect.height ||
      !_cachedCtx) {
    const isIOS = family === 'ios';
    const isAndroid = family === 'android';
    const isPhone = state.platform?.viewportClass === 'phone';
    const tierCfg = getTierPipelineConfig({ perfTier, deviceDpr, isIOS, isAndroid, isPhone });
    backingDpr = computeViewportBackingDpr({
      deviceDpr,
      perfTier,
      isIOS,
      vpWidth: vpRect.width,
      vpHeight: vpRect.height,
      maxPixels: tierCfg.viewportMaxPixels,
      maxDprOverride: tierCfg.maxOverlayDpr
    });
    _cachedBackingDpr = backingDpr;
    _cachedDeviceDpr = deviceDpr;
    _cachedPerfTier = perfTier;
    _cachedFamily = family;
  }

  const wantDesync = _shouldUseDesynchronizedLiveCanvas(family, isSafari);
  if (!isDrawing &&
      _cachedCanvas === canvas &&
      _cachedCtx &&
      _cachedDesyncRequested !== null &&
      _cachedDesyncRequested !== wantDesync) {
    canvas = _replaceLiveCanvasElement(canvas);
  }

  const pxW = Math.max(1, Math.round(vpRect.width * backingDpr));
  const pxH = Math.max(1, Math.round(vpRect.height * backingDpr));
  if (createIfNeeded && (canvas.width !== pxW || canvas.height !== pxH)) {
    canvas.width = pxW;
    canvas.height = pxH;
    _cachedPrewarmedCanvas = null;
  }

  const ctx = (_cachedCanvas === canvas && _cachedCtx)
    ? _cachedCtx
    : acquireViewportLiveContext(canvas, {
        family,
        isSafari,
        desynchronized: state.settings?.useDesynchronizedLiveCanvas !== false
      });
  if (!ctx) return null;

  _cachedVpEl = vpEl;
  _cachedCanvas = canvas;
  _cachedCtx = ctx;
  _cachedDesyncRequested = wantDesync;

  return {
    vpEl,
    canvas,
    ctx,
    vpRect,
    backingDpr,
    cssW: vpRect.width,
    cssH: vpRect.height
  };
}

export function prewarmViewportLiveCanvas() {
  if (state.isDrawing) return false;
  const surface = getViewportLiveSurface({ createIfNeeded: true });
  if (!surface || !surface.canvas || !surface.ctx) return false;
  if (_cachedPrewarmedCanvas === surface.canvas) return true;
  try {
    surface.ctx.save();
    surface.ctx.setTransform(1, 0, 0, 1, 0, 0);
    surface.ctx.clearRect(0, 0, 1, 1);
    surface.ctx.restore();
  } catch {
    return false;
  }
  _cachedPrewarmedCanvas = surface.canvas;
  return true;
}

export function disposeViewportLiveCanvas() {
  _cancelPendingDeferredClear();
  if (_testLiveSurface) {
    _cachedPrewarmedCanvas = null;
    return;
  }
  if (typeof document === 'undefined') return;
  const canvas = (_cachedCanvas && _cachedCanvas.isConnected)
    ? _cachedCanvas
    : document.getElementById('viewportLiveCanvas');
  _cachedVpEl = null;
  _cachedCanvas = null;
  _cachedCtx = null;
  _cachedPrewarmedCanvas = null;
  _cachedStyleOpacity = null;
  _cachedStyleBlendMode = null;
  _cachedDesyncRequested = null;
  _invalidateOverlayLayoutCache();
  if (!canvas) return;
  canvas.style.opacity = '';
  canvas.style.mixBlendMode = '';
  if (canvas.width > 0 || canvas.height > 0) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function applyLiveOverlayStrokeStyles({ opacity = 1, blendMode = '' } = {}) {
  const surface = getViewportLiveSurface({ createIfNeeded: false });
  const canvas = surface?.canvas;
  if (!canvas) return;
  _applyStyleIfChanged(canvas, opacity, blendMode);
}

export function resetLiveOverlayStrokeStyles() {
  const surface = getViewportLiveSurface({ createIfNeeded: false });
  const canvas = surface?.canvas;
  if (!canvas) return;
  _applyStyleIfChanged(canvas, 1, '');
}

function _resolvePageRect(pageData, surface) {
  if (pageData?._testPageRect) return pageData._testPageRect;
  const el = pageData?.wrapper || pageData?.canvas || null;
  if (!el || typeof el.getBoundingClientRect !== 'function') {
    return surface?.vpRect || null;
  }
  const isDrawing = Boolean(state.isDrawing && state.currentStroke);
  if (isDrawing && _cachedPageEl === el && _cachedPageRect) {
    return _cachedPageRect;
  }
  const rect = el.getBoundingClientRect();
  _cachedPageEl = el;
  _cachedPageRect = rect;
  return rect;
}

/**
 * Configura il contesto di `#viewportLiveCanvas` in coordinate logiche della pagina `pageData`
 * (salvando lo stato con `ctx.save()` — abbinare sempre a `endViewportLivePageTransform`).
 */
export function beginViewportLivePageTransform(pageData, { clipToPage = true, clipPixelRect = null } = {}) {
  const surface = getViewportLiveSurface({ createIfNeeded: true });
  if (!surface || !surface.ctx || !pageData) return null;

  const pageRect = _resolvePageRect(pageData, surface);
  if (!pageRect || !(pageRect.width > 0) || !(pageRect.height > 0)) return null;

  const { ctx, canvas, vpRect, backingDpr } = surface;
  const sx = pageRect.width / PAGE_WIDTH;
  const sy = pageRect.height / PAGE_HEIGHT;
  const ox = pageRect.left - vpRect.left;
  const oy = pageRect.top - vpRect.top;

  const pagePxLeft = ox * backingDpr;
  const pagePxTop = oy * backingDpr;
  const pagePxRight = (ox + pageRect.width) * backingDpr;
  const pagePxBottom = (oy + pageRect.height) * backingDpr;
  let needPageClip = Boolean(clipToPage);

  ctx.save();
  if (clipPixelRect && clipPixelRect.w > 0 && clipPixelRect.h > 0) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    ctx.rect(clipPixelRect.x, clipPixelRect.y, clipPixelRect.w, clipPixelRect.h);
    ctx.clip();
    if (needPageClip &&
        clipPixelRect.x >= pagePxLeft &&
        clipPixelRect.y >= pagePxTop &&
        clipPixelRect.x + clipPixelRect.w <= pagePxRight &&
        clipPixelRect.y + clipPixelRect.h <= pagePxBottom) {
      needPageClip = false;
    }
  }
  ctx.setTransform(backingDpr * sx, 0, 0, backingDpr * sy, pagePxLeft, pagePxTop);
  if (needPageClip) {
    ctx.beginPath();
    ctx.rect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
    ctx.clip();
  }

  _lastVpScaleHint = sx;
  return {
    canvas,
    ctx,
    backingDpr,
    effectiveDpr: backingDpr * sx,
    sx,
    sy,
    ox,
    oy,
    pageRect,
    vpRect
  };
}

export function endViewportLivePageTransform(txSurface) {
  if (txSurface?.ctx) {
    txSurface.ctx.restore();
  }
}

export function getLastLiveScaleHint() {
  return _lastVpScaleHint || 1;
}

export function markOverlayDirty(pageData) {
  if (pageData) pageData._overlayDirty = true;
}

export function shouldRebaseAfterInitialDot(stroke) {
  if (!stroke) return false;
  if (stroke.tool === 'pencil') return true;
  if (stroke.tool === 'highlighter' && stroke.cumulativeOverlap) return true;
  if (stroke.tool !== 'highlighter' && stroke.style && stroke.style !== 'solid') return true;
  return false;
}

export function computeOverlayStrokeDirtyPad(stroke) {
  const baseSize = getStrokeBaseSize({
    size: stroke?.size != null ? stroke.size : 4,
    widthScale: stroke?.widthScale
  });
  const heavyMul = stroke?.inkParams?.heavyMul || 3.5;
  return Math.max(28, Math.ceil(baseSize * Math.max(4.5, heavyMul * 2.8) + 18));
}

export function computeCompactOverlayStrokeDirtyPad(stroke) {
  const baseSize = getStrokeBaseSize({
    size: stroke?.size != null ? stroke.size : 4,
    widthScale: stroke?.widthScale
  });
  const heavyMul = stroke?.inkParams?.heavyMul || 3.5;
  return Math.max(20, Math.ceil(baseSize * Math.max(3.0, heavyMul * 1.85) + 12));
}

function _expandDirtyBoxWithPoints(acc, points, pad, fromIdx = 0) {
  if (!Array.isArray(points) || points.length === 0) return acc;
  const start = Math.max(0, fromIdx | 0);
  if (start >= points.length) return acc;

  let minX = acc ? acc.minX : Infinity;
  let maxX = acc ? acc.maxX : -Infinity;
  let minY = acc ? acc.minY : Infinity;
  let maxY = acc ? acc.maxY : -Infinity;

  for (let i = start; i < points.length; i++) {
    const p = points[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const x0 = p.x - pad;
    const x1 = p.x + pad;
    const y0 = p.y - pad;
    const y1 = p.y + pad;
    if (x0 < minX) minX = x0;
    if (x1 > maxX) maxX = x1;
    if (y0 < minY) minY = y0;
    if (y1 > maxY) maxY = y1;
  }

  if (!Number.isFinite(minX)) return acc;
  if (acc) {
    acc.minX = minX;
    acc.maxX = maxX;
    acc.minY = minY;
    acc.maxY = maxY;
    return acc;
  }
  return { minX, maxX, minY, maxY };
}

export function trackOverlayDirtyPoints(stroke, points, { fromIdx = 0 } = {}) {
  if (!stroke || !Array.isArray(points) || points.length === 0) return null;
  const pad = computeOverlayStrokeDirtyPad(stroke);
  const next = _expandDirtyBoxWithPoints(stroke._overlayDirtyBBox || null, points, pad, fromIdx);
  if (next && stroke._overlayDirtyBBox !== next) {
    if (Object.prototype.hasOwnProperty.call(stroke, '_overlayDirtyBBox')) {
      stroke._overlayDirtyBBox = next;
    } else {
      setNonEnumerable(stroke, '_overlayDirtyBBox', next);
    }
  }
  return next;
}

export function clearOverlayBBox(pageData, bbox, { resetStyles = true } = {}) {
  const surface = getViewportLiveSurface({ createIfNeeded: false });
  if (!surface || !surface.ctx || !surface.canvas || !bbox) return null;

  const { canvas, ctx, vpRect, backingDpr } = surface;
  const pageRect = _resolvePageRect(pageData, surface);
  if (!pageRect || !(pageRect.width > 0) || !(pageRect.height > 0)) {
    clearOverlay(pageData);
    return null;
  }

  const sx = pageRect.width / PAGE_WIDTH;
  const sy = pageRect.height / PAGE_HEIGHT;
  const ox = pageRect.left - vpRect.left;
  const oy = pageRect.top - vpRect.top;

  const x = Math.max(0, Math.floor((ox + bbox.minX * sx) * backingDpr) - 2);
  const y = Math.max(0, Math.floor((oy + bbox.minY * sy) * backingDpr) - 2);
  const right = Math.min(canvas.width, Math.ceil((ox + bbox.maxX * sx) * backingDpr) + 2);
  const bottom = Math.min(canvas.height, Math.ceil((oy + bbox.maxY * sy) * backingDpr) + 2);
  const w = Math.max(0, right - x);
  const h = Math.max(0, bottom - y);

  if (w > 0 && h > 0) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(x, y, w, h);
    ctx.restore();
  }

  if (resetStyles && canvas.style) {
    _applyStyleIfChanged(canvas, 1, '');
  }

  return (w > 0 && h > 0) ? { x, y, w, h } : null;
}

export function clearActiveOverlayDirtyRect(pageData, stroke, { resetStyles = false } = {}) {
  if (!pageData || !stroke) return;
  const bbox = stroke._overlayDirtyBBox;
  if (bbox) {
    clearOverlayBBox(pageData, bbox, { resetStyles });
    setNonEnumerable(stroke, '_overlayDirtyBBox', null);
  } else {
    clearOverlay(pageData);
  }
}

function _cancelPendingDeferredClear() {
  if (!_pendingDeferredClear) return;
  const pending = _pendingDeferredClear;
  _pendingDeferredClear = null;
  if (pending.rafId !== null && typeof cancelAnimationFrame === 'function') {
    try { cancelAnimationFrame(pending.rafId); } catch {}
  }
}

function _executeDeferredClearEntry(pending) {
  if (!pending) return;
  const { pageData, dirtyBBox } = pending;
  const skipStyleReset = Boolean(state.isDrawing || state.pendingShape || (state.selectedStrokes && state.selectedStrokes.length > 0));
  if (dirtyBBox) {
    clearOverlayBBox(pageData, dirtyBBox, { resetStyles: !skipStyleReset });
    if (pageData) pageData._overlayDirty = false;
  } else if (!skipStyleReset) {
    clearOverlay(pageData);
  } else if (pageData) {
    pageData._overlayDirty = false;
  }
}

export function flushDeferredCommittedStrokeOverlayClear() {
  if (!_pendingDeferredClear) return false;
  const pending = _pendingDeferredClear;
  _pendingDeferredClear = null;
  if (pending.rafId !== null && typeof cancelAnimationFrame === 'function') {
    try { cancelAnimationFrame(pending.rafId); } catch {}
  }
  _executeDeferredClearEntry(pending);
  return true;
}

function _computeCommittedOverlayDirtyBBox(stroke, extraStrokes = null) {
  let dirtyBBox = stroke?._overlayDirtyBBox
    ? { ...stroke._overlayDirtyBBox }
    : null;

  const mergeStrokeRaw = (s) => {
    const raw = getRawStrokeBBox(s);
    if (!raw) return;
    const pad = computeOverlayStrokeDirtyPad(s);
    dirtyBBox = mergeDirtyBBox(
      dirtyBBox,
      raw.minX - pad,
      raw.maxX + pad,
      raw.minY - pad,
      raw.maxY + pad
    );
  };

  if (stroke && dirtyBBox) {
    mergeStrokeRaw(stroke);
  }
  if (dirtyBBox && Array.isArray(extraStrokes)) {
    for (let i = 0; i < extraStrokes.length; i++) {
      mergeStrokeRaw(extraStrokes[i]);
    }
  }
  return dirtyBBox;
}

export function scheduleDeferredCommittedStrokeOverlayClear(pageData, stroke, extraStrokes = null) {
  if (!pageData) return false;
  flushDeferredCommittedStrokeOverlayClear();
  const dirtyBBox = _computeCommittedOverlayDirtyBBox(stroke, extraStrokes);
  if (stroke) {
    setNonEnumerable(stroke, '_overlayDirtyBBox', null);
  }
  if (typeof requestAnimationFrame !== 'function') {
    _executeDeferredClearEntry({ pageData, dirtyBBox });
    return true;
  }
  const entry = { pageData, dirtyBBox, rafId: null };
  _pendingDeferredClear = entry;
  entry.rafId = requestAnimationFrame(() => {
    if (_pendingDeferredClear !== entry) return;
    _pendingDeferredClear = null;
    entry.rafId = null;
    _executeDeferredClearEntry(entry);
  });
  return true;
}

export function clearCommittedStrokeOverlay(pageData, stroke, extraStrokes = null) {
  if (!pageData) return;
  flushDeferredCommittedStrokeOverlayClear();

  const dirtyBBox = _computeCommittedOverlayDirtyBBox(stroke, extraStrokes);
  if (dirtyBBox) {
    clearOverlayBBox(pageData, dirtyBBox, { resetStyles: true });
  } else {
    clearOverlay(pageData);
  }

  if (stroke) {
    setNonEnumerable(stroke, '_overlayDirtyBBox', null);
  }
  pageData._overlayDirty = false;
}

export function clearOverlay(pageData = null) {
  _cancelPendingDeferredClear();
  const surface = getViewportLiveSurface({ createIfNeeded: false });
  if (surface && surface.ctx && surface.canvas) {
    const { ctx, canvas } = surface;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
    if (canvas.style) {
      _applyStyleIfChanged(canvas, 1, '');
    }
  }
  if (pageData) {
    pageData._overlayDirty = false;
  }
}
