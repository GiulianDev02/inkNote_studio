/**
 * @module notebook/editor/page-memory
 *
 * Gestione della RAM JS per pagine fuori schermo in quaderni lunghi:
 *   1. Evizione leggera delle cache derivate per tratti/pagina (`_spatialIndex`,
 *      `_renderVectorsCache`, `_liveWidths`, `_styleCache`, `_hlPts`, `_jitterOffsets`,
 *      `_postSmoothCache`) oltre una finestra di sicurezza attorno alle pagine visibili.
 *   2. Ri-compattazione lazy lossless (`recompactLazyStrokes`) per pagine pulite e
 *      lontane dal viewport senza perdere cache di tile o revisioni (`syncPageTileMetaStrokesRef`).
 */

import { dropEditGeometry } from '../render/edit-geometry.js';
import { setNonEnumerable } from '../render/stroke-geometry.js';
import { invalidateSpatialIndex } from '../ink-engine/spatial-index.js';
import {
  isPageStrokesUnpacked,
  peekUnpackedStrokes,
  recompactLazyStrokes
} from '../../shared/persistence/lazy-strokes.js';

export const PAGE_MEMORY_TIERS = Object.freeze({
  low: Object.freeze({ cacheKeepRadius: 2, compactRadius: 5 }),
  balanced: Object.freeze({ cacheKeepRadius: 4, compactRadius: 8 }),
  high: Object.freeze({ cacheKeepRadius: 6, compactRadius: 12 })
});

export function getPageMemoryBudgets(perfTier = 'balanced') {
  return PAGE_MEMORY_TIERS[perfTier] || PAGE_MEMORY_TIERS.balanced;
}

/**
 * Rimuove le cache di rendering pesanti su un singolo tratto, lasciando intatti
 * dati geometrici grezzi e `_postSmoothPending` se un smoothing worker è in volo.
 */
export function evictStrokeRenderCaches(stroke) {
  if (!stroke || typeof stroke !== 'object' || stroke._postSmoothPending) return false;
  let cleared = false;

  if (stroke._renderVectorsCache !== undefined && stroke._renderVectorsCache !== null) {
    dropEditGeometry(stroke._renderVectorsCache.widths);
    setNonEnumerable(stroke, '_renderVectorsCache', null);
    cleared = true;
  }
  if (stroke._liveWidths !== undefined && stroke._liveWidths !== null) {
    setNonEnumerable(stroke, '_liveWidths', null);
    cleared = true;
  }
  if (stroke._styleCache !== undefined && stroke._styleCache !== null) {
    setNonEnumerable(stroke, '_styleCache', null);
    cleared = true;
  }
  if (stroke._hlPts !== undefined && stroke._hlPts !== null) {
    setNonEnumerable(stroke, '_hlPts', null);
    cleared = true;
  }
  if (stroke._hlPtsLen) {
    setNonEnumerable(stroke, '_hlPtsLen', 0);
  }
  if (stroke._hlWidthScale) {
    setNonEnumerable(stroke, '_hlWidthScale', 0);
  }
  if (stroke._jitterOffsets !== undefined && stroke._jitterOffsets !== null) {
    setNonEnumerable(stroke, '_jitterOffsets', null);
    cleared = true;
  }
  if (stroke.postBaked === true && stroke._postSmoothCache !== undefined && stroke._postSmoothCache !== null) {
    setNonEnumerable(stroke, '_postSmoothCache', null);
    cleared = true;
  }
  if (stroke._liveDisplayPts !== undefined && stroke._liveDisplayPts !== null) {
    setNonEnumerable(stroke, '_liveDisplayPts', null);
    cleared = true;
  }
  if (stroke._liveDisplaySyncedCount) {
    setNonEnumerable(stroke, '_liveDisplaySyncedCount', 0);
  }
  if (stroke._liveDisplayKey !== undefined && stroke._liveDisplayKey !== null) {
    setNonEnumerable(stroke, '_liveDisplayKey', null);
  }
  if (stroke._rawPredRing !== undefined && stroke._rawPredRing !== null) {
    setNonEnumerable(stroke, '_rawPredRing', null);
    cleared = true;
  }
  if (stroke._screenPoints !== undefined && stroke._screenPoints !== null) {
    setNonEnumerable(stroke, '_screenPoints', null);
    cleared = true;
  }
  if (stroke._coordRect !== undefined && stroke._coordRect !== null) {
    setNonEnumerable(stroke, '_coordRect', null);
    cleared = true;
  }
  if (stroke._pressureNormCtx !== undefined && stroke._pressureNormCtx !== null) {
    setNonEnumerable(stroke, '_pressureNormCtx', null);
    cleared = true;
  }
  return cleared;
}

function _hasPendingPostSmooth(strokes) {
  for (let i = 0; i < strokes.length; i++) {
    if (strokes[i]?._postSmoothPending) return true;
  }
  return false;
}

/**
 * Svuota l'indice spaziale e le cache di rendering sui tratti di `page`
 * senza mai attivare la decompressione lazy di `page.strokes`.
 */
export function evictPageRenderCaches(page) {
  if (!page || typeof page !== 'object') return false;
  let touched = false;
  if (page._spatialIndex !== undefined && page._spatialIndex !== null) {
    invalidateSpatialIndex(page);
    touched = true;
  }
  const strokes = peekUnpackedStrokes(page);
  if (!Array.isArray(strokes) || strokes.length === 0) return touched;
  if (_hasPendingPostSmooth(strokes)) return touched;

  for (let i = 0; i < strokes.length; i++) {
    if (evictStrokeRenderCaches(strokes[i])) {
      touched = true;
    }
  }
  return touched;
}

/**
 * Raccoglie senza import ciclici l'insieme di pagine attualmente coinvolte
 * da disegno, forma pendente, Lazo, Scribble o casella di testo attiva.
 */
export function collectProtectedEditorPages(pages, appState) {
  const protectedSet = new Set();
  if (!Array.isArray(pages) || !appState) return protectedSet;

  const active = pages[appState.activePageIndex];
  if (active) protectedSet.add(active);
  if (appState.currentPageForPointer) protectedSet.add(appState.currentPageForPointer);
  if (appState.pendingShape?.pageData) protectedSet.add(appState.pendingShape.pageData);

  const selStroke = Array.isArray(appState.selectedStrokes) && appState.selectedStrokes.length > 0
    ? appState.selectedStrokes[0]
    : null;
  const scribbleStroke = appState.scribbleMode && Array.isArray(appState.scribbleTargets) && appState.scribbleTargets.length > 0
    ? appState.scribbleTargets[0]
    : null;

  const activeTextId = appState.editingTextBoxId || appState.selectedTextBoxId || appState._draggingTextBoxId || null;
  const selectedTextBox = Array.isArray(appState.selectedTextBoxes) && appState.selectedTextBoxes.length > 0
    ? appState.selectedTextBoxes[0]
    : null;

  if (selStroke || scribbleStroke || activeTextId || selectedTextBox) {
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      if (!p || protectedSet.has(p)) continue;
      if (selStroke || scribbleStroke) {
        const strokes = peekUnpackedStrokes(p);
        if (strokes) {
          if (selStroke && strokes.includes(selStroke)) {
            protectedSet.add(p);
            continue;
          }
          if (scribbleStroke && strokes.includes(scribbleStroke)) {
            protectedSet.add(p);
            continue;
          }
        }
      }
      if ((activeTextId || selectedTextBox) && Array.isArray(p.textBoxes) && p.textBoxes.length > 0) {
        for (let t = 0; t < p.textBoxes.length; t++) {
          const tb = p.textBoxes[t];
          if (!tb) continue;
          if ((activeTextId && tb.id === activeTextId) || (selectedTextBox && tb === selectedTextBox)) {
            protectedSet.add(p);
            break;
          }
        }
      }
    }
  }

  return protectedSet;
}

/**
 * Sfoltisce le cache JS e ri-compatta in `Float32Array` le pagine pulite lontane
 * dalla finestra visibile corrente, riducendo il footprint RAM su quaderni lunghi.
 */
export function pruneOffscreenPagesMemory({
  pages = [],
  visibleIndices = [],
  activePageIndex = 0,
  protectedPages = null,
  perfTier = 'balanced',
  canRecompactPage = null,
  packFn = null,
  startIndex = 0,
  shouldYield = null
} = {}) {
  const result = { evictedPages: 0, compactedPages: 0, compactedStrokes: 0 };
  if (!Array.isArray(pages) || pages.length === 0) return result;

  const { cacheKeepRadius, compactRadius } = getPageMemoryBudgets(perfTier);
  if (pages.length <= cacheKeepRadius * 2 + 1) return result;

  let minVis = Infinity;
  let maxVis = -Infinity;
  if (Array.isArray(visibleIndices)) {
    for (let i = 0; i < visibleIndices.length; i++) {
      const idx = visibleIndices[i];
      if (!Number.isInteger(idx)) continue;
      if (idx < minVis) minVis = idx;
      if (idx > maxVis) maxVis = idx;
    }
  }
  if (!Number.isFinite(minVis) || !Number.isFinite(maxVis)) {
    const safeActive = Number.isInteger(activePageIndex)
      ? Math.max(0, Math.min(pages.length - 1, activePageIndex))
      : 0;
    minVis = safeActive;
    maxVis = safeActive;
  }

  // Yield only between pages. A single page's references must be updated
  // together and every slice must make progress even on slow hardware.
  for (let i = startIndex; i < pages.length; i++) {
    if (i > startIndex && shouldYield?.()) {
      result.nextIndex = i;
      break;
    }
    const page = pages[i];
    if (!page) continue;
    if (protectedPages && protectedPages.has(page)) continue;

    const dist = i < minVis ? (minVis - i) : (i > maxVis ? (i - maxVis) : 0);
    if (dist <= cacheKeepRadius) continue;

    if (!isPageStrokesUnpacked(page)) {
      if (page._spatialIndex !== undefined && page._spatialIndex !== null) {
        invalidateSpatialIndex(page);
      }
      continue;
    }

    const strokes = peekUnpackedStrokes(page);
    if (!Array.isArray(strokes) || strokes.length === 0) {
      if (page._spatialIndex !== undefined && page._spatialIndex !== null) {
        invalidateSpatialIndex(page);
        result.evictedPages++;
      }
      continue;
    }

    if (_hasPendingPostSmooth(strokes)) continue;

    if (evictPageRenderCaches(page)) {
      result.evictedPages++;
    }

    if (
      dist > compactRadius &&
      typeof packFn === 'function' &&
      (!canRecompactPage || canRecompactPage(page))
    ) {
      const packedCount = recompactLazyStrokes(page, packFn);
      if (packedCount > 0) {
        // Il getter lazy riallinea strokesRef alla riespansione. Conserva le
        // revisioni e le tile, senza trattenere i punti della pagina lontana.
        if (page._tileMeta) page._tileMeta.strokesRef = null;
        result.compactedPages++;
        result.compactedStrokes += packedCount;
      }
    }
  }

  return result;
}
