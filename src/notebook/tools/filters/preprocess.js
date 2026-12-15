/**
 * @module notebook/tools/filters/preprocess
 *
 * STAGE 2 — Pre-processing puro su punti grezzi (`rAF` flush):
 *   - Deduplica spaziale adattiva al refresh del digitalizzatore e slegata dallo zoom
 *     di default (`decoupleZoom = true`), opzionalmente accoppiata allo zoom per test A/B
 *   - Fusione opzionale dei micro-cluster nel centroide locale (`enableCentroidMerge`)
 *   - Correzione opzionale del micro-uncino iniziale d'atterraggio (`enableLandingFix`)
 */

import { getAdaptiveDedupMinDistPx } from '../../platform/profiles/capabilities.js';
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

/**
 * Applica deduplica e/o fusione centroide a un batch di punti grezzi del frame rAF
 * rispetto all'ultimo punto grezzo accettato (`lastRawAnchor`) e ritorna l'array
 * filtrato (riutilizzando `out` se fornito).
 */
export function preprocessInputBatch(batch, {
  lastRawAnchor = null,
  pendingInitialPressure = false,
  minDist = 0,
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

  for (let i = 0; i < batch.length; i++) {
    const pt = batch[i];
    if (!pt) continue;
    const isInitialRealPressureRecovery = Boolean(pendingInitialPressure && !pt._pressureFallback);

    if (result.length > 0) {
      const targetPt = result[result.length - 1];
      let mergeAllowed = allowMerge;
      if (mergeAllowed) {
        const prevAnchor = result.length >= 2 ? result[result.length - 2] : lastRawAnchor;
        if (prevAnchor) {
          const vx = targetPt.x - prevAnchor.x;
          const vy = targetPt.y - prevAnchor.y;
          const wx = pt.x - targetPt.x;
          const wy = pt.y - targetPt.y;
          if (vx * wx + vy * wy < 0) {
            mergeAllowed = false;
          }
        }
      }
      if (dedupOrMergeSample(targetPt, pt, minDist, {
        allowMerge: mergeAllowed,
        hardMinDist
      })) {
        continue;
      }
    } else if (lastRawAnchor && !isInitialRealPressureRecovery) {
      // L'ancora appartiene già a frame precedenti committati: non mutarla retroattivamente
      if (dedupOrMergeSample(lastRawAnchor, pt, minDist, {
        allowMerge: false,
        hardMinDist
      })) {
        continue;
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
