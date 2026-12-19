/**
 * @module features/tools/pointer-utils
 *
 * Utility pure di coordinate canvas, pooling punti, rilevamento pen-eraser
 * e tracking pressione penna. Estratto da tool-shared.js per evitare cicli
 * tra gli strumenti (lazo, text, eraser) e i riconoscitori (scribble, shapes).
 */

import { state, viewport } from '../../shared/core/state.js';
import { getPenCapabilities } from '../platform/profiles/index.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from '../render/canvas-helpers.js';
import {
  getPressureParams,
  normalizePenPressureFast,
  resolvePressureNormalizationContext,
  extractEventTilt
} from './ink/pen-style.js';

const MAX_POOL_SIZE = 2000;

let _lastValidPenPressure = 0;

export function resetLastValidPenPressure() {
  _lastValidPenPressure = 0;
}

export function seedLastValidPenPressure(pressure) {
  if (Number.isFinite(pressure) && pressure > 0) {
    _lastValidPenPressure = Math.max(0.005, Math.min(1.0, pressure));
  }
}

export function isPenEraser(e) {
  if (!e) return false;
  if (e.pointerType === 'eraser') return true;
  if (e.button === 5) return true;
  if (typeof e.buttons === 'number' && (e.buttons & 32) !== 0) return true;
  return false;
}

const _pointPool = [];
let _pointPoolIdx = 0;

export function resetPointPool() {
  _pointPoolIdx = 0;
  if (_pointPool.length > MAX_POOL_SIZE) {
    _pointPool.length = MAX_POOL_SIZE;
  }
}

let _strokeRect = null;

export function invalidateStrokeRect() {
  _strokeRect = null;
}

export function getPageSurfaceElement(pageData) {
  return pageData?.wrapper || pageData?.canvas || null;
}

export function setCanvasCursor(pageData, cursor) {
  const el = getPageSurfaceElement(pageData);
  if (!el) return;
  if (pageData._lastCursor === cursor && el.style.cursor === cursor) return;
  pageData._lastCursor = cursor;
  el.style.cursor = cursor;
}

export function getCanvasRect(canvas) {
  const winW = typeof window !== 'undefined' ? window.innerWidth : 0;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 0;
  if (_strokeRect &&
      _strokeRect._cacheCanvas === canvas &&
      _strokeRect._cacheVpScale === viewport.scale &&
      _strokeRect._cacheVpX === viewport.x &&
      _strokeRect._cacheVpY === viewport.y &&
      _strokeRect._cacheWinW === winW &&
      _strokeRect._cacheWinH === winH) {
    return _strokeRect;
  }
  const r = canvas.getBoundingClientRect();
  const w = r.width > 0 ? r.width : 1;
  const h = r.height > 0 ? r.height : 1;
  _strokeRect = {
    left: r.left, top: r.top,
    width: r.width, height: r.height,
    right: r.right, bottom: r.bottom,
    x: r.x, y: r.y,
    scaleX: PAGE_WIDTH / w,
    scaleY: PAGE_HEIGHT / h,
    _cacheCanvas: canvas,
    _cacheVpScale: viewport.scale,
    _cacheVpX: viewport.x,
    _cacheVpY: viewport.y,
    _cacheWinW: winW,
    _cacheWinH: winH
  };
  return _strokeRect;
}

const _sharedPressureCtx = {};
let _hasSharedPressureCtx = false;
const _eventTiltScratch = { tiltX: 0, tiltY: 0 };

function _getSharedPressureCtx() {
  const sens = getPressureParams().sensitivity;
  const caps = getPenCapabilities();
  const adaptivePressure = state.settings?.adaptivePressure !== false;
  const plat = state.platform.family;
  if (_hasSharedPressureCtx &&
      _sharedPressureCtx._capsRef === caps &&
      _sharedPressureCtx.sensitivity === sens &&
      _sharedPressureCtx.platform === plat &&
      _sharedPressureCtx.adaptivePressure === adaptivePressure) {
    return _sharedPressureCtx;
  }
  _hasSharedPressureCtx = true;
  return resolvePressureNormalizationContext({
    platform: plat,
    sensitivity: sens,
    hasDynamicPressure: caps.hasDynamicPressure,
    observedPressureMin: caps.pressureMin,
    observedPressureMax: caps.pressureMax,
    adaptivePressure,
    capsRef: caps,
    target: _sharedPressureCtx
  });
}

function _fillPointerCoords(e, canvas, fallbackPointerType, pressureCtx, coordSpace, updateLastValidPenPressure = true) {
  const rect = getCanvasRect(canvas);

  let p;
  if (_pointPoolIdx < _pointPool.length) {
    p = _pointPool[_pointPoolIdx++];
  } else {
    p = {
      x: 0, y: 0, pressure: 0.5, tiltX: 0, tiltY: 0, twist: 0, speed: 0,
      pointerType: 'pen', timeStamp: 0, _pressureFallback: false, _clusterCount: 1
    };
    _pointPool.push(p);
    _pointPoolIdx++;
  }
  const relX = e.clientX - rect.left;
  const relY = e.clientY - rect.top;
  if (coordSpace === 'screen') {
    p.x = relX;
    p.y = relY;
  } else {
    p.x = relX * rect.scaleX;
    p.y = relY * rect.scaleY;
  }
  p._clusterCount = 1;

  const ptrType = e.pointerType || fallbackPointerType || '';
  p._pressureFallback = false;

  if (ptrType === 'pen') {
    const rawP = Number.isFinite(e.pressure) ? e.pressure : 0;
    const isFallback = rawP <= 0;
    const ctx = pressureCtx || _getSharedPressureCtx();
    const norm = normalizePenPressureFast(
      rawP,
      ctx,
      state.isDrawing,
      state.isDrawing ? _lastValidPenPressure : 0
    );
    p._pressureFallback = isFallback;
    if (updateLastValidPenPressure && state.isDrawing && !isFallback) {
      _lastValidPenPressure = norm;
    }
    p.pressure = norm;
  } else {
    p.pressure = 0.5;
  }

  if (e.tiltX || e.tiltY) {
    p.tiltX = e.tiltX || 0;
    p.tiltY = e.tiltY || 0;
  } else if (Number.isFinite(e.altitudeAngle) && e.altitudeAngle < Math.PI / 2) {
    const t = extractEventTilt(e, _eventTiltScratch);
    p.tiltX = t.tiltX;
    p.tiltY = t.tiltY;
  } else {
    p.tiltX = 0;
    p.tiltY = 0;
  }
  p.twist = (ptrType === 'pen' && Number.isFinite(e.twist) && e.twist !== 0)
    ? ((e.twist % 360) + 360) % 360
    : 0;
  p.speed = 0;
  p.pointerType = ptrType;
  p.timeStamp = e.timeStamp || 0;
  return p;
}

export function getCanvasCoords(e, canvas, fallbackPointerType = null, pressureCtx = null, updateLastValidPenPressure = true) {
  return _fillPointerCoords(e, canvas, fallbackPointerType, pressureCtx, 'page', updateLastValidPenPressure);
}

export function getScreenCanvasCoords(e, canvas, fallbackPointerType = null, pressureCtx = null, updateLastValidPenPressure = true) {
  return _fillPointerCoords(e, canvas, fallbackPointerType, pressureCtx, 'screen', updateLastValidPenPressure);
}

export function screenPointToPage(pt, rect = null, dst = null) {
  if (!pt) return dst;
  const scaleX = (rect && Number.isFinite(rect.scaleX) && rect.scaleX > 0) ? rect.scaleX : 1;
  const scaleY = (rect && Number.isFinite(rect.scaleY) && rect.scaleY > 0) ? rect.scaleY : 1;
  const out = dst || {};
  out.x = pt.x * scaleX;
  out.y = pt.y * scaleY;
  out.pressure = pt.pressure;
  out.tiltX = pt.tiltX || 0;
  out.tiltY = pt.tiltY || 0;
  out.speed = (pt.speed || 0) * scaleX;
  out.pointerType = pt.pointerType || 'pen';
  out.timeStamp = pt.timeStamp || 0;
  if (pt.twist) out.twist = pt.twist;
  else if ('twist' in out) delete out.twist;
  return out;
}

export function pagePointToScreen(pt, rect = null, dst = null) {
  if (!pt) return dst;
  const scaleX = (rect && Number.isFinite(rect.scaleX) && rect.scaleX > 0) ? rect.scaleX : 1;
  const scaleY = (rect && Number.isFinite(rect.scaleY) && rect.scaleY > 0) ? rect.scaleY : 1;
  const out = dst || {};
  out.x = pt.x / scaleX;
  out.y = pt.y / scaleY;
  out.pressure = pt.pressure;
  out.tiltX = pt.tiltX || 0;
  out.tiltY = pt.tiltY || 0;
  out.speed = (pt.speed || 0) / scaleX;
  out.pointerType = pt.pointerType || 'pen';
  out.timeStamp = pt.timeStamp || 0;
  if (pt.twist) out.twist = pt.twist;
  else if ('twist' in out) delete out.twist;
  if (pt._pressureFallback !== undefined) out._pressureFallback = Boolean(pt._pressureFallback);
  if (pt._clusterCount !== undefined) out._clusterCount = pt._clusterCount;
  return out;
}

