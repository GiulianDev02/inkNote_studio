/**
 * @module notebook/render/render.worker
 *
 * Web Worker per rasterizzazione OffscreenCanvas in background:
 *   - Cache bitmap per tratti (`ImageBitmap` zero-copy verso main thread)
 *   - Pre-warm pagine adiacenti dopo zoom o cambio pagina
 *   - Miniature Pagina 1 per la libreria
 */

import { createRasterActivity, createRasterGate } from './render-worker-queue.js';
import { renderTileLayersToSurfaces, decodeTileBatchStrokes } from './tiles/tile-renderer.js';
import { releasePostSmoothingScratch } from '../tools/filters/post-smoothing.js';
import { releaseDiagonalWobbleScratch } from '../tools/filters/diagonal-wobble-filter.js';
import {
  releaseCanvasSurface,
  canvasSurfaceToWebpBlob,
  THUMBNAIL_WEBP_QUALITY
} from './canvas-factory.js';
import { releaseHighlighterLayerSurface } from './highlighter-layer.js';
import { releaseStrokeScratchSurface } from './ink-ribbon.js';
import {
  beginPencilRenderDiag,
  endPencilRenderDiag,
  releasePencilGrainCaches
} from './pencil-grain.js';
import {
  LIBRARY_THUMB_W,
  LIBRARY_THUMB_H,
  paintLibraryThumbnailOntoSurface
} from '../../library/library-thumbnail-core.js';

const MAX_TILE_SCRATCH_VARIANTS_DESKTOP = 6;
const MAX_TILE_SCRATCH_VARIANTS_DESKTOP_LOW = 4;
const MAX_TILE_SCRATCH_VARIANTS_COMPACT = 2;
const MAX_CACHED_STROKE_PAGES_DESKTOP = 6;
const MAX_CACHED_STROKE_PAGES_DESKTOP_LOW = 4;
const MAX_CACHED_STROKE_PAGES_COMPACT = 2;

function _isMobileWorkerBudget(renderContext) {
  return Boolean(renderContext?.isIOS || renderContext?.isAndroid);
}

function _getWorkerTileScratchLimit(renderContext) {
  if (_isMobileWorkerBudget(renderContext)) return MAX_TILE_SCRATCH_VARIANTS_COMPACT;
  if (renderContext?.perfTier === 'low') return MAX_TILE_SCRATCH_VARIANTS_DESKTOP_LOW;
  return MAX_TILE_SCRATCH_VARIANTS_DESKTOP;
}

function _getWorkerStrokePagesLimit(renderContext) {
  if (_isMobileWorkerBudget(renderContext)) return MAX_CACHED_STROKE_PAGES_COMPACT;
  if (renderContext?.perfTier === 'low') return MAX_CACHED_STROKE_PAGES_DESKTOP_LOW;
  return MAX_CACHED_STROKE_PAGES_DESKTOP;
}

let _scratch = null;
const _tileInkScratchPool = new Map();
const _tileHlScratchPool = new Map();
let _overviewInkScratch = null;
let _overviewHlScratch = null;
const _workerStrokeCache = new Map();

function _releasePoolSurfaces(pool) {
  for (const surface of pool.values()) {
    releaseCanvasSurface(surface);
  }
  pool.clear();
}

function _releaseWorkerScratchSurfaces(clearStrokeCache = true) {
  releaseCanvasSurface(_scratch);
  _releasePoolSurfaces(_tileInkScratchPool);
  _releasePoolSurfaces(_tileHlScratchPool);
  releaseCanvasSurface(_overviewInkScratch);
  releaseCanvasSurface(_overviewHlScratch);
  _scratch = null;
  _overviewInkScratch = null;
  _overviewHlScratch = null;
  if (clearStrokeCache) {
    _workerStrokeCache.clear();
  }
  releaseHighlighterLayerSurface();
  releaseStrokeScratchSurface();
  releasePencilGrainCaches();
  releasePostSmoothingScratch();
  releaseDiagonalWobbleScratch();
}

function _acquirePooledTileSurface(pool, w, h, maxVariants = MAX_TILE_SCRATCH_VARIANTS_DESKTOP) {
  const safeW = Math.max(1, Math.floor(Number(w) || 1));
  const safeH = Math.max(1, Math.floor(Number(h) || 1));
  const key = `${safeW}x${safeH}`;
  const cached = pool.get(key);
  if (cached) {
    pool.delete(key);
    pool.set(key, cached);
    return cached;
  }
  while (pool.size >= maxVariants) {
    const oldestKey = pool.keys().next().value;
    if (oldestKey === undefined) break;
    const oldSurface = pool.get(oldestKey);
    pool.delete(oldestKey);
    releaseCanvasSurface(oldSurface);
  }
  const surface = new OffscreenCanvas(safeW, safeH);
  pool.set(key, surface);
  return surface;
}

function _ensureOffscreenSurface(current, w, h) {
  const safeW = Math.max(1, Math.floor(Number(w) || 1));
  const safeH = Math.max(1, Math.floor(Number(h) || 1));
  if (!current) {
    return new OffscreenCanvas(safeW, safeH);
  }
  if (current.width !== safeW) current.width = safeW;
  if (current.height !== safeH) current.height = safeH;
  return current;
}

function _ensureOffscreen(w, h) {
  _scratch = _ensureOffscreenSurface(_scratch, w, h);
  return _scratch;
}

function _extractCachePageKey(cacheKey) {
  if (typeof cacheKey !== 'string' || !cacheKey) return null;
  const firstSep = cacheKey.indexOf(':');
  if (firstSep < 0) return cacheKey;
  const lastSep = cacheKey.lastIndexOf(':');
  const prevSep = lastSep > firstSep ? cacheKey.lastIndexOf(':', lastSep - 1) : -1;
  if (prevSep > firstSep) {
    return cacheKey.slice(firstSep + 1, prevSep);
  }
  return cacheKey.slice(firstSep + 1);
}

function _evictStalePageCacheEntries(nextCacheKey) {
  const pageKey = _extractCachePageKey(nextCacheKey);
  if (!pageKey) return;
  for (const existingKey of _workerStrokeCache.keys()) {
    if (existingKey !== nextCacheKey && _extractCachePageKey(existingKey) === pageKey) {
      _workerStrokeCache.delete(existingKey);
    }
  }
}

function _getOrCreateStrokeCachePageMap(cacheKey, maxPages = MAX_CACHED_STROKE_PAGES_DESKTOP) {
  let pageMap = _workerStrokeCache.get(cacheKey);
  if (pageMap) {
    _workerStrokeCache.delete(cacheKey);
    _workerStrokeCache.set(cacheKey, pageMap);
    return pageMap;
  }
  _evictStalePageCacheEntries(cacheKey);
  while (_workerStrokeCache.size >= maxPages) {
    const oldestKey = _workerStrokeCache.keys().next().value;
    if (oldestKey === undefined) break;
    _workerStrokeCache.delete(oldestKey);
  }
  pageMap = new Map();
  _workerStrokeCache.set(cacheKey, pageMap);
  return pageMap;
}

const _roundMs = (v) => Math.round(v * 1000) / 1000;
const _epochMs = () => (Number.isFinite(performance.timeOrigin) ? performance.timeOrigin : 0) + performance.now();

function _countWorkerScratchSurfaces() {
  return (
    _tileInkScratchPool.size +
    _tileHlScratchPool.size +
    (_overviewInkScratch ? 1 : 0) +
    (_overviewHlScratch ? 1 : 0)
  );
}

function _countWorkerCachedStrokes() {
  let total = 0;
  for (const pageMap of _workerStrokeCache.values()) {
    total += pageMap.size;
  }
  return total;
}

function _resolveTaskStrokesFromPayload(data, collectDiag = false) {
  const tStart = collectDiag ? performance.now() : 0;
  let decodeMs = 0;
  const cacheKey = typeof data?.strokeCacheKey === 'string' && data.strokeCacheKey ? data.strokeCacheKey : null;
  if (cacheKey) {
    const maxPages = _getWorkerStrokePagesLimit(data?.renderContext);
    const pageMap = _getOrCreateStrokeCachePageMap(cacheKey, maxPages);
    const newIds = Array.isArray(data?.newStrokeIds) ? data.newStrokeIds : null;
    const metas = Array.isArray(data?.strokeMetas) ? data.strokeMetas : null;
    if (newIds && metas && newIds.length > 0 && newIds.length === metas.length) {
      const decodedNew = decodeTileBatchStrokes({
        strokeMetas: metas,
        packedPoints: data.packedPoints
      });
      for (let i = 0; i < newIds.length; i++) {
        if (decodedNew[i]) {
          pageMap.set(newIds[i], decodedNew[i]);
        }
      }
      if (collectDiag) decodeMs = performance.now() - tStart;
    }
    return { pageMap, strokes: null, decodeMs };
  }

  const strokes = Array.isArray(data?.strokeMetas)
    ? decodeTileBatchStrokes({ strokeMetas: data.strokeMetas, packedPoints: data.packedPoints })
    : (data?.strokes || []);
  if (collectDiag) decodeMs = performance.now() - tStart;
  return { pageMap: null, strokes, decodeMs };
}

function _collectTaskStrokeLists(task, { pageMap, strokes }) {
  const hlStrokes = [];
  const inkStrokes = [];
  if (pageMap && (Array.isArray(task.hlStrokeIds) || Array.isArray(task.inkStrokeIds))) {
    if (Array.isArray(task.hlStrokeIds)) {
      for (let j = 0; j < task.hlStrokeIds.length; j++) {
        const s = pageMap.get(task.hlStrokeIds[j]);
        if (!s) return { cacheMiss: true };
        hlStrokes.push(s);
      }
    }
    if (Array.isArray(task.inkStrokeIds)) {
      for (let j = 0; j < task.inkStrokeIds.length; j++) {
        const s = pageMap.get(task.inkStrokeIds[j]);
        if (!s) return { cacheMiss: true };
        inkStrokes.push(s);
      }
    }
    return { cacheMiss: false, hlStrokes, inkStrokes };
  }

  if (Array.isArray(task.hlIndices)) {
    for (let j = 0; j < task.hlIndices.length; j++) {
      const s = strokes[task.hlIndices[j]];
      if (s) hlStrokes.push(s);
    }
  }
  if (Array.isArray(task.inkIndices)) {
    for (let j = 0; j < task.inkIndices.length; j++) {
      const s = strokes[task.inkIndices[j]];
      if (s) inkStrokes.push(s);
    }
  }
  return { cacheMiss: false, hlStrokes, inkStrokes };
}

async function _exportBitmap(offscreen) {
  if (typeof offscreen.transferToImageBitmap === 'function') {
    return offscreen.transferToImageBitmap();
  }
  return createImageBitmap(offscreen);
}

const rasterGate = createRasterGate();
const activity = createRasterActivity(info => self.postMessage({ type: 'inkQuiet', ...info }));

async function waitForInk() {
  const start = performance.now();
  activity.leave(_epochMs());
  // Let queued inkPause messages run before transferring the finished bitmaps.
  await new Promise(resolve => setTimeout(resolve, 0));
  await rasterGate.wait();
  activity.enter();
  return performance.now() - start;
}

self.onmessage = async (e) => {
  const { id, type, prioritizeInk } = e.data || {};
  if (type === 'inkPause') {
    activity.setPause(e.data.paused ? _epochMs() : null);
    if (e.data.paused) rasterGate.pause();
    else rasterGate.resume();
    if (e.data.probe) activity.observe(e.data.probe);
    return;
  }
  if (type === 'inkProbe') {
    activity.observe(e.data.probe);
    return;
  }
  let entered = false;
  try {
    if (type === 'releaseScratch') {
      _releaseWorkerScratchSurfaces(true);
      if (id != null) self.postMessage({ id, ok: true, result: true });
      return;
    }

    if (typeof OffscreenCanvas === 'undefined') {
      throw new Error('OffscreenCanvas non supportato nel worker');
    }

    if (prioritizeInk) await rasterGate.wait();
    activity.enter();
    entered = true;
    if (type === 'renderPageTiles') {
      const { tasks = [], renderContext = null, collectDiag = false, mainSendEpochMs = null } = e.data;
        const jobStart = collectDiag ? performance.now() : 0;
        const workerStartEpochMs = collectDiag ? _epochMs() : 0;
        const queueWaitMs = (collectDiag && Number.isFinite(mainSendEpochMs) && mainSendEpochMs > 0)
          ? Math.max(0, workerStartEpochMs - mainSendEpochMs)
          : null;
        const resolved = _resolveTaskStrokesFromPayload(e.data, collectDiag);
        const results = [];
        const transfer = [];
        const tileDetails = collectDiag ? [] : null;
        let renderMs = 0;
        let exportMs = 0;
        let pencilStrokes = 0;
        let pencilRenderMs = 0;
        let pencilDabs = 0;
        let pencilRotatedDabs = 0;
        let pencilSkippedDabs = 0;
        let tilePxArea = 0;
        let hlCount = 0;
        let inkCount = 0;
        let lastPxW = 0;
        let lastPxH = 0;
        let lastDpr = 0;
        try {
        for (let i = 0; i < tasks.length; i++) {
          const task = tasks[i];
          if (!task) continue;

          const tileStart = collectDiag ? performance.now() : 0;
          const collected = _collectTaskStrokeLists(task, resolved);
          if (collected.cacheMiss) {
            for (let t = 0; t < transfer.length; t++) {
              releaseCanvasSurface(transfer[t]);
            }
            const diag = collectDiag
              ? { tileDetails, workerDecodeMs: _roundMs(resolved.decodeMs), workerTotalMs: _roundMs(performance.now() - jobStart) }
              : undefined;
            self.postMessage({ id, ok: true, result: { cacheMiss: true }, ...(diag ? { diag } : {}) });
            return;
          }
          const { hlStrokes, inkStrokes } = collected;
          let detail;
          if (collectDiag) {
            detail = {
              tx: task.tx, ty: task.ty, dpr: task.dpr,
              startOffsetMs: _roundMs(tileStart - jobStart),
              strokes: hlStrokes.length + inkStrokes.length,
              inkStrokes: inkStrokes.length, hlStrokes: hlStrokes.length,
              pencilStrokes: 0, pencilDabs: 0, pencilRenderMs: 0,
              renderMs: 0, exportMs: 0, totalMs: 0
            };
            tileDetails.push(detail);
            hlCount += hlStrokes.length;
            inkCount += inkStrokes.length;
            for (let j = 0; j < inkStrokes.length; j++) {
              if (inkStrokes[j]?.tool === 'pencil') detail.pencilStrokes++;
            }
            pencilStrokes += detail.pencilStrokes;
          }

          if (hlStrokes.length === 0 && inkStrokes.length === 0) {
            if (detail) detail.totalMs = _roundMs(performance.now() - tileStart);
            results.push({
              tx: task.tx,
              ty: task.ty,
              x: task.x,
              y: task.y,
              w: task.w,
              h: task.h,
              dpr: task.dpr,
              inkDark: !!task.inkDark,
              pageRev: task.pageRev,
              tileRev: task.tileRev,
              empty: true,
              inkBitmap: null,
              hlBitmap: null,
              hlLayerAlpha: 0
            });
            continue;
          }

          const pxW = Math.max(1, Math.round(task.w * task.dpr));
          const pxH = Math.max(1, Math.round(task.h * task.dpr));
          if (collectDiag) {
            lastPxW = pxW;
            lastPxH = pxH;
            lastDpr = task.dpr;
            tilePxArea += pxW * pxH;
          }
          const maxScratchVariants = _getWorkerTileScratchLimit(renderContext);
          const hlSurface = hlStrokes.length > 0
            ? _acquirePooledTileSurface(_tileHlScratchPool, pxW, pxH, maxScratchVariants)
            : null;
          const inkSurface = inkStrokes.length > 0
            ? _acquirePooledTileSurface(_tileInkScratchPool, pxW, pxH, maxScratchVariants)
            : null;

          const tRender = collectDiag ? performance.now() : 0;
          if (collectDiag) beginPencilRenderDiag();
          let rendered;
          let pencilDiag = null;
          try {
            rendered = renderTileLayersToSurfaces({
              hlSurface,
              inkSurface,
              tile: task,
              dpr: task.dpr,
              inkDark: !!task.inkDark,
              hlStrokes,
              inkStrokes,
              renderContext
            });
          } finally {
            if (collectDiag) pencilDiag = endPencilRenderDiag();
          }
          if (collectDiag) {
            const elapsed = performance.now() - tRender;
            renderMs += elapsed;
            detail.renderMs = _roundMs(elapsed);
            if (pencilDiag) {
              detail.pencilDabs = pencilDiag.dabs;
              detail.pencilRenderMs = _roundMs(pencilDiag.ms);
              pencilRenderMs += pencilDiag.ms;
              pencilDabs += pencilDiag.dabs;
              pencilRotatedDabs += pencilDiag.rotatedDabs;
              pencilSkippedDabs += pencilDiag.skippedDabs;
            }
          }

          const tExport = collectDiag ? performance.now() : 0;
          let hlBitmap = null;
          let inkBitmap = null;
          if (rendered.hasHl && hlSurface) {
            hlBitmap = await _exportBitmap(hlSurface);
            transfer.push(hlBitmap);
          }
          if (rendered.hasInk && inkSurface) {
            inkBitmap = await _exportBitmap(inkSurface);
            transfer.push(inkBitmap);
          }
          if (detail) {
            const finished = performance.now();
            exportMs += finished - tExport;
            detail.exportMs = _roundMs(finished - tExport);
            detail.totalMs = _roundMs(finished - tileStart);
          }

          results.push({
            tx: task.tx,
            ty: task.ty,
            x: task.x,
            y: task.y,
            w: task.w,
            h: task.h,
            dpr: task.dpr,
            inkDark: !!task.inkDark,
            pageRev: task.pageRev,
            tileRev: task.tileRev,
            empty: !inkBitmap && !hlBitmap,
            inkBitmap,
            hlBitmap,
            hlLayerAlpha: rendered.hlLayerAlpha || 0
          });
        }

        const yieldMs = prioritizeInk ? await waitForInk() : 0;
        const diag = collectDiag ? {
          tileDetails, workerStartEpochMs,
          workerYieldMs: _roundMs(yieldMs),
          queueWaitMs: queueWaitMs === null ? null : _roundMs(queueWaitMs),
          workerDecodeMs: _roundMs(resolved.decodeMs),
          workerRenderMs: _roundMs(renderMs),
          workerExportMs: _roundMs(exportMs),
          workerTotalMs: _roundMs(performance.now() - jobStart),
          workerDoneEpochMs: _epochMs(),
          pencilStrokes,
          pencilRenderMs: _roundMs(pencilRenderMs),
          pencilDabs,
          pencilRotatedDabs,
          pencilSkippedDabs,
          hlStrokes: hlCount,
          inkStrokes: inkCount,
          tilePxW: lastPxW,
          tilePxH: lastPxH,
          tilePxArea,
          dpr: lastDpr,
          cachedPages: _workerStrokeCache.size,
          workerStrokeCount: _countWorkerCachedStrokes(),
          workerScratchCount: _countWorkerScratchSurfaces()
        } : undefined;
        self.postMessage({ id, ok: true, result: results, ...(diag ? { diag } : {}) }, transfer);
      } catch (err) {
        for (let t = 0; t < transfer.length; t++) {
          releaseCanvasSurface(transfer[t]);
        }
        throw err;
      }
      return;
    }

    if (type === 'renderPageOverview') {
      const { task = null, renderContext = null, collectDiag = false, mainSendEpochMs = null } = e.data;
        if (!task || !(task.dpr > 0)) {
          self.postMessage({ id, ok: true, result: null });
          return;
        }
        const jobStart = collectDiag ? performance.now() : 0;
        const workerStartEpochMs = collectDiag ? _epochMs() : 0;
        const queueWaitMs = (collectDiag && Number.isFinite(mainSendEpochMs) && mainSendEpochMs > 0)
          ? Math.max(0, workerStartEpochMs - mainSendEpochMs)
          : null;
        const resolved = _resolveTaskStrokesFromPayload(e.data, collectDiag);
        const collected = _collectTaskStrokeLists(task, resolved);
        if (collected.cacheMiss) {
          const diag = collectDiag
            ? { workerDecodeMs: _roundMs(resolved.decodeMs), workerTotalMs: _roundMs(performance.now() - jobStart) }
            : undefined;
          self.postMessage({ id, ok: true, result: { cacheMiss: true }, ...(diag ? { diag } : {}) });
          return;
        }
        const { hlStrokes, inkStrokes } = collected;
        let pencilStrokes = 0;
        if (collectDiag) {
          for (let j = 0; j < inkStrokes.length; j++) {
            if (inkStrokes[j]?.tool === 'pencil') pencilStrokes++;
          }
        }

        if (hlStrokes.length === 0 && inkStrokes.length === 0) {
          self.postMessage({
            id,
            ok: true,
            result: {
              dpr: task.dpr,
              inkDark: !!task.inkDark,
              pageRev: task.pageRev,
              overviewVersion: task.overviewVersion || 1,
              empty: true,
              inkBitmap: null,
              hlBitmap: null,
              hlLayerAlpha: 0
            }
          });
          return;
        }

        const pxW = Math.max(1, Math.round(task.w * task.dpr));
        const pxH = Math.max(1, Math.round(task.h * task.dpr));
        const hlSurface = hlStrokes.length > 0
          ? (_overviewHlScratch = _ensureOffscreenSurface(_overviewHlScratch, pxW, pxH))
          : null;
        const inkSurface = inkStrokes.length > 0
          ? (_overviewInkScratch = _ensureOffscreenSurface(_overviewInkScratch, pxW, pxH))
          : null;

        const tRender = collectDiag ? performance.now() : 0;
        if (collectDiag) beginPencilRenderDiag();
        let rendered;
        let pencilDiag = null;
        try {
          rendered = renderTileLayersToSurfaces({
            hlSurface,
            inkSurface,
            tile: task,
            dpr: task.dpr,
            inkDark: !!task.inkDark,
            hlStrokes,
            inkStrokes,
            renderContext
          });
        } finally {
          if (collectDiag) pencilDiag = endPencilRenderDiag();
        }
        const renderMs = collectDiag ? performance.now() - tRender : 0;

        const transfer = [];
        try {
          const tExport = collectDiag ? performance.now() : 0;
          let hlBitmap = null;
          let inkBitmap = null;
          if (rendered.hasHl && hlSurface) {
            hlBitmap = await _exportBitmap(hlSurface);
            transfer.push(hlBitmap);
          }
          if (rendered.hasInk && inkSurface) {
            inkBitmap = await _exportBitmap(inkSurface);
            transfer.push(inkBitmap);
          }
          const exportMs = collectDiag ? performance.now() - tExport : 0;

          const yieldMs = prioritizeInk ? await waitForInk() : 0;
          const diag = collectDiag ? {
            workerYieldMs: _roundMs(yieldMs),
            queueWaitMs: queueWaitMs === null ? null : _roundMs(queueWaitMs),
            workerDecodeMs: _roundMs(resolved.decodeMs),
            workerRenderMs: _roundMs(renderMs),
            workerExportMs: _roundMs(exportMs),
            workerTotalMs: _roundMs(performance.now() - jobStart),
            workerDoneEpochMs: _epochMs(),
            pencilStrokes,
            pencilRenderMs: pencilDiag ? _roundMs(pencilDiag.ms) : 0,
            pencilDabs: pencilDiag ? pencilDiag.dabs : 0,
            pencilRotatedDabs: pencilDiag ? pencilDiag.rotatedDabs : 0,
            pencilSkippedDabs: pencilDiag ? pencilDiag.skippedDabs : 0,
            hlStrokes: hlStrokes.length,
            inkStrokes: inkStrokes.length,
            tilePxW: pxW,
            tilePxH: pxH,
            tilePxArea: pxW * pxH,
            dpr: task.dpr,
            cachedPages: _workerStrokeCache.size,
            workerStrokeCount: _countWorkerCachedStrokes(),
            workerScratchCount: _countWorkerScratchSurfaces()
          } : undefined;
          self.postMessage({
            id,
            ok: true,
            result: {
              dpr: task.dpr,
              inkDark: !!task.inkDark,
              pageRev: task.pageRev,
              overviewVersion: task.overviewVersion || 1,
              empty: !inkBitmap && !hlBitmap,
              inkBitmap,
              hlBitmap,
              hlLayerAlpha: rendered.hlLayerAlpha || 0
            },
            ...(diag ? { diag } : {})
          }, transfer);
      } catch (err) {
        for (let t = 0; t < transfer.length; t++) {
          releaseCanvasSurface(transfer[t]);
        }
        throw err;
      }
      return;
    }

    if (type === 'renderLibraryThumbnails') {
      const { items = [] } = e.data;
        const results = [];
        const transfer = [];
        try {
          for (let i = 0; i < items.length; i++) {
            if (prioritizeInk && i > 0) await waitForInk();
            const item = items[i];
            if (!item || !item.key) continue;
            const w = item.width || LIBRARY_THUMB_W;
            const h = item.height || LIBRARY_THUMB_H;
            const surface = _ensureOffscreen(w, h);
            const ok = paintLibraryThumbnailOntoSurface(surface, {
              nb: item.nb,
              pageData: item.pageData,
              isDarkMode: !!item.isDarkMode
            });
            if (!ok) continue;
            const blob = item.encodeWebp === false
              ? null
              : await canvasSurfaceToWebpBlob(surface, THUMBNAIL_WEBP_QUALITY);
            const bitmap = await _exportBitmap(surface);
            results.push({
              key: item.key,
              bitmap,
              blob,
              width: w,
              height: h
            });
            transfer.push(bitmap);
          }

          if (prioritizeInk) await waitForInk();
          self.postMessage({ id, ok: true, result: results }, transfer);
      } catch (err) {
        for (let t = 0; t < transfer.length; t++) {
          releaseCanvasSurface(transfer[t]);
        }
        throw err;
      }
      return;
    }

    throw new Error(`Unknown render worker message type: ${type}`);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  } finally {
    if (entered) activity.leave(_epochMs());
  }
};
