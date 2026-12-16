/**
 * @module notebook/tools/filters/base-jitter-filter
 *
 * STAGE 2.5 — Filtro base anti-jitter sub-pixel (pre-live, zero lookahead):
 *   - Si applica tra Stage 2 (`preprocess` / dedup / centroide) e Stage 3 (`live-stabilizer`
 *     / One Euro 2D). Allo `0%` è spento (bypass 1:1 puro).
 *   - Passa-basso FOH di 2° ordine criticamente smorzato (-12 dB/ottava, zero overshoot)
 *     centrato sulle alte frequenze del tremolio (~48 → ~22 Hz) con saturazione asintotica
 *     morbida calibrata in millimetri fisici sullo schermo (`scale` + `physicalDensityRatio`),
 *     così la risposta resta identica a qualsiasi zoom (100%, 120%, 400%).
 *   - Protezione geometrica per gli spigoli netti (`L`, `V`, `4`, `7`) con riallineamento
 *     completo dei due stadi al vertice.
 */

import { clamp, clamp01 } from '../../../shared/core/helpers.js';
import { getDeviceProfile, resolveRelativePhysicalDensity } from '../../platform/profiles/index.js';

export const DEFAULT_BASE_JITTER_STRENGTH = 50;

// Rapporto esatto tra frequenza di taglio di ciascuno dei 2 poli reali identici e il -3 dB complessivo
const TWO_POLE_CUTOFF_SCALE = 1 / Math.sqrt(Math.SQRT2 - 1);

export function normalizeBaseJitterStrength(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_BASE_JITTER_STRENGTH;
  }
  return clamp(Math.round(value), 0, 100);
}

export function resolveBaseJitterParams(strength = DEFAULT_BASE_JITTER_STRENGTH) {
  const s = normalizeBaseJitterStrength(strength);
  if (s <= 0) {
    return { strength: 0, active: false, fcBase: Infinity, speedSlope: 0, maxShiftPx: 0 };
  }
  const t = s / 100;
  const fcBase = 48.0 - 26.0 * Math.pow(t, 1.25);
  const speedSlope = 0.55 - 0.25 * t;
  const maxShiftPx = t <= 0.5
    ? 0.25 + 0.40 * t
    : 0.45 + 0.60 * (t - 0.5);
  return { strength: s, active: true, fcBase, speedSlope, maxShiftPx };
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

  const RING_CAP = 12;
  const ringX = new Float64Array(RING_CAP);
  const ringY = new Float64Array(RING_CAP);
  const ringArc = new Float64Array(RING_CAP);
  let ringHead = -1;
  let ringLen = 0;

  let hasInit = false;
  let cumArc = 0;
  let moveCount = 0;
  let lastRawX = 0;
  let lastRawY = 0;
  let stage1X = 0;
  let stage1Y = 0;
  let lastFilteredX = 0;
  let lastFilteredY = 0;
  let vxEma = 0;
  let vyEma = 0;
  let lastTs = 0;
  let observedDtMs = (Number.isFinite(dtMsHint) && dtMsHint >= 3 && dtMsHint <= 34)
    ? dtMsHint
    : (defaultProfile?.stabilizer?.defaultDtMs || 16.67);

  const _pushRing = (x, y, arc) => {
    ringHead = (ringHead + 1) % RING_CAP;
    ringX[ringHead] = x;
    ringY[ringHead] = y;
    ringArc[ringHead] = arc;
    if (ringLen < RING_CAP) ringLen++;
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
    return out;
  };

  if (initialPoint) {
    hasInit = true;
    cumArc = 0;
    moveCount = 0;
    lastRawX = initialPoint.x;
    lastRawY = initialPoint.y;
    stage1X = initialPoint.x;
    stage1Y = initialPoint.y;
    lastFilteredX = initialPoint.x;
    lastFilteredY = initialPoint.y;
    lastTs = Number.isFinite(initialPoint.timeStamp) && initialPoint.timeStamp > 0
      ? initialPoint.timeStamp
      : 0;
    _pushRing(initialPoint.x, initialPoint.y, 0);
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
      const ts = Number.isFinite(rawPoint.timeStamp) ? rawPoint.timeStamp : 0;

      if (!hasInit) {
        hasInit = true;
        cumArc = 0;
        moveCount = 0;
        lastRawX = rawPoint.x;
        lastRawY = rawPoint.y;
        stage1X = rawPoint.x;
        stage1Y = rawPoint.y;
        lastFilteredX = rawPoint.x;
        lastFilteredY = rawPoint.y;
        vxEma = 0;
        vyEma = 0;
        lastTs = ts > 0 ? ts : 0;
        _pushRing(rawPoint.x, rawPoint.y, 0);
        return out ? _copyOutput(out, rawPoint, rawPoint.x, rawPoint.y) : rawPoint;
      }

      if (!params.active) {
        const stepDist = Math.hypot(rawPoint.x - lastRawX, rawPoint.y - lastRawY);
        cumArc += stepDist;
        lastRawX = rawPoint.x;
        lastRawY = rawPoint.y;
        stage1X = rawPoint.x;
        stage1Y = rawPoint.y;
        lastFilteredX = rawPoint.x;
        lastFilteredY = rawPoint.y;
        if (ts > 0) lastTs = ts;
        _pushRing(rawPoint.x, rawPoint.y, cumArc);
        return out ? _copyOutput(out, rawPoint, rawPoint.x, rawPoint.y) : rawPoint;
      }

      const effPlat = overridePlatform || defaultPlatform;
      const relPhys = resolveRelativePhysicalDensity(
        effPlat,
        overrideDensity !== undefined ? overrideDensity : defaultDensity
      );
      const vpScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
      const geomScale = decoupleZoom !== false ? vpScale : 1.0;

      let rawDtMs;
      if (ts > 0 && lastTs > 0) {
        if (ts > lastTs) {
          rawDtMs = ts - lastTs;
          observedDtMs = observedDtMs * 0.7 + clamp(rawDtMs, 3, 33.34) * 0.3;
        } else {
          rawDtMs = clamp(observedDtMs * 0.5, 2.0, 8.33);
        }
      } else {
        rawDtMs = observedDtMs;
      }
      const effectiveDtMs = clamp(rawDtMs * 0.75 + observedDtMs * 0.25, 2, 48);
      if (ts > 0) lastTs = ts;

      const prevRawX = lastRawX;
      const prevRawY = lastRawY;
      const dx = rawPoint.x - prevRawX;
      const dy = rawPoint.y - prevRawY;
      const stepDist = Math.hypot(dx, dy);
      cumArc += stepDist;
      lastRawX = rawPoint.x;
      lastRawY = rawPoint.y;
      _pushRing(rawPoint.x, rawPoint.y, cumArc);
      moveCount++;

      const dtSec = Math.max(0.002, effectiveDtMs * 0.001);
      const velDtSec = rawDtMs > 50 ? clamp(rawDtMs * 0.001, dtSec, 1.0) : dtSec;
      const vx = (dx * geomScale) / velDtSec;
      const vy = (dy * geomScale) / velDtSec;
      if (moveCount === 1) {
        vxEma = vx;
        vyEma = vy;
      } else {
        const alphaV = 1 - Math.exp(-velDtSec * 2 * Math.PI * 14.0);
        vxEma += (vx - vxEma) * alphaV;
        vyEma += (vy - vyEma) * alphaV;
      }

      const speedPhysPxS = Math.hypot(vxEma, vyEma) / relPhys;
      const fc = params.fcBase + params.speedSlope * speedPhysPxS;
      const fcStage = fc * TWO_POLE_CUTOFF_SCALE;
      const a = dtSec * 2 * Math.PI * fcStage;
      const e = Math.exp(-a);
      const phi = a < 1e-4 ? (1 - 0.5 * a + (a * a) / 6) : ((1 - e) / a);

      const prevStage1X = stage1X;
      const prevStage1Y = stage1Y;
      const s1x = e * prevStage1X + (1 - phi) * rawPoint.x + (phi - e) * prevRawX;
      const s1y = e * prevStage1Y + (1 - phi) * rawPoint.y + (phi - e) * prevRawY;

      const candX = e * lastFilteredX + (1 - phi) * s1x + (phi - e) * prevStage1X;
      const candY = e * lastFilteredY + (1 - phi) * s1y + (phi - e) * prevStage1Y;

      let shiftX = candX - rawPoint.x;
      let shiftY = candY - rawPoint.y;

      // Protezione geometrica degli spigoli netti: scala verso 0 se le due gambe
      // precedenti su schermo formano un angolo acuto o retto.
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
            shiftX *= cornerGain;
            shiftY *= cornerGain;
          }
        }
      }

      // Saturazione morbida asintotica C-infinito: non supera mai `maxShift`
      // evitando gradini secchi quando la curvatura cambia.
      const maxShift = (params.maxShiftPx * relPhys) / geomScale;
      const shiftMag = Math.hypot(shiftX, shiftY);
      if (shiftMag > 1e-6 && maxShift > 1e-6) {
        const u = shiftMag / maxShift;
        const u2 = u * u;
        const softGain = Math.pow(1 + u2 * u2, -0.25);
        shiftX *= softGain;
        shiftY *= softGain;
      }

      const outX = rawPoint.x + shiftX;
      const outY = rawPoint.y + shiftY;
      stage1X = cornerGain < 0.999 ? s1x + (outX - s1x) * (1 - cornerGain) : s1x;
      stage1Y = cornerGain < 0.999 ? s1y + (outY - s1y) * (1 - cornerGain) : s1y;
      lastFilteredX = outX;
      lastFilteredY = outY;

      return _copyOutput(out, rawPoint, outX, outY);
    }
  };
}
