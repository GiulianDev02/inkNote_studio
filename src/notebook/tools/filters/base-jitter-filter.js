/**
 * @module notebook/tools/filters/base-jitter-filter
 *
 * STAGE 2.5 — Filtro base anti-jitter sub-pixel (pre-live, zero lookahead):
 *   - Si applica tra Stage 2 (`preprocess` / dedup / centroide) e Stage 3 (`live-stabilizer`
 *     / One Euro 2D), anche con lo slider stabilizzazione allo `0%`.
 *   - Rimuove il micro-tremolio e la quantizzazione ad alta frequenza della punta
 *     (sawtooth MPP/AES/digitalizzatore) calibrando ogni soglia in millimetri fisici sullo
 *     schermo (`scale` + `physicalDensityRatio`), così la risposta resta identica a
 *     qualsiasi zoom (100%, 120%, 400%).
 *   - Limita lo spostamento massimo a `~0.45` px fisici sullo schermo e include una
 *     protezione geometrica per gli spigoli netti (`L`, `V`, `4`, `7`).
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
  const t = s / 100;
  const fcBase = 44.0 - 28.0 * Math.pow(t, 1.35);
  const speedSlope = 0.48 - 0.24 * t;
  const maxShiftPx = t <= 0.5
    ? 0.30 + 0.30 * t
    : 0.45 + 1.00 * (t - 0.5);
  return { strength: s, fcBase, speedSlope, maxShiftPx };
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

      const ts = Number.isFinite(rawPoint.timeStamp) ? rawPoint.timeStamp : 0;

      if (!hasInit) {
        hasInit = true;
        cumArc = 0;
        moveCount = 0;
        lastRawX = rawPoint.x;
        lastRawY = rawPoint.y;
        lastFilteredX = rawPoint.x;
        lastFilteredY = rawPoint.y;
        vxEma = 0;
        vyEma = 0;
        lastTs = ts > 0 ? ts : 0;
        _pushRing(rawPoint.x, rawPoint.y, 0);
        return _copyOutput(out, rawPoint, rawPoint.x, rawPoint.y);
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

      const { fcBase, speedSlope, maxShiftPx } = resolveBaseJitterParams(
        overrideStrength !== undefined ? overrideStrength : defaultStrength
      );
      const speedPhysPxS = Math.hypot(vxEma, vyEma) / relPhys;
      const fc = fcBase + speedSlope * speedPhysPxS;
      const a = dtSec * 2 * Math.PI * fc;
      const e = Math.exp(-a);
      const phi = a < 1e-4 ? (1 - 0.5 * a + (a * a) / 6) : ((1 - e) / a);

      const candX = e * lastFilteredX + (1 - phi) * rawPoint.x + (phi - e) * prevRawX;
      const candY = e * lastFilteredY + (1 - phi) * rawPoint.y + (phi - e) * prevRawY;

      let shiftX = candX - rawPoint.x;
      let shiftY = candY - rawPoint.y;

      // Protezione geometrica degli spigoli netti: scala verso 0 se le due gambe
      // precedenti su schermo formano un angolo acuto o retto.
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
            const cornerGain = clamp01((cos - 0.05) / 0.40);
            shiftX *= cornerGain;
            shiftY *= cornerGain;
          }
        }
      }

      const maxShift = (maxShiftPx * relPhys) / geomScale;
      const shiftMag = Math.hypot(shiftX, shiftY);
      if (shiftMag > maxShift && shiftMag > 1e-6) {
        const k = maxShift / shiftMag;
        shiftX *= k;
        shiftY *= k;
      }

      const outX = rawPoint.x + shiftX;
      const outY = rawPoint.y + shiftY;
      lastFilteredX = outX;
      lastFilteredY = outY;

      return _copyOutput(out, rawPoint, outX, outY);
    }
  };
}
