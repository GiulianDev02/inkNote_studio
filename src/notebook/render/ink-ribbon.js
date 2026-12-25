/**
 * @module features/render/ink-ribbon
 *
 * Primitive di tracciamento poligonale/continuo per inchiostro:
 * buffer cerchi giunti, surface scratch per opacity senza accumulo,
 * segmenti rastremati e nastro continuo senza sovrapposizioni ai giunti.
 */

import {
  computePlatformSegmentSteps,
  prepareSegmentCurve,
  evalSegmentCurveInto
} from './stroke-geometry.js';
import {
  getPenCapabilities,
  resolveRelativePhysicalDensity
} from '../platform/profiles/index.js';
import { fastHypot } from '../../shared/core/helpers.js';
import { createCanvasSurface, releaseCanvasSurface } from './canvas-factory.js';

const _ribbonPtB = { x: 0, y: 0 };
const _ribbonSegCurve = { linear: false, m1x: 0, m1y: 0, m2x: 0, m2y: 0 };

const IS_BROWSER_MAIN = typeof window !== 'undefined' && typeof document !== 'undefined';
const MAIN_SCRATCH_IDLE_MS = 10000;

let _strokeScratchCanvas = null;
let _strokeScratchCtx = null;
let _scratchDirtyW = 0;
let _scratchDirtyH = 0;
let _scratchIdleTimer = null;

function _clearScratchIdleTimer() {
  if (_scratchIdleTimer !== null) {
    clearTimeout(_scratchIdleTimer);
    _scratchIdleTimer = null;
  }
}

function _scheduleScratchIdleRelease() {
  if (!IS_BROWSER_MAIN) return;
  _clearScratchIdleTimer();
  _scratchIdleTimer = setTimeout(() => {
    _scratchIdleTimer = null;
    releaseStrokeScratchSurface();
  }, MAIN_SCRATCH_IDLE_MS);
}

/**
 * Rilascia la superficie scratch offscreen riusabile per tratti semi-trasparenti.
 */
export function releaseStrokeScratchSurface() {
  _clearScratchIdleTimer();
  releaseCanvasSurface(_strokeScratchCanvas);
  _strokeScratchCanvas = null;
  _strokeScratchCtx = null;
  _scratchDirtyW = 0;
  _scratchDirtyH = 0;
  _trimRibbonScratchIfOversized();
}

const SCRATCH_SHRINK_AREA_THRESHOLD_PX = 2_000_000;

export function acquireClearedStrokeScratch(reqW, reqH, maxDim = 2048) {
  if (reqW <= 0 || reqH <= 0 || reqW > maxDim || reqH > maxDim) return null;
  if (reqW * reqH > 10_000_000) return null;

  if (!_strokeScratchCanvas) {
    _strokeScratchCanvas = createCanvasSurface(Math.max(256, reqW), Math.max(256, reqH));
    if (!_strokeScratchCanvas) return null;
    _strokeScratchCtx = _strokeScratchCanvas.getContext('2d');
    _scratchDirtyW = 0;
    _scratchDirtyH = 0;
  } else {
    const curW = _strokeScratchCanvas.width;
    const curH = _strokeScratchCanvas.height;
    const curArea = curW * curH;
    const reqArea = reqW * reqH;
    if (curArea > SCRATCH_SHRINK_AREA_THRESHOLD_PX && reqArea * 4 < curArea) {
      _strokeScratchCanvas.width = Math.max(256, reqW);
      _strokeScratchCanvas.height = Math.max(256, reqH);
      _strokeScratchCtx = _strokeScratchCanvas.getContext('2d');
      _scratchDirtyW = 0;
      _scratchDirtyH = 0;
    } else if (curW < reqW || curH < reqH) {
      _strokeScratchCanvas.width = Math.max(curW, reqW);
      _strokeScratchCanvas.height = Math.max(curH, reqH);
      _strokeScratchCtx = _strokeScratchCanvas.getContext('2d');
      _scratchDirtyW = 0;
      _scratchDirtyH = 0;
    }
  }

  if (!_strokeScratchCtx) return null;

  const clearW = Math.min(_strokeScratchCanvas.width, Math.max(_scratchDirtyW, reqW));
  const clearH = Math.min(_strokeScratchCanvas.height, Math.max(_scratchDirtyH, reqH));
  if (clearW > 0 && clearH > 0) {
    _strokeScratchCtx.save();
    _strokeScratchCtx.setTransform(1, 0, 0, 1, 0, 0);
    _strokeScratchCtx.clearRect(0, 0, clearW, clearH);
    _strokeScratchCtx.restore();
  }
  _scratchDirtyW = reqW;
  _scratchDirtyH = reqH;
  _scheduleScratchIdleRelease();

  return { canvas: _strokeScratchCanvas, ctx: _strokeScratchCtx };
}

export function drawTaperedSegment(ctx, p0, p1, w0, w1, minWidth = 0.22) {
  const dx = p1.x - p0.x, dy = p1.y - p0.y;
  const len = fastHypot(dx, dy);
  if (len < 0.01) {
    const w = Math.max((w0 + w1) / 2, minWidth);
    ctx.beginPath(); ctx.arc(p0.x, p0.y, w / 2, 0, Math.PI * 2); ctx.fill();
    return;
  }
  const nx = -dy / len, ny = dx / len;
  const hw0 = Math.max(w0, minWidth) / 2, hw1 = Math.max(w1, minWidth) / 2;
  ctx.beginPath();
  ctx.moveTo(p0.x + nx * hw0, p0.y + ny * hw0);
  ctx.lineTo(p1.x + nx * hw1, p1.y + ny * hw1);
  ctx.lineTo(p1.x - nx * hw1, p1.y - ny * hw1);
  ctx.lineTo(p0.x - nx * hw0, p0.y - ny * hw0);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath(); ctx.arc(p0.x, p0.y, hw0, 0, Math.PI * 2); ctx.fill();
}

const CAP_STEPS = 14;
const CAP_COS = new Float64Array(CAP_STEPS - 1);
const CAP_SIN = new Float64Array(CAP_STEPS - 1);
for (let k = 1; k < CAP_STEPS; k++) {
  const a = (k / CAP_STEPS) * Math.PI;
  CAP_COS[k - 1] = Math.cos(a);
  CAP_SIN[k - 1] = Math.sin(a);
}

const BASE_SPINE_CAP = 1024;
const BASE_SEG_CAP = 1024;
const BASE_CONTOUR_CAP = 3072;
const BASE_CLOSED_CAP = 6400;
const BASE_SHARP_CAP = 512;

const MAX_RETAINED_SPINE_CAP = 4096;

let _spineCap = BASE_SPINE_CAP;
let _spineX = new Float64Array(_spineCap);
let _spineY = new Float64Array(_spineCap);
let _spineR = new Float64Array(_spineCap);
let _spineLen = 0;

// Buffer dedicati al percorso closed-ribbon opzionale: allocati lazy solo se usato
// e rilasciati in `releaseStrokeScratchSurface()` (zero RAM occupata con quad-circle di default).
let _segCap = 0;
let _segTx = null;
let _segTy = null;
let _segLen = null;
let _segSmTx = null;
let _segSmTy = null;

let _contourCap = 0;
let _leftX = null;
let _leftY = null;
let _leftOwner = null;
let _rightX = null;
let _rightY = null;
let _rightOwner = null;
let _closedCap = 0;
let _closedX = null;
let _closedY = null;
let _capWinX = null;
let _capWinY = null;

let _sharpCap = 0;
let _sharpX = null;
let _sharpY = null;
let _sharpR = null;

export function isClosedRibbonScratchAllocated() {
  return Boolean(_segTx || _leftX || _closedX || _sharpX || _capWinX);
}

function _trimRibbonScratchIfOversized() {
  if (_spineCap > MAX_RETAINED_SPINE_CAP) {
    _spineCap = BASE_SPINE_CAP;
    _spineX = new Float64Array(_spineCap);
    _spineY = new Float64Array(_spineCap);
    _spineR = new Float64Array(_spineCap);
    _spineLen = 0;
  }
  _segCap = 0;
  _segTx = null;
  _segTy = null;
  _segLen = null;
  _segSmTx = null;
  _segSmTy = null;

  _contourCap = 0;
  _leftX = null;
  _leftY = null;
  _leftOwner = null;
  _rightX = null;
  _rightY = null;
  _rightOwner = null;

  _closedCap = 0;
  _closedX = null;
  _closedY = null;
  _capWinX = null;
  _capWinY = null;

  _sharpCap = 0;
  _sharpX = null;
  _sharpY = null;
  _sharpR = null;
}

const SPINE_RENDER_CHUNK_MAX = 48;
const SPINE_RENDER_CHUNK_STEP = 32;

const _ribbonRes = {
  isDot: false,
  dotX: 0,
  dotY: 0,
  dotR: 0,
  leftLen: 0,
  rightLen: 0,
  closedLen: 0,
  sharpLen: 0,
  startX: 0,
  startY: 0,
  startR: 0,
  startTx: 0,
  startTy: 0,
  capStartTx: 0,
  capStartTy: 0,
  startMitered: false,
  endX: 0,
  endY: 0,
  endR: 0,
  endTx: 0,
  endTy: 0
};

function _growSpine(minCap) {
  let nextCap = _spineCap;
  while (nextCap < minCap) nextCap *= 2;
  const nx = new Float64Array(nextCap);
  const ny = new Float64Array(nextCap);
  const nr = new Float64Array(nextCap);
  if (_spineLen > 0) {
    nx.set(_spineX.subarray(0, _spineLen));
    ny.set(_spineY.subarray(0, _spineLen));
    nr.set(_spineR.subarray(0, _spineLen));
  }
  _spineX = nx;
  _spineY = ny;
  _spineR = nr;
  _spineCap = nextCap;
}

function _ensureSegCap(minCap) {
  if (minCap <= _segCap && _segTx) return;
  let nextCap = _segCap || BASE_SEG_CAP;
  while (nextCap < minCap) nextCap *= 2;
  _segTx = new Float64Array(nextCap);
  _segTy = new Float64Array(nextCap);
  _segLen = new Float64Array(nextCap);
  _segSmTx = new Float64Array(nextCap);
  _segSmTy = new Float64Array(nextCap);
  _segCap = nextCap;
}

function _ensureContourCap(minContourCap, minSharpCap) {
  if (minContourCap > _contourCap || (minContourCap > 0 && !_leftX)) {
    let nextCap = _contourCap || BASE_CONTOUR_CAP;
    while (nextCap < minContourCap) nextCap *= 2;
    _leftX = new Float64Array(nextCap);
    _leftY = new Float64Array(nextCap);
    _leftOwner = new Int32Array(nextCap);
    _rightX = new Float64Array(nextCap);
    _rightY = new Float64Array(nextCap);
    _rightOwner = new Int32Array(nextCap);
    _contourCap = nextCap;
  }
  const minClosedCap = minContourCap > 0 ? (minContourCap * 2 + CAP_STEPS * 2 + 8) : 0;
  if (minClosedCap > _closedCap || (minClosedCap > 0 && !_closedX)) {
    let nextCap = _closedCap || BASE_CLOSED_CAP;
    while (nextCap < minClosedCap) nextCap *= 2;
    _closedX = new Float64Array(nextCap);
    _closedY = new Float64Array(nextCap);
    _closedCap = nextCap;
  }
  if (minSharpCap > _sharpCap || (minSharpCap > 0 && !_sharpX)) {
    let nextCap = _sharpCap || BASE_SHARP_CAP;
    while (nextCap < minSharpCap) nextCap *= 2;
    _sharpX = new Float64Array(nextCap);
    _sharpY = new Float64Array(nextCap);
    _sharpR = new Float64Array(nextCap);
    _sharpCap = nextCap;
  }
}

function _ensureCapWin() {
  if (!_capWinX) {
    _capWinX = new Float64Array(256);
    _capWinY = new Float64Array(256);
  }
}

function _pushSpineNode(x, y, r, minDistSq = 0.16) {
  if (_spineLen > 0) {
    const px = _spineX[_spineLen - 1];
    const py = _spineY[_spineLen - 1];
    const dx = x - px;
    const dy = y - py;
    if (dx * dx + dy * dy < minDistSq) return; // evita inversioni micro-tangenti
  }
  if (_spineLen >= _spineCap) _growSpine(_spineLen + 16);
  _spineX[_spineLen] = x;
  _spineY[_spineLen] = y;
  _spineR[_spineLen] = r;
  _spineLen++;
}

function _trimLocalContourLoops(
  xs,
  ys,
  len,
  maxLoopSpan,
  maxMinorSpan = maxLoopSpan,
  maxMajorSpan = maxLoopSpan,
  maxLoopArc = Infinity,
  owners = null,
  protectedIdx = -1
) {
  if (len < 4) return len;
  let outLen = 2;
  let activeProtected = protectedIdx;
  for (let k = 2; k < len; k++) {
    const px = xs[k];
    const py = ys[k];
    const ownerK = owners ? owners[k] : 0;
    const isLast = k === len - 1;
    const isProtectedK = activeProtected >= 0 && k === protectedIdx;
    const cx = xs[outLen - 1];
    const cy = ys[outLen - 1];
    const ddx = px - cx;
    const ddy = py - cy;
    if (!isLast && !isProtectedK && ddx * ddx + ddy * ddy < 1e-6) {
      if (activeProtected > k) activeProtected--;
      continue;
    }

    let trimmed = true;
    let guard = 0;
    while (trimmed && outLen >= 3 && guard < 12) {
      trimmed = false;
      guard++;
      const curX = xs[outLen - 1];
      const curY = ys[outLen - 1];
      const minJ = Math.max(0, outLen - 240);
      const maxSegX = curX > px ? curX : px;
      const minSegX = curX < px ? curX : px;
      const maxSegY = curY > py ? curY : py;
      const minSegY = curY < py ? curY : py;
      const cdx = px - curX;
      const cdy = py - curY;
      if (cdx * cdx + cdy * cdy < 1e-8) break;

      let incMinX = curX, incMaxX = curX, incMinY = curY, incMaxY = curY;
      let incArc = 0;
      let prevArcX = curX;
      let prevArcY = curY;
      for (let j = outLen - 3; j >= minJ; j--) {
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

        if (activeProtected >= j + 1 && activeProtected <= outLen - 1) {
          continue;
        }

        const ax = xs[j];
        const ay = ys[j];
        const aMinX = ax < bx ? ax : bx;
        const aMaxX = ax > bx ? ax : bx;
        if (aMaxX < minSegX || aMinX > maxSegX) continue;
        const aMinY = ay < by ? ay : by;
        const aMaxY = ay > by ? ay : by;
        if (aMaxY < minSegY || aMinY > maxSegY) continue;

        const abx = bx - ax;
        const aby = by - ay;
        const denom = abx * cdy - aby * cdx;
        if (Math.abs(denom) <= 1e-9) continue;

        const acx = curX - ax;
        const acy = curY - ay;
        const u = (acx * cdy - acy * cdx) / denom;
        const v = (acx * aby - acy * abx) / denom;
        if (u < 0 || u > 1 || v < 0 || v > 1) continue;
        if (outLen - 1 - j === 2 && u > 0.9999 && v < 0.0001) continue;

        const ix = ax + u * abx;
        const iy = ay + u * aby;
        const loopArc = incArc + fastHypot(bx - ix, by - iy) + fastHypot(ix - curX, iy - curY);
        if (loopArc > maxLoopArc) continue;

        const bW = (incMaxX > ix ? incMaxX : ix) - (incMinX < ix ? incMinX : ix);
        const bH = (incMaxY > iy ? incMaxY : iy) - (incMinY < iy ? incMinY : iy);
        const minDim = bW < bH ? bW : bH;
        const maxDim = bW > bH ? bW : bH;
        if (maxDim <= maxLoopSpan || (minDim <= maxMinorSpan && maxDim <= maxMajorSpan)) {
          const removedVerts = (outLen - 1) - (j + 1);
          xs[j + 1] = ix;
          ys[j + 1] = iy;
          if (owners) {
            const cutOwner = owners[outLen - 1];
            if (cutOwner > owners[j + 1]) owners[j + 1] = cutOwner;
          }
          if (activeProtected > outLen - 1) activeProtected -= removedVerts;
          outLen = j + 2;
          trimmed = true;
          break;
        }
      }
    }

    if (isLast && outLen > 1) {
      const lx = xs[outLen - 1];
      const ly = ys[outLen - 1];
      if ((px - lx) * (px - lx) + (py - ly) * (py - ly) < 1e-6) {
        xs[outLen - 1] = px;
        ys[outLen - 1] = py;
        if (owners && ownerK > owners[outLen - 1]) owners[outLen - 1] = ownerK;
        continue;
      }
    }
    xs[outLen] = px;
    ys[outLen] = py;
    if (owners) owners[outLen] = ownerK;
    outLen++;
  }
  return outLen;
}

function _isTrueReversalApex(writeIdx, i, currLen, abx, aby, abLen, bcx, bcy, bcLen) {
  const hasPrev = writeIdx >= 2;
  const hasNext = i + 2 < currLen;
  if (hasPrev && hasNext) {
    const pax = _spineX[writeIdx - 1] - _spineX[writeIdx - 2];
    const pay = _spineY[writeIdx - 1] - _spineY[writeIdx - 2];
    const cdx = _spineX[i + 2] - _spineX[i + 1];
    const cdy = _spineY[i + 2] - _spineY[i + 1];
    const paLen = fastHypot(pax, pay);
    const cdLen = fastHypot(cdx, cdy);
    // Se la direzione entrante e quella uscente girano >= ~75° (es. asta ripassata P/R/B o V stretta),
    // il vertice B e una punta reale e non un ago di rumore.
    return paLen > 1e-4 && cdLen > 1e-4 && (pax * cdx + pay * cdy) < 0.25 * paLen * cdLen;
  }
  if (hasNext) {
    const cdx = _spineX[i + 2] - _spineX[i + 1];
    const cdy = _spineY[i + 2] - _spineY[i + 1];
    const cdLen = fastHypot(cdx, cdy);
    return abLen > 1e-4 && cdLen > 1e-4 && (abx * cdx + aby * cdy) < 0.25 * abLen * cdLen;
  }
  if (hasPrev) {
    const pax = _spineX[writeIdx - 1] - _spineX[writeIdx - 2];
    const pay = _spineY[writeIdx - 1] - _spineY[writeIdx - 2];
    const paLen = fastHypot(pax, pay);
    return paLen > 1e-4 && bcLen > 1e-4 && (pax * bcx + pay * bcy) < 0.25 * paLen * bcLen;
  }
  // Tratto a 3 vertici (A -> B -> C) senza contesto esterno: conserva sempre l'apice B.
  return true;
}

function _sanitizeSpineMicroBacktracks(m, maxNeedlePx = 1.55) {
  let currLen = m;
  for (let pass = 0; pass < 4; pass++) {
    if (currLen < 3) break;
    let writeIdx = 1;
    let removed = 0;
    for (let i = 1; i < currLen - 1; i++) {
      const ax = _spineX[writeIdx - 1];
      const ay = _spineY[writeIdx - 1];
      const bx = _spineX[i];
      const by = _spineY[i];
      const cx = _spineX[i + 1];
      const cy = _spineY[i + 1];
      const abx = bx - ax;
      const aby = by - ay;
      const bcx = cx - bx;
      const bcy = cy - by;
      const abLen = fastHypot(abx, aby);
      const bcLen = fastHypot(bcx, bcy);
      const minLeg = abLen < bcLen ? abLen : bcLen;
      const maxLeg = abLen > bcLen ? abLen : bcLen;
      const dotProd = abx * bcx + aby * bcy;
      if (abLen < 1e-4 || bcLen < 1e-4) {
        removed++;
        continue;
      }
      if (abLen <= maxNeedlePx && bcLen <= maxNeedlePx) {
        if (dotProd < -0.30 * abLen * bcLen && !_isTrueReversalApex(writeIdx, i, currLen, abx, aby, abLen, bcx, bcy, bcLen)) {
          removed++;
          continue;
        }
      } else if (minLeg <= maxNeedlePx && maxLeg <= maxNeedlePx * 3.4) {
        if (dotProd < -0.40 * abLen * bcLen && !_isTrueReversalApex(writeIdx, i, currLen, abx, aby, abLen, bcx, bcy, bcLen)) {
          removed++;
          continue;
        }
      }
      // Collapsa micro zig-zag S-fold a 2 vertici (A->B->C->D) solo quando la direzione riprende in avanti
      if (i + 2 < currLen && abLen <= maxNeedlePx * 1.4 && bcLen <= maxNeedlePx * 1.4) {
        const dx = _spineX[i + 2];
        const dy = _spineY[i + 2];
        const cdx = dx - cx;
        const cdy = dy - cy;
        const cdLen = fastHypot(cdx, cdy);
        if (cdLen > 1e-4 && cdLen <= maxNeedlePx * 1.8) {
          const arcSum = abLen + bcLen + cdLen;
          const netLen = fastHypot(dx - ax, dy - ay);
          const continuesForward = (abx * cdx + aby * cdy) >= 0.25 * abLen * cdLen;
          if (continuesForward && netLen < arcSum * 0.55 && dotProd < 0.20 * abLen * bcLen && (bcx * cdx + bcy * cdy) < 0.20 * bcLen * cdLen) {
            removed += 2;
            i++;
            continue;
          }
        }
      }
      if (writeIdx !== i) {
        _spineX[writeIdx] = bx;
        _spineY[writeIdx] = by;
        _spineR[writeIdx] = _spineR[i];
      }
      writeIdx++;
    }
    const endIdx = currLen - 1;
    if (writeIdx !== endIdx) {
      _spineX[writeIdx] = _spineX[endIdx];
      _spineY[writeIdx] = _spineY[endIdx];
      _spineR[writeIdx] = _spineR[endIdx];
    }
    currLen = writeIdx + 1;
    if (removed === 0) break;
  }
  return currLen;
}

function _buildOutlineFromSpine(m, tangentSmoothMaxPx = 3.5, ribbonCfg = null) {
  const disableVisualFilters = Boolean(ribbonCfg && ribbonCfg.disableVisualFilters);
  const relPhys = (ribbonCfg && Number.isFinite(ribbonCfg.relPhys) && ribbonCfg.relPhys > 0) ? ribbonCfg.relPhys : 1.0;
  const cs = (ribbonCfg && Number.isFinite(ribbonCfg.cs) && ribbonCfg.cs > 0) ? ribbonCfg.cs : 1.0;
  const physFloor = relPhys / (cs > 1.0 ? cs : 1.0);
  const needleMaxPx = (ribbonCfg && Number.isFinite(ribbonCfg.needleMaxPx))
    ? ribbonCfg.needleMaxPx
    : (1.55 * physFloor);

  if (!disableVisualFilters && !(ribbonCfg && ribbonCfg.skipSanitize)) {
    m = _sanitizeSpineMicroBacktracks(m, needleMaxPx);
  }
  if (m < 2) {
    _ribbonRes.isDot = true;
    _ribbonRes.dotX = _spineX[0];
    _ribbonRes.dotY = _spineY[0];
    _ribbonRes.dotR = Math.max(_spineR[0], 0.45);
    _ribbonRes.leftLen = 0;
    _ribbonRes.rightLen = 0;
    _ribbonRes.sharpLen = 0;
    return _ribbonRes;
  }
  const segCount = m - 1;
  _ensureSegCap(segCount);
  for (let i = 0; i < segCount; i++) {
    const dx = _spineX[i + 1] - _spineX[i];
    const dy = _spineY[i + 1] - _spineY[i];
    const len = fastHypot(dx, dy) || 1;
    _segLen[i] = len;
    _segTx[i] = dx / len;
    _segTy[i] = dy / len;
  }

  let maxR = _spineR[0];
  for (let i = 1; i < m; i++) {
    if (_spineR[i] > maxR) maxR = _spineR[i];
  }

  const hasInTangent = Boolean(
    ribbonCfg &&
    ribbonCfg.hasInTangent &&
    Number.isFinite(ribbonCfg.inLen) &&
    ribbonCfg.inLen > 1e-4 &&
    Number.isFinite(ribbonCfg.inTx) &&
    Number.isFinite(ribbonCfg.inTy)
  );
  const inTx = hasInTangent ? ribbonCfg.inTx : 0;
  const inTy = hasInTangent ? ribbonCfg.inTy : 0;
  const inLen = hasInTangent ? ribbonCfg.inLen : 0;

  // Passaggio leggero sulle tangenti dei micro-segmenti quasi collineari o micro-oscillazioni
  // a singolo campione per annullare le increspature del bordo senza smussare angoli veri.
  if (!disableVisualFilters && tangentSmoothMaxPx > 1e-4 && (segCount >= 3 || (hasInTangent && segCount >= 2))) {
    _segSmTx[0] = _segTx[0];
    _segSmTy[0] = _segTy[0];
    _segSmTx[segCount - 1] = _segTx[segCount - 1];
    _segSmTy[segCount - 1] = _segTy[segCount - 1];
    const microZigzagMaxPx = Math.min(2.0 * physFloor, tangentSmoothMaxPx * 0.55);

    if (hasInTangent && segCount >= 2) {
      const tx0 = _segTx[0];
      const ty0 = _segTy[0];
      const prevDot0 = inTx * tx0 + inTy * ty0;
      const nextDot0 = tx0 * _segTx[1] + ty0 * _segTy[1];
      if (_segLen[0] < tangentSmoothMaxPx && inLen < tangentSmoothMaxPx && prevDot0 > 0.78 && nextDot0 > 0.78) {
        const sx = inTx * 0.20 + tx0 * 0.60 + _segTx[1] * 0.20;
        const sy = inTy * 0.20 + ty0 * 0.60 + _segTy[1] * 0.20;
        const sl = fastHypot(sx, sy);
        if (sl > 1e-4) {
          _segSmTx[0] = sx / sl;
          _segSmTy[0] = sy / sl;
        }
      } else if (_segLen[0] < microZigzagMaxPx && prevDot0 > 0.0 && nextDot0 > 0.0) {
        const skipDot0 = inTx * _segTx[1] + inTy * _segTy[1];
        if (skipDot0 > 0.72) {
          const sx = inTx * 0.30 + tx0 * 0.40 + _segTx[1] * 0.30;
          const sy = inTy * 0.30 + ty0 * 0.40 + _segTy[1] * 0.30;
          const sl = fastHypot(sx, sy);
          if (sl > 1e-4) {
            _segSmTx[0] = sx / sl;
            _segSmTy[0] = sy / sl;
          }
        }
      }
    }

    for (let i = 1; i < segCount - 1; i++) {
      const tx = _segTx[i];
      const ty = _segTy[i];
      const prevDot = _segTx[i - 1] * tx + _segTy[i - 1] * ty;
      const nextDot = tx * _segTx[i + 1] + ty * _segTy[i + 1];
      if (_segLen[i] < tangentSmoothMaxPx && _segLen[i - 1] < tangentSmoothMaxPx && prevDot > 0.78 && nextDot > 0.78) {
        const sx = _segTx[i - 1] * 0.20 + tx * 0.60 + _segTx[i + 1] * 0.20;
        const sy = _segTy[i - 1] * 0.20 + ty * 0.60 + _segTy[i + 1] * 0.20;
        const sl = fastHypot(sx, sy);
        if (sl > 1e-4) {
          _segSmTx[i] = sx / sl;
          _segSmTy[i] = sy / sl;
          continue;
        }
      } else if (_segLen[i] < microZigzagMaxPx && prevDot > 0.0 && nextDot > 0.0) {
        const skipDot = _segTx[i - 1] * _segTx[i + 1] + _segTy[i - 1] * _segTy[i + 1];
        if (skipDot > 0.72) {
          const sx = _segTx[i - 1] * 0.30 + tx * 0.40 + _segTx[i + 1] * 0.30;
          const sy = _segTy[i - 1] * 0.30 + ty * 0.40 + _segTy[i + 1] * 0.30;
          const sl = fastHypot(sx, sy);
          if (sl > 1e-4) {
            _segSmTx[i] = sx / sl;
            _segSmTy[i] = sy / sl;
            continue;
          }
        }
      }
      _segSmTx[i] = tx;
      _segSmTy[i] = ty;
    }
    if (hasInTangent && segCount >= 2) {
      _segTx[0] = _segSmTx[0];
      _segTy[0] = _segSmTy[0];
    }
    for (let i = 1; i < segCount - 1; i++) {
      _segTx[i] = _segSmTx[i];
      _segTy[i] = _segSmTy[i];
    }

    // Secondo passaggio ultra-morbido solo sui micro-segmenti quasi collineari (angolo <= 28deg)
    // per eliminare micro-ondulazioni residue delle tangenti prima dell'offset.
    if (segCount >= 4) {
      _segSmTx[0] = _segTx[0];
      _segSmTy[0] = _segTy[0];
      _segSmTx[segCount - 1] = _segTx[segCount - 1];
      _segSmTy[segCount - 1] = _segTy[segCount - 1];
      for (let i = 1; i < segCount - 1; i++) {
        const tx = _segTx[i];
        const ty = _segTy[i];
        const prevDot = _segTx[i - 1] * tx + _segTy[i - 1] * ty;
        const nextDot = tx * _segTx[i + 1] + ty * _segTy[i + 1];
        if (_segLen[i] < tangentSmoothMaxPx && _segLen[i - 1] < tangentSmoothMaxPx && prevDot > 0.88 && nextDot > 0.88) {
          const sx = _segTx[i - 1] * 0.22 + tx * 0.56 + _segTx[i + 1] * 0.22;
          const sy = _segTy[i - 1] * 0.22 + ty * 0.56 + _segTy[i + 1] * 0.22;
          const sl = fastHypot(sx, sy);
          if (sl > 1e-4) {
            _segSmTx[i] = sx / sl;
            _segSmTy[i] = sy / sl;
            continue;
          }
        }
        _segSmTx[i] = tx;
        _segSmTy[i] = ty;
      }
      for (let i = 1; i < segCount - 1; i++) {
        _segTx[i] = _segSmTx[i];
        _segTy[i] = _segSmTy[i];
      }
    }
  }

  _ensureContourCap(m * 5 + 4, m + 1);
  let lLen = 0;
  let rLen = 0;
  let sLen = 0;

  const startTx = _segTx[0];
  const startTy = _segTy[0];
  const n0x = -startTy;
  const n0y = startTx;
  const startX = _spineX[0];
  const startY = _spineY[0];
  const startR = _spineR[0];

  let capStartTx = startTx;
  let capStartTy = startTy;
  let startMitered = false;

  if (hasInTangent) {
    const nAx = -inTy;
    const nAy = inTx;
    const dot0 = inTx * startTx + inTy * startTy;
    let bmx = nAx + n0x;
    let bmy = nAy + n0y;
    const bml = fastHypot(bmx, bmy);
    if (dot0 > 0.82 && bml > 1e-4) {
      bmx /= bml;
      bmy /= bml;
      const cosHalf = Math.max(0.78, bmx * nAx + bmy * nAy);
      const miterR = startR / cosHalf;
      _leftX[lLen] = startX + bmx * miterR;
      _leftY[lLen] = startY + bmy * miterR;
      _leftOwner[lLen] = 0;
      lLen++;
      _rightX[rLen] = startX - bmx * miterR;
      _rightY[rLen] = startY - bmy * miterR;
      _rightOwner[rLen] = 0;
      rLen++;
      capStartTx = bmy;
      capStartTy = -bmx;
      startMitered = true;
    }
  }

  if (!startMitered) {
    _leftX[lLen] = startX + n0x * startR;
    _leftY[lLen] = startY + n0y * startR;
    _leftOwner[lLen] = 0;
    lLen++;
    _rightX[rLen] = startX - n0x * startR;
    _rightY[rLen] = startY - n0y * startR;
    _rightOwner[rLen] = 0;
    rLen++;
  }

  for (let i = 1; i < m - 1; i++) {
    const px = _spineX[i];
    const py = _spineY[i];
    const r = _spineR[i];
    const tx0 = _segTx[i - 1], ty0 = _segTy[i - 1];
    const tx1 = _segTx[i], ty1 = _segTy[i];
    const nAx = -ty0, nAy = tx0;
    const nBx = -ty1, nBy = tx1;
    const dot = tx0 * tx1 + ty0 * ty1;

    let bmx = nAx + nBx;
    let bmy = nAy + nBy;
    const bml = fastHypot(bmx, bmy);

    if (dot > 0.55 && bml > 1e-4) {
      bmx /= bml;
      bmy /= bml;
      const cosHalf = Math.max(0.78, bmx * nAx + bmy * nAy);
      const miterR = r / cosHalf;
      _leftX[lLen] = px + bmx * miterR;
      _leftY[lLen] = py + bmy * miterR;
      _leftOwner[lLen] = i;
      lLen++;
      _rightX[rLen] = px - bmx * miterR;
      _rightY[rLen] = py - bmy * miterR;
      _rightOwner[rLen] = i;
      rLen++;
      continue;
    }

    // In coordinate Y-down (n = (-ty, tx), _left = P + n*r, _right = P - n*r):
    // cross > 0 (curva oraria verso destra): _right e il lato ESTERNO (raccordo ad arco) e _left e INTERNO.
    // cross < 0 (curva antioraria verso sinistra): _left e il lato ESTERNO (raccordo ad arco) e _right e INTERNO.
    const cross = tx0 * ty1 - ty0 * tx1;
    const minAdjLen = _segLen[i - 1] < _segLen[i] ? _segLen[i - 1] : _segLen[i];

    if (cross > 0) {
      if (dot > -0.82 && bml > 1e-4) {
        const umx = bmx / bml;
        const umy = bmy / bml;
        const cosHalf = Math.max(0.45, umx * nAx + umy * nAy);
        const innerR = dot < 0
          ? Math.min(r / cosHalf, r * Math.max(0, 1 + dot * 1.15), r + minAdjLen * 0.35)
          : Math.min(r / cosHalf, r * 1.15, r + minAdjLen * 0.45);
        _leftX[lLen] = px + umx * innerR;
        _leftY[lLen] = py + umy * innerR;
      } else {
        _leftX[lLen] = px;
        _leftY[lLen] = py;
      }
      _leftOwner[lLen] = i;
      lLen++;

      _rightX[rLen] = px - nAx * r;
      _rightY[rLen] = py - nAy * r;
      _rightOwner[rLen] = i;
      rLen++;
      for (let step = 1; step <= 3; step++) {
        const u = step * 0.25;
        let wx = -nAx * (1 - u) - nBx * u;
        let wy = -nAy * (1 - u) - nBy * u;
        const wl = fastHypot(wx, wy);
        if (wl > 1e-4) {
          wx /= wl;
          wy /= wl;
        } else {
          wx = tx0;
          wy = ty0;
        }
        _rightX[rLen] = px + wx * r;
        _rightY[rLen] = py + wy * r;
        _rightOwner[rLen] = i;
        rLen++;
      }
      _rightX[rLen] = px - nBx * r;
      _rightY[rLen] = py - nBy * r;
      _rightOwner[rLen] = i;
      rLen++;
    } else if (cross < 0) {
      _leftX[lLen] = px + nAx * r;
      _leftY[lLen] = py + nAy * r;
      _leftOwner[lLen] = i;
      lLen++;
      for (let step = 1; step <= 3; step++) {
        const u = step * 0.25;
        let wx = nAx * (1 - u) + nBx * u;
        let wy = nAy * (1 - u) + nBy * u;
        const wl = fastHypot(wx, wy);
        if (wl > 1e-4) {
          wx /= wl;
          wy /= wl;
        } else {
          wx = tx0;
          wy = ty0;
        }
        _leftX[lLen] = px + wx * r;
        _leftY[lLen] = py + wy * r;
        _leftOwner[lLen] = i;
        lLen++;
      }
      _leftX[lLen] = px + nBx * r;
      _leftY[lLen] = py + nBy * r;
      _leftOwner[lLen] = i;
      lLen++;

      if (dot > -0.82 && bml > 1e-4) {
        const umx = bmx / bml;
        const umy = bmy / bml;
        const cosHalf = Math.max(0.45, umx * nAx + umy * nAy);
        const innerR = dot < 0
          ? Math.min(r / cosHalf, r * Math.max(0, 1 + dot * 1.15), r + minAdjLen * 0.35)
          : Math.min(r / cosHalf, r * 1.15, r + minAdjLen * 0.45);
        _rightX[rLen] = px - umx * innerR;
        _rightY[rLen] = py - umy * innerR;
      } else {
        _rightX[rLen] = px;
        _rightY[rLen] = py;
      }
      _rightOwner[rLen] = i;
      rLen++;
    } else {
      // Inversione esatta a 180° (cross === 0)
      _leftX[lLen] = px;
      _leftY[lLen] = py;
      _leftOwner[lLen] = i;
      lLen++;

      _rightX[rLen] = px - nAx * r;
      _rightY[rLen] = py - nAy * r;
      _rightOwner[rLen] = i;
      rLen++;
      for (let step = 1; step <= 3; step++) {
        const u = step * 0.25;
        const ca = Math.cos(u * Math.PI);
        const sa = Math.sin(u * Math.PI);
        _rightX[rLen] = px + (-nAx * ca + tx0 * sa) * r;
        _rightY[rLen] = py + (-nAy * ca + ty0 * sa) * r;
        _rightOwner[rLen] = i;
        rLen++;
      }
      _rightX[rLen] = px - nBx * r;
      _rightY[rLen] = py - nBy * r;
      _rightOwner[rLen] = i;
      rLen++;
    }

    if (dot <= -0.35 && r >= 1.5) {
      _sharpX[sLen] = px;
      _sharpY[sLen] = py;
      _sharpR[sLen] = r;
      sLen++;
    }
  }

  const endIdx = m - 1;
  const endTx = _segTx[m - 2];
  const endTy = _segTy[m - 2];
  const nLx = -endTy;
  const nLy = endTx;
  const endX = _spineX[endIdx];
  const endY = _spineY[endIdx];
  const endR = _spineR[endIdx];

  _leftX[lLen] = endX + nLx * endR;
  _leftY[lLen] = endY + nLy * endR;
  _leftOwner[lLen] = endIdx;
  lLen++;
  _rightX[rLen] = endX - nLx * endR;
  _rightY[rLen] = endY - nLy * endR;
  _rightOwner[rLen] = endIdx;
  rLen++;

  const maxLoopSpan = Math.max(2.0 * physFloor, maxR * 2.7);
  const maxMinorSpan = Math.max(1.5 * physFloor, maxR * 2.0);
  const maxMajorSpan = Math.max(2.8 * physFloor, maxR * 3.9);
  const maxLoopArc = Math.max(3.2 * physFloor, maxR * 7.8);
  if (!disableVisualFilters) {
    lLen = _trimLocalContourLoops(_leftX, _leftY, lLen, maxLoopSpan, maxMinorSpan, maxMajorSpan, maxLoopArc, _leftOwner);
    rLen = _trimLocalContourLoops(_rightX, _rightY, rLen, maxLoopSpan, maxMinorSpan, maxMajorSpan, maxLoopArc, _rightOwner);
  }

  _ribbonRes.isDot = false;
  _ribbonRes.leftLen = lLen;
  _ribbonRes.rightLen = rLen;
  _ribbonRes.sharpLen = sLen;
  _ribbonRes.startX = startX;
  _ribbonRes.startY = startY;
  _ribbonRes.startR = startR;
  _ribbonRes.startTx = startTx;
  _ribbonRes.startTy = startTy;
  _ribbonRes.capStartTx = capStartTx;
  _ribbonRes.capStartTy = capStartTy;
  _ribbonRes.startMitered = startMitered;
  _ribbonRes.endX = endX;
  _ribbonRes.endY = endY;
  _ribbonRes.endR = endR;
  _ribbonRes.endTx = endTx;
  _ribbonRes.endTy = endTy;
  _ribbonRes.closedLen = (ribbonCfg && ribbonCfg.skipClosedAssemble)
    ? 0
    : _assembleClosedOutline(
        _ribbonRes,
        physFloor,
        disableVisualFilters
      );
  return _ribbonRes;
}

function _assembleClosedOutline(
  res,
  physFloor = 1.0,
  disableVisualFilters = false
) {
  const capVerts = CAP_STEPS - 1;
  const totalRaw = res.leftLen + res.rightLen + capVerts * 2;
  if (totalRaw > _closedCap || !_closedX) {
    let nextCap = _closedCap || BASE_CLOSED_CAP;
    while (nextCap < totalRaw + 16) nextCap *= 2;
    _closedX = new Float64Array(nextCap);
    _closedY = new Float64Array(nextCap);
    _closedCap = nextCap;
  }
  _ensureCapWin();

  let outIdx = 0;
  for (let i = 0; i < res.leftLen; i++) {
    _closedX[outIdx] = _leftX[i];
    _closedY[outIdx] = _leftY[i];
    outIdx++;
  }

  const endCapStart = outIdx;
  const nLx = -res.endTy;
  const nLy = res.endTx;
  for (let k = 0; k < capVerts; k++) {
    const ca = CAP_COS[k];
    const sa = CAP_SIN[k];
    _closedX[outIdx] = res.endX + (nLx * ca + res.endTx * sa) * res.endR;
    _closedY[outIdx] = res.endY + (nLy * ca + res.endTy * sa) * res.endR;
    outIdx++;
  }

  const rightStart = outIdx;
  for (let i = res.rightLen - 1; i >= 0; i--) {
    _closedX[outIdx] = _rightX[i];
    _closedY[outIdx] = _rightY[i];
    outIdx++;
  }

  let startCapStart = outIdx;
  const capTx = res.capStartTx || res.startTx;
  const capTy = res.capStartTy || res.startTy;
  const n0x = -capTy;
  const n0y = capTx;
  for (let k = 0; k < capVerts; k++) {
    const ca = CAP_COS[k];
    const sa = CAP_SIN[k];
    _closedX[outIdx] = res.startX + (-n0x * ca - capTx * sa) * res.startR;
    _closedY[outIdx] = res.startY + (-n0y * ca - capTy * sa) * res.startR;
    outIdx++;
  }

  // Rimuove eventuali micro-nodi adiacenti a endCap/startCap usando il raggio locale
  // del rispettivo estremo e proteggendo il vertice apicale del cap (zero wrap sui tratti corti).
  if (!disableVisualFilters && res.leftLen >= 4 && res.rightLen >= 4 && outIdx >= capVerts * 2 + 8) {
    const sideMargin = 10;
    const capApexOffset = Math.floor(capVerts * 0.5);

    let postEndCapRightStart = rightStart;
    let safeLeftEnd = endCapStart;

    // 1) Finestra strettamente locale attorno a endCap (left tail + endCap + right head)
    const endLeftTake = Math.min(sideMargin, Math.max(0, res.leftLen - 2));
    const endRightTake = Math.min(sideMargin, Math.max(0, res.rightLen - 2));
    const wStart = endCapStart - endLeftTake;
    const wEnd = endCapStart + capVerts + endRightTake;
    const wCount = wEnd - wStart;
    if (wCount >= capVerts + 4 && wCount <= _capWinX.length) {
      for (let i = 0; i < wCount; i++) {
        _capWinX[i] = _closedX[wStart + i];
        _capWinY[i] = _closedY[wStart + i];
      }
      const endLocalR = Math.max(0.25, res.endR || 0.25);
      const endLoopSpan = Math.max(1.4 * physFloor, endLocalR * 2.4);
      const endMinorSpan = Math.max(1.1 * physFloor, endLocalR * 1.8);
      const endMajorSpan = Math.max(2.0 * physFloor, endLocalR * 3.2);
      const endLoopArc = Math.max(2.4 * physFloor, endLocalR * 5.2);
      const trimmed = _trimLocalContourLoops(
        _capWinX,
        _capWinY,
        wCount,
        endLoopSpan,
        endMinorSpan,
        endMajorSpan,
        endLoopArc,
        null,
        endLeftTake + capApexOffset
      );
      if (trimmed < wCount && trimmed >= capVerts + 2) {
        for (let i = 0; i < trimmed; i++) {
          _closedX[wStart + i] = _capWinX[i];
          _closedY[wStart + i] = _capWinY[i];
        }
        const delta = wCount - trimmed;
        for (let i = wEnd; i < outIdx; i++) {
          _closedX[i - delta] = _closedX[i];
          _closedY[i - delta] = _closedY[i];
        }
        outIdx -= delta;
        startCapStart -= delta;
        // Delimita la finestra di startCap rigorosamente fuori dalla porzione endCap già rifinita
        postEndCapRightStart = wEnd - delta;
        safeLeftEnd = Math.min(res.leftLen, wStart);
      }
    }

    // 2) Finestra strettamente locale attorno a startCap (right tail + startCap + left head)
    const remainingRight = Math.max(0, startCapStart - postEndCapRightStart);
    const startRightTake = Math.min(sideMargin, Math.max(0, res.rightLen - 2), Math.max(0, remainingRight - 2));
    const startLeftTake = Math.min(sideMargin, Math.max(0, res.leftLen - 2), Math.max(0, safeLeftEnd - 2));
    const tailTake = startRightTake + capVerts;
    const totalWrap = tailTake + startLeftTake;
    if (totalWrap >= capVerts + 4 && totalWrap <= _capWinX.length && (outIdx - tailTake) > (startLeftTake + capVerts)) {
      const tailBase = outIdx - tailTake;
      for (let i = 0; i < tailTake; i++) {
        _capWinX[i] = _closedX[tailBase + i];
        _capWinY[i] = _closedY[tailBase + i];
      }
      for (let i = 0; i < startLeftTake; i++) {
        _capWinX[tailTake + i] = _closedX[i];
        _capWinY[tailTake + i] = _closedY[i];
      }
      const startLocalR = Math.max(0.25, res.startR || 0.25);
      const startLoopSpan = Math.max(1.4 * physFloor, startLocalR * 2.4);
      const startMinorSpan = Math.max(1.1 * physFloor, startLocalR * 1.8);
      const startMajorSpan = Math.max(2.0 * physFloor, startLocalR * 3.2);
      const startLoopArc = Math.max(2.4 * physFloor, startLocalR * 5.2);
      const trimmedWrap = _trimLocalContourLoops(
        _capWinX,
        _capWinY,
        totalWrap,
        startLoopSpan,
        startMinorSpan,
        startMajorSpan,
        startLoopArc,
        null,
        startRightTake + capApexOffset
      );
      if (trimmedWrap < totalWrap && trimmedWrap >= capVerts + 2) {
        const midLen = tailBase - startLeftTake;
        if (midLen >= capVerts + 2) {
          for (let i = startLeftTake; i < tailBase; i++) {
            _closedX[i - startLeftTake] = _closedX[i];
            _closedY[i - startLeftTake] = _closedY[i];
          }
          for (let i = 0; i < trimmedWrap; i++) {
            _closedX[midLen + i] = _capWinX[i];
            _closedY[midLen + i] = _capWinY[i];
          }
          outIdx = midLen + trimmedWrap;
        }
      }
    }
  }

  return outIdx;
}

function _populateContinuousSpineBuffers(renderPts, widths, smoothness, platform, minRenderWidth = 0.22, capsOverride = null, opts = null) {
  const n = renderPts ? renderPts.length : 0;
  if (n === 0) return null;

  const minR = Math.max(0.10, minRenderWidth * 0.5);
  const cs = (opts && Number.isFinite(opts.captureScale) && opts.captureScale > 0) ? opts.captureScale : 1.0;
  const relPhys = resolveRelativePhysicalDensity(
    platform,
    opts && opts.physicalDensityRatio != null ? opts.physicalDensityRatio : null
  );
  const disableVisualFilters = Boolean(opts && opts.disableVisualFilters);
  const isLinearMode = disableVisualFilters ||
    (opts && (opts.enableSplineCurves === false || opts.curveInterpolation === 'linear'));
  let wSum = 0;
  const wSamples = widths ? Math.min(n, 16) : 0;
  if (wSamples > 0) {
    for (let k = 0; k < wSamples; k++) {
      const idx = wSamples === n ? k : Math.floor((k * (n - 1)) / Math.max(1, wSamples - 1));
      const wv = widths[idx];
      wSum += Number.isFinite(wv) ? wv : minRenderWidth;
    }
  }
  const avgR = Math.max(minR, wSamples > 0 ? (wSum / wSamples) * 0.5 : minR);
  const physFactor = relPhys / (cs > 1.0 ? cs : 1.0);
  const baseSpineDist = (avgR > 2.0 ? Math.min(0.85, 0.40 + (avgR - 2.0) * 0.08) : 0.40) * relPhys;
  const spineMinDist = disableVisualFilters ? 0 : (baseSpineDist / (cs > 1.0 ? cs : 1.0));
  const spineMinDistSq = spineMinDist * spineMinDist;
  const baseTangentMax = (4.2 + Math.max(0, avgR - 2.0) * 0.25) * relPhys;
  const tangentSmoothMaxPx = isLinearMode ? 0 : Math.min(8.5 * relPhys, baseTangentMax / Math.max(0.7, cs));

  _spineLen = 0;

  const caps = capsOverride || getPenCapabilities();
  _pushSpineNode(renderPts[0].x, renderPts[0].y, Math.max(minR, widths[0] * 0.5), spineMinDistSq);
  for (let i = 1; i < n; i++) {
    const p0 = renderPts[i >= 2 ? i - 2 : 0];
    const p1 = renderPts[i - 1];
    const p2 = renderPts[i];
    const p3 = renderPts[i + 1 < n ? i + 1 : n - 1];
    const w1 = widths[i - 1];
    const w2 = widths[i];
    const segLen = fastHypot(p2.x - p1.x, p2.y - p1.y);
    const steps = disableVisualFilters ? 1 : computePlatformSegmentSteps(segLen, smoothness, platform, caps, opts);
    if (steps === 1) {
      _pushSpineNode(p2.x, p2.y, Math.max(minR, w2 * 0.5), spineMinDistSq);
      continue;
    }
    prepareSegmentCurve(_ribbonSegCurve, p0, p1, p2, p3, segLen, smoothness, {
      ...(opts || {}),
      platform
    });
    for (let s = 0; s < steps; s++) {
      const t1 = (s + 1) / steps;
      const wb = w1 + (w2 - w1) * t1;
      evalSegmentCurveInto(_ribbonPtB, p1, p2, _ribbonSegCurve, t1);
      _pushSpineNode(_ribbonPtB.x, _ribbonPtB.y, Math.max(minR, wb * 0.5), spineMinDistSq);
    }
  }

  // Preserva sempre la punta finale esatta senza creare micro-segmenti degeneri
  const lastP = renderPts[n - 1];
  const lastR = Math.max(minR, widths[n - 1] * 0.5);
  if (_spineLen >= 2) {
    const tailIdx = _spineLen - 1;
    if (!disableVisualFilters && fastHypot(lastP.x - _spineX[tailIdx], lastP.y - _spineY[tailIdx]) < spineMinDist) {
      _spineX[tailIdx] = lastP.x;
      _spineY[tailIdx] = lastP.y;
      _spineR[tailIdx] = lastR;
    } else if (_spineX[tailIdx] !== lastP.x || _spineY[tailIdx] !== lastP.y) {
      if (_spineLen >= _spineCap) _growSpine(_spineLen + 1);
      _spineX[_spineLen] = lastP.x;
      _spineY[_spineLen] = lastP.y;
      _spineR[_spineLen] = lastR;
      _spineLen++;
    }
  }

  const isHighHzPlat = platform === 'ios' || caps?.refreshTier === 'promotion';
  return {
    fallbackX: renderPts[0].x,
    fallbackY: renderPts[0].y,
    fallbackR: Math.max(minR, widths[0] * 0.5),
    tangentSmoothMaxPx,
    ribbonCfg: {
      disableVisualFilters,
      isLinearMode,
      relPhys,
      cs,
      needleMaxPx: (isHighHzPlat ? 2.29 : 1.55) * physFactor
    }
  };
}

function _computeContinuousRibbonBuffers(renderPts, widths, smoothness, platform, minRenderWidth = 0.22, capsOverride = null, opts = null) {
  const prep = _populateContinuousSpineBuffers(renderPts, widths, smoothness, platform, minRenderWidth, capsOverride, opts);
  if (!prep) return null;

  const m = _spineLen;
  if (m < 2) {
    const cx = m > 0 ? _spineX[0] : prep.fallbackX;
    const cy = m > 0 ? _spineY[0] : prep.fallbackY;
    const cr = m > 0 ? _spineR[0] : prep.fallbackR;
    _ribbonRes.isDot = true;
    _ribbonRes.dotX = cx;
    _ribbonRes.dotY = cy;
    _ribbonRes.dotR = Math.max(cr, 0.45);
    _ribbonRes.leftLen = 0;
    _ribbonRes.rightLen = 0;
    _ribbonRes.sharpLen = 0;
    return _ribbonRes;
  }

  return _buildOutlineFromSpine(m, prep.tangentSmoothMaxPx, prep.ribbonCfg);
}

function _fillContinuousOutlineFromBuffers(targetCtx, res) {
  if (!res) return;

  if (res.isDot) {
    targetCtx.beginPath();
    targetCtx.arc(res.dotX, res.dotY, res.dotR, 0, Math.PI * 2);
    targetCtx.fill();
    return;
  }

  const closedLen = res.closedLen || 0;
  if (closedLen < 3) return;

  targetCtx.beginPath();
  targetCtx.moveTo(_closedX[0], _closedY[0]);
  for (let i = 1; i < closedLen; i++) {
    targetCtx.lineTo(_closedX[i], _closedY[i]);
  }
  targetCtx.closePath();
  targetCtx.fill();

  const sharpLen = res.sharpLen;
  if (sharpLen > 0) {
    targetCtx.beginPath();
    for (let i = 0; i < sharpLen; i++) {
      const cx = _sharpX[i];
      const cy = _sharpY[i];
      const cr = _sharpR[i];
      targetCtx.moveTo(cx + cr, cy);
      targetCtx.arc(cx, cy, cr, 0, Math.PI * 2);
    }
    targetCtx.fill();
  }
}

function _fillSpineRibbonInChunks(targetCtx, m, tangentSmoothMaxPx, ribbonCfg) {
  const res = _buildOutlineFromSpine(m, tangentSmoothMaxPx, {
    ...ribbonCfg,
    skipSanitize: true,
    skipClosedAssemble: true
  });
  if (!res) return;
  if (res.isDot) {
    targetCtx.beginPath();
    targetCtx.arc(res.dotX, res.dotY, res.dotR, 0, Math.PI * 2);
    targetCtx.fill();
    return;
  }

  const lLen = res.leftLen;
  const rLen = res.rightLen;
  if (lLen < 2 || rLen < 2) return;

  const capVerts = CAP_STEPS - 1;
  const n0x = -res.startTy;
  const n0y = res.startTx;
  const nLx = -res.endTy;
  const nLy = res.endTx;

  let lStart = 0;
  let rStart = 0;
  let sNode = 0;
  let hasSubpath = false;
  targetCtx.beginPath();

  while (sNode < m - 1 && (lStart < lLen - 1 || rStart < rLen - 1)) {
    const isFirst = sNode === 0;
    let eNode = sNode + SPINE_RENDER_CHUNK_STEP;
    if (m - 1 - eNode < 12) eNode = m - 1;
    if (eNode > m - 1) eNode = m - 1;

    let lEnd = lStart;
    while (lEnd + 1 < lLen && _leftOwner[lEnd + 1] <= eNode) lEnd++;
    let rEnd = rStart;
    while (rEnd + 1 < rLen && _rightOwner[rEnd + 1] <= eNode) rEnd++;

    while (eNode < m - 1 && (lEnd <= lStart || rEnd <= rStart)) {
      eNode = Math.min(m - 1, eNode + 8);
      while (lEnd + 1 < lLen && _leftOwner[lEnd + 1] <= eNode) lEnd++;
      while (rEnd + 1 < rLen && _rightOwner[rEnd + 1] <= eNode) rEnd++;
    }
    if (eNode >= m - 1) {
      lEnd = lLen - 1;
      rEnd = rLen - 1;
    }

    const isLast = eNode >= m - 1;
    hasSubpath = true;
    targetCtx.moveTo(_leftX[lStart], _leftY[lStart]);
    for (let i = lStart + 1; i <= lEnd; i++) {
      targetCtx.lineTo(_leftX[i], _leftY[i]);
    }
    if (isLast) {
      for (let k = 0; k < capVerts; k++) {
        const ca = CAP_COS[k];
        const sa = CAP_SIN[k];
        targetCtx.lineTo(
          res.endX + (nLx * ca + res.endTx * sa) * res.endR,
          res.endY + (nLy * ca + res.endTy * sa) * res.endR
        );
      }
    }
    for (let i = rEnd; i >= rStart; i--) {
      targetCtx.lineTo(_rightX[i], _rightY[i]);
    }
    if (isFirst) {
      for (let k = 0; k < capVerts; k++) {
        const ca = CAP_COS[k];
        const sa = CAP_SIN[k];
        targetCtx.lineTo(
          res.startX + (-n0x * ca - res.startTx * sa) * res.startR,
          res.startY + (-n0y * ca - res.startTy * sa) * res.startR
        );
      }
    }
    targetCtx.closePath();

    if (isLast) break;
    // Condivisione esatta dell'ultimo segmento di giunzione per zero micro-fessure sub-pixel
    lStart = Math.max(lStart + 1, lEnd - 1);
    rStart = Math.max(rStart + 1, rEnd - 1);
    sNode = eNode;
  }

  if (hasSubpath) {
    targetCtx.fill();
  }

  if (res.sharpLen > 0) {
    targetCtx.beginPath();
    for (let i = 0; i < res.sharpLen; i++) {
      const cx = _sharpX[i];
      const cy = _sharpY[i];
      const cr = _sharpR[i];
      targetCtx.moveTo(cx + cr, cy);
      targetCtx.arc(cx, cy, cr, 0, Math.PI * 2);
    }
    targetCtx.fill();
  }
}

export function buildContinuousInkRibbonGeometry(renderPts, widths, smoothness, platform, minRenderWidth = 0.22, capsOverride = null, opts = null) {
  const res = _computeContinuousRibbonBuffers(renderPts, widths, smoothness, platform, minRenderWidth, capsOverride, opts);
  if (!res) {
    return { dot: null, outline: null, sharpCaps: [] };
  }
  if (res.isDot) {
    return {
      dot: { x: res.dotX, y: res.dotY, r: res.dotR },
      outline: null,
      sharpCaps: []
    };
  }

  const closedLen = res.closedLen || 0;
  const outline = new Array(closedLen);
  for (let i = 0; i < closedLen; i++) {
    outline[i] = { x: _closedX[i], y: _closedY[i] };
  }

  const sharpCaps = new Array(res.sharpLen);
  for (let i = 0; i < res.sharpLen; i++) {
    sharpCaps[i] = { x: _sharpX[i], y: _sharpY[i], r: _sharpR[i] };
  }

  return { dot: null, outline, sharpCaps };
}

export function fillContinuousInkRibbon(targetCtx, renderPts, widths, smoothness, platform, minRenderWidth = 0.22, capsOverride = null, opts = null) {
  const prep = _populateContinuousSpineBuffers(renderPts, widths, smoothness, platform, minRenderWidth, capsOverride, opts);
  if (!prep) return;

  let m = _spineLen;
  if (!prep.ribbonCfg.disableVisualFilters && m >= 2) {
    m = _sanitizeSpineMicroBacktracks(m, prep.ribbonCfg.needleMaxPx);
    _spineLen = m;
  }

  if (m < 2) {
    const cx = m > 0 ? _spineX[0] : prep.fallbackX;
    const cy = m > 0 ? _spineY[0] : prep.fallbackY;
    const cr = Math.max(m > 0 ? _spineR[0] : prep.fallbackR, 0.45);
    targetCtx.beginPath();
    targetCtx.arc(cx, cy, cr, 0, Math.PI * 2);
    targetCtx.fill();
    return;
  }

  if (m > SPINE_RENDER_CHUNK_MAX) {
    _fillSpineRibbonInChunks(targetCtx, m, prep.tangentSmoothMaxPx, prep.ribbonCfg);
    return;
  }

  const res = _buildOutlineFromSpine(m, prep.tangentSmoothMaxPx, {
    ...prep.ribbonCfg,
    skipSanitize: true
  });
  _fillContinuousOutlineFromBuffers(targetCtx, res);
}

// A B-spline endpoint inside a buffered stroke is usually not the raw
// control point. Never draw a spur back to it. The optional bridge must
// continue from the same endpoint, without holding up input.
function finishBatchTip(lastP, lastR, disableVisualFilters, spineMinDist, tipOut) {
  if (tipOut) {
    tipOut.x = lastP.x;
    tipOut.y = lastP.y;
  }
  if (_spineLen >= 2) {
    const tailIdx = _spineLen - 1;
    if (!disableVisualFilters && fastHypot(lastP.x - _spineX[tailIdx], lastP.y - _spineY[tailIdx]) < spineMinDist) {
      _spineX[tailIdx] = lastP.x;
      _spineY[tailIdx] = lastP.y;
      _spineR[tailIdx] = lastR;
    } else if (_spineX[tailIdx] !== lastP.x || _spineY[tailIdx] !== lastP.y) {
      if (_spineLen >= _spineCap) _growSpine(_spineLen + 1);
      _spineX[_spineLen] = lastP.x;
      _spineY[_spineLen] = lastP.y;
      _spineR[_spineLen] = lastR;
      _spineLen++;
    }
  }
}

function _computeBatchRibbonBuffers(pts, firstSegEnd, n, widthSource, minRenderWidth = 0.22, opts = null) {
  if (!pts || firstSegEnd >= n) return null;
  const startIdx = Math.max(firstSegEnd - 1, 0);
  const minR = Math.max(0.10, minRenderWidth * 0.5);
  const isFn = typeof widthSource === 'function';
  _spineLen = 0;

  const batchLen = n - startIdx;
  const wSamples = Math.min(8, batchLen);
  let wSum = 0;
  for (let k = 0; k < wSamples; k++) {
    const idx = wSamples <= 1 ? startIdx : startIdx + Math.floor((k * (batchLen - 1)) / (wSamples - 1));
    const wv = isFn ? widthSource(idx) : widthSource[idx];
    wSum += Number.isFinite(wv) ? wv : minRenderWidth;
  }
  const avgR = Math.max(minR, (wSum / Math.max(1, wSamples)) * 0.5);
  const platform = (opts && opts.platform) || 'desktop';
  const cs = (opts && Number.isFinite(opts.captureScale) && opts.captureScale > 0) ? opts.captureScale : 1.0;
  const relPhys = resolveRelativePhysicalDensity(
    platform,
    opts && opts.physicalDensityRatio != null ? opts.physicalDensityRatio : null
  );
  const disableVisualFilters = Boolean(opts && opts.disableVisualFilters);
  const isLinearMode = disableVisualFilters ||
    (opts && (opts.enableSplineCurves === false || opts.curveInterpolation === 'linear'));
  const physFactor = relPhys / (cs > 1.0 ? cs : 1.0);
  const baseSpineDist = (avgR > 2.0 ? Math.min(0.85, 0.40 + (avgR - 2.0) * 0.08) : 0.40) * relPhys;
  const spineMinDist = disableVisualFilters ? 0 : (baseSpineDist / (cs > 1.0 ? cs : 1.0));
  const spineMinDistSq = spineMinDist * spineMinDist;
  const baseTangentMax = (4.2 + Math.max(0, avgR - 2.0) * 0.25) * relPhys;
  const tangentSmoothMaxPx = isLinearMode ? 0 : Math.min(8.5 * relPhys, baseTangentMax / Math.max(0.7, cs));

  const batchCaps = (opts && opts.caps) || getPenCapabilities();
  const smoothness = (opts && Number.isFinite(opts.smoothness)) ? opts.smoothness : 0;
  let bufferedTip = null;
  const useSpline = !isLinearMode && !(opts && opts.disableZeroSparseCurve);

  // Calcola la tangente entrante effettiva in `pts[startIdx]` coerente con la spina precedente
  let hasInTangent = false;
  let inTx = 0;
  let inTy = 0;
  let inLen = 0;
  if (startIdx > 0) {
    const prevP = pts[startIdx - 1];
    const startP = pts[startIdx];
    const rawDx = startP.x - prevP.x;
    const rawDy = startP.y - prevP.y;
    const rawLen = fastHypot(rawDx, rawDy);
    if (rawLen > 1e-4) {
      inTx = rawDx / rawLen;
      inTy = rawDy / rawLen;
      inLen = rawLen;
      hasInTangent = true;
    }
    if (useSpline && rawLen > 0.01) {
      const prevSteps = computePlatformSegmentSteps(rawLen, smoothness, platform, batchCaps, opts);
      if (prevSteps > 1) {
        const pp0 = pts[startIdx >= 2 ? startIdx - 2 : 0];
        const pp3 = (startIdx + 1 < pts.length)
          ? pts[startIdx + 1]
          : startP;
        const prevSegOpts = (opts && opts.platform) ? opts : { ...(opts || {}), platform };
        prepareSegmentCurve(_ribbonSegCurve, pp0, prevP, startP, pp3, rawLen, smoothness, prevSegOpts);
        if (!_ribbonSegCurve.linear && !_ribbonSegCurve.isQuad) {
          const minAnchorDistSq = Math.max(1e-6, spineMinDistSq);
          for (let s = prevSteps - 2; s >= 0; s--) {
            const tAnchor = (s + 1) / prevSteps;
            evalSegmentCurveInto(_ribbonPtB, prevP, startP, _ribbonSegCurve, tAnchor);
            const dx = startP.x - _ribbonPtB.x;
            const dy = startP.y - _ribbonPtB.y;
            const dSq = dx * dx + dy * dy;
            if (dSq >= minAnchorDistSq) {
              const d = Math.sqrt(dSq);
              inTx = dx / d;
              inTy = dy / d;
              inLen = d;
              hasInTangent = true;
              break;
            }
          }
        }
      }
    }
  }

  if (useSpline) {
    const wStart = isFn ? widthSource(startIdx) : widthSource[startIdx];
    if (startIdx > 0 && startIdx + 1 < n && opts && opts.curveInterpolation === 'bspline') {
      const sp0 = pts[startIdx >= 1 ? startIdx - 1 : 0];
      const sp1 = pts[startIdx];
      const sp2 = pts[startIdx + 1];
      const sp3 = pts[Math.min(startIdx + 2, pts.length - 1)];
      const sLen0 = fastHypot(sp2.x - sp1.x, sp2.y - sp1.y);
      const sOpts0 = (opts && opts.platform ? opts : { ...(opts || {}), platform });
      prepareSegmentCurve(_ribbonSegCurve, sp0, sp1, sp2, sp3, sLen0, smoothness, sOpts0);
      evalSegmentCurveInto(_ribbonPtB, sp1, sp2, _ribbonSegCurve, 0);
      _pushSpineNode(_ribbonPtB.x, _ribbonPtB.y, Math.max(minR, wStart * 0.5), spineMinDistSq);
    } else {
      _pushSpineNode(pts[startIdx].x, pts[startIdx].y, Math.max(minR, wStart * 0.5), spineMinDistSq);
    }
    for (let i = startIdx + 1; i < n; i++) {
      const p0 = pts[i >= 2 ? i - 2 : 0];
      const p1 = pts[i - 1];
      const p2 = pts[i];
      const p3 = pts[i + 1 < pts.length ? i + 1 : pts.length - 1];
      const w1 = isFn ? widthSource(i - 1) : widthSource[i - 1];
      const w2 = isFn ? widthSource(i) : widthSource[i];
      const segLen = fastHypot(p2.x - p1.x, p2.y - p1.y);
      const steps = computePlatformSegmentSteps(segLen, smoothness, platform, batchCaps, opts);
      if (steps === 1) {
        _pushSpineNode(p2.x, p2.y, Math.max(minR, w2 * 0.5), spineMinDistSq);
        continue;
      }
      const segOpts = (opts && opts.platform ? opts : { ...(opts || {}), platform });
      prepareSegmentCurve(_ribbonSegCurve, p0, p1, p2, p3, segLen, smoothness, segOpts);
      for (let s = 0; s < steps; s++) {
        const t1 = (s + 1) / steps;
        const wb = w1 + (w2 - w1) * t1;
        evalSegmentCurveInto(_ribbonPtB, p1, p2, _ribbonSegCurve, t1);
        _pushSpineNode(_ribbonPtB.x, _ribbonPtB.y, Math.max(minR, wb * 0.5), spineMinDistSq);
      }
      if (i === n - 1 && n < pts.length && _ribbonSegCurve.isBSpline) bufferedTip = _ribbonPtB;
    }
  } else {
    for (let i = startIdx; i < n; i++) {
      const wVal = isFn ? widthSource(i) : widthSource[i];
      _pushSpineNode(pts[i].x, pts[i].y, Math.max(minR, wVal * 0.5), spineMinDistSq);
    }
  }

  const lastP = bufferedTip || pts[n - 1];
  const lastW = isFn ? widthSource(n - 1) : widthSource[n - 1];
  const lastR = Math.max(minR, lastW * 0.5);
  finishBatchTip(lastP, lastR, disableVisualFilters, spineMinDist, opts?.tipOut);

  const m = _spineLen;
  if (m < 2) {
    if (m === 1 && fastHypot(lastP.x - _spineX[0], lastP.y - _spineY[0]) >= 0.02) {
      _ribbonRes.isDot = true;
      _ribbonRes.dotX = lastP.x;
      _ribbonRes.dotY = lastP.y;
      _ribbonRes.dotR = Math.max(lastR, 0.25);
      _ribbonRes.leftLen = 0;
      _ribbonRes.rightLen = 0;
      _ribbonRes.closedLen = 0;
      _ribbonRes.sharpLen = 0;
      return _ribbonRes;
    }
    return null;
  }

  const isHighHzPlat = platform === 'ios' || batchCaps?.refreshTier === 'promotion';
  const res = _buildOutlineFromSpine(m, tangentSmoothMaxPx, {
    disableVisualFilters,
    isLinearMode,
    relPhys,
    cs,
    needleMaxPx: (isHighHzPlat ? 2.29 : 1.55) * physFactor,
    hasInTangent,
    inTx,
    inTy,
    inLen
  });
  if (startIdx > 0 && !res.isDot && hasInTangent && !res.startMitered) {
    const turnDot = inTx * res.startTx + inTy * res.startTy;
    if (turnDot < 0.82 && res.startR >= 0.45) {
      _ensureContourCap(0, res.sharpLen + 1);
      _sharpX[res.sharpLen] = res.startX;
      _sharpY[res.sharpLen] = res.startY;
      _sharpR[res.sharpLen] = res.startR;
      res.sharpLen++;
    }
  }

  return res;
}

export function buildContinuousBatchInkRibbonGeometry(pts, firstSegEnd, n, widthSource, minRenderWidth = 0.22, opts = null) {
  const res = _computeBatchRibbonBuffers(pts, firstSegEnd, n, widthSource, minRenderWidth, opts);
  if (!res) {
    return { dot: null, outline: null, sharpCaps: [], startMitered: false };
  }
  if (res.isDot) {
    return {
      dot: { x: res.dotX, y: res.dotY, r: res.dotR },
      outline: null,
      sharpCaps: [],
      startMitered: false
    };
  }

  const closedLen = res.closedLen || 0;
  const outline = new Array(closedLen);
  for (let i = 0; i < closedLen; i++) {
    outline[i] = { x: _closedX[i], y: _closedY[i] };
  }

  const sharpCaps = new Array(res.sharpLen);
  for (let i = 0; i < res.sharpLen; i++) {
    sharpCaps[i] = { x: _sharpX[i], y: _sharpY[i], r: _sharpR[i] };
  }

  return { dot: null, outline, sharpCaps, startMitered: Boolean(res.startMitered) };
}

/**
 * Disegna in live un mini-nastro continuo sul batch corrente `[firstSegEnd - 1 .. n - 1]`.
 * Quando `opts?.enableSplineCurves !== false` e `!opts?.disableZeroSparseCurve`, valuta
 * direttamente le curve Centripetal Catmull-Rom in O(batch) anche in tempo reale durante
 * la scrittura, eliminando l'aspetto poligonale e spigoloso a penna abbassata.
 */
export function fillContinuousBatchRibbon(targetCtx, pts, firstSegEnd, n, widthSource, minRenderWidth = 0.22, opts = null) {
  const res = _computeBatchRibbonBuffers(pts, firstSegEnd, n, widthSource, minRenderWidth, opts);
  _fillContinuousOutlineFromBuffers(targetCtx, res);
}

/**
 * Emette un unico `beginPath()` + `fill()` ('nonzero') con quadrilateri rastremati
 * e dischi di giunzione aventi lo stesso verso di avvolgimento orario (Y-down).
 * Impossibile formare nodi, occhielli o fori di cancellazione anche su micro-backtrack
 * o linee rette rumorose, evitando sanitizzazione, smoothing tangenti e loop trimming.
 */
function _fillSpineWithQuadsAndCircles(targetCtx, m, minRenderWidth = 0.22) {
  if (!targetCtx || m <= 0) return;
  const minR = Math.max(0.10, minRenderWidth * 0.5);

  if (m === 1) {
    const cr = Math.max(_spineR[0], Math.max(minR, 0.45));
    targetCtx.beginPath();
    targetCtx.moveTo(_spineX[0] + cr, _spineY[0]);
    targetCtx.arc(_spineX[0], _spineY[0], cr, 0, Math.PI * 2, false);
    targetCtx.fill();
    return;
  }

  targetCtx.beginPath();
  for (let i = 0; i < m; i++) {
    const cx = _spineX[i];
    const cy = _spineY[i];
    const cr = Math.max(minR, _spineR[i]);
    targetCtx.moveTo(cx + cr, cy);
    targetCtx.arc(cx, cy, cr, 0, Math.PI * 2, false);
  }
  for (let i = 0; i < m - 1; i++) {
    const x0 = _spineX[i];
    const y0 = _spineY[i];
    const r0 = Math.max(minR, _spineR[i]);
    const x1 = _spineX[i + 1];
    const y1 = _spineY[i + 1];
    const r1 = Math.max(minR, _spineR[i + 1]);
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = fastHypot(dx, dy);
    if (len < 0.01) continue;
    // Se un cerchio contiene già interamente l'altro, il quadrilatero è ridondante
    if (Math.abs(r1 - r0) >= len) continue;
    const nx = -dy / len;
    const ny = dx / len;
    // Ordine (+n0 -> -n0 -> -n1 -> +n1): avvolgimento positivo in Y-down, identico a arc(..., false)
    targetCtx.moveTo(x0 + nx * r0, y0 + ny * r0);
    targetCtx.lineTo(x0 - nx * r0, y0 - ny * r0);
    targetCtx.lineTo(x1 - nx * r1, y1 - ny * r1);
    targetCtx.lineTo(x1 + nx * r1, y1 + ny * r1);
    targetCtx.closePath();
  }
  targetCtx.fill();
}

export function buildQuadCircleInkRibbonGeometry(renderPts, widths, smoothness, platform, minRenderWidth = 0.22, capsOverride = null, opts = null) {
  const prep = _populateContinuousSpineBuffers(renderPts, widths, smoothness, platform, minRenderWidth, capsOverride, opts);
  if (!prep) return { circles: [], quads: [] };

  const minR = Math.max(0.10, minRenderWidth * 0.5);
  const m = _spineLen;
  if (m < 2) {
    const cx = m > 0 ? _spineX[0] : prep.fallbackX;
    const cy = m > 0 ? _spineY[0] : prep.fallbackY;
    const cr = Math.max(m > 0 ? _spineR[0] : prep.fallbackR, Math.max(minR, 0.45));
    return { circles: [{ x: cx, y: cy, r: cr }], quads: [] };
  }

  const circles = new Array(m);
  for (let i = 0; i < m; i++) {
    circles[i] = { x: _spineX[i], y: _spineY[i], r: Math.max(minR, _spineR[i]) };
  }
  const quads = [];
  for (let i = 0; i < m - 1; i++) {
    const c0 = circles[i];
    const c1 = circles[i + 1];
    const dx = c1.x - c0.x;
    const dy = c1.y - c0.y;
    const len = fastHypot(dx, dy);
    if (len < 0.01 || Math.abs(c1.r - c0.r) >= len) continue;
    const nx = -dy / len;
    const ny = dx / len;
    quads.push([
      { x: c0.x + nx * c0.r, y: c0.y + ny * c0.r },
      { x: c0.x - nx * c0.r, y: c0.y - ny * c0.r },
      { x: c1.x - nx * c1.r, y: c1.y - ny * c1.r },
      { x: c1.x + nx * c1.r, y: c1.y + ny * c1.r }
    ]);
  }
  return { circles, quads };
}

export function fillQuadCircleInkRibbon(targetCtx, renderPts, widths, smoothness, platform, minRenderWidth = 0.22, capsOverride = null, opts = null) {
  const prep = _populateContinuousSpineBuffers(renderPts, widths, smoothness, platform, minRenderWidth, capsOverride, opts);
  if (!prep) return;
  const m = _spineLen;
  if (m < 2) {
    const cx = m > 0 ? _spineX[0] : prep.fallbackX;
    const cy = m > 0 ? _spineY[0] : prep.fallbackY;
    const cr = Math.max(m > 0 ? _spineR[0] : prep.fallbackR, 0.45);
    targetCtx.beginPath();
    targetCtx.moveTo(cx + cr, cy);
    targetCtx.arc(cx, cy, cr, 0, Math.PI * 2, false);
    targetCtx.fill();
    return;
  }
  _fillSpineWithQuadsAndCircles(targetCtx, m, minRenderWidth);
}

function _populateBatchSpineBuffers(pts, firstSegEnd, n, widthSource, minRenderWidth = 0.22, opts = null) {
  if (!pts || firstSegEnd >= n) return null;
  const startIdx = Math.max(firstSegEnd - 1, 0);
  const minR = Math.max(0.10, minRenderWidth * 0.5);
  const isFn = typeof widthSource === 'function';
  _spineLen = 0;

  const platform = (opts && opts.platform) || 'desktop';
  const cs = (opts && Number.isFinite(opts.captureScale) && opts.captureScale > 0) ? opts.captureScale : 1.0;
  const relPhys = resolveRelativePhysicalDensity(
    platform,
    opts && opts.physicalDensityRatio != null ? opts.physicalDensityRatio : null
  );
  const disableVisualFilters = Boolean(opts && opts.disableVisualFilters);
  const isLinearMode = disableVisualFilters ||
    (opts && (opts.enableSplineCurves === false || opts.curveInterpolation === 'linear'));
  const spineMinDist = disableVisualFilters ? 0 : (0.40 * relPhys / (cs > 1.0 ? cs : 1.0));
  const spineMinDistSq = spineMinDist * spineMinDist;
  const batchCaps = (opts && opts.caps) || getPenCapabilities();
  const smoothness = (opts && Number.isFinite(opts.smoothness)) ? opts.smoothness : 0;
  let bufferedTip = null;
  const useSpline = !isLinearMode && !(opts && opts.disableZeroSparseCurve);

  if (useSpline) {
    const wStart = isFn ? widthSource(startIdx) : widthSource[startIdx];
    if (startIdx > 0 && startIdx + 1 < n && opts && opts.curveInterpolation === 'bspline') {
      const sp0 = pts[startIdx >= 1 ? startIdx - 1 : 0];
      const sp1 = pts[startIdx];
      const sp2 = pts[startIdx + 1];
      const sp3 = pts[Math.min(startIdx + 2, pts.length - 1)];
      const sLen0 = fastHypot(sp2.x - sp1.x, sp2.y - sp1.y);
      const sOpts0 = (opts && opts.platform ? opts : { ...(opts || {}), platform });
      prepareSegmentCurve(_ribbonSegCurve, sp0, sp1, sp2, sp3, sLen0, smoothness, sOpts0);
      evalSegmentCurveInto(_ribbonPtB, sp1, sp2, _ribbonSegCurve, 0);
      _pushSpineNode(_ribbonPtB.x, _ribbonPtB.y, Math.max(minR, wStart * 0.5), spineMinDistSq);
    } else {
      _pushSpineNode(pts[startIdx].x, pts[startIdx].y, Math.max(minR, wStart * 0.5), spineMinDistSq);
    }
    for (let i = startIdx + 1; i < n; i++) {
      const p0 = pts[i >= 2 ? i - 2 : 0];
      const p1 = pts[i - 1];
      const p2 = pts[i];
      // n limits painting, not the available control points. Use an already
      // buffered neighbour without drawing it or waiting for the next event.
      const p3 = pts[Math.min(i + 1, pts.length - 1)];
      const w1 = isFn ? widthSource(i - 1) : widthSource[i - 1];
      const w2 = isFn ? widthSource(i) : widthSource[i];
      const segLen = fastHypot(p2.x - p1.x, p2.y - p1.y);
      const steps = computePlatformSegmentSteps(segLen, smoothness, platform, batchCaps, opts);
      if (steps === 1) {
        _pushSpineNode(p2.x, p2.y, Math.max(minR, w2 * 0.5), spineMinDistSq);
        continue;
      }
      const segOpts = (opts && opts.platform ? opts : { ...(opts || {}), platform });
      prepareSegmentCurve(_ribbonSegCurve, p0, p1, p2, p3, segLen, smoothness, segOpts);
      for (let s = 0; s < steps; s++) {
        const t1 = (s + 1) / steps;
        const wb = w1 + (w2 - w1) * t1;
        evalSegmentCurveInto(_ribbonPtB, p1, p2, _ribbonSegCurve, t1);
        _pushSpineNode(_ribbonPtB.x, _ribbonPtB.y, Math.max(minR, wb * 0.5), spineMinDistSq);
      }
      if (i === n - 1 && n < pts.length && _ribbonSegCurve.isBSpline) bufferedTip = _ribbonPtB;
    }
  } else {
    for (let i = startIdx; i < n; i++) {
      const wVal = isFn ? widthSource(i) : widthSource[i];
      _pushSpineNode(pts[i].x, pts[i].y, Math.max(minR, wVal * 0.5), spineMinDistSq);
    }
  }

  const lastP = bufferedTip || pts[n - 1];
  const lastW = isFn ? widthSource(n - 1) : widthSource[n - 1];
  const lastR = Math.max(minR, lastW * 0.5);
  finishBatchTip(lastP, lastR, disableVisualFilters, spineMinDist, opts?.tipOut);

  return { m: _spineLen, x: _spineX, y: _spineY, r: _spineR, lastP, lastR };
}

export function populateInkRibbonSpine(renderPts, widths, smoothness, platform, minRenderWidth = 0.22, capsOverride = null, opts = null) {
  const prep = _populateContinuousSpineBuffers(renderPts, widths, smoothness, platform, minRenderWidth, capsOverride, opts);
  if (!prep) return null;
  return {
    m: _spineLen,
    x: _spineX,
    y: _spineY,
    r: _spineR,
    fallbackX: prep.fallbackX,
    fallbackY: prep.fallbackY,
    fallbackR: prep.fallbackR
  };
}

export function populateInkRibbonBatchSpine(pts, firstSegEnd, n, widthSource, minRenderWidth = 0.22, opts = null) {
  return _populateBatchSpineBuffers(pts, firstSegEnd, n, widthSource, minRenderWidth, opts);
}

export function fillQuadCircleBatchRibbon(targetCtx, pts, firstSegEnd, n, widthSource, minRenderWidth = 0.22, opts = null) {
  if (!targetCtx) return;
  const spine = _populateBatchSpineBuffers(pts, firstSegEnd, n, widthSource, minRenderWidth, opts);
  if (!spine || spine.m === 0) return;
  if (spine.m === 1) {
    if (fastHypot(spine.lastP.x - spine.x[0], spine.lastP.y - spine.y[0]) >= 0.02) {
      const cr = Math.max(spine.lastR, 0.25);
      targetCtx.beginPath();
      targetCtx.moveTo(spine.lastP.x + cr, spine.lastP.y);
      targetCtx.arc(spine.lastP.x, spine.lastP.y, cr, 0, Math.PI * 2, false);
      targetCtx.fill();
    }
    return;
  }
  _fillSpineWithQuadsAndCircles(targetCtx, spine.m, minRenderWidth);
}

/**
 * Disegna una passata a spessore costante lungo `pts[startIdx .. endIdx]`
 * con terminazioni arrotondate selettive (`roundStart`, `roundEnd`).
 */
export function fillConstantWidthRibbonPass(targetCtx, pts, startIdx, endIdx, radius, roundStart = true, roundEnd = true) {
  if (!targetCtx || !pts || endIdx <= startIdx) return;
  const r = Math.max(0.25, radius);

  if (roundStart && roundEnd) {
    targetCtx.save();
    targetCtx.lineCap = 'round';
    targetCtx.lineJoin = 'round';
    targetCtx.lineWidth = r * 2;
    targetCtx.beginPath();
    targetCtx.moveTo(pts[startIdx].x, pts[startIdx].y);
    for (let i = startIdx + 1; i <= endIdx; i++) {
      targetCtx.lineTo(pts[i].x, pts[i].y);
    }
    targetCtx.stroke();
    targetCtx.restore();
    return;
  }

  _spineLen = 0;
  const minDistSq = 0.04;
  for (let i = startIdx; i < endIdx; i++) {
    _pushSpineNode(pts[i].x, pts[i].y, r, i === startIdx ? 0 : minDistSq);
  }
  const lastP = pts[endIdx];
  if (_spineLen >= 2 && fastHypot(lastP.x - _spineX[_spineLen - 1], lastP.y - _spineY[_spineLen - 1]) < 0.2) {
    _spineX[_spineLen - 1] = lastP.x;
    _spineY[_spineLen - 1] = lastP.y;
    _spineR[_spineLen - 1] = r;
  } else {
    _pushSpineNode(lastP.x, lastP.y, r, 0);
  }

  const m = _spineLen;
  if (m < 2) {
    if (m === 1 && (roundStart || roundEnd)) {
      targetCtx.beginPath();
      targetCtx.arc(_spineX[0], _spineY[0], r, 0, Math.PI * 2);
      targetCtx.fill();
    }
    return;
  }

  const res = _buildOutlineFromSpine(m, 3.5);
  if (!res || res.isDot || res.leftLen < 1 || res.rightLen < 1) return;

  targetCtx.beginPath();
  targetCtx.moveTo(_leftX[0], _leftY[0]);
  for (let i = 1; i < res.leftLen; i++) {
    targetCtx.lineTo(_leftX[i], _leftY[i]);
  }
  if (roundEnd) {
    const nLx = -res.endTy;
    const nLy = res.endTx;
    for (let k = 0; k < CAP_STEPS - 1; k++) {
      const ca = CAP_COS[k];
      const sa = CAP_SIN[k];
      targetCtx.lineTo(
        res.endX + (nLx * ca + res.endTx * sa) * res.endR,
        res.endY + (nLy * ca + res.endTy * sa) * res.endR
      );
    }
  }
  for (let i = res.rightLen - 1; i >= 0; i--) {
    targetCtx.lineTo(_rightX[i], _rightY[i]);
  }
  if (roundStart) {
    const n0x = -res.startTy;
    const n0y = res.startTx;
    for (let k = 0; k < CAP_STEPS - 1; k++) {
      const ca = CAP_COS[k];
      const sa = CAP_SIN[k];
      targetCtx.lineTo(
        res.startX + (-n0x * ca - res.startTx * sa) * res.startR,
        res.startY + (-n0y * ca - res.startTy * sa) * res.startR
      );
    }
  }
  targetCtx.closePath();
  targetCtx.fill();
}

