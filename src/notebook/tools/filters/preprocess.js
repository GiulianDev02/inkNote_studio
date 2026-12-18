/**
 * @module notebook/tools/filters/preprocess
 *
 * STAGE 2 — Pre-processing puro su punti grezzi (`rAF` flush):
 *   - Deduplica spaziale adattiva al refresh del digitalizzatore e slegata dallo zoom
 *     di default (`decoupleZoom = true`), opzionalmente accoppiata allo zoom per test A/B
 *   - Fusione opzionale dei micro-cluster nel centroide locale (`enableCentroidMerge`)
 *   - Correzione opzionale del micro-uncino iniziale d'atterraggio (`enableLandingFix`)
 */

import {
  getAdaptiveDedupMinDistPx,
  mergeLocalAttributesOnly,
  resolveRelativePhysicalDensity
} from '../../platform/profiles/capabilities.js';
import {
  getZoomAwareDedupMinDistPx,
  getHardOverlapDistPx,
  dedupOrMergeSample
} from './dedup.js';
import { fastHypot } from '../../../shared/core/helpers.js';

/**
 * Copia i campi geometrici/dinamici essenziali in un oggetto slot riusabile
 * evitando qualsiasi riferimento mutabile al point pool di Stage 1.
 */
export function copyRawAnchorPoint(dst, src) {
  if (!dst || !src) return dst;
  if (Number.isFinite(dst.x) && Number.isFinite(dst.y)) {
    const segLen = fastHypot(src.x - dst.x, src.y - dst.y);
    if (segLen > 1e-6 && segLen < 120) {
      dst._prevX = dst.x;
      dst._prevY = dst.y;
      dst._inLen = segLen;
    } else if (segLen >= 120) {
      dst._prevX = src.x;
      dst._prevY = src.y;
      dst._inLen = 0;
    }
  } else {
    dst._prevX = src.x;
    dst._prevY = src.y;
    dst._inLen = 0;
  }
  dst.x = src.x;
  dst.y = src.y;
  dst.pressure = src.pressure;
  dst.tiltX = src.tiltX || 0;
  dst.tiltY = src.tiltY || 0;
  dst.pointerType = src.pointerType || 'pen';
  dst.timeStamp = src.timeStamp || 0;
  dst._pressureFallback = Boolean(src._pressureFallback);
  dst._clusterCount = src._clusterCount || 1;
  return dst;
}

/**
 * Calcola la soglia minima di deduplicazione (px pagina).
 * Di default (`decoupleZoom = true`) è calibrata sui millimetri fisici dello schermo
 * (`screenDist / scale`) così la scrittura resta identica a qualsiasi zoom; disattivandola
 * resta ancorata alle coordinate del foglio.
 */
export function resolvePreprocessDedupThreshold(profile, caps = null, {
  scale = 1.0,
  decoupleZoom = true,
  enableDedup = true,
  physicalDensityRatio = null,
  coordSpace = 'page'
} = {}) {
  if (!enableDedup) return 0;
  const refreshTier = caps?.refreshTier || 'unknown';
  if (coordSpace === 'screen') {
    if (decoupleZoom !== false) {
      return getZoomAwareDedupMinDistPx(profile, { refreshTier, scale: 1.0, physicalDensityRatio });
    }
    return getAdaptiveDedupMinDistPx(profile, { refreshTier, physicalDensityRatio });
  }
  if (decoupleZoom !== false) {
    return getZoomAwareDedupMinDistPx(profile, { refreshTier, scale, physicalDensityRatio });
  }
  return getAdaptiveDedupMinDistPx(profile, { refreshTier, physicalDensityRatio });
}

const DEFAULT_HIGH_HZ_REBOUND_PX = 2.0;

/**
 * Calcola il raggio di isteresi direzionale contro i micro-rimbalzi del digitalizzatore
 * ad alta frequenza (120/240/360Hz su Apple Pencil, S Pen o Windows/Surface recenti).
 * Si attiva automaticamente su hardware/input ad alta frequenza (`refreshTier === 'promotion'`
 * o `pointerMedianDtMs <= 9.5`), oppure sui profili con `reboundHysteresisPx` esplicito;
 * resta `0` sui dispositivi standard 60Hz (es. Surface Go 1) e quando `enableDedup === false`.
 */
export function resolvePreprocessReboundThreshold(profile, caps = null, {
  scale = 1.0,
  decoupleZoom = true,
  enableDedup = true,
  physicalDensityRatio = null,
  coordSpace = 'page'
} = {}) {
  if (!enableDedup) return 0;
  const refreshTier = caps?.refreshTier || 'unknown';
  const pointerDt = caps?.pointerMedianDtMs;
  const isHighHzInput = refreshTier === 'promotion' ||
    (Number.isFinite(pointerDt) && pointerDt > 0 && pointerDt <= 9.5);
  const profileRebound = Number.isFinite(profile?.input?.reboundHysteresisPx)
    ? profile.input.reboundHysteresisPx
    : 0;
  const baseRebound = profileRebound > 0
    ? profileRebound
    : (isHighHzInput ? DEFAULT_HIGH_HZ_REBOUND_PX : 0);
  if (!(baseRebound > 0)) return 0;
  const tierFactor = isHighHzInput ? 1.0 : 0.72;
  const safeScale = coordSpace === 'screen'
    ? 1.0
    : (decoupleZoom !== false
        ? (Number.isFinite(scale) && scale > 0 ? Math.max(0.25, Math.min(6.0, scale)) : 1.0)
        : 1.0);
  const relPhys = resolveRelativePhysicalDensity(profile?.family || 'desktop', physicalDensityRatio);
  const screenDist = Math.max(0.6, Math.min(3.2, baseRebound * tierFactor)) * relPhys;
  return Math.round((screenDist / safeScale) * 1000) / 1000;
}

/**
 * Applica deduplica, soppressione micro-rimbalzi 240Hz e/o fusione centroide a un batch
 * di punti grezzi del frame rAF rispetto all'ultimo punto grezzo accettato (`lastRawAnchor`)
 * e ritorna l'array filtrato (riutilizzando `out` se fornito).
 */
export function preprocessInputBatch(batch, {
  lastRawAnchor = null,
  pendingInitialPressure = false,
  minDist = 0,
  reboundDist = 0,
  enableDedup = true,
  enableCentroidMerge = true,
  out = null
} = {}) {
  const result = Array.isArray(out) ? out : [];
  result.length = 0;
  if (!Array.isArray(batch) || batch.length === 0) return result;

  if (!enableDedup || !(minDist > 0)) {
    for (let i = 0; i < batch.length; i++) {
      const pt = batch[i];
      if (pt) result.push(pt);
    }
    return result;
  }

  const hardMinDist = getHardOverlapDistPx(minDist);
  const allowMerge = enableCentroidMerge !== false;
  const safeRebound = Number.isFinite(reboundDist) && reboundDist > minDist ? reboundDist : 0;

  for (let i = 0; i < batch.length; i++) {
    const pt = batch[i];
    if (!pt) continue;
    const isInitialRealPressureRecovery = Boolean(pendingInitialPressure && !pt._pressureFallback);

    // Se il punto precedente nel batch era un singolo dente di oscillazione (< reboundDist)
    // con doppia inversione stretta (anche a cavallo del confine di frame rAF), lo rimuoviamo.
    if (safeRebound > 0 && (result.length >= 2 || (result.length === 1 && lastRawAnchor && lastRawAnchor._inLen > 1e-6))) {
      const hasTwoInBatch = result.length >= 2;
      const targetPt = result[result.length - 1];
      const prevAnchor = hasTwoInBatch ? result[result.length - 2] : lastRawAnchor;
      let ux = 0;
      let uy = 0;
      let uLen = 0;
      if (hasTwoInBatch) {
        const prevPrev = result.length >= 3 ? result[result.length - 3] : lastRawAnchor;
        if (prevPrev) {
          ux = prevAnchor.x - prevPrev.x;
          uy = prevAnchor.y - prevPrev.y;
          uLen = fastHypot(ux, uy);
        }
      } else if (Number.isFinite(lastRawAnchor._prevX) && Number.isFinite(lastRawAnchor._prevY)) {
        ux = lastRawAnchor.x - lastRawAnchor._prevX;
        uy = lastRawAnchor.y - lastRawAnchor._prevY;
        uLen = lastRawAnchor._inLen;
      }
      if (uLen > 1e-6) {
        const vx = targetPt.x - prevAnchor.x;
        const vy = targetPt.y - prevAnchor.y;
        const prevLen = fastHypot(vx, vy);
        const wx = pt.x - targetPt.x;
        const wy = pt.y - targetPt.y;
        const nextLen = fastHypot(wx, wy);
        if (prevLen > 1e-6 && nextLen > 1e-6 &&
            prevLen <= safeRebound && nextLen <= safeRebound * 1.45) {
          const dotIn = (ux * vx + uy * vy) / (uLen * prevLen);
          const dotOut = (vx * wx + vy * wy) / (prevLen * nextLen);
          const rx = pt.x - prevAnchor.x;
          const ry = pt.y - prevAnchor.y;
          const rLen = fastHypot(rx, ry);
          const dotResume = rLen > 1e-6 ? (ux * rx + uy * ry) / (uLen * rLen) : 0;
          if (dotIn < -0.25 && dotOut < -0.25 && dotResume > 0.20) {
            if (allowMerge && hasTwoInBatch) mergeLocalAttributesOnly(prevAnchor, targetPt);
            result.pop();
          }
        }
      }
    }

    if (result.length > 0) {
      const targetPt = result[result.length - 1];
      const prevAnchor = result.length >= 2 ? result[result.length - 2] : lastRawAnchor;
      let mergeAllowed = allowMerge;
      let dotPrevNext = 1;
      let prevLen = 0;
      let nextLen = 0;
      if (prevAnchor) {
        const vx = targetPt.x - prevAnchor.x;
        const vy = targetPt.y - prevAnchor.y;
        const wx = pt.x - targetPt.x;
        const wy = pt.y - targetPt.y;
        prevLen = fastHypot(vx, vy);
        nextLen = fastHypot(wx, wy);
        if (vx * wx + vy * wy < 0) {
          mergeAllowed = false;
        }
        if (prevLen > 1e-6 && nextLen > 1e-6) {
          dotPrevNext = (vx * wx + vy * wy) / (prevLen * nextLen);
        }
      }

      if (dedupOrMergeSample(targetPt, pt, minDist, {
        allowMerge: mergeAllowed,
        hardMinDist
      })) {
        if (!mergeAllowed && allowMerge) {
          mergeLocalAttributesOnly(targetPt, pt);
        }
        continue;
      }

      // Isteresi direzionale 240Hz: scarta micro-rimbalzi entro `safeRebound` che tornano
      // sopra la traccia appena percorsa (a differenza delle vere punte a 'V' che proseguono).
      if (safeRebound > 0 &&
          !isInitialRealPressureRecovery &&
          prevAnchor &&
          prevLen > 1e-6 &&
          nextLen > 1e-6 &&
          nextLen <= safeRebound &&
          dotPrevNext < -0.32) {
        const distToPrev = fastHypot(pt.x - prevAnchor.x, pt.y - prevAnchor.y);
        if (distToPrev <= Math.max(minDist * 1.45, safeRebound * 1.05) && nextLen <= Math.max(prevLen * 1.35, minDist * 1.25)) {
          if (allowMerge) mergeLocalAttributesOnly(targetPt, pt);
          continue;
        }
      }
    } else if (lastRawAnchor && !isInitialRealPressureRecovery) {
      // L'ancora appartiene già a frame precedenti committati: non mutarla retroattivamente
      if (dedupOrMergeSample(lastRawAnchor, pt, minDist, {
        allowMerge: false,
        hardMinDist
      })) {
        continue;
      }
      if (safeRebound > 0 &&
          Number.isFinite(lastRawAnchor._prevX) &&
          Number.isFinite(lastRawAnchor._prevY) &&
          lastRawAnchor._inLen > 1e-6) {
        const vx = lastRawAnchor.x - lastRawAnchor._prevX;
        const vy = lastRawAnchor.y - lastRawAnchor._prevY;
        const prevLen = lastRawAnchor._inLen;
        const wx = pt.x - lastRawAnchor.x;
        const wy = pt.y - lastRawAnchor.y;
        const nextLen = fastHypot(wx, wy);
        if (nextLen > 1e-6 && nextLen <= safeRebound) {
          const dotPrevNext = (vx * wx + vy * wy) / (prevLen * nextLen);
          if (dotPrevNext < -0.32) {
            const distToPrev = fastHypot(pt.x - lastRawAnchor._prevX, pt.y - lastRawAnchor._prevY);
            if (distToPrev <= Math.max(minDist * 1.45, safeRebound * 1.05) && nextLen <= Math.max(prevLen * 1.35, minDist * 1.25)) {
              continue;
            }
          }
        }
      }
    }
    result.push(pt);
  }

  return result;
}

/**
 * Corregge l'eventuale micro-uncino d'atterraggio sui primi 3 punti committati
 * quando la penna scivola lateralmente al primissimo contatto (iPadOS / Android).
 * Ritorna `true` se `points[0]` è stato riallineato.
 */
export function applyLandingHookFix(points, profile, stabilization = 0.30, {
  enableLandingFix = true,
  scale = 1.0,
  decoupleZoom = true,
  coordSpace = 'page'
} = {}) {
  if (!enableLandingFix) return false;
  if (!Array.isArray(points) || points.length !== 3) return false;

  const vpScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
  const geomScale = coordSpace === 'screen' ? 1.0 : (decoupleZoom !== false ? vpScale : 1.0);

  const stabLevel = stabilization == null ? 0 : stabilization;
  const rawLandingRadius = profile?.input?.landingStabilizePx || 0;
  const landingRadius = stabLevel >= 0.005
    ? (rawLandingRadius * Math.min(1, stabLevel / 0.25)) / geomScale
    : 0;
  if (!(landingRadius >= 0.05 / geomScale)) return false;

  const p0 = points[0];
  const p1 = points[1];
  const p2 = points[2];
  const d01 = fastHypot(p1.x - p0.x, p1.y - p0.y);
  const d12 = fastHypot(p2.x - p1.x, p2.y - p1.y);
  if (d01 <= 0.05 / geomScale || d01 > landingRadius * 1.4 || d12 < 3.0 / geomScale) return false;

  const dot = ((p1.x - p0.x) * (p2.x - p1.x) + (p1.y - p0.y) * (p2.y - p1.y)) / (d01 * d12);
  if (dot >= 0.35) return false;

  const ux = (p2.x - p1.x) / d12;
  const uy = (p2.y - p1.y) / d12;
  const back = Math.min(1.0 / geomScale, d01 * 0.4);
  p0.x = p1.x - ux * back;
  p0.y = p1.y - uy * back;
  p0.pressure = p1.pressure;
  return true;
}

const _resamplePool = [];

function _borrowResampleSlot(usePool, poolCursor) {
  if (!usePool) {
    return {
      x: 0,
      y: 0,
      pressure: 0.5,
      tiltX: 0,
      tiltY: 0,
      twist: 0,
      pointerType: 'pen',
      timeStamp: 0,
      _pressureFallback: false,
      _clusterCount: 1,
      _isResampled: true
    };
  }
  let slot = _resamplePool[poolCursor];
  if (!slot) {
    slot = {
      x: 0,
      y: 0,
      pressure: 0.5,
      tiltX: 0,
      tiltY: 0,
      twist: 0,
      pointerType: 'pen',
      timeStamp: 0,
      _pressureFallback: false,
      _clusterCount: 1,
      _isResampled: true
    };
    _resamplePool[poolCursor] = slot;
  }
  return slot;
}

function _lerpTwistAngle(aTwist, bTwist, t) {
  const hasA = Number.isFinite(aTwist) && aTwist !== 0;
  const hasB = Number.isFinite(bTwist) && bTwist !== 0;
  if (!hasA && !hasB) return 0;
  if (!hasA) return bTwist;
  if (!hasB) return aTwist;
  const diff = ((bTwist - aTwist + 540) % 360) - 180;
  return (((aTwist + diff * t) % 360) + 360) % 360;
}

/**
 * STAGE 2.25 — Uniform Resampling pre-filtro (ispirato a Google ink-stroke-modeler):
 * Interpone campioni intermedi lungo la corda grezza tra i punti accettati dallo Stage 2
 * quando l'intervallo temporale (> ~7.5 ms, tipico di 60 Hz su Surface Go 1) o la distanza
 * spaziale (> ~10 px fisici su movimenti rapidi) risultano radi, preservando al 100% i
 * vertici reali ai capi del segmento e limitando le suddivisioni (`maxSubSteps = 5`).
 */
export function resamplePreFilterBatch(batch, {
  prevPoint = null,
  targetRateHz = 180,
  scale = 1.0,
  decoupleZoom = true,
  coordSpace = 'page',
  physicalDensityRatio = null,
  platform = 'desktop',
  maxSubSteps = 5,
  maxDtGapMs = 60,
  enabled = true,
  out = null
} = {}) {
  const usePool = Array.isArray(out);
  const result = usePool ? out : [];
  result.length = 0;
  if (!Array.isArray(batch) || batch.length === 0) return result;

  if (enabled === false) {
    for (let i = 0; i < batch.length; i++) {
      if (batch[i]) result.push(batch[i]);
    }
    return result;
  }

  const vpScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
  const geomScale = coordSpace === 'screen' ? 1.0 : (decoupleZoom !== false ? vpScale : 1.0);
  const relPhys = resolveRelativePhysicalDensity(platform || 'desktop', physicalDensityRatio);
  const effUnit = relPhys / geomScale;
  const minDistToSubdivide = 2.2 * effUnit;
  const maxStepPx = 10.0 * effUnit;
  const safeRate = Math.max(60, Math.min(360, Number.isFinite(targetRateHz) ? targetRateHz : 180));
  const targetDtMs = 1000 / safeRate;
  const maxSteps = Math.max(1, Math.min(8, Math.round(maxSubSteps || 5)));

  let poolCursor = 0;
  let prev = prevPoint && Number.isFinite(prevPoint.x) && Number.isFinite(prevPoint.y)
    ? prevPoint
    : null;

  for (let i = 0; i < batch.length; i++) {
    const pt = batch[i];
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;

    if (prev) {
      const dx = pt.x - prev.x;
      const dy = pt.y - prev.y;
      const dist = fastHypot(dx, dy);
      const ta = Number.isFinite(prev.timeStamp) ? prev.timeStamp : 0;
      const tb = Number.isFinite(pt.timeStamp) ? pt.timeStamp : 0;
      const dtMs = (ta > 0 && tb > ta) ? (tb - ta) : 0;

      let stepsByDt = 1;
      if (dtMs > targetDtMs * 1.35 && dtMs <= maxDtGapMs && dist >= minDistToSubdivide) {
        stepsByDt = Math.floor(dtMs / targetDtMs);
      }

      let stepsByDist = 1;
      if (dist > maxStepPx && dist <= maxStepPx * 24) {
        stepsByDist = Math.ceil(dist / maxStepPx);
      }

      const steps = Math.min(maxSteps, Math.max(stepsByDt, stepsByDist));
      if (steps > 1) {
        const pA = Number.isFinite(prev.pressure) ? prev.pressure : 0.5;
        const pB = Number.isFinite(pt.pressure) ? pt.pressure : pA;
        const txA = prev.tiltX || 0;
        const txB = pt.tiltX || 0;
        const tyA = prev.tiltY || 0;
        const tyB = pt.tiltY || 0;
        const hasBothTs = ta > 0 && tb > ta;
        const ptrType = pt.pointerType || prev.pointerType || 'pen';
        const isFallback = Boolean(prev._pressureFallback || pt._pressureFallback);

        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          const slot = _borrowResampleSlot(usePool, poolCursor++);
          slot.x = prev.x + dx * t;
          slot.y = prev.y + dy * t;
          slot.pressure = pA + (pB - pA) * t;
          slot.tiltX = txA + (txB - txA) * t;
          slot.tiltY = tyA + (tyB - tyA) * t;
          slot.twist = _lerpTwistAngle(prev.twist, pt.twist, t);
          slot.pointerType = ptrType;
          slot.timeStamp = hasBothTs ? (ta + (tb - ta) * t) : (tb || ta || 0);
          slot._pressureFallback = isFallback;
          slot._clusterCount = 1;
          slot._isResampled = true;
          result.push(slot);
        }
      }
    }

    result.push(pt);
    prev = pt;
  }

  return result;
}

