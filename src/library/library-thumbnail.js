/**
 * @module library/library-thumbnail
 *
 * Rendering progressivo e persistente delle miniature reali della Pagina 1
 * per le card della libreria (griglia e vista lista):
 *   - Lookup veloce in memoria LRU e su IndexedDB (`thumbnails`, blob WebP)
 *   - Caricamento dei dati Pagina 1 (`loadNotebookFirstPagesFromDB`) solo in caso di miss
 *   - Rasterizzazione off-thread via `render.worker.js` (`OffscreenCanvas` -> WebP + `ImageBitmap`)
 *   - Fallback trasparente su main thread e cancellazione rapida su cambi filtro/cartella
 */

import {
  loadNotebookFirstPageIdsFromDB,
  loadNotebookFirstPagesFromDB
} from '../shared/persistence/db.js';
import {
  PAGE_THUMB_W,
  PAGE_THUMB_H,
  buildPageThumbnailKeyForNotebook,
  registerThumbnailOffThreadRenderer,
  clearThumbnailMemoryCache,
  invalidateNotebookThumbnails,
  resolvePersistedThumbnailsBatch,
  renderAndPersistThumbnailBatch,
  bindThumbnailInvalidationListeners
} from '../shared/persistence/thumbnail-service.js';
import { resolvePaperColors } from '../notebook/render/paper-pattern-spec.js';
import { renderLibraryThumbnailsOffThread } from '../notebook/render/render-worker-client.js';
import { resolveNotebookThumbnailAppearance } from './library-helpers.js';

export const LIBRARY_THUMB_W = PAGE_THUMB_W;
export const LIBRARY_THUMB_H = PAGE_THUMB_H;

const BATCH_SIZE = 4;

registerThumbnailOffThreadRenderer(renderLibraryThumbnailsOffThread);
bindThumbnailInvalidationListeners();

let _queue = [];
let _rafId = null;
let _renderToken = 0;

export function clearNotebookThumbnailCache() {
  clearThumbnailMemoryCache();
}

export function invalidateNotebookThumbnailCache(notebookId, opts = undefined) {
  invalidateNotebookThumbnails(notebookId, opts);
}

export function cancelPendingLibraryThumbnails() {
  _renderToken++;
  if (_rafId !== null) {
    cancelAnimationFrame(_rafId);
    _rafId = null;
  }
  _queue = [];
}

function _blitCanvas(sourceSurface, targetCanvas) {
  if (!sourceSurface || !targetCanvas) return;
  if (typeof sourceSurface.width === 'number' && sourceSurface.width === 0) return;
  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
  ctx.drawImage(sourceSurface, 0, 0, targetCanvas.width, targetCanvas.height);
}

/**
 * Disegna su tutti i canvas target visibili in libreria le miniature della Pagina 1:
 *   1. Legge solo i `firstPageId` da `pageOrders` (zero lettura strokes)
 *   2. Risolve hit da cache LRU in memoria o blob WebP persistiti in IndexedDB
 *   3. Carica da IndexedDB e rasterizza nel Worker solo i quaderni mancanti/aggiornati
 */
export async function scheduleNotebookFirstPageThumbnails({
  items = [],
  firstPagesMap = null,
  isDarkMode = false
} = {}) {
  cancelPendingLibraryThumbnails();
  if (!Array.isArray(items) || items.length === 0) return;

  const myToken = ++_renderToken;
  const targetIds = items.map((item) => item?.nb?.id).filter(Boolean);

  const pageIdMap = new Map();
  if (firstPagesMap instanceof Map && firstPagesMap.size > 0) {
    for (const [nbId, pData] of firstPagesMap.entries()) {
      if (pData?.pageId) pageIdMap.set(nbId, pData.pageId);
    }
  }
  const missingPageIdTargets = targetIds.filter((id) => !pageIdMap.has(id));
  if (missingPageIdTargets.length > 0) {
    const dbPageIds = await loadNotebookFirstPageIdsFromDB(missingPageIdTargets);
    if (myToken !== _renderToken) return;
    for (const [nbId, pid] of dbPageIds.entries()) {
      if (pid) pageIdMap.set(nbId, pid);
    }
  }

  const isCurrent = () => myToken === _renderToken;
  _queue = items.filter(item => item?.nb && item.canvas).map(({ nb, canvas }) => {
    const pageId = pageIdMap.get(nb.id) || '__first__';
    return {
      nb, canvas, pageId,
      key: buildPageThumbnailKeyForNotebook(nb, pageId, isDarkMode),
      expectedStamp: String(nb.lastEditAt || nb.updatedAt || ''),
      requireStampMatch: true,
      width: LIBRARY_THUMB_W,
      height: LIBRARY_THUMB_H
    };
  });

  // Consume each group before decoding the next. Otherwise the LRU can
  // close the first bitmaps before they have been copied to their cards.
  const processBatch = async () => {
    if (!isCurrent() || !_queue.length) return;
    const entries = _queue.splice(0, BATCH_SIZE).filter(e => e.canvas.isConnected !== false);
    const hits = await resolvePersistedThumbnailsBatch(entries, { isCurrent });
    if (!isCurrent()) return;

    const batch = [];
    const resolvedPagesMap = new Map();
    const idsToLoad = new Set();
    for (const entry of entries) {
      const hit = hits.get(entry.key);
      if (hit?.width) {
        _blitCanvas(hit, entry.canvas);
        continue;
      }
      batch.push(entry);
      const page = firstPagesMap?.get?.(entry.nb.id);
      if (page) resolvedPagesMap.set(entry.nb.id, page);
      else idsToLoad.add(entry.nb.id);
    }
    if (idsToLoad.size) {
      const loaded = await loadNotebookFirstPagesFromDB([...idsToLoad]).catch(() => new Map());
      if (!isCurrent()) return;
      for (const [id, page] of loaded) resolvedPagesMap.set(id, page);
    }

    const toRenderByKey = new Map();
    const targetsByKey = new Map();

    for (let i = 0; i < batch.length; i++) {
      const entry = batch[i];
      const pageData = resolvedPagesMap.get(entry.nb.id);
      // A transient read failure must never overwrite a cover with a blank.
      if (!pageData) continue;
      const realPageId = pageData?.pageId || (entry.pageId !== '__first__' ? entry.pageId : null);
      const finalKey = realPageId
        ? buildPageThumbnailKeyForNotebook(entry.nb, realPageId, isDarkMode)
        : entry.key;

      if (!targetsByKey.has(finalKey)) {
        targetsByKey.set(finalKey, []);
      }
      targetsByKey.get(finalKey).push(entry.canvas);

      if (!toRenderByKey.has(finalKey)) {
        toRenderByKey.set(finalKey, {
          key: finalKey,
          notebookId: entry.nb.id,
          pageId: realPageId,
          stamp: entry.expectedStamp,
          nb: {
            id: entry.nb.id,
            pattern: entry.nb.pattern,
            toolbarSettings: entry.nb.toolbarSettings || null
          },
          pageData,
          isDarkMode: !!isDarkMode,
          width: LIBRARY_THUMB_W,
          height: LIBRARY_THUMB_H
        });
      }
    }

    const renderItems = Array.from(toRenderByKey.values());
    if (renderItems.length > 0) {
      const canPersistAll = renderItems.every((r) => !!r.pageId);
      const renderedMap = await renderAndPersistThumbnailBatch(renderItems, {
        persist: canPersistAll, isCurrent
      });
      if (myToken !== _renderToken) return;

      for (const [key, surface] of renderedMap.entries()) {
        const targets = targetsByKey.get(key) || [];
        for (let t = 0; t < targets.length; t++) {
          const targetCanvas = targets[t];
          if (targetCanvas && targetCanvas.isConnected !== false) {
            _blitCanvas(surface, targetCanvas);
          }
        }
      }
    }

    if (myToken !== _renderToken || _queue.length === 0) return;
    _rafId = requestAnimationFrame(() => {
      _rafId = null;
      void processBatch();
    });
  };

  void processBatch();
}

/**
 * Restituisce i colori di fallback immediato dello sfondo pagina prima che il canvas completi.
 */
export function getNotebookPagePreviewBgColor(nb, isDarkMode = false) {
  const appearance = resolveNotebookThumbnailAppearance(nb, isDarkMode);
  return resolvePaperColors({
    isDark: appearance.isDarkMode,
    paperColor: appearance.paperColor,
    patternColor: appearance.patternColor
  }).bgFill;
}
