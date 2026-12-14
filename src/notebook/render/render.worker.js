/**
 * @module notebook/render/render.worker
 *
 * Web Worker per rasterizzazione OffscreenCanvas in background:
 *   - Cache bitmap per tratti (`ImageBitmap` zero-copy verso main thread)
 *   - Pre-warm pagine adiacenti dopo zoom o cambio pagina
 *   - Miniature Pagina 1 per la libreria
 */

import { renderTileLayersToSurfaces, decodeTileBatchStrokes } from '../ink-engine/tile-renderer.js';
import {
  computePostSmoothedPoints,
  normalizeSmoothingAlgorithm,
  releasePostSmoothingScratch
} from '../tools/filters/post-smoothing.js';
import { releaseDiagonalWobbleScratch } from '../ink-engine/diagonal-wobble-filter.js';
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

let _scratch = null;
let _tileInkScratch = null;
let _tileHlScratch = null;
let _overviewInkScratch = null;
let _overviewHlScratch = null;
let _idleReleaseTimer = null;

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
    _releaseWorkerScratchSurfaces();
  }, WORKER_SCRATCH_IDLE_MS);
}

function _releaseWorkerScratchSurfaces() {
  _clearWorkerIdleTimer();
  releaseCanvasSurface(_scratch);
  releaseCanvasSurface(_tileInkScratch);
  releaseCanvasSurface(_tileHlScratch);
  releaseCanvasSurface(_overviewInkScratch);
  releaseCanvasSurface(_overviewHlScratch);
  _scratch = null;
  _tileInkScratch = null;
  _tileHlScratch = null;
  _overviewInkScratch = null;
  _overviewHlScratch = null;
  releaseHighlighterLayerSurface();
  releaseStrokeScratchSurface();
  releasePencilGrainCaches();
  releasePostSmoothingScratch();
  releaseDiagonalWobbleScratch();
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
      _releaseWorkerScratchSurfaces();
      if (id != null) self.postMessage({ id, ok: true, result: true });
      return;
    }

    if (type === 'smoothStroke') {
      const {
        points = [],
        smoothness = 0,
        algorithm = 'auto',
        platform = 'desktop',
        captureScale = 1.0,
        enableDiagonalWobbleFilter = true,
        diagonalWobbleStrength = 65,
        enableZoomOutPostSmoothing = true,
        physicalDensityRatio = null
      } = e.data;
      const algo = normalizeSmoothingAlgorithm(algorithm);
      const result = computePostSmoothedPoints(points, {
        smoothness,
        algorithm: algo,
        platform,
        captureScale,
        enableDiagonalWobbleFilter,
        diagonalWobbleStrength,
        enableZoomOutPostSmoothing,
        physicalDensityRatio
      });
      self.postMessage({ id, ok: true, result });
      return;
    }

    if (typeof OffscreenCanvas === 'undefined') {
      throw new Error('OffscreenCanvas non supportato nel worker');
    }

    if (type === 'renderPageTiles') {
      _clearWorkerIdleTimer();
      try {
        const { tasks = [], renderContext = null } = e.data;
        const strokes = Array.isArray(e.data?.strokeMetas)
          ? decodeTileBatchStrokes({ strokeMetas: e.data.strokeMetas, packedPoints: e.data.packedPoints })
          : (e.data?.strokes || []);
        const results = [];
        const transfer = [];

        for (let i = 0; i < tasks.length; i++) {
          const task = tasks[i];
          if (!task) continue;

          const hlStrokes = [];
          if (Array.isArray(task.hlIndices)) {
            for (let j = 0; j < task.hlIndices.length; j++) {
              const s = strokes[task.hlIndices[j]];
              if (s) hlStrokes.push(s);
            }
          }
          const inkStrokes = [];
          if (Array.isArray(task.inkIndices)) {
            for (let j = 0; j < task.inkIndices.length; j++) {
              const s = strokes[task.inkIndices[j]];
              if (s) inkStrokes.push(s);
            }
          }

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
          const hlSurface = hlStrokes.length > 0
            ? (_tileHlScratch = _ensureOffscreenSurface(_tileHlScratch, pxW, pxH))
            : null;
          const inkSurface = inkStrokes.length > 0
            ? (_tileInkScratch = _ensureOffscreenSurface(_tileInkScratch, pxW, pxH))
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
        const strokes = Array.isArray(e.data?.strokeMetas)
          ? decodeTileBatchStrokes({ strokeMetas: e.data.strokeMetas, packedPoints: e.data.packedPoints })
          : (e.data?.strokes || []);

        const hlStrokes = [];
        if (Array.isArray(task.hlIndices)) {
          for (let j = 0; j < task.hlIndices.length; j++) {
            const s = strokes[task.hlIndices[j]];
            if (s) hlStrokes.push(s);
          }
        }
        const inkStrokes = [];
        if (Array.isArray(task.inkIndices)) {
          for (let j = 0; j < task.inkIndices.length; j++) {
            const s = strokes[task.inkIndices[j]];
            if (s) inkStrokes.push(s);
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
