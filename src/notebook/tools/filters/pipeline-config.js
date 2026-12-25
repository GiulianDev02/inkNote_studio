/**
 * @module notebook/tools/filters/pipeline-config
 *
 * Configurazione centralizzata a 4 stadi della pipeline di scrittura, con flag
 * booleani indipendenti per abilitare/disabilitare manualmente ogni singolo modulo
 * durante test A/B o diagnostica.
 */

import { state } from '../../../shared/core/state.js';

export const DEFAULT_INK_PIPELINE_CONFIG = Object.freeze({
  // Solo per confronti espliciti in modalità sviluppatore.
  useLegacyLiveFilters: false,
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
  enableExtendedFoldbackGuard: false,
  enableDiagonalWobbleFilter: false,
  enableTiltSmoothing: true,

  // Rendering live & finale
  enablePrediction: false,
  enableHoverPrediction: false,

  // Stage 4: Post-writing smoothing (solo tratti precedenti / legacy & zoom-out) & collinear compaction
  enablePostSmoothing: true,
  enableZoomOutPostSmoothing: true,
  enablePostCompaction: true,

  // Solo visualizzazione: uniformazione dello spessore calcolato lungo il tratto
  enableWidthSmoothing: true,
  enableSpeedWidthModulation: true,
  enableDirectionalNib: true,
  enableLivePenTailRedraw: false,

  // Modalità riempimento per Penna e Stilografica: 'continuous' | 'quadCircle' | 'hybrid'
  // `useQuadCircleFill` resta sincronizzato per retrocompatibilità con vecchie preferenze/test.
  inkFillMode: 'quadCircle',
  useQuadCircleFill: true,

  // Solo visualizzazione: attacco dinamico della penna modulato da velocità e salita pressione
  enableDynamicEntryTaper: false,

  // Diagnostica A/B: disabilita tutti i filtri grafici mostrando i punti grezzi salvati
  disableVisualFilters: false
});

export const INK_FILL_MODES = Object.freeze(['continuous', 'quadCircle', 'hybrid']);

export function normalizeInkFillMode(value, legacyQuadCircle = undefined) {
  if (value === 'continuous' || value === 'quadCircle' || value === 'hybrid') {
    return value;
  }
  if (legacyQuadCircle === false) return 'continuous';
  return 'quadCircle';
}

export function resolveEffectiveInkFillMode(opts, pipeCfg) {
  if (opts?.inkFillMode === 'continuous' || opts?.inkFillMode === 'quadCircle' || opts?.inkFillMode === 'hybrid') {
    return opts.inkFillMode;
  }
  if (opts?.useQuadCircleFill !== undefined) {
    return opts.useQuadCircleFill ? 'quadCircle' : 'continuous';
  }
  return normalizeInkFillMode(pipeCfg?.inkFillMode, pipeCfg?.useQuadCircleFill);
}

export const DEFAULT_WIDTH_SMOOTHING_STRENGTH = 35;

export function normalizeWidthSmoothingStrength(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_WIDTH_SMOOTHING_STRENGTH;
  }
  return Math.max(0, Math.min(100, Math.round(value)));
}

function _resolveWidthSmoothParams(strengthPct, isZoomOut) {
  const pct = normalizeWidthSmoothingStrength(strengthPct);
  if (pct <= 0) return null;
  const alpha = pct <= 35
    ? 0.15 * (pct / 35)
    : 0.15 + 0.17 * ((pct - 35) / 65);
  const center = 1 - 2 * alpha;
  const basePasses = pct <= 45 ? 1 : (pct <= 75 ? 2 : 4);
  return {
    alpha,
    center,
    totalPasses: isZoomOut ? basePasses + 1 : basePasses
  };
}

/**
 * Uniforma in-place gli spessori interni `[startIdx..endIdx]` con filtro simmetrico
 * a fase zero `[alpha, 1 - 2*alpha, alpha]`.
 * Al valore predefinito `35%` riproduce esattamente il vecchio `[0.15, 0.70, 0.15]`
 * (1 passata a zoom normale, 2 in zoom-out `< 0.90`).
 */
export function applyStrokeWidthSmoothing(
  widths,
  startIdx,
  endIdx,
  strengthPct = DEFAULT_WIDTH_SMOOTHING_STRENGTH,
  minRenderWidth = 0.28,
  isZoomOut = false
) {
  if (!widths || startIdx > endIdx || startIdx < 1 || endIdx >= widths.length - 1) return;
  const params = _resolveWidthSmoothParams(strengthPct, isZoomOut);
  if (!params) return;

  const { alpha, center, totalPasses } = params;
  for (let wp = 0; wp < totalPasses; wp++) {
    let prevW = widths[startIdx - 1];
    for (let i = startIdx; i <= endIdx; i++) {
      const currW = widths[i];
      const nextW = widths[i + 1];
      const sw = prevW * alpha + currW * center + nextW * alpha;
      widths[i] = sw > minRenderWidth ? sw : minRenderWidth;
      prevW = currW;
    }
  }
}

/**
 * Uniforma in-place le pressioni interne `[startIdx..endIdx]` (sola visualizzazione matita)
 * con lo stesso filtro simmetrico a fase zero di `applyStrokeWidthSmoothing`, preservando `[0.005..1]`.
 */
export function applyStrokePressureSmoothing(
  pressures,
  startIdx,
  endIdx,
  strengthPct = DEFAULT_WIDTH_SMOOTHING_STRENGTH,
  isZoomOut = false
) {
  if (!pressures || startIdx > endIdx || startIdx < 1 || endIdx >= pressures.length - 1) return;
  const params = _resolveWidthSmoothParams(strengthPct, isZoomOut);
  if (!params) return;

  const { alpha, center, totalPasses } = params;
  for (let wp = 0; wp < totalPasses; wp++) {
    let prevP = pressures[startIdx - 1];
    for (let i = startIdx; i <= endIdx; i++) {
      const currP = pressures[i];
      const nextP = pressures[i + 1];
      const sp = prevP * alpha + currP * center + nextP * alpha;
      pressures[i] = sp < 0.005 ? 0.005 : (sp > 1.0 ? 1.0 : sp);
      prevP = currP;
    }
  }
}

export const INK_PIPELINE_KEYS = Object.freeze(Object.keys(DEFAULT_INK_PIPELINE_CONFIG));

// Flag della pipeline che influenzano davvero il rendering dei tratti già salvati.
// Tutti gli altri agiscono solo su cattura live, compattazione al rilascio o anteprima temporanea.
export const RENDER_AFFECTING_PIPELINE_KEYS = Object.freeze([
  'enablePostSmoothing',
  'enableZoomOutPostSmoothing',
  'enableDiagonalWobbleFilter',
  'enableWidthSmoothing',
  'enableSpeedWidthModulation',
  'enableDirectionalNib',
  'inkFillMode',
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
  const inkFillMode = normalizeInkFillMode(src.inkFillMode, src.useQuadCircleFill);
  return {
    useLegacyLiveFilters: src.useLegacyLiveFilters === true,
    enableDedup: src.enableDedup !== false,
    enableCentroidMerge: src.enableCentroidMerge !== false,
    enableBaseMicroJitterFilter: src.enableBaseMicroJitterFilter !== false,
    enableLandingFix: src.enableLandingFix !== false,
    decoupleZoom: src.decoupleZoom !== false,
    enableLiveFoldbackGuard: src.enableLiveFoldbackGuard !== false,
    enableExtendedFoldbackGuard: src.enableExtendedFoldbackGuard === true,
    enableDiagonalWobbleFilter: src.enableDiagonalWobbleFilter === true,
    enableTiltSmoothing: src.enableTiltSmoothing !== false,
    enablePrediction: src.enablePrediction === true,
    enableHoverPrediction: src.enableHoverPrediction === true,
    enablePostSmoothing: src.enablePostSmoothing !== false,
    enableZoomOutPostSmoothing: src.enableZoomOutPostSmoothing !== false,
    enablePostCompaction: src.enablePostCompaction !== false,
    enableWidthSmoothing: src.enableWidthSmoothing !== false,
    enableSpeedWidthModulation: src.enableSpeedWidthModulation !== false,
    enableDirectionalNib: src.enableDirectionalNib !== false,
    enableLivePenTailRedraw: src.enableLivePenTailRedraw === true,
    inkFillMode,
    useQuadCircleFill: inkFillMode === 'quadCircle',
    enableDynamicEntryTaper: src.enableDynamicEntryTaper === true,
    disableVisualFilters: src.disableVisualFilters === true
  };
}

// Keep old settings for controlled comparisons. Never implicitly turn them
// on when opening a notebook or importing preferences from a previous build.
export function resolveActivePipeline(raw, developer = false) {
  const active = normalizeInkPipelineConfig(raw);
  if (!developer || !active.useLegacyLiveFilters) {
    active.useLegacyLiveFilters = false;
    active.enableCentroidMerge = false;
    active.enableBaseMicroJitterFilter = false;
    active.enableLandingFix = false;
    active.enableLiveFoldbackGuard = false;
    active.enableExtendedFoldbackGuard = false;
    active.enableDiagonalWobbleFilter = false;
    active.enableLivePenTailRedraw = false;
  }
  return active;
}

let _cachedBaseRef = null;
let _cachedDeveloper = false;
let _cachedNormalized = null;

export function getInkPipelineConfig(override = null) {
  const base = state.settings?.inkPipeline || DEFAULT_INK_PIPELINE_CONFIG;
  const developer = state.settings?.showDeveloperOptions === true;
  if (base !== _cachedBaseRef || developer !== _cachedDeveloper || !_cachedNormalized) {
    _cachedNormalized = Object.freeze(resolveActivePipeline(base, developer));
    _cachedBaseRef = base;
    _cachedDeveloper = developer;
  }
  return override && typeof override === 'object'
    ? resolveActivePipeline({ ...base, ...override }, developer)
    : _cachedNormalized;
}
