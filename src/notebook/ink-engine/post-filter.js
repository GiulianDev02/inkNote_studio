/**
 * @module notebook/ink-engine/post-filter
 *
 * STAGE 4 — Post-Writing Smoothing (post-`pointerup` non distruttivo):
 *   - Orchestrazione dell'ammissibilità e del calcolo asincrono di `_postSmoothCache`
 *   - Separato dallo Stage 3 live: i punti grezzi in `stroke.points` restano intatti 1:1
 */

import {
  SMOOTHING_ALGORITHMS,
  DEFAULT_SMOOTHING_ALGORITHM,
  normalizeSmoothingAlgorithm,
  buildGaussianSmoothedPoints,
  classifyStrokeIntent,
  fitHybridGoodNotesStroke,
  fitPolynomialStroke,
  computePostSmoothedPoints,
  getPostSmoothedStrokePoints
} from '../tools/filters/post-smoothing.js';
import { compactStrokePointsPostWrite } from './post-compaction.js';
import { getInkPipelineConfig } from './pipeline-config.js';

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
  enablePostSmoothing = null
} = {}) {
  if (snapped || !stroke || !Array.isArray(stroke.points) || stroke.points.length < 4) {
    return false;
  }
  const enabled = enablePostSmoothing != null
    ? Boolean(enablePostSmoothing)
    : getInkPipelineConfig().enablePostSmoothing;
  if (!enabled) return false;
  if (stroke.tool === 'highlighter') return false;
  if (stroke.style && stroke.style !== 'solid') return false;
  const hasZoomOutCapture = !stroke.isShape &&
    Number.isFinite(stroke.captureScale) &&
    stroke.captureScale > 0 &&
    stroke.captureScale < 0.90;
  if (!(smoothness > 0.005) && !hasZoomOutCapture) return false;
  return Boolean(isWorkerAvailable);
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
