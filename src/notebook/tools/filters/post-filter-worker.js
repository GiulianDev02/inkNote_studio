/**
 * @module notebook/tools/filters/post-filter-worker
 *
 * Orchestrazione asincrona su thread veloce dedicato per lo Stage 4 post-tratto
 * (smoothing Bézier/Gaussiana/Chebyshev + anti-ondulazione diagonale), separata
 * dal Worker raster delle tile (`render.worker.js`).
 */

import { state } from '../../../shared/core/state.js';
import {
  getPenCapabilities,
  resolveRelativePhysicalDensity
} from '../../platform/profiles/index.js';
import {
  normalizeSmoothingAlgorithm,
  DEFAULT_SMOOTHING_ALGORITHM,
  hasSlowDesktopPenDiagonal
} from './post-smoothing.js';
import {
  DEFAULT_DIAGONAL_WOBBLE_STRENGTH,
  normalizeDiagonalWobbleStrength
} from './diagonal-wobble-filter.js';
import { getInkPipelineConfig } from './pipeline-config.js';
import {
  isRecognitionWorkerAvailable,
  smoothStrokeInFastWorker
} from '../shapes/recognition-worker-client.js';

function _getStrokeSmoothness(stroke, fallback = 0) {
  return (stroke && Number.isFinite(stroke.smoothing)) ? stroke.smoothing : fallback;
}

function _getFilterContextSnapshot() {
  const caps = getPenCapabilities();
  return {
    platformFamily: state.platform?.family || 'desktop',
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
    defaultSmoothing: state.smoothing,
    defaultSmoothingAlgorithm: state.smoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM,
    inkPipeline: getInkPipelineConfig(),
    diagonalWobbleStrength: state.settings?.diagonalWobbleStrength ?? DEFAULT_DIAGONAL_WOBBLE_STRENGTH,
    caps
  };
}

export function isSmoothWorkerAvailable() {
  return isRecognitionWorkerAvailable();
}

/**
 * Prepara il payload serializzabile (con eventuale `cacheKey`) per lo smoothing post-tratto
 * off-thread, o ritorna `null` se lo smoothing/diag-wobble non è applicabile.
 */
export function buildPostSmoothWorkerPayload(stroke, renderContext = null) {
  const pts = stroke?.points;
  if (!Array.isArray(pts) || pts.length < 4 || stroke?.postBaked === true) return null;
  const smoothness = _getStrokeSmoothness(stroke, state.smoothing);
  const captureScale = (Number.isFinite(stroke.captureScale) && stroke.captureScale > 0)
    ? stroke.captureScale
    : 1.0;

  const ctxSnap = renderContext || _getFilterContextSnapshot();
  const enableZoomOutPostSmoothing = ctxSnap.inkPipeline
    ? ctxSnap.inkPipeline.enableZoomOutPostSmoothing !== false
    : true;
  const hasZoomOutCapture = enableZoomOutPostSmoothing && !stroke.isShape && captureScale < 0.90;
  const platform = ctxSnap.platformFamily || 'desktop';
  const algo = normalizeSmoothingAlgorithm(
    stroke.smoothingAlgorithm || ctxSnap.defaultSmoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM
  );
  const enableDiagonalWobbleFilter = ctxSnap.inkPipeline
    ? ctxSnap.inkPipeline.enableDiagonalWobbleFilter !== false
    : true;
  const diagonalWobbleStrength = normalizeDiagonalWobbleStrength(
    ctxSnap.diagonalWobbleStrength !== undefined
      ? ctxSnap.diagonalWobbleStrength
      : state.settings?.diagonalWobbleStrength
  );
  const physicalDensityRatio = ctxSnap.physicalDensityRatio ?? null;
  const needsZeroDiagWobble = !(smoothness > 0.005) &&
    !hasZoomOutCapture &&
    !stroke.isShape &&
    stroke.tool !== 'highlighter' &&
    (!stroke.style || stroke.style === 'solid') &&
    enableDiagonalWobbleFilter &&
    diagonalWobbleStrength > 0 &&
    hasSlowDesktopPenDiagonal(pts, platform, {
      enableDiagonalWobbleFilter: true,
      diagonalWobbleStrength,
      physicalDensityRatio,
      captureScale
    });

  if (!(smoothness > 0.005) && !hasZoomOutCapture && !needsZeroDiagWobble) return null;

  const relPhys = resolveRelativePhysicalDensity(platform, physicalDensityRatio);
  const dwTag = !enableDiagonalWobbleFilter
    ? '|dw0'
    : (diagonalWobbleStrength !== DEFAULT_DIAGONAL_WOBBLE_STRENGTH ? `|dws${diagonalWobbleStrength}` : '');
  const zoTag = enableZoomOutPostSmoothing ? '' : '|zo0';
  const prPct = Math.round(relPhys * 100);
  const prTag = prPct !== 100 ? `|pr${prPct}` : '';
  const cacheKey = `${pts.length}|${Math.round(smoothness * 100)}|${algo}|${platform}|${Math.round(captureScale * 100)}${dwTag}${zoTag}${prTag}`;

  const serializedPts = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    serializedPts[i] = {
      x: p.x,
      y: p.y,
      pressure: p.pressure != null ? p.pressure : 0.5,
      tiltX: p.tiltX || 0,
      tiltY: p.tiltY || 0,
      speed: p.speed || 0,
      pointerType: p.pointerType || 'pen',
      timeStamp: p.timeStamp || 0
    };
  }

  return {
    cacheKey,
    smoothPayload: {
      points: serializedPts,
      smoothness,
      algorithm: algo,
      platform,
      captureScale,
      enableDiagonalWobbleFilter,
      diagonalWobbleStrength,
      enableZoomOutPostSmoothing,
      physicalDensityRatio
    }
  };
}

/**
 * Calcola in background nel thread veloce dedicato i punti smussati post-tratto
 * senza bloccare il main thread né la coda raster delle tile.
 */
export async function schedulePostSmoothStrokeInWorker(stroke, renderContext = null) {
  const built = buildPostSmoothWorkerPayload(stroke, renderContext);
  if (!built) return null;
  const { cacheKey, smoothPayload } = built;

  try {
    if (!isRecognitionWorkerAvailable()) return null;
    const points = await smoothStrokeInFastWorker(smoothPayload);
    if (!Array.isArray(points)) return null;
    return { cacheKey, points };
  } catch {
    return null;
  }
}
