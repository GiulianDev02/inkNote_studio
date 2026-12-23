/**
 * @module notebook/render/render.worker
 *
 * Web Worker per rasterizzazione OffscreenCanvas in background:
 *   - Cache bitmap per tratti (`ImageBitmap` zero-copy verso main thread)
 *   - Pre-warm pagine adiacenti dopo zoom o cambio pagina
 *   - Miniature Pagina 1 per la libreria
 */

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
import { releasePencilGrainCaches } from './pencil-grain.js';
import {
  LIBRARY_THUMB_W,
  LIBRARY_THUMB_H,
  paintLibraryThumbnailOntoSurface
} from '../../library/library-thumbnail-core.js';

const WORKER_SCRATCH_IDLE_MS = 10000;
const MAX_TILE_SCRATCH_VARIANTS_DESKTOP = 4;
const MAX_TILE_SCRATCH_VARIANTS_COMPACT = 2;
const MAX_CACHED_STROKE_PAGES_DESKTOP = 3;
const MAX_CACHED_STROKE_PAGES_COMPACT = 2;

function _isCompactWorkerBudget(renderContext) {
  return Boolean(
    renderContext?.isIOS ||
    renderContext?.isAndroid ||
    renderContext?.perfTier === 'low'
  );
}

function _getWorkerTileScratchLimit(renderContext) {
  return _isCompactWorkerBudget(renderContext)
    ? MAX_TILE_SCRATCH_VARIANTS_COMPACT
    : MAX_TILE_SCRATCH_VARIANTS_DESKTOP;
}

function _getWorkerStrokePagesLimit(renderContext) {
  return _isCompactWorkerBudget(renderContext)
    ? MAX_CACHED_STROKE_PAGES_COMPACT
    : MAX_CACHED_STROKE_PAGES_DESKTOP;
}

let _scratch = null;
const _tileInkScratchPool = new Map();
const _tileHlScratchPool = new Map();
let _overviewInkScratch = null;
let _overviewHlScratch = null;
let _idleReleaseTimer = null;
const _workerStrokeCache = new Map();

function _clearWorkerIdleTimer() {
  if (_idleReleaseTimer !== null) {
    clearTimeout(_idleReleaseTimer);
    _idleReleaseTimer = null;
  }
}

function _scheduleWorkerIdleRelease() {
  _clearWorkerIdleTimer();
  _idleReleaseTimer = setTimeout(() => {
    _idleReleaseTimer = null;
    _releaseWorkerScratchSurfaces(true);
  }, WORKER_SCRATCH_IDLE_MS);
}

function _releasePoolSurfaces(pool) {
  for (const surface of pool.values()) {
    releaseCanvasSurface(surface);
  }
  pool.clear();
}

function _releaseWorkerScratchSurfaces(clearStrokeCache = true) {
  _clearWorkerIdleTimer();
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

function _resolveTaskStrokesFromPayload(data) {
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
    }
    return { pageMap, strokes: null };
  }

  const strokes = Array.isArray(data?.strokeMetas)
    ? decodeTileBatchStrokes({ strokeMetas: data.strokeMetas, packedPoints: data.packedPoints })
    : (data?.strokes || []);
  return { pageMap: null, strokes };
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

self.onmessage = async (e) => {
  const { id, type } = e.data || {};
  try {
    if (type === 'releaseScratch') {
      _releaseWorkerScratchSurfaces(true);
      if (id != null) self.postMessage({ id, ok: true, result: true });
      return;
    }

    if (typeof OffscreenCanvas === 'undefined') {
      throw new Error('OffscreenCanvas non supportato nel worker');
    }

    if (type === 'renderPageTiles') {
      _clearWorkerIdleTimer();
      try {
        const { tasks = [], renderContext = null } = e.data;
        const resolved = _resolveTaskStrokesFromPayload(e.data);
        const results = [];
        const transfer = [];
        try {
        for (let i = 0; i < tasks.length; i++) {
          const task = tasks[i];
          if (!task) continue;

          const collected = _collectTaskStrokeLists(task, resolved);
          if (collected.cacheMiss) {
            for (let t = 0; t < transfer.length; t++) {
              releaseCanvasSurface(transfer[t]);
            }
            self.postMessage({ id, ok: true, result: { cacheMiss: true } });
            return;
          }
          const { hlStrokes, inkStrokes } = collected;

          if (hlStrokes.length === 0 && inkStrokes.length === 0) {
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
          const maxScratchVariants = _getWorkerTileScratchLimit(renderContext);
          const hlSurface = hlStrokes.length > 0
            ? _acquirePooledTileSurface(_tileHlScratchPool, pxW, pxH, maxScratchVariants)
            : null;
          const inkSurface = inkStrokes.length > 0
            ? _acquirePooledTileSurface(_tileInkScratchPool, pxW, pxH, maxScratchVariants)
            : null;

          const rendered = renderTileLayersToSurfaces({
            hlSurface,
            inkSurface,
            tile: task,
            dpr: task.dpr,
            inkDark: !!task.inkDark,
            hlStrokes,
            inkStrokes,
            renderContext
          });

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

        self.postMessage({ id, ok: true, result: results }, transfer);
        } catch (err) {
          for (let t = 0; t < transfer.length; t++) {
            releaseCanvasSurface(transfer[t]);
          }
          throw err;
        }
      } finally {
        _scheduleWorkerIdleRelease();
      }
      return;
    }

    if (type === 'renderPageOverview') {
      _clearWorkerIdleTimer();
      try {
        const { task = null, renderContext = null } = e.data;
        if (!task || !(task.dpr > 0)) {
          self.postMessage({ id, ok: true, result: null });
          return;
        }
        const resolved = _resolveTaskStrokesFromPayload(e.data);
        const collected = _collectTaskStrokeLists(task, resolved);
        if (collected.cacheMiss) {
          self.postMessage({ id, ok: true, result: { cacheMiss: true } });
          return;
        }
        const { hlStrokes, inkStrokes } = collected;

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

        const rendered = renderTileLayersToSurfaces({
          hlSurface,
          inkSurface,
          tile: task,
          dpr: task.dpr,
          inkDark: !!task.inkDark,
          hlStrokes,
          inkStrokes,
          renderContext
        });

        const transfer = [];
        try {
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
            }
          }, transfer);
        } catch (err) {
          for (let t = 0; t < transfer.length; t++) {
            releaseCanvasSurface(transfer[t]);
          }
          throw err;
        }
      } finally {
        _scheduleWorkerIdleRelease();
      }
      return;
    }

    if (type === 'renderLibraryThumbnails') {
      _clearWorkerIdleTimer();
      try {
        const { items = [] } = e.data;
        const results = [];
        const transfer = [];
        try {
          for (let i = 0; i < items.length; i++) {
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

          self.postMessage({ id, ok: true, result: results }, transfer);
        } catch (err) {
          for (let t = 0; t < transfer.length; t++) {
            releaseCanvasSurface(transfer[t]);
          }
          throw err;
        }
      } finally {
        _scheduleWorkerIdleRelease();
      }
      return;
    }

    throw new Error(`Unknown render worker message type: ${type}`);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
