/**
 * @module notebook/render/render-worker-client
 *
 * Dispatcher asincrono verso `render.worker.js` (`?worker&inline`) con:
 *   - Coda seriale a priorità per non saturare la CPU dual-core di Surface Go 1
 *   - Pausa e cancellazione immediata durante la scrittura live (`state.isDrawing`)
 *   - Pre-warm a micro-batch dei tratti per pagine adiacenti e post-zoom
 *   - Rilascio sicuro degli `ImageBitmap` scartati + fallback trasparente su main thread
 */

import { referenceToken, strokePointCount, readPackedSample } from '../../shared/persistence/stroke-points.js';
import RenderWorker from './render.worker.js?worker&inline';
import { state, viewport } from '../../shared/core/state.js';
import {
  getDeviceProfile,
  getStartupDevicePerfTier,
  getTierPipelineConfig
} from '../platform/profiles/index.js';
import { isPaperDark, PAGE_WIDTH, PAGE_HEIGHT } from './canvas-helpers.js';
import { buildTileRenderContext } from './render.js';
import {
  isWorkerOffscreenSupported,
  createCanvasSurface,
  releaseCanvasSurface,
  canvasSurfaceToWebpBlob,
  THUMBNAIL_WEBP_QUALITY
} from './canvas-factory.js';
import { planVisibleTiles, resolveTileLodBand } from './tiles/tile-math.js';
import {
  ensurePageTileMeta,
  getTileCacheStats,
  hasTilePreview,
  getTileRevisionTokens,
  installCachedTile,
  shouldRenderTileInWorker
} from './tiles/tile-cache.js';
import {
  getPageOverviewCacheStats,
  getPageOverviewTargetDpr,
  shouldRenderPageOverviewInWorker,
  installCachedPageOverview
} from './tiles/page-overview-cache.js';
import { collectTileStrokes, encodeTileBatchStrokes } from './tiles/tile-renderer.js';
import { paintLibraryThumbnailOntoSurface } from '../../library/library-thumbnail-core.js';
import {
  deferRenderCompletion,
  deliverRenderCompletion,
  getTilePrewarmBatchSize,
  mergeTileJobCompletions,
  reconcileCompatibleTileJob,
  supersedeTileJobsForBand,
  supersedeJobsForKind,
  pruneTileJobs,
  insertTileJobByPriority,
  requeueTileJobFront,
  drainTileQueueCallbacks,
  shouldRestartPrewarmQueue,
  takeNextReadyTileJob,
  orderPendingTiles,
  getNextTileJobDelayMs,
  deferLowPriorityOverviewJobs
} from './render-worker-queue.js';
import { activeInkTiming } from '../ink-engine/input-diagnostics.js';

export { getTilePrewarmBatchSize };

// Micro-batch adattivi al tier hardware: pausa di scrittura snella (220ms) per
// le tile visibili, mentre l'overview a pagina intera (low) attende vera quiete (1500ms).
const RESUME_DELAY_MS = 220;
const OVERVIEW_IDLE_DELAY_MS = 1500;
const MAX_WORKER_CONSECUTIVE_FAILURES = 3;
const WORKER_RETRY_BACKOFF_MS = 2500;

const _roundDiagMs = (v) => Math.round(v * 1000) / 1000;
const _diagEpochMs = () => (Number.isFinite(performance.timeOrigin) ? performance.timeOrigin : 0) + performance.now();

function _formatWorkerDiagFields(workerDiag, recvEpochMs) {
  if (!workerDiag) return {};
  const { workerDoneEpochMs, workerStartEpochMs, ...rest } = workerDiag;
  if (Number.isFinite(workerStartEpochMs)) {
    rest.workerStartMs = _roundDiagMs(workerStartEpochMs - (performance.timeOrigin || 0));
  }
  const workerReturnMs = (Number.isFinite(workerDoneEpochMs) && workerDoneEpochMs > 0 && recvEpochMs > 0)
    ? _roundDiagMs(Math.max(0, recvEpochMs - workerDoneEpochMs))
    : null;
  return { ...rest, workerReturnMs };
}

function _readWorkerDiagMemorySnapshot() {
  const tileMiB = _roundDiagMs((getTileCacheStats().totalPixels * 4) / 1048576);
  const overviewMiB = _roundDiagMs((getPageOverviewCacheStats().totalPixels * 4) / 1048576);
  const jsHeapUsed = globalThis.performance?.memory?.usedJSHeapSize;
  const jsHeapMiB = Number.isFinite(jsHeapUsed) ? _roundDiagMs(jsHeapUsed / 1048576) : null;
  return { tileMiB, overviewMiB, jsHeapMiB };
}

function _scheduleWorkerPostRafDiag({ kind, outcome, workerDiag, paintScheduled }) {
  const diag = activeInkTiming()?.timeline;
  if (!diag || diag.sessionToken !== _activePrewarmJob?.diagSession || typeof requestAnimationFrame !== 'function') return;
  const shouldMeasure = Boolean(
    (workerDiag && workerDiag.workerRenderMs >= 25) ||
    outcome === 'pausedKept' ||
    outcome === 'cancelled'
  );
  if (!shouldMeasure) return;
  const markMs = performance.now();
  const isDrawingAtMark = Boolean(state.isDrawing);
  requestAnimationFrame((rafTs) => {
    const activeDiag = activeInkTiming()?.timeline;
    if (!activeDiag || activeDiag !== diag) return;
    const cbMs = performance.now();
    activeDiag.event('workerPostRaf', markMs, {
      kind,
      outcome,
      paintScheduled: Boolean(paintScheduled),
      isDrawingAtMark,
      isDrawingAtRaf: Boolean(state.isDrawing),
      afterInstallMs: _roundDiagMs(Math.max(0, cbMs - markMs)),
      rafLagMs: _roundDiagMs(Math.max(0, cbMs - rafTs)),
      workerRenderMs: workerDiag?.workerRenderMs ?? null,
      pencilDabs: workerDiag?.pencilDabs ?? 0,
      queueLen: _prewarmQueue.length
    });
  });
}

function _recordWorkerJobDiag(startMs, fields) {
  const diag = activeInkTiming()?.timeline;
  if (!diag) return;
  if (diag.sessionToken !== _activePrewarmJob?.diagSession) return;
  diag.event('workerJob', startMs, {
    pageIndex: _activePrewarmJob.page?.index, settingsId: _activePrewarmJob.diagSettingsId,
    ...fields,
    ..._readWorkerDiagMemorySnapshot(),
    durationMs: _roundDiagMs(performance.now() - startMs),
    queueLen: _prewarmQueue.length
  });
}

export function getActiveRenderWorkerJobDiag() {
  const job = _activePrewarmJob;
  if (!job || job.superseded) return null;
  return {
    kind: job.kind,
    priority: job.priority,
    elapsedMs: Number.isFinite(job._diagStartMs)
      ? Math.round((performance.now() - job._diagStartMs) * 1000) / 1000
      : null,
    queueLen: _prewarmQueue.length
  };
}

let _worker = null;
let _workerFailed = false;
let _workerFailCount = 0;
let _workerRetryAfterTs = 0;
let _nextId = 1;
const _pending = new Map();

let _pausedForDrawing = false;
let _rasterPaused = false;
const prioritizeInk = () => state.settings?.deferGraphicsDuringInk === true;

export function deferBackgroundGraphics() {
  return prioritizeInk() && (_pausedForDrawing || !!state.isDrawing || !!state.currentStroke);
}

// Keep only the event itself until the acknowledgement is received, never
// the whole recording, a page or a stroke. Late replies update only that event.
const _pauseEvents = new Map();

function _observePause(pointerDownAt, tool) {
  const timeline = activeInkTiming()?.timeline;
  if (!timeline) return null;
  const now = performance.now();
  const down = Number.isFinite(pointerDownAt) ? pointerDownAt : now;
  const pending = !!_worker && _pending.size > 0;
  const event = timeline.event('workerPause', down, {
    tool, settingsId: timeline.current?.id, prioritizeInk: prioritizeInk(),
    requestIds: [..._pending.keys()], queuePauseMs: _roundDiagMs(now - down),
    status: pending ? 'pending' : 'idle', workerQuietMs: pending ? null : 0,
    pauseAppliedMs: null, ackMs: null
  });
  if (!pending) return null;
  const probe = _nextId++;
  if (_pauseEvents.size >= 32) {
    const oldest = _pauseEvents.keys().next().value;
    _pauseEvents.get(oldest).status = 'unconfirmed';
    _pauseEvents.delete(oldest);
  }
  _pauseEvents.set(probe, event);
  return probe;
}

function _onWorkerQuiet({ probe, quietSince, pausedSince }) {
  const event = _pauseEvents.get(probe);
  if (!event) return;
  _pauseEvents.delete(probe);
  const start = (performance.timeOrigin || 0) + event.atMs;
  event.workerQuietMs = _roundDiagMs(Math.max(0, quietSince - start));
  event.ackMs = _roundDiagMs(Math.max(0, performance.now() - event.atMs));
  if (Number.isFinite(pausedSince)) {
    event.status = 'paused';
    event.pauseAppliedMs = _roundDiagMs(Math.max(0, pausedSince - start));
  } else {
    event.status = 'drained';
  }
}

function _clearPauseEvents() {
  for (const event of _pauseEvents.values()) event.status = 'unconfirmed';
  _pauseEvents.clear();
}

function _signalRasterPause(paused, probe = null) {
  if (!_worker) return;
  const signal = paused !== _rasterPaused && (!paused || (prioritizeInk() && _pending.size));
  try {
    if (signal) {
      _worker.postMessage({ type: 'inkPause', paused, probe });
      _rasterPaused = paused;
    } else if (probe) {
      // Observe normal operation without enabling the cooperative pause.
      _worker.postMessage({ type: 'inkProbe', probe });
    }
  } catch {
    if (signal) _rasterPaused = false;
    _clearPauseEvents();
  }
}

let _drawResumeTimer = null;
let _scheduleDelayTimer = null;
let _scheduleDelayDueAt = Infinity;
let _prewarmGen = 0;
let _cancelGen = 0;

/** @type {Array<object>} */
const _prewarmQueue = [];
let _activePrewarmJob = null;
// Weak keys and numeric copies only. Never retain a pooled point, a stroke
// or a DOM element, and never serialize scheduling hints in the notebook.
let _tileViews = new WeakMap();
let _tileFocus = new WeakMap();

export function updateWorkerTileView(page, rect) {
  if (!page || !rect) return;
  const minX = rect.minX ?? rect.x ?? 0;
  const minY = rect.minY ?? rect.y ?? 0;
  const maxX = rect.maxX ?? minX + (rect.w ?? rect.width ?? PAGE_WIDTH);
  const maxY = rect.maxY ?? minY + (rect.h ?? rect.height ?? PAGE_HEIGHT);
  const prev = _tileViews.get(page);
  if (prev && prev.minX === minX && prev.maxX === maxX && prev.minY === minY && prev.maxY === maxY) return;
  const dx = prev ? (minX + maxX - prev.minX - prev.maxX) / 2 : 0;
  const dy = prev ? (minY + maxY - prev.minY - prev.maxY) / 2 : 0;
  _tileViews.set(page, { minX, minY, maxX, maxY, dx, dy });
}

export function noteWorkerTileEdit(page, rect, tip, erase = false) {
  if (!page) return;
  const edit = rect && { minX: rect.minX, minY: rect.minY, maxX: rect.maxX, maxY: rect.maxY };
  _tileFocus.set(page, { rect: edit, erase, x: tip?.x, y: tip?.y });
}

let _prewarmActive = false;
let _workerSessionEpoch = 1;
let _workerSyncedPages = new WeakMap();

function _resetWorkerSyncCache() {
  _workerSessionEpoch++;
  _workerSyncedPages = new WeakMap();
}

const probeFirst = {}, probeMiddle = {}, probeLast = {};

function _prepareWorkerStrokeDelta(page, batchStrokes) {
  const meta = ensurePageTileMeta(page);
  const cacheKey = meta
    ? `${_workerSessionEpoch}:${meta.pageKey}:${meta.pageRev}:${meta.workerEpoch || 1}`
    : null;
  let syncState = (cacheKey && page) ? _workerSyncedPages.get(page) : null;
  if (!syncState || syncState.cacheKey !== cacheKey) {
    syncState = {
      cacheKey,
      nextStrokeId: 1,
      strokes: new WeakMap()
    };
  }

  const allStrokeIds = new Array(batchStrokes.length);
  const unsyncedStrokes = [];
  const newStrokeIds = [];
  const pendingUpdates = [];

  for (let i = 0; i < batchStrokes.length; i++) {
    const s = batchStrokes[i];
    const rec = s ? syncState.strokes.get(s) : null;
    const source = s?._deferredPoints;
    const pts = source ? null : s?.points;
    const pointsRef = referenceToken(source || pts);
    const len = strokePointCount(s);
    const p0 = source ? readPackedSample(source, 0, probeFirst) : pts?.[0];
    const pMid = len > 2 ? (source ? readPackedSample(source, len >> 1, probeMiddle) : pts[len >> 1]) : null;
    const pL = len > 1 ? (source ? readPackedSample(source, len - 1, probeLast) : pts[len - 1]) : p0;
    const x0 = p0 ? p0.x : NaN;
    const y0 = p0 ? p0.y : NaN;
    const xMid = pMid ? pMid.x : NaN;
    const yMid = pMid ? pMid.y : NaN;
    const xL = pL ? pL.x : NaN;
    const yL = pL ? pL.y : NaN;
    const smoothRef = referenceToken(s?._postSmoothCache);
    const smoothKey = s?._postSmoothCache?.key ?? null;
    const inkParamsRef = s?.inkParams || null;
    if (
      rec &&
      rec.pointsRef === pointsRef &&
      rec.pointsLen === len &&
      rec.smoothRef === smoothRef &&
      rec.smoothKey === smoothKey &&
      rec.tool === s.tool &&
      rec.color === s.color &&
      rec.size === s.size &&
      rec.opacity === s.opacity &&
      rec.style === s.style &&
      rec.smoothing === s.smoothing &&
      rec.smoothingAlgorithm === s.smoothingAlgorithm &&
      rec.curveInterpolation === s.curveInterpolation &&
      rec.curveTension === s.curveTension &&
      rec.captureScale === s.captureScale &&
      rec.widthScale === s.widthScale &&
      rec.grainSeed === s.grainSeed &&
      rec.pencilHardness === s.pencilHardness &&
      rec.postBaked === Boolean(s.postBaked) &&
      rec.cumulativeOverlap === Boolean(s.cumulativeOverlap) &&
      rec.isShape === Boolean(s.isShape) &&
      rec.inkParamsRef === inkParamsRef &&
      (rec.x0 === x0 || (Number.isNaN(rec.x0) && Number.isNaN(x0))) &&
      (rec.y0 === y0 || (Number.isNaN(rec.y0) && Number.isNaN(y0))) &&
      (rec.xMid === xMid || (Number.isNaN(rec.xMid) && Number.isNaN(xMid))) &&
      (rec.yMid === yMid || (Number.isNaN(rec.yMid) && Number.isNaN(yMid))) &&
      (rec.xL === xL || (Number.isNaN(rec.xL) && Number.isNaN(xL))) &&
      (rec.yL === yL || (Number.isNaN(rec.yL) && Number.isNaN(yL)))
    ) {
      allStrokeIds[i] = rec.workerStrokeId;
    } else {
      const id = syncState.nextStrokeId++;
      allStrokeIds[i] = id;
      newStrokeIds.push(id);
      unsyncedStrokes.push(s);
      pendingUpdates.push([
        s,
        {
          workerStrokeId: id,
          pointsRef,
          pointsLen: len,
          smoothRef,
          smoothKey,
          tool: s?.tool,
          color: s?.color,
          size: s?.size,
          opacity: s?.opacity,
          style: s?.style,
          smoothing: s?.smoothing,
          smoothingAlgorithm: s?.smoothingAlgorithm,
          curveInterpolation: s?.curveInterpolation,
          curveTension: s?.curveTension,
          captureScale: s?.captureScale,
          widthScale: s?.widthScale,
          grainSeed: s?.grainSeed,
          pencilHardness: s?.pencilHardness,
          postBaked: Boolean(s?.postBaked),
          cumulativeOverlap: Boolean(s?.cumulativeOverlap),
          isShape: Boolean(s?.isShape),
          inkParamsRef,
          x0,
          y0,
          xMid,
          yMid,
          xL,
          yL
        }
      ]);
    }
  }

  const { strokeMetas, packedPoints } = unsyncedStrokes.length > 0
    ? encodeTileBatchStrokes(unsyncedStrokes)
    : { strokeMetas: [], packedPoints: new Float32Array(0) };

  const commit = () => {
    if (!cacheKey || !page) return;
    let cur = _workerSyncedPages.get(page);
    if (!cur || cur.cacheKey !== cacheKey) {
      cur = syncState;
      _workerSyncedPages.set(page, cur);
    }
    for (let i = 0; i < pendingUpdates.length; i++) {
      const [sObj, rec] = pendingUpdates[i];
      if (sObj) cur.strokes.set(sObj, rec);
    }
  };

  return {
    strokeCacheKey: cacheKey,
    newStrokeIds,
    strokeMetas,
    packedPoints,
    allStrokeIds,
    commit
  };
}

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
    _rasterPaused = false;
    _resetWorkerSyncCache();
    instance.onmessage = (e) => {
      if (_worker !== instance) {
        _releaseResultBitmaps(e.data?.result);
        return;
      }
      if (e.data?.type === 'inkQuiet') {
        _onWorkerQuiet(e.data);
        return;
      }
      const { id, ok, result, diag, error } = e.data || {};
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
      if (ok) {
        if (entry.onDiag && diag) {
          diag.requestId = id;
          entry.onDiag(diag, _diagEpochMs());
        }
        entry.resolve(result);
      } else entry.reject(new Error(error || 'render worker error'));
    };
    instance.onerror = (e) => {
      console.warn('[render-worker] Worker error, fallback temporaneo main thread:', e.message || e);
      try { instance.terminate(); } catch {}
      if (_worker === instance) {
        _worker = null;
      }
      _resetWorkerSyncCache();
      const err = new Error(e.message || 'render worker fatal error');
      for (const p of _pending.values()) p.reject(err);
      _pending.clear();
      _clearPauseEvents();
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

export function isTileWorkerAvailable() {
  return isWorkerOffscreenSupported() && !_workerFailed && !_isWorkerInRetryBackoff() && typeof Worker !== 'undefined';
}

export function getPrewarmCancelGen() {
  return _cancelGen;
}

function _releaseResultItemBitmaps(item) {
  if (!item || typeof item !== 'object') return;
  if (item.bitmap) releaseCanvasSurface(item.bitmap);
  if (item.inkBitmap) releaseCanvasSurface(item.inkBitmap);
  if (item.hlBitmap) releaseCanvasSurface(item.hlBitmap);
}

function _releaseResultBitmaps(result) {
  if (!result) return;
  if (Array.isArray(result)) {
    for (let i = 0; i < result.length; i++) {
      _releaseResultItemBitmaps(result[i]);
    }
    return;
  }
  _releaseResultItemBitmaps(result);
}

function _callWorker(type, payload, requireOffscreen = true, transfer = undefined, onDiag = null) {
  const worker = _getWorker(requireOffscreen);
  if (!worker) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const id = _nextId++;
    _pending.set(id, { resolve, reject, onDiag });
    try {
      const msg = onDiag ? { id, type, ...payload, mainSendEpochMs: _diagEpochMs() } : { id, type, ...payload };
      if (prioritizeInk()) msg.prioritizeInk = true;
      if (Array.isArray(transfer) && transfer.length > 0) {
        worker.postMessage(msg, transfer);
      } else {
        worker.postMessage(msg);
      }
    } catch (err) {
      _pending.delete(id);
      reject(err);
    }
  });
}

function _getRenderContextSnapshot() {
  return buildTileRenderContext();
}

/**
 * Sospende immediatamente il pre-warm in background mentre l'utente disegna,
 * incrementando il generation token per scartare batch obsoleti al ritorno.
 */
export function setRenderWorkerDrawingPaused(paused, pointerDownAt = null, tool = null) {
  _clearDrawResumeTimer();
  if (paused) {
    _clearScheduleDelayTimer();
    _pausedForDrawing = true;
    _signalRasterPause(true, _observePause(pointerDownAt, tool));
    _prewarmGen++;
    return;
  }
  _drawResumeTimer = setTimeout(() => {
    _drawResumeTimer = null;
    if (state.isDrawing || state.currentStroke) {
      // A selection or another tool may be active when the timer expires.
      setRenderWorkerDrawingPaused(false);
      return;
    }
    _pausedForDrawing = false;
    _signalRasterPause(false);
    deferLowPriorityOverviewJobs(_prewarmQueue, Date.now(), OVERVIEW_IDLE_DELAY_MS);
    _scheduleNextPrewarmFromQueue();
  }, prioritizeInk() ? 650 : RESUME_DELAY_MS);
}

/**
 * Svuota la coda di pre-warm (es. al cambio quaderno o reset pool).
 */
export function cancelBackgroundPagePrewarm() {
  _tileViews = new WeakMap();
  _tileFocus = new WeakMap();
  _signalRasterPause(false);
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
    _activePrewarmJob.onTileBatch = null;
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
    if (j && j.kind !== 'completion' && !j.superseded && j.page === page) return true;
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

function _scheduleNextPrewarmFromQueue() {
  if (_pausedForDrawing || state.isDrawing || state.currentStroke) return;
  const nextDelay = getNextTileJobDelayMs(_prewarmQueue, Date.now());
  if (nextDelay === null) {
    _clearScheduleDelayTimer();
    return;
  }
  if (nextDelay <= 0) {
    _clearScheduleDelayTimer();
    _drainPrewarmQueue();
    return;
  }
  _clearScheduleDelayTimer();
  _enqueuePrewarmTimer(nextDelay);
}

/**
 * Pianifica nel Worker la rasterizzazione asincrona delle tile 256×256 di `page`
 * con priorità rivalutata prima di ogni lotto (+ anello di prefetch di 1 tile).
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
    isIOS: renderContext.isIOS,
    isAndroid: renderContext.isAndroid,
    isPhone: renderContext.isPhone
  });
  const maxRenderDpr = profile.rendering?.maxRenderDpr != null
    ? Math.min(profile.rendering.maxRenderDpr, tierCfg.maxTileDpr)
    : tierCfg.maxTileDpr;

  updateWorkerTileView(page, visibleRect || { minX: 0, minY: 0, maxX: PAGE_WIDTH, maxY: PAGE_HEIGHT });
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
  const meta = page ? ensurePageTileMeta(page) : null;
  const pageRev = meta?.pageRev || 0;

  if (!isTileWorkerAvailable() || !page || !Array.isArray(page.strokes) || page.strokes.length === 0) {
    const chainedCompletes = supersedeTileJobsForBand(_prewarmQueue, _activePrewarmJob, page, lodBand);
    const mergedOnComplete = mergeTileJobCompletions(chainedCompletes, onComplete);
    if (mergedOnComplete) mergedOnComplete(page, 0);
    return;
  }

  const pendingTiles = [];
  for (let i = 0; i < plan.allTiles.length; i++) {
    const t = plan.allTiles[i];
    if (shouldRenderTileInWorker(page, t.tx, t.ty, effDpr, inkDark)) {
      t.tileRev = meta.tileRevs[t.key] || 0;
      pendingTiles.push(t);
    }
  }

  const reconciled = reconcileCompatibleTileJob(_prewarmQueue, _activePrewarmJob, {
    page,
    lodBand,
    dpr: effDpr,
    inkDark: !!inkDark,
    pageRev,
    priority,
    pendingTiles,
    onTileBatch,
    onComplete,
    renderContext
  });
  const safeDelay = Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0;
  if (reconciled?.reused) {
    if (_activePrewarmJob !== reconciled.job) {
      if (safeDelay <= 0) {
        reconciled.job.notBeforeTs = 0;
      } else {
        reconciled.job.notBeforeTs = Math.min(reconciled.job.notBeforeTs || Infinity, Date.now() + safeDelay);
      }
      _enqueuePrewarmTimer(safeDelay);
    }
    return;
  }

  const chainedCompletes = supersedeTileJobsForBand(_prewarmQueue, _activePrewarmJob, page, lodBand);
  const mergedOnComplete = mergeTileJobCompletions(chainedCompletes, onComplete);

  if (pendingTiles.length === 0) {
    if (mergedOnComplete) mergedOnComplete(page, 0);
    return;
  }

  const jobEntry = {
    kind: 'tiles',
    page,
    pageRev,
    dpr: effDpr,
    lodBand,
    priority,
    tiles: pendingTiles,
    cursor: 0,
    inkDark: !!inkDark,
    cancelGen: _cancelGen,
    notBeforeTs: safeDelay > 0 ? Date.now() + safeDelay : 0,
    superseded: false,
    onTileBatch,
    onComplete: mergedOnComplete,
    renderContext
  };

  insertTileJobByPriority(_prewarmQueue, jobEntry);
  _enqueuePrewarmTimer(safeDelay);
}

export function schedulePageOverviewInWorker(page, {
  inkDark = isPaperDark(state.isDarkMode, state.paperColor),
  onComplete = null,
  delayMs = 0,
  priority = 'normal'
} = {}) {
  const renderContext = _getRenderContextSnapshot();
  const perfTier = renderContext.perfTier || getStartupDevicePerfTier();
  const dpr = getPageOverviewTargetDpr(perfTier, renderContext.isIOS, renderContext.isAndroid);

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

  const safeDelay = Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0;
  const jobEntry = {
    kind: 'overview',
    page,
    dpr,
    inkDark: !!inkDark,
    priority,
    cancelGen: _cancelGen,
    notBeforeTs: safeDelay > 0 ? Date.now() + safeDelay : 0,
    superseded: false,
    onComplete: mergedOnComplete,
    renderContext
  };

  insertTileJobByPriority(_prewarmQueue, jobEntry);
  _enqueuePrewarmTimer(safeDelay);
}

async function _processTileJobBatch(job) {
  const { page, dpr, tiles, inkDark, renderContext } = job;
  const meta = ensurePageTileMeta(page);
  orderPendingTiles(job, _tileViews.get(page), _tileFocus.get(page),
    tile => hasTilePreview(meta, tile.tx, tile.ty, inkDark));
  const tasks = [];
  const strokeLookup = new Map();
  const batchStrokes = [];

  const registerStroke = (origIdx) => {
    let localIdx = strokeLookup.get(origIdx);
    if (localIdx != null) return localIdx;
    const rawStroke = page.strokes[origIdx];
    if (!strokePointCount(rawStroke)) return -1;
    localIdx = batchStrokes.length;
    batchStrokes.push(rawStroke);
    strokeLookup.set(origIdx, localIdx);
    return localIdx;
  };

  let batchLimit = getTilePrewarmBatchSize(renderContext?.perfTier || getStartupDevicePerfTier(), prioritizeInk());
  let batchPointsCount = 0;
  let batchHasPencil = false;
  const batchStartCursor = job.cursor;
  while (job.cursor < tiles.length && tasks.length < batchLimit) {
    const tile = tiles[job.cursor++];
    if (!tile) continue;
    if (!shouldRenderTileInWorker(page, tile.tx, tile.ty, dpr, inkDark)) continue;

    const { pageRev, tileRev } = getTileRevisionTokens(page, tile.tx, tile.ty);
    tile.tileRev = tileRev;
    const collected = collectTileStrokes(page, tile);
    let touchesPendingSmooth = false;
    let hasPencilStroke = false;
    let tilePointsCount = 0;
    for (let i = 0; i < collected.inkStrokes.length; i++) {
      const s = collected.inkStrokes[i];
      if (s?._postSmoothPending) {
        touchesPendingSmooth = true;
        break;
      }
      if (s?.tool === 'pencil') hasPencilStroke = true;
      tilePointsCount += strokePointCount(s);
    }
    if (touchesPendingSmooth) continue;

    const tileIsHeavy = (
      collected.inkStrokes.length > 48 ||
      tilePointsCount > 2200 ||
      (hasPencilStroke && tilePointsCount > 1200)
    );
    if (tasks.length > 0 && tileIsHeavy) {
      job.cursor--;
      break;
    }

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

    batchPointsCount += tilePointsCount;
    if (hasPencilStroke) batchHasPencil = true;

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

    // Su tile molto dense (o matita pesante) riduce il micro-batch a 1 tile per preemption rapida
    // evitando però di strozzare a 1 tile/IPC i tratti a matita leggeri su tier balanced/high.
    if (tileIsHeavy || batchStrokes.length > 64 || batchPointsCount > 5200 || (batchHasPencil && batchPointsCount > 3400)) {
      batchLimit = 1;
    } else if (batchHasPencil && batchLimit > 3) {
      batchLimit = 3;
    }
  }

  if (tasks.length === 0) {
    return { done: job.cursor >= tiles.length, applied: 0 };
  }

  if (_pausedForDrawing || state.isDrawing) {
    job.cursor = batchStartCursor;
    return { paused: true, applied: 0 };
  }

  const diagStart = activeInkTiming()?.timeline ? performance.now() : 0;
  const collectDiag = diagStart > 0;
  let results = null;
  let lastNewStrokes = 0;
  let outcome = 'applied';
  let pausedDuringWork = false;
  let workerDiag = null;
  let workerRecvEpochMs = 0;
  let prepMs = 0;
  let roundTripMs = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const tPrep = collectDiag ? performance.now() : 0;
    const delta = _prepareWorkerStrokeDelta(page, batchStrokes);
    if (collectDiag) prepMs += performance.now() - tPrep;
    lastNewStrokes = delta.newStrokeIds.length;
    const workerTasks = tasks.map((t) => ({
      tx: t.tx,
      ty: t.ty,
      x: t.x,
      y: t.y,
      w: t.w,
      h: t.h,
      dpr: t.dpr,
      inkDark: t.inkDark,
      pageRev: t.pageRev,
      tileRev: t.tileRev,
      hlStrokeIds: t.hlIndices.map((idx) => delta.allStrokeIds[idx]),
      inkStrokeIds: t.inkIndices.map((idx) => delta.allStrokeIds[idx])
    }));
    const transfer = delta.packedPoints.byteLength > 0 ? [delta.packedPoints.buffer] : undefined;
    const expectedGen = _prewarmGen;
    const tCall = collectDiag ? performance.now() : 0;
    results = await _callWorker('renderPageTiles', {
      strokeCacheKey: delta.strokeCacheKey,
      newStrokeIds: delta.newStrokeIds,
      tasks: workerTasks,
      strokeMetas: delta.strokeMetas,
      packedPoints: delta.packedPoints,
      renderContext,
      ...(collectDiag ? { collectDiag: true } : {})
    }, true, transfer, collectDiag ? (d, recvMs) => { workerDiag = d; workerRecvEpochMs = recvMs || 0; } : null);
    if (collectDiag) roundTripMs += performance.now() - tCall;

    if (results && results.cacheMiss === true) {
      if (job.superseded || job.pruned || job.cancelGen !== _cancelGen) {
        if (diagStart) _recordWorkerJobDiag(diagStart, { kind: 'tiles', priority: job.priority, outcome: 'cancelled', strokes: batchStrokes.length, newStrokes: lastNewStrokes, tiles: tasks.length, tilePoints: batchPointsCount, applied: 0, pageRev: meta?.pageRev || 0, workerEpoch: meta?.workerEpoch || 1, workerDirtyOps: meta?.workerDirtyOps || 0, ..._formatWorkerDiagFields(workerDiag, workerRecvEpochMs) });
        return { cancelled: true, applied: 0 };
      }
      if (diagStart) _recordWorkerJobDiag(diagStart, { kind: 'tiles', priority: job.priority, outcome: 'cacheMiss', strokes: batchStrokes.length, newStrokes: lastNewStrokes, tiles: tasks.length, tilePoints: batchPointsCount, applied: 0, pageRev: meta?.pageRev || 0, workerEpoch: meta?.workerEpoch || 1, workerDirtyOps: meta?.workerDirtyOps || 0, ..._formatWorkerDiagFields(workerDiag, workerRecvEpochMs) });
      _workerSyncedPages.delete(page);
      if (_pausedForDrawing || state.isDrawing) {
        job.cursor = batchStartCursor;
        return { paused: true, applied: 0 };
      }
      continue;
    }

    if (!Array.isArray(results)) {
      if (diagStart) _recordWorkerJobDiag(diagStart, { kind: 'tiles', priority: job.priority, outcome: 'empty', strokes: batchStrokes.length, newStrokes: lastNewStrokes, tiles: tasks.length, tilePoints: batchPointsCount, applied: 0, pageRev: meta?.pageRev || 0, workerEpoch: meta?.workerEpoch || 1, workerDirtyOps: meta?.workerDirtyOps || 0 });
      return { done: true, applied: 0 };
    }

    delta.commit();

    if (job.pruned || job.cancelGen !== _cancelGen) {
      _releaseResultBitmaps(results);
      if (diagStart) {
        _recordWorkerJobDiag(diagStart, { kind: 'tiles', priority: job.priority, outcome: 'cancelled', strokes: batchStrokes.length, newStrokes: lastNewStrokes, tiles: tasks.length, tilePoints: batchPointsCount, applied: 0, pageRev: meta?.pageRev || 0, workerEpoch: meta?.workerEpoch || 1, workerDirtyOps: meta?.workerDirtyOps || 0, ..._formatWorkerDiagFields(workerDiag, workerRecvEpochMs) });
        _scheduleWorkerPostRafDiag({ kind: 'tiles', outcome: 'cancelled', workerDiag, paintScheduled: false });
      }
      return { cancelled: true, applied: 0 };
    }

    // Non scartare tile già rasterizzate dal worker se la revisione è ancora valida:
    // installCachedTile controlla pageRev/tileRev ed evita loop di ricostruzioni ripetute.
    pausedDuringWork = Boolean(_pausedForDrawing || expectedGen !== _prewarmGen);
    break;
  }

  if (!Array.isArray(results)) {
    job.cursor = batchStartCursor;
    if (diagStart) _recordWorkerJobDiag(diagStart, { kind: 'tiles', priority: job.priority, outcome: 'empty', strokes: batchStrokes.length, newStrokes: lastNewStrokes, tiles: tasks.length, tilePoints: batchPointsCount, applied: 0, pageRev: meta?.pageRev || 0, workerEpoch: meta?.workerEpoch || 1, workerDirtyOps: meta?.workerDirtyOps || 0 });
    return { done: true, applied: 0 };
  }

  let applied = 0;
  const installedEntries = [];
  const tInstall = collectDiag ? performance.now() : 0;
  for (let i = 0; i < results.length; i++) {
    const res = results[i];
    if (!res) continue;
    const entry = installCachedTile(
      page,
      res,
      renderContext.perfTier,
      !!renderContext.isIOS,
      !!renderContext.isAndroid
    );
    if (entry) {
      applied++;
      installedEntries.push(entry);
    }
  }
  const installMs = collectDiag ? Math.round((performance.now() - tInstall) * 1000) / 1000 : 0;
  job._applied = (job._applied || 0) + applied;
  if (applied === 0) outcome = pausedDuringWork ? 'paused' : 'stale';
  else if (pausedDuringWork) outcome = 'pausedKept';
  const skipPaintNow = Boolean(pausedDuringWork && (_pausedForDrawing || state.isDrawing));
  const paintScheduled = Boolean(installedEntries.length > 0 && job.onTileBatch && !skipPaintNow && !job.pruned && job.cancelGen === _cancelGen);
  if (diagStart) {
    _recordWorkerJobDiag(diagStart, {
      kind: 'tiles',
      priority: job.priority,
      outcome,
      paintScheduled,
      strokes: batchStrokes.length,
      newStrokes: lastNewStrokes,
      tiles: tasks.length,
      tilePoints: batchPointsCount,
      applied,
      pageRev: meta?.pageRev || 0,
      workerEpoch: meta?.workerEpoch || 1,
      workerDirtyOps: meta?.workerDirtyOps || 0,
      prepMs: _roundDiagMs(prepMs),
      roundTripMs: _roundDiagMs(roundTripMs),
      ipcOverheadMs: workerDiag ? _roundDiagMs(Math.max(0, roundTripMs - (workerDiag.workerTotalMs || 0))) : null,
      installMs,
      ..._formatWorkerDiagFields(workerDiag, workerRecvEpochMs)
    });
    _scheduleWorkerPostRafDiag({ kind: 'tiles', outcome, workerDiag, paintScheduled });
  }
  if (paintScheduled) {
    job.onTileBatch(page, installedEntries);
  }
  if (pausedDuringWork && !job.superseded && job.cursor < tiles.length) {
    return { paused: true, applied, pausedDuringWork: true };
  }
  return {
    cancelled: Boolean(job.superseded),
    done: !job.superseded && job.cursor >= tiles.length,
    applied,
    pausedDuringWork
  };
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
    if (!strokePointCount(s)) continue;
    const localIdx = batchStrokes.length;
    batchStrokes.push(s);
    if (s.tool === 'highlighter') hlIndices.push(localIdx);
    else inkIndices.push(localIdx);
  }

  if (batchStrokes.length === 0) {
    return { done: true, applied: 0 };
  }

  const diagStart = activeInkTiming()?.timeline ? performance.now() : 0;
  const collectDiag = diagStart > 0;
  let res = null;
  let lastNewStrokes = 0;
  let pausedDuringWork = false;
  let workerDiag = null;
  let workerRecvEpochMs = 0;
  let prepMs = 0;
  let roundTripMs = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const tPrep = collectDiag ? performance.now() : 0;
    const delta = _prepareWorkerStrokeDelta(page, batchStrokes);
    if (collectDiag) prepMs += performance.now() - tPrep;
    lastNewStrokes = delta.newStrokeIds.length;
    const transfer = delta.packedPoints.byteLength > 0 ? [delta.packedPoints.buffer] : undefined;
    const expectedGen = _prewarmGen;
    const tCall = collectDiag ? performance.now() : 0;
    res = await _callWorker('renderPageOverview', {
      strokeCacheKey: delta.strokeCacheKey,
      newStrokeIds: delta.newStrokeIds,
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
        hlStrokeIds: hlIndices.map((idx) => delta.allStrokeIds[idx]),
        inkStrokeIds: inkIndices.map((idx) => delta.allStrokeIds[idx])
      },
      strokeMetas: delta.strokeMetas,
      packedPoints: delta.packedPoints,
      renderContext,
      ...(collectDiag ? { collectDiag: true } : {})
    }, true, transfer, collectDiag ? (d, recvMs) => { workerDiag = d; workerRecvEpochMs = recvMs || 0; } : null);
    if (collectDiag) roundTripMs += performance.now() - tCall;

    if (res && res.cacheMiss === true) {
      if (job.superseded || job.cancelGen !== _cancelGen) {
        if (diagStart) _recordWorkerJobDiag(diagStart, { kind: 'overview', priority: job.priority, outcome: 'cancelled', strokes: batchStrokes.length, newStrokes: lastNewStrokes, applied: 0, pageRev, workerEpoch: meta?.workerEpoch || 1, workerDirtyOps: meta?.workerDirtyOps || 0, ..._formatWorkerDiagFields(workerDiag, workerRecvEpochMs) });
        return { cancelled: true, applied: 0 };
      }
      if (diagStart) _recordWorkerJobDiag(diagStart, { kind: 'overview', priority: job.priority, outcome: 'cacheMiss', strokes: batchStrokes.length, newStrokes: lastNewStrokes, applied: 0, pageRev, workerEpoch: meta?.workerEpoch || 1, workerDirtyOps: meta?.workerDirtyOps || 0, ..._formatWorkerDiagFields(workerDiag, workerRecvEpochMs) });
      _workerSyncedPages.delete(page);
      if (_pausedForDrawing || state.isDrawing) return { paused: true, applied: 0 };
      continue;
    }

    if (!res) {
      if (diagStart) _recordWorkerJobDiag(diagStart, { kind: 'overview', priority: job.priority, outcome: 'empty', strokes: batchStrokes.length, newStrokes: lastNewStrokes, applied: 0, pageRev, workerEpoch: meta?.workerEpoch || 1, workerDirtyOps: meta?.workerDirtyOps || 0 });
      return { done: true, applied: 0 };
    }

    delta.commit();

    if (job.superseded || job.cancelGen !== _cancelGen) {
      if (res.inkBitmap) releaseCanvasSurface(res.inkBitmap);
      if (res.hlBitmap) releaseCanvasSurface(res.hlBitmap);
      if (diagStart) {
        _recordWorkerJobDiag(diagStart, { kind: 'overview', priority: job.priority, outcome: 'cancelled', strokes: batchStrokes.length, newStrokes: lastNewStrokes, applied: 0, pageRev, workerEpoch: meta?.workerEpoch || 1, workerDirtyOps: meta?.workerDirtyOps || 0, ..._formatWorkerDiagFields(workerDiag, workerRecvEpochMs) });
        _scheduleWorkerPostRafDiag({ kind: 'overview', outcome: 'cancelled', workerDiag, paintScheduled: false });
      }
      return { cancelled: true, applied: 0 };
    }

    pausedDuringWork = Boolean(_pausedForDrawing || expectedGen !== _prewarmGen);
    if (pausedDuringWork) {
      // Non scartare né riaccodare un'overview ormai già rasterizzata se la pagina
      // non è cambiata: installarla in cache evita il loop di ricostruzioni ripetute.
      const liveMeta = ensurePageTileMeta(page);
      if (!liveMeta || liveMeta.pageRev !== pageRev || (liveMeta.overviewVersion || 1) !== overviewVersion) {
        if (res.inkBitmap) releaseCanvasSurface(res.inkBitmap);
        if (res.hlBitmap) releaseCanvasSurface(res.hlBitmap);
        if (diagStart) _recordWorkerJobDiag(diagStart, { kind: 'overview', priority: job.priority, outcome: 'stale', strokes: batchStrokes.length, newStrokes: lastNewStrokes, applied: 0, pageRev, workerEpoch: meta?.workerEpoch || 1, workerDirtyOps: meta?.workerDirtyOps || 0, ..._formatWorkerDiagFields(workerDiag, workerRecvEpochMs) });
        return { done: true, applied: 0 };
      }
    }
    break;
  }

  if (!res || res.cacheMiss === true) {
    if (diagStart) _recordWorkerJobDiag(diagStart, { kind: 'overview', priority: job.priority, outcome: 'empty', strokes: batchStrokes.length, newStrokes: lastNewStrokes, applied: 0, pageRev, workerEpoch: meta?.workerEpoch || 1, workerDirtyOps: meta?.workerDirtyOps || 0 });
    return { done: true, applied: 0 };
  }

  const tInstall = collectDiag ? performance.now() : 0;
  const entry = installCachedPageOverview(
    page,
    res,
    renderContext.perfTier,
    !!renderContext.isIOS,
    !!renderContext.isAndroid
  );
  const installMs = collectDiag ? _roundDiagMs(performance.now() - tInstall) : 0;
  const applied = entry ? 1 : 0;
  job._applied = (job._applied || 0) + applied;
  const outcome = applied ? (pausedDuringWork ? 'pausedKept' : 'applied') : 'stale';
  const paintScheduled = Boolean(applied > 0 && job.onComplete && !(pausedDuringWork && (_pausedForDrawing || state.isDrawing)));
  if (diagStart) {
    _recordWorkerJobDiag(diagStart, {
      kind: 'overview',
      priority: job.priority,
      outcome,
      paintScheduled,
      strokes: batchStrokes.length,
      newStrokes: lastNewStrokes,
      applied,
      pageRev,
      workerEpoch: meta?.workerEpoch || 1,
      workerDirtyOps: meta?.workerDirtyOps || 0,
      prepMs: _roundDiagMs(prepMs),
      roundTripMs: _roundDiagMs(roundTripMs),
      ipcOverheadMs: workerDiag ? _roundDiagMs(Math.max(0, roundTripMs - (workerDiag.workerTotalMs || 0))) : null,
      installMs,
      ..._formatWorkerDiagFields(workerDiag, workerRecvEpochMs)
    });
    _scheduleWorkerPostRafDiag({ kind: 'overview', outcome, workerDiag, paintScheduled });
  }
  return { done: true, applied, pausedDuringWork };
}

async function _drainPrewarmQueue() {
  if (_prewarmActive || _pausedForDrawing || state.isDrawing || state.currentStroke) return;
  const worker = _getWorker();
  if (!worker) {
    // Nessun Worker OffscreenCanvas disponibile: svuota notificando così i caller non restano appesi
    _flushDrainedCallbacks(_activePrewarmJob);
    _activePrewarmJob = null;
    return;
  }

  _prewarmActive = true;
  let shouldRestartAfterPaused = false;
  try {
    while (_prewarmQueue.length > 0) {
      if (_pausedForDrawing || state.isDrawing || state.currentStroke) break;

      const job = takeNextReadyTileJob(_prewarmQueue, Date.now(), state.pages?.[state.activePageIndex]);
      if (!job) break;
      if (job.superseded || job.cancelGen !== _cancelGen || !job.page || !Array.isArray(job.page.strokes)) {
        continue;
      }

      if (job.kind === 'completion') {
        deliverRenderCompletion(job);
        activeInkTiming()?.timeline.event('workerCompletion', performance.now(), {
          kind: job.source, applied: job._applied
        });
        continue;
      }

      if (job.kind === 'tiles' || job.kind === 'overview') {
        // A paused worker can transfer its pixels after resume. Treat the
        // completion as deferred even if the pen has already lifted by then.
        job.startGen ??= _prewarmGen;
        job.diagSession = activeInkTiming()?.timeline.sessionToken;
        job.diagSettingsId = activeInkTiming()?.timeline.current?.id;
        job._diagStartMs = performance.now();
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
          job.onComplete = null;
          job.onTileBatch = null;
          job.page = null;
          job.tiles = null;
          job.renderContext = null;
          continue;
        }
        if (res.paused) {
          if (job.kind === 'overview' && job.priority === 'low') {
            job.notBeforeTs = Date.now() + OVERVIEW_IDLE_DELAY_MS;
          }
          requeueTileJobFront(_prewarmQueue, job);
          shouldRestartAfterPaused = true;
          break;
        }
        if (res.done) {
          if (_pausedForDrawing || state.isDrawing || state.currentStroke) {
            shouldRestartAfterPaused = deferRenderCompletion(_prewarmQueue, job);
          } else {
            deliverRenderCompletion(job, job.startGen !== _prewarmGen);
          }
          job.onTileBatch = null;
          job.page = null;
          job.tiles = null;
          job.renderContext = null;
          if (shouldRestartAfterPaused) break;
        } else {
          requeueTileJobFront(_prewarmQueue, job);
        }
      }
    }
  } catch (err) {
    // Silenzioso: se il worker fallisce, le callback vengono drenate e il main thread renderizza comunque
    const diag = activeInkTiming()?.timeline;
    if (diag) {
      diag.event('workerJob', performance.now(), {
        kind: _activePrewarmJob?.kind || 'unknown',
        outcome: 'error',
        error: String(err?.message || err || 'unknown').slice(0, 80)
      });
    }
    _flushDrainedCallbacks(_activePrewarmJob);
    _activePrewarmJob = null;
  } finally {
    _prewarmActive = false;
    const nextDelay = getNextTileJobDelayMs(_prewarmQueue, Date.now());
    if (shouldRestartPrewarmQueue({
      pausedForDrawing: _pausedForDrawing,
      isDrawing: state.isDrawing,
      hasCurrentStroke: Boolean(state.currentStroke),
      hasDrawResumeTimer: _drawResumeTimer !== null,
      queueLength: _prewarmQueue.length,
      sawPaused: shouldRestartAfterPaused
    })) {
      _enqueuePrewarmTimer(Math.max(16, nextDelay ?? 16));
    } else if (
      nextDelay !== null &&
      !_pausedForDrawing &&
      !state.isDrawing &&
      !state.currentStroke &&
      _drawResumeTimer === null
    ) {
      _enqueuePrewarmTimer(Math.max(16, nextDelay));
    }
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
  _signalRasterPause(false);
  _resetWorkerSyncCache();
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
  _clearPauseEvents();
  cancelBackgroundPagePrewarm();
  _pausedForDrawing = false;
  _activePrewarmJob = null;
  _resetWorkerSyncCache();
  if (_worker) {
    try { _worker.terminate(); } catch {}
    _worker = null;
    for (const p of _pending.values()) p.reject(new Error('render worker terminated'));
    _pending.clear();
  }
}
