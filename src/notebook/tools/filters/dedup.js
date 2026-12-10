/**
 * @module notebook/tools/filters/dedup
 *
 * Logica pura (zero DOM / zero store globale) per la deduplica dei punti
 * coalesced/ripetuti troppo vicini al segnale grezzo (es. campionamento 120/240Hz
 * o campioni sub-pixel ridondanti), adattiva allo zoom sia in zoom-in che zoom-out.
 *
 * Prevede una soglia dura di sovrapposizione spaziale (indipendente dal rumore
 * hardware di pressione) e, sui campioni non ancora committati al canvas, fonde
 * i micro-cluster nel centroide locale (`mergeLocalCentroidPoint`) a zero allocazioni.
 */

import {
  mergeLocalCentroidPoint,
  resolveRelativePhysicalDensity
} from '../../platform/profiles/capabilities.js';

/**
 * Calcola la distanza minima di deduplica in coordinate pagina, scalata con lo
 * zoom corrente (sia in zoom-in > 1x che in zoom-out < 1x) e con il refresh tier
 * del digitizer (`promotion` vs standard).
 */
export function getZoomAwareDedupMinDistPx(profile, {
  refreshTier = 'unknown',
  scale = 1.0,
  physicalDensityRatio = null
} = {}) {
  const baseMin = Number.isFinite(profile?.input?.dedupCoalescedMinDistPx)
    ? profile.input.dedupCoalescedMinDistPx
    : 0;
  if (!(baseMin > 0)) return 0;
  const tierFactor = refreshTier === 'promotion' ? 0.54 : 0.66;
  const safeScale = Number.isFinite(scale) && scale > 0
    ? Math.max(0.25, Math.min(4.0, scale))
    : 1.0;
  const invScale = 1 / safeScale;
  const relPhys = resolveRelativePhysicalDensity(profile?.family || 'desktop', physicalDensityRatio);
  const maxPageDist = (safeScale < 1.0 ? 1.65 : 0.68) * relPhys;
  return Math.round(
    Math.min(maxPageDist, Math.max(0.12 * relPhys, baseMin * tierFactor * invScale * relPhys)) * 1000
  ) / 1000;
}

/**
 * Distanza minima dura di sovrapposizione fisica sotto la quale due campioni
 * sono considerati geometricamente sovrapposti anche in presenza di jitter sulla pressione.
 */
export function getHardOverlapDistPx(minDist) {
  if (!(minDist > 0)) return 0;
  return Math.round(Math.max(0.10, minDist * 0.72) * 1000) / 1000;
}

/**
 * Scarto in distanza + variazione pressione: restituisce `true` se `nextPt`
 * è sotto la soglia dura di sovrapposizione oppure entro `minDist` con `Δp < maxPressureDelta`.
 */
export function shouldDiscardDedupPoint(prevPt, nextPt, minDist, maxPressureDelta = 0.004, hardMinDist = 0) {
  if (!prevPt || !nextPt || !(minDist > 0)) return false;
  const d = Math.hypot(nextPt.x - prevPt.x, nextPt.y - prevPt.y);
  if (hardMinDist > 0 && d < hardMinDist) return true;
  if (d >= minDist) return false;
  const dp = Math.abs((nextPt.pressure || 0) - (prevPt.pressure || 0));
  return dp < maxPressureDelta;
}

/**
 * Valuta se `nextPt` è ridondante rispetto a `targetPt`:
 *   - sotto `hardMinDist` (sovrapposizione dura anche con jitter di pressione) o
 *     entro `minDist` con `Δp < maxPressureDelta`, restituisce `true` (non accodare).
 *   - se `allowMerge` è `true` (campione ancora in batch / non ancora disegnato),
 *     fonde `nextPt` in `targetPt` tramite `mergeLocalCentroidPoint` a zero allocazioni.
 */
export function dedupOrMergeSample(targetPt, nextPt, minDist, {
  allowMerge = true,
  maxPressureDelta = 0.004,
  hardMinDist = getHardOverlapDistPx(minDist)
} = {}) {
  if (!shouldDiscardDedupPoint(targetPt, nextPt, minDist, maxPressureDelta, hardMinDist)) {
    return false;
  }
  if (allowMerge) {
    mergeLocalCentroidPoint(targetPt, nextPt);
  }
  return true;
}
