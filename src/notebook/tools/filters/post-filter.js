/**
 * @module notebook/tools/filters/post-filter
 *
 * STAGE 4 — Post-Writing Smoothing (post-`pointerup` non distruttivo):
 *   - Orchestrazione dell'ammissibilità e consolidamento (`postBaked`)
 *   - Separato dallo Stage 3 live: i punti grezzi restano intatti 1:1 fino al commit finale
 */

import {
  SMOOTHING_ALGORITHMS,
  DEFAULT_SMOOTHING_ALGORITHM,
  normalizeSmoothingAlgorithm,
  buildGaussianSmoothedPoints,
  hasSlowDesktopPenDiagonal,
  classifyStrokeIntent,
  fitHybridGoodNotesStroke,
  fitPolynomialStroke,
  computePostSmoothedPoints,
  getPostSmoothedStrokePoints
} from './post-smoothing.js';
import {
  DEFAULT_DIAGONAL_WOBBLE_STRENGTH,
  normalizeDiagonalWobbleStrength
} from './diagonal-wobble-filter.js';
import { compactStrokePointsPostWrite } from './post-compaction.js';
import { getInkPipelineConfig } from './pipeline-config.js';
import { getStrokeBaseSize } from '../../render/canvas-helpers.js';

export function shouldCompactPostStroke(stroke, {
  snapped = false,
  enablePostCompaction = null
} = {}) {
  if (snapped || !stroke || stroke.isShape || !Array.isArray(stroke.points) || stroke.points.length < 6) {
    return false;
  }
  const enabled = enablePostCompaction != null
    ? Boolean(enablePostCompaction)
    : getInkPipelineConfig().enablePostCompaction;
  return Boolean(enabled);
}

export function shouldOffloadPostSmoothing(stroke, {
  snapped = false,
  smoothness = 0,
  isWorkerAvailable = true,
  enableZoomOutPostSmoothing = null,
  enableDiagonalWobbleFilter = null,
  diagonalWobbleStrength = DEFAULT_DIAGONAL_WOBBLE_STRENGTH,
  platformFamily = 'desktop',
  physicalDensityRatio = null
} = {}) {
  if (snapped || !stroke || stroke.postBaked === true || !Array.isArray(stroke.points) || stroke.points.length < 4) {
    return false;
  }
  if (stroke.tool === 'highlighter') return false;
  if (stroke.style && stroke.style !== 'solid') return false;
  const pipeCfg = getInkPipelineConfig();
  const zoomOutEnabled = enableZoomOutPostSmoothing != null
    ? Boolean(enableZoomOutPostSmoothing)
    : pipeCfg.enableZoomOutPostSmoothing !== false;
  const hasZoomOutCapture = zoomOutEnabled &&
    !stroke.isShape &&
    Number.isFinite(stroke.captureScale) &&
    stroke.captureScale > 0 &&
    stroke.captureScale < 0.90;
  const diagEnabled = enableDiagonalWobbleFilter != null
    ? Boolean(enableDiagonalWobbleFilter)
    : pipeCfg.enableDiagonalWobbleFilter !== false;
  const diagStrength = normalizeDiagonalWobbleStrength(diagonalWobbleStrength);
  const needsZeroDiagWobble = !(smoothness > 0.005) &&
    !hasZoomOutCapture &&
    !stroke.isShape &&
    diagEnabled &&
    diagStrength > 0 &&
    hasSlowDesktopPenDiagonal(stroke.points, platformFamily, {
      enableDiagonalWobbleFilter: diagEnabled,
      diagonalWobbleStrength: diagStrength,
      physicalDensityRatio,
      captureScale: stroke.captureScale || 1.0
    });
  if (!(smoothness > 0.005) && !hasZoomOutCapture && !needsZeroDiagWobble) return false;
  return Boolean(isWorkerAvailable);
}

export const SYNC_FAST_COMMIT_MAX_POINTS = 120;
export const SYNC_FAST_COMMIT_MAX_CANDIDATES = 32;
export const SYNC_FAST_COMMIT_MAX_CANDIDATE_POINTS = 1200;

/**
 * Stabilisce se un tratto normale rientra nel budget sub-millisecondo per il
 * commit sincrono a passaggio singolo su main thread (riconoscimento/smoothing
 * + stamp immediato sulle tile), riservando i Worker ai soli tratti complessi/pesanti.
 */
export function shouldRunSyncFastCommit({
  pointCount = 0,
  candidateCount = 0,
  candidatePointCount = 0
} = {}) {
  if (!Number.isFinite(pointCount) || pointCount < 0) return false;
  if (pointCount > SYNC_FAST_COMMIT_MAX_POINTS) return false;
  if (Number.isFinite(candidateCount) && candidateCount > SYNC_FAST_COMMIT_MAX_CANDIDATES) {
    return false;
  }
  if (Number.isFinite(candidatePointCount) && candidatePointCount > SYNC_FAST_COMMIT_MAX_CANDIDATE_POINTS) {
    return false;
  }
  return true;
}

/**
 * Consolida in modo definitivo i punti smussati dello Stage 4 dentro `stroke.points`,
 * applicando subito dopo la compattazione collineare leggera per evitare gonfiamento
 * da ricampionamento Bézier/Chebyshev e impostando `stroke.postBaked = true` per
 * impedire qualsiasi ricalcolo futuro alla riapertura, zoom o export PDF.
 */
export function bakePostSmoothedPoints(stroke, smoothedPoints, {
  enablePostCompaction = null,
  postCompactionOpts = null
} = {}) {
  const rawPts = stroke?.points;
  if (!stroke || !Array.isArray(rawPts) || rawPts.length === 0) {
    return { points: rawPts, changed: false };
  }
  let nextPts = (Array.isArray(smoothedPoints) && smoothedPoints.length > 0)
    ? smoothedPoints
    : rawPts;
  const compactEnabled = enablePostCompaction != null
    ? Boolean(enablePostCompaction)
    : getInkPipelineConfig().enablePostCompaction;
  if (compactEnabled && !stroke.isShape && nextPts.length >= 6) {
    nextPts = compactStrokePointsPostWrite(nextPts, {
      captureScale: stroke.captureScale || 1.0,
      strokeSize: getStrokeBaseSize(stroke),
      ...(postCompactionOpts || {})
    });
  }
  const changed = nextPts !== rawPts;
  stroke.points = nextPts;
  stroke.postBaked = true;
  return { points: nextPts, changed };
}

export {
  SMOOTHING_ALGORITHMS,
  DEFAULT_SMOOTHING_ALGORITHM,
  normalizeSmoothingAlgorithm,
  buildGaussianSmoothedPoints,
  classifyStrokeIntent,
  fitHybridGoodNotesStroke,
  fitPolynomialStroke,
  computePostSmoothedPoints,
  getPostSmoothedStrokePoints,
  compactStrokePointsPostWrite
};
