/**
 * @module notebook/tools/filters/pipeline-config
 *
 * Configurazione centralizzata a 4 stadi della pipeline di scrittura, con flag
 * booleani indipendenti per abilitare/disabilitare manualmente ogni singolo modulo
 * durante test A/B o diagnostica.
 */

import { state } from '../../../shared/core/state.js';

export const DEFAULT_INK_PIPELINE_CONFIG = Object.freeze({
  // Stage 2: Pre-processing
  enableDedup: true,
  enableCentroidMerge: true,
  // Stage 2.5: Filtro base anti-jitter pre-live
  enableBaseMicroJitterFilter: true,
  enableLandingFix: true,

  // Uniforma soglie e risposta allo schermo fisico (qualsiasi zoom)
  decoupleZoom: true,

  // Stage 3: Live filtering (zero lookahead)
  enableLiveSpatialFilter: true,
  enableLiveFoldbackGuard: true,
  enableDiagonalWobbleFilter: true,
  enablePressureSmoothing: true,
  enableTiltSmoothing: true,

  // Rendering live & finale
  enablePrediction: true,
  enableHoverPrediction: true,
  enableSplineCurves: true,

  // Stage 4: Post-writing smoothing (solo tratti precedenti / legacy & zoom-out) & collinear compaction
  enablePostSmoothing: true,
  enableZoomOutPostSmoothing: true,
  enablePostCompaction: true,

  // Diagnostica A/B: disabilita tutti i filtri grafici mostrando i punti grezzi salvati
  disableVisualFilters: false
});

export const INK_PIPELINE_KEYS = Object.freeze(Object.keys(DEFAULT_INK_PIPELINE_CONFIG));

export function normalizeInkPipelineConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    enableDedup: src.enableDedup !== false,
    enableCentroidMerge: src.enableCentroidMerge !== false,
    enableBaseMicroJitterFilter: src.enableBaseMicroJitterFilter !== false,
    enableLandingFix: src.enableLandingFix !== false,
    decoupleZoom: src.decoupleZoom !== false,
    enableLiveSpatialFilter: src.enableLiveSpatialFilter !== false,
    enableLiveFoldbackGuard: src.enableLiveFoldbackGuard !== false,
    enableDiagonalWobbleFilter: src.enableDiagonalWobbleFilter !== false,
    enablePressureSmoothing: src.enablePressureSmoothing !== false,
    enableTiltSmoothing: src.enableTiltSmoothing !== false,
    enablePrediction: src.enablePrediction !== false,
    enableHoverPrediction: src.enableHoverPrediction !== false,
    enableSplineCurves: src.enableSplineCurves !== false,
    enablePostSmoothing: src.enablePostSmoothing !== false,
    enableZoomOutPostSmoothing: src.enableZoomOutPostSmoothing !== false,
    enablePostCompaction: src.enablePostCompaction !== false,
    disableVisualFilters: src.disableVisualFilters === true
  };
}

export function getInkPipelineConfig(override = null) {
  const base = state.settings?.inkPipeline || DEFAULT_INK_PIPELINE_CONFIG;
  if (!override || typeof override !== 'object') {
    return normalizeInkPipelineConfig(base);
  }
  return normalizeInkPipelineConfig({ ...base, ...override });
}
