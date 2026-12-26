/**
 * @module features/render/stroke-renderer
 *
 * Motore di disegno per singolo tratto (pen, pencil, marker, highlighter):
 * rendering completo, incrementale, tratteggiato e punto singolo.
 *
 * Modulo estratto da render.js per disaccoppiare `stroke-cache.js` e `render.js`
 * senza dipendenze circolari.
 */

import { dropEditGeometry, getEditGeometry, keepEditGeometry } from './edit-geometry.js';
import {
  setNonEnumerable,
  computePlatformSegmentSteps,
  prepareSegmentCurve,
  evalSegmentCurveInto,
  resolveStrokeCurveOpts
} from './stroke-geometry.js';
import {
  getPostSmoothedStrokePoints,
  normalizeSmoothingAlgorithm,
  normalizeLegacySmoothingStrength,
  DEFAULT_SMOOTHING_ALGORITHM,
  DEFAULT_LEGACY_SMOOTHING_STRENGTH
} from '../tools/filters/post-smoothing.js';
import { normalizeDiagonalWobbleStrength } from '../tools/filters/diagonal-wobble-filter.js';
import { buildLiveOverlayDisplayPoints } from '../tools/filters/live-overlay-filter.js';
import {
  getInkPipelineConfig,
  resolveEffectiveInkFillMode,
  normalizeWidthSmoothingStrength,
  applyStrokeWidthSmoothing,
  applyStrokePressureSmoothing
} from '../tools/filters/pipeline-config.js';
import { state } from '../../shared/core/state.js';
import {
  hexToRgbA,
  getEffectiveColor,
  isPaperDark,
  sliderToBaseSize,
  resolveStrokeWidthScale,
  getStrokeBaseSize
} from './canvas-helpers.js';
import { fastHypot } from '../../shared/core/helpers.js';
import {
  getPressureParams,
  computeInkStrokeWidth,
  resolveInkWidthContext,
  computeInkStrokeWidthFast,
  computeDirectionalNibFactor,
  computeTiltNorm,
  LEGACY_PRESSURE_PARAMS
} from '../tools/ink/pen-style.js';
import { getDeviceProfile, getPenCapabilities } from '../platform/profiles/index.js';
import {
  acquireClearedStrokeScratch,
  drawTaperedSegment,
  fillContinuousInkRibbon,
  fillContinuousBatchRibbon,
  fillQuadCircleInkRibbon,
  fillQuadCircleBatchRibbon,
  fillConstantWidthRibbonPass
} from './ink-ribbon.js';
import {
  fillHybridInkRibbon,
  fillHybridBatchRibbon
} from './ink-ribbon-hybrid.js';
import { computeCumulativeOverlapPasses } from './overlap-passes.js';
import {
  computeStrokeSeed as _strokeSeed,
  renderPencilDot as _renderPencilDot,
  renderPencilIncrementalSegment as _renderPencilIncrementalSegment,
  renderPencilGraphiteStroke as _renderPencilGraphiteStroke
} from './pencil-grain.js';

const HL_JITTER_MAG = 1.2;

const _ptA = { x: 0, y: 0 };
const _ptB = { x: 0, y: 0 };
const _segCurve = { linear: false, m1x: 0, m1y: 0, m2x: 0, m2y: 0 };
const _widthCtxScratch = {};
const _batchCurveOptsScratch = {
  smoothness: 0,
  platform: 'desktop',
  caps: null,
  enableSplineCurves: true,
  curveInterpolation: 'cardinal',
  curveTension: 0.5,
  captureScale: 1,
  physicalDensityRatio: null,
  disableVisualFilters: false,
  disableZeroSparseCurve: false,
  rollingTailRedraw: false
};
const _curveResolveOverrideScratch = {
  physicalDensityRatio: null,
  enableSplineCurves: undefined,
  curveInterpolation: undefined,
  curveTension: undefined,
  disableVisualFilters: undefined
};
let _batchPenWidths = new Float32Array(256);
let _batchPencilPressures = new Float32Array(256);

function _ensureBatchPenWidthsCap(needed) {
  if (needed <= _batchPenWidths.length) return _batchPenWidths;
  let nextCap = _batchPenWidths.length * 2;
  while (nextCap < needed) nextCap *= 2;
  _batchPenWidths = new Float32Array(nextCap);
  return _batchPenWidths;
}

function _ensureBatchPencilPressuresCap(needed) {
  if (needed <= _batchPencilPressures.length) return _batchPencilPressures;
  let nextCap = _batchPencilPressures.length * 2;
  while (nextCap < needed) nextCap *= 2;
  _batchPencilPressures = new Float32Array(nextCap);
  return _batchPencilPressures;
}

function getTiltNorm(pt) {
  if (!pt || (!pt.tiltX && !pt.tiltY)) return 0;
  return computeTiltNorm(pt);
}

function _resolveCaptureScale(stroke) {
  return (stroke && Number.isFinite(stroke.captureScale) && stroke.captureScale > 0)
    ? stroke.captureScale
    : 1.0;
}

function _resolveWidthScale(stroke) {
  return resolveStrokeWidthScale(stroke);
}

function getSpeedNorm(pt, captureScale = 1.0, enableSpeed = true) {
  if (!enableSpeed || !pt || !pt.speed) return 0;
  return Math.min(1, (pt.speed * captureScale) / 8);
}

export function computeDynamicExitTaper(
  pts,
  idx,
  tool,
  includeExit = true,
  nOverride = null,
  captureScale = 1.0,
  dynamicEntry = false
) {
  const n = Array.isArray(pts) ? pts.length : (nOverride || 0);
  if (tool !== 'pen' || n < 5) return 1.0;
  if (idx === 0 || idx === 1) {
    if (!dynamicEntry || !Array.isArray(pts)) {
      return idx === 0 ? 0.86 : 0.94;
    }
    const cs = Number.isFinite(captureScale) && captureScale > 0 ? captureScale : 1.0;
    const p0 = pts[0];
    const p1 = pts[1];
    const p2 = pts[2];
    const s0 = Number.isFinite(p0?.speed) ? p0.speed : 0;
    const s1 = Number.isFinite(p1?.speed) ? p1.speed : 0;
    const s2 = Number.isFinite(p2?.speed) ? p2.speed : 0;
    const peakSpeed = Math.max(s1, s2 * 0.85, s0) * cs;
    let speedFactor;
    if (peakSpeed > 0) {
      speedFactor = Math.min(1, peakSpeed / 9.0);
    } else {
      const startDist = fastHypot((p1?.x || 0) - (p0?.x || 0), (p1?.y || 0) - (p0?.y || 0)) * cs;
      speedFactor = startDist > 2.0 ? Math.min(1, (startDist - 1.5) / 14.0) : 0;
    }

    const pRefA = Number.isFinite(p2?.pressure) ? p2.pressure : 0.5;
    const pRefB = Number.isFinite(pts[3]?.pressure) ? pts[3].pressure : pRefA;
    const pAnchor = Math.max(pRefA, pRefB);
    const pTip = Number.isFinite(p0?.pressure) ? p0.pressure : pAnchor;
    const pPostTip = Number.isFinite(p1?.pressure) ? p1.pressure : pTip;
    const pStartMin = Math.min(pTip, pPostTip);
    const relRise = pAnchor > pStartMin
      ? Math.min(1, (pAnchor - pStartMin) / Math.max(0.12, pAnchor))
      : 0;

    const intensity = Math.min(1, Math.max(0, speedFactor * 0.65 + relRise * 0.45));
    const anchorWeight = Math.min(1, Math.max(0.32, (pAnchor - 0.02) / 0.16));
    const effIntensity = intensity * anchorWeight;

    return idx === 0
      ? 0.96 - 0.48 * effIntensity
      : 0.98 - 0.24 * effIntensity;
  }
  if (!includeExit || idx < n - 3) return 1.0;

  if (!Array.isArray(pts)) {
    if (idx === n - 1) return 0.84;
    if (idx === n - 2) return 0.94;
    return 1.0;
  }

  const cs = Number.isFinite(captureScale) && captureScale > 0 ? captureScale : 1.0;
  const pLast = pts[n - 1];
  const pPrev = pts[n - 2];
  const sLast = Number.isFinite(pLast?.speed) ? pLast.speed : 0;
  const sPrev = Number.isFinite(pPrev?.speed) ? pPrev.speed : 0;
  const peakSpeed = Math.max(sLast, sPrev * 0.9) * cs;

  let speedFactor;
  if (peakSpeed > 0) {
    speedFactor = Math.min(1, peakSpeed / 9.0);
  } else {
    const endDist = fastHypot((pLast?.x || 0) - (pPrev?.x || 0), (pLast?.y || 0) - (pPrev?.y || 0)) * cs;
    speedFactor = endDist > 2.0 ? Math.min(1, (endDist - 1.5) / 14.0) : 0;
  }

  const pRefA = Number.isFinite(pts[n - 4]?.pressure) ? pts[n - 4].pressure : 0.5;
  const pRefB = Number.isFinite(pts[n - 3]?.pressure) ? pts[n - 3].pressure : pRefA;
  const pAnchor = Math.max(pRefA, pRefB);
  const pTip = Number.isFinite(pLast?.pressure) ? pLast.pressure : pAnchor;
  const pPreTip = Number.isFinite(pPrev?.pressure) ? pPrev.pressure : pTip;
  const pEndMin = Math.min(pTip, pPreTip);
  const relDrop = pAnchor > pEndMin
    ? Math.min(1, (pAnchor - pEndMin) / Math.max(0.12, pAnchor))
    : 0;

  const intensity = Math.min(1, Math.max(0, speedFactor * 0.62 + relDrop * 0.52));
  const anchorWeight = Math.min(1, Math.max(0.28, (pAnchor - 0.02) / 0.16));
  const effIntensity = intensity * anchorWeight;

  if (idx === n - 1) return 0.96 - 0.58 * effIntensity;
  if (idx === n - 2) return 0.98 - 0.32 * effIntensity;
  if (idx === n - 3) return 1.00 - 0.12 * effIntensity;
  return 1.0;
}

function getTaper(idx, n, tool, includeExit = true, pts = null, captureScale = 1.0, dynamicEntry = false) {
  return computeDynamicExitTaper(pts, idx, tool, includeExit, n, captureScale, dynamicEntry);
}

function getPointNibFactor(pts, idx, tool, minSpanPx = 0, enableDirectionalNib = true) {
  if (!enableDirectionalNib || tool !== 'pen' || !pts || pts.length < 2) return 1.0;
  const n = pts.length;
  let i0 = idx > 0 ? idx - 1 : 0;
  let i1 = idx < n - 1 ? idx + 1 : n - 1;
  if (minSpanPx > 0) {
    const minSpanSq = minSpanPx * minSpanPx;
    let steps = 0;
    while (steps < 14 && (i0 > 0 || i1 < n - 1)) {
      const dx = pts[i1].x - pts[i0].x;
      const dy = pts[i1].y - pts[i0].y;
      if (dx * dx + dy * dy >= minSpanSq) break;
      if (i0 > 0) i0--;
      if (i1 < n - 1) i1++;
      steps++;
    }
  }
  const twistDeg = Number.isFinite(pts[idx]?.twist) ? pts[idx].twist : 0;
  return computeDirectionalNibFactor(pts[i1].x - pts[i0].x, pts[i1].y - pts[i0].y, tool, twistDeg);
}

function _jitterAt(seed, i) {
  let s = (seed + i * 2654435761) >>> 0;
  s = (s * 1664525 + 1013904223) >>> 0;
  return (s / 0xFFFFFFFF) * 2 - 1;
}

function _ensureJitterCache(stroke) {
  const n = stroke.points.length;
  if (!stroke._jitterOffsets || stroke._jitterOffsets.length < n) {
    const old = stroke._jitterOffsets || new Float32Array(0);
    const size = Math.max(n, old.length * 2 || 64);
    const next = new Float32Array(size);
    next.set(old);
    const seed = _strokeSeed(stroke);
    for (let i = old.length; i < size; i++) {
      next[i] = _jitterAt(seed, i);
    }
    setNonEnumerable(stroke, '_jitterOffsets', next);
  }
  return stroke._jitterOffsets;
}

/**
 * Ritorna array di {x, y} con jitter perpendicolare applicato per
 * highlighter. Per gli altri tool ritorna i punti originali.
 */
export function getDisplayPoints(stroke) {
  const pts = stroke.points;
  if (stroke.tool !== 'highlighter' || pts.length < 2) return pts;
  const n = pts.length;
  const widthScale = _resolveWidthScale(stroke);
  const prevLen = stroke._hlPtsLen || 0;
  let out = stroke._hlPts;
  if (Array.isArray(out) && prevLen === n && out.length === n && stroke._hlWidthScale === widthScale) {
    return out;
  }

  const jitter = _ensureJitterCache(stroke);
  let startIdx = 0;
  if (Array.isArray(out) && prevLen >= 2 && n > prevLen && out.length === prevLen && stroke._hlWidthScale === widthScale) {
    startIdx = prevLen - 1;
    out.length = n;
  } else {
    out = new Array(n);
    setNonEnumerable(stroke, '_hlPts', out);
  }

  const jitterMag = HL_JITTER_MAG * widthScale;
  for (let i = startIdx; i < n; i++) {
    const p = pts[i];
    let dx, dy;
    if (i === 0) { dx = pts[1].x - p.x; dy = pts[1].y - p.y; }
    else if (i === n - 1) { dx = p.x - pts[i - 1].x; dy = p.y - pts[i - 1].y; }
    else { dx = pts[i + 1].x - pts[i - 1].x; dy = pts[i + 1].y - pts[i - 1].y; }
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 0.001) {
      if (out[i]) { out[i].x = p.x; out[i].y = p.y; }
      else out[i] = { x: p.x, y: p.y };
      continue;
    }
    const nx = -dy / len, ny = dx / len;
    const mag = jitter[i] * jitterMag;
    if (out[i]) {
      out[i].x = p.x + nx * mag;
      out[i].y = p.y + ny * mag;
    } else {
      out[i] = { x: p.x + nx * mag, y: p.y + ny * mag };
    }
  }
  setNonEnumerable(stroke, '_hlPtsLen', n);
  setNonEnumerable(stroke, '_hlWidthScale', widthScale);
  return out;
}

export function computeStrokeWidth(
  tool,
  rawSize,
  pressure,
  tiltNorm = 0,
  speedNorm = 0,
  taper = 1.0,
  precomputedBaseSize = null,
  inkParams = null
) {
  const baseSize = precomputedBaseSize !== null ? precomputedBaseSize : sliderToBaseSize(rawSize);
  return computeInkStrokeWidth(
    tool,
    baseSize,
    pressure,
    tiltNorm,
    speedNorm,
    taper,
    inkParams || getPressureParams()
  );
}

export function _buildLineDash(style, baseSize) {
  if (!style || style === 'solid') return null;
  const s = Math.max(0.8, baseSize);
  if (style === 'dashed')        return [s * 4, s * 3];
  if (style === 'dashed-large')  return [s * 9, s * 6];
  if (style === 'dotted')        return [0.1, s * 3];
  if (style === 'dash-dot')      return [s * 4, s * 2, 0.1, s * 2];
  return null;
}

function getStrokeStyle(stroke, isDark) {
  const normDark = Boolean(isDark);
  const widthScale = _resolveWidthScale(stroke);
  const cache = stroke._styleCache;
  if (
    cache &&
    cache.isDark === normDark &&
    cache.widthScale === widthScale &&
    cache.tool === stroke.tool &&
    cache.color === stroke.color &&
    cache.size === stroke.size &&
    cache.style === stroke.style
  ) {
    return cache;
  }

  let strokeStyle, fillStyle, gco;
  if (stroke.tool === 'highlighter') {
    gco = 'source-over';
    strokeStyle = stroke.color;
    fillStyle = stroke.color;
  } else if (stroke.tool === 'pencil') {
    gco = 'source-over';
    const c = hexToRgbA(getEffectiveColor(stroke.color, normDark), 0.78);
    strokeStyle = c; fillStyle = c;
  } else {
    gco = 'source-over';
    const c = getEffectiveColor(stroke.color, normDark);
    strokeStyle = c; fillStyle = c;
  }

  const lineDash = _buildLineDash(stroke.style, getStrokeBaseSize(stroke));

  const result = {
    isDark: normDark,
    widthScale,
    tool: stroke.tool,
    color: stroke.color,
    size: stroke.size,
    style: stroke.style,
    strokeStyle,
    fillStyle,
    gco,
    lineDash
  };
  setNonEnumerable(stroke, '_styleCache', result);
  return result;
}

function setupStrokeStyle(ctx, stroke, forceTargetDark) {
  const s = getStrokeStyle(stroke, forceTargetDark);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalCompositeOperation = s.gco;
  ctx.strokeStyle = s.strokeStyle;
  ctx.fillStyle = s.fillStyle;
}

function canUnifyFill(tool) { return tool === 'pen' || tool === 'marker'; }
function canUnifyFillIncremental(tool) { return tool === 'pen' || tool === 'marker' || tool === 'pencil'; }

export function getStrokeSmoothness(stroke) {
  return (stroke && Number.isFinite(stroke.smoothing)) ? stroke.smoothing : state.smoothing;
}

export function renderStrokeDot(ctx, dpr, stroke, inkDark, {
  applyHighlighterComposite = true,
  applyOpacity = true,
  offsetX = 0,
  offsetY = 0,
  preserveTransform = false
} = {}) {
  const pts = stroke?.points;
  if (!ctx || !pts || pts.length === 0) return;
  const pt = pts[0];
  const opacity = applyOpacity && stroke.opacity != null ? stroke.opacity : 1.0;

  ctx.save();
  if (!preserveTransform) {
    ctx.setTransform(dpr || 1, 0, 0, dpr || 1, -(offsetX || 0) * (dpr || 1), -(offsetY || 0) * (dpr || 1));
  }

  const widthScale = _resolveWidthScale(stroke);
  const minFloorScale = Math.min(1, widthScale);

  if (stroke.tool === 'highlighter') {
    if (applyHighlighterComposite) {
      ctx.globalCompositeOperation = inkDark ? 'screen' : 'multiply';
      ctx.globalAlpha = opacity;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1.0;
    }
    ctx.fillStyle = stroke.color;
    const baseSize = getStrokeBaseSize(stroke);
    const w = baseSize * 4.0;
    ctx.beginPath(); ctx.arc(pt.x, pt.y, Math.max(w / 2, 0.6 * minFloorScale), 0, Math.PI * 2); ctx.fill();
  } else if (stroke.tool === 'pencil') {
    const baseSize = getStrokeBaseSize(stroke);
    const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
    const cs = _resolveCaptureScale(stroke);
    const w = computeStrokeWidth('pencil', stroke.size, pt.pressure, getTiltNorm(pt), getSpeedNorm(pt, cs), 1.0, baseSize, inkParams);
    _renderPencilDot(ctx, pt, w, getEffectiveColor(stroke.color, inkDark), opacity, _strokeSeed(stroke), widthScale, stroke.pencilHardness);
  } else {
    setupStrokeStyle(ctx, stroke, inkDark);
    ctx.globalAlpha = opacity;
    const baseSize = getStrokeBaseSize(stroke);
    const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
    const minRenderWidth = (stroke?._deviceProfile || getDeviceProfile(state.platform?.family)).pressure.minRenderWidthPx * minFloorScale;
    const minDotWidth = Math.max(minRenderWidth, 0.72 * minFloorScale);
    const cs = _resolveCaptureScale(stroke);
    const w = Math.max(minDotWidth, computeStrokeWidth(stroke.tool, stroke.size, pt.pressure, getTiltNorm(pt), getSpeedNorm(pt, cs), 1.0, baseSize, inkParams));
    ctx.beginPath(); ctx.arc(pt.x, pt.y, w / 2, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

export function computeStrokePointWidth(stroke, pt) {
  const baseSize = getStrokeBaseSize(stroke);
  const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
  const cs = _resolveCaptureScale(stroke);
  return computeStrokeWidth(
    stroke.tool,
    stroke.size,
    pt.pressure,
    getTiltNorm(pt),
    getSpeedNorm(pt, cs),
    1.0,
    baseSize,
    inkParams
  );
}

export function computeAverageStrokeWidth(stroke) {
  const pts = stroke?.points || [];
  const n = pts.length;
  const minFloorScale = Math.min(1, _resolveWidthScale(stroke));
  if (n === 0) return 0.6 * minFloorScale;
  const baseSize = getStrokeBaseSize(stroke);
  const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
  const cs = _resolveCaptureScale(stroke);
  let sumW = 0;
  for (let i = 0; i < n; i++) {
    const pt = pts[i];
    sumW += computeStrokeWidth(
      stroke.tool,
      stroke.size,
      pt.pressure,
      getTiltNorm(pt),
      getSpeedNorm(pt, cs),
      1.0,
      baseSize,
      inkParams
    );
  }
  return Math.max(0.6 * minFloorScale, sumW / n);
}

export function invalidateStrokeLiveWidths(stroke) {
  if (!stroke || typeof stroke !== 'object') return;
  if (stroke._liveWidths !== undefined && stroke._liveWidths !== null) {
    setNonEnumerable(stroke, '_liveWidths', null);
  }
  if (stroke._renderVectorsCache !== undefined && stroke._renderVectorsCache !== null) {
    dropEditGeometry(stroke._renderVectorsCache.widths);
    setNonEnumerable(stroke, '_renderVectorsCache', null);
  }
}

export function invalidateStrokeRenderVectors(stroke) {
  if (!stroke || typeof stroke !== 'object') return;
  if (stroke._renderVectorsCache !== undefined && stroke._renderVectorsCache !== null) {
    dropEditGeometry(stroke._renderVectorsCache.widths);
    setNonEnumerable(stroke, '_renderVectorsCache', null);
  }
}

function _ensureLiveBaseWidths(stroke, baseSize, inkParams, captureScale = 1.0, widthScale = 1.0, enableSpeed = true) {
  const pts = stroke?.points;
  const n = pts ? pts.length : 0;
  const speedFlag = enableSpeed !== false;
  let cache = stroke?._liveWidths;
  if (
    !cache ||
    cache.ptsRef !== pts ||
    cache.tool !== stroke.tool ||
    cache.size !== stroke.size ||
    cache.inkParamsRef !== inkParams ||
    cache.captureScale !== captureScale ||
    cache.widthScale !== widthScale ||
    cache.enableSpeed !== speedFlag ||
    cache.len > n
  ) {
    const reuseBuf = (cache && cache.baseWidths instanceof Float64Array)
      ? cache.baseWidths
      : new Float64Array(Math.max(128, n));
    cache = {
      ptsRef: pts,
      tool: stroke.tool,
      size: stroke.size,
      inkParamsRef: inkParams,
      captureScale,
      widthScale,
      enableSpeed: speedFlag,
      len: 0,
      baseWidths: reuseBuf
    };
    if (stroke && typeof stroke === 'object') {
      setNonEnumerable(stroke, '_liveWidths', cache);
    }
  }
  let baseWidths = cache.baseWidths;
  if (baseWidths.length < n) {
    let nextCap = Math.max(128, baseWidths.length * 2);
    while (nextCap < n) nextCap *= 2;
    const grown = new Float64Array(nextCap);
    if (cache.len > 0) grown.set(baseWidths.subarray(0, cache.len));
    baseWidths = grown;
    cache.baseWidths = grown;
  }
  if (cache.len < n) {
    const wCtx = resolveInkWidthContext(stroke.tool, baseSize, inkParams, _widthCtxScratch);
    for (let i = cache.len; i < n; i++) {
      const pt = pts[i];
      baseWidths[i] = computeInkStrokeWidthFast(
        wCtx,
        pt.pressure,
        getTiltNorm(pt),
        getSpeedNorm(pt, captureScale, speedFlag),
        1.0
      );
    }
    cache.len = n;
  }
  return baseWidths;
}

// The compactor returns an ordered subset of the original point objects.
// Base widths are point-local. Neighbour-dependent taper, nib and smoothing
// must still run on the new sequence. Never carry widths across a fitted curve.
export function remapCompactedWidths(cache, original, retained) {
  if (!cache || cache.ptsRef !== original || cache.len > original.length ||
      cache.len > cache.baseWidths.length || !retained.length) return null;
  let src = 0;
  let dst = 0;
  while (src < cache.len && dst < retained.length) {
    if (original[src] === retained[dst]) {
      cache.baseWidths[dst++] = cache.baseWidths[src];
    }
    src++;
  }
  if (!dst || (dst < retained.length && cache.len === original.length)) return null;
  cache.len = dst;
  cache.ptsRef = retained;
  return cache;
}

export function computeFullStrokePointsAndWidths(
  stroke,
  platformFamily = state.platform?.family,
  _defaultSmoothing = state.smoothing,
  opts = null
) {
  const pts = stroke?.points || [];
  const profile = opts?.profile ||
    ((platformFamily === state.platform?.family && stroke?._deviceProfile) ? stroke._deviceProfile : getDeviceProfile(platformFamily));
  const resolvedPlatform = profile.family;
  const captureScale = _resolveCaptureScale(stroke);
  const widthScale = _resolveWidthScale(stroke);
  const minFloorScale = Math.min(1, widthScale);
  const minRenderWidth = profile.pressure.minRenderWidthPx * minFloorScale;
  const rawNibSpan = profile.rendering.nibTangentMinSpanPx || 0;
  const nibMinSpan = rawNibSpan > 0 ? (rawNibSpan / Math.max(0.35, captureScale)) : 0;
  const hasSavedSmoothing = Boolean(stroke && Number.isFinite(stroke.smoothing));
  const toolSmoothness = hasSavedSmoothing ? stroke.smoothing : 0;
  const defaultAlgo = normalizeSmoothingAlgorithm(
    opts?.defaultSmoothingAlgorithm || state.smoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM
  );
  const algo = normalizeSmoothingAlgorithm(stroke?.smoothingAlgorithm || defaultAlgo);
  const pipeCfg = getInkPipelineConfig();
  const disableVisualFilters = opts?.disableVisualFilters !== undefined
    ? Boolean(opts.disableVisualFilters)
    : Boolean(pipeCfg.disableVisualFilters);
  const enablePostSmoothing = disableVisualFilters
    ? false
    : (opts?.enablePostSmoothing != null
        ? Boolean(opts.enablePostSmoothing)
        : pipeCfg.enablePostSmoothing);
  const enableZoomOutPostSmoothing = disableVisualFilters
    ? false
    : (opts?.enableZoomOutPostSmoothing != null
        ? Boolean(opts.enableZoomOutPostSmoothing)
        : pipeCfg.enableZoomOutPostSmoothing !== false);
  const enableDiagonalWobbleFilter = disableVisualFilters
    ? false
    : (opts?.enableDiagonalWobbleFilter != null
        ? Boolean(opts.enableDiagonalWobbleFilter)
        : pipeCfg.enableDiagonalWobbleFilter === true);
  const rawDiagStrength = opts?.diagonalWobbleStrength !== undefined
    ? opts.diagonalWobbleStrength
    : state.settings?.diagonalWobbleStrength;
  const diagonalWobbleStrength = normalizeDiagonalWobbleStrength(rawDiagStrength);
  const enableWidthSmoothing = disableVisualFilters
    ? false
    : (opts?.enableWidthSmoothing != null
        ? Boolean(opts.enableWidthSmoothing)
        : pipeCfg.enableWidthSmoothing !== false);
  const rawWidthSmoothStrength = opts?.widthSmoothingStrength !== undefined
    ? opts.widthSmoothingStrength
    : state.settings?.widthSmoothingStrength;
  const widthSmoothingStrength = normalizeWidthSmoothingStrength(rawWidthSmoothStrength);
  const rawLegacyStrength = opts?.legacySmoothingStrength !== undefined
    ? opts.legacySmoothingStrength
    : state.settings?.legacySmoothingStrength;
  const legacyStrengthPct = rawLegacyStrength != null
    ? normalizeLegacySmoothingStrength(rawLegacyStrength)
    : (hasSavedSmoothing ? 0 : DEFAULT_LEGACY_SMOOTHING_STRENGTH);
  const isUnbakedLegacy = Boolean(stroke && stroke.postBaked !== true && !stroke.isShape);
  const applyLegacyOpt = Boolean(enablePostSmoothing && isUnbakedLegacy);
  const smoothness = disableVisualFilters
    ? 0
    : (applyLegacyOpt
        ? (hasSavedSmoothing
            ? (legacyStrengthPct > 0 ? Math.max(toolSmoothness, legacyStrengthPct / 100) : toolSmoothness)
            : (legacyStrengthPct / 100))
        : toolSmoothness);
  const physicalDensityRatio = opts?.physicalDensityRatio ?? state.platform?.physicalDensityRatio ?? null;
  const skipPostSmooth = Boolean(
    disableVisualFilters ||
    opts?.skipPostSmooth ||
    stroke?._postSmoothPending ||
    stroke?.postBaked === true ||
    !enablePostSmoothing
  );
  const renderPts = skipPostSmooth
    ? pts
    : getPostSmoothedStrokePoints(stroke, smoothness, resolvedPlatform, algo, {
        enableDiagonalWobbleFilter,
        diagonalWobbleStrength,
        enableZoomOutPostSmoothing,
        physicalDensityRatio
      });
  const rn = renderPts.length;
  const baseSize = getStrokeBaseSize(stroke);
  const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;

  const smoothKey = Math.round((Number.isFinite(smoothness) ? smoothness : 0) * 100);
  const dwKey = enableDiagonalWobbleFilter ? diagonalWobbleStrength : -1;
  const legKey = applyLegacyOpt ? legacyStrengthPct : 0;
  const prKey = Math.round((Number.isFinite(physicalDensityRatio) ? physicalDensityRatio : 1) * 100);
  const csKey = Math.round(captureScale * 100);
  const wsKey = Math.round(widthScale * 10000);
  const enableDynamicEntryTaper = !disableVisualFilters && (
    opts?.enableDynamicEntryTaper !== undefined
      ? Boolean(opts.enableDynamicEntryTaper)
      : Boolean(pipeCfg.enableDynamicEntryTaper)
  );
  const enableSpeedWidthModulation = opts?.enableSpeedWidthModulation !== undefined
    ? Boolean(opts.enableSpeedWidthModulation)
    : pipeCfg.enableSpeedWidthModulation !== false;
  const enableDirectionalNib = opts?.enableDirectionalNib !== undefined
    ? Boolean(opts.enableDirectionalNib)
    : pipeCfg.enableDirectionalNib !== false;
  const wSmKey = enableWidthSmoothing ? widthSmoothingStrength : -1;
  const flagsMask =
    (skipPostSmooth ? 1 : 0) |
    (enableZoomOutPostSmoothing ? 2 : 0) |
    (stroke?.postBaked === true ? 4 : 0) |
    (disableVisualFilters ? 8 : 0) |
    (enableDynamicEntryTaper ? 16 : 0) |
    (enableSpeedWidthModulation ? 32 : 0) |
    (enableDirectionalNib ? 64 : 0) |
    (stroke?.isShape ? 128 : 0);
  const cachedVec = stroke?._renderVectorsCache;
  if (
    cachedVec &&
    cachedVec.flagsMask === flagsMask &&
    cachedVec.ptsRef === pts &&
    cachedVec.ptsLen === pts.length &&
    cachedVec.renderPtsRef === renderPts &&
    cachedVec.inkParamsRef === inkParams &&
    cachedVec.widths.length === rn &&
    cachedVec.platform === resolvedPlatform &&
    cachedVec.algo === algo &&
    cachedVec.tool === stroke.tool &&
    cachedVec.size === stroke.size &&
    cachedVec.smoothKey === smoothKey &&
    cachedVec.dwKey === dwKey &&
    cachedVec.legKey === legKey &&
    cachedVec.prKey === prKey &&
    cachedVec.csKey === csKey &&
    cachedVec.wsKey === wsKey &&
    cachedVec.wSmKey === wSmKey
  ) {
    return {
      profile,
      minRenderWidth,
      nibMinSpan,
      smoothness,
      renderPts,
      widths: cachedVec.widths,
      smoothedPressures: cachedVec.smoothedPressures || null,
      baseSize,
      inkParams
    };
  }

  const liveCache = stroke?._liveWidths;
  const canReuseLiveBase = (
    renderPts === pts &&
    liveCache &&
    liveCache.ptsRef === pts &&
    liveCache.tool === stroke.tool &&
    liveCache.size === stroke.size &&
    liveCache.inkParamsRef === inkParams &&
    liveCache.captureScale === captureScale &&
    liveCache.widthScale === widthScale &&
    liveCache.enableSpeed === enableSpeedWidthModulation &&
    liveCache.len > 0 && liveCache.len <= rn
  );
  // Pointer-up may append a final sample after the last incremental draw.
  const liveBaseWidths = !canReuseLiveBase ? null : liveCache.len === rn
    ? liveCache.baseWidths
    : _ensureLiveBaseWidths(stroke, baseSize, inkParams, captureScale, widthScale, enableSpeedWidthModulation);

  const widths = new Float32Array(rn);
  const isPen = stroke.tool === 'pen';
  if (liveBaseWidths && !isPen) {
    for (let i = 0; i < rn; i++) {
      const wVal = liveBaseWidths[i];
      widths[i] = wVal > minRenderWidth ? wVal : minRenderWidth;
    }
  } else if (liveBaseWidths && isPen) {
    const wCtx = resolveInkWidthContext('pen', baseSize, inkParams, _widthCtxScratch);
    for (let i = 0; i < rn; i++) {
      const taper = getTaper(i, rn, 'pen', true, renderPts, captureScale, enableDynamicEntryTaper);
      let wRaw;
      if (taper === 1.0) {
        wRaw = liveBaseWidths[i];
      } else {
        const pt = renderPts[i];
        wRaw = computeInkStrokeWidthFast(
          wCtx,
          pt.pressure,
          getTiltNorm(pt),
          getSpeedNorm(pt, captureScale, enableSpeedWidthModulation),
          taper
        );
      }
      const wOut = wRaw * getPointNibFactor(renderPts, i, 'pen', nibMinSpan, enableDirectionalNib);
      widths[i] = wOut > minRenderWidth ? wOut : minRenderWidth;
    }
  } else {
    const wCtx = resolveInkWidthContext(stroke.tool, baseSize, inkParams, _widthCtxScratch);
    for (let i = 0; i < rn; i++) {
      const pt = renderPts[i];
      const wRaw = computeInkStrokeWidthFast(
        wCtx,
        pt.pressure,
        getTiltNorm(pt),
        getSpeedNorm(pt, captureScale, enableSpeedWidthModulation),
        getTaper(i, rn, stroke.tool, true, renderPts, captureScale, enableDynamicEntryTaper)
      );
      const wOut = wRaw * getPointNibFactor(renderPts, i, stroke.tool, nibMinSpan, enableDirectionalNib);
      widths[i] = wOut > minRenderWidth ? wOut : minRenderWidth;
    }
  }

  const isZoomOutCapture = captureScale < 0.90;
  if (
    enableWidthSmoothing &&
    !stroke.isShape &&
    rn >= 6 &&
    (stroke.tool === 'pen' || stroke.tool === 'marker' || stroke.tool === 'pencil')
  ) {
    applyStrokeWidthSmoothing(
      widths,
      2,
      rn - 4,
      widthSmoothingStrength,
      minRenderWidth,
      isZoomOutCapture
    );
  }

  let smoothedPressures = null;
  if (
    stroke.tool === 'pencil' &&
    enableWidthSmoothing &&
    !stroke.isShape &&
    rn >= 6 &&
    widthSmoothingStrength > 0
  ) {
    smoothedPressures = new Float32Array(rn);
    for (let i = 0; i < rn; i++) {
      const rp = renderPts[i].pressure;
      smoothedPressures[i] = rp != null ? (rp < 0.005 ? 0.005 : (rp > 1.0 ? 1.0 : rp)) : 0.5;
    }
    applyStrokePressureSmoothing(
      smoothedPressures,
      2,
      rn - 4,
      widthSmoothingStrength,
      isZoomOutCapture
    );
  }

  if (stroke && typeof stroke === 'object') {
    if (cachedVec) dropEditGeometry(cachedVec.widths);
    setNonEnumerable(stroke, '_renderVectorsCache', {
      flagsMask,
      platform: resolvedPlatform,
      algo,
      tool: stroke.tool,
      size: stroke.size,
      smoothKey,
      dwKey,
      legKey,
      prKey,
      csKey,
      wsKey,
      wSmKey,
      ptsRef: pts,
      ptsLen: pts.length,
      renderPtsRef: renderPts,
      inkParamsRef: inkParams,
      widths,
      smoothedPressures
    });
  }

  return {
    profile,
    minRenderWidth,
    nibMinSpan,
    smoothness,
    renderPts,
    widths,
    smoothedPressures,
    baseSize,
    inkParams
  };
}

export function _drawRawVertexMarkers(ctx, pts, fromIdx, toIdx, refWidth = 2.0, forceTargetDark = false) {
  if (!ctx || !pts || toIdx <= fromIdx) return;
  const rOuter = Math.max(0.95, Math.min(2.1, refWidth * 0.36));
  const rInner = rOuter * 0.62;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 0.92;
  ctx.fillStyle = forceTargetDark ? '#ffffff' : '#0f172a';
  ctx.beginPath();
  for (let i = fromIdx; i < toIdx; i++) {
    const p = pts[i];
    if (!p) continue;
    ctx.moveTo(p.x + rOuter, p.y);
    ctx.arc(p.x, p.y, rOuter, 0, Math.PI * 2);
  }
  ctx.fill();

  ctx.fillStyle = '#f97316';
  ctx.beginPath();
  for (let i = fromIdx; i < toIdx; i++) {
    const p = pts[i];
    if (!p) continue;
    ctx.moveTo(p.x + rInner, p.y);
    ctx.arc(p.x, p.y, rInner, 0, Math.PI * 2);
  }
  ctx.fill();
  ctx.restore();
}

function _renderRawStrokeDebug(ctx, stroke, forceTargetDark, overrideColor, opts) {
  const pts = stroke.points;
  const n = pts.length;
  if (n < 1) return;

  const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
  const opaqueStroke = !!(opts && opts.opaqueStroke);
  const effAlpha = opaqueStroke ? 1.0 : opacity;
  const baseSize = getStrokeBaseSize(stroke);
  const widthScale = _resolveWidthScale(stroke);
  const minFloorScale = Math.min(1, widthScale);
  const rawLineW = stroke.tool === 'highlighter'
    ? Math.max(1 * minFloorScale, baseSize * 4.0)
    : Math.max(0.65 * minFloorScale, baseSize);

  ctx.save();
  if (overrideColor) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = overrideColor;
    ctx.fillStyle = overrideColor;
    ctx.globalAlpha = effAlpha;
  } else {
    setupStrokeStyle(ctx, stroke, forceTargetDark);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalAlpha = effAlpha;
  }

  if (n === 1) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, rawLineW * 0.5, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.lineWidth = rawLineW;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < n; i++) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.stroke();
  }
  ctx.restore();

  if (!overrideColor) {
    _drawRawVertexMarkers(ctx, pts, 0, n, rawLineW, forceTargetDark);
  }
}

// One synchronous commit can paint several tiles and the overview. Retain the
// page-space fills only for that commit, preserving separate passes at corners.
// Transforms, clipping, opacity and compositing are still applied per surface.
class RibbonPathRecorder {
  cost = 0;
  paths = [];
  beginPath() { this.path = new Path2D(); }
  moveTo(x, y) { this.cost += 32; this.path.moveTo(x, y); }
  lineTo(x, y) { this.cost += 32; this.path.lineTo(x, y); }
  arc(x, y, r, a, b, ccw = false) { this.cost += 192; this.path.arc(x, y, r, a, b, ccw); }
  closePath() { this.path.closePath(); }
  fill() { this.paths.push(this.path); }
}

export function renderFullStroke(ctx, stroke, forceTargetDark, overrideColor = null, opts = null) {
  const pts = stroke.points;
  const n = pts.length;
  if (n < 1) return;

  const pipeCfg = getInkPipelineConfig();
  const disableVisualFilters = opts?.disableVisualFilters !== undefined
    ? Boolean(opts.disableVisualFilters)
    : Boolean(pipeCfg.disableVisualFilters);
  if (disableVisualFilters) {
    _renderRawStrokeDebug(ctx, stroke, forceTargetDark, overrideColor, opts);
    return;
  }

  const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
  const styleInfo = getStrokeStyle(stroke, forceTargetDark);
  if (styleInfo.lineDash && stroke.tool !== 'highlighter' && !overrideColor) {
    _renderDashedStroke(ctx, stroke, styleInfo, forceTargetDark, opacity);
    return;
  }

  if (stroke.tool === 'highlighter' && !overrideColor) {
    const jittered = getDisplayPoints(stroke);
    const widthScale = _resolveWidthScale(stroke);
    const baseSize = getStrokeBaseSize(stroke);
    const lineWidth = Math.max(1 * Math.min(1, widthScale), baseSize * 4.0);
    const opaqueHL = !!(opts && opts.opaqueHighlighter);
    ctx.save();
    ctx.globalCompositeOperation = opaqueHL ? 'source-over' : (forceTargetDark ? 'screen' : 'multiply');
    ctx.globalAlpha = opaqueHL ? ((opts && opts.opaqueAlpha != null) ? opts.opaqueAlpha : 1.0) : opacity;
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = lineWidth;
    if (n === 1) {
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    } else if (!opaqueHL && stroke.cumulativeOverlap) {
      const passes = computeCumulativeOverlapPasses(
        n,
        i => jittered[i].x,
        i => jittered[i].y,
        () => lineWidth * 0.5
      );
      for (let pIdx = 0; pIdx < passes.length; pIdx++) {
        const pass = passes[pIdx];
        fillConstantWidthRibbonPass(
          ctx,
          jittered,
          pass.start,
          pass.end,
          lineWidth * 0.5,
          pass.roundStart,
          pass.roundEnd
        );
      }
    } else {
      ctx.beginPath();
      ctx.moveTo(jittered[0].x, jittered[0].y);
      for (let i = 1; i < n; i++) ctx.lineTo(jittered[i].x, jittered[i].y);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  if (n === 1) {
    const pt = pts[0];
    const widthScale = _resolveWidthScale(stroke);
    const minFloorScale = Math.min(1, widthScale);
    const minRenderWidth = getDeviceProfile(opts?.platformFamily || state.platform?.family).pressure.minRenderWidthPx * minFloorScale;
    const minDotWidth = Math.max(minRenderWidth, 0.72 * minFloorScale);
    const w = Math.max(minDotWidth, computeStrokePointWidth(stroke, pt));
    if (stroke.tool === 'pencil' && !overrideColor) {
      _renderPencilDot(ctx, pt, w, getEffectiveColor(stroke.color, forceTargetDark), opacity, _strokeSeed(stroke), widthScale, stroke.pencilHardness);
      return;
    }
    ctx.save();
    if (overrideColor) {
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = overrideColor; ctx.fillStyle = overrideColor;
    } else {
      setupStrokeStyle(ctx, stroke, forceTargetDark);
      ctx.globalAlpha = opacity;
    }
    ctx.beginPath(); ctx.arc(pt.x, pt.y, w / 2, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    return;
  }

  const platformFamily = opts?.platformFamily || state.platform?.family;
  const defaultSmoothing = opts?.defaultSmoothing != null ? opts.defaultSmoothing : state.smoothing;
  const renderCaps = opts?.caps || getPenCapabilities();
  const physicalDensityRatio = opts?.physicalDensityRatio ?? state.platform?.physicalDensityRatio ?? null;

  const {
    profile,
    minRenderWidth,
    smoothness,
    renderPts,
    widths,
    smoothedPressures
  } = computeFullStrokePointsAndWidths(stroke, platformFamily, defaultSmoothing, opts);
  const rn = renderPts.length;

  const curveOpts = resolveStrokeCurveOpts(stroke, pipeCfg, {
    ...(opts || {}),
    physicalDensityRatio
  });

  // Reuse only finalized, short local neighbours. The vector cache owns
  // points/pressure/width validity. Subdivision and curve mode are separate.
  const editKey = opts?.reuseEditGeometry && !overrideColor && !opts.fastTransient &&
      stroke !== state.currentStroke &&
      !stroke._postSmoothPending && !stroke._awaitingCommit && rn <= 2048 &&
      stroke._renderVectorsCache?.widths === widths
    ? [platformFamily, renderCaps?.perfTier, renderCaps?.refreshTier, minRenderWidth,
        smoothness, curveOpts.curveInterpolation, curveOpts.curveTension,
        curveOpts.captureScale, curveOpts.physicalDensityRatio, curveOpts.disableZeroSparseCurve,
        opts.renderDpr].join('|')
    : null;
  const opaqueStroke = !!(opts && opts.opaqueStroke);

  const normClip = (opts && opts.clipRect && typeof opts.clipRect === 'object')
    ? {
        minX: opts.clipRect.minX != null ? opts.clipRect.minX : opts.clipRect.x,
        minY: opts.clipRect.minY != null ? opts.clipRect.minY : opts.clipRect.y,
        maxX: opts.clipRect.maxX != null ? opts.clipRect.maxX : ((opts.clipRect.x || 0) + (opts.clipRect.w || 0)),
        maxY: opts.clipRect.maxY != null ? opts.clipRect.maxY : ((opts.clipRect.y || 0) + (opts.clipRect.h || 0))
      }
    : null;
  const hasValidClip = Boolean(
    normClip &&
    Number.isFinite(normClip.minX) &&
    Number.isFinite(normClip.minY) &&
    normClip.maxX > normClip.minX &&
    normClip.maxY > normClip.minY
  );

  if (stroke.tool === 'pencil' && !overrideColor) {
    const resolved = getEffectiveColor(stroke.color, forceTargetDark);
    const pencilOpts = {
      editKey, editStats: opts?.editStats, pendingDabClip: opts?.pendingDabClip,
      platformFamily,
      caps: renderCaps,
      cumulativeOverlap: Boolean(stroke.cumulativeOverlap),
      ...(smoothedPressures ? { smoothedPressures } : {}),
      ...(Number.isFinite(opts?.renderDpr) ? { renderDpr: opts.renderDpr } : {}),
      ...(opts?.fastTransient ? { fastTransient: true } : {}),
      ...(hasValidClip ? { clipRect: opts?.graphiteClip || normClip } : {}),
      ...curveOpts
    };
    const effOpacity = opaqueStroke ? 1.0 : opacity;
    if (effOpacity < 0.999) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, maxW = 1;
      for (let i = 0; i < rn; i++) {
        const p = renderPts[i];
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
        if (widths[i] > maxW) maxW = widths[i];
      }
      const pad = Math.ceil(maxW * 1.1 + 8);
      let cMinX = minX - pad;
      let cMinY = minY - pad;
      let cMaxX = maxX + pad;
      let cMaxY = maxY + pad;
      if (hasValidClip) {
        cMinX = Math.max(cMinX, normClip.minX - 2);
        cMinY = Math.max(cMinY, normClip.minY - 2);
        cMaxX = Math.min(cMaxX, normClip.maxX + 2);
        cMaxY = Math.min(cMaxY, normClip.maxY + 2);
        if (cMaxX <= cMinX || cMaxY <= cMinY) return;
      }
      const tr = typeof ctx.getTransform === 'function' ? ctx.getTransform() : { a: 1, b: 0 };
      const scale = Math.max(1, Math.min(4, fastHypot(tr.a || 1, tr.b || 0) || 1));
      const pxMinX = Math.floor(cMinX * scale);
      const pxMinY = Math.floor(cMinY * scale);
      const pxMaxX = Math.ceil(cMaxX * scale);
      const pxMaxY = Math.ceil(cMaxY * scale);
      const pxW = Math.max(1, pxMaxX - pxMinX);
      const pxH = Math.max(1, pxMaxY - pxMinY);
      const bx = pxMinX / scale;
      const by = pxMinY / scale;
      const bw = pxW / scale;
      const bh = pxH / scale;
      const scratchMax = profile.rendering.scratchMaxDim || 2048;
      const scratch = acquireClearedStrokeScratch(pxW + 4, pxH + 4, scratchMax);
      if (scratch) {
        const sctx = scratch.ctx;
        sctx.save();
        sctx.setTransform(scale, 0, 0, scale, -pxMinX, -pxMinY);
        _renderPencilGraphiteStroke(sctx, stroke, renderPts, widths, smoothness, resolved, 1.0, pencilOpts);
        sctx.restore();

        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = effOpacity;
        ctx.drawImage(scratch.canvas, 0, 0, pxW, pxH, bx, by, bw, bh);
        ctx.restore();
        return;
      }
    }
    _renderPencilGraphiteStroke(ctx, stroke, renderPts, widths, smoothness, resolved, effOpacity, pencilOpts);
    return;
  }

  ctx.save();
  if (overrideColor) {
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = overrideColor; ctx.fillStyle = overrideColor;
  } else {
    setupStrokeStyle(ctx, stroke, forceTargetDark);
    ctx.globalAlpha = opaqueStroke ? 1.0 : opacity;
  }

  const unified = overrideColor != null || canUnifyFill(stroke.tool);
  const inkFillMode = resolveEffectiveInkFillMode(opts, pipeCfg);
  if (unified) {
    const drawRibbon = inkFillMode === 'quadCircle'
      ? fillQuadCircleInkRibbon
      : (inkFillMode === 'hybrid' ? fillHybridInkRibbon : fillContinuousInkRibbon);
    const cacheSuffix = inkFillMode === 'quadCircle'
      ? '|quad'
      : (inkFillMode === 'hybrid' ? '|hybrid' : '|ribbon');
    const ribbonOpts = (inkFillMode === 'hybrid' && overrideColor)
      ? { ...curveOpts, allowMultiFill: false }
      : curveOpts;
    const _fillUnifiedPath = (targetCtx) => {
      if (editKey && typeof Path2D === 'function') {
        const key = editKey + cacheSuffix;
        let paths = getEditGeometry(widths, key, opts.editStats, false);
        if (!paths) {
          const recorder = new RibbonPathRecorder();
          drawRibbon(recorder, renderPts, widths, smoothness, platformFamily, minRenderWidth, renderCaps, ribbonOpts);
          paths = recorder.paths;
          keepEditGeometry(widths, key, paths, recorder.cost + paths.length * 128);
        }
        for (const path of paths) targetCtx.fill(path);
        return;
      }
      const memo = opts?.stampGeometry;
      if (!memo || overrideColor || typeof Path2D !== 'function') {
        drawRibbon(targetCtx, renderPts, widths, smoothness, platformFamily, minRenderWidth, renderCaps, ribbonOpts);
        return;
      }
      // The render context is constant during a commit. A different stroke,
      // changed points or recomputed widths must never use the previous outline.
      if (memo.widths !== widths || memo.points !== renderPts || memo.drawRibbon !== drawRibbon) {
        const recorder = new RibbonPathRecorder();
        drawRibbon(recorder, renderPts, widths, smoothness, platformFamily, minRenderWidth, renderCaps, curveOpts);
        memo.widths = widths;
        memo.points = renderPts;
        memo.drawRibbon = drawRibbon;
        memo.paths = recorder.paths;
      }
      for (const path of memo.paths) targetCtx.fill(path);
    };

    if (!overrideColor && !opaqueStroke && opacity < 0.999) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, maxW = 1;
      for (let i = 0; i < rn; i++) {
        const p = renderPts[i];
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
        if (widths[i] > maxW) maxW = widths[i];
      }
      const pad = Math.ceil(maxW * 0.85 + 6);
      let cMinX = minX - pad;
      let cMinY = minY - pad;
      let cMaxX = maxX + pad;
      let cMaxY = maxY + pad;
      if (hasValidClip) {
        cMinX = Math.max(cMinX, normClip.minX - 2);
        cMinY = Math.max(cMinY, normClip.minY - 2);
        cMaxX = Math.min(cMaxX, normClip.maxX + 2);
        cMaxY = Math.min(cMaxY, normClip.maxY + 2);
        if (cMaxX <= cMinX || cMaxY <= cMinY) {
          ctx.restore();
          return;
        }
      }
      const tr = typeof ctx.getTransform === 'function' ? ctx.getTransform() : { a: 1, b: 0 };
      const scale = Math.max(1, Math.min(4, fastHypot(tr.a || 1, tr.b || 0) || 1));
      const pxMinX = Math.floor(cMinX * scale);
      const pxMinY = Math.floor(cMinY * scale);
      const pxMaxX = Math.ceil(cMaxX * scale);
      const pxMaxY = Math.ceil(cMaxY * scale);
      const pxW = Math.max(1, pxMaxX - pxMinX);
      const pxH = Math.max(1, pxMaxY - pxMinY);
      const bx = pxMinX / scale;
      const by = pxMinY / scale;
      const bw = pxW / scale;
      const bh = pxH / scale;
      const scratchMax = profile.rendering.scratchMaxDim || 2048;
      const scratch = acquireClearedStrokeScratch(pxW + 4, pxH + 4, scratchMax);
      if (scratch) {
        const sctx = scratch.ctx;
        sctx.save();
        sctx.setTransform(scale, 0, 0, scale, -pxMinX, -pxMinY);
        setupStrokeStyle(sctx, stroke, forceTargetDark);
        sctx.globalAlpha = 1.0;
        _fillUnifiedPath(sctx);
        sctx.restore();

        ctx.globalAlpha = opacity;
        ctx.drawImage(scratch.canvas, 0, 0, pxW, pxH, bx, by, bw, bh);
        ctx.restore();
        return;
      }
    }

    _fillUnifiedPath(ctx);
    ctx.restore();
    return;
  }

  let lastFallbackWasQuad = false;
  let lastFallbackX = renderPts[0].x;
  let lastFallbackY = renderPts[0].y;
  let lastFallbackW = widths[0];
  for (let i = 1; i < rn; i++) {
    const p0 = renderPts[i >= 2 ? i - 2 : 0];
    const p1 = renderPts[i - 1];
    const p2 = renderPts[i];
    const p3 = renderPts[i + 1 < rn ? i + 1 : rn - 1];
    const w1 = widths[i - 1], w2 = widths[i];
    const segLen = fastHypot(p2.x - p1.x, p2.y - p1.y);
    const steps = computePlatformSegmentSteps(segLen, smoothness, platformFamily, renderCaps, curveOpts);
    if (steps === 1) {
      lastFallbackWasQuad = false;
      drawTaperedSegment(ctx, p1, p2, w1, w2);
      lastFallbackX = p2.x;
      lastFallbackY = p2.y;
      lastFallbackW = w2;
      continue;
    }
    prepareSegmentCurve(_segCurve, p0, p1, p2, p3, segLen, smoothness, curveOpts);
    lastFallbackWasQuad = Boolean(!_segCurve.linear && _segCurve.isQuad);
    if (lastFallbackWasQuad || (!_segCurve.linear && _segCurve.isBSpline)) {
      evalSegmentCurveInto(_ptA, p1, p2, _segCurve, 0);
    } else {
      _ptA.x = p1.x;
      _ptA.y = p1.y;
    }
    let wa = w1;
    for (let s = 0; s < steps; s++) {
      const t1 = (s + 1) / steps;
      const wb = w1 + (w2 - w1) * t1;
      evalSegmentCurveInto(_ptB, p1, p2, _segCurve, t1);
      drawTaperedSegment(ctx, _ptA, _ptB, wa, wb);
      _ptA.x = _ptB.x;
      _ptA.y = _ptB.y;
      wa = wb;
    }
    lastFallbackX = _ptA.x;
    lastFallbackY = _ptA.y;
    lastFallbackW = wa;
  }
  if (lastFallbackWasQuad) {
    const endP = renderPts[rn - 1];
    const endW = widths[rn - 1];
    if (fastHypot(endP.x - lastFallbackX, endP.y - lastFallbackY) > 0.02) {
      _ptA.x = lastFallbackX;
      _ptA.y = lastFallbackY;
      drawTaperedSegment(ctx, _ptA, endP, lastFallbackW, endW);
    }
  }

  const lastW = Math.max(widths[rn - 1], 0.5 * Math.min(1, _resolveWidthScale(stroke)));
  ctx.beginPath(); ctx.arc(renderPts[rn - 1].x, renderPts[rn - 1].y, lastW / 2, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

export function drawIncrementalBatch(ctx, stroke, fromIdx, dpr = 1, offsetX = 0, offsetY = 0, opts = null) {
  const pts = stroke.points;
  const n = pts.length;
  if (n < 2) return;
  const firstSegEnd = Math.max(fromIdx || 0, 1);
  if (firstSegEnd >= n) return;
  const rawEndIdx = opts?.endIdx;
  const sliceEnd = (Number.isFinite(rawEndIdx) && rawEndIdx > firstSegEnd && rawEndIdx < n)
    ? (rawEndIdx | 0)
    : n;

  ctx.save();
  if (!opts?.preserveTransform) {
    ctx.setTransform(dpr, 0, 0, dpr, -(offsetX || 0) * dpr, -(offsetY || 0) * dpr);
  }

  const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
  const pipeCfg = getInkPipelineConfig();
  const disableVisualFilters = opts?.disableVisualFilters !== undefined
    ? Boolean(opts.disableVisualFilters)
    : Boolean(pipeCfg.disableVisualFilters);

  const widthScale = _resolveWidthScale(stroke);
  const minFloorScale = Math.min(1, widthScale);

  if (disableVisualFilters) {
    const baseSize = getStrokeBaseSize(stroke);
    const rawLineW = stroke.tool === 'highlighter'
      ? Math.max(1 * minFloorScale, baseSize * 4.0)
      : Math.max(0.65 * minFloorScale, baseSize);
    setupStrokeStyle(ctx, stroke, inkDark);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = rawLineW;
    ctx.beginPath();
    ctx.moveTo(pts[firstSegEnd - 1].x, pts[firstSegEnd - 1].y);
    for (let i = firstSegEnd; i < n; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
    _drawRawVertexMarkers(ctx, pts, Math.max(0, firstSegEnd - 1), n, rawLineW, inkDark);
    ctx.restore();
    return;
  }

  const styleInfo = getStrokeStyle(stroke, inkDark);

  if (styleInfo.lineDash && stroke.tool !== 'highlighter') {
    const baseSize = getStrokeBaseSize(stroke);
    const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
    const baseWidths = _ensureLiveBaseWidths(stroke, baseSize, inkParams, _resolveCaptureScale(stroke), widthScale);
    let sumW = 0;
    for (let i = 0; i < n; i++) {
      sumW += baseWidths[i];
    }
    const avgW = Math.max(0.6 * minFloorScale, sumW / n);

    if (stroke._dashOffset == null) {
      let len = 0;
      for (let i = 1; i < firstSegEnd; i++) {
        len += fastHypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      }
      stroke._dashOffset = len;
    }

    ctx.setLineDash(styleInfo.lineDash);
    ctx.lineDashOffset = -stroke._dashOffset;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalCompositeOperation = styleInfo.gco;
    ctx.strokeStyle = styleInfo.strokeStyle;
    ctx.lineWidth = avgW;
    ctx.beginPath();
    ctx.moveTo(pts[firstSegEnd - 1].x, pts[firstSegEnd - 1].y);
    for (let i = firstSegEnd; i < n; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();

    for (let i = firstSegEnd; i < n; i++) {
      stroke._dashOffset += fastHypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }

    ctx.restore();
    return;
  }

  if (stroke.tool === 'highlighter') {
    const jittered = getDisplayPoints(stroke);
    const baseSize = getStrokeBaseSize(stroke);
    const lineWidth = Math.max(1 * minFloorScale, baseSize * 4.0);
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = lineWidth;
    if (stroke.cumulativeOverlap) {
      const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
      ctx.globalCompositeOperation = inkDark ? 'screen' : 'multiply';
      ctx.globalAlpha = opacity;
      const startIdx = firstSegEnd - 1;
      const sliceLen = n - startIdx;
      const passes = computeCumulativeOverlapPasses(
        sliceLen,
        i => jittered[startIdx + i].x,
        i => jittered[startIdx + i].y,
        () => lineWidth * 0.5
      );
      for (let pIdx = 0; pIdx < passes.length; pIdx++) {
        const pass = passes[pIdx];
        fillConstantWidthRibbonPass(
          ctx,
          jittered,
          startIdx + pass.start,
          startIdx + pass.end,
          lineWidth * 0.5,
          startIdx === 0 ? pass.roundStart : (pIdx === 0 ? false : pass.roundStart),
          pass.roundEnd
        );
      }
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.beginPath();
      ctx.moveTo(jittered[firstSegEnd - 1].x, jittered[firstSegEnd - 1].y);
      for (let i = firstSegEnd; i < n; i++) ctx.lineTo(jittered[i].x, jittered[i].y);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  const baseSize = getStrokeBaseSize(stroke);
  const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
  const captureScale = _resolveCaptureScale(stroke);
  const physicalDensityRatio = opts?.physicalDensityRatio ?? state.platform?.physicalDensityRatio ?? null;

  _curveResolveOverrideScratch.physicalDensityRatio = physicalDensityRatio;
  _curveResolveOverrideScratch.enableSplineCurves = opts?.enableSplineCurves;
  _curveResolveOverrideScratch.curveInterpolation = opts?.curveInterpolation;
  _curveResolveOverrideScratch.curveTension = opts?.curveTension;
  _curveResolveOverrideScratch.disableVisualFilters = opts?.disableVisualFilters;
  const baseCurveOpts = resolveStrokeCurveOpts(stroke, pipeCfg, _curveResolveOverrideScratch);

  const profile = stroke?._deviceProfile || getDeviceProfile(state.platform?.family);
  const minRenderWidth = profile.pressure.minRenderWidthPx * minFloorScale;

  const smoothness = getStrokeSmoothness(stroke);
  const canReuseLiveDisplay = Boolean(
    !opts?.ignoreLiveDisplayCache &&
    Array.isArray(stroke?._liveDisplayPts) &&
    stroke._liveDisplayPts.length === n &&
    !stroke.isShape &&
    stroke.tool !== 'highlighter' &&
    (!stroke.style || stroke.style === 'solid')
  );
  const displayPts = canReuseLiveDisplay
    ? stroke._liveDisplayPts
    : buildLiveOverlayDisplayPoints(pts, {
        fromIdx: firstSegEnd,
        tool: stroke.tool,
        style: stroke.style || 'solid',
        isShape: Boolean(stroke.isShape),
        smoothness,
        captureScale,
        platformFamily: profile.family,
        physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
        enableZoomOutPostSmoothing: pipeCfg.enableZoomOutPostSmoothing !== false
      });

  const enableBatchSpeedWidth = opts?.enableSpeedWidthModulation !== undefined
    ? Boolean(opts.enableSpeedWidthModulation)
    : pipeCfg.enableSpeedWidthModulation !== false;
  const enableBatchDirectionalNib = opts?.enableDirectionalNib !== undefined
    ? Boolean(opts.enableDirectionalNib)
    : pipeCfg.enableDirectionalNib !== false;

  if (stroke.tool === 'pencil') {
    const baseWidths = _ensureLiveBaseWidths(stroke, baseSize, inkParams, captureScale, widthScale, enableBatchSpeedWidth);
    const clampedWidths = _ensureBatchPenWidthsCap(n);
    const clampStart = firstSegEnd <= 1 ? 0 : Math.max(0, firstSegEnd - 2);
    for (let i = clampStart; i < n; i++) {
      const wVal = baseWidths[i];
      clampedWidths[i] = wVal > minRenderWidth ? wVal : minRenderWidth;
    }
    let smoothedPressures = null;
    const enableBatchWidthSmooth = !disableVisualFilters && (
      opts?.enableWidthSmoothing != null
        ? Boolean(opts.enableWidthSmoothing)
        : pipeCfg.enableWidthSmoothing !== false
    );
    if (enableBatchWidthSmooth && !stroke.isShape && n >= 6) {
      const sLo = Math.max(2, Math.max(firstSegEnd - 1, 0));
      const sHi = Math.min(sliceEnd - 1, n - 4);
      if (sLo <= sHi) {
        const batchWidthSmoothStrength = normalizeWidthSmoothingStrength(
          opts?.widthSmoothingStrength !== undefined
            ? opts.widthSmoothingStrength
            : state.settings?.widthSmoothingStrength
        );
        if (batchWidthSmoothStrength > 0) {
          const isZoomOutCapture = captureScale < 0.90;
          applyStrokeWidthSmoothing(
            clampedWidths,
            sLo,
            sHi,
            batchWidthSmoothStrength,
            minRenderWidth,
            isZoomOutCapture
          );
          smoothedPressures = _ensureBatchPencilPressuresCap(n);
          for (let i = clampStart; i < n; i++) {
            const rp = displayPts[i]?.pressure;
            smoothedPressures[i] = rp != null ? (rp < 0.005 ? 0.005 : (rp > 1.0 ? 1.0 : rp)) : 0.5;
          }
          applyStrokePressureSmoothing(
            smoothedPressures,
            sLo,
            sHi,
            batchWidthSmoothStrength,
            isZoomOutCapture
          );
        }
      }
    }
    const resolved = getEffectiveColor(stroke.color, inkDark);
    let strokeAvgPressure;
    if (opts?.rollingTailRedraw && firstSegEnd > 1) {
      let sumP = Number.isFinite(stroke._pencilPressureSum) ? stroke._pencilPressureSum : 0;
      let sumCount = Number.isFinite(stroke._pencilPressureSumCount) ? (stroke._pencilPressureSumCount | 0) : 0;
      if (sumCount < 0 || sumCount > n) {
        sumP = 0;
        sumCount = 0;
      }
      for (let i = sumCount; i < n; i++) {
        const rp = displayPts[i]?.pressure;
        sumP += rp != null ? (rp < 0 ? 0 : (rp > 1 ? 1 : rp)) : 0.5;
      }
      if (Object.prototype.hasOwnProperty.call(stroke, '_pencilPressureSum')) {
        stroke._pencilPressureSum = sumP;
        stroke._pencilPressureSumCount = n;
      } else {
        setNonEnumerable(stroke, '_pencilPressureSum', sumP);
        setNonEnumerable(stroke, '_pencilPressureSumCount', n);
      }
      strokeAvgPressure = sumP / Math.max(1, n);
    }
    const basePencilOpts = {
      platformFamily: profile.family,
      caps: opts?.caps || getPenCapabilities(),
      cumulativeOverlap: Boolean(stroke.cumulativeOverlap),
      ...(smoothedPressures ? { smoothedPressures } : {}),
      ...(opts?.clipRect ? { clipRect: opts.clipRect } : {}),
      ...(opts?.rollingTailRedraw ? { rollingTailRedraw: true } : {}),
      ...(strokeAvgPressure !== undefined ? { strokeAvgPressure } : {}),
      ...baseCurveOpts
    };
    if (firstSegEnd === 1 && sliceEnd === n) {
      _renderPencilGraphiteStroke(ctx, stroke, displayPts, clampedWidths, smoothness, resolved, 1.0, {
        ...basePencilOpts,
        liveSegment: Boolean(opts?.liveSegment)
      });
    } else {
      _renderPencilIncrementalSegment(ctx, stroke, displayPts, clampedWidths, firstSegEnd, sliceEnd, smoothness, resolved, {
        ...basePencilOpts,
        liveSegment: opts?.liveSegment !== false
      });
    }
    ctx.restore();
    return;
  }

  const rawNibSpan = profile.rendering.nibTangentMinSpanPx || 0;
  const nibMinSpan = rawNibSpan > 0 ? (rawNibSpan / Math.max(0.35, captureScale)) : 0;

  setupStrokeStyle(ctx, stroke, inkDark);
  const unified = canUnifyFillIncremental(stroke.tool);
  const baseWidths = _ensureLiveBaseWidths(stroke, baseSize, inkParams, captureScale, widthScale, enableBatchSpeedWidth);
  const isPen = stroke.tool === 'pen';
  const startIdx = Math.max(firstSegEnd - 1, 0);

  let batchWidths = baseWidths;
  if (isPen) {
    const enableDynamicEntryTaper = opts?.enableDynamicEntryTaper !== undefined
      ? Boolean(opts.enableDynamicEntryTaper)
      : Boolean(pipeCfg.enableDynamicEntryTaper);
    const styled = _ensureBatchPenWidthsCap(n);
    const wCalcStart = Math.max(0, startIdx - 1);
    for (let i = wCalcStart; i < n; i++) {
      const taper = getTaper(
        i,
        n,
        'pen',
        false,
        enableDynamicEntryTaper ? displayPts : null,
        captureScale,
        enableDynamicEntryTaper
      );
      const nib = getPointNibFactor(displayPts, i, 'pen', nibMinSpan, enableBatchDirectionalNib);
      const wVal = baseWidths[i] * taper * nib;
      styled[i] = wVal > minRenderWidth ? wVal : minRenderWidth;
    }
    const enableBatchWidthSmooth = !disableVisualFilters && (
      opts?.enableWidthSmoothing != null
        ? Boolean(opts.enableWidthSmoothing)
        : pipeCfg.enableWidthSmoothing !== false
    );
    if (enableBatchWidthSmooth && !stroke.isShape && n >= 6) {
      const sLo = Math.max(2, startIdx);
      const sHi = Math.min(sliceEnd - 1, n - 4);
      if (sLo <= sHi) {
        const batchWidthSmoothStrength = normalizeWidthSmoothingStrength(
          opts?.widthSmoothingStrength !== undefined
            ? opts.widthSmoothingStrength
            : state.settings?.widthSmoothingStrength
        );
        applyStrokeWidthSmoothing(
          styled,
          sLo,
          sHi,
          batchWidthSmoothStrength,
          minRenderWidth,
          captureScale < 0.90
        );
      }
    }
    batchWidths = styled;
  }

  // Scrittura live: nastro continuo, trapezi + cerchi oppure ibrido (cerchi selettivi a blocchi)
  const inkFillMode = resolveEffectiveInkFillMode(opts, pipeCfg);
  if (unified) {
    _batchCurveOptsScratch.smoothness = smoothness;
    _batchCurveOptsScratch.platform = profile.family;
    _batchCurveOptsScratch.caps = opts?.caps || getPenCapabilities();
    _batchCurveOptsScratch.enableSplineCurves = baseCurveOpts.enableSplineCurves;
    _batchCurveOptsScratch.curveInterpolation = baseCurveOpts.curveInterpolation;
    _batchCurveOptsScratch.curveTension = baseCurveOpts.curveTension;
    _batchCurveOptsScratch.captureScale = baseCurveOpts.captureScale;
    _batchCurveOptsScratch.physicalDensityRatio = baseCurveOpts.physicalDensityRatio;
    _batchCurveOptsScratch.disableVisualFilters = baseCurveOpts.disableVisualFilters;
    _batchCurveOptsScratch.disableZeroSparseCurve = Boolean(baseCurveOpts.disableZeroSparseCurve);
    _batchCurveOptsScratch.rollingTailRedraw = Boolean(opts?.rollingTailRedraw);
    _batchCurveOptsScratch.allowMultiFill = !(ctx.globalAlpha < 0.999);
    let tip = null;
    if (sliceEnd < n && opts?.liveSegment && !opts.rollingTailRedraw) {
      tip = stroke._liveCurveTip;
      if (!tip) {
        tip = { x: 0, y: 0, end: 0 };
        setNonEnumerable(stroke, '_liveCurveTip', tip);
      }
      tip.end = sliceEnd;
    }
    _batchCurveOptsScratch.tipOut = tip;
    if (inkFillMode === 'quadCircle' && !disableVisualFilters) {
      fillQuadCircleBatchRibbon(ctx, displayPts, firstSegEnd, sliceEnd, batchWidths, minRenderWidth, _batchCurveOptsScratch);
    } else if (inkFillMode === 'hybrid' && !disableVisualFilters) {
      fillHybridBatchRibbon(ctx, displayPts, firstSegEnd, sliceEnd, batchWidths, minRenderWidth, _batchCurveOptsScratch);
    } else {
      fillContinuousBatchRibbon(ctx, displayPts, firstSegEnd, sliceEnd, batchWidths, minRenderWidth, _batchCurveOptsScratch);
    }
  } else {
    let w1 = Math.max(minRenderWidth, batchWidths[firstSegEnd - 1]);
    for (let i = firstSegEnd; i < n; i++) {
      const p1 = displayPts[i - 1];
      const p2 = displayPts[i];
      const w2 = Math.max(minRenderWidth, batchWidths[i]);
      drawTaperedSegment(ctx, p1, p2, w1, w2, minRenderWidth);
      w1 = w2;
    }
  }

  ctx.restore();
}

function _renderDashedStroke(ctx, stroke, styleInfo, _isDark, opacity) {
  const pts = stroke.points;
  const n = pts.length;
  if (n < 2) return;

  const widthScale = _resolveWidthScale(stroke);
  const baseSize = getStrokeBaseSize(stroke);
  const inkParams = stroke.inkParams || LEGACY_PRESSURE_PARAMS;
  const baseWidths = _ensureLiveBaseWidths(stroke, baseSize, inkParams, _resolveCaptureScale(stroke), widthScale);

  let sumW = 0;
  for (let i = 0; i < n; i++) {
    sumW += baseWidths[i];
  }
  const avgW = Math.max(0.6 * Math.min(1, widthScale), sumW / n);

  ctx.save();
  ctx.setLineDash(styleInfo.lineDash);
  ctx.lineDashOffset = 0;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalCompositeOperation = styleInfo.gco;
  ctx.strokeStyle = styleInfo.strokeStyle;
  ctx.globalAlpha = opacity;
  ctx.lineWidth = avgW;

  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < n; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
  ctx.restore();
}
