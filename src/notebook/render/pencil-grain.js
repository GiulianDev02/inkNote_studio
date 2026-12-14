/**
 * @module features/render/pencil-grain
 *
 * Motore di resa grafite/pastello per il tool Matita (tile carta con pattern
 * memorizzato per contesto/colore, nastro single-pass su buffer SoA Float32Array
 * preallocati e scaglie di grafite deterministiche a zero allocazioni live).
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
import { getPenCapabilities } from '../platform/profiles/index.js';
import { createCanvasSurface, releaseCanvasSurface } from './canvas-factory.js';

const IS_BROWSER_MAIN = typeof window !== 'undefined' && typeof document !== 'undefined';
const MAIN_SCRATCH_IDLE_MS = 45000;

const _pencilPtB = { x: 0, y: 0 };
const _pencilSegCurve = { linear: false, m1x: 0, m1y: 0, m2x: 0, m2y: 0 };
const _graphiteTileCache = new Map();
let _graphitePatternCache = new WeakMap();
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

const _bandCap = [1024, 1024, 1024];
const _bandBuf = [
  new Float32Array(_bandCap[0]),
  new Float32Array(_bandCap[1]),
  new Float32Array(_bandCap[2])
];
const _bandLen = [0, 0, 0];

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

function _pushPSpine(x, y, w, p, t) {
  if (_pSpineLen >= _pSpineCap) _ensurePSpineCap(_pSpineLen + 16);
  const idx = _pSpineLen++;
  _pSpineX[idx] = x;
  _pSpineY[idx] = y;
  _pSpineW[idx] = w;
  _pSpineP[idx] = p;
  _pSpineT[idx] = t;
}

function _ensurePContourCap(m) {
  if (m <= _pContourCap) return;
  let nextCap = _pContourCap * 2;
  while (nextCap < m) nextCap *= 2;
  _pLeftX = new Float32Array(nextCap);
  _pLeftY = new Float32Array(nextCap);
  _pRightX = new Float32Array(nextCap);
  _pRightY = new Float32Array(nextCap);
  _pContourCap = nextCap;
}

function _pushBandRect(band, x, y, w, h) {
  const len = _bandLen[band];
  if (len + 4 > _bandCap[band]) {
    const nextCap = _bandCap[band] * 2;
    const nextArr = new Float32Array(nextCap);
    nextArr.set(_bandBuf[band].subarray(0, len));
    _bandBuf[band] = nextArr;
    _bandCap[band] = nextCap;
  }
  const buf = _bandBuf[band];
  buf[len] = x;
  buf[len + 1] = y;
  buf[len + 2] = w;
  buf[len + 3] = h;
  _bandLen[band] = len + 4;
}

export function computeStrokeSeed(stroke) {
  const p0 = stroke?.points && stroke.points[0];
  if (!p0) return 0x5F3759DF;
  return (((p0.x * 100) | 0) ^ ((p0.y * 100) | 0) ^ (((stroke.size || 0) * 97) | 0) ^ 0x5F3759DF) >>> 0;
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
}

function _getGraphiteTileEntry(hexColor) {
  const key = (hexColor || '#000000').toLowerCase();
  const cached = _graphiteTileCache.get(key);
  if (cached) {
    _graphiteTileCache.delete(key);
    _graphiteTileCache.set(key, cached);
    _schedulePencilGrainIdleRelease();
    return cached;
  }

  const size = 96;
  const canvas = createCanvasSurface(size, size);
  if (!canvas) return null;
  const gctx = canvas.getContext('2d');
  if (!gctx) return null;

  const rgb = parseHexRgb(key) || { r: 15, g: 23, b: 42 };
  const img = gctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let h1 = (((x * 374761393) + (y * 668265263)) ^ 0x5bf03635) >>> 0;
      h1 = ((h1 ^ (h1 >> 13)) * 1274126177) >>> 0;
      const fine = ((h1 >>> 24) & 255) / 255;

      const cx = x >> 1;
      const cy = y >> 1;
      let h2 = (((cx * 1597334677) + (cy * 3812015801)) ^ 0x9e3779b9) >>> 0;
      h2 = ((h2 ^ (h2 >> 15)) * 2246822519) >>> 0;
      const coarse = ((h2 >>> 24) & 255) / 255;

      const tooth = 0.5 + 0.25 * Math.sin(x * 0.65 + y * 0.35) + 0.25 * Math.cos(x * 0.38 - y * 0.72);
      const grain = fine * 0.48 + coarse * 0.30 + tooth * 0.22;

      const shaped = Math.pow(grain, 1.24);
      const alpha = Math.round((0.42 + shaped * 0.58) * 255);

      const idx = (y * size + x) * 4;
      data[idx] = rgb.r;
      data[idx + 1] = rgb.g;
      data[idx + 2] = rgb.b;
      data[idx + 3] = alpha;
    }
  }
  gctx.putImageData(img, 0, 0);

  if (_graphiteTileCache.size >= 24) {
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
        } else if (bmp && typeof bmp.close === 'function') {
          try { bmp.close(); } catch {}
        }
      }).catch(() => {});
    } catch {}
  }

  _schedulePencilGrainIdleRelease();
  return entry;
}

function _graphitePatternFor(ctx, resolvedColor) {
  if (!ctx || typeof ctx.createPattern !== 'function') return null;
  const key = (resolvedColor || '#000000').toLowerCase();
  const tileEntry = _getGraphiteTileEntry(key);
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
      if (!perCtx) {
        perCtx = new Map();
        _graphitePatternCache.set(ctx, perCtx);
      }
      if (!cached && perCtx.size >= 24) {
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

function _pencilAlphaForPressure(p, hasPattern) {
  const raw = Number.isFinite(p) ? p : 0.5;
  const clamped = raw < 0 ? 0 : (raw > 1 ? 1 : raw);
  const tone = Math.pow(clamped, 0.78);
  return hasPattern ? (0.34 + tone * 0.65) : (0.30 + tone * 0.64);
}

function _collapseLocalPContourLoops(xs, ys, m, maxLoopSpan) {
  if (m < 4) return;
  for (let k = 2; k < m; k++) {
    const cx = xs[k - 1];
    const cy = ys[k - 1];
    const px = xs[k];
    const py = ys[k];
    const cdx = px - cx;
    const cdy = py - cy;
    if (cdx * cdx + cdy * cdy < 1e-6) continue;

    const minJ = Math.max(0, k - 12);
    const minSegX = cx < px ? cx : px;
    const maxSegX = cx > px ? cx : px;
    const minSegY = cy < py ? cy : py;
    const maxSegY = cy > py ? cy : py;

    for (let j = minJ; j <= k - 3; j++) {
      const ax = xs[j];
      const ay = ys[j];
      const bx = xs[j + 1];
      const by = ys[j + 1];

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
      if (k - 1 - j === 2 && u > 0.9999 && v < 0.0001) continue;

      const ix = ax + u * abx;
      const iy = ay + u * aby;
      let bMinX = ix, bMaxX = ix, bMinY = iy, bMaxY = iy;
      for (let p = j + 1; p < k; p++) {
        const vx = xs[p];
        const vy = ys[p];
        if (vx < bMinX) bMinX = vx;
        if (vx > bMaxX) bMaxX = vx;
        if (vy < bMinY) bMinY = vy;
        if (vy > bMaxY) bMaxY = vy;
      }
      if (bMaxX - bMinX <= maxLoopSpan && bMaxY - bMinY <= maxLoopSpan) {
        for (let p = j + 1; p < k; p++) {
          xs[p] = ix;
          ys[p] = iy;
        }
        break;
      }
    }
  }
}

function _computePContour(m, minWidthFloor = 0.8, joinDirX = 0, joinDirY = 0) {
  _ensurePContourCap(m);
  let lastNx = 0, lastNy = 1;
  let maxHw = 0;
  const hasJoinDir = fastHypot(joinDirX, joinDirY) > 0.01;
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
    const hw = Math.max(_pSpineW[i], minWidthFloor) * 0.5;
    if (hw > maxHw) maxHw = hw;
    _pLeftX[i] = sx + nx * hw;
    _pLeftY[i] = sy + ny * hw;
    _pRightX[i] = sx - nx * hw;
    _pRightY[i] = sy - ny * hw;
  }

  if (m >= 4) {
    const maxLoopSpan = Math.max(6.0, maxHw * 4.5);
    _collapseLocalPContourLoops(_pLeftX, _pLeftY, m, maxLoopSpan);
    _collapseLocalPContourLoops(_pRightX, _pRightY, m, maxLoopSpan);
  }
}

function _appendContourSubpath(ctx, startIdx, endIdx, minWidthFloor, roundStart, roundEnd) {
  if (startIdx >= endIdx) {
    const hw = Math.max(_pSpineW[startIdx], minWidthFloor) * 0.5;
    ctx.moveTo(_pSpineX[startIdx] + hw, _pSpineY[startIdx]);
    ctx.arc(_pSpineX[startIdx], _pSpineY[startIdx], hw, 0, Math.PI * 2);
    ctx.closePath();
    return;
  }
  ctx.moveTo(_pLeftX[startIdx], _pLeftY[startIdx]);
  for (let i = startIdx + 1; i <= endIdx; i++) {
    ctx.lineTo(_pLeftX[i], _pLeftY[i]);
  }
  if (roundEnd) {
    const tailX = _pSpineX[endIdx];
    const tailY = _pSpineY[endIdx];
    const tailPrevX = _pSpineX[endIdx - 1];
    const tailPrevY = _pSpineY[endIdx - 1];
    const endAng = Math.atan2(tailY - tailPrevY, tailX - tailPrevX);
    ctx.arc(tailX, tailY, Math.max(_pSpineW[endIdx], minWidthFloor) * 0.5, endAng + Math.PI * 0.5, endAng - Math.PI * 0.5, true);
  } else {
    ctx.lineTo(_pRightX[endIdx], _pRightY[endIdx]);
  }
  for (let i = endIdx; i >= startIdx; i--) {
    ctx.lineTo(_pRightX[i], _pRightY[i]);
  }
  if (roundStart) {
    const headX = _pSpineX[startIdx];
    const headY = _pSpineY[startIdx];
    const headNextX = _pSpineX[startIdx + 1];
    const headNextY = _pSpineY[startIdx + 1];
    const startAng = Math.atan2(headNextY - headY, headNextX - headX);
    ctx.arc(headX, headY, Math.max(_pSpineW[startIdx], minWidthFloor) * 0.5, startAng - Math.PI * 0.5, startAng + Math.PI * 0.5, true);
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

function _appendClippedContourSubpaths(ctx, startIdx, endIdx, minWidthFloor, roundStart, roundEnd, normClip) {
  if (!normClip) {
    _appendContourSubpath(ctx, startIdx, endIdx, minWidthFloor, roundStart, roundEnd);
    return true;
  }
  if (startIdx >= endIdx) {
    const hw = Math.max(_pSpineW[startIdx], minWidthFloor) * 0.5 + 4;
    const x = _pSpineX[startIdx];
    const y = _pSpineY[startIdx];
    if (x + hw < normClip.minX || x - hw > normClip.maxX || y + hw < normClip.minY || y - hw > normClip.maxY) {
      return false;
    }
    _appendContourSubpath(ctx, startIdx, endIdx, minWidthFloor, roundStart, roundEnd);
    return true;
  }

  let hasSubpath = false;
  let subStart = -1;
  let subEnd = -1;
  for (let i = startIdx; i < endIdx; i++) {
    const segHw = Math.max(_pSpineW[i], _pSpineW[i + 1], minWidthFloor) * 0.5 + 4;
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
        subEnd === endIdx ? roundEnd : false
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
      subEnd === endIdx ? roundEnd : false
    );
    hasSubpath = true;
  }
  return hasSubpath;
}

function _fillPressureModulatedPencilRibbonRange(
  ctx,
  startIdx,
  endIdx,
  roundStart,
  roundEnd,
  minWidthFloor,
  pattern,
  resolvedColor,
  opacity,
  normClip = null,
  maxLevels = 6
) {
  const count = endIdx - startIdx + 1;
  if (count <= 0) return;
  ctx.fillStyle = pattern || resolvedColor;
  const hasPattern = Boolean(pattern);

  if (count === 1) {
    if (!roundStart && !roundEnd) return;
    const hw = Math.max(_pSpineW[startIdx], minWidthFloor) * 0.5;
    if (normClip) {
      const pad = hw + 4;
      const sx = _pSpineX[startIdx];
      const sy = _pSpineY[startIdx];
      if (sx + pad < normClip.minX || sx - pad > normClip.maxX || sy + pad < normClip.minY || sy - pad > normClip.maxY) {
        return;
      }
    }
    ctx.beginPath();
    ctx.arc(_pSpineX[startIdx], _pSpineY[startIdx], hw, 0, Math.PI * 2);
    ctx.globalAlpha = opacity * _pencilAlphaForPressure(_pSpineP[startIdx], hasPattern);
    ctx.fill();
    return;
  }

  let minP = 1;
  let maxP = 0;
  let sumP = 0;
  for (let i = startIdx; i <= endIdx; i++) {
    const raw = _pSpineP[i];
    const p = raw < 0 ? 0 : (raw > 1 ? 1 : raw);
    if (p < minP) minP = p;
    if (p > maxP) maxP = p;
    sumP += p;
  }
  const spanP = maxP - minP;

  if (spanP < 0.06 || count < 3) {
    const avgP = sumP / count;
    ctx.beginPath();
    if (_appendClippedContourSubpaths(ctx, startIdx, endIdx, minWidthFloor, roundStart, roundEnd, normClip)) {
      ctx.globalAlpha = opacity * _pencilAlphaForPressure(avgP, hasPattern);
      ctx.fill();
    }
    return;
  }

  const LEVELS = Math.max(1, maxLevels | 0 || 6);
  let prevTargetEff = opacity * _pencilAlphaForPressure(minP, hasPattern);
  ctx.beginPath();
  if (_appendClippedContourSubpaths(ctx, startIdx, endIdx, minWidthFloor, roundStart, roundEnd, normClip)) {
    ctx.globalAlpha = prevTargetEff;
    ctx.fill();
  }

  for (let lvl = 1; lvl <= LEVELS; lvl++) {
    const thresh = minP + ((lvl - 0.5) / LEVELS) * spanP;
    const nextP = minP + (lvl / LEVELS) * spanP;
    const nextTargetEff = opacity * _pencilAlphaForPressure(nextP, hasPattern);
    const delta = nextTargetEff - prevTargetEff;
    if (delta <= 0.002) {
      continue;
    }
    const stepAlpha = Math.min(1.0, delta / Math.max(0.02, 1 - prevTargetEff));

    let hasThreshRuns = false;
    let hasVisiblePath = false;
    let inRun = false;
    let runStart = startIdx;
    for (let i = startIdx; i <= endIdx; i++) {
      const p = _pSpineP[i] < 0 ? 0 : (_pSpineP[i] > 1 ? 1 : _pSpineP[i]);
      if (p >= thresh) {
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
          normClip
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
        normClip
      )) {
        hasVisiblePath = true;
      }
    }

    if (hasThreshRuns) {
      if (hasVisiblePath) {
        ctx.globalAlpha = stepAlpha;
        ctx.fill();
      }
      prevTargetEff = nextTargetEff;
    }
  }
}

function _fillPressureModulatedPencilRibbon(
  ctx,
  m,
  minWidthFloor,
  pattern,
  resolvedColor,
  opacity,
  capStart = true,
  cumulativeOverlap = false,
  normClip = null,
  roundEnd = true,
  maxLevels = 6,
  joinDirX = 0,
  joinDirY = 0
) {
  if (m === 0) return;
  ctx.fillStyle = pattern || resolvedColor;
  const hasPattern = Boolean(pattern);

  if (m === 1) {
    if (!capStart) return;
    const hw = Math.max(_pSpineW[0], minWidthFloor) * 0.5;
    if (normClip) {
      const pad = hw + 4;
      const sx = _pSpineX[0];
      const sy = _pSpineY[0];
      if (sx + pad < normClip.minX || sx - pad > normClip.maxX || sy + pad < normClip.minY || sy - pad > normClip.maxY) {
        return;
      }
    }
    ctx.beginPath();
    ctx.arc(_pSpineX[0], _pSpineY[0], hw, 0, Math.PI * 2);
    ctx.globalAlpha = opacity * _pencilAlphaForPressure(_pSpineP[0], hasPattern);
    ctx.fill();
    return;
  }

  _computePContour(m, minWidthFloor, joinDirX, joinDirY);

  if (!cumulativeOverlap) {
    _fillPressureModulatedPencilRibbonRange(
      ctx,
      0,
      m - 1,
      capStart,
      roundEnd,
      minWidthFloor,
      pattern,
      resolvedColor,
      opacity,
      normClip,
      maxLevels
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
      pattern,
      resolvedColor,
      opacity,
      normClip,
      maxLevels
    );
  }
}

function _drawPencilFlakesFromSoASpine(
  ctx,
  m,
  resolvedColor,
  opacity,
  baseSeed,
  stepStartIdx = 0,
  widthScale = 1,
  normClip = null,
  skipInitialBurst = false
) {
  if (m === 0) return;
  const ws = (Number.isFinite(widthScale) && widthScale > 0 && widthScale < 1) ? widthScale : 1;

  _bandLen[0] = 0;
  _bandLen[1] = 0;
  _bandLen[2] = 0;
  let accumDist = 0;
  let lastAnchorIdx = 0;
  let burstIdx = stepStartIdx;

  for (let i = 0; i < m; i++) {
    const sx = _pSpineX[i];
    const sy = _pSpineY[i];
    if (i === 0 && skipInitialBurst) {
      burstIdx++;
      continue;
    }
    if (i > 0) {
      accumDist += fastHypot(sx - _pSpineX[i - 1], sy - _pSpineY[i - 1]);
      if (accumDist < 4.5 && i < m - 1) continue;
    }

    const ax = _pSpineX[lastAnchorIdx];
    const ay = _pSpineY[lastAnchorIdx];
    const spanLen = Math.max(4.5, fastHypot(sx - ax, sy - ay));
    const midX = i > 0 ? (ax + sx) * 0.5 : sx;
    const midY = i > 0 ? (ay + sy) * 0.5 : sy;
    lastAnchorIdx = i;
    accumDist = 0;

    const sw = _pSpineW[i];
    const hw = Math.max(sw, 1.0 * ws) * 0.5;
    if (normClip) {
      const anchorPad = spanLen * 0.75 + hw * 2.2 + 8;
      if (
        midX + anchorPad < normClip.minX ||
        midX - anchorPad > normClip.maxX ||
        midY + anchorPad < normClip.minY ||
        midY - anchorPad > normClip.maxY
      ) {
        burstIdx++;
        continue;
      }
    }

    const iPrev = i > 0 ? i - 1 : 0;
    const iNext = i < m - 1 ? i + 1 : m - 1;
    const tx = _pSpineX[iNext] - _pSpineX[iPrev];
    const ty = _pSpineY[iNext] - _pSpineY[iPrev];
    const tLen = fastHypot(tx, ty) || 1;
    const ux = tx / tLen;
    const uy = ty / tLen;
    const nx = -uy;
    const ny = ux;

    const p = _pSpineP[i];
    const t = _pSpineT[i];

    let rng = (baseSeed ^ ((burstIdx++) * 2654435761)) >>> 0;

    const innerCount = Math.max(1, Math.round((spanLen / 6.0) * (0.85 + p * 1.15 + t * 1.35)));
    for (let k = 0; k < innerCount; k++) {
      rng = (rng * 1664525 + 1013904223) >>> 0;
      const r1 = rng / 0xFFFFFFFF;
      rng = (rng * 1664525 + 1013904223) >>> 0;
      const r2 = rng / 0xFFFFFFFF;
      rng = (rng * 1664525 + 1013904223) >>> 0;
      const r3 = rng / 0xFFFFFFFF;
      rng = (rng * 1664525 + 1013904223) >>> 0;
      const r4 = rng / 0xFFFFFFFF;
      rng = (rng * 1664525 + 1013904223) >>> 0;
      const r5 = rng / 0xFFFFFFFF;

      const alongOff = (r1 - 0.5) * spanLen * 1.12;
      const perpOff = (r2 - 0.5) * 1.9 * hw;
      const gx = midX + ux * alongOff + nx * perpOff;
      const gy = midY + uy * alongOff + ny * perpOff;
      const gW = 0.65 + r3 * (0.70 + Math.min(0.90, hw * 0.14));
      const gH = gW * (0.65 + r4 * 0.55);
      const rx = gx - gW * 0.5;
      const ry = gy - gH * 0.5;
      if (normClip && (rx + gW < normClip.minX || rx > normClip.maxX || ry + gH < normClip.minY || ry > normClip.maxY)) {
        continue;
      }
      const band = p > 0.65 ? (r5 > 0.45 ? 2 : 1) : (p > 0.30 ? (r5 > 0.5 ? 1 : 0) : 0);
      _pushBandRect(band, rx, ry, gW, gH);
    }

    const outerCount = Math.max(t > 0.12 ? 1 : 0, Math.round((spanLen / 7.5) * (0.45 + p * 0.60 + t * 2.1)));
    for (let k = 0; k < outerCount; k++) {
      rng = (rng * 1664525 + 1013904223) >>> 0;
      const r1 = rng / 0xFFFFFFFF;
      rng = (rng * 1664525 + 1013904223) >>> 0;
      const r2 = rng / 0xFFFFFFFF;
      rng = (rng * 1664525 + 1013904223) >>> 0;
      const r3 = rng / 0xFFFFFFFF;
      rng = (rng * 1664525 + 1013904223) >>> 0;
      const r4 = rng / 0xFFFFFFFF;
      rng = (rng * 1664525 + 1013904223) >>> 0;
      const r5 = rng / 0xFFFFFFFF;
      rng = (rng * 1664525 + 1013904223) >>> 0;
      const r6 = rng / 0xFFFFFFFF;

      const side = r1 > 0.5 ? 1 : -1;
      const spread = 0.80 + r2 * (0.45 + t * 0.82);
      const alongOff = (r3 - 0.5) * spanLen * 1.15;
      const gx = midX + ux * alongOff + nx * (side * hw * spread);
      const gy = midY + uy * alongOff + ny * (side * hw * spread);
      const fW = 0.55 + r4 * (0.78 + t * 0.45);
      const fH = fW * (0.65 + r5 * 0.6);
      const rx = gx - fW * 0.5;
      const ry = gy - fH * 0.5;
      if (normClip && (rx + fW < normClip.minX || rx > normClip.maxX || ry + fH < normClip.minY || ry > normClip.maxY)) {
        continue;
      }
      const band = r6 > 0.72 ? 1 : 0;
      _pushBandRect(band, rx, ry, fW, fH);
    }
  }

  const bandAlphas = [0.24, 0.46, 0.74];
  ctx.fillStyle = resolvedColor;
  for (let b = 0; b < 3; b++) {
    const len = _bandLen[b];
    if (len === 0) continue;
    const arr = _bandBuf[b];
    ctx.globalAlpha = opacity * bandAlphas[b];
    ctx.beginPath();
    for (let j = 0; j < len; j += 4) {
      ctx.rect(arr[j], arr[j + 1], arr[j + 2], arr[j + 3]);
    }
    ctx.fill();
  }
}

export function renderPencilDot(ctx, pt, w, resolvedColor, opacity, seed, widthScale = 1) {
  const ws = (Number.isFinite(widthScale) && widthScale > 0 && widthScale < 1) ? widthScale : 1;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  const pattern = _graphitePatternFor(ctx, resolvedColor);
  const p = pt.pressure != null ? pt.pressure : 0.5;
  const r = Math.max(w * 0.5, 0.75 * ws);
  ctx.fillStyle = pattern || resolvedColor;
  ctx.globalAlpha = opacity * _pencilAlphaForPressure(p, Boolean(pattern));
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
  ctx.fill();

  const tilt = (!pt.tiltX && !pt.tiltY) ? 0 : computeTiltNorm(pt);
  _pSpineLen = 0;
  _pushPSpine(pt.x, pt.y, w, p, tilt);
  _drawPencilFlakesFromSoASpine(ctx, 1, resolvedColor, opacity, seed, 0, ws);
  ctx.restore();
}

function _buildPencilSpineSoA(pts, widths, fromIdx, toIdx, smoothness, opts = null) {
  _pSpineLen = 0;
  const caps = opts?.caps || getPenCapabilities();
  const plat = opts?.platformFamily || state.platform?.family;
  const startAt = Math.max(1, fromIdx);
  let lastSegUsedQuad = false;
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
    const steps = computePlatformSegmentSteps(segLen, smoothness, plat, caps, opts);
    if (_pSpineLen === 0) {
      _pushPSpine(p1.x, p1.y, w1, pr1, t1Norm);
    }
    if (steps === 1) {
      lastSegUsedQuad = false;
      _pushPSpine(p2.x, p2.y, w2, pr2, t2Norm);
      continue;
    }
    const segOpts = (i === startAt && startAt > 1 && opts && opts.curveInterpolation === 'quadratic')
      ? { ...opts, quadStartAtVertex: true }
      : opts;
    prepareSegmentCurve(_pencilSegCurve, p0, p1, p2, p3, segLen, smoothness, segOpts);
    lastSegUsedQuad = Boolean(!_pencilSegCurve.linear && _pencilSegCurve.isQuad);
    for (let s = 0; s < steps; s++) {
      const f = (s + 1) / steps;
      evalSegmentCurveInto(_pencilPtB, p1, p2, _pencilSegCurve, f);
      _pushPSpine(
        _pencilPtB.x,
        _pencilPtB.y,
        w1 + (w2 - w1) * f,
        pr1 + (pr2 - pr1) * f,
        t1Norm + (t2Norm - t1Norm) * f
      );
    }
  }
  if (lastSegUsedQuad && _pSpineLen > 0 && toIdx < pts.length) {
    const endP = pts[toIdx];
    if (fastHypot(endP.x - _pSpineX[_pSpineLen - 1], endP.y - _pSpineY[_pSpineLen - 1]) > 0.02) {
      const prEnd = endP.pressure != null ? endP.pressure : 0.5;
      const tEndNorm = (!endP.tiltX && !endP.tiltY) ? 0 : computeTiltNorm(endP);
      _pushPSpine(endP.x, endP.y, widths[toIdx], prEnd, tEndNorm);
    }
  }
  return _pSpineLen;
}

export function renderPencilIncrementalSegment(ctx, stroke, pts, batchWidths, firstSegEnd, n, smoothness, resolvedColor, opts = null) {
  const ws = (stroke && Number.isFinite(stroke.widthScale) && stroke.widthScale > 0 && stroke.widthScale < 1)
    ? stroke.widthScale
    : 1.0;
  const m = _buildPencilSpineSoA(pts, batchWidths, firstSegEnd, n - 1, smoothness, opts);
  if (m === 0) return;

  const pattern = _graphitePatternFor(ctx, resolvedColor);
  ctx.globalCompositeOperation = 'source-over';
  const capStart = firstSegEnd <= 1;
  const liveSegment = Boolean(opts?.liveSegment);
  const opacity = (opts && Number.isFinite(opts.opacity)) ? opts.opacity : 1.0;
  const cumulativeOverlap = Boolean((opts && opts.cumulativeOverlap !== undefined) ? opts.cumulativeOverlap : stroke?.cumulativeOverlap);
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
  _fillPressureModulatedPencilRibbon(
    ctx,
    m,
    0.8 * ws,
    pattern,
    resolvedColor,
    opacity,
    capStart,
    liveSegment ? false : cumulativeOverlap,
    null,
    !liveSegment,
    liveSegment ? 3 : 6,
    joinDirX,
    joinDirY
  );
  _drawPencilFlakesFromSoASpine(
    ctx,
    m,
    resolvedColor,
    opacity,
    computeStrokeSeed(stroke),
    capStart ? 0 : firstSegEnd * 4,
    ws,
    null,
    !capStart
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
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  const pattern = _graphitePatternFor(ctx, resolvedColor);
  const cumulativeOverlap = Boolean((opts && opts.cumulativeOverlap !== undefined) ? opts.cumulativeOverlap : stroke?.cumulativeOverlap);
  const effectiveCumul = (isLowDprLod || liveSegment) ? false : cumulativeOverlap;
  const maxLevels = isLowDprLod ? 2 : (liveSegment ? 3 : 6);
  _fillPressureModulatedPencilRibbon(
    ctx,
    m,
    0.8 * ws,
    pattern,
    resolvedColor,
    opacity,
    true,
    effectiveCumul,
    normClip,
    !liveSegment,
    maxLevels
  );
  if (!isLowDprLod) {
    _drawPencilFlakesFromSoASpine(ctx, m, resolvedColor, opacity, computeStrokeSeed(stroke), 0, ws, normClip, false);
  }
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
  const pattern = _graphitePatternFor(ctx, resolvedColor);
  _fillPressureModulatedPencilRibbon(ctx, n, 0.8, pattern, resolvedColor, opacity, true, Boolean(opts && opts.cumulativeOverlap));
  _drawPencilFlakesFromSoASpine(ctx, n, resolvedColor, opacity, 0x5F3759DF, 0);
  ctx.restore();
}
