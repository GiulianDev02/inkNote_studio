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
import { getPenCapabilities } from '../platform/profiles/index.js';
import { createCanvasSurface } from './canvas-factory.js';

const _pencilPtB = { x: 0, y: 0 };
const _pencilSegCurve = { linear: false, m1x: 0, m1y: 0, m2x: 0, m2y: 0 };
const _graphiteTileCache = new Map();
const _graphitePatternCache = new WeakMap();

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

function _getGraphiteTileSurface(hexColor) {
  const key = (hexColor || '#000000').toLowerCase();
  const cached = _graphiteTileCache.get(key);
  if (cached) {
    return cached.bitmap || cached.canvas;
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

      const shaped = Math.pow(grain, 1.35);
      const alpha = Math.round((0.26 + shaped * 0.70) * 255);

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
    _graphiteTileCache.delete(oldest);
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

  return canvas;
}

function _graphitePatternFor(ctx, resolvedColor) {
  if (!ctx || typeof ctx.createPattern !== 'function') return null;
  const key = (resolvedColor || '#000000').toLowerCase();
  let perCtx = _graphitePatternCache.get(ctx);
  if (perCtx && perCtx.has(key)) {
    return perCtx.get(key);
  }
  const tile = _getGraphiteTileSurface(key);
  if (!tile) return null;
  try {
    const pattern = ctx.createPattern(tile, 'repeat');
    if (pattern) {
      if (!perCtx) {
        perCtx = new Map();
        _graphitePatternCache.set(ctx, perCtx);
      }
      if (perCtx.size >= 24) {
        const oldestKey = perCtx.keys().next().value;
        perCtx.delete(oldestKey);
      }
      perCtx.set(key, pattern);
    }
    return pattern;
  } catch {
    return null;
  }
}

function _traceSinglePassRibbonSoA(ctx, m, minWidthFloor = 0.8) {
  if (m === 0) return;
  if (m === 1) {
    ctx.beginPath();
    ctx.arc(_pSpineX[0], _pSpineY[0], Math.max(_pSpineW[0], minWidthFloor) * 0.5, 0, Math.PI * 2);
    return;
  }

  _ensurePContourCap(m);
  let lastNx = 0, lastNy = 1;
  for (let i = 0; i < m; i++) {
    const iPrev = i > 0 ? i - 1 : 0;
    const iNext = i < m - 1 ? i + 1 : m - 1;
    const tx = _pSpineX[iNext] - _pSpineX[iPrev];
    const ty = _pSpineY[iNext] - _pSpineY[iPrev];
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
    _pLeftX[i] = sx + nx * hw;
    _pLeftY[i] = sy + ny * hw;
    _pRightX[i] = sx - nx * hw;
    _pRightY[i] = sy - ny * hw;
  }

  ctx.beginPath();
  ctx.moveTo(_pLeftX[0], _pLeftY[0]);
  for (let i = 1; i < m; i++) {
    ctx.lineTo(_pLeftX[i], _pLeftY[i]);
  }
  const tailIdx = m - 1;
  const tailX = _pSpineX[tailIdx];
  const tailY = _pSpineY[tailIdx];
  const tailPrevX = _pSpineX[tailIdx - 1];
  const tailPrevY = _pSpineY[tailIdx - 1];
  const endAng = Math.atan2(tailY - tailPrevY, tailX - tailPrevX);
  ctx.arc(tailX, tailY, Math.max(_pSpineW[tailIdx], minWidthFloor) * 0.5, endAng + Math.PI * 0.5, endAng - Math.PI * 0.5, true);

  for (let i = m - 1; i >= 0; i--) {
    ctx.lineTo(_pRightX[i], _pRightY[i]);
  }
  const headX = _pSpineX[0];
  const headY = _pSpineY[0];
  const headNextX = _pSpineX[1];
  const headNextY = _pSpineY[1];
  const startAng = Math.atan2(headNextY - headY, headNextX - headX);
  ctx.arc(headX, headY, Math.max(_pSpineW[0], minWidthFloor) * 0.5, startAng - Math.PI * 0.5, startAng + Math.PI * 0.5, true);
  ctx.closePath();
}

function _drawPencilFlakesFromSoASpine(ctx, m, resolvedColor, opacity, baseSeed, stepStartIdx = 0, widthScale = 1) {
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
    if (i > 0) {
      accumDist += fastHypot(sx - _pSpineX[i - 1], sy - _pSpineY[i - 1]);
      if (accumDist < 2.0 && i < m - 1) continue;
    }

    const ax = _pSpineX[lastAnchorIdx];
    const ay = _pSpineY[lastAnchorIdx];
    const spanLen = Math.max(2.0, fastHypot(sx - ax, sy - ay));
    const midX = i > 0 ? (ax + sx) * 0.5 : sx;
    const midY = i > 0 ? (ay + sy) * 0.5 : sy;
    lastAnchorIdx = i;
    accumDist = 0;

    const iPrev = i > 0 ? i - 1 : 0;
    const iNext = i < m - 1 ? i + 1 : m - 1;
    const tx = _pSpineX[iNext] - _pSpineX[iPrev];
    const ty = _pSpineY[iNext] - _pSpineY[iPrev];
    const tLen = fastHypot(tx, ty) || 1;
    const ux = tx / tLen;
    const uy = ty / tLen;
    const nx = -uy;
    const ny = ux;

    const sw = _pSpineW[i];
    const hw = Math.max(sw, 1.0 * ws) * 0.5;
    const p = _pSpineP[i];
    const t = _pSpineT[i];

    let rng = (baseSeed ^ ((burstIdx++) * 2654435761)) >>> 0;

    const innerCount = Math.max(2, Math.round((spanLen / 2.2) * (1.2 + p * 1.8 + t * 2.2)));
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

      const alongOff = (r1 - 0.5) * spanLen * 1.1;
      const perpOff = (r2 - 0.5) * 1.9 * hw;
      const gx = midX + ux * alongOff + nx * perpOff;
      const gy = midY + uy * alongOff + ny * perpOff;
      const gW = 0.55 + r3 * (0.65 + Math.min(0.85, hw * 0.14));
      const gH = gW * (0.65 + r4 * 0.55);
      const band = p > 0.65 ? (r5 > 0.45 ? 2 : 1) : (p > 0.30 ? (r5 > 0.5 ? 1 : 0) : 0);
      _pushBandRect(band, gx - gW * 0.5, gy - gH * 0.5, gW, gH);
    }

    const outerCount = Math.max(1, Math.round((spanLen / 2.4) * (0.6 + p * 0.9 + t * 3.4)));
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
      const fW = 0.45 + r4 * (0.75 + t * 0.45);
      const fH = fW * (0.65 + r5 * 0.6);
      const band = r6 > 0.72 ? 1 : 0;
      _pushBandRect(band, gx - fW * 0.5, gy - fH * 0.5, fW, fH);
    }
  }

  const bandAlphas = [0.13, 0.26, 0.42];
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
  ctx.globalAlpha = opacity * (pattern ? (0.58 + p * 0.25) : 0.48);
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
  const cs = (stroke && Number.isFinite(stroke.captureScale) && stroke.captureScale > 0)
    ? stroke.captureScale
    : 1.0;
  const ws = (stroke && Number.isFinite(stroke.widthScale) && stroke.widthScale > 0 && stroke.widthScale < 1)
    ? stroke.widthScale
    : 1.0;
  const curveMode = opts?.curveInterpolation || stroke?.curveInterpolation || 'catmull-rom';
  const m = _buildPencilSpineSoA(pts, batchWidths, firstSegEnd, n - 1, smoothness, {
    ...(opts || {}),
    disableZeroSparseCurve: curveMode === 'catmull-rom',
    captureScale: cs
  });
  if (m === 0) return;

  const pattern = _graphitePatternFor(ctx, resolvedColor);
  ctx.globalCompositeOperation = 'source-over';
  _traceSinglePassRibbonSoA(ctx, m, 0.8 * ws);
  ctx.fillStyle = pattern || resolvedColor;
  ctx.globalAlpha = pattern ? 0.56 : 0.42;
  ctx.fill();
  _drawPencilFlakesFromSoASpine(ctx, m, resolvedColor, 1.0, computeStrokeSeed(stroke), firstSegEnd * 4, ws);
}

export function renderPencilGraphiteStroke(ctx, stroke, pts, widths, smoothness, resolvedColor, opacity, opts = null) {
  const m = _buildPencilSpineSoA(pts, widths, 1, pts.length - 1, smoothness, opts);
  if (m === 0) return;

  const ws = (stroke && Number.isFinite(stroke.widthScale) && stroke.widthScale > 0 && stroke.widthScale < 1)
    ? stroke.widthScale
    : 1.0;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  const pattern = _graphitePatternFor(ctx, resolvedColor);
  let sumP = 0;
  for (let i = 0; i < m; i++) sumP += _pSpineP[i];
  const avgP = sumP / m;

  _traceSinglePassRibbonSoA(ctx, m, 0.8 * ws);
  ctx.fillStyle = pattern || resolvedColor;
  ctx.globalAlpha = opacity * (pattern ? (0.48 + avgP * 0.28) : 0.42);
  ctx.fill();

  _drawPencilFlakesFromSoASpine(ctx, m, resolvedColor, opacity, computeStrokeSeed(stroke), 0, ws);
  ctx.restore();
}

export function renderPencilPreviewStroke(ctx, pts, widths, resolvedColor, opacity = 1.0) {
  if (!pts || pts.length === 0) return;
  if (pts.length === 1) {
    renderPencilDot(ctx, pts[0], widths[0], resolvedColor, opacity, 0x5F3759DF);
    return;
  }
  const n = pts.length;
  _pSpineLen = 0;
  let sumP = 0;
  for (let i = 0; i < n; i++) {
    const pt = pts[i];
    const p = pt.pressure != null ? pt.pressure : 0.5;
    sumP += p;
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
  const avgP = sumP / n;
  _traceSinglePassRibbonSoA(ctx, n);
  ctx.fillStyle = pattern || resolvedColor;
  ctx.globalAlpha = opacity * (pattern ? (0.48 + avgP * 0.28) : 0.42);
  ctx.fill();
  _drawPencilFlakesFromSoASpine(ctx, n, resolvedColor, opacity, 0x5F3759DF, 0);
  ctx.restore();
}
