/**
 * @module features/render/stroke-geometry
 *
 * Logica geometrica pura (zero DOM/state) e cache non-enumerabile dei bounding box
 * per tratti (strokes), selezione lazo e hit-testing broad-phase.
 */

import { dropEditGeometry } from './edit-geometry.js';
import { pointStride } from '../../shared/persistence/point-format.js';
import {
  getDeviceProfile,
  getAdaptiveSegmentSteps,
  resolveRelativePhysicalDensity
} from '../platform/profiles/index.js';
import { setNonEnumerable } from '../../shared/core/helpers.js';

export { setNonEnumerable };

/**
 * Calcola o restituisce dalla cache non-enumerabile `_bbox` il bounding box
 * esatto dei punti dello stroke (`{ minX, maxX, minY, maxY, len }`).
 * Se `stroke.points.length` è cambiato (es. tratto in corso), ricalcola automaticamente.
 */
export function getRawStrokeBBox(stroke) {
  const source = stroke?._deferredPoints;
  const stride = source ? pointStride(source) : 0;
  const pts = source ? null : stroke?.points;
  const n = source ? source.count : pts?.length;
  if (!n) return null;
  const cached = stroke._bbox;
  if (cached && cached.len === n) {
    return cached;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = source ? source.packed[i * stride] : pts[i]?.x;
    const y = source ? source.packed[i * stride + 1] : pts[i]?.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return null;
  }

  const bbox = { minX, maxX, minY, maxY, len: n };
  setNonEnumerable(stroke, '_bbox', bbox);
  return bbox;
}

export function getStrokeBBox(stroke, pad = 0) {
  const raw = getRawStrokeBBox(stroke);
  if (!raw) return null;
  if (!pad) {
    return { minX: raw.minX, maxX: raw.maxX, minY: raw.minY, maxY: raw.maxY };
  }
  return {
    minX: raw.minX - pad,
    maxX: raw.maxX + pad,
    minY: raw.minY - pad,
    maxY: raw.maxY + pad
  };
}

export function invalidateStrokePacked(stroke) {
  if (!stroke || typeof stroke !== 'object') return;
  if (stroke._packedCache !== undefined && stroke._packedCache !== null) {
    setNonEnumerable(stroke, '_packedCache', null);
  }
}

export function invalidateStrokeBBox(stroke) {
  if (!stroke || typeof stroke !== 'object') return;
  if (stroke._bbox !== undefined && stroke._bbox !== null) {
    setNonEnumerable(stroke, '_bbox', null);
  }
  if (stroke._hlPts !== undefined && stroke._hlPts !== null) {
    setNonEnumerable(stroke, '_hlPts', null);
  }
  if (stroke._hlPtsLen !== undefined && stroke._hlPtsLen !== 0) {
    setNonEnumerable(stroke, '_hlPtsLen', 0);
  }
  if (stroke._jitterOffsets !== undefined && stroke._jitterOffsets !== null) {
    setNonEnumerable(stroke, '_jitterOffsets', null);
  }
  if (stroke._postSmoothCache !== undefined && stroke._postSmoothCache !== null) {
    setNonEnumerable(stroke, '_postSmoothCache', null);
  }
  if (stroke._liveWidths !== undefined && stroke._liveWidths !== null) {
    setNonEnumerable(stroke, '_liveWidths', null);
  }
  if (stroke._renderVectorsCache !== undefined && stroke._renderVectorsCache !== null) {
    dropEditGeometry(stroke._renderVectorsCache.widths);
    setNonEnumerable(stroke, '_renderVectorsCache', null);
  }
  invalidateStrokePacked(stroke);
}

/**
 * Trasla uno stroke di `(dx, dy)` aggiornando in-place sia i punti che
 * le cache runtime (`_bbox`, `_hlPts`, `_postSmoothCache`) senza invalidare inutilmente la geometria.
 */
export function translateStrokeInPlace(stroke, dx, dy) {
  if (!stroke || (dx === 0 && dy === 0)) return;
  // A translation preserves widths but moves every cached page-space path.
  if (stroke._renderVectorsCache) dropEditGeometry(stroke._renderVectorsCache.widths);
  const pts = stroke.points;
  if (Array.isArray(pts)) {
    for (let i = 0; i < pts.length; i++) {
      pts[i].x += dx;
      pts[i].y += dy;
    }
  }
  const bbox = stroke._bbox;
  if (bbox) {
    bbox.minX += dx;
    bbox.maxX += dx;
    bbox.minY += dy;
    bbox.maxY += dy;
  }
  const hlPts = stroke._hlPts;
  if (Array.isArray(hlPts)) {
    for (let i = 0; i < hlPts.length; i++) {
      hlPts[i].x += dx;
      hlPts[i].y += dy;
    }
  }
  const smoothCache = stroke._postSmoothCache;
  if (smoothCache && Array.isArray(smoothCache.points) && smoothCache.points !== pts) {
    for (let i = 0; i < smoothCache.points.length; i++) {
      smoothCache.points[i].x += dx;
      smoothCache.points[i].y += dy;
    }
  }
  invalidateStrokePacked(stroke);
}

export function mergeDirtyBBox(acc, minX, maxX, minY, maxY) {
  if (!acc) {
    return { minX, maxX, minY, maxY };
  }
  if (minX < acc.minX) acc.minX = minX;
  if (maxX > acc.maxX) acc.maxX = maxX;
  if (minY < acc.minY) acc.minY = minY;
  if (maxY > acc.maxY) acc.maxY = maxY;
  return acc;
}

export function clampDirtyRect(rect, pageWidth, pageHeight) {
  if (!rect) return null;
  const minX = Math.max(0, rect.minX);
  const minY = Math.max(0, rect.minY);
  const maxX = Math.min(pageWidth, rect.maxX);
  const maxY = Math.min(pageHeight, rect.maxY);
  if (!(maxX > minX && maxY > minY)) return null;
  return { minX, maxX, minY, maxY };
}

export function bboxesOverlap(a, b, pad = 0) {
  if (!a || !b) return false;
  return !(
    a.maxX + pad < b.minX ||
    a.minX - pad > b.maxX ||
    a.maxY + pad < b.minY ||
    a.minY - pad > b.maxY
  );
}

export function computePolygonBBox(points) {
  if (!Array.isArray(points) || points.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY };
}

export function isPointInPolygon(point, vs) {
  const x = point.x;
  const y = point.y;
  let inside = false;
  for (let i = 0, j = vs.length - 1; i < vs.length; j = i++) {
    const xi = vs[i].x;
    const yi = vs[i].y;
    const xj = vs[j].x;
    const yj = vs[j].y;
    const intersect = ((yi > y) !== (yj > y)) &&
      (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

export function normalizeTextBoxAngle(angle) {
  if (typeof angle !== 'number' || !Number.isFinite(angle)) return 0;
  let a = angle % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a <= -Math.PI) a += Math.PI * 2;
  return Math.abs(a) < 1e-6 ? 0 : a;
}

export function getTextBoxMinWidth(tb) {
  return tb?.isSymbol ? 24 : 80;
}

export function getTextBoxWidth(tb) {
  return Math.max(getTextBoxMinWidth(tb), tb?.width || 240);
}

export function getTextBoxDimensions(tb) {
  const w = getTextBoxWidth(tb);
  const h = Math.max(24, tb?.height || 32);
  return { w, h };
}

export function toTextBoxLocalPoint(point, tb) {
  if (!point || !tb) return point;
  const angle = normalizeTextBoxAngle(tb.angle);
  if (angle === 0) return { x: point.x, y: point.y };
  const { w, h } = getTextBoxDimensions(tb);
  const cx = tb.x + w * 0.5;
  const cy = tb.y + h * 0.5;
  const dx = point.x - cx;
  const dy = point.y - cy;
  const cos = Math.cos(-angle);
  const sin = Math.sin(-angle);
  return {
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos
  };
}

export function isPointInRotatedTextBox(point, tb, pad = 0) {
  if (!point || !tb) return false;
  const { w, h } = getTextBoxDimensions(tb);
  const local = toTextBoxLocalPoint(point, tb);
  return (
    local.x >= tb.x - pad &&
    local.x <= tb.x + w + pad &&
    local.y >= tb.y - pad &&
    local.y <= tb.y + h + pad
  );
}

export function getTextBoxCorners(tb) {
  if (!tb) return [];
  const { w, h } = getTextBoxDimensions(tb);
  const x0 = tb.x;
  const y0 = tb.y;
  const angle = normalizeTextBoxAngle(tb.angle);
  if (angle === 0) {
    return [
      { x: x0, y: y0 },
      { x: x0 + w, y: y0 },
      { x: x0, y: y0 + h },
      { x: x0 + w, y: y0 + h }
    ];
  }
  const cx = x0 + w * 0.5;
  const cy = y0 + h * 0.5;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const hw = w * 0.5;
  const hh = h * 0.5;
  const offsets = [
    [-hw, -hh],
    [hw, -hh],
    [-hw, hh],
    [hw, hh]
  ];
  return offsets.map(([ox, oy]) => ({
    x: cx + ox * cos - oy * sin,
    y: cy + ox * sin + oy * cos
  }));
}

export function getTextBoxAABB(tb) {
  if (!tb) return null;
  const corners = getTextBoxCorners(tb);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < corners.length; i++) {
    const c = corners[i];
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.y > maxY) maxY = c.y;
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    width: maxX - minX,
    height: maxY - minY
  };
}

export function getSelectionBBoxFromItems(strokes, textBoxes, pad = 0) {
  const hasStrokes = Array.isArray(strokes) && strokes.length > 0;
  const hasText = Array.isArray(textBoxes) && textBoxes.length > 0;
  if (!hasStrokes && !hasText) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  if (hasStrokes) {
    for (let i = 0; i < strokes.length; i++) {
      const b = getRawStrokeBBox(strokes[i]);
      if (!b) continue;
      if (b.minX < minX) minX = b.minX;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxY > maxY) maxY = b.maxY;
    }
  }

  if (hasText) {
    for (let i = 0; i < textBoxes.length; i++) {
      const tb = textBoxes[i];
      if (!tb) continue;
      const box = getTextBoxAABB(tb);
      if (!box) continue;
      if (box.minX < minX) minX = box.minX;
      if (box.maxX > maxX) maxX = box.maxX;
      if (box.minY < minY) minY = box.minY;
      if (box.maxY > maxY) maxY = box.maxY;
    }
  }

  if (minX === Infinity) return null;
  const rMinX = minX - pad;
  const rMaxX = maxX + pad;
  const rMinY = minY - pad;
  const rMaxY = maxY + pad;
  return {
    minX: rMinX,
    maxX: rMaxX,
    minY: rMinY,
    maxY: rMaxY,
    width: rMaxX - rMinX,
    height: rMaxY - rMinY
  };
}

export const CURVE_INTERPOLATION_MODES = ['catmull-rom', 'cardinal', 'bspline', 'quadratic', 'linear'];
export const DEFAULT_CURVE_INTERPOLATION = 'catmull-rom';
export const DEFAULT_CURVE_TENSION = 0.5;

export function normalizeCurveInterpolation(mode) {
  if (mode === 'cardinal' || mode === 'bspline' || mode === 'quadratic' || mode === 'linear' || mode === 'catmull-rom') {
    return mode;
  }
  return DEFAULT_CURVE_INTERPOLATION;
}

export function normalizeCurveTension(tension) {
  const num = Number(tension);
  if (!Number.isFinite(num)) return DEFAULT_CURVE_TENSION;
  const clamped = num < 0 ? 0 : (num > 1 ? 1 : num);
  return Math.round(clamped * 100) / 100;
}

/**
 * Risolve le opzioni di interpolazione curve per un tratto:
 *   - `opts?.curveInterpolation` ha priorità se specificato;
 *   - altrimenti legge `stroke?.curveInterpolation` salvato sul tratto (retrocompatibile: assente = `'catmull-rom'`);
 *   - mantiene supporto al flag globale legacy `enableSplineCurves === false` quando lo stroke non ha un metodo proprio.
 */
export function resolveStrokeCurveOpts(stroke, pipeCfg = null, opts = null) {
  const disableVisualFilters = Boolean(
    (opts && opts.disableVisualFilters !== undefined)
      ? opts.disableVisualFilters
      : (pipeCfg && pipeCfg.disableVisualFilters)
  );
  let mode;
  if (disableVisualFilters) {
    mode = 'linear';
  } else if (opts && opts.curveInterpolation != null) {
    mode = normalizeCurveInterpolation(opts.curveInterpolation);
  } else if (opts && opts.enableSplineCurves === false && !(stroke && stroke.curveInterpolation != null)) {
    mode = 'linear';
  } else if (stroke && stroke.curveInterpolation != null) {
    mode = normalizeCurveInterpolation(stroke.curveInterpolation);
  } else {
    mode = DEFAULT_CURVE_INTERPOLATION;
  }

  const rawTension = (opts && opts.curveTension != null)
    ? opts.curveTension
    : (stroke && stroke.curveTension != null ? stroke.curveTension : DEFAULT_CURVE_TENSION);
  const curveTension = normalizeCurveTension(rawTension);

  const captureScale = (opts && Number.isFinite(opts.captureScale) && opts.captureScale > 0)
    ? opts.captureScale
    : ((stroke && Number.isFinite(stroke.captureScale) && stroke.captureScale > 0) ? stroke.captureScale : 1.0);

  const physicalDensityRatio = (opts && opts.physicalDensityRatio != null)
    ? opts.physicalDensityRatio
    : null;

  return {
    disableZeroSparseCurve: Boolean(stroke && stroke.isShape),
    enableSplineCurves: mode !== 'linear',
    curveInterpolation: mode,
    curveTension,
    captureScale,
    physicalDensityRatio,
    disableVisualFilters
  };
}

function _resolveCurveModeFromOpts(opts) {
  if (opts && opts.enableSplineCurves === false) return 'linear';
  return normalizeCurveInterpolation(opts && opts.curveInterpolation);
}

/**
 * Calcola il numero di suddivisioni geometriche per segmento:
 *   - se `curveInterpolation === 'linear'` / `opts?.enableSplineCurves === false` / `segLen <= 0.45px` -> 1 step (spezzata lineare pura)
 *   - `curveInterpolation === 'cardinal'` con tensione massima (`>= 0.995`) -> 1 step
 *   - smoothness <= 0.005 (0%):
 *     - se `opts?.disableZeroSparseCurve` (es. forme snappate) -> 1 step (1:1)
 *     - sui segmenti di scrittura libera (`segLen > 0.45px`) -> 2..6 suddivisioni continue
 *   - smoothness > 0.005 e > 0.45px -> 2..10 step adattivi alla lunghezza
 */
function _resolveZoomEffLen(segLen, opts) {
  const cs = (opts && Number.isFinite(opts.captureScale) && opts.captureScale > 0)
    ? opts.captureScale
    : 1.0;
  return segLen * (cs > 1.0 ? cs : 1.0);
}

export function computeSegmentSteps(segLen, smoothness, opts = null) {
  const mode = _resolveCurveModeFromOpts(opts);
  if (mode === 'linear') return 1;
  if (mode === 'cardinal' && normalizeCurveTension(opts && opts.curveTension) >= 0.995) {
    return 1;
  }
  const s = smoothness == null ? 0.5 : (smoothness < 0 ? 0 : (smoothness > 1 ? 1 : smoothness));
  const effLen = _resolveZoomEffLen(segLen, opts);
  if (effLen <= 0.45 && s <= 0.005) return 1;
  if (s <= 0.005) {
    if (opts && opts.disableZeroSparseCurve) return 1;
    if (effLen <= 3.5) return 2;
    if (effLen <= 9.0) return 3;
    if (effLen <= 18.0) return 4;
    if (effLen <= 32.0) return 5;
    return 6;
  }
  let base;
  if (effLen <= 2.5) base = 2;
  else if (effLen <= 6.0) base = 3;
  else if (effLen <= 12.0) base = 4;
  else if (effLen <= 22.0) base = 5;
  else if (effLen <= 34.0) base = 6;
  else base = Math.min(10, Math.ceil(effLen / 5));
  if (s > 0.65 && effLen > 6) {
    return Math.min(10, base + 1);
  }
  return base;
}

/**
 * Varianti ottimizzate per piattaforma di `computeSegmentSteps`.
 */
export function computePlatformSegmentSteps(segLen, smoothness, platform = 'desktop', caps = null, opts = null) {
  const base = computeSegmentSteps(segLen, smoothness, opts);
  const effLen = _resolveZoomEffLen(segLen, opts);
  return getAdaptiveSegmentSteps(base, getDeviceProfile(platform), effLen, smoothness, caps);
}

/**
 * Peso di curvatura:
 *   - `'linear'` / `opts?.enableSplineCurves === false` -> 0 (spezzata lineare)
 *   - `'quadratic'` / `'bspline'` -> 1 sui segmenti attivi (`effLen > 0.45px` o `smoothness > 0.005`)
 *   - `'cardinal'` -> `(1 - curveTension)` scalato su eventuale floor micro-segmento
 *   - `'catmull-rom'` -> `[0..0.90]` sopra `0.45px` su schermo a 0%, `[0.04..1.0]` con slider > 0%
 */
export function computeCurveWeight(smoothness, segLen = 0, opts = null) {
  const mode = _resolveCurveModeFromOpts(opts);
  if (mode === 'linear') return 0;
  const s = smoothness == null ? 0.5 : (smoothness < 0 ? 0 : (smoothness > 1 ? 1 : smoothness));
  const effLen = _resolveZoomEffLen(segLen, opts);
  if (opts && opts.disableZeroSparseCurve && s <= 0.005) return 0;
  if (mode === 'quadratic' || mode === 'bspline') {
    if (s <= 0.005 && effLen <= 0.45) return 0;
    return 1;
  }
  if (mode === 'cardinal') {
    if (s <= 0.005 && effLen <= 0.45) return 0;
    const slack = 1 - normalizeCurveTension(opts && opts.curveTension);
    if (slack <= 0.005) return 0;
    if (s <= 0.005 && effLen > 0.45) {
      const sparseT = Math.min(1, (effLen - 0.45) / 2.35);
      return slack * sparseT;
    }
    return slack;
  }

  let sparseFloor = 0;
  if (!(opts && opts.disableZeroSparseCurve) && effLen > 0.45) {
    const sparseT = Math.min(1, (effLen - 0.45) / 2.35);
    sparseFloor = 0.90 * sparseT;
  }
  if (s <= 0.005) return sparseFloor;
  const t = (s - 0.005) / 0.995;
  const sliderWeight = Math.min(1, 0.04 + 0.96 * Math.pow(t, 0.72));
  return Math.max(sparseFloor, sliderWeight);
}

/**
 * Pre-calcola i coefficienti di interpolazione del segmento `[p1, p2]`:
 *   - `'catmull-rom'`: Centripetal Catmull-Rom (α=0.5, Barry-Goldman) con protezione spigoli netti
 *   - `'cardinal'`: Cardinal Spline con tensione configurabile (`0` morbida .. `1` tesa/lineare) normalizzata su corda
 *   - `'bspline'`: B-spline cubica uniforme approssimante ($C^2$ continua internamente, stile PencilKit) con estremi ancorati
 *   - `'quadratic'`: Bézier quadratica ai punti medi ($C^1$ continua tra i punti medi adiacenti)
 *   - `'linear'`: spezzata lineare pura
 */
export function prepareSegmentCurve(out, p0, p1, p2, p3, segLen, smoothness, opts = null) {
  const mode = _resolveCurveModeFromOpts(opts);
  const s = smoothness == null ? 0.5 : smoothness;
  out.interpolation = mode;

  if (segLen <= 1e-4 || mode === 'linear') {
    out.linear = true;
    out.isQuad = false;
    out.isBSpline = false;
    return out;
  }

  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const w = computeCurveWeight(s, segLen, opts);
  if (w <= 1e-6) {
    out.linear = true;
    out.isQuad = false;
    out.isBSpline = false;
    out.m1x = dx;
    out.m1y = dy;
    out.m2x = dx;
    out.m2y = dy;
    return out;
  }

  if (mode === 'bspline') {
    const isStart = Math.abs(p1.x - p0.x) <= 1e-4 && Math.abs(p1.y - p0.y) <= 1e-4;
    const isEnd = Math.abs(p3.x - p2.x) <= 1e-4 && Math.abs(p3.y - p2.y) <= 1e-4;
    out.linear = false;
    out.isQuad = false;
    out.isBSpline = true;
    out.b0x = isStart ? (2 * p1.x - p2.x) : p0.x;
    out.b0y = isStart ? (2 * p1.y - p2.y) : p0.y;
    out.b1x = p1.x;
    out.b1y = p1.y;
    out.b2x = p2.x;
    out.b2y = p2.y;
    out.b3x = isEnd ? (2 * p2.x - p1.x) : p3.x;
    out.b3y = isEnd ? (2 * p2.y - p1.y) : p3.y;
    return out;
  }

  if (mode === 'quadratic') {
    const startAtVertex = Boolean(
      (opts && opts.quadStartAtVertex) ||
      (Math.abs(p1.x - p0.x) <= 1e-4 && Math.abs(p1.y - p0.y) <= 1e-4)
    );
    const ax = startAtVertex ? p1.x : (p0.x + p1.x) * 0.5;
    const ay = startAtVertex ? p1.y : (p0.y + p1.y) * 0.5;
    const bx = (p1.x + p2.x) * 0.5;
    const by = (p1.y + p2.y) * 0.5;
    out.linear = false;
    out.isQuad = true;
    out.isBSpline = false;
    out.qx0 = ax;
    out.qy0 = ay;
    out.qcx = startAtVertex ? (ax + bx) * 0.5 : p1.x;
    out.qcy = startAtVertex ? (ay + by) * 0.5 : p1.y;
    out.qx1 = bx;
    out.qy1 = by;
    return out;
  }

  out.isQuad = false;
  out.isBSpline = false;
  const l01 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  const l23 = Math.hypot(p3.x - p2.x, p3.y - p2.y);

  const cs = (opts && Number.isFinite(opts.captureScale) && opts.captureScale > 0)
    ? opts.captureScale
    : 1.0;
  const csLeg = cs > 1.0 ? cs : 1.0;
  const relPhys = resolveRelativePhysicalDensity(
    (opts && (opts.platform || opts.platformFamily)) || 'desktop',
    opts && opts.physicalDensityRatio != null ? opts.physicalDensityRatio : null
  );

  let w1 = w;
  let w2 = w;
  if (l01 > 1e-3) {
    const cos1 = ((p1.x - p0.x) * dx + (p1.y - p0.y) * dy) / (l01 * segLen);
    if (cos1 <= -0.20) {
      w1 = 0;
    } else if (cos1 < 0.72) {
      const minLeg1 = (l01 < segLen ? l01 : segLen) * csLeg;
      let cornerFactor1 = 1;
      if (cos1 <= 0.15) {
        cornerFactor1 = 0;
      } else if (s <= 0.005) {
        if (cos1 <= 0.35) {
          cornerFactor1 = 0;
        } else {
          const u = (cos1 - 0.35) / 0.37;
          cornerFactor1 = u * u * (3 - 2 * u);
        }
      } else if (cos1 < 0.42) {
        const u = (cos1 - 0.15) / 0.27;
        cornerFactor1 = u * u * (3 - 2 * u);
      }

      if (cornerFactor1 < 1) {
        let legScale1;
        if (s <= 0.005) {
          const smoothLegScale1 = Math.min(1, Math.max(0, (minLeg1 - 4.5 * relPhys) / (4.0 * relPhys)));
          const sharpLegScale1 = cos1 <= 0.20 ? Math.min(1, Math.max(0.45, minLeg1 / (2.2 * relPhys))) : 0;
          legScale1 = smoothLegScale1 > sharpLegScale1 ? smoothLegScale1 : sharpLegScale1;
        } else {
          // Protezione su micro-gomiti ravvicinati (<= 5.2 mm*px fisici) senza appiattire le curve 60Hz
          legScale1 = Math.max(0, Math.min(1, (5.2 * relPhys - minLeg1) / (3.2 * relPhys)));
        }
        if (legScale1 > 1e-4) {
          w1 *= 1 - legScale1 * (1 - cornerFactor1);
        }
      }
    }
  }
  if (l23 > 1e-3) {
    const cos2 = (dx * (p3.x - p2.x) + dy * (p3.y - p2.y)) / (segLen * l23);
    if (cos2 <= -0.20) {
      w2 = 0;
    } else if (cos2 < 0.72) {
      const minLeg2 = (segLen < l23 ? segLen : l23) * csLeg;
      let cornerFactor2 = 1;
      if (cos2 <= 0.15) {
        cornerFactor2 = 0;
      } else if (s <= 0.005) {
        if (cos2 <= 0.35) {
          cornerFactor2 = 0;
        } else {
          const u = (cos2 - 0.35) / 0.37;
          cornerFactor2 = u * u * (3 - 2 * u);
        }
      } else if (cos2 < 0.42) {
        const u = (cos2 - 0.15) / 0.27;
        cornerFactor2 = u * u * (3 - 2 * u);
      }

      if (cornerFactor2 < 1) {
        let legScale2;
        if (s <= 0.005) {
          const smoothLegScale2 = Math.min(1, Math.max(0, (minLeg2 - 4.5 * relPhys) / (4.0 * relPhys)));
          const sharpLegScale2 = cos2 <= 0.20 ? Math.min(1, Math.max(0.45, minLeg2 / (2.2 * relPhys))) : 0;
          legScale2 = smoothLegScale2 > sharpLegScale2 ? smoothLegScale2 : sharpLegScale2;
        } else {
          legScale2 = Math.max(0, Math.min(1, (5.2 * relPhys - minLeg2) / (3.2 * relPhys)));
        }
        if (legScale2 > 1e-4) {
          w2 *= 1 - legScale2 * (1 - cornerFactor2);
        }
      }
    }
  }
  if (w1 <= 1e-6 && w2 <= 1e-6) {
    out.linear = true;
    out.m1x = dx;
    out.m1y = dy;
    out.m2x = dx;
    out.m2y = dy;
    return out;
  }

  out.linear = false;
  const segSq = segLen * segLen;

  if (mode === 'cardinal') {
    // Cardinal spline normalizzata sul rapporto di corda (con guadagno elastico distinto da Catmull-Rom) e clamp monotono anti-occhiello.
    let m1x = dx;
    let m1y = dy;
    if (l01 > 1e-3) {
      const factor1 = (1.40 * segLen) / Math.max(1e-4, l01 + segLen);
      m1x = (p2.x - p0.x) * factor1;
      m1y = (p2.y - p0.y) * factor1;
    }
    let m2x = dx;
    let m2y = dy;
    if (l23 > 1e-3) {
      const factor2 = (1.40 * segLen) / Math.max(1e-4, segLen + l23);
      m2x = (p3.x - p1.x) * factor2;
      m2y = (p3.y - p1.y) * factor2;
    }

    const proj1 = m1x * dx + m1y * dy;
    if (proj1 < -0.15 * segSq) {
      m1x = dx * 0.45;
      m1y = dy * 0.45;
    } else if (proj1 < 0) {
      const inv = proj1 / segSq;
      m1x -= inv * dx;
      m1y -= inv * dy;
    }
    const proj2 = m2x * dx + m2y * dy;
    if (proj2 < -0.15 * segSq) {
      m2x = dx * 0.45;
      m2y = dy * 0.45;
    } else if (proj2 < 0) {
      const inv = proj2 / segSq;
      m2x -= inv * dx;
      m2y -= inv * dy;
    }

    const maxMag = segLen * 1.15;
    const m1Len = Math.hypot(m1x, m1y);
    if (m1Len > maxMag) {
      const scale = maxMag / m1Len;
      m1x *= scale;
      m1y *= scale;
    }
    const m2Len = Math.hypot(m2x, m2y);
    if (m2Len > maxMag) {
      const scale = maxMag / m2Len;
      m2x *= scale;
      m2y *= scale;
    }
    out.m1x = dx + (m1x - dx) * w1;
    out.m1y = dy + (m1y - dy) * w1;
    out.m2x = dx + (m2x - dx) * w2;
    out.m2y = dy + (m2y - dy) * w2;
    return out;
  }

  const d12 = Math.sqrt(Math.max(1e-4, segLen));

  let m1x = dx;
  let m1y = dy;
  if (l01 > 1e-3) {
    const d01 = Math.sqrt(l01);
    m1x = d12 * ((p1.x - p0.x) / d01 - (p2.x - p0.x) / (d01 + d12) + dx / d12);
    m1y = d12 * ((p1.y - p0.y) / d01 - (p2.y - p0.y) / (d01 + d12) + dy / d12);
  }

  let m2x = dx;
  let m2y = dy;
  if (l23 > 1e-3) {
    const d23 = Math.sqrt(l23);
    m2x = d12 * ((p3.x - p2.x) / d23 - (p3.x - p1.x) / (d12 + d23) + dx / d12);
    m2y = d12 * ((p3.y - p2.y) / d23 - (p3.y - p1.y) / (d12 + d23) + dy / d12);
  }

  // Clamp monotono lungo la corda: garantisce m · d >= 0 e |m| <= 0.92 * segLen -> zero occhielli intra-segmento
  const proj1 = m1x * dx + m1y * dy;
  if (proj1 < -0.15 * segSq) {
    m1x = dx * 0.45;
    m1y = dy * 0.45;
  } else if (proj1 < 0) {
    const inv = proj1 / segSq;
    m1x -= inv * dx;
    m1y -= inv * dy;
  }
  const proj2 = m2x * dx + m2y * dy;
  if (proj2 < -0.15 * segSq) {
    m2x = dx * 0.45;
    m2y = dy * 0.45;
  } else if (proj2 < 0) {
    const inv = proj2 / segSq;
    m2x -= inv * dx;
    m2y -= inv * dy;
  }

  const maxMag = segLen * 0.92;
  const m1Len = Math.hypot(m1x, m1y);
  if (m1Len > maxMag) {
    const scale = maxMag / m1Len;
    m1x *= scale;
    m1y *= scale;
  }
  const m2Len = Math.hypot(m2x, m2y);
  if (m2Len > maxMag) {
    const scale = maxMag / m2Len;
    m2x *= scale;
    m2y *= scale;
  }

  // Equivalente al blend lineare->curva via identità Hermite (m=dx => P(t)=p1+t*dx)
  out.m1x = dx + (m1x - dx) * w1;
  out.m1y = dy + (m1y - dy) * w1;
  out.m2x = dx + (m2x - dx) * w2;
  out.m2y = dy + (m2y - dy) * w2;
  return out;
}

export function evalSegmentCurveInto(out, p1, p2, curve, t) {
  if (curve.linear) {
    out.x = p1.x + (p2.x - p1.x) * t;
    out.y = p1.y + (p2.y - p1.y) * t;
    return;
  }
  if (curve.isQuad) {
    const u = 1 - t;
    const u2 = u * u;
    const b = 2 * u * t;
    const t2 = t * t;
    out.x = u2 * curve.qx0 + b * curve.qcx + t2 * curve.qx1;
    out.y = u2 * curve.qy0 + b * curve.qcy + t2 * curve.qy1;
    return;
  }
  if (curve.isBSpline) {
    const u = 1 - t;
    const t2 = t * t;
    const t3 = t2 * t;
    const w0 = u * u * u;
    const w1 = 3 * t3 - 6 * t2 + 4;
    const w2 = -3 * t3 + 3 * t2 + 3 * t + 1;
    const w3 = t3;
    const inv6 = 1 / 6;
    out.x = (w0 * curve.b0x + w1 * curve.b1x + w2 * curve.b2x + w3 * curve.b3x) * inv6;
    out.y = (w0 * curve.b0y + w1 * curve.b1y + w2 * curve.b2y + w3 * curve.b3y) * inv6;
    return;
  }
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  out.x = h00 * p1.x + h10 * curve.m1x + h01 * p2.x + h11 * curve.m2x;
  out.y = h00 * p1.y + h10 * curve.m1y + h01 * p2.y + h11 * curve.m2y;
}



