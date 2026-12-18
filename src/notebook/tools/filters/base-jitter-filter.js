/**
 * @module notebook/tools/filters/base-jitter-filter
 *
 * STAGE 2.5 — Filtro base anti-jitter stile Google `ink-stroke-modeler` WobbleSmoother:
 *   - Si applica tra Stage 2/2.25 (`preprocess` + uniform resampling) e Stage 3 (`One Euro 2D`).
 *     Allo `0%` è completamente spento (bypass 1:1 puro).
 *   - Finestra temporale scorrevole continua (`timeout`) con media integrale pesata nel tempo
 *     e interpolazione lineare tra `speedFloor` (smoothing massimo) e `speedCeiling`
 *     (tracciato 100% grezzo sui gesti rapidi).
 *   - Proiezione tangente-normale a zero lag longitudinale alle velocità normali di scrittura,
 *     saturazione asintotica C-infinito in px fisici (`scale` + `physicalDensityRatio`),
 *     e protezione geometrica degli spigoli netti (`L`, `V`, `4`, `7`) con reset della finestra.
 */

import { clamp, clamp01 } from '../../../shared/core/helpers.js';
import { getDeviceProfile, resolveRelativePhysicalDensity } from '../../platform/profiles/index.js';

export const DEFAULT_BASE_JITTER_STRENGTH = 50;

export function normalizeBaseJitterStrength(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_BASE_JITTER_STRENGTH;
  }
  return clamp(Math.round(value), 0, 100);
}

export function resolveBaseJitterParams(strength = DEFAULT_BASE_JITTER_STRENGTH) {
  const s = normalizeBaseJitterStrength(strength);
  if (s <= 0) {
    return {
      strength: 0,
      active: false,
      timeoutMs: 0,
      speedFloorPxS: 0,
      speedLongCeilingPxS: 0,
      speedCeilingPxS: 0,
      maxShiftPx: 0
    };
  }
  const t = s / 100;
  const timeoutMs = 20.0 + 36.0 * Math.pow(t, 0.75);
  const speedFloorPxS = 35.0 + 45.0 * t;
  const speedLongCeilingPxS = 110.0 + 90.0 * t;
  const speedCeilingPxS = 320.0 + 180.0 * t;
  const maxShiftPx = t <= 0.5
    ? 0.25 + 0.40 * t
    : 0.45 + 0.60 * (t - 0.5);
  return {
    strength: s,
    active: true,
    timeoutMs,
    speedFloorPxS,
    speedLongCeilingPxS,
    speedCeilingPxS,
    maxShiftPx
  };
}

export function createBaseJitterFilter(initialPoint = null, {
  platform = 'desktop',
  dtMsHint = null,
  physicalDensityRatio = null,
  strength = DEFAULT_BASE_JITTER_STRENGTH
} = {}) {
  const defaultProfile = getDeviceProfile(platform);
  const defaultPlatform = defaultProfile.family;
  const defaultDensity = physicalDensityRatio;
  const defaultStrength = normalizeBaseJitterStrength(strength);

  // Ring per protezione geometrica degli spigoli netti
  const RING_CAP = 12;
  const ringX = new Float64Array(RING_CAP);
  const ringY = new Float64Array(RING_CAP);
  const ringArc = new Float64Array(RING_CAP);
  let ringHead = -1;
  let ringLen = 0;

  // Coda circolare preallocata per la finestra temporale scorrevole (WobbleSmoother)
  const WIN_CAP = 48;
  const winX = new Float64Array(WIN_CAP);
  const winY = new Float64Array(WIN_CAP);
  const winTs = new Float64Array(WIN_CAP);
  let winHead = 0; // indice più vecchio
  let winLen = 0;

  let hasInit = false;
  let cumArc = 0;
  let moveCount = 0;
  let lastRawX = 0;
  let lastRawY = 0;
  let lastRawTs = 0;
  let logicalTs = 0;
  let speedEmaPhys = 0;
  let observedDtMs = (Number.isFinite(dtMsHint) && dtMsHint >= 3 && dtMsHint <= 34)
    ? dtMsHint
    : (defaultProfile?.stabilizer?.defaultDtMs || 16.67);

  const _pushCornerRing = (x, y, arc) => {
    ringHead = (ringHead + 1) % RING_CAP;
    ringX[ringHead] = x;
    ringY[ringHead] = y;
    ringArc[ringHead] = arc;
    if (ringLen < RING_CAP) ringLen++;
  };

  const _resetWindow = (x, y, ts) => {
    winHead = 0;
    winLen = 1;
    winX[0] = x;
    winY[0] = y;
    winTs[0] = ts;
  };

  const _pushWindowSample = (x, y, ts) => {
    if (winLen < WIN_CAP) {
      const idx = (winHead + winLen) % WIN_CAP;
      winX[idx] = x;
      winY[idx] = y;
      winTs[idx] = ts;
      winLen++;
    } else {
      winX[winHead] = x;
      winY[winHead] = y;
      winTs[winHead] = ts;
      winHead = (winHead + 1) % WIN_CAP;
    }
  };

  const _copyOutput = (dst, src, x, y) => {
    const out = dst || {};
    out.x = x;
    out.y = y;
    out.pressure = src.pressure;
    out.tiltX = src.tiltX || 0;
    out.tiltY = src.tiltY || 0;
    out.pointerType = src.pointerType || 'pen';
    out.timeStamp = src.timeStamp || 0;
    out._pressureFallback = Boolean(src._pressureFallback);
    if (src._clusterCount != null) out._clusterCount = src._clusterCount;
    if (Number.isFinite(src.twist) && src.twist !== 0) out.twist = src.twist;
    return out;
  };

  if (initialPoint) {
    hasInit = true;
    cumArc = 0;
    moveCount = 0;
    lastRawX = initialPoint.x;
    lastRawY = initialPoint.y;
    lastRawTs = Number.isFinite(initialPoint.timeStamp) && initialPoint.timeStamp > 0
      ? initialPoint.timeStamp
      : 0;
    logicalTs = lastRawTs > 0 ? lastRawTs : 1000;
    _pushCornerRing(initialPoint.x, initialPoint.y, 0);
    _resetWindow(initialPoint.x, initialPoint.y, logicalTs);
  }

  return {
    filterSample(rawPoint, {
      scale = 1.0,
      decoupleZoom = true,
      enabled = true,
      strength: overrideStrength = undefined,
      platform: overridePlatform = null,
      physicalDensityRatio: overrideDensity = undefined,
      out = null
    } = {}) {
      if (!rawPoint) return null;
      if (enabled === false) {
        return out ? _copyOutput(out, rawPoint, rawPoint.x, rawPoint.y) : rawPoint;
      }

      const params = resolveBaseJitterParams(
        overrideStrength !== undefined ? overrideStrength : defaultStrength
      );
      const rawTs = Number.isFinite(rawPoint.timeStamp) ? rawPoint.timeStamp : 0;

      if (!hasInit) {
        hasInit = true;
        cumArc = 0;
        moveCount = 0;
        lastRawX = rawPoint.x;
        lastRawY = rawPoint.y;
        lastRawTs = rawTs > 0 ? rawTs : 0;
        logicalTs = lastRawTs > 0 ? lastRawTs : 1000;
        speedEmaPhys = 0;
        _pushCornerRing(rawPoint.x, rawPoint.y, 0);
        _resetWindow(rawPoint.x, rawPoint.y, logicalTs);
        return out ? _copyOutput(out, rawPoint, rawPoint.x, rawPoint.y) : rawPoint;
      }

      let rawDtMs;
      if (rawTs > 0 && lastRawTs > 0) {
        if (rawTs > lastRawTs) {
          rawDtMs = rawTs - lastRawTs;
          observedDtMs = observedDtMs * 0.7 + clamp(rawDtMs, 3, 33.34) * 0.3;
        } else {
          rawDtMs = clamp(observedDtMs * 0.5, 2.0, 8.33);
        }
      } else {
        rawDtMs = observedDtMs;
      }
      if (rawTs > 0) lastRawTs = rawTs;
      const stepDtMs = Math.max(0.5, rawDtMs);
      logicalTs += stepDtMs;

      const prevRawX = lastRawX;
      const prevRawY = lastRawY;
      const dx = rawPoint.x - prevRawX;
      const dy = rawPoint.y - prevRawY;
      const stepDist = Math.hypot(dx, dy);
      cumArc += stepDist;
      lastRawX = rawPoint.x;
      lastRawY = rawPoint.y;
      _pushCornerRing(rawPoint.x, rawPoint.y, cumArc);

      if (!params.active) {
        _resetWindow(rawPoint.x, rawPoint.y, logicalTs);
        return out ? _copyOutput(out, rawPoint, rawPoint.x, rawPoint.y) : rawPoint;
      }

      const effPlat = overridePlatform || defaultPlatform;
      const relPhys = resolveRelativePhysicalDensity(
        effPlat,
        overrideDensity !== undefined ? overrideDensity : defaultDensity
      );
      const vpScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
      const geomScale = decoupleZoom !== false ? vpScale : 1.0;

      // Protezione geometrica degli spigoli netti (`L`, `V`, `4`, `7`)
      let cornerGain = 1.0;
      const minCornerArc = (3.4 * relPhys) / geomScale;
      let midSlot = -1;
      let farSlot = -1;
      for (let off = 1; off < ringLen; off++) {
        const slot = (ringHead - off + RING_CAP) % RING_CAP;
        if (midSlot < 0) {
          if (cumArc - ringArc[slot] >= minCornerArc) {
            midSlot = slot;
          }
        } else if (ringArc[midSlot] - ringArc[slot] >= minCornerArc) {
          farSlot = slot;
          break;
        }
      }
      if (midSlot >= 0 && farSlot >= 0 && midSlot !== farSlot) {
        const v1x = ringX[midSlot] - ringX[farSlot];
        const v1y = ringY[midSlot] - ringY[farSlot];
        const v2x = rawPoint.x - ringX[midSlot];
        const v2y = rawPoint.y - ringY[midSlot];
        const l1 = Math.hypot(v1x, v1y);
        const l2 = Math.hypot(v2x, v2y);
        if (l1 > 1e-5 && l2 > 1e-5) {
          const cos = (v1x * v2x + v1y * v2y) / (l1 * l2);
          if (cos < 0.45) {
            cornerGain = clamp01((cos - 0.05) / 0.40);
          }
        }
      }

      // Se siamo su uno spigolo netto, tronchiamo subito la finestra per non contaminare il tratto uscente
      if (cornerGain <= 0.15) {
        _resetWindow(rawPoint.x, rawPoint.y, logicalTs);
        moveCount = 0;
        speedEmaPhys = ((stepDist * geomScale) / Math.max(0.002, stepDtMs * 0.001)) / relPhys;
        return _copyOutput(out, rawPoint, rawPoint.x, rawPoint.y);
      }

      _pushWindowSample(rawPoint.x, rawPoint.y, logicalTs);
      moveCount++;

      // Elimina i campioni più vecchi della finestra scorrevole mantenendo 1 campione di bordo
      // appena <= winStart per interpolare esattamente l'estremo sinistro dell'integrale continuo.
      const winStartTs = logicalTs - params.timeoutMs;
      while (winLen >= 2) {
        const nextIdx = (winHead + 1) % WIN_CAP;
        if (winTs[nextIdx] <= winStartTs) {
          winHead = nextIdx;
          winLen--;
        } else {
          break;
        }
      }

      // Integrale continuo pesato sulla durata nella finestra [winStartTs, logicalTs],
      // diviso in due semfinestre per stimare tangente e velocità immuni dal jitter agli estremi.
      const winMidTs = (winStartTs + logicalTs) * 0.5;
      let sumDt = 0;
      let sumX = 0;
      let sumY = 0;
      let sumDt1 = 0;
      let sumX1 = 0;
      let sumY1 = 0;
      let sumDt2 = 0;
      let sumX2 = 0;
      let sumY2 = 0;
      let anchorStartX = winX[winHead];
      let anchorStartY = winY[winHead];
      let hasAnchorStart = false;

      for (let i = 1; i < winLen; i++) {
        const idxA = (winHead + i - 1) % WIN_CAP;
        const idxB = (winHead + i) % WIN_CAP;
        const tA = winTs[idxA];
        const tB = winTs[idxB];
        if (tB <= winStartTs || tB <= tA) continue;

        let ax = winX[idxA];
        let ay = winY[idxA];
        let effTA = tA;
        if (tA < winStartTs) {
          const frac = (winStartTs - tA) / (tB - tA);
          ax += (winX[idxB] - ax) * frac;
          ay += (winY[idxB] - ay) * frac;
          effTA = winStartTs;
        }
        if (!hasAnchorStart) {
          anchorStartX = ax;
          anchorStartY = ay;
          hasAnchorStart = true;
        }

        const bx = winX[idxB];
        const by = winY[idxB];
        const d = tB - effTA;
        sumDt += d;
        sumX += (ax + bx) * 0.5 * d;
        sumY += (ay + by) * 0.5 * d;

        if (tB <= winMidTs) {
          sumDt1 += d;
          sumX1 += (ax + bx) * 0.5 * d;
          sumY1 += (ay + by) * 0.5 * d;
        } else if (effTA >= winMidTs) {
          sumDt2 += d;
          sumX2 += (ax + bx) * 0.5 * d;
          sumY2 += (ay + by) * 0.5 * d;
        } else {
          const midFrac = (winMidTs - effTA) / d;
          const mx = ax + (bx - ax) * midFrac;
          const my = ay + (by - ay) * midFrac;
          const d1 = winMidTs - effTA;
          const d2 = tB - winMidTs;
          sumDt1 += d1;
          sumX1 += (ax + mx) * 0.5 * d1;
          sumY1 += (ay + my) * 0.5 * d1;
          sumDt2 += d2;
          sumX2 += (mx + bx) * 0.5 * d2;
          sumY2 += (my + by) * 0.5 * d2;
        }
      }

      if (!(sumDt > 1e-6)) {
        return _copyOutput(out, rawPoint, rawPoint.x, rawPoint.y);
      }

      const avgX = sumX / sumDt;
      const avgY = sumY / sumDt;

      let dirX;
      let dirY;
      let dirDist;
      let dirTimeMs;
      if (sumDt1 > 1e-3 && sumDt2 > 1e-3) {
        dirX = (sumX2 / sumDt2) - (sumX1 / sumDt1);
        dirY = (sumY2 / sumDt2) - (sumY1 / sumDt1);
        dirDist = Math.hypot(dirX, dirY);
        dirTimeMs = Math.max(1.0, params.timeoutMs * 0.5);
      } else {
        dirX = rawPoint.x - anchorStartX;
        dirY = rawPoint.y - anchorStartY;
        dirDist = Math.hypot(dirX, dirY);
        dirTimeMs = sumDt;
      }

      const windowSpeedPhys = ((dirDist * geomScale) / (dirTimeMs * 0.001)) / relPhys;
      const instSpeedPhys = ((stepDist * geomScale) / Math.max(0.002, stepDtMs * 0.001)) / relPhys;
      const stepPhys = (stepDist * geomScale) / relPhys;
      const rawSpeedRef = (instSpeedPhys > windowSpeedPhys * 1.45 && stepPhys > 3.5)
        ? Math.max(windowSpeedPhys, instSpeedPhys * 0.78)
        : windowSpeedPhys;
      speedEmaPhys = moveCount <= 1
        ? rawSpeedRef
        : (speedEmaPhys * 0.55 + rawSpeedRef * 0.45);

      const speedFloor = params.speedFloorPxS;
      const wPerp = 1.0 - clamp01(
        (speedEmaPhys - speedFloor) / Math.max(1.0, params.speedCeilingPxS - speedFloor)
      );
      const wLong = 1.0 - clamp01(
        (speedEmaPhys - speedFloor) / Math.max(1.0, params.speedLongCeilingPxS - speedFloor)
      );

      const deltaX = avgX - rawPoint.x;
      const deltaY = avgY - rawPoint.y;

      let shiftX;
      let shiftY;
      const minTangentChord = (0.75 * relPhys) / geomScale;
      if (dirDist > minTangentChord) {
        const tx = dirX / dirDist;
        const ty = dirY / dirDist;
        const dPar = deltaX * tx + deltaY * ty;
        const dPerp = -deltaX * ty + deltaY * tx;
        const adjPar = dPar * wLong;
        const adjPerp = dPerp * wPerp;
        shiftX = tx * adjPar - ty * adjPerp;
        shiftY = ty * adjPar + tx * adjPerp;
      } else {
        shiftX = deltaX * wPerp;
        shiftY = deltaY * wPerp;
      }

      if (cornerGain < 1.0) {
        shiftX *= cornerGain;
        shiftY *= cornerGain;
        if (cornerGain < 0.65) {
          _resetWindow(rawPoint.x, rawPoint.y, logicalTs);
        }
      }

      // Saturazione morbida asintotica C-infinito in mm fisici su schermo
      const maxShift = (params.maxShiftPx * relPhys) / geomScale;
      const shiftMag = Math.hypot(shiftX, shiftY);
      if (shiftMag > 1e-6 && maxShift > 1e-6) {
        const u = shiftMag / maxShift;
        const u2 = u * u;
        const softGain = Math.pow(1 + u2 * u2, -0.25);
        shiftX *= softGain;
        shiftY *= softGain;
      }

      return _copyOutput(out, rawPoint, rawPoint.x + shiftX, rawPoint.y + shiftY);
    }
  };
}

