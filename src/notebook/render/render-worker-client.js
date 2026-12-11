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
  releaseCanvasSurface
} from './canvas-factory.js';
import { planVisibleTiles, resolveTileLodBand } from '../ink-engine/tile-math.js';
import {
  getTileRevisionTokens,
  installCachedTile,
  shouldRenderTileInWorker
} from '../ink-engine/tile-cache.js';
import { collectTileStrokes, serializeStrokeForRenderWorker } from '../ink-engine/tile-renderer.js';
import {
  normalizeSmoothingAlgorithm,
  DEFAULT_SMOOTHING_ALGORITHM,
  hasSlowDesktopPenDiagonal
} from '../tools/filters/post-smoothing.js';
import { getInkPipelineConfig } from '../ink-engine/pipeline-config.js';
import { paintLibraryThumbnailOntoSurface } from '../../library/library-thumbnail-core.js';

function _getStrokeSmoothness(stroke, fallback = 0) {
  return (stroke && Number.isFinite(stroke.smoothing)) ? stroke.smoothing : fallback;
}

// Micro-batch piccoli: su Surface Go 1 permette di interrompere il background
// nel giro di pochi millisecondi se l'utente tocca il foglio con la stilo.
const TILE_PREWARM_BATCH_SIZE = 4;
const RESUME_DELAY_MS = 180;

let _worker = null;
let _workerFailed = false;
let _nextId = 1;
const _pending = new Map();

let _pausedForDrawing = false;
let _resumeTimer = null;
let _prewarmGen = 0;
let _cancelGen = 0;

/** @type {Array<object>} */
const _prewarmQueue = [];
let _prewarmActive = false;

function _getWorker(requireOffscreen = true) {
  if (_workerFailed) return null;
  if (typeof Worker === 'undefined') {
    _workerFailed = true;
    return null;
  }
  if (requireOffscreen && !isWorkerOffscreenSupported()) {
    return null;
  }
  if (_worker) return _worker;
  try {
    _worker = new RenderWorker();
    _worker.onmessage = (e) => {
      const { id, ok, result, error } = e.data || {};
      const entry = _pending.get(id);
      if (!entry) {
        _releaseResultBitmaps(result);
        return;
      }
      _pending.delete(id);
      if (ok) entry.resolve(result);
      else entry.reject(new Error(error || 'render worker error'));
    };
    _worker.onerror = (e) => {
      console.warn('[render-worker] Worker error, fallback main thread:', e.message || e);
      const err = new Error(e.message || 'render worker fatal error');
      for (const p of _pending.values()) p.reject(err);
      _pending.clear();
      _worker = null;
      _workerFailed = true;
    };
    return _worker;
  } catch (err) {
    console.warn('[render-worker] Worker non disponibile, fallback main thread:', err);
    _workerFailed = true;
    return null;
  }
}

export function isSmoothWorkerAvailable() {
  return !_workerFailed && typeof Worker !== 'undefined';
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

function _callWorker(type, payload, requireOffscreen = true) {
  const worker = _getWorker(requireOffscreen);
  if (!worker) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const id = _nextId++;
    _pending.set(id, { resolve, reject });
    try {
      worker.postMessage({ id, type, ...payload });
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
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
    defaultSmoothing: state.smoothing,
    defaultSmoothingAlgorithm: state.smoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM,
    inkPipeline: getInkPipelineConfig(),
    caps,
    perfTier: caps?.perfTier || 'balanced'
  };
}

/**
 * Calcola in background nel Web Worker i punti smussati post-tratto
 * (Ibrido Bézier, Gaussiana OneNote o Polinomio di Chebyshev) senza bloccare il main thread.
 */
export async function schedulePostSmoothStrokeInWorker(stroke, renderContext = null) {
  const pts = stroke?.points;
  if (!Array.isArray(pts) || pts.length < 4 || stroke?.postBaked === true) return null;
  const smoothness = _getStrokeSmoothness(stroke, state.smoothing);
  const captureScale = (Number.isFinite(stroke.captureScale) && stroke.captureScale > 0)
    ? stroke.captureScale
    : 1.0;
  const hasZoomOutCapture = !stroke.isShape && captureScale < 0.90;

  const ctxSnap = renderContext || _getRenderContextSnapshot();
  if (ctxSnap.inkPipeline && ctxSnap.inkPipeline.enablePostSmoothing === false) return null;
  const platform = ctxSnap.platformFamily || 'desktop';
  const algo = normalizeSmoothingAlgorithm(
    stroke.smoothingAlgorithm || ctxSnap.defaultSmoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM
  );
  const enableDiagonalWobbleFilter = ctxSnap.inkPipeline
    ? ctxSnap.inkPipeline.enableDiagonalWobbleFilter !== false
    : true;
  const physicalDensityRatio = ctxSnap.physicalDensityRatio ?? null;
  const needsZeroDiagWobble = !(smoothness > 0.005) &&
    !hasZoomOutCapture &&
    !stroke.isShape &&
    stroke.tool !== 'highlighter' &&
    (!stroke.style || stroke.style === 'solid') &&
    hasSlowDesktopPenDiagonal(pts, platform, {
      enableDiagonalWobbleFilter,
      physicalDensityRatio,
      captureScale
    });

  if (!(smoothness > 0.005) && !hasZoomOutCapture && !needsZeroDiagWobble) return null;

  const relPhys = resolveRelativePhysicalDensity(platform, physicalDensityRatio);
  const dwTag = enableDiagonalWobbleFilter ? '' : '|dw0';
  const prPct = Math.round(relPhys * 100);
  const prTag = prPct !== 100 ? `|pr${prPct}` : '';
  const cacheKey = `${pts.length}|${Math.round(smoothness * 100)}|${algo}|${platform}|${Math.round(captureScale * 100)}${dwTag}${prTag}`;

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

  try {
    const points = await _callWorker('smoothStroke', {
      points: serializedPts,
      smoothness,
      algorithm: algo,
      platform,
      captureScale,
      enableDiagonalWobbleFilter,
      physicalDensityRatio
    }, false);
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
  if (_resumeTimer !== null) {
    clearTimeout(_resumeTimer);
    _resumeTimer = null;
  }
  if (paused) {
    _pausedForDrawing = true;
    _prewarmGen++;
    return;
  }
  _resumeTimer = setTimeout(() => {
    _resumeTimer = null;
    if (state.isDrawing || state.currentStroke) return;
    _pausedForDrawing = false;
    _drainPrewarmQueue();
  }, RESUME_DELAY_MS);
}

/**
 * Svuota la coda di pre-warm (es. al cambio quaderno o reset pool).
 */
export function cancelBackgroundPagePrewarm() {
  _prewarmGen++;
  _cancelGen++;
  if (_resumeTimer !== null) {
    clearTimeout(_resumeTimer);
    _resumeTimer = null;
  }
  _prewarmQueue.length = 0;
}

function _enqueuePrewarmTimer(delayMs) {
  if (_pausedForDrawing || state.isDrawing) return;
  const safeDelay = Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0;
  if (safeDelay > 0) {
    if (_resumeTimer !== null) {
      clearTimeout(_resumeTimer);
    }
    _resumeTimer = setTimeout(() => {
      _resumeTimer = null;
      if (_pausedForDrawing || state.isDrawing) return;
      _drainPrewarmQueue();
    }, safeDelay);
  } else {
    _drainPrewarmQueue();
  }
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
  const maxRenderDpr = profile.rendering?.maxRenderDpr != null ? profile.rendering.maxRenderDpr : tierCfg.hdMaxDpr;

  const plan = planVisibleTiles({
    visibleRect,
    scale,
    deviceDpr,
    perfTier: tierCfg.perfTier,
    maxRenderDpr,
    maxZoomDpr: tierCfg.hdMaxDpr,
    pageWidth: PAGE_WIDTH,
    pageHeight: PAGE_HEIGHT,
    includePrefetchRing
  });
  const effDpr = (targetDpr != null && targetDpr > 0) ? targetDpr : plan.targetDpr;
  const lodBand = resolveTileLodBand(effDpr);

  const chainedCompletes = [];
  for (let i = _prewarmQueue.length - 1; i >= 0; i--) {
    const oldJob = _prewarmQueue[i];
    if (oldJob.page === page && oldJob.lodBand === lodBand) {
      if (typeof oldJob.onComplete === 'function') {
        chainedCompletes.push(oldJob.onComplete);
      }
      _prewarmQueue.splice(i, 1);
    }
  }
  const mergedOnComplete = (chainedCompletes.length > 0 || typeof onComplete === 'function')
    ? (donePage, appliedCount) => {
        for (let i = chainedCompletes.length - 1; i >= 0; i--) {
          try { chainedCompletes[i](donePage, appliedCount); } catch {}
        }
        if (typeof onComplete === 'function') {
          onComplete(donePage, appliedCount);
        }
      }
    : null;

  if (!page || !Array.isArray(page.strokes) || page.strokes.length === 0) {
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
    onTileBatch,
    onComplete: mergedOnComplete,
    renderContext
  };

  if (priority === 'high') {
    const lowIdx = _prewarmQueue.findIndex(j => j.priority === 'low');
    if (lowIdx >= 0) _prewarmQueue.splice(lowIdx, 0, jobEntry);
    else _prewarmQueue.push(jobEntry);
  } else {
    _prewarmQueue.push(jobEntry);
  }

  _enqueuePrewarmTimer(delayMs);
}

async function _processTileJobBatch(job) {
  const { page, dpr, tiles, inkDark, renderContext } = job;
  const tasks = [];
  const strokeLookup = new Map();
  const serializedStrokes = [];

  const registerStroke = (origIdx) => {
    let localIdx = strokeLookup.get(origIdx);
    if (localIdx != null) return localIdx;
    const serialized = serializeStrokeForRenderWorker(page.strokes[origIdx]);
    if (!serialized) return -1;
    localIdx = serializedStrokes.length;
    serializedStrokes.push(serialized);
    strokeLookup.set(origIdx, localIdx);
    return localIdx;
  };

  const batchStartCursor = job.cursor;
  while (job.cursor < tiles.length && tasks.length < TILE_PREWARM_BATCH_SIZE) {
    const tile = tiles[job.cursor++];
    if (!tile) continue;
    if (!shouldRenderTileInWorker(page, tile.tx, tile.ty, dpr, inkDark)) continue;

    const { pageRev, tileRev } = getTileRevisionTokens(page, tile.tx, tile.ty);
    const collected = collectTileStrokes(page, tile);
    let touchesPendingSmooth = false;
    for (let i = 0; i < collected.inkStrokes.length; i++) {
      if (collected.inkStrokes[i]?._postSmoothPending) {
        touchesPendingSmooth = true;
        break;
      }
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
  }

  if (tasks.length === 0) {
    return { done: job.cursor >= tiles.length, applied: 0 };
  }

  const expectedGen = _prewarmGen;
  const results = await _callWorker('renderPageTiles', {
    tasks,
    strokes: serializedStrokes,
    renderContext
  });

  if (!Array.isArray(results)) {
    return { done: true, applied: 0 };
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
    const entry = installCachedTile(page, res, renderContext.perfTier);
    if (entry) {
      applied++;
      installedEntries.push(entry);
    }
  }
  job._applied = (job._applied || 0) + applied;
  if (installedEntries.length > 0 && job.onTileBatch) {
    job.onTileBatch(page, installedEntries);
  }
  return { done: job.cursor >= tiles.length, applied };
}

async function _drainPrewarmQueue() {
  if (_prewarmActive || _pausedForDrawing || state.isDrawing) return;
  const worker = _getWorker();
  if (!worker) {
    // Nessun Worker OffscreenCanvas: svuota notificando così il caller non resta appeso
    while (_prewarmQueue.length > 0) {
      const job = _prewarmQueue.shift();
      if (job?.onComplete) job.onComplete(job.page, 0);
    }
    return;
  }

  _prewarmActive = true;
  try {
    while (_prewarmQueue.length > 0) {
      if (_pausedForDrawing || state.isDrawing) break;

      const job = _prewarmQueue[0];
      if (!job || job.cancelGen !== _cancelGen || !job.page || !Array.isArray(job.page.strokes)) {
        _prewarmQueue.shift();
        continue;
      }

      if (job.kind === 'tiles') {
        const res = await _processTileJobBatch(job);
        if (res.paused) break;
        if (res.done) {
          _prewarmQueue.shift();
          if (job.onComplete) job.onComplete(job.page, job._applied || 0);
        }
        continue;
      }
      _prewarmQueue.shift();
    }
  } catch {
    // Silenzioso: se il worker fallisce, le callback vengono drenate e il main thread renderizza comunque
    while (_prewarmQueue.length > 0) {
      const job = _prewarmQueue.shift();
      if (job?.onComplete) job.onComplete(job.page, job._applied || 0);
    }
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
    const surface = createCanvasSurface(item.width || 240, item.height || 339);
    if (!surface) continue;
    paintLibraryThumbnailOntoSurface(surface, {
      nb: item.nb,
      pageData: item.pageData,
      isDarkMode: !!item.isDarkMode
    });
    out.push({ key: item.key, bitmap: surface });
  }
  return out;
}

/**
 * Termina il Render Worker e libera risorse (cleanup al `pagehide`/`beforeunload`).
 */
export function terminateRenderWorker() {
  cancelBackgroundPagePrewarm();
  if (_resumeTimer !== null) {
    clearTimeout(_resumeTimer);
    _resumeTimer = null;
  }
  _pausedForDrawing = false;
  if (_worker) {
    try { _worker.terminate(); } catch {}
    _worker = null;
    for (const p of _pending.values()) p.reject(new Error('render worker terminated'));
    _pending.clear();
  }
}
