/**
 * @module notebook/render/render-worker-client
 *
 * Dispatcher asincrono verso `render.worker.js` (`?worker&inline`) con:
 *   - Coda seriale a priorità per non saturare la CPU dual-core di Surface Go 1
 *   - Pausa e cancellazione immediata durante la scrittura live (`state.isDrawing`)
 *   - Pre-warm a micro-batch dei tratti per pagine adiacenti e post-zoom
 *   - Rilascio sicuro degli `ImageBitmap` scartati + fallback trasparente su main thread
 */

import RenderWorker from './render.worker.js?worker&inline';
import { state, viewport } from '../../shared/core/state.js';
import {
  getDeviceProfile,
  getPenCapabilities,
  getStartupDevicePerfTier,
  getTierPipelineConfig,
  resolveRelativePhysicalDensity
} from '../platform/profiles/index.js';
import { isPaperDark, PAGE_WIDTH, PAGE_HEIGHT } from './canvas-helpers.js';
import {
  isWorkerOffscreenSupported,
  createCanvasSurface,
  releaseCanvasSurface,
  canvasSurfaceToWebpBlob,
  THUMBNAIL_WEBP_QUALITY
} from './canvas-factory.js';
import { planVisibleTiles, resolveTileLodBand } from '../ink-engine/tile-math.js';
import {
  ensurePageTileMeta,
  getTileRevisionTokens,
  installCachedTile,
  shouldRenderTileInWorker
} from '../ink-engine/tile-cache.js';
import {
  getPageOverviewTargetDpr,
  shouldRenderPageOverviewInWorker,
  installCachedPageOverview
} from '../ink-engine/page-overview-cache.js';
import { collectTileStrokes, encodeTileBatchStrokes } from '../ink-engine/tile-renderer.js';
import {
  normalizeSmoothingAlgorithm,
  DEFAULT_SMOOTHING_ALGORITHM,
  DEFAULT_LEGACY_SMOOTHING_STRENGTH,
  hasSlowDesktopPenDiagonal
} from '../tools/filters/post-smoothing.js';
import {
  isRecognitionWorkerAvailable,
  smoothStrokeInFastWorker
} from '../tools/shapes/recognition-worker-client.js';
import {
  DEFAULT_DIAGONAL_WOBBLE_STRENGTH,
  normalizeDiagonalWobbleStrength
} from '../ink-engine/diagonal-wobble-filter.js';
import { getInkPipelineConfig } from '../ink-engine/pipeline-config.js';
import { paintLibraryThumbnailOntoSurface } from '../../library/library-thumbnail-core.js';
import {
  getTilePrewarmBatchSize,
  mergeTileJobCompletions,
  supersedeTileJobsForBand,
  supersedeJobsForKind,
  pruneTileJobs,
  insertTileJobByPriority,
  requeueTileJobFront,
  drainTileQueueCallbacks
} from './render-worker-queue.js';

export { getTilePrewarmBatchSize };

function _getStrokeSmoothness(stroke, fallback = 0) {
  return (stroke && Number.isFinite(stroke.smoothing)) ? stroke.smoothing : fallback;
}

// Micro-batch adattivi al tier hardware: pausa di scrittura snella (220ms) per
// riprendere rapidamente appena l'utente solleva la stilo.
const RESUME_DELAY_MS = 220;
const MAX_WORKER_CONSECUTIVE_FAILURES = 3;
const WORKER_RETRY_BACKOFF_MS = 2500;

let _worker = null;
let _workerFailed = false;
let _workerFailCount = 0;
let _workerRetryAfterTs = 0;
let _nextId = 1;
const _pending = new Map();

let _pausedForDrawing = false;
let _drawResumeTimer = null;
let _scheduleDelayTimer = null;
let _scheduleDelayDueAt = Infinity;
let _prewarmGen = 0;
let _cancelGen = 0;

/** @type {Array<object>} */
const _prewarmQueue = [];
let _activePrewarmJob = null;
let _prewarmActive = false;

function _isWorkerInRetryBackoff() {
  return _workerRetryAfterTs > 0 && Date.now() < _workerRetryAfterTs;
}

function _clearDrawResumeTimer() {
  if (_drawResumeTimer !== null) {
    clearTimeout(_drawResumeTimer);
    _drawResumeTimer = null;
  }
}

function _clearScheduleDelayTimer() {
  if (_scheduleDelayTimer !== null) {
    clearTimeout(_scheduleDelayTimer);
    _scheduleDelayTimer = null;
    _scheduleDelayDueAt = Infinity;
  }
}

function _flushDrainedCallbacks(activeJob = null) {
  const callbacks = drainTileQueueCallbacks(_prewarmQueue, activeJob);
  for (let i = 0; i < callbacks.length; i++) {
    const item = callbacks[i];
    try { item.fn(item.page, item.applied); } catch {}
  }
}

function _getWorker(requireOffscreen = true) {
  if (_workerFailed || _isWorkerInRetryBackoff()) return null;
  if (typeof Worker === 'undefined') {
    _workerFailed = true;
    return null;
  }
  if (requireOffscreen && !isWorkerOffscreenSupported()) {
    return null;
  }
  if (_worker) return _worker;
  try {
    const instance = new RenderWorker();
    _worker = instance;
    instance.onmessage = (e) => {
      if (_worker !== instance) {
        _releaseResultBitmaps(e.data?.result);
        return;
      }
      const { id, ok, result, error } = e.data || {};
      if (ok) {
        _workerFailCount = 0;
        _workerRetryAfterTs = 0;
      }
      const entry = _pending.get(id);
      if (!entry) {
        _releaseResultBitmaps(result);
        return;
      }
      _pending.delete(id);
      if (ok) entry.resolve(result);
      else entry.reject(new Error(error || 'render worker error'));
    };
    instance.onerror = (e) => {
      console.warn('[render-worker] Worker error, fallback temporaneo main thread:', e.message || e);
      try { instance.terminate(); } catch {}
      if (_worker === instance) {
        _worker = null;
      }
      const err = new Error(e.message || 'render worker fatal error');
      for (const p of _pending.values()) p.reject(err);
      _pending.clear();
      _workerFailCount += 1;
      if (_workerFailCount >= MAX_WORKER_CONSECUTIVE_FAILURES) {
        _workerFailed = true;
        _workerRetryAfterTs = 0;
      } else {
        _workerRetryAfterTs = Date.now() + WORKER_RETRY_BACKOFF_MS * _workerFailCount;
      }
      _cancelGen++;
      _flushDrainedCallbacks(_activePrewarmJob);
      _activePrewarmJob = null;
    };
    return instance;
  } catch (err) {
    console.warn('[render-worker] Worker non disponibile, fallback main thread:', err);
    _workerFailed = true;
    return null;
  }
}

export function isSmoothWorkerAvailable() {
  return isRecognitionWorkerAvailable() || (!_workerFailed && !_isWorkerInRetryBackoff() && typeof Worker !== 'undefined');
}

export function isTileWorkerAvailable() {
  return isWorkerOffscreenSupported() && !_workerFailed && !_isWorkerInRetryBackoff() && typeof Worker !== 'undefined';
}

export function getPrewarmCancelGen() {
  return _cancelGen;
}

function _releaseResultBitmaps(result) {
  if (!Array.isArray(result)) return;
  for (let i = 0; i < result.length; i++) {
    const item = result[i];
    if (!item) continue;
    if (item.bitmap) releaseCanvasSurface(item.bitmap);
    if (item.inkBitmap) releaseCanvasSurface(item.inkBitmap);
    if (item.hlBitmap) releaseCanvasSurface(item.hlBitmap);
  }
}

function _callWorker(type, payload, requireOffscreen = true, transfer = undefined) {
  const worker = _getWorker(requireOffscreen);
  if (!worker) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const id = _nextId++;
    _pending.set(id, { resolve, reject });
    try {
      if (Array.isArray(transfer) && transfer.length > 0) {
        worker.postMessage({ id, type, ...payload }, transfer);
      } else {
        worker.postMessage({ id, type, ...payload });
      }
    } catch (err) {
      _pending.delete(id);
      reject(err);
    }
  });
}

function _getRenderContextSnapshot() {
  const caps = getPenCapabilities();
  return {
    platformFamily: state.platform?.family || 'desktop',
    isIOS: state.platform?.family === 'ios',
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
    defaultSmoothing: state.smoothing,
    defaultSmoothingAlgorithm: state.smoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM,
    inkPipeline: getInkPipelineConfig(),
    diagonalWobbleStrength: state.settings?.diagonalWobbleStrength ?? DEFAULT_DIAGONAL_WOBBLE_STRENGTH,
    legacySmoothingStrength: state.settings?.legacySmoothingStrength ?? DEFAULT_LEGACY_SMOOTHING_STRENGTH,
    caps,
    perfTier: caps?.perfTier || 'balanced'
  };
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

  const ctxSnap = renderContext || _getRenderContextSnapshot();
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
 * Calcola in background nel Web Worker i punti smussati post-tratto
 * (Ibrido Bézier, Gaussiana OneNote o Polinomio di Chebyshev) senza bloccare il main thread.
 */
export async function schedulePostSmoothStrokeInWorker(stroke, renderContext = null) {
  const built = buildPostSmoothWorkerPayload(stroke, renderContext);
  if (!built) return null;
  const { cacheKey, smoothPayload } = built;

  try {
    let points = null;
    if (isRecognitionWorkerAvailable()) {
      points = await smoothStrokeInFastWorker(smoothPayload);
    }
    if (!Array.isArray(points)) {
      points = await _callWorker('smoothStroke', smoothPayload, false);
    }
    if (!Array.isArray(points)) return null;
    return { cacheKey, points };
  } catch {
    return null;
  }
}

/**
 * Sospende immediatamente il pre-warm in background mentre l'utente disegna,
 * incrementando il generation token per scartare batch obsoleti al ritorno.
 */
export function setRenderWorkerDrawingPaused(paused) {
  _clearDrawResumeTimer();
  if (paused) {
    _clearScheduleDelayTimer();
    _pausedForDrawing = true;
    _prewarmGen++;
    return;
  }
  _drawResumeTimer = setTimeout(() => {
    _drawResumeTimer = null;
    if (state.isDrawing || state.currentStroke) return;
    _pausedForDrawing = false;
    _clearScheduleDelayTimer();
    _drainPrewarmQueue();
  }, RESUME_DELAY_MS);
}

/**
 * Svuota la coda di pre-warm (es. al cambio quaderno o reset pool).
 */
export function cancelBackgroundPagePrewarm() {
  _prewarmGen++;
  _cancelGen++;
  _clearDrawResumeTimer();
  _clearScheduleDelayTimer();
  if (!state.isDrawing && !state.currentStroke) {
    _pausedForDrawing = false;
  }
  if (_activePrewarmJob) {
    _activePrewarmJob.superseded = true;
    _activePrewarmJob.onComplete = null;
  }
  _prewarmQueue.length = 0;
}

export function pruneRenderWorkerJobs(predicate) {
  const callbacks = pruneTileJobs(_prewarmQueue, _activePrewarmJob, predicate);
  for (let i = 0; i < callbacks.length; i++) {
    const item = callbacks[i];
    try { item.fn(item.page, item.applied); } catch {}
  }
  return callbacks.length;
}

export function hasPendingTileJobsForPage(page) {
  if (!page) return false;
  if (_activePrewarmJob && !_activePrewarmJob.superseded && _activePrewarmJob.page === page) {
    return true;
  }
  for (let i = 0; i < _prewarmQueue.length; i++) {
    const j = _prewarmQueue[i];
    if (j && !j.superseded && j.page === page) return true;
  }
  return false;
}

function _enqueuePrewarmTimer(delayMs) {
  if (_pausedForDrawing || state.isDrawing) return;
  const safeDelay = Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0;
  if (safeDelay <= 0) {
    _clearScheduleDelayTimer();
    _drainPrewarmQueue();
    return;
  }
  const dueAt = Date.now() + safeDelay;
  if (_scheduleDelayTimer !== null && _scheduleDelayDueAt <= dueAt) {
    return;
  }
  _clearScheduleDelayTimer();
  _scheduleDelayDueAt = dueAt;
  _scheduleDelayTimer = setTimeout(() => {
    _scheduleDelayTimer = null;
    _scheduleDelayDueAt = Infinity;
    if (_pausedForDrawing || state.isDrawing) return;
    _drainPrewarmQueue();
  }, safeDelay);
}

/**
 * Pianifica nel Worker la rasterizzazione asincrona delle tile 256×256 di `page`
 * ordinate dal centro del viewport verso l'esterno (+ anello di prefetch 1 tile).
 */
export function schedulePageTilesInWorker(page, {
  targetDpr = null,
  visibleRect = null,
  includePrefetchRing = true,
  inkDark = isPaperDark(state.isDarkMode, state.paperColor),
  onTileBatch = null,
  onComplete = null,
  delayMs = 0,
  priority = 'normal'
} = {}) {
  const renderContext = _getRenderContextSnapshot();
  const profile = getDeviceProfile(renderContext.platformFamily);
  const scale = viewport?.scale || 1;
  const deviceDpr = state.platform?.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
  const tierCfg = getTierPipelineConfig({
    perfTier: getStartupDevicePerfTier(),
    deviceDpr,
    isIOS: renderContext.platformFamily === 'ios'
  });
  const maxRenderDpr = profile.rendering?.maxRenderDpr != null ? profile.rendering.maxRenderDpr : tierCfg.maxTileDpr;

  const plan = planVisibleTiles({
    visibleRect,
    scale,
    deviceDpr,
    perfTier: tierCfg.perfTier,
    maxRenderDpr,
    maxZoomDpr: tierCfg.maxTileDpr,
    pageWidth: PAGE_WIDTH,
    pageHeight: PAGE_HEIGHT,
    includePrefetchRing
  });
  const effDpr = (targetDpr != null && targetDpr > 0) ? targetDpr : plan.targetDpr;
  const lodBand = resolveTileLodBand(effDpr);

  const chainedCompletes = supersedeTileJobsForBand(_prewarmQueue, _activePrewarmJob, page, lodBand);
  const mergedOnComplete = mergeTileJobCompletions(chainedCompletes, onComplete);

  if (!isTileWorkerAvailable() || !page || !Array.isArray(page.strokes) || page.strokes.length === 0) {
    if (mergedOnComplete) mergedOnComplete(page, 0);
    return;
  }

  const pendingTiles = [];
  for (let i = 0; i < plan.allTiles.length; i++) {
    const t = plan.allTiles[i];
    if (shouldRenderTileInWorker(page, t.tx, t.ty, effDpr, inkDark)) {
      pendingTiles.push(t);
    }
  }

  if (pendingTiles.length === 0) {
    if (mergedOnComplete) mergedOnComplete(page, 0);
    return;
  }

  const jobEntry = {
    kind: 'tiles',
    page,
    dpr: effDpr,
    lodBand,
    priority,
    tiles: pendingTiles,
    cursor: 0,
    inkDark: !!inkDark,
    cancelGen: _cancelGen,
    superseded: false,
    onTileBatch,
    onComplete: mergedOnComplete,
    renderContext
  };

  insertTileJobByPriority(_prewarmQueue, jobEntry);
  _enqueuePrewarmTimer(delayMs);
}

export function schedulePageOverviewInWorker(page, {
  inkDark = isPaperDark(state.isDarkMode, state.paperColor),
  onComplete = null,
  delayMs = 0,
  priority = 'normal'
} = {}) {
  const renderContext = _getRenderContextSnapshot();
  const isIOS = renderContext.platformFamily === 'ios';
  const perfTier = renderContext.perfTier || getStartupDevicePerfTier();
  const dpr = getPageOverviewTargetDpr(perfTier, isIOS);

  const chainedCompletes = supersedeJobsForKind(_prewarmQueue, _activePrewarmJob, page, 'overview');
  const mergedOnComplete = mergeTileJobCompletions(chainedCompletes, onComplete);

  if (!isTileWorkerAvailable() || !page || !Array.isArray(page.strokes) || page.strokes.length === 0) {
    if (mergedOnComplete) mergedOnComplete(page, 0);
    return;
  }
  if (!shouldRenderPageOverviewInWorker(page, inkDark)) {
    if (mergedOnComplete) mergedOnComplete(page, 0);
    return;
  }

  const jobEntry = {
    kind: 'overview',
    page,
    dpr,
    inkDark: !!inkDark,
    priority,
    cancelGen: _cancelGen,
    superseded: false,
    onComplete: mergedOnComplete,
    renderContext
  };

  insertTileJobByPriority(_prewarmQueue, jobEntry);
  _enqueuePrewarmTimer(delayMs);
}

async function _processTileJobBatch(job) {
  const { page, dpr, tiles, inkDark, renderContext } = job;
  const tasks = [];
  const strokeLookup = new Map();
  const batchStrokes = [];

  const registerStroke = (origIdx) => {
    let localIdx = strokeLookup.get(origIdx);
    if (localIdx != null) return localIdx;
    const rawStroke = page.strokes[origIdx];
    if (!rawStroke || !Array.isArray(rawStroke.points)) return -1;
    localIdx = batchStrokes.length;
    batchStrokes.push(rawStroke);
    strokeLookup.set(origIdx, localIdx);
    return localIdx;
  };

  let batchLimit = getTilePrewarmBatchSize(renderContext?.perfTier || getStartupDevicePerfTier());
  const batchStartCursor = job.cursor;
  while (job.cursor < tiles.length && tasks.length < batchLimit) {
    const tile = tiles[job.cursor++];
    if (!tile) continue;
    if (!shouldRenderTileInWorker(page, tile.tx, tile.ty, dpr, inkDark)) continue;

    const { pageRev, tileRev } = getTileRevisionTokens(page, tile.tx, tile.ty);
    const collected = collectTileStrokes(page, tile);
    let touchesPendingSmooth = false;
    let hasPencilStroke = false;
    for (let i = 0; i < collected.inkStrokes.length; i++) {
      const s = collected.inkStrokes[i];
      if (s?._postSmoothPending) {
        touchesPendingSmooth = true;
        break;
      }
      if (s?.tool === 'pencil') hasPencilStroke = true;
    }
    if (touchesPendingSmooth) continue;

    const hlIndices = [];
    for (let i = 0; i < collected.hlIndices.length; i++) {
      const idx = registerStroke(collected.hlIndices[i]);
      if (idx >= 0) hlIndices.push(idx);
    }
    const inkIndices = [];
    for (let i = 0; i < collected.inkIndices.length; i++) {
      const idx = registerStroke(collected.inkIndices[i]);
      if (idx >= 0) inkIndices.push(idx);
    }

    tasks.push({
      tx: tile.tx,
      ty: tile.ty,
      x: tile.x,
      y: tile.y,
      w: tile.w,
      h: tile.h,
      dpr,
      inkDark: !!inkDark,
      pageRev,
      tileRev,
      hlIndices,
      inkIndices
    });

    // Su tile con matita o densità elevata, cede dopo 1 tile per consentire preemption immediata.
    if (hasPencilStroke || (hlIndices.length + inkIndices.length) > 24) {
      batchLimit = 1;
    }
  }

  if (tasks.length === 0) {
    return { done: job.cursor >= tiles.length, applied: 0 };
  }

  if (_pausedForDrawing || state.isDrawing) {
    job.cursor = batchStartCursor;
    return { paused: true, applied: 0 };
  }

  const { strokeMetas, packedPoints } = encodeTileBatchStrokes(batchStrokes);
  const transfer = packedPoints.byteLength > 0 ? [packedPoints.buffer] : undefined;
  const expectedGen = _prewarmGen;
  const results = await _callWorker('renderPageTiles', {
    tasks,
    strokeMetas,
    packedPoints,
    renderContext
  }, true, transfer);

  if (!Array.isArray(results)) {
    return { done: true, applied: 0 };
  }

  if (job.superseded || job.cancelGen !== _cancelGen) {
    _releaseResultBitmaps(results);
    return { cancelled: true, applied: 0 };
  }

  if (_pausedForDrawing || expectedGen !== _prewarmGen) {
    job.cursor = batchStartCursor;
    _releaseResultBitmaps(results);
    return { paused: true, applied: 0 };
  }

  let applied = 0;
  const installedEntries = [];
  for (let i = 0; i < results.length; i++) {
    const res = results[i];
    if (!res) continue;
    const entry = installCachedTile(page, res, renderContext.perfTier, !!renderContext.isIOS);
    if (entry) {
      applied++;
      installedEntries.push(entry);
    }
  }
  job._applied = (job._applied || 0) + applied;
  if (installedEntries.length > 0 && job.onTileBatch && !job.superseded && job.cancelGen === _cancelGen) {
    job.onTileBatch(page, installedEntries);
  }
  return { done: job.cursor >= tiles.length, applied };
}

async function _processOverviewJob(job) {
  const { page, dpr, inkDark, renderContext } = job;
  if (!page || !Array.isArray(page.strokes) || page.strokes.length === 0) {
    return { done: true, applied: 0 };
  }
  if (!shouldRenderPageOverviewInWorker(page, inkDark)) {
    return { done: true, applied: 0 };
  }
  if (_pausedForDrawing || state.isDrawing) {
    return { paused: true, applied: 0 };
  }

  const meta = ensurePageTileMeta(page);
  const pageRev = meta ? meta.pageRev : 0;
  const overviewVersion = meta ? (meta.overviewVersion || 1) : 1;

  const strokes = page.strokes;
  const batchStrokes = [];
  const hlIndices = [];
  const inkIndices = [];
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (!s || !Array.isArray(s.points) || s.points.length === 0) continue;
    const localIdx = batchStrokes.length;
    batchStrokes.push(s);
    if (s.tool === 'highlighter') hlIndices.push(localIdx);
    else inkIndices.push(localIdx);
  }

  if (batchStrokes.length === 0) {
    return { done: true, applied: 0 };
  }

  const { strokeMetas, packedPoints } = encodeTileBatchStrokes(batchStrokes);
  const transfer = packedPoints.byteLength > 0 ? [packedPoints.buffer] : undefined;
  const expectedGen = _prewarmGen;
  const res = await _callWorker('renderPageOverview', {
    task: {
      x: 0,
      y: 0,
      w: PAGE_WIDTH,
      h: PAGE_HEIGHT,
      minX: 0,
      minY: 0,
      maxX: PAGE_WIDTH,
      maxY: PAGE_HEIGHT,
      dpr,
      inkDark: !!inkDark,
      pageRev,
      overviewVersion,
      hlIndices,
      inkIndices
    },
    strokeMetas,
    packedPoints,
    renderContext
  }, true, transfer);

  if (!res) return { done: true, applied: 0 };

  if (job.superseded || job.cancelGen !== _cancelGen) {
    if (res.inkBitmap) releaseCanvasSurface(res.inkBitmap);
    if (res.hlBitmap) releaseCanvasSurface(res.hlBitmap);
    return { cancelled: true, applied: 0 };
  }

  if (_pausedForDrawing || expectedGen !== _prewarmGen) {
    if (res.inkBitmap) releaseCanvasSurface(res.inkBitmap);
    if (res.hlBitmap) releaseCanvasSurface(res.hlBitmap);
    return { paused: true, applied: 0 };
  }

  const entry = installCachedPageOverview(page, res, renderContext.perfTier, !!renderContext.isIOS);
  const applied = entry ? 1 : 0;
  job._applied = (job._applied || 0) + applied;
  return { done: true, applied };
}

async function _drainPrewarmQueue() {
  if (_prewarmActive || _pausedForDrawing || state.isDrawing) return;
  const worker = _getWorker();
  if (!worker) {
    // Nessun Worker OffscreenCanvas disponibile: svuota notificando così i caller non restano appesi
    _flushDrainedCallbacks(_activePrewarmJob);
    _activePrewarmJob = null;
    return;
  }

  _prewarmActive = true;
  try {
    while (_prewarmQueue.length > 0) {
      if (_pausedForDrawing || state.isDrawing) break;

      const job = _prewarmQueue.shift();
      if (!job || job.superseded || job.cancelGen !== _cancelGen || !job.page || !Array.isArray(job.page.strokes)) {
        continue;
      }

      if (job.kind === 'tiles' || job.kind === 'overview') {
        _activePrewarmJob = job;
        let res;
        try {
          res = job.kind === 'overview'
            ? await _processOverviewJob(job)
            : await _processTileJobBatch(job);
        } finally {
          if (_activePrewarmJob === job) {
            _activePrewarmJob = null;
          }
        }
        if (res.cancelled || job.superseded || job.cancelGen !== _cancelGen) {
          continue;
        }
        if (res.paused) {
          requeueTileJobFront(_prewarmQueue, job);
          break;
        }
        if (res.done) {
          const cb = job.onComplete;
          job.onComplete = null;
          if (cb) {
            try { cb(job.page, job._applied || 0); } catch {}
          }
        } else {
          requeueTileJobFront(_prewarmQueue, job);
        }
      }
    }
  } catch {
    // Silenzioso: se il worker fallisce, le callback vengono drenate e il main thread renderizza comunque
    _flushDrainedCallbacks(_activePrewarmJob);
    _activePrewarmJob = null;
  } finally {
    _prewarmActive = false;
  }
}

/**
 * Renderizza un batch di miniature Pagina 1 nel Worker (`OffscreenCanvas` -> `ImageBitmap`)
 * con fallback automatico al main thread se il Worker non è disponibile.
 */
export async function renderLibraryThumbnailsOffThread(items = []) {
  if (!Array.isArray(items) || items.length === 0) return [];

  const worker = _getWorker();
  if (worker) {
    try {
      const results = await _callWorker('renderLibraryThumbnails', { items });
      if (Array.isArray(results)) {
        return results;
      }
    } catch {
      // Fallback trasparente su main thread sotto
    }
  }

  const out = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || !item.key) continue;
    const w = item.width || 240;
    const h = item.height || 339;
    const surface = createCanvasSurface(w, h);
    if (!surface) continue;
    const ok = paintLibraryThumbnailOntoSurface(surface, {
      nb: item.nb,
      pageData: item.pageData,
      isDarkMode: !!item.isDarkMode
    });
    if (!ok) {
      releaseCanvasSurface(surface);
      continue;
    }
    const blob = item.encodeWebp === false
      ? null
      : await canvasSurfaceToWebpBlob(surface, THUMBNAIL_WEBP_QUALITY);
    out.push({ key: item.key, bitmap: surface, blob, width: w, height: h });
  }
  return out;
}

export function releaseRenderWorkerScratch() {
  if (!_worker) return;
  try {
    _worker.postMessage({ type: 'releaseScratch' });
  } catch {}
}

/**
 * Annulla eventuali tile accodate, azzera i backoff temporanei del Worker al cambio
 * quaderno e rilascia le superfici offscreen di appoggio allocate nel Worker.
 */
export function releaseRenderWorkerMemory() {
  cancelBackgroundPagePrewarm();
  _pausedForDrawing = false;
  if (typeof Worker !== 'undefined') {
    _workerFailCount = 0;
    _workerRetryAfterTs = 0;
    _workerFailed = false;
  }
  releaseRenderWorkerScratch();
}

/**
 * Termina il Render Worker e libera risorse (cleanup al `pagehide`/`beforeunload`).
 */
export function terminateRenderWorker() {
  cancelBackgroundPagePrewarm();
  _pausedForDrawing = false;
  _activePrewarmJob = null;
  if (_worker) {
    try { _worker.terminate(); } catch {}
    _worker = null;
    for (const p of _pending.values()) p.reject(new Error('render worker terminated'));
    _pending.clear();
  }
}
