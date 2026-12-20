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
  enableLiveFoldbackGuard: true,
  enableDiagonalWobbleFilter: true,
  enableTiltSmoothing: true,

  // Rendering live & finale
  enablePrediction: true,
  enableHoverPrediction: true,

  // Stage 4: Post-writing smoothing (solo tratti precedenti / legacy & zoom-out) & collinear compaction
  enablePostSmoothing: true,
  enableZoomOutPostSmoothing: true,
  enablePostCompaction: true,

  // Test A/B rendering: riempimento unico trapezi + cerchi invece del nastro chiuso
  useQuadCircleFill: false,

  // Solo visualizzazione: attacco dinamico della penna modulato da velocità e salita pressione
  enableDynamicEntryTaper: false,

  // Diagnostica A/B: disabilita tutti i filtri grafici mostrando i punti grezzi salvati
  disableVisualFilters: false
});

export const INK_PIPELINE_KEYS = Object.freeze(Object.keys(DEFAULT_INK_PIPELINE_CONFIG));

// Flag della pipeline che influenzano davvero il rendering dei tratti già salvati.
// Tutti gli altri agiscono solo su cattura live, compattazione al rilascio o anteprima temporanea.
export const RENDER_AFFECTING_PIPELINE_KEYS = Object.freeze([
  'enablePostSmoothing',
  'enableZoomOutPostSmoothing',
  'enableDiagonalWobbleFilter',
  'useQuadCircleFill',
  'enableDynamicEntryTaper',
  'disableVisualFilters'
]);

export function getChangedRenderPipelineKeys(beforePipe, nextPipe) {
  const prev = beforePipe && typeof beforePipe === 'object' ? beforePipe : null;
  const next = nextPipe && typeof nextPipe === 'object' ? nextPipe : DEFAULT_INK_PIPELINE_CONFIG;
  if (!prev) return [...RENDER_AFFECTING_PIPELINE_KEYS];
  const prevNorm = normalizeInkPipelineConfig(prev);
  const nextNorm = normalizeInkPipelineConfig(next);
  const diff = [];
  for (let i = 0; i < RENDER_AFFECTING_PIPELINE_KEYS.length; i++) {
    const key = RENDER_AFFECTING_PIPELINE_KEYS[i];
    if (prevNorm[key] !== nextNorm[key]) diff.push(key);
  }
  return diff;
}

export function normalizeInkPipelineConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    enableDedup: src.enableDedup !== false,
    enableCentroidMerge: src.enableCentroidMerge !== false,
    enableBaseMicroJitterFilter: src.enableBaseMicroJitterFilter !== false,
    enableLandingFix: src.enableLandingFix !== false,
    decoupleZoom: src.decoupleZoom !== false,
    enableLiveFoldbackGuard: src.enableLiveFoldbackGuard !== false,
    enableDiagonalWobbleFilter: src.enableDiagonalWobbleFilter !== false,
    enableTiltSmoothing: src.enableTiltSmoothing !== false,
    enablePrediction: src.enablePrediction !== false,
    enableHoverPrediction: src.enableHoverPrediction !== false,
    enablePostSmoothing: src.enablePostSmoothing !== false,
    enableZoomOutPostSmoothing: src.enableZoomOutPostSmoothing !== false,
    enablePostCompaction: src.enablePostCompaction !== false,
    useQuadCircleFill: src.useQuadCircleFill === true,
    enableDynamicEntryTaper: src.enableDynamicEntryTaper === true,
    disableVisualFilters: src.disableVisualFilters === true
  };
}

let _cachedBaseRef = null;
let _cachedNormalized = null;

export function getInkPipelineConfig(override = null) {
  const base = state.settings?.inkPipeline || DEFAULT_INK_PIPELINE_CONFIG;
  if (!override || typeof override !== 'object') {
    if (base === _cachedBaseRef && _cachedNormalized) {
      return _cachedNormalized;
    }
    const normalized = Object.freeze(normalizeInkPipelineConfig(base));
    _cachedBaseRef = base;
    _cachedNormalized = normalized;
    return normalized;
  }
  return normalizeInkPipelineConfig({ ...base, ...override });
}
