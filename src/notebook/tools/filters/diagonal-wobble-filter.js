/**
 * @module notebook/tools/filters/diagonal-wobble-filter
 *
 * Filtro ibrido indipendente anti-ondulazione diagonale (Surface / MPP / N-trig):
 *   - Completamente disaccoppiato dallo slider di stabilizzazione live (One Euro)
 *     e dalla spunta di ottimizzazione rendering tratti precedenti.
 *   - Rileva i tratti penna desktop in movimento diagonale lento/medio
 *     (`diagRatio > 0.25`, `~4..240 px/s`) proteggendo gli spigoli netti.
 *   - Stage 3 Live (`createDiagonalWobbleLiveFilter`):
 *     smorzamento anisotropo puramente PERPENDICOLARE alla corda locale
 *     (zero ritardo longitudinale lungo la traiettoria della punta).
 *   - Pre-pass Post-Tratto (`applyDiagonalWobblePostFilter`):
 *     proiezione gaussiana spazio-temporale a fase zero lungo la normale locale,
 *     eseguita PRIMA della classificazione e del fitting Bézier/Chebyshev dello Stage 4.
 */

import { clamp, clamp01, fastHypot } from '../../../shared/core/helpers.js';
import { getDeviceProfile, resolveRelativePhysicalDensity } from '../../platform/profiles/index.js';

export const DEFAULT_DIAGONAL_WOBBLE_STRENGTH = 65;

export function normalizeDiagonalWobbleStrength(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_DIAGONAL_WOBBLE_STRENGTH;
  }
  return clamp(Math.round(value), 0, 100);
}

/**
 * Crea un filtro live Stage 3 puramente perpendicolare alla direzione diagonale locale.
 * Restituisce { filterPoint(rawPoint, opts), reset(initialPoint) }.
 */
export function createDiagonalWobbleLiveFilter(initialPoint = null, {
  platform = 'desktop',
  physicalDensityRatio = null,
  strength = DEFAULT_DIAGONAL_WOBBLE_STRENGTH
} = {}) {
  const defaultProfile = getDeviceProfile(platform);
  const defaultPlat = defaultProfile.family;
  const defaultStrength = normalizeDiagonalWobbleStrength(strength);
  let cachedPlatInput = defaultPlat;
  let cachedPlatFamily = defaultPlat;
  let cachedDensityInput = physicalDensityRatio;
  let cachedRelPhys = resolveRelativePhysicalDensity(defaultPlat, physicalDensityRatio);

  const RING_CAP = 20;
  const ringRawX = new Float64Array(RING_CAP);
  const ringRawY = new Float64Array(RING_CAP);
  const ringFiltX = new Float64Array(RING_CAP);
  const ringFiltY = new Float64Array(RING_CAP);
  const ringArc = new Float64Array(RING_CAP);
  let ringHead = 0;
  let ringLen = 0;

  let cumArc = 0;
  let lastInX = initialPoint ? initialPoint.x : 0;
  let lastInY = initialPoint ? initialPoint.y : 0;
  let lastTs = (initialPoint && Number.isFinite(initialPoint.timeStamp) && initialPoint.timeStamp > 0)
    ? initialPoint.timeStamp
    : 0;
  let edx = 0;
  let edy = 0;
  let moveCount = 0;
  let emaPerpBias = 0;

  const _scratchOut = {
    x: lastInX,
    y: lastInY,
    shiftX: 0,
    shiftY: 0,
    applied: false
  };

  function _pushRing(rawX, rawY, filtX, filtY, arc) {
    if (ringLen === 0) {
      ringHead = 0;
      ringLen = 1;
      ringRawX[0] = rawX;
      ringRawY[0] = rawY;
      ringFiltX[0] = filtX;
      ringFiltY[0] = filtY;
      ringArc[0] = arc;
      return;
    }
    ringHead = (ringHead + 1) % RING_CAP;
    ringRawX[ringHead] = rawX;
    ringRawY[ringHead] = rawY;
    ringFiltX[ringHead] = filtX;
    ringFiltY[ringHead] = filtY;
    ringArc[ringHead] = arc;
    if (ringLen < RING_CAP) ringLen++;
  }

  function reset(pt = null) {
    ringHead = 0;
    ringLen = 0;
    cumArc = 0;
    edx = 0;
    edy = 0;
    moveCount = 0;
    emaPerpBias = 0;
    if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
      lastInX = pt.x;
      lastInY = pt.y;
      lastTs = (Number.isFinite(pt.timeStamp) && pt.timeStamp > 0) ? pt.timeStamp : 0;
      _pushRing(pt.x, pt.y, pt.x, pt.y, 0);
    } else {
      lastInX = 0;
      lastInY = 0;
      lastTs = 0;
    }
  }

  if (initialPoint && Number.isFinite(initialPoint.x) && Number.isFinite(initialPoint.y)) {
    _pushRing(initialPoint.x, initialPoint.y, initialPoint.x, initialPoint.y, 0);
  }

  return {
    reset,

    filterPoint(point, {
      enabled = true,
      strength: strengthOverride = undefined,
      platform: platOverride = undefined,
      pointerType = undefined,
      scale = 1.0,
      decoupleZoom = true,
      dtMs = 16.67,
      physicalDensityRatio: densityOverride = undefined,
      out = null
    } = {}) {
      const target = out || _scratchOut;
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
        target.x = lastInX;
        target.y = lastInY;
        target.shiftX = 0;
        target.shiftY = 0;
        target.applied = false;
        return target;
      }

      const px = point.x;
      const py = point.y;
      let effPlat = defaultPlat;
      if (platOverride !== undefined && platOverride !== cachedPlatInput) {
        cachedPlatInput = platOverride;
        cachedPlatFamily = getDeviceProfile(platOverride).family;
        effPlat = cachedPlatFamily;
        cachedRelPhys = resolveRelativePhysicalDensity(effPlat, cachedDensityInput);
      } else if (platOverride !== undefined) {
        effPlat = cachedPlatFamily;
      }
      const effStrength = strengthOverride !== undefined
        ? (strengthOverride === defaultStrength ? defaultStrength : normalizeDiagonalWobbleStrength(strengthOverride))
        : defaultStrength;
      const effPointerType = pointerType || point.pointerType || 'pen';

      target.x = px;
      target.y = py;
      target.shiftX = 0;
      target.shiftY = 0;
      target.applied = false;

      if (
        enabled === false ||
        effStrength <= 0 ||
        effPlat !== 'desktop' ||
        effPointerType !== 'pen'
      ) {
        emaPerpBias *= 0.5;
        return target;
      }

      const effDensity = densityOverride !== undefined ? densityOverride : physicalDensityRatio;
      if (effDensity !== cachedDensityInput) {
        cachedDensityInput = effDensity;
        cachedRelPhys = resolveRelativePhysicalDensity(effPlat, effDensity);
      }
      const relPhys = cachedRelPhys;
      const geomScale = decoupleZoom !== false ? clamp(scale || 1.0, 0.25, 4.5) : 1.0;

      if (ringLen === 0) {
        reset(point);
        return target;
      }

      const stepDx = px - lastInX;
      const stepDy = py - lastInY;
      const stepDist = fastHypot(stepDx, stepDy);
      cumArc += stepDist;
      lastInX = px;
      lastInY = py;
      _pushRing(px, py, px, py, cumArc);
      moveCount++;

      let effDtMs = Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 16.67;
      const ts = Number.isFinite(point.timeStamp) && point.timeStamp > 0 ? point.timeStamp : 0;
      if (ts > 0 && lastTs > 0 && ts > lastTs) {
        effDtMs = clamp(ts - lastTs, 2, 120);
      }
      if (ts > 0) lastTs = ts;

      const dtSec = Math.max(0.002, effDtMs * 0.001);
      const vx = (stepDx * geomScale) / dtSec;
      const vy = (stepDy * geomScale) / dtSec;
      if (moveCount === 1) {
        edx = vx;
        edy = vy;
      } else {
        const alphaV = 1 - Math.exp(-dtSec * 2 * Math.PI * 7.5);
        edx += (vx - edx) * alphaV;
        edy += (vy - edy) * alphaV;
      }

      if (ringLen < 3) {
        emaPerpBias *= 0.5;
        return target;
      }

      const speedPhys = fastHypot(edx, edy) / (relPhys || 1.0);
      if (speedPhys < 4.0 || speedPhys >= 240.0) {
        emaPerpBias *= 0.65;
        return target;
      }

      const s01 = effStrength / 100;
      const targetSpanPage = ((5.5 + 3.5 * s01) * relPhys) / geomScale;
      const halfSpanPage = targetSpanPage * 0.5;

      const prevSlot = (ringHead - 1 + RING_CAP) % RING_CAP;
      let farSlot = (ringHead - (ringLen - 1) + RING_CAP) % RING_CAP;
      let midSlot = prevSlot;
      let foundMid = false;
      for (let off = 1; off < ringLen; off++) {
        const slot = (ringHead - off + RING_CAP) % RING_CAP;
        const arcBack = cumArc - ringArc[slot];
        if (!foundMid && arcBack >= halfSpanPage) {
          midSlot = slot;
          foundMid = true;
        }
        if (arcBack >= targetSpanPage) {
          farSlot = slot;
          break;
        }
      }

      // Usa la corda stabilizzata [farSlot -> prevSlot] così l'oscillazione del campione corrente
      // non ruota il riferimento normale su cui stiamo misurando l'errore perpendicolare.
      const cdx = ringFiltX[prevSlot] - ringFiltX[farSlot];
      const cdy = ringFiltY[prevSlot] - ringFiltY[farSlot];
      const cLenSq = cdx * cdx + cdy * cdy;
      const minSpanPage = (1.8 * relPhys) / geomScale;
      if (cLenSq <= minSpanPage * minSpanPage) {
        return target;
      }

      const diagRatio = (2 * Math.abs(cdx * cdy)) / cLenSq;
      if (diagRatio <= 0.25) {
        emaPerpBias *= 0.65;
        return target;
      }

      let cornerFactor = 1.0;
      const leg1X = ringRawX[midSlot] - ringRawX[farSlot];
      const leg1Y = ringRawY[midSlot] - ringRawY[farSlot];
      const leg2X = px - ringRawX[midSlot];
      const leg2Y = py - ringRawY[midSlot];
      const len1 = fastHypot(leg1X, leg1Y);
      const len2 = fastHypot(leg2X, leg2Y);
      const minLegPage = (2.2 * relPhys) / geomScale;
      if (Math.min(len1, len2) > minLegPage) {
        const cosAng = (leg1X * leg2X + leg1Y * leg2Y) / (len1 * len2);
        if (cosAng < 0.45) {
          cornerFactor = clamp01((cosAng - 0.15) / 0.30);
        }
      }
      if (cornerFactor <= 0.02) {
        emaPerpBias *= 0.4;
        return target;
      }

      const cLen = Math.sqrt(cLenSq);
      const tx = cdx / cLen;
      const ty = cdy / cLen;
      const nx = -ty;
      const ny = tx;

      // Media della finestra già stabilizzata [farSlot..prevSlot] per tracciare la retta media
      // senza ritardo longitudinale lungo la tangente (tx, ty).
      let sumX = 0;
      let sumY = 0;
      let winCount = 0;
      for (let off = 1; off < ringLen; off++) {
        const slot = (ringHead - off + RING_CAP) % RING_CAP;
        sumX += ringFiltX[slot];
        sumY += ringFiltY[slot];
        winCount++;
        if (slot === farSlot) break;
      }
      if (winCount < 2) return target;

      const meanX = sumX / winCount;
      const meanY = sumY / winCount;
      const signedPerpErr = (px - meanX) * nx + (py - meanY) * ny;

      const alphaBias = 1 - Math.exp(-dtSec * 2 * Math.PI * 2.2);
      emaPerpBias += (signedPerpErr - emaPerpBias) * alphaBias;
      const highFreqPerp = signedPerpErr - emaPerpBias * 0.72;

      const diagWeight = Math.pow((diagRatio - 0.25) / 0.75, 1.05);
      const slowBand = clamp01(1 - Math.max(0, speedPhys - 95) / 145);
      const dampBlend = clamp01((0.36 + 0.56 * s01) * diagWeight * slowBand * cornerFactor);
      if (dampBlend <= 1e-4) return target;

      const rawShiftN = -highFreqPerp * dampBlend;
      const maxShiftPage = ((0.40 + 1.45 * s01) * relPhys) / geomScale;
      const clampedShiftN = clamp(rawShiftN, -maxShiftPage, maxShiftPage);
      if (Math.abs(clampedShiftN) <= 1e-4) return target;

      const shiftX = nx * clampedShiftN;
      const shiftY = ny * clampedShiftN;
      const outX = px + shiftX;
      const outY = py + shiftY;
      ringFiltX[ringHead] = outX;
      ringFiltY[ringHead] = outY;

      target.x = outX;
      target.y = outY;
      target.shiftX = shiftX;
      target.shiftY = shiftY;
      target.applied = true;
      return target;
    }
  };
}

const BASE_DIAG_CAP = 2048;
const MAX_RETAINED_DIAG_CAP = 8192;
let _diagArcCap = BASE_DIAG_CAP;
let _diagArc = new Float64Array(_diagArcCap);
let _diagTime = new Float64Array(_diagArcCap);
let _diagCell = new Float64Array(_diagArcCap);

function _ensureDiagBuf(minCap) {
  if (minCap <= _diagArcCap) return;
  let nextCap = _diagArcCap;
  while (nextCap < minCap) nextCap *= 2;
  _diagArc = new Float64Array(nextCap);
  _diagTime = new Float64Array(nextCap);
  _diagCell = new Float64Array(nextCap);
  _diagArcCap = nextCap;
}

function _trimDiagBufIfOversized() {
  if (_diagArcCap > MAX_RETAINED_DIAG_CAP) {
    releaseDiagonalWobbleScratch();
  }
}

export function releaseDiagonalWobbleScratch() {
  if (_diagArcCap === BASE_DIAG_CAP) return;
  _diagArcCap = BASE_DIAG_CAP;
  _diagArc = new Float64Array(BASE_DIAG_CAP);
  _diagTime = new Float64Array(BASE_DIAG_CAP);
  _diagCell = new Float64Array(BASE_DIAG_CAP);
}

/**
 * Rileva rapidamente (O(n)) se il tratto contiene segmenti diagonali lenti/medi
 * su stilo desktop (MPP / Surface) idonei al pre-pass di pulizia diagonali.
 */
export function hasSlowDesktopPenDiagonal(pts, platform = null, opts = null) {
  if (!Array.isArray(pts) || pts.length < 5) return false;
  const profile = platform ? getDeviceProfile(platform) : null;
  const platFamily = profile ? profile.family : 'desktop';
  if (platFamily !== 'desktop') return false;
  if (opts && opts.enableDiagonalWobbleFilter === false) return false;
  const strength = normalizeDiagonalWobbleStrength(opts?.diagonalWobbleStrength);
  if (strength <= 0) return false;
  if (pts[0]?.pointerType !== 'pen') return false;

  const relPhys = resolveRelativePhysicalDensity(platFamily, opts?.physicalDensityRatio ?? null);
  const cs = clamp(opts?.captureScale || 1.0, 0.35, 4.5);
  const invCs = 1 / cs;
  const n = pts.length;
  _ensureDiagBuf(n);
  try {
    _diagArc[0] = 0;
    for (let i = 1; i < n; i++) {
      _diagArc[i] = _diagArc[i - 1] + fastHypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }

    const cornerSpan = 8.0 * relPhys * invCs;
    const minCornerLeg = 4.5 * relPhys * invCs;
    const minDiagSpan = 3.5 * relPhys * invCs;
    const minDiagSpanSq = minDiagSpan * minDiagSpan;

    for (let i = 1; i < n - 1; i++) {
      const curr = pts[i];
      if (curr.pointerType != null && curr.pointerType !== 'pen') continue;

      let backIdx = i - 1;
      while (backIdx > 0 && (_diagArc[i] - _diagArc[backIdx]) < cornerSpan) backIdx--;
      let fwdIdx = i + 1;
      while (fwdIdx < n - 1 && (_diagArc[fwdIdx] - _diagArc[i]) < cornerSpan) fwdIdx++;

      const vx1 = curr.x - pts[backIdx].x;
      const vy1 = curr.y - pts[backIdx].y;
      const vx2 = pts[fwdIdx].x - curr.x;
      const vy2 = pts[fwdIdx].y - curr.y;
      const len1 = fastHypot(vx1, vy1);
      const len2 = fastHypot(vx2, vy2);
      if (Math.min(len1, len2) > minCornerLeg) {
        const cosAng = (vx1 * vx2 + vy1 * vy2) / (len1 * len2);
        if (cosAng < 0.38) continue;
      }

      const cdx = pts[fwdIdx].x - pts[backIdx].x;
      const cdy = pts[fwdIdx].y - pts[backIdx].y;
      const cLenSq = cdx * cdx + cdy * cdy;
      if (cLenSq <= minDiagSpanSq) continue;
      const diagRatio = (2 * Math.abs(cdx * cdy)) / cLenSq;
      if (diagRatio <= 0.25) continue;

      let chordSpeedPhysPxS = 60;
      const t0 = pts[backIdx].timeStamp;
      const t1 = pts[fwdIdx].timeStamp;
      if (Number.isFinite(t0) && t0 > 0 && Number.isFinite(t1) && t1 > t0) {
        chordSpeedPhysPxS = ((Math.sqrt(cLenSq) * cs) / ((t1 - t0) * 0.001)) / relPhys;
      } else if (Number.isFinite(curr.speed) && curr.speed > 0) {
        chordSpeedPhysPxS = (curr.speed * cs * 60) / relPhys;
      }
      if (chordSpeedPhysPxS < 210) return true;
    }

    return false;
  } finally {
    _trimDiagBufIfOversized();
  }
}

/**
 * Passata post-scrittura a fase zero puramente PERPENDICOLARE alla corda diagonale locale.
 * Da eseguire prima del classificatore e del fitting Bézier/Chebyshev dello Stage 4.
 */
export function applyDiagonalWobblePostFilter(pts, platform = null, opts = null) {
  if (!Array.isArray(pts) || pts.length < 5) return pts;
  const profile = platform ? getDeviceProfile(platform) : null;
  const platFamily = profile ? profile.family : 'desktop';
  if (platFamily !== 'desktop' || (opts && opts.enableDiagonalWobbleFilter === false)) return pts;
  const strength = normalizeDiagonalWobbleStrength(opts?.diagonalWobbleStrength);
  if (strength <= 0) return pts;
  if (pts[0]?.pointerType !== 'pen') return pts;

  const s01 = strength / 100;
  const relPhys = resolveRelativePhysicalDensity(platFamily, opts?.physicalDensityRatio ?? null);
  const cs = clamp(opts?.captureScale || 1.0, 0.35, 4.5);
  const invCs = 1 / cs;
  const n = pts.length;
  _ensureDiagBuf(n);
  try {
    _diagArc[0] = 0;
    for (let i = 1; i < n; i++) {
      _diagArc[i] = _diagArc[i - 1] + fastHypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }

    let hasTimestamps = true;
    let prevTs = Number.isFinite(pts[0].timeStamp) && pts[0].timeStamp > 0 ? pts[0].timeStamp : 0;
    if (prevTs <= 0) {
      hasTimestamps = false;
    } else {
      _diagTime[0] = 0;
      for (let i = 1; i < n; i++) {
        const ts = pts[i].timeStamp;
        if (!Number.isFinite(ts) || ts <= prevTs) {
          hasTimestamps = false;
          break;
        }
        _diagTime[i] = _diagTime[i - 1] + (ts - prevTs);
        prevTs = ts;
      }
    }

    const baseSigmaArc = Math.max(0.9 * invCs, (1.4 + 2.4 * s01) * relPhys * invCs);
    const baseSigmaTime = 18.0 + 18.0 * s01;
    if (hasTimestamps) {
      const d0 = fastHypot((_diagArc[1] - _diagArc[0]) / baseSigmaArc, (_diagTime[1] - _diagTime[0]) / baseSigmaTime);
      _diagCell[0] = Math.max(0.15, 0.5 * d0);
      const dN = fastHypot((_diagArc[n - 1] - _diagArc[n - 2]) / baseSigmaArc, (_diagTime[n - 1] - _diagTime[n - 2]) / baseSigmaTime);
      _diagCell[n - 1] = Math.max(0.15, 0.5 * dN);
      for (let i = 1; i < n - 1; i++) {
        const uL = fastHypot((_diagArc[i] - _diagArc[i - 1]) / baseSigmaArc, (_diagTime[i] - _diagTime[i - 1]) / baseSigmaTime);
        const uR = fastHypot((_diagArc[i + 1] - _diagArc[i]) / baseSigmaArc, (_diagTime[i + 1] - _diagTime[i]) / baseSigmaTime);
        _diagCell[i] = Math.max(0.15, 0.5 * (uL + uR));
      }
    } else {
      _diagCell[0] = Math.max(0.25 * invCs, 0.5 * (_diagArc[1] - _diagArc[0]));
      _diagCell[n - 1] = Math.max(0.25 * invCs, 0.5 * (_diagArc[n - 1] - _diagArc[n - 2]));
      for (let i = 1; i < n - 1; i++) {
        _diagCell[i] = Math.max(0.25 * invCs, 0.5 * (_diagArc[i + 1] - _diagArc[i - 1]));
      }
    }

    const cornerSpan = (7.5 + 2.5 * s01) * relPhys * invCs;
    const minCornerLeg = 4.5 * relPhys * invCs;
    const cornerScaleDenom = 4.5 * relPhys * invCs;
    const minDiagSpan = 3.5 * relPhys * invCs;
    const minDiagSpanSq = minDiagSpan * minDiagSpan;

    const out = new Array(n);
    out[0] = pts[0];
    out[n - 1] = pts[n - 1];
    let anyChanged = false;

    for (let i = 1; i < n - 1; i++) {
      const curr = pts[i];
      if (curr.pointerType != null && curr.pointerType !== 'pen') {
        out[i] = curr;
        continue;
      }

      const arcI = _diagArc[i];
      const timeI = hasTimestamps ? _diagTime[i] : 0;

      let backIdx = i - 1;
      while (backIdx > 0 && (arcI - _diagArc[backIdx]) < cornerSpan) backIdx--;
      let fwdIdx = i + 1;
      while (fwdIdx < n - 1 && (_diagArc[fwdIdx] - arcI) < cornerSpan) fwdIdx++;

      let cornerScale = 0;
      const vx1 = curr.x - pts[backIdx].x;
      const vy1 = curr.y - pts[backIdx].y;
      const vx2 = pts[fwdIdx].x - curr.x;
      const vy2 = pts[fwdIdx].y - curr.y;
      const len1 = fastHypot(vx1, vy1);
      const len2 = fastHypot(vx2, vy2);
      const minLeg = Math.min(len1, len2);
      if (minLeg > minCornerLeg) {
        const cosAng = (vx1 * vx2 + vy1 * vy2) / (len1 * len2);
        if (cosAng < 0.42) {
          cornerScale = Math.min(1, (minLeg - minCornerLeg) / cornerScaleDenom);
        }
      }

      let diagBoost = 0;
      let cdx = 0;
      let cdy = 0;
      let cLenSq = 0;
      if (cornerScale < 0.35) {
        cdx = pts[fwdIdx].x - pts[backIdx].x;
        cdy = pts[fwdIdx].y - pts[backIdx].y;
        cLenSq = cdx * cdx + cdy * cdy;
        if (cLenSq > minDiagSpanSq) {
          const diagRatio = (2 * Math.abs(cdx * cdy)) / cLenSq;
          if (diagRatio > 0.25) {
            let chordSpeedPhysPxS = 60;
            if (hasTimestamps) {
              const chordDtMs = Math.max(1, _diagTime[fwdIdx] - _diagTime[backIdx]);
              chordSpeedPhysPxS = ((Math.sqrt(cLenSq) * cs) / (chordDtMs * 0.001)) / relPhys;
            } else if (Number.isFinite(curr.speed) && curr.speed > 0) {
              chordSpeedPhysPxS = (curr.speed * cs * 60) / relPhys;
            }
            if (chordSpeedPhysPxS < 210) {
              const diagWeight = Math.pow((diagRatio - 0.25) / 0.75, 1.05);
              const speedWeight = clamp01(1 - Math.max(0, chordSpeedPhysPxS - 75) / 135);
              const nonCorner = 1 - cornerScale / 0.35;
              diagBoost = diagWeight * speedWeight * nonCorner;
            }
          }
        }
      }

      if (diagBoost <= 1e-4) {
        out[i] = curr;
        continue;
      }

      const effSigmaArc = (1.3 + 3.4 * s01 * diagBoost) * relPhys * invCs;
      const effSigmaTime = 18.0 + 24.0 * s01 * diagBoost;
      const inv2S2 = 0.5 / (effSigmaArc * effSigmaArc);
      const inv2T2 = 0.5 / (effSigmaTime * effSigmaTime);
      const cutoffArc = effSigmaArc * 3.3;
      const cutoffTime = effSigmaTime * 3.3;

      const wCenter = _diagCell[i];
      let sumW = wCenter;
      let sumX = curr.x * wCenter;
      let sumY = curr.y * wCenter;

      for (let j = i - 1; j >= 0; j--) {
        const ds = arcI - _diagArc[j];
        if (ds > cutoffArc) break;
        const dt = hasTimestamps ? (timeI - _diagTime[j]) : 0;
        if (hasTimestamps && dt > cutoffTime) break;
        const w = Math.exp(-(ds * ds * inv2S2 + dt * dt * inv2T2)) * _diagCell[j];
        const pj = pts[j];
        sumW += w;
        sumX += pj.x * w;
        sumY += pj.y * w;
      }

      for (let j = i + 1; j < n; j++) {
        const ds = _diagArc[j] - arcI;
        if (ds > cutoffArc) break;
        const dt = hasTimestamps ? (_diagTime[j] - timeI) : 0;
        if (hasTimestamps && dt > cutoffTime) break;
        const w = Math.exp(-(ds * ds * inv2S2 + dt * dt * inv2T2)) * _diagCell[j];
        const pj = pts[j];
        sumW += w;
        sumX += pj.x * w;
        sumY += pj.y * w;
      }

      const cLen = Math.sqrt(cLenSq);
      const nx = -cdy / cLen;
      const ny = cdx / cLen;

      const gx = sumX / sumW;
      const gy = sumY / sumW;
      const rawPerpShift = (gx - curr.x) * nx + (gy - curr.y) * ny;
      const effBlend = Math.min(0.95, (0.45 + 0.50 * s01) * diagBoost);
      const effMaxShift = (0.45 + 1.45 * s01) * diagBoost * relPhys * invCs;
      const clampedPerp = clamp(rawPerpShift * effBlend, -effMaxShift, effMaxShift);

      if (Math.abs(clampedPerp) <= 1e-4) {
        out[i] = curr;
        continue;
      }

      anyChanged = true;
      const outPt = {
        x: curr.x + nx * clampedPerp,
        y: curr.y + ny * clampedPerp,
        pressure: curr.pressure,
        tiltX: curr.tiltX,
        tiltY: curr.tiltY,
        speed: curr.speed,
        pointerType: curr.pointerType,
        timeStamp: curr.timeStamp
      };
      if (Number.isFinite(curr.twist) && curr.twist !== 0) {
        outPt.twist = curr.twist;
      }
      out[i] = outPt;
    }

    return anyChanged ? out : pts;
  } finally {
    _trimDiagBufIfOversized();
  }
}
