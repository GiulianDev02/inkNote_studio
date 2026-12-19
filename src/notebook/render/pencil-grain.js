/**
 * @module features/render/pencil-grain
 *
 * Motore di resa grafite / pastello su carta ruvida:
 *   - Tile di grana carta secca toroidale (seamless 192×192 scalata 0.5× in pagina)
 *     con micro-pori calibrati per restare ben leggibile anche a pressione leggera,
 *     aumentando la compattezza al crescere della pressione.
 *   - Profilo esterno micro-irregolare deterministico lungo la spina (senza particelle
 *     staccate né auto-intersezioni) combinato a 3 fasce concentriche zero-GC:
 *     1. Velo poroso esterno (1.10×) che ammorbidisce i bordi lungo la trama della carta;
 *     2. Corpo granuloso principale (0.94×) pieno e leggibile effetto pastello;
 *     3. Nucleo centrale (0.58×) per nitidezza a penna dritta, sfumato sul tilt per ombreggiare.
 */

import {
  computePlatformSegmentSteps,
  prepareSegmentCurve,
  evalSegmentCurveInto
} from './stroke-geometry.js';
import { state } from '../../shared/core/state.js';
import { parseHexRgb } from './canvas-helpers.js';
import { fastHypot } from '../../shared/core/helpers.js';
import { computeTiltNorm } from '../tools/ink/pen-style.js';
import { computeCumulativeOverlapPasses } from './overlap-passes.js';
import {
  getPenCapabilities,
  resolveRelativePhysicalDensity
} from '../platform/profiles/index.js';
import { createCanvasSurface, releaseCanvasSurface } from './canvas-factory.js';

const IS_BROWSER_MAIN = typeof window !== 'undefined' && typeof document !== 'undefined';
const MAIN_SCRATCH_IDLE_MS = 15000;

export const GRAPHITE_TILE_SIZE = 192;
export const GRAPHITE_DENSITY_TIERS = 4;
const GRAPHITE_TILE_CACHE_MAX = 24;
const GRAPHITE_SKIRT_OUTSET = 1.10;
const GRAPHITE_BODY_INSET = 0.94;
const GRAPHITE_CORE_INSET = 0.58;
const GRAPHITE_HEART_INSET = 0.36;

// Soglie progressive dry-media sulla stessa altezza carta (monotonicamente decrescenti):
// a pressione leggera mantiene un velo pastello anche nelle valli (zero buchi vuoti lungo il tratto)
// con forte contrasto di grana tra creste e avvallamenti, saturando progressivamente con la pressione.
const GRAPHITE_TIER_CURVES = [
  { cutLow: 0.32, span: 0.34, valleyFloor: 0.20, ceiling: 0.94 }, // Tier 0: sfiorato / leggero (grana pastello evidente ma continua)
  { cutLow: 0.25, span: 0.35, valleyFloor: 0.34, ceiling: 0.97 }, // Tier 1: medio-leggero (grana equilibrata)
  { cutLow: 0.18, span: 0.36, valleyFloor: 0.52, ceiling: 1.00 }, // Tier 2: medio-forte (riempimento pastello)
  { cutLow: 0.10, span: 0.36, valleyFloor: 0.74, ceiling: 1.00 }  // Tier 3: forte / calcato (pastello intenso con micro-grana)
];

const _pencilPtB = { x: 0, y: 0 };
const _pencilSegCurve = { linear: false, m1x: 0, m1y: 0, m2x: 0, m2y: 0 };
const _graphiteTileCache = new Map();
let _graphitePatternCache = new WeakMap();
let _paperHeightField = null;
let _pencilGrainIdleTimer = null;

function _clearPencilGrainIdleTimer() {
  if (_pencilGrainIdleTimer !== null) {
    clearTimeout(_pencilGrainIdleTimer);
    _pencilGrainIdleTimer = null;
  }
}

function _schedulePencilGrainIdleRelease() {
  if (!IS_BROWSER_MAIN) return;
  _clearPencilGrainIdleTimer();
  _pencilGrainIdleTimer = setTimeout(() => {
    _pencilGrainIdleTimer = null;
    releasePencilGrainCaches();
  }, MAIN_SCRATCH_IDLE_MS);
}

// Buffer SoA riutilizzabili per eliminare allocazioni JS per ogni segmento/tratto Matita
let _pSpineCap = 512;
let _pSpineX = new Float32Array(_pSpineCap);
let _pSpineY = new Float32Array(_pSpineCap);
let _pSpineW = new Float32Array(_pSpineCap);
let _pSpineP = new Float32Array(_pSpineCap);
let _pSpineT = new Float32Array(_pSpineCap);
let _pSpineLen = 0;

let _pContourCap = 512;
let _pLeftX = new Float32Array(_pContourCap);
let _pLeftY = new Float32Array(_pContourCap);
let _pRightX = new Float32Array(_pContourCap);
let _pRightY = new Float32Array(_pContourCap);
let _pBaseNX = new Float32Array(_pContourCap);
let _pBaseNY = new Float32Array(_pContourCap);
let _pBaseHwL = new Float32Array(_pContourCap);
let _pBaseHwR = new Float32Array(_pContourCap);
let _pContourLen = 0;
let _pContourPhysFloor = 1.0;
let _pContourMaxBaseHw = 0;
let _pContourDisableVisualFilters = false;
let _pActiveInsetScale = NaN;

function _ensurePSpineCap(needed) {
  if (needed <= _pSpineCap) return;
  let nextCap = _pSpineCap * 2;
  while (nextCap < needed) nextCap *= 2;
  const nx = new Float32Array(nextCap);
  const ny = new Float32Array(nextCap);
  const nw = new Float32Array(nextCap);
  const np = new Float32Array(nextCap);
  const nt = new Float32Array(nextCap);
  if (_pSpineLen > 0) {
    nx.set(_pSpineX.subarray(0, _pSpineLen));
    ny.set(_pSpineY.subarray(0, _pSpineLen));
    nw.set(_pSpineW.subarray(0, _pSpineLen));
    np.set(_pSpineP.subarray(0, _pSpineLen));
    nt.set(_pSpineT.subarray(0, _pSpineLen));
  }
  _pSpineX = nx;
  _pSpineY = ny;
  _pSpineW = nw;
  _pSpineP = np;
  _pSpineT = nt;
  _pSpineCap = nextCap;
}

function _pushPSpine(x, y, w, p, t, minDistSq = 0) {
  if (minDistSq > 0 && _pSpineLen > 0) {
    const dx = x - _pSpineX[_pSpineLen - 1];
    const dy = y - _pSpineY[_pSpineLen - 1];
    if (dx * dx + dy * dy < minDistSq) return;
  }
  if (_pSpineLen >= _pSpineCap) _ensurePSpineCap(_pSpineLen + 16);
  const idx = _pSpineLen++;
  _pSpineX[idx] = x;
  _pSpineY[idx] = y;
  _pSpineW[idx] = w;
  _pSpineP[idx] = p;
  _pSpineT[idx] = t;
}

function _sanitizePSpineMicroBacktracks(m, maxNeedlePx = 1.55) {
  let currLen = m;
  for (let pass = 0; pass < 4; pass++) {
    if (currLen < 3) break;
    let writeIdx = 1;
    let removed = 0;
    for (let i = 1; i < currLen - 1; i++) {
      const ax = _pSpineX[writeIdx - 1];
      const ay = _pSpineY[writeIdx - 1];
      const bx = _pSpineX[i];
      const by = _pSpineY[i];
      const cx = _pSpineX[i + 1];
      const cy = _pSpineY[i + 1];
      const abx = bx - ax;
      const aby = by - ay;
      const bcx = cx - bx;
      const bcy = cy - by;
      const abLen = fastHypot(abx, aby);
      const bcLen = fastHypot(bcx, bcy);
      const minLeg = abLen < bcLen ? abLen : bcLen;
      const maxLeg = abLen > bcLen ? abLen : bcLen;
      const dotProd = abx * bcx + aby * bcy;
      if (abLen <= maxNeedlePx && bcLen <= maxNeedlePx) {
        if (abLen < 1e-4 || bcLen < 1e-4 || dotProd < -0.35 * abLen * bcLen) {
          removed++;
          continue;
        }
      } else if (minLeg <= maxNeedlePx && maxLeg <= maxNeedlePx * 3.4) {
        if (minLeg < 1e-4 || dotProd < -0.45 * abLen * bcLen) {
          removed++;
          continue;
        }
      }
      if (i + 2 < currLen && abLen <= maxNeedlePx * 1.4 && bcLen <= maxNeedlePx * 1.4) {
        const dx = _pSpineX[i + 2];
        const dy = _pSpineY[i + 2];
        const cdx = dx - cx;
        const cdy = dy - cy;
        const cdLen = fastHypot(cdx, cdy);
        if (cdLen <= maxNeedlePx * 1.8 && abLen > 1e-4 && bcLen > 1e-4 && cdLen > 1e-4) {
          const dot2 = bcx * cdx + bcy * cdy;
          if (dotProd < 0.20 * abLen * bcLen && dot2 < 0.20 * bcLen * cdLen) {
            const netLen = fastHypot(dx - ax, dy - ay);
            if (netLen < (abLen + bcLen + cdLen) * 0.55) {
              removed += 2;
              i++;
              continue;
            }
          }
        }
      }
      if (writeIdx !== i) {
        _pSpineX[writeIdx] = bx;
        _pSpineY[writeIdx] = by;
        _pSpineW[writeIdx] = _pSpineW[i];
        _pSpineP[writeIdx] = _pSpineP[i];
        _pSpineT[writeIdx] = _pSpineT[i];
      }
      writeIdx++;
    }
    const endIdx = currLen - 1;
    if (writeIdx !== endIdx) {
      _pSpineX[writeIdx] = _pSpineX[endIdx];
      _pSpineY[writeIdx] = _pSpineY[endIdx];
      _pSpineW[writeIdx] = _pSpineW[endIdx];
      _pSpineP[writeIdx] = _pSpineP[endIdx];
      _pSpineT[writeIdx] = _pSpineT[endIdx];
    }
    currLen = writeIdx + 1;
    if (removed === 0) break;
  }
  return currLen;
}

function _ensurePContourCap(m) {
  if (m <= _pContourCap) return;
  let nextCap = _pContourCap * 2;
  while (nextCap < m) nextCap *= 2;
  _pLeftX = new Float32Array(nextCap);
  _pLeftY = new Float32Array(nextCap);
  _pRightX = new Float32Array(nextCap);
  _pRightY = new Float32Array(nextCap);
  _pBaseNX = new Float32Array(nextCap);
  _pBaseNY = new Float32Array(nextCap);
  _pBaseHwL = new Float32Array(nextCap);
  _pBaseHwR = new Float32Array(nextCap);
  _pContourCap = nextCap;
}

export function computeStrokeSeed(stroke) {
  const p0 = stroke?.points && stroke.points[0];
  if (!p0) return 0x5F3759DF;
  return (((p0.x * 100) | 0) ^ ((p0.y * 100) | 0) ^ (((stroke.size || 0) * 97) | 0) ^ 0x5F3759DF) >>> 0;
}

export function resolvePencilGrainTier(pressure) {
  const rawP = Number.isFinite(pressure) ? pressure : 0.5;
  const p = rawP < 0 ? 0 : (rawP > 1 ? 1 : rawP);
  if (p < 0.32) return 0;
  if (p < 0.54) return 1;
  if (p < 0.76) return 2;
  return 3;
}

const BASE_P_SPINE_CAP = 512;
const MAX_RETAINED_P_SPINE_CAP = 4096;
const BASE_P_CONTOUR_CAP = 512;
const MAX_RETAINED_P_CONTOUR_CAP = 4096;

function _trimPencilScratchIfOversized() {
  if (_pSpineCap > MAX_RETAINED_P_SPINE_CAP) {
    _pSpineCap = BASE_P_SPINE_CAP;
    _pSpineX = new Float32Array(BASE_P_SPINE_CAP);
    _pSpineY = new Float32Array(BASE_P_SPINE_CAP);
    _pSpineW = new Float32Array(BASE_P_SPINE_CAP);
    _pSpineP = new Float32Array(BASE_P_SPINE_CAP);
    _pSpineT = new Float32Array(BASE_P_SPINE_CAP);
    _pSpineLen = 0;
  }
  if (_pContourCap > MAX_RETAINED_P_CONTOUR_CAP) {
    _pContourCap = BASE_P_CONTOUR_CAP;
    _pLeftX = new Float32Array(BASE_P_CONTOUR_CAP);
    _pLeftY = new Float32Array(BASE_P_CONTOUR_CAP);
    _pRightX = new Float32Array(BASE_P_CONTOUR_CAP);
    _pRightY = new Float32Array(BASE_P_CONTOUR_CAP);
    _pBaseNX = new Float32Array(BASE_P_CONTOUR_CAP);
    _pBaseNY = new Float32Array(BASE_P_CONTOUR_CAP);
    _pBaseHwL = new Float32Array(BASE_P_CONTOUR_CAP);
    _pBaseHwR = new Float32Array(BASE_P_CONTOUR_CAP);
    _pContourLen = 0;
  }
}

export function releasePencilGrainCaches() {
  _clearPencilGrainIdleTimer();
  for (const entry of _graphiteTileCache.values()) {
    if (!entry) continue;
    if (entry.bitmap) releaseCanvasSurface(entry.bitmap);
    if (entry.canvas) releaseCanvasSurface(entry.canvas);
    entry.bitmap = null;
    entry.canvas = null;
  }
  _graphiteTileCache.clear();
  _graphitePatternCache = new WeakMap();
  _paperHeightField = null;
  _trimPencilScratchIfOversized();
}

function _periodicHash(ix, iy, gridN, seed) {
  const wx = ((ix % gridN) + gridN) % gridN;
  const wy = ((iy % gridN) + gridN) % gridN;
  let h = (((wx * 374761393) + (wy * 668265263)) ^ seed) >>> 0;
  h = ((h ^ (h >>> 13)) * 1274126177) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h & 0xFFFF) / 65535;
}

function _periodicValueNoise(x, y, size, cellPx, seed) {
  const gridN = (size / cellPx) | 0;
  const fx = x / cellPx;
  const fy = y / cellPx;
  const ix0 = Math.floor(fx);
  const iy0 = Math.floor(fy);
  const tx = fx - ix0;
  const ty = fy - iy0;
  const ux = tx * tx * (3 - 2 * tx);
  const uy = ty * ty * (3 - 2 * ty);
  const n00 = _periodicHash(ix0, iy0, gridN, seed);
  const n10 = _periodicHash(ix0 + 1, iy0, gridN, seed);
  const n01 = _periodicHash(ix0, iy0 + 1, gridN, seed);
  const n11 = _periodicHash(ix0 + 1, iy0 + 1, gridN, seed);
  const nx0 = n00 + (n10 - n00) * ux;
  const nx1 = n01 + (n11 - n01) * ux;
  return nx0 + (nx1 - nx0) * uy;
}

function _getPaperHeightField() {
  if (_paperHeightField) return _paperHeightField;
  const size = GRAPHITE_TILE_SIZE;
  const field = new Float32Array(size * size);
  const twoPiOverSize = (Math.PI * 2) / size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Grana carta pastello toroidale (100% seamless su 192×192, scalata 0.32× in pagina)
      const macro = _periodicValueNoise(x, y, size, 12, 0x243F6A88);
      const tooth = _periodicValueNoise(x, y, size, 4, 0x85A308D3);
      const fiber = _periodicValueNoise(x, y, size, 2, 0x13198A2E);
      const grit  = _periodicHash(x, y, size, 0x5BF03635);
      const weave = 0.5
        + 0.25 * Math.sin(twoPiOverSize * (32 * x + 16 * y))
        + 0.25 * Math.cos(twoPiOverSize * (16 * x - 32 * y));

      field[y * size + x] = macro * 0.12 + tooth * 0.44 + fiber * 0.30 + grit * 0.08 + weave * 0.06;
    }
  }
  _paperHeightField = field;
  return field;
}

function _getGraphiteTileEntry(hexColor, tier = 1) {
  const safeTier = tier < 0 ? 0 : (tier >= GRAPHITE_DENSITY_TIERS ? GRAPHITE_DENSITY_TIERS - 1 : (tier | 0));
  const colorKey = (hexColor || '#000000').toLowerCase();
  const key = `${colorKey}|${safeTier}`;
  const cached = _graphiteTileCache.get(key);
  if (cached) {
    _graphiteTileCache.delete(key);
    _graphiteTileCache.set(key, cached);
    _schedulePencilGrainIdleRelease();
    return cached;
  }

  const size = GRAPHITE_TILE_SIZE;
  const canvas = createCanvasSurface(size, size);
  if (!canvas) return null;
  const gctx = canvas.getContext('2d');
  if (!gctx) {
    releaseCanvasSurface(canvas);
    return null;
  }

  const rgb = parseHexRgb(colorKey) || { r: 15, g: 23, b: 42 };
  const field = _getPaperHeightField();
  const curve = GRAPHITE_TIER_CURVES[safeTier];
  const cutLow = curve.cutLow;
  const invSpan = 1 / curve.span;
  const valleyFloor = curve.valleyFloor;
  const ceilingSpan = curve.ceiling - valleyFloor;
  const img = gctx.createImageData(size, size);
  const data = img.data;
  const totalPx = size * size;

  for (let p = 0; p < totalPx; p++) {
    let t = (field[p] - cutLow) * invSpan;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const s = t * t * (3 - 2 * t);
    const peak = valleyFloor + ceilingSpan * s;

    const idx = p * 4;
    data[idx] = rgb.r;
    data[idx + 1] = rgb.g;
    data[idx + 2] = rgb.b;
    data[idx + 3] = Math.round(peak * 255);
  }
  gctx.putImageData(img, 0, 0);

  if (_graphiteTileCache.size >= GRAPHITE_TILE_CACHE_MAX) {
    const oldest = _graphiteTileCache.keys().next().value;
    const evicted = _graphiteTileCache.get(oldest);
    _graphiteTileCache.delete(oldest);
    if (evicted) {
      if (evicted.bitmap) releaseCanvasSurface(evicted.bitmap);
      if (evicted.canvas) releaseCanvasSurface(evicted.canvas);
      evicted.bitmap = null;
      evicted.canvas = null;
    }
  }

  const entry = { canvas, bitmap: null };
  _graphiteTileCache.set(key, entry);

  // Promuove in modo asincrono a ImageBitmap GPU-friendly per i pattern futuri
  if (typeof createImageBitmap === 'function') {
    try {
      createImageBitmap(canvas).then((bmp) => {
        if (_graphiteTileCache.get(key) === entry && bmp) {
          entry.bitmap = bmp;
          if (entry.canvas) {
            releaseCanvasSurface(entry.canvas);
            entry.canvas = null;
          }
        } else if (bmp && typeof bmp.close === 'function') {
          try { bmp.close(); } catch {}
        }
      }).catch(() => {});
    } catch {}
  }

  _schedulePencilGrainIdleRelease();
  return entry;
}

export function prewarmPencilGrainCache(hexColor = null) {
  if (typeof document === 'undefined') return false;
  const color = hexColor || state.currentColor || '#000000';
  _getPaperHeightField();
  return Boolean(_getGraphiteTileEntry(color, 1));
}

function _graphitePatternFor(ctx, resolvedColor, tier = 1) {
  if (!ctx || typeof ctx.createPattern !== 'function') return null;
  const safeTier = tier < 0 ? 0 : (tier >= GRAPHITE_DENSITY_TIERS ? GRAPHITE_DENSITY_TIERS - 1 : (tier | 0));
  const colorKey = (resolvedColor || '#000000').toLowerCase();
  const key = `${colorKey}|${safeTier}`;
  const tileEntry = _getGraphiteTileEntry(colorKey, safeTier);
  if (!tileEntry) return null;
  const isBitmap = Boolean(tileEntry.bitmap);
  const tile = tileEntry.bitmap || tileEntry.canvas;
  if (!tile) return null;

  let perCtx = _graphitePatternCache.get(ctx);
  const cached = perCtx ? perCtx.get(key) : null;
  if (cached && (!isBitmap || cached.isBitmap)) {
    return cached.pattern;
  }
  try {
    const pattern = ctx.createPattern(tile, 'repeat');
    if (pattern) {
      const MatrixCtor = typeof globalThis !== 'undefined' ? globalThis.DOMMatrix : null;
      if (typeof pattern.setTransform === 'function' && typeof MatrixCtor === 'function') {
        pattern.setTransform(new MatrixCtor().scale(0.38, 0.38));
      }
      if (!perCtx) {
        perCtx = new Map();
        _graphitePatternCache.set(ctx, perCtx);
      }
      if (!cached && perCtx.size >= GRAPHITE_TILE_CACHE_MAX) {
        const oldestKey = perCtx.keys().next().value;
        perCtx.delete(oldestKey);
      }
      perCtx.set(key, { pattern, isBitmap });
    }
    return pattern;
  } catch {
    return cached ? cached.pattern : null;
  }
}

export function computePencilLayerAlphas(pressure, tilt = 0, hasPattern = true) {
  const rawP = Number.isFinite(pressure) ? pressure : 0.5;
  const p = rawP < 0 ? 0 : (rawP > 1 ? 1 : rawP);
  const rawT = Number.isFinite(tilt) ? tilt : 0;
  const t = rawT < 0 ? 0 : (rawT > 1 ? 1 : rawT);

  const tone = Math.pow(p, 0.72);
  const skirt = hasPattern ? (0.25 + tone * 0.19) : (0.14 + tone * 0.24);
  const outer = hasPattern ? (0.54 + tone * 0.40) : (0.38 + tone * 0.56);

  const tiltFade = Math.max(0, 1 - t * 1.25);
  const coreTone = Math.pow(p, 0.68);
  const core = (hasPattern ? (0.36 + coreTone * 0.48) : (0.24 + coreTone * 0.52)) * tiltFade;

  const heartPressure = p > 0.72 ? (p - 0.72) / 0.28 : 0;
  const heartTilt = t < 0.45 ? (1 - t / 0.45) : 0;
  const heart = hasPattern ? (heartPressure * heartTilt * 0.18) : 0;

  return { skirt, outer, core, heart };
}

function _paperEdgeTooth(x, y, phase) {
  const s1 = Math.sin(x * 1.55 + y * 0.92 + phase);
  const s2 = Math.cos(x * 2.90 - y * 2.25 + phase * 1.6);
  const s3 = Math.sin(x * 4.45 + y * 3.70 - phase * 0.8);
  return s1 * 0.44 + s2 * 0.34 + s3 * 0.22;
}

function _collapseLocalPContourLoops(
  xs,
  ys,
  m,
  maxLoopSpan,
  maxMinorSpan = maxLoopSpan,
  maxMajorSpan = maxLoopSpan,
  maxLoopArc = Infinity
) {
  if (m < 4) return;
  for (let pass = 0; pass < 4; pass++) {
    let collapsed = 0;
    for (let k = 2; k < m; k++) {
      const px = xs[k];
      const py = ys[k];
      let guard = 0;
      let didCollapse = true;
      while (didCollapse && guard < 12) {
        didCollapse = false;
        guard++;
        const cx = xs[k - 1];
        const cy = ys[k - 1];
        const cdx = px - cx;
        const cdy = py - cy;
        if (cdx * cdx + cdy * cdy < 1e-6) break;

        const minJ = Math.max(0, k - 240);
        const minSegX = cx < px ? cx : px;
        const maxSegX = cx > px ? cx : px;
        const minSegY = cy < py ? cy : py;
        const maxSegY = cy > py ? cy : py;

        let incMinX = cx, incMaxX = cx, incMinY = cy, incMaxY = cy;
        let incArc = 0;
        let prevArcX = cx;
        let prevArcY = cy;
        for (let j = k - 3; j >= minJ; j--) {
          const bx = xs[j + 1];
          const by = ys[j + 1];
          incArc += fastHypot(prevArcX - bx, prevArcY - by);
          prevArcX = bx;
          prevArcY = by;
          if (incArc > maxLoopArc) break;

          if (bx < incMinX) incMinX = bx;
          if (bx > incMaxX) incMaxX = bx;
          if (by < incMinY) incMinY = by;
          if (by > incMaxY) incMaxY = by;
          const incW = incMaxX - incMinX;
          const incH = incMaxY - incMinY;
          if (incW > maxMajorSpan || incH > maxMajorSpan || (incW > maxLoopSpan && incH > maxLoopSpan)) break;

          const ax = xs[j];
          const ay = ys[j];
          if ((ax > bx ? ax : bx) < minSegX || (ax < bx ? ax : bx) > maxSegX) continue;
          if ((ay > by ? ay : by) < minSegY || (ay < by ? ay : by) > maxSegY) continue;

          const abx = bx - ax;
          const aby = by - ay;
          const denom = abx * cdy - aby * cdx;
          if (Math.abs(denom) <= 1e-9) continue;

          const acx = cx - ax;
          const acy = cy - ay;
          const u = (acx * cdy - acy * cdx) / denom;
          const v = (acx * aby - acy * abx) / denom;
          if (u < 0 || u > 1 || v < 0 || v > 1) continue;
          if (u > 0.9999 && v < 0.0001) continue;

          const ix = ax + u * abx;
          const iy = ay + u * aby;
          const loopArc = incArc + fastHypot(bx - ix, by - iy) + fastHypot(ix - cx, iy - cy);
          if (loopArc > maxLoopArc) continue;

          const bW = (incMaxX > ix ? incMaxX : ix) - (incMinX < ix ? incMinX : ix);
          const bH = (incMaxY > iy ? incMaxY : iy) - (incMinY < iy ? incMinY : iy);
          const minDim = bW < bH ? bW : bH;
          const maxDim = bW > bH ? bW : bH;
          if (maxDim <= maxLoopSpan || (minDim <= maxMinorSpan && maxDim <= maxMajorSpan)) {
            let changed = false;
            for (let p = j + 1; p < k; p++) {
              if (Math.abs(xs[p] - ix) > 1e-4 || Math.abs(ys[p] - iy) > 1e-4) {
                changed = true;
              }
              xs[p] = ix;
              ys[p] = iy;
            }
            if (!changed) continue;
            collapsed++;
            didCollapse = true;
            break;
          }
        }
      }
    }
    if (collapsed === 0) break;
  }
}

function _computePContour(m, minWidthFloor = 0.8, joinDirX = 0, joinDirY = 0, outerScale = GRAPHITE_SKIRT_OUTSET, contourCfg = null) {
  _ensurePContourCap(m);
  const disableVisualFilters = Boolean(contourCfg && contourCfg.disableVisualFilters);
  const relPhys = (contourCfg && Number.isFinite(contourCfg.relPhys) && contourCfg.relPhys > 0) ? contourCfg.relPhys : 1.0;
  const cs = (contourCfg && Number.isFinite(contourCfg.cs) && contourCfg.cs > 0) ? contourCfg.cs : 1.0;
  const physFloor = relPhys / (cs > 1.0 ? cs : 1.0);
  let lastNx = 0, lastNy = 1;
  let maxBaseHw = 0;
  const hasJoinDir = fastHypot(joinDirX, joinDirY) > 0.01;
  const minTangentSq = 4.0 * physFloor * physFloor;
  for (let i = 0; i < m; i++) {
    let tx, ty;
    if (i === 0 && hasJoinDir) {
      tx = joinDirX;
      ty = joinDirY;
    } else {
      const iPrev = i > 0 ? i - 1 : 0;
      const iNext = i < m - 1 ? i + 1 : m - 1;
      tx = _pSpineX[iNext] - _pSpineX[iPrev];
      ty = _pSpineY[iNext] - _pSpineY[iPrev];
      if (!disableVisualFilters && tx * tx + ty * ty < minTangentSq && m > 3) {
        const iPrev2 = i > 1 ? i - 2 : 0;
        const iNext2 = i < m - 2 ? i + 2 : m - 1;
        const tx2 = _pSpineX[iNext2] - _pSpineX[iPrev2];
        const ty2 = _pSpineY[iNext2] - _pSpineY[iPrev2];
        const len1Sq = tx * tx + ty * ty;
        const len2Sq = tx2 * tx2 + ty2 * ty2;
        if (len2Sq > len1Sq && (len1Sq < 1e-6 || (tx * tx2 + ty * ty2) > 0.25 * Math.sqrt(len1Sq * len2Sq))) {
          tx = tx2;
          ty = ty2;
        }
      }
    }
    const tLen = fastHypot(tx, ty);
    let nx = lastNx, ny = lastNy;
    if (tLen > 0.01) {
      nx = -ty / tLen;
      ny = tx / tLen;
      lastNx = nx;
      lastNy = ny;
    }
    const sx = _pSpineX[i];
    const sy = _pSpineY[i];
    const baseHw = Math.max(_pSpineW[i], minWidthFloor) * 0.5;
    if (baseHw > maxBaseHw) maxBaseHw = baseHw;

    // Micro-irregolarità organica asimmetrica sui due bordi (deterministica su (sx, sy)):
    // memorizzata in forma unitaria per poter collassare gli auto-incroci alla scala esatta di ogni fascia.
    const toothAmp = disableVisualFilters ? 0 : Math.min(0.14, 0.08 + Math.min(0.06, _pSpineT[i] * 0.06));
    const baseHwL = baseHw * (1 + _paperEdgeTooth(sx, sy, 0.7) * toothAmp);
    const baseHwR = baseHw * (1 + _paperEdgeTooth(sx, sy, 4.1) * toothAmp);

    _pBaseNX[i] = nx;
    _pBaseNY[i] = ny;
    _pBaseHwL[i] = baseHwL;
    _pBaseHwR[i] = baseHwR;
  }

  _pContourLen = m;
  _pContourPhysFloor = physFloor;
  _pContourMaxBaseHw = maxBaseHw;
  _pContourDisableVisualFilters = disableVisualFilters;
  _pActiveInsetScale = NaN;
  _materializePContourForInset(outerScale);
}

function _materializePContourForInset(insetScale) {
  const m = _pContourLen;
  if (m <= 0 || Math.abs(_pActiveInsetScale - insetScale) < 1e-4) return;
  _pActiveInsetScale = insetScale;

  for (let i = 0; i < m; i++) {
    const sx = _pSpineX[i];
    const sy = _pSpineY[i];
    const nx = _pBaseNX[i];
    const ny = _pBaseNY[i];
    const lOff = _pBaseHwL[i] * insetScale;
    const rOff = _pBaseHwR[i] * insetScale;
    _pLeftX[i] = sx + nx * lOff;
    _pLeftY[i] = sy + ny * lOff;
    _pRightX[i] = sx - nx * rOff;
    _pRightY[i] = sy - ny * rOff;
  }

  if (!_pContourDisableVisualFilters && m >= 4) {
    const layerHw = _pContourMaxBaseHw * insetScale;
    const maxLoopSpan = Math.max(2.0 * _pContourPhysFloor, layerHw * 2.7);
    const maxMinorSpan = Math.max(1.5 * _pContourPhysFloor, layerHw * 2.0);
    const maxMajorSpan = Math.max(2.8 * _pContourPhysFloor, layerHw * 3.9);
    const maxLoopArc = Math.max(3.2 * _pContourPhysFloor, layerHw * 7.8);
    _collapseLocalPContourLoops(_pLeftX, _pLeftY, m, maxLoopSpan, maxMinorSpan, maxMajorSpan, maxLoopArc);
    _collapseLocalPContourLoops(_pRightX, _pRightY, m, maxLoopSpan, maxMinorSpan, maxMajorSpan, maxLoopArc);
  }
}

function _appendContourSubpath(ctx, startIdx, endIdx, minWidthFloor, roundStart, roundEnd, insetScale = 1.0) {
  const hwFloor = minWidthFloor * Math.min(1, insetScale);
  if (startIdx >= endIdx) {
    const hw = Math.max(_pSpineW[startIdx] * insetScale, hwFloor) * 0.5;
    ctx.moveTo(_pSpineX[startIdx] + hw, _pSpineY[startIdx]);
    ctx.arc(_pSpineX[startIdx], _pSpineY[startIdx], hw, 0, Math.PI * 2);
    ctx.closePath();
    return;
  }
  _materializePContourForInset(insetScale);

  let lastX = _pLeftX[startIdx];
  let lastY = _pLeftY[startIdx];
  ctx.moveTo(lastX, lastY);
  for (let i = startIdx + 1; i <= endIdx; i++) {
    const lx = _pLeftX[i];
    const ly = _pLeftY[i];
    if (Math.abs(lx - lastX) > 1e-3 || Math.abs(ly - lastY) > 1e-3) {
      ctx.lineTo(lx, ly);
      lastX = lx;
      lastY = ly;
    }
  }
  if (roundEnd) {
    const tailX = _pSpineX[endIdx];
    const tailY = _pSpineY[endIdx];
    const tailPrevX = _pSpineX[endIdx - 1];
    const tailPrevY = _pSpineY[endIdx - 1];
    const endAng = Math.atan2(tailY - tailPrevY, tailX - tailPrevX);
    const endHw = Math.max(_pSpineW[endIdx] * insetScale, hwFloor) * 0.5;
    ctx.arc(tailX, tailY, endHw, endAng + Math.PI * 0.5, endAng - Math.PI * 0.5, true);
    lastX = _pRightX[endIdx];
    lastY = _pRightY[endIdx];
  } else {
    const rxEnd = _pRightX[endIdx];
    const ryEnd = _pRightY[endIdx];
    if (Math.abs(rxEnd - lastX) > 1e-3 || Math.abs(ryEnd - lastY) > 1e-3) {
      ctx.lineTo(rxEnd, ryEnd);
      lastX = rxEnd;
      lastY = ryEnd;
    }
  }
  for (let i = endIdx - (roundEnd ? 1 : 0); i >= startIdx; i--) {
    const rx = _pRightX[i];
    const ry = _pRightY[i];
    if (Math.abs(rx - lastX) > 1e-3 || Math.abs(ry - lastY) > 1e-3) {
      ctx.lineTo(rx, ry);
      lastX = rx;
      lastY = ry;
    }
  }
  if (roundStart) {
    const headX = _pSpineX[startIdx];
    const headY = _pSpineY[startIdx];
    const headNextX = _pSpineX[startIdx + 1];
    const headNextY = _pSpineY[startIdx + 1];
    const startAng = Math.atan2(headNextY - headY, headNextX - headX);
    const startHw = Math.max(_pSpineW[startIdx] * insetScale, hwFloor) * 0.5;
    ctx.arc(headX, headY, startHw, startAng - Math.PI * 0.5, startAng + Math.PI * 0.5, true);
  }
  ctx.closePath();
}

function _normalizePencilClipRect(clipRect) {
  if (!clipRect || typeof clipRect !== 'object') return null;
  const minX = clipRect.minX != null ? clipRect.minX : clipRect.x;
  const minY = clipRect.minY != null ? clipRect.minY : clipRect.y;
  const maxX = clipRect.maxX != null ? clipRect.maxX : (minX != null && clipRect.w != null ? minX + clipRect.w : null);
  const maxY = clipRect.maxY != null ? clipRect.maxY : (minY != null && clipRect.h != null ? minY + clipRect.h : null);
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    return null;
  }
  if (maxX <= minX || maxY <= minY) return null;
  return { minX, minY, maxX, maxY };
}

function _appendClippedContourSubpaths(ctx, startIdx, endIdx, minWidthFloor, roundStart, roundEnd, normClip, insetScale = 1.0) {
  if (!normClip) {
    _appendContourSubpath(ctx, startIdx, endIdx, minWidthFloor, roundStart, roundEnd, insetScale);
    return true;
  }
  if (startIdx >= endIdx) {
    const hw = Math.max(_pSpineW[startIdx] * insetScale, minWidthFloor * Math.min(1, insetScale)) * 0.5 + 4;
    const x = _pSpineX[startIdx];
    const y = _pSpineY[startIdx];
    if (x + hw < normClip.minX || x - hw > normClip.maxX || y + hw < normClip.minY || y - hw > normClip.maxY) {
      return false;
    }
    _appendContourSubpath(ctx, startIdx, endIdx, minWidthFloor, roundStart, roundEnd, insetScale);
    return true;
  }

  let hasSubpath = false;
  let subStart = -1;
  let subEnd = -1;
  for (let i = startIdx; i < endIdx; i++) {
    const segHw = Math.max(_pSpineW[i], _pSpineW[i + 1], minWidthFloor) * 0.5 * insetScale + 4;
    const x0 = _pSpineX[i];
    const x1 = _pSpineX[i + 1];
    const y0 = _pSpineY[i];
    const y1 = _pSpineY[i + 1];
    const sMinX = (x0 < x1 ? x0 : x1) - segHw;
    const sMaxX = (x0 > x1 ? x0 : x1) + segHw;
    const sMinY = (y0 < y1 ? y0 : y1) - segHw;
    const sMaxY = (y0 > y1 ? y0 : y1) + segHw;
    const overlaps = !(sMaxX < normClip.minX || sMinX > normClip.maxX || sMaxY < normClip.minY || sMinY > normClip.maxY);

    if (overlaps) {
      if (subStart < 0) subStart = i;
      subEnd = i + 1;
    } else if (subStart >= 0) {
      _appendContourSubpath(
        ctx,
        subStart,
        subEnd,
        minWidthFloor,
        subStart === startIdx ? roundStart : false,
        subEnd === endIdx ? roundEnd : false,
        insetScale
      );
      hasSubpath = true;
      subStart = -1;
      subEnd = -1;
    }
  }
  if (subStart >= 0) {
    _appendContourSubpath(
      ctx,
      subStart,
      subEnd,
      minWidthFloor,
      subStart === startIdx ? roundStart : false,
      subEnd === endIdx ? roundEnd : false,
      insetScale
    );
    hasSubpath = true;
  }
  return hasSubpath;
}

function _fillThresholdSubruns(
  ctx,
  startIdx,
  endIdx,
  minWidthFloor,
  roundStart,
  roundEnd,
  normClip,
  insetScale,
  scoreFn,
  thresh
) {
  let hasThreshRuns = false;
  let hasVisiblePath = false;
  let inRun = false;
  let runStart = startIdx;
  for (let i = startIdx; i <= endIdx; i++) {
    if (scoreFn(i) >= thresh) {
      if (!inRun) {
        inRun = true;
        runStart = i;
      }
    } else if (inRun) {
      if (!hasThreshRuns) {
        ctx.beginPath();
        hasThreshRuns = true;
      }
      const runEnd = i - 1;
      if (_appendClippedContourSubpaths(
        ctx,
        runStart,
        runEnd,
        minWidthFloor,
        runStart === startIdx ? roundStart : true,
        runEnd === endIdx ? roundEnd : true,
        normClip,
        insetScale
      )) {
        hasVisiblePath = true;
      }
      inRun = false;
    }
  }
  if (inRun) {
    if (!hasThreshRuns) {
      ctx.beginPath();
      hasThreshRuns = true;
    }
    if (_appendClippedContourSubpaths(
      ctx,
      runStart,
      endIdx,
      minWidthFloor,
      runStart === startIdx ? roundStart : true,
      roundEnd,
      normClip,
      insetScale
    )) {
      hasVisiblePath = true;
    }
  }
  return { hasThreshRuns, hasVisiblePath };
}

function _fillPressureModulatedPencilRibbonRange(
  ctx,
  startIdx,
  endIdx,
  roundStart,
  roundEnd,
  minWidthFloor,
  hasPattern,
  resolvedColor,
  opacity,
  normClip = null,
  maxLevels = 6,
  skirtAvgPressure = null
) {
  const count = endIdx - startIdx + 1;
  if (count <= 0) return;

  const setFillForPressure = (pVal, forceSparseEdge = false) => {
    if (!hasPattern) {
      ctx.fillStyle = resolvedColor;
      return null;
    }
    let tier = resolvePencilGrainTier(pVal);
    if (forceSparseEdge) tier = Math.min(1, Math.max(0, tier - 1));
    const pat = _graphitePatternFor(ctx, resolvedColor, tier) || resolvedColor;
    ctx.fillStyle = pat;
    return pat;
  };

  if (count === 1) {
    if (!roundStart && !roundEnd) return;
    const hw = Math.max(_pSpineW[startIdx], minWidthFloor) * 0.5;
    if (normClip) {
      const pad = hw * GRAPHITE_SKIRT_OUTSET + 4;
      const sx = _pSpineX[startIdx];
      const sy = _pSpineY[startIdx];
      if (sx + pad < normClip.minX || sx - pad > normClip.maxX || sy + pad < normClip.minY || sy - pad > normClip.maxY) {
        return;
      }
    }
    const p0 = _pSpineP[startIdx];
    const alphas = computePencilLayerAlphas(p0, _pSpineT[startIdx], hasPattern);
    setFillForPressure(p0, false);
    ctx.beginPath();
    ctx.arc(_pSpineX[startIdx], _pSpineY[startIdx], hw * GRAPHITE_SKIRT_OUTSET, 0, Math.PI * 2);
    ctx.globalAlpha = opacity * alphas.skirt;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(_pSpineX[startIdx], _pSpineY[startIdx], hw * GRAPHITE_BODY_INSET, 0, Math.PI * 2);
    ctx.globalAlpha = opacity * alphas.outer;
    ctx.fill();
    if (alphas.core > 0.03) {
      ctx.beginPath();
      ctx.arc(_pSpineX[startIdx], _pSpineY[startIdx], hw * GRAPHITE_CORE_INSET, 0, Math.PI * 2);
      ctx.globalAlpha = opacity * alphas.core;
      ctx.fill();
    }
    return;
  }

  let minP = 1;
  let maxP = 0;
  let sumP = 0;
  let minCore = 1;
  let maxCore = 0;
  let sumCore = 0;
  let minCoreP = 0.5;
  let maxHeart = 0;
  for (let i = startIdx; i <= endIdx; i++) {
    const rawP = _pSpineP[i];
    const p = rawP < 0 ? 0 : (rawP > 1 ? 1 : rawP);
    const rawT = _pSpineT[i];
    const t = rawT < 0 ? 0 : (rawT > 1 ? 1 : rawT);
    if (p < minP) minP = p;
    if (p > maxP) maxP = p;
    sumP += p;
    const layer = computePencilLayerAlphas(p, t, hasPattern);
    if (layer.core < minCore) {
      minCore = layer.core;
      minCoreP = p;
    }
    if (layer.core > maxCore) maxCore = layer.core;
    sumCore += layer.core;
    if (layer.heart > maxHeart) maxHeart = layer.heart;
  }
  const spanP = maxP - minP;
  const LEVELS = Math.max(1, maxLevels | 0 || 6);
  const avgP = sumP / count;

  // 1. Velo poroso esterno (1.16×): resta sempre leggermente più rado del corpo
  //    per spezzare i bordi lungo le creste della carta anche a pressione alta.
  if (LEVELS > 2) {
    const skirtP = Number.isFinite(skirtAvgPressure) ? skirtAvgPressure : avgP;
    const skirtAlpha = computePencilLayerAlphas(skirtP, 0, hasPattern).skirt;
    setFillForPressure(skirtP, true);
    ctx.beginPath();
    if (_appendClippedContourSubpaths(ctx, startIdx, endIdx, minWidthFloor, roundStart, roundEnd, normClip, GRAPHITE_SKIRT_OUTSET)) {
      ctx.globalAlpha = opacity * skirtAlpha;
      ctx.fill();
    }
  }

  // 2. Corpo granuloso principale (0.84×, o 1.0× sui soli thumbnail LOD bassi):
  //    la densità della grana segue la pressione locale lungo tutto il tratto.
  const bodyInset = LEVELS <= 2 ? 1.0 : GRAPHITE_BODY_INSET;
  if (spanP < 0.06 || count < 3) {
    const outerAlpha = computePencilLayerAlphas(avgP, 0, hasPattern).outer;
    setFillForPressure(avgP, false);
    ctx.beginPath();
    if (_appendClippedContourSubpaths(ctx, startIdx, endIdx, minWidthFloor, roundStart, roundEnd, normClip, bodyInset)) {
      ctx.globalAlpha = opacity * outerAlpha;
      ctx.fill();
    }
  } else {
    let prevTargetEff = opacity * computePencilLayerAlphas(minP, 0, hasPattern).outer;
    setFillForPressure(minP, false);
    ctx.beginPath();
    if (_appendClippedContourSubpaths(ctx, startIdx, endIdx, minWidthFloor, roundStart, roundEnd, normClip, bodyInset)) {
      ctx.globalAlpha = prevTargetEff;
      ctx.fill();
    }

    for (let lvl = 1; lvl <= LEVELS; lvl++) {
      const thresh = minP + ((lvl - 0.5) / LEVELS) * spanP;
      const nextP = minP + (lvl / LEVELS) * spanP;
      const nextTargetEff = opacity * computePencilLayerAlphas(nextP, 0, hasPattern).outer;
      const delta = nextTargetEff - prevTargetEff;
      if (delta <= 0.002) continue;
      const stepAlpha = Math.min(1.0, delta / Math.max(0.02, 1 - prevTargetEff));

      const res = _fillThresholdSubruns(
        ctx,
        startIdx,
        endIdx,
        minWidthFloor,
        roundStart,
        roundEnd,
        normClip,
        bodyInset,
        i => (_pSpineP[i] < 0 ? 0 : (_pSpineP[i] > 1 ? 1 : _pSpineP[i])),
        thresh
      );
      if (res.hasThreshRuns) {
        if (res.hasVisiblePath) {
          setFillForPressure(nextP, false);
          ctx.globalAlpha = stepAlpha;
          ctx.fill();
        }
        prevTargetEff = nextTargetEff;
      }
    }
  }

  if (LEVELS <= 2) return;

  // 3. Nucleo centrale di grafite (0.48×): nitidezza e densità proporzionale alla pressione
  //    nella scrittura dritta, sfumato progressivamente a 0 con l'inclinazione.
  const avgCore = sumCore / count;
  const spanCore = maxCore - minCore;
  if (maxCore > 0.04) {
    if (spanCore < 0.06 || count < 3) {
      if (avgCore > 0.04) {
        setFillForPressure(avgP, false);
        ctx.beginPath();
        if (_appendClippedContourSubpaths(ctx, startIdx, endIdx, minWidthFloor, roundStart, roundEnd, normClip, GRAPHITE_CORE_INSET)) {
          ctx.globalAlpha = opacity * avgCore;
          ctx.fill();
        }
      }
    } else {
      const coreLevels = Math.min(4, LEVELS);
      let prevCoreEff = opacity * minCore;
      if (prevCoreEff > 0.015) {
        setFillForPressure(minCoreP, false);
        ctx.beginPath();
        if (_appendClippedContourSubpaths(ctx, startIdx, endIdx, minWidthFloor, roundStart, roundEnd, normClip, GRAPHITE_CORE_INSET)) {
          ctx.globalAlpha = prevCoreEff;
          ctx.fill();
        }
      } else {
        prevCoreEff = 0;
      }

      for (let lvl = 1; lvl <= coreLevels; lvl++) {
        const thresh = minCore + ((lvl - 0.5) / coreLevels) * spanCore;
        const nextCore = minCore + (lvl / coreLevels) * spanCore;
        const nextCoreEff = opacity * nextCore;
        const delta = nextCoreEff - prevCoreEff;
        if (delta <= 0.004) continue;
        const stepAlpha = Math.min(1.0, delta / Math.max(0.02, 1 - prevCoreEff));

        const res = _fillThresholdSubruns(
          ctx,
          startIdx,
          endIdx,
          minWidthFloor,
          roundStart,
          roundEnd,
          normClip,
          GRAPHITE_CORE_INSET,
          i => computePencilLayerAlphas(_pSpineP[i], _pSpineT[i], hasPattern).core,
          thresh
        );
        if (res.hasThreshRuns) {
          if (res.hasVisiblePath) {
            const lvlP = minP + (lvl / coreLevels) * spanP;
            setFillForPressure(lvlP, false);
            ctx.globalAlpha = stepAlpha;
            ctx.fill();
          }
          prevCoreEff = nextCoreEff;
        }
      }
    }
  }

  // 4. Leggero rinforzo centrale ad altissima pressione (penna dritta): lascia comunque intravedere la grana
  if (hasPattern && maxHeart > 0.03) {
    ctx.fillStyle = resolvedColor;
    const res = _fillThresholdSubruns(
      ctx,
      startIdx,
      endIdx,
      minWidthFloor,
      roundStart,
      roundEnd,
      normClip,
      GRAPHITE_HEART_INSET,
      i => computePencilLayerAlphas(_pSpineP[i], _pSpineT[i], true).heart,
      0.03
    );
    if (res.hasThreshRuns && res.hasVisiblePath) {
      ctx.globalAlpha = opacity * Math.min(0.16, maxHeart * 0.85);
      ctx.fill();
    }
  }
}

function _fillPressureModulatedPencilRibbon(
  ctx,
  m,
  minWidthFloor,
  hasPattern,
  resolvedColor,
  opacity,
  capStart = true,
  cumulativeOverlap = false,
  normClip = null,
  roundEnd = true,
  maxLevels = 6,
  joinDirX = 0,
  joinDirY = 0,
  contourCfg = null,
  skirtAvgPressure = null
) {
  if (m === 0) return;

  if (m === 1) {
    if (!capStart) return;
    const hw = Math.max(_pSpineW[0], minWidthFloor) * 0.5;
    if (normClip) {
      const pad = hw * GRAPHITE_SKIRT_OUTSET + 4;
      const sx = _pSpineX[0];
      const sy = _pSpineY[0];
      if (sx + pad < normClip.minX || sx - pad > normClip.maxX || sy + pad < normClip.minY || sy - pad > normClip.maxY) {
        return;
      }
    }
    const p0 = _pSpineP[0];
    const pat0 = hasPattern ? _graphitePatternFor(ctx, resolvedColor, resolvePencilGrainTier(p0)) : null;
    ctx.fillStyle = pat0 || resolvedColor;
    const alphas = computePencilLayerAlphas(p0, _pSpineT[0], Boolean(pat0));
    ctx.beginPath();
    ctx.arc(_pSpineX[0], _pSpineY[0], hw * GRAPHITE_SKIRT_OUTSET, 0, Math.PI * 2);
    ctx.globalAlpha = opacity * alphas.skirt;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(_pSpineX[0], _pSpineY[0], hw * GRAPHITE_BODY_INSET, 0, Math.PI * 2);
    ctx.globalAlpha = opacity * alphas.outer;
    ctx.fill();
    if (alphas.core > 0.03) {
      ctx.beginPath();
      ctx.arc(_pSpineX[0], _pSpineY[0], hw * GRAPHITE_CORE_INSET, 0, Math.PI * 2);
      ctx.globalAlpha = opacity * alphas.core;
      ctx.fill();
    }
    return;
  }

  _computePContour(m, minWidthFloor, joinDirX, joinDirY, GRAPHITE_SKIRT_OUTSET, contourCfg);

  if (!cumulativeOverlap) {
    _fillPressureModulatedPencilRibbonRange(
      ctx,
      0,
      m - 1,
      capStart,
      roundEnd,
      minWidthFloor,
      hasPattern,
      resolvedColor,
      opacity,
      normClip,
      maxLevels,
      skirtAvgPressure
    );
    return;
  }

  const passes = computeCumulativeOverlapPasses(
    m,
    i => _pSpineX[i],
    i => _pSpineY[i],
    i => Math.max(_pSpineW[i], minWidthFloor) * 0.5
  );
  for (let pIdx = 0; pIdx < passes.length; pIdx++) {
    const pass = passes[pIdx];
    const rStart = pIdx === 0 ? capStart : pass.roundStart;
    const rEnd = pIdx === passes.length - 1 ? roundEnd : pass.roundEnd;
    _fillPressureModulatedPencilRibbonRange(
      ctx,
      pass.start,
      pass.end,
      rStart,
      rEnd,
      minWidthFloor,
      hasPattern,
      resolvedColor,
      opacity,
      normClip,
      maxLevels,
      skirtAvgPressure
    );
  }
}

export function renderPencilDot(ctx, pt, w, resolvedColor, opacity, _seed, widthScale = 1) {
  const ws = (Number.isFinite(widthScale) && widthScale > 0 && widthScale < 1) ? widthScale : 1;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  const p = pt.pressure != null ? pt.pressure : 0.5;
  const pattern = _graphitePatternFor(ctx, resolvedColor, resolvePencilGrainTier(p));
  const hasPattern = Boolean(pattern);
  const tilt = (!pt.tiltX && !pt.tiltY) ? 0 : computeTiltNorm(pt);
  const alphas = computePencilLayerAlphas(p, tilt, hasPattern);
  const r = Math.max(w * 0.5, 0.85 * ws);

  ctx.fillStyle = pattern || resolvedColor;
  ctx.globalAlpha = opacity * alphas.skirt;
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, r * GRAPHITE_SKIRT_OUTSET, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = opacity * alphas.outer;
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, r * GRAPHITE_BODY_INSET, 0, Math.PI * 2);
  ctx.fill();

  if (alphas.core > 0.03) {
    ctx.globalAlpha = opacity * alphas.core;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r * GRAPHITE_CORE_INSET, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function _buildPencilSpineSoA(pts, widths, fromIdx, toIdx, smoothness, opts = null) {
  _pSpineLen = 0;
  const caps = opts?.caps || getPenCapabilities();
  const plat = opts?.platformFamily || state.platform?.family;
  const renderDpr = opts?.renderDpr;
  const isLowDprLod = Number.isFinite(renderDpr) && renderDpr > 0 && renderDpr <= 0.75;
  const startAt = Math.max(1, fromIdx);
  let lastSegUsedQuad = false;
  const cs = (opts && Number.isFinite(opts.captureScale) && opts.captureScale > 0) ? opts.captureScale : 1.0;
  const disableVisualFilters = Boolean(opts && opts.disableVisualFilters);
  const relPhys = resolveRelativePhysicalDensity(
    plat,
    opts && opts.physicalDensityRatio != null ? opts.physicalDensityRatio : null
  );
  const physFloor = relPhys / (cs > 1.0 ? cs : 1.0);
  const spineMinDist = disableVisualFilters ? 0 : (0.28 * physFloor);
  const spineMinDistSq = spineMinDist * spineMinDist;
  for (let i = startAt; i <= toIdx; i++) {
    const p0 = pts[i >= 2 ? i - 2 : 0];
    const p1 = pts[i - 1];
    const p2 = pts[i];
    const p3 = pts[i + 1 < pts.length ? i + 1 : pts.length - 1];
    const w1 = widths[i - 1], w2 = widths[i];
    const pr1 = p1.pressure != null ? p1.pressure : 0.5;
    const pr2 = p2.pressure != null ? p2.pressure : 0.5;
    const t1Norm = (!p1.tiltX && !p1.tiltY) ? 0 : computeTiltNorm(p1);
    const t2Norm = (!p2.tiltX && !p2.tiltY) ? 0 : computeTiltNorm(p2);
    const segLen = fastHypot(p2.x - p1.x, p2.y - p1.y);
    let steps = disableVisualFilters ? 1 : computePlatformSegmentSteps(segLen, smoothness, plat, caps, opts);
    if (_pSpineLen === 0) {
      _pushPSpine(p1.x, p1.y, w1, pr1, t1Norm, 0);
    }
    if (steps === 1) {
      lastSegUsedQuad = false;
      // Micro-campionatura regolare sui segmenti dritti per esprimere la grana dei bordi
      // senza intaccare i segmenti minuscoli o il path LOD a bassa risoluzione.
      if (!disableVisualFilters && !isLowDprLod && segLen > 3.2) {
        const subSteps = Math.min(24, Math.ceil(segLen / 2.4));
        for (let s = 1; s < subSteps; s++) {
          const f = s / subSteps;
          _pushPSpine(
            p1.x + (p2.x - p1.x) * f,
            p1.y + (p2.y - p1.y) * f,
            w1 + (w2 - w1) * f,
            pr1 + (pr2 - pr1) * f,
            t1Norm + (t2Norm - t1Norm) * f,
            spineMinDistSq
          );
        }
      }
      _pushPSpine(p2.x, p2.y, w2, pr2, t2Norm, spineMinDistSq);
      continue;
    }
    const segOpts = (i === startAt && startAt > 1 && opts && opts.curveInterpolation === 'quadratic')
      ? { ...opts, platform: plat, quadStartAtVertex: true }
      : (opts && opts.platform ? opts : { ...(opts || {}), platform: plat });
    prepareSegmentCurve(_pencilSegCurve, p0, p1, p2, p3, segLen, smoothness, segOpts);
    lastSegUsedQuad = Boolean(!_pencilSegCurve.linear && _pencilSegCurve.isQuad);
    if (!isLowDprLod && segLen > 3.2 && steps * 2.6 < segLen) {
      steps = Math.min(24, Math.max(steps, Math.ceil(segLen / 2.4)));
    }
    for (let s = 0; s < steps; s++) {
      const f = (s + 1) / steps;
      evalSegmentCurveInto(_pencilPtB, p1, p2, _pencilSegCurve, f);
      _pushPSpine(
        _pencilPtB.x,
        _pencilPtB.y,
        w1 + (w2 - w1) * f,
        pr1 + (pr2 - pr1) * f,
        t1Norm + (t2Norm - t1Norm) * f,
        spineMinDistSq
      );
    }
  }
  if (_pSpineLen > 0 && toIdx < pts.length) {
    const endP = pts[toIdx];
    const distEnd = fastHypot(endP.x - _pSpineX[_pSpineLen - 1], endP.y - _pSpineY[_pSpineLen - 1]);
    if (lastSegUsedQuad ? distEnd > 0.02 : (distEnd > 0.02 && distEnd < spineMinDist && _pSpineLen >= 2)) {
      const prEnd = endP.pressure != null ? endP.pressure : 0.5;
      const tEndNorm = (!endP.tiltX && !endP.tiltY) ? 0 : computeTiltNorm(endP);
      if (!lastSegUsedQuad) {
        const tailIdx = _pSpineLen - 1;
        _pSpineX[tailIdx] = endP.x;
        _pSpineY[tailIdx] = endP.y;
        _pSpineW[tailIdx] = widths[toIdx];
        _pSpineP[tailIdx] = prEnd;
        _pSpineT[tailIdx] = tEndNorm;
      } else {
        _pushPSpine(endP.x, endP.y, widths[toIdx], prEnd, tEndNorm, 0);
      }
    }
  }
  if (!disableVisualFilters) {
    const isHighHzPlat = plat === 'ios' || caps?.refreshTier === 'promotion';
    _pSpineLen = _sanitizePSpineMicroBacktracks(_pSpineLen, (isHighHzPlat ? 2.29 : 1.55) * physFloor);
  }
  return _pSpineLen;
}

export function renderPencilIncrementalSegment(ctx, stroke, pts, batchWidths, firstSegEnd, n, smoothness, resolvedColor, opts = null) {
  const ws = (stroke && Number.isFinite(stroke.widthScale) && stroke.widthScale > 0 && stroke.widthScale < 1)
    ? stroke.widthScale
    : 1.0;
  const m = _buildPencilSpineSoA(pts, batchWidths, firstSegEnd, n - 1, smoothness, opts);
  if (m === 0) return;

  const normClip = _normalizePencilClipRect(opts?.clipRect);
  const probeP = pts[firstSegEnd - 1]?.pressure != null ? pts[firstSegEnd - 1].pressure : 0.5;
  const hasPattern = Boolean(ctx && typeof ctx.createPattern === 'function' && _graphitePatternFor(ctx, resolvedColor, resolvePencilGrainTier(probeP)));
  ctx.globalCompositeOperation = 'source-over';
  const capStart = firstSegEnd <= 1;
  const liveSegment = Boolean(opts?.liveSegment);
  const rollingTailRedraw = Boolean(opts?.rollingTailRedraw);
  const effectiveLive = liveSegment && !rollingTailRedraw;
  const opacity = (opts && Number.isFinite(opts.opacity)) ? opts.opacity : 1.0;
  const cumulativeOverlap = Boolean((opts && opts.cumulativeOverlap !== undefined) ? opts.cumulativeOverlap : stroke?.cumulativeOverlap);
  const skirtAvgPressure = Number.isFinite(opts?.strokeAvgPressure) ? opts.strokeAvgPressure : null;
  let joinDirX = 0;
  let joinDirY = 0;
  if (!capStart && firstSegEnd >= 2 && firstSegEnd - 1 < pts.length) {
    const j0 = pts[firstSegEnd - 2];
    const j1 = pts[firstSegEnd - 1];
    if (j0 && j1) {
      joinDirX = j1.x - j0.x;
      joinDirY = j1.y - j0.y;
    }
  }
  const cs = (opts && Number.isFinite(opts.captureScale) && opts.captureScale > 0) ? opts.captureScale : 1.0;
  const plat = opts?.platformFamily || state.platform?.family;
  const relPhys = resolveRelativePhysicalDensity(plat, opts?.physicalDensityRatio ?? null);
  _fillPressureModulatedPencilRibbon(
    ctx,
    m,
    1.15 * ws,
    hasPattern,
    resolvedColor,
    opacity,
    capStart,
    effectiveLive ? false : cumulativeOverlap,
    normClip,
    !effectiveLive,
    effectiveLive ? 3 : 6,
    joinDirX,
    joinDirY,
    {
      relPhys,
      cs,
      disableVisualFilters: Boolean(opts && opts.disableVisualFilters)
    },
    skirtAvgPressure
  );
}

export function renderPencilGraphiteStroke(ctx, stroke, pts, widths, smoothness, resolvedColor, opacity, opts = null) {
  const m = _buildPencilSpineSoA(pts, widths, 1, pts.length - 1, smoothness, opts);
  if (m === 0) return;

  const normClip = _normalizePencilClipRect(opts?.clipRect);
  const ws = (stroke && Number.isFinite(stroke.widthScale) && stroke.widthScale > 0 && stroke.widthScale < 1)
    ? stroke.widthScale
    : 1.0;
  const renderDpr = opts?.renderDpr;
  const isLowDprLod = Number.isFinite(renderDpr) && renderDpr > 0 && renderDpr <= 0.75;
  const liveSegment = Boolean(opts?.liveSegment);
  const rollingTailRedraw = Boolean(opts?.rollingTailRedraw);
  const effectiveLive = liveSegment && !rollingTailRedraw;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  const probeP = pts[0]?.pressure != null ? pts[0].pressure : 0.5;
  const hasPattern = Boolean(ctx && typeof ctx.createPattern === 'function' && _graphitePatternFor(ctx, resolvedColor, resolvePencilGrainTier(probeP)));
  const cumulativeOverlap = Boolean((opts && opts.cumulativeOverlap !== undefined) ? opts.cumulativeOverlap : stroke?.cumulativeOverlap);
  const effectiveCumul = (isLowDprLod || effectiveLive) ? false : cumulativeOverlap;
  const maxLevels = isLowDprLod ? 2 : (effectiveLive ? 3 : 6);
  const cs = (opts && Number.isFinite(opts.captureScale) && opts.captureScale > 0) ? opts.captureScale : 1.0;
  const plat = opts?.platformFamily || state.platform?.family;
  const relPhys = resolveRelativePhysicalDensity(plat, opts?.physicalDensityRatio ?? null);
  _fillPressureModulatedPencilRibbon(
    ctx,
    m,
    1.15 * ws,
    hasPattern,
    resolvedColor,
    opacity,
    true,
    effectiveCumul,
    normClip,
    !effectiveLive,
    maxLevels,
    0,
    0,
    {
      relPhys,
      cs,
      disableVisualFilters: Boolean(opts && opts.disableVisualFilters)
    }
  );
  ctx.restore();
}

export function renderPencilPreviewStroke(ctx, pts, widths, resolvedColor, opacity = 1.0, opts = null) {
  if (!pts || pts.length === 0) return;
  if (pts.length === 1) {
    renderPencilDot(ctx, pts[0], widths[0], resolvedColor, opacity, 0x5F3759DF);
    return;
  }
  const n = pts.length;
  _pSpineLen = 0;
  for (let i = 0; i < n; i++) {
    const pt = pts[i];
    const p = pt.pressure != null ? pt.pressure : 0.5;
    _pushPSpine(
      pt.x,
      pt.y,
      widths[i] != null ? widths[i] : 3,
      p,
      (!pt.tiltX && !pt.tiltY) ? 0 : computeTiltNorm(pt)
    );
  }
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  const probeP = pts[0]?.pressure != null ? pts[0].pressure : 0.5;
  const hasPattern = Boolean(ctx && typeof ctx.createPattern === 'function' && _graphitePatternFor(ctx, resolvedColor, resolvePencilGrainTier(probeP)));
  _fillPressureModulatedPencilRibbon(ctx, n, 1.15, hasPattern, resolvedColor, opacity, true, Boolean(opts && opts.cumulativeOverlap));
  ctx.restore();
}
