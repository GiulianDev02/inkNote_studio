/**
 * @module notebook/tools/filters/base-jitter-filter
 *
 * STAGE 2.5 — Filtro passa-basso critico a 2 poli con integrazione esatta
 * First-Order Hold (FOH), parametrizzato dallo slider `0..100`:
 *   - Allo `0%` è completamente spento (bypass 1:1 puro, zero spostamento).
 *   - Tra `1%` e `100%` abbassa con continuità la frequenza per polo `cutoffHz`
 *     da `min(50 Hz, 0.45 * fs)` (es. `27 Hz` a `60 Hz` sotto Nyquist `30 Hz`,
 *     `50 Hz` a `120/240 Hz`) fino a `14 Hz`, e allarga progressivamente il tetto
 *     morbido asintotico `maxShiftPx` (`~0.31 px` → `1.00 px` al `50%` → `1.80 px`
 *     al `100%`, scalato in mm fisici su schermo tramite `relPhys / geomScale`).
 *   - Puramente isotropico (assi X/Y indipendenti, guadagno |H(f)| <= 1 a ogni
 *     frequenza): non può mai amplificare il tremolio e non introduce proiezioni
 *     tangente-normale né soglie di spegnimento legate alla velocità.
 *   - Saturazione morbida asintotica C-infinito su entrambi i poli per evitare
 *     scie lunghe o rimbalzi sui tratti rapidi e mantenere le estremità fedeli.
 *   - Guardia geometrica ad anello 12 slot sugli spigoli vivi (`L`, `V`, `4`, `7`)
 *     con reset completo di entrambi i poli sul vertice.
 */

import { clamp, clamp01, fastHypot } from '../../../shared/core/helpers.js';
import { getDeviceProfile, resolveRelativePhysicalDensity } from '../../platform/profiles/index.js';

export const DEFAULT_BASE_JITTER_STRENGTH = 50;
const BASE_JITTER_MAX_CUTOFF_HZ = 50.0;
const BASE_JITTER_MIN_CUTOFF_HZ = 14.0;
const BASE_JITTER_NYQUIST_RATIO = 0.45;

export function normalizeBaseJitterStrength(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_BASE_JITTER_STRENGTH;
  }
  return clamp(Math.round(value), 0, 100);
}

export function resolveBaseJitterParams(strength = DEFAULT_BASE_JITTER_STRENGTH, sampleDtMs = null) {
  const s = normalizeBaseJitterStrength(strength);
  if (s <= 0) {
    return {
      strength: 0,
      active: false,
      cutoffHz: Infinity,
      maxShiftPx: 0
    };
  }
  let maxCutoffHz = BASE_JITTER_MAX_CUTOFF_HZ;
  if (Number.isFinite(sampleDtMs) && sampleDtMs > 0) {
    const safeDtMs = clamp(sampleDtMs, 3.0, 33.34);
    const fsHz = 1000.0 / safeDtMs;
    maxCutoffHz = Math.max(
      BASE_JITTER_MIN_CUTOFF_HZ,
      Math.min(BASE_JITTER_MAX_CUTOFF_HZ, fsHz * BASE_JITTER_NYQUIST_RATIO)
    );
  }
  const t = s / 100;
  const cutoffHz = maxCutoffHz * Math.pow(BASE_JITTER_MIN_CUTOFF_HZ / maxCutoffHz, Math.pow(t, 0.85));
  const maxShiftPx = t <= 0.5
    ? 0.30 + 1.40 * t
    : 1.00 + 1.60 * (t - 0.5);
  return {
    strength: s,
    active: true,
    cutoffHz,
    maxShiftPx
  };
}

let _cachedBJStrength = -1;
let _cachedBJDtQ = -1;
let _cachedBJParams = null;

function _applySoftRadialCap(px, py, refX, refY, maxRadius) {
  const dx = px - refX;
  const dy = py - refY;
  const mag = fastHypot(dx, dy);
  if (mag <= 1e-6 || maxRadius <= 1e-6) return 1.0;
  const u = mag / maxRadius;
  const u2 = u * u;
  return Math.pow(1 + u2 * u2, -0.25);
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
  let _cachedPlat = defaultPlatform;
  let _cachedDensity = defaultDensity;
  let _cachedRelPhys = resolveRelativePhysicalDensity(defaultPlatform, defaultDensity);

  // Ring preallocato per la protezione geometrica degli spigoli netti
  const RING_CAP = 12;
  const ringX = new Float64Array(RING_CAP);
  const ringY = new Float64Array(RING_CAP);
  const ringArc = new Float64Array(RING_CAP);
  let ringHead = -1;
  let ringLen = 0;

  let hasInit = false;
  let cumArc = 0;
  let lastRawX = 0;
  let lastRawY = 0;
  let lastRawTs = 0;

  // Stato dei 2 poli FOH in cascata (zero allocazioni per campione)
  let x1 = 0;
  let y1 = 0;
  let x2 = 0;
  let y2 = 0;
  let prevRawX = 0;
  let prevRawY = 0;
  let prevX1 = 0;
  let prevY1 = 0;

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

  const _resetPoles = (x, y) => {
    x1 = x;
    y1 = y;
    x2 = x;
    y2 = y;
    prevRawX = x;
    prevRawY = y;
    prevX1 = x;
    prevY1 = y;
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
    else if ('twist' in out) delete out.twist;
    return out;
  };

  if (initialPoint) {
    hasInit = true;
    cumArc = 0;
    lastRawX = initialPoint.x;
    lastRawY = initialPoint.y;
    lastRawTs = Number.isFinite(initialPoint.timeStamp) && initialPoint.timeStamp > 0
      ? initialPoint.timeStamp
      : 0;
    _pushCornerRing(initialPoint.x, initialPoint.y, 0);
    _resetPoles(initialPoint.x, initialPoint.y);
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

      const rawTs = Number.isFinite(rawPoint.timeStamp) ? rawPoint.timeStamp : 0;

      if (!hasInit) {
        hasInit = true;
        cumArc = 0;
        lastRawX = rawPoint.x;
        lastRawY = rawPoint.y;
        lastRawTs = rawTs > 0 ? rawTs : 0;
        _pushCornerRing(rawPoint.x, rawPoint.y, 0);
        _resetPoles(rawPoint.x, rawPoint.y);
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
      const stepDtMs = clamp(rawDtMs, 0.5, 48.0);

      const effStrengthRaw = overrideStrength !== undefined ? overrideStrength : defaultStrength;
      const effStrength = effStrengthRaw === defaultStrength ? defaultStrength : normalizeBaseJitterStrength(effStrengthRaw);
      const dtQ = Math.round(clamp(observedDtMs, 3.0, 33.34) * 4);
      let params;
      if (_cachedBJParams && _cachedBJStrength === effStrength && _cachedBJDtQ === dtQ) {
        params = _cachedBJParams;
      } else {
        params = resolveBaseJitterParams(effStrength, dtQ * 0.25);
        _cachedBJStrength = effStrength;
        _cachedBJDtQ = dtQ;
        _cachedBJParams = params;
      }

      const dx = rawPoint.x - lastRawX;
      const dy = rawPoint.y - lastRawY;
      cumArc += fastHypot(dx, dy);
      lastRawX = rawPoint.x;
      lastRawY = rawPoint.y;
      _pushCornerRing(rawPoint.x, rawPoint.y, cumArc);

      if (!params.active) {
        _resetPoles(rawPoint.x, rawPoint.y);
        return out ? _copyOutput(out, rawPoint, rawPoint.x, rawPoint.y) : rawPoint;
      }

      const effPlat = overridePlatform || defaultPlatform;
      const effDensity = overrideDensity !== undefined ? overrideDensity : defaultDensity;
      if (effPlat !== _cachedPlat || effDensity !== _cachedDensity) {
        _cachedPlat = effPlat;
        _cachedDensity = effDensity;
        _cachedRelPhys = resolveRelativePhysicalDensity(effPlat, effDensity);
      }
      const relPhys = _cachedRelPhys;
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
        const l1 = fastHypot(v1x, v1y);
        const l2 = fastHypot(v2x, v2y);
        if (l1 > 1e-5 && l2 > 1e-5) {
          const cos = (v1x * v2x + v1y * v2y) / (l1 * l2);
          if (cos < 0.35) {
            const u = clamp01((cos - 0.02) / 0.33);
            cornerGain = u * u * (3.0 - 2.0 * u);
          }
        }
      }

      if (cornerGain === 0) {
        _resetPoles(rawPoint.x, rawPoint.y);
        return _copyOutput(out, rawPoint, rawPoint.x, rawPoint.y);
      }

      // 2 poli critici identici in cascata con integrazione esatta First-Order Hold (FOH)
      const dtSec = stepDtMs * 0.001;
      const a = dtSec * 2.0 * Math.PI * params.cutoffHz;
      const e = Math.exp(-a);
      const phi = a < 1e-4 ? (1.0 - 0.5 * a + (a * a) / 6.0) : ((1.0 - e) / a);
      const cCurr = 1.0 - phi;
      const cPrev = phi - e;

      let nx1 = e * x1 + cCurr * rawPoint.x + cPrev * prevRawX;
      let ny1 = e * y1 + cCurr * rawPoint.y + cPrev * prevRawY;
      let nx2 = e * x2 + cCurr * nx1 + cPrev * prevX1;
      let ny2 = e * y2 + cCurr * ny1 + cPrev * prevY1;

      prevRawX = rawPoint.x;
      prevRawY = rawPoint.y;

      // Saturazione morbida asintotica C-infinito su entrambi i poli in mm fisici schermo
      const maxShift = (params.maxShiftPx * relPhys) / geomScale;
      const cap1 = maxShift * 0.72;
      const g1 = _applySoftRadialCap(nx1, ny1, rawPoint.x, rawPoint.y, cap1);
      if (g1 < 1.0) {
        nx1 = rawPoint.x + (nx1 - rawPoint.x) * g1;
        ny1 = rawPoint.y + (ny1 - rawPoint.y) * g1;
      }
      const g2 = _applySoftRadialCap(nx2, ny2, rawPoint.x, rawPoint.y, maxShift);
      if (g2 < 1.0) {
        nx2 = rawPoint.x + (nx2 - rawPoint.x) * g2;
        ny2 = rawPoint.y + (ny2 - rawPoint.y) * g2;
      }

      prevX1 = nx1;
      prevY1 = ny1;
      x1 = nx1;
      y1 = ny1;
      x2 = nx2;
      y2 = ny2;

      let outX = x2;
      let outY = y2;
      if (cornerGain < 1.0) {
        outX = rawPoint.x + (x2 - rawPoint.x) * cornerGain;
        outY = rawPoint.y + (y2 - rawPoint.y) * cornerGain;
        const pull = 1.0 - cornerGain;
        x1 += (outX - x1) * pull;
        y1 += (outY - y1) * pull;
        x2 += (outX - x2) * pull;
        y2 += (outY - y2) * pull;
        prevX1 += (outX - prevX1) * pull;
        prevY1 += (outY - prevY1) * pull;
      }

      return _copyOutput(out, rawPoint, outX, outY);
    }
  };
}
