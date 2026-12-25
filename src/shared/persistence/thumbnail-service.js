/**
 * @module shared/persistence/thumbnail-service
 *
 * Servizio condiviso delle miniature tra Libreria (Pagina 1) e Sidebar Pagine:
 *   - Cache LRU in memoria (`ImageBitmap` / `HTMLCanvasElement` / `OffscreenCanvas`)
 *   - Persistenza locale WebP (`quality = 0.84`) in IndexedDB (`thumbnails`, mai sync cloud)
 *   - Chiave canonica condivisa per (notebookId, pageId, appearance) così Pagina 1
 *     viene riutilizzata tra Libreria e Sidebar senza doppio rendering
 *   - Fallback sicuro main-thread se `renderLibraryThumbnailsOffThread` non è registrato
 */

import { getCurrentNotebook, isPageDirty } from './session.js';
import { on } from '../core/events.js';
import { resolveNotebookThumbnailAppearance } from '../../library/library-helpers.js';
import {
  LIBRARY_THUMB_W,
  LIBRARY_THUMB_H,
  prepareThumbnailPagePayload,
  paintLibraryThumbnailOntoSurface
} from '../../library/library-thumbnail-core.js';
import {
  createCanvasSurface,
  releaseCanvasSurface,
  canvasSurfaceToWebpBlob,
  THUMBNAIL_WEBP_QUALITY
} from '../../notebook/render/canvas-factory.js';
import {
  getThumbnailsBatchFromDB,
  putThumbnailsBatchInDB,
  updateThumbnailStampInDB,
  deleteNotebookThumbnailsFromDB,
  deletePageThumbnailsFromDB
} from './db.js';

export const PAGE_THUMB_W = LIBRARY_THUMB_W;
export const PAGE_THUMB_H = LIBRARY_THUMB_H;
export const LIBRARY_THUMBNAIL_MEMORY_CACHE_LIMIT = 120;
export const EDITOR_THUMBNAIL_MEMORY_CACHE_LIMIT = 48;
const MAX_MEMORY_CACHE_ENTRIES = LIBRARY_THUMBNAIL_MEMORY_CACHE_LIMIT;

let _memoryCacheLimit = MAX_MEMORY_CACHE_ENTRIES;
let _cacheEpoch = 0;

function _isUnsaved(notebookId, pageId) {
  return notebookId === getCurrentNotebook()?.id && isPageDirty(pageId);
}

/** @type {Map<string, ImageBitmap|HTMLCanvasElement|OffscreenCanvas>} */
const _memoryCache = new Map();
/** @type {Map<string, { notebookId: string, pageId: string, stamp: string, renderedAt: number }>} */
const _memoryMeta = new Map();

/** @type {Map<string, number>} `${notebookId}|${pageId}` -> generation */
const _pageGenerations = new Map();
/** @type {Map<string, number>} `${notebookId}|${pageId}` -> ms */
const _pageLastDirtyAt = new Map();
/** @type {Map<string, number>} `${notebookId}|${pageId}` -> ms */
const _pageLastRenderedAt = new Map();

let _offThreadRenderer = null;
let _listenersBound = false;

function _pageScopedId(notebookId, pageId) {
  return `${String(notebookId || '')}|${String(pageId || '')}`;
}

export function getPageThumbnailGeneration(notebookId, pageId) {
  return _pageGenerations.get(_pageScopedId(notebookId, pageId)) || 0;
}

function _bumpPageGeneration(notebookId, pageId) {
  const scoped = _pageScopedId(notebookId, pageId);
  const next = (_pageGenerations.get(scoped) || 0) + 1;
  _pageGenerations.set(scoped, next);
  return next;
}

export function registerThumbnailOffThreadRenderer(fn) {
  _offThreadRenderer = typeof fn === 'function' ? fn : null;
}

/**
 * Chiave canonica condivisa tra Libreria e Sidebar Pagine per la stessa pagina/aspetto.
 */
export function buildPageThumbnailKey({
  notebookId,
  pageId,
  isDarkMode = false,
  pattern = 'ruled',
  paperColor = null,
  patternColor = null,
  showMargins = true,
  patternSpacing = 'normal',
  pageOrientation = 'portrait'
} = {}) {
  const app = resolveNotebookThumbnailAppearance(
    {
      pattern,
      toolbarSettings: { paperColor, patternColor, showMargins, patternSpacing, pageOrientation }
    },
    isDarkMode
  );
  return [
    String(notebookId || ''),
    String(pageId || ''),
    app.isDarkMode ? '1' : '0',
    app.pattern,
    app.paperColor || '',
    app.patternColor || '',
    app.showMargins ? '1' : '0',
    app.patternSpacing,
    app.pageOrientation
  ].join('|');
}

export function buildPageThumbnailKeyForNotebook(nb, pageId, isDarkMode = false) {
  const app = resolveNotebookThumbnailAppearance(nb, isDarkMode);
  return buildPageThumbnailKey({
    notebookId: nb?.id || '',
    pageId: pageId || '',
    isDarkMode: app.isDarkMode,
    pattern: app.pattern,
    paperColor: app.paperColor,
    patternColor: app.patternColor,
    showMargins: app.showMargins,
    patternSpacing: app.patternSpacing,
    pageOrientation: app.pageOrientation
  });
}

function _trimMemoryCacheIfNeeded() {
  while (_memoryCache.size > _memoryCacheLimit) {
    const oldestKey = _memoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = _memoryCache.get(oldestKey);
    _memoryCache.delete(oldestKey);
    _memoryMeta.delete(oldestKey);
    releaseCanvasSurface(evicted);
  }
}

export function getThumbnailMemoryCacheLimit() {
  return _memoryCacheLimit;
}

export function setThumbnailMemoryCacheLimit(limit) {
  const safe = Math.max(16, Math.min(240, Math.floor(Number(limit) || MAX_MEMORY_CACHE_ENTRIES)));
  _memoryCacheLimit = safe;
  _trimMemoryCacheIfNeeded();
  return _memoryCacheLimit;
}

export function getThumbnailCachePixels() {
  let total = 0;
  for (const surface of _memoryCache.values()) total += (surface.width * surface.height) || 0;
  return total;
}

export function getCachedThumbnailSurface(key, { expectedStamp = null, requireStampMatch = false } = {}) {
  if (!key) return null;
  const cached = _memoryCache.get(key);
  if (!cached) return null;
  if (cached.width === 0 || cached.height === 0) {
    _memoryCache.delete(key);
    _memoryMeta.delete(key);
    return null;
  }
  if (requireStampMatch) {
    const meta = _memoryMeta.get(key);
    if (!meta || meta.stamp !== String(expectedStamp || '')) {
      return null;
    }
  }
  // Touch LRU
  _memoryCache.delete(key);
  _memoryCache.set(key, cached);
  return cached;
}

export function storeThumbnailInMemory(key, surface, meta = null) {
  if (!key || !surface) return;
  const existing = _memoryCache.get(key);
  if (existing && existing !== surface) {
    releaseCanvasSurface(existing);
  }
  _memoryCache.delete(key);
  _memoryCache.set(key, surface);
  if (meta) {
    _memoryMeta.set(key, {
      notebookId: String(meta.notebookId || ''),
      pageId: String(meta.pageId || ''),
      stamp: String(meta.stamp || ''),
      renderedAt: Number(meta.renderedAt) || Date.now()
    });
  }
  _trimMemoryCacheIfNeeded();
}

export function clearThumbnailMemoryCache() {
  _cacheEpoch++;
  for (const val of _memoryCache.values()) {
    releaseCanvasSurface(val);
  }
  _memoryCache.clear();
  _memoryMeta.clear();
}

export function invalidateNotebookThumbnails(notebookId, { persistDelete = true } = {}) {
  if (!notebookId) return;
  _cacheEpoch++;
  const nbPrefix = `${notebookId}|`;
  for (const key of _memoryCache.keys()) {
    if (key.startsWith(nbPrefix)) {
      const val = _memoryCache.get(key);
      _memoryCache.delete(key);
      _memoryMeta.delete(key);
      releaseCanvasSurface(val);
    }
  }
  const now = Date.now();
  for (const scoped of _pageGenerations.keys()) {
    if (scoped.startsWith(nbPrefix)) {
      _pageGenerations.set(scoped, (_pageGenerations.get(scoped) || 0) + 1);
      _pageLastDirtyAt.set(scoped, now);
    }
  }
  if (persistDelete) {
    void deleteNotebookThumbnailsFromDB(notebookId);
  }
}

export function purgeDeletedPageThumbnailMetadata(notebookId, pageId) {
  if (!notebookId || !pageId) return;
  const scoped = _pageScopedId(notebookId, pageId);
  _cacheEpoch++;
  _pageGenerations.delete(scoped);
  _pageLastDirtyAt.delete(scoped);
  _pageLastRenderedAt.delete(scoped);
}

export function purgeDeletedNotebookThumbnailMetadata(notebookId) {
  if (!notebookId) return;
  _cacheEpoch++;
  const nbPrefix = `${notebookId}|`;
  for (const scoped of _pageGenerations.keys()) {
    if (scoped.startsWith(nbPrefix)) _pageGenerations.delete(scoped);
  }
  for (const scoped of _pageLastDirtyAt.keys()) {
    if (scoped.startsWith(nbPrefix)) _pageLastDirtyAt.delete(scoped);
  }
  for (const scoped of _pageLastRenderedAt.keys()) {
    if (scoped.startsWith(nbPrefix)) _pageLastRenderedAt.delete(scoped);
  }
}

export function invalidatePageThumbnail(notebookId, pageId, { persistDelete = true, purgeMetadata = false } = {}) {
  if (!notebookId || !pageId) return;
  const keyPrefix = `${notebookId}|${pageId}|`;
  for (const key of _memoryCache.keys()) {
    if (key.startsWith(keyPrefix)) {
      const val = _memoryCache.get(key);
      _memoryCache.delete(key);
      _memoryMeta.delete(key);
      releaseCanvasSurface(val);
    }
  }
  if (purgeMetadata) {
    purgeDeletedPageThumbnailMetadata(notebookId, pageId);
  } else {
    _bumpPageGeneration(notebookId, pageId);
    _pageLastDirtyAt.set(_pageScopedId(notebookId, pageId), Date.now());
  }
  if (persistDelete) {
    void deletePageThumbnailsFromDB(notebookId, pageId);
  }
}

export function syncSavedNotebookThumbnails({
  notebookId,
  stamp = '',
  firstPageId = null,
  dirtyPageIds = [],
  deletedPageIds = []
} = {}) {
  if (!notebookId) return;
  const normStamp = String(stamp || '');

  if (Array.isArray(deletedPageIds)) {
    for (let i = 0; i < deletedPageIds.length; i++) {
      const pid = deletedPageIds[i];
      if (pid) invalidatePageThumbnail(notebookId, pid, { persistDelete: false, purgeMetadata: true });
    }
  }

  if (firstPageId) {
    const scoped = _pageScopedId(notebookId, firstPageId);
    const dirtyAt = _pageLastDirtyAt.get(scoped) || 0;
    const renderedAt = _pageLastRenderedAt.get(scoped) || 0;
    const dirtySinceRender = dirtyAt > renderedAt;
    const wasDirtyAndNotRendered = Array.isArray(dirtyPageIds) &&
      dirtyPageIds.includes(firstPageId) &&
      renderedAt === 0;

    if (!dirtySinceRender && !wasDirtyAndNotRendered) {
      const prefix = `${notebookId}|${firstPageId}|`;
      for (const [k, meta] of _memoryMeta.entries()) {
        if (k.startsWith(prefix)) {
          meta.stamp = normStamp;
        }
      }
      // Dirty variants were already removed by the transaction.
      if (!dirtyPageIds.includes(firstPageId)) {
        void updateThumbnailStampInDB(notebookId, firstPageId, normStamp);
      }
    }
  }
}

export async function decodeThumbnailBlobToSurface(blob, width = PAGE_THUMB_W, height = PAGE_THUMB_H) {
  if (!blob) return null;
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob);
    } catch {
      // fall through to Image/URL fallback
    }
  }
  if (typeof Image !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = reject;
        image.src = url;
      });
      const surface = createCanvasSurface(width, height);
      const ctx = surface?.getContext('2d');
      if (!ctx) {
        releaseCanvasSurface(surface);
        return null;
      }
      ctx.drawImage(img, 0, 0, width, height);
      return surface;
    } catch {
      return null;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return null;
}

/**
 * Risolve miniature da memoria o dallo store IndexedDB `thumbnails`.
 *
 * @param {Array<{ key: string, expectedStamp?: string, requireStampMatch?: boolean, width?: number, height?: number }>} lookups
 * @returns {Promise<Map<string, ImageBitmap|HTMLCanvasElement|OffscreenCanvas>>}
 */
export async function resolvePersistedThumbnailsBatch(lookups = [], { isCurrent = () => true } = {}) {
  const resolved = new Map();
  if (!Array.isArray(lookups) || lookups.length === 0) return resolved;

  const epoch = _cacheEpoch;
  const missingLookups = [];
  for (let i = 0; i < lookups.length; i++) {
    const item = lookups[i];
    if (!item || !item.key) continue;
    const memHit = getCachedThumbnailSurface(item.key, {
      expectedStamp: item.expectedStamp,
      requireStampMatch: !!item.requireStampMatch
    });
    if (memHit) {
      resolved.set(item.key, memHit);
    } else {
      missingLookups.push(item);
    }
  }

  if (missingLookups.length === 0) return resolved;

  const dbMap = await getThumbnailsBatchFromDB(missingLookups.map((l) => l.key));
  if (!dbMap || dbMap.size === 0) return resolved;

  for (let i = 0; i < missingLookups.length; i++) {
    if (epoch !== _cacheEpoch || !isCurrent()) break;
    const item = missingLookups[i];
    const rec = dbMap.get(item.key);
    if (!rec?.blob || _isUnsaved(rec.notebookId, rec.pageId)) continue;
    const generation = getPageThumbnailGeneration(rec.notebookId, rec.pageId);
    if (item.requireStampMatch && rec.stamp !== String(item.expectedStamp || '')) {
      continue;
    }
    const dirtyAt = rec.notebookId && rec.pageId
      ? (_pageLastDirtyAt.get(_pageScopedId(rec.notebookId, rec.pageId)) || 0)
      : 0;
    if (dirtyAt > 0 && (rec.updatedAt || 0) < dirtyAt) {
      continue;
    }
    const surface = await decodeThumbnailBlobToSurface(
      rec.blob,
      item.width || rec.width || PAGE_THUMB_W,
      item.height || rec.height || PAGE_THUMB_H
    );
    if (!surface) continue;
    if (epoch !== _cacheEpoch || !isCurrent() || _isUnsaved(rec.notebookId, rec.pageId) ||
        generation !== getPageThumbnailGeneration(rec.notebookId, rec.pageId)) {
      releaseCanvasSurface(surface);
      continue;
    }
    storeThumbnailInMemory(item.key, surface, {
      notebookId: rec.notebookId,
      pageId: rec.pageId,
      stamp: rec.stamp,
      renderedAt: rec.updatedAt || Date.now()
    });
    resolved.set(item.key, surface);
  }

  return resolved;
}

async function _defaultMainThreadBatchRender(items) {
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || !item.key) continue;
    const w = item.width || PAGE_THUMB_W;
    const h = item.height || PAGE_THUMB_H;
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
    const blob = await canvasSurfaceToWebpBlob(surface, THUMBNAIL_WEBP_QUALITY);
    out.push({ key: item.key, bitmap: surface, blob, width: w, height: h });
  }
  return out;
}

/**
 * Renderizza off-thread un batch di miniature, salva in cache LRU + IndexedDB (WebP 0.84)
 * e scarta eventuali risultati resi obsoleti da modifiche concorrenti alla pagina.
 */
export async function renderAndPersistThumbnailBatch(items = [], { persist = true, isCurrent = () => true, forceMainThread = false } = {}) {
  const resolved = new Map();
  if (!Array.isArray(items) || items.length === 0) return resolved;

  const epoch = _cacheEpoch;
  const metaByKey = new Map();
  const workerItems = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || !item.key) continue;
    const notebookId = item.notebookId || item.nb?.id || '';
    const pageId = item.pageId || item.pageData?.pageId || '';
    const genAtStart = getPageThumbnailGeneration(notebookId, pageId);
    metaByKey.set(item.key, {
      notebookId,
      pageId,
      stamp: String(item.stamp || ''),
      genAtStart,
      width: item.width || PAGE_THUMB_W,
      height: item.height || PAGE_THUMB_H
    });
    workerItems.push({
      key: item.key,
      nb: item.nb,
      pageData: prepareThumbnailPagePayload(item.pageData),
      isDarkMode: !!item.isDarkMode,
      width: item.width || PAGE_THUMB_W,
      height: item.height || PAGE_THUMB_H,
      encodeWebp: persist !== false
    });
  }

  if (workerItems.length === 0) return resolved;

  const renderer = (!forceMainThread && _offThreadRenderer) || _defaultMainThreadBatchRender;
  const rendered = await renderer(workerItems);
  if (!Array.isArray(rendered) || rendered.length === 0) return resolved;

  const dbRecords = [];
  const now = Date.now();

  for (let i = 0; i < rendered.length; i++) {
    const res = rendered[i];
    if (!res || !res.key || !res.bitmap) continue;
    const meta = metaByKey.get(res.key);
    if (!meta) {
      releaseCanvasSurface(res.bitmap);
      continue;
    }
    const currentGen = getPageThumbnailGeneration(meta.notebookId, meta.pageId);
    if (epoch !== _cacheEpoch || !isCurrent() || currentGen !== meta.genAtStart) {
      releaseCanvasSurface(res.bitmap);
      continue;
    }

    storeThumbnailInMemory(res.key, res.bitmap, {
      notebookId: meta.notebookId,
      pageId: meta.pageId,
      stamp: meta.stamp,
      renderedAt: now
    });
    if (meta.notebookId === getCurrentNotebook()?.id && meta.pageId) {
      _pageLastRenderedAt.set(_pageScopedId(meta.notebookId, meta.pageId), now);
    }
    resolved.set(res.key, res.bitmap);

    if (persist && res.blob && meta.notebookId && meta.pageId && !_isUnsaved(meta.notebookId, meta.pageId)) {
      dbRecords.push({
        key: res.key,
        notebookId: meta.notebookId,
        pageId: meta.pageId,
        stamp: meta.stamp,
        blob: res.blob,
        mimeType: res.blob.type || 'image/webp',
        width: res.width || meta.width || PAGE_THUMB_W,
        height: res.height || meta.height || PAGE_THUMB_H,
        updatedAt: now
      });
    }
  }

  if (dbRecords.length > 0) {
    void putThumbnailsBatchInDB(dbRecords);
  }

  return resolved;
}

export async function getOrRenderSinglePageThumbnail({
  key,
  notebookId,
  pageId,
  stamp = '',
  nb,
  pageData,
  isDarkMode = false,
  width = PAGE_THUMB_W,
  height = PAGE_THUMB_H,
  persist = true
}) {
  if (!key) return null;
  const hits = await resolvePersistedThumbnailsBatch([{ key, width, height }]);
  const hit = hits.get(key);
  if (hit?.width) return hit;

  const batchMap = await renderAndPersistThumbnailBatch([{
    key,
    notebookId,
    pageId,
    stamp,
    nb,
    pageData,
    isDarkMode,
    width,
    height
  }], { persist });

  return batchMap.get(key) || null;
}

export function bindThumbnailInvalidationListeners() {
  if (_listenersBound) return;
  _listenersBound = true;

  on('session:closing', ({ notebookId, discardPreviews }) => {
    if (discardPreviews) invalidateNotebookThumbnails(notebookId, { persistDelete: false });
    purgeDeletedNotebookThumbnailMetadata(notebookId);
  });

  on('thumbnail:page-dirty', (detail) => {
    if (detail?.notebookId && detail?.pageId) {
      // Invalidate RAM now. The save transaction removes all stale variants
      // together, once per page, and automatically rolls back on failure.
      invalidatePageThumbnail(detail.notebookId, detail.pageId, { persistDelete: false });
    }
  });

  on('thumbnail:notebook-dirty', (detail) => {
    if (detail?.notebookId) {
      invalidateNotebookThumbnails(detail.notebookId);
    }
  });

  on('session:notebook-saved', (detail) => {
    syncSavedNotebookThumbnails(detail);
  });

  on('db:items-deleted', (detail) => {
    if (Array.isArray(detail?.notebookIds)) {
      for (let i = 0; i < detail.notebookIds.length; i++) {
        const nbId = detail.notebookIds[i];
        invalidateNotebookThumbnails(nbId, { persistDelete: false });
        purgeDeletedNotebookThumbnailMetadata(nbId);
      }
    }
  });
}
