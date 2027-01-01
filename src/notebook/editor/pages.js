/**
 * @module features/editor/pages
 *
 * PAGINE — creazione wrapper DOM, gestione canvas via pool, pagina attiva,
 * eliminazione/riordino/scroll con identità immutabile `pageId`.
 *
 * @see features/editor/page-pool.js
 * @see features/persistence/session.js
 * @see features/pages-sidebar/pages-sidebar.js
 */

import { state, viewport } from '../../shared/core/state.js';
import {
  PAGE_WIDTH, PAGE_HEIGHT,
  normalizePageOrientation, setPageOrientationDimensions
} from '../render/canvas-helpers.js';
import { emit, on } from '../../shared/core/events.js';
import { generatePageId } from '../../shared/core/helpers.js';
import { showConfirmDialog } from '../../shared/ui-components/confirm-dialog.js';
import { showToast } from '../../shared/ui-components/toast.js';
import { updateToolbarSettings } from '../toolbar/toolbar-settings.js';
import { invalidatePageTiles, syncPageTileMetaStrokesRef } from '../render/tiles/tile-cache.js';
import { invalidatePageOverview } from '../render/tiles/page-overview-cache.js';
import { clearOverlay } from '../render/canvas-overlay.js';
import { releasePredictionCanvasForPage } from '../render/prediction.js';
import { attachPointerListeners } from '../tools/dispatcher.js';
import { pushHistory, syncHistoryToPage, dropPageHistory } from '../history/history.js';
import { renderPageWalls } from '../tools/cad/parametric/page-wall-layer.js';
import { applyStrokeDiffToLiveArray } from '../history/history-delta.js';
import { shouldClearSelectionOnRestore } from '../history/history-helpers.js';
import { invalidateSpatialIndex } from '../ink-engine/spatial-index.js';
import { scheduleSave } from '../../shared/persistence/autosave.js';
import {
  getCurrentNotebook, markPageDirty, markPageDeleted, markOrderDirty
} from '../../shared/persistence/session.js';
import { invalidatePageThumbnail } from '../../shared/persistence/thumbnail-service.js';
import {
  clearSelection,
  hasLassoSelection,
  getSelectionPage,
  hidePasteContextMenu
} from '../tools/selection/lazo.js';
import {
  commitActiveTextBox, resetTextToolState
} from '../tools/text.js';
import { finalizePendingShape } from '../tools/shapes/shapes.js';
import { normalizeTextBoxes, generateTextBoxId } from '../tools/text-helpers.js';
import { deepClone } from '../../library/library-helpers.js';
import {
  applyTransform, applyPinchTransform, clampViewport, invalidateClampCache,
  getViewportFitWidthMetrics
} from '../viewport/transform.js';
import { computeFitWidthScale, resolveStepZoomWithSnap } from '../viewport/zoom-snap.js';
import { computeDockTopClearance } from './hud-layout.js';
import { viewportCompositor } from './viewport-compositor.js';
import { getVisiblePageCenterSearchData, invalidatePageLayoutCache } from './page-layout-geometry.js';
import { invalidateStrokeRect } from '../tools/pointer-utils.js';
import { hideEraserCursor } from '../tools/eraser.js';
import { hidePenCursor } from '../tools/pen-cursor.js';
import { unpackEditorStrokes } from '../../shared/persistence/serialization.js';
import { attachLazyStrokes } from '../../shared/persistence/lazy-strokes.js';
import { evictPageRenderCaches } from './page-memory.js';
import { getInkPipelineConfig, getChangedRenderPipelineKeys, resolveActivePipeline } from '../tools/filters/pipeline-config.js';

let _resolutionRefreshTimer = null;
let _resolutionRefreshRaf = null;
let _viewportResizeObserver = null;
let _lastVpW = 0;
let _lastVpH = 0;
let _programmaticScrollUntil = 0;

// ============================================================
// CREAZIONE PAGINA
// ============================================================

export function createNewPageDOM(
  pageIndex,
  initialStrokes = [],
  pageId = null,
  initialTextBoxes = [],
  opts = {}
) {
  const container = opts.parent || document.getElementById('canvasContainer');
  const pid = (typeof pageId === 'string' && pageId) ? pageId : generatePageId();

  const pageWrapper = document.createElement('div');
  pageWrapper.className = 'page-wrapper';
  pageWrapper.dataset.index = String(pageIndex);
  pageWrapper.dataset.pageId = pid;

  container.appendChild(pageWrapper);

  const textBoxes = normalizeTextBoxes(initialTextBoxes);

  const pageData = {
    pageId: pid,
    index: pageIndex,
    wrapper: pageWrapper,
    inkCad: opts.inkCad ?? null,
    textBoxes
  };

  attachLazyStrokes(pageData, initialStrokes, unpackEditorStrokes, {
    alreadyUnpacked: !!opts.alreadyUnpacked,
    onReunpack: (page, unpackedStrokes) => syncPageTileMetaStrokesRef(page, unpackedStrokes)
  });

  state.pages.push(pageData);
  invalidatePageLayoutCache();
  attachPointerListeners(pageData);
  if (pageData.inkCad) renderPageWalls(pageData);
  return pageData;
}

export function addNewPage() {
  if (hasLassoSelection()) clearSelection();
  if (state.editingTextBoxId || state.selectedTextBoxId) commitActiveTextBox({ deselect: true });
  const newIndex = state.pages.length;
  const newPage = createNewPageDOM(newIndex, []);
  state.activePageIndex = newIndex;

  markPageDirty(newPage.pageId);
  markOrderDirty();

  emit('editor:page-count-changed');
  scheduleSave({ markDirty: false, immediate: true });
  syncHistoryToPage();
  scheduleResolutionRefresh();
  invalidateClampCache();

  _programmaticScrollUntil = performance.now() + 420;
  if (_activePageCheckTimer !== null) {
    clearTimeout(_activePageCheckTimer);
    _activePageCheckTimer = null;
  }

  requestAnimationFrame(() => {
    const vp = document.getElementById('viewport');
    const pageTop = newPage.wrapper.offsetTop;
    if (vp) {
      const pageLeft = newPage.wrapper.offsetLeft;
      const pageW = newPage.wrapper.offsetWidth || PAGE_WIDTH;
      viewport.x = vp.clientWidth / 2 - (pageLeft + pageW / 2) * viewport.scale;
    }
    viewport.y = -pageTop * viewport.scale + getViewportDockClearance();
    const c = clampViewport(viewport.x, viewport.y);
    viewport.x = c.x;
    viewport.y = c.y;
    applyTransform(true);
  });

  window.dispatchEvent(new CustomEvent('inknote:pages-changed'));
  window.dispatchEvent(new CustomEvent('inknote:active-page-changed', {
    detail: { index: newIndex, pageId: newPage.pageId }
  }));
}

// ============================================================
// VIEWPORT (centratura, zoom, resize observer)
// ============================================================

export function getViewportDockClearance() {
  const vp = document.getElementById('viewport');
  if (!vp) return 80;
  const vpRect = vp.getBoundingClientRect();
  const secToolbar = document.getElementById('secondaryToolbar');
  const dockHidden =
    document.body.classList.contains('dock-auto-hidden') ||
    document.body.classList.contains('secondary-toolbar-collapsed') ||
    !secToolbar;
  const dockRect = !dockHidden ? secToolbar.getBoundingClientRect() : null;
  const dockVisible = Boolean(dockRect && dockRect.height > 0 && dockRect.width > 0);
  return computeDockTopClearance({
    viewportTop: vpRect.top,
    dockBottom: dockRect ? dockRect.bottom : 0,
    dockVisible,
    minMargin: 24,
    dockGap: 16
  });
}

export function centerViewport() {
  const vp = document.getElementById('viewport');
  if (!vp) return;
  const firstPage = state.pages[0];
  if (firstPage && firstPage.wrapper) {
    const pageLeft = firstPage.wrapper.offsetLeft;
    const pageW = firstPage.wrapper.offsetWidth || PAGE_WIDTH;
    viewport.x = vp.clientWidth / 2 - (pageLeft + pageW / 2) * viewport.scale;
  } else {
    viewport.x = (vp.clientWidth - PAGE_WIDTH) / 2;
  }
  viewport.y = getViewportDockClearance();
  const c = clampViewport(viewport.x, viewport.y);
  viewport.x = c.x;
  viewport.y = c.y;
  applyTransform();
}

export function zoomByFactor(factor) {
  if (state.zoomLocked) return;
  const metrics = getViewportFitWidthMetrics();
  let newScale;
  if (metrics) {
    const resolved = resolveStepZoomWithSnap({
      currentScale: viewport.scale,
      factor,
      fitWidthScale: metrics.fitWidthScale,
      viewportWidth: metrics.viewportWidth,
      anchored: Boolean(viewport.fitWidthAnchored),
      minScale: viewport.minScale,
      maxScale: viewport.maxScale
    });
    newScale = resolved.scale;
    viewport.fitWidthAnchored = resolved.anchored;
  } else {
    newScale = Math.min(
      Math.max(viewport.scale * factor, viewport.minScale),
      viewport.maxScale
    );
    viewport.fitWidthAnchored = false;
  }
  if (newScale === viewport.scale) return;
  const vp = document.getElementById('viewport');
  const rect = vp ? vp.getBoundingClientRect() : null;
  const center = rect
    ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  applyPinchTransform(
    center,
    { x: viewport.x, y: viewport.y, scale: viewport.scale },
    center,
    newScale,
    { snapFitEdges: Boolean(viewport.fitWidthAnchored) }
  );
  scheduleResolutionRefresh({ immediate: true });
}

export function resetZoom() {
  if (state.zoomLocked) return;
  const metrics = getViewportFitWidthMetrics();
  viewport.fitWidthAnchored = Boolean(metrics && Math.abs(metrics.fitWidthScale - 1.0) <= 0.002);
  const vp = document.getElementById('viewport');
  if (vp) {
    const rect = vp.getBoundingClientRect();
    const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    applyPinchTransform(
      center,
      { x: viewport.x, y: viewport.y, scale: viewport.scale },
      center,
      1.0
    );
    scheduleResolutionRefresh({ immediate: true });
  } else {
    viewport.scale = 1.0;
    const c = clampViewport(viewport.x, viewport.y);
    viewport.x = c.x;
    viewport.y = c.y;
    applyTransform();
    scheduleResolutionRefresh({ immediate: true });
  }
}

export function installViewportResizeObserver() {
  if (_viewportResizeObserver) return;
  const vp = document.getElementById('viewport');
  if (!vp) return;

  _lastVpW = vp.clientWidth;
  _lastVpH = vp.clientHeight;

  _viewportResizeObserver = new ResizeObserver(() => {
    const newW = vp.clientWidth;
    const newH = vp.clientHeight;
    if (newW === _lastVpW && newH === _lastVpH) return;

    const prevScale = viewport.scale || 1;
    const canvasCX = (_lastVpW / 2 - viewport.x) / prevScale;
    const canvasCY = (_lastVpH / 2 - viewport.y) / prevScale;

    if (viewport.fitWidthAnchored && newW > 0) {
      const firstPage = state.pages[0]?.wrapper;
      const pageBaseW = (firstPage && firstPage.offsetWidth > 0) ? firstPage.offsetWidth : PAGE_WIDTH;
      const nextFit = computeFitWidthScale({
        viewportWidth: newW,
        pageWidth: pageBaseW,
        minScale: viewport.minScale,
        maxScale: viewport.maxScale
      });
      if (Number.isFinite(nextFit) && nextFit > 0) {
        viewport.scale = nextFit;
      }
    }

    viewport.x = newW / 2 - canvasCX * viewport.scale;
    viewport.y = newH / 2 - canvasCY * viewport.scale;

    _lastVpW = newW;
    _lastVpH = newH;

    invalidateStrokeRect();
    invalidateClampCache();
    const c = clampViewport(viewport.x, viewport.y);
    viewport.x = c.x;
    viewport.y = c.y;
    applyTransform();
    const s = viewport.scale || 1;
    if (viewport.fitWidthAnchored || s > 1.35 || s < 0.85) {
      scheduleResolutionRefresh();
    }
  });

  _viewportResizeObserver.observe(vp);
}

// ============================================================
// PAGINA ATTIVA (basata sul viewport)
// ============================================================

const ACTIVE_PAGE_SCAN_RADIUS = 3;

export function getMostCenteredPage() {
  if (state.pages.length === 0) return null;
  const vp = document.getElementById('viewport');
  if (!vp) return state.pages[0];

  const searchData = getVisiblePageCenterSearchData(vp);
  const vpRect = searchData ? searchData.vpRect : vp.getBoundingClientRect();
  const vpCenterX = vpRect.left + vpRect.width / 2;
  const vpCenterY = vpRect.top + vpRect.height / 2;

  const evaluateIndex = (idx, acc) => {
    const page = state.pages[idx];
    if (!page || !page.wrapper) return;
    const rect = searchData ? searchData.getRectForIndex(idx) : page.wrapper.getBoundingClientRect();
    if (!rect) return;
    const visibleW = Math.max(0, Math.min(rect.right, vpRect.right) - Math.max(rect.left, vpRect.left));
    const visibleH = Math.max(0, Math.min(rect.bottom, vpRect.bottom) - Math.max(rect.top, vpRect.top));
    const visibleArea = visibleW * visibleH;
    if (visibleArea <= 0) return;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dist = Math.hypot(cx - vpCenterX, cy - vpCenterY);
    if (visibleArea > acc.bestVisibleArea || (visibleArea === acc.bestVisibleArea && dist < acc.bestDist)) {
      acc.bestVisibleArea = visibleArea;
      acc.bestDist = dist;
      acc.bestPage = page;
    }
  };

  if (searchData && searchData.layout) {
    const acc = { bestPage: null, bestVisibleArea: 0, bestDist: Infinity };
    for (let k = 0; k < searchData.visibleIndices.length; k++) {
      evaluateIndex(searchData.visibleIndices[k], acc);
    }
    if (acc.bestPage) return acc.bestPage;

    if (searchData.centerCandidateIndex >= 0) {
      const start = Math.max(0, searchData.centerCandidateIndex - 1);
      const end = Math.min(state.pages.length - 1, searchData.centerCandidateIndex + 1);
      for (let i = start; i <= end; i++) {
        evaluateIndex(i, acc);
      }
      if (acc.bestPage) return acc.bestPage;
    }
    return null;
  }

  const tryRange = (start, end) => {
    const acc = { bestPage: null, bestVisibleArea: 0, bestDist: Infinity };
    for (let i = start; i < end; i++) {
      evaluateIndex(i, acc);
    }
    return acc.bestPage;
  };

  const start = Math.max(0, state.activePageIndex - ACTIVE_PAGE_SCAN_RADIUS);
  const end = Math.min(state.pages.length, state.activePageIndex + ACTIVE_PAGE_SCAN_RADIUS + 1);
  const ranged = tryRange(start, end);
  if (ranged) return ranged;

  return tryRange(0, state.pages.length);
}

let _activePageCheckTimer = null;
const ACTIVE_PAGE_CHECK_INTERVAL = 45;

function _syncActivePageFromViewport() {
  if (performance.now() < _programmaticScrollUntil) return;
  const page = getMostCenteredPage();
  if (!page || page.index === state.activePageIndex) return;
  if (state.pendingShape) {
    finalizePendingShape();
  }
  if (hasLassoSelection()) {
    clearSelection();
  }
  if (state.editingTextBoxId || state.selectedTextBoxId) {
    commitActiveTextBox({ deselect: true });
  }
  hidePasteContextMenu();
  state.activePageIndex = page.index;
  emit('editor:page-count-changed');
  syncHistoryToPage();
  viewportCompositor.scheduleRender();
  scheduleSave({ markDirty: false, silent: true });

  window.dispatchEvent(new CustomEvent('inknote:active-page-changed', {
    detail: { index: page.index, pageId: page.pageId }
  }));
}

export function updateActivePageFromViewport({ immediate = false } = {}) {
  if (performance.now() < _programmaticScrollUntil) return;
  if (immediate) {
    if (_activePageCheckTimer !== null) {
      clearTimeout(_activePageCheckTimer);
      _activePageCheckTimer = null;
    }
    _syncActivePageFromViewport();
    return;
  }
  if (_activePageCheckTimer !== null) return;
  _activePageCheckTimer = setTimeout(() => {
    _activePageCheckTimer = null;
    _syncActivePageFromViewport();
  }, ACTIVE_PAGE_CHECK_INTERVAL);
}

// ============================================================
// COMPOSITOR VIEWPORT — delega
// ============================================================

export function cancelPendingPageTimers() {
  if (_activePageCheckTimer !== null) {
    clearTimeout(_activePageCheckTimer);
    _activePageCheckTimer = null;
  }
  if (_resolutionRefreshTimer !== null) {
    clearTimeout(_resolutionRefreshTimer);
    _resolutionRefreshTimer = null;
  }
  if (_resolutionRefreshRaf !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(_resolutionRefreshRaf);
    _resolutionRefreshRaf = null;
  }
  _programmaticScrollUntil = 0;
}

export function scheduleResolutionRefresh({ immediate = false } = {}) {
  if (_resolutionRefreshTimer !== null) {
    clearTimeout(_resolutionRefreshTimer);
    _resolutionRefreshTimer = null;
  }
  if (_resolutionRefreshRaf !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(_resolutionRefreshRaf);
    _resolutionRefreshRaf = null;
  }
  if (immediate) {
    if (typeof requestAnimationFrame === 'function') {
      _resolutionRefreshRaf = requestAnimationFrame(() => {
        _resolutionRefreshRaf = null;
        viewportCompositor.renderNow();
      });
    } else {
      _resolutionRefreshTimer = setTimeout(() => {
        _resolutionRefreshTimer = null;
        viewportCompositor.renderNow();
      }, 0);
    }
    return;
  }
  const delay = (viewport.scale || 1) < 0.85 ? 24 : 32;
  _resolutionRefreshTimer = setTimeout(() => {
    _resolutionRefreshTimer = null;
    viewportCompositor.scheduleRender();
  }, delay);
}

// ============================================================
// AZIONI PAGINA
// ============================================================

export function syncPageOrientationDOM(orientation = state.pageOrientation) {
  const norm = normalizePageOrientation(orientation);
  const { width, height, changed } = setPageOrientationDimensions(norm);
  state.pageOrientation = norm;
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.style.setProperty('--page-width', `${width}px`);
    document.documentElement.style.setProperty('--page-height', `${height}px`);
    document.documentElement.style.setProperty('--page-aspect', `${width} / ${height}`);
  }
  return { orientation: norm, width, height, changed };
}

function _scrollToInsertedPage(newPage, newIndex) {
  _programmaticScrollUntil = performance.now() + 420;
  if (_activePageCheckTimer !== null) {
    clearTimeout(_activePageCheckTimer);
    _activePageCheckTimer = null;
  }

  requestAnimationFrame(() => {
    const vp = document.getElementById('viewport');
    const pageTop = newPage.wrapper.offsetTop;
    if (vp) {
      const pageLeft = newPage.wrapper.offsetLeft;
      const pageW = newPage.wrapper.offsetWidth || PAGE_WIDTH;
      viewport.x = vp.clientWidth / 2 - (pageLeft + pageW / 2) * viewport.scale;
    }
    viewport.y = -pageTop * viewport.scale + getViewportDockClearance();
    const c = clampViewport(viewport.x, viewport.y);
    viewport.x = c.x;
    viewport.y = c.y;
    applyTransform(true);
  });

  window.dispatchEvent(new CustomEvent('inknote:pages-changed'));
  window.dispatchEvent(new CustomEvent('inknote:active-page-changed', {
    detail: { index: newIndex, pageId: newPage.pageId }
  }));
}

export function insertPageAt(index, { initialStrokes = [], initialTextBoxes = [], alreadyUnpacked = true, cadScale = null, inkCad = null } = {}) {
  if (hasLassoSelection()) clearSelection();
  if (state.editingTextBoxId || state.selectedTextBoxId) commitActiveTextBox({ deselect: true });

  const container = document.getElementById('canvasContainer');
  if (!container) return null;

  const insertIdx = Math.max(0, Math.min(state.pages.length, Math.floor(Number(index) || 0)));
  const newPage = createNewPageDOM(insertIdx, initialStrokes, null, initialTextBoxes, { alreadyUnpacked, inkCad });

  if (cadScale) updateToolbarSettings({ cadPageScales: { ...state.cadPageScales, [newPage.pageId]: cadScale } },
    { silent: true, persistLast: false });
  if (cadScale && inkCad) renderPageWalls(newPage);

  // Move newly appended page to target index in both state.pages and DOM
  if (insertIdx < state.pages.length - 1) {
    state.pages.pop();
    state.pages.splice(insertIdx, 0, newPage);
    state.pages.forEach((p, i) => {
      p.index = i;
      p.wrapper.dataset.index = String(i);
      container.appendChild(p.wrapper);
    });
  }

  state.activePageIndex = insertIdx;
  invalidatePageLayoutCache();
  markPageDirty(newPage.pageId);
  markOrderDirty();

  emit('editor:page-count-changed');
  scheduleSave({ markDirty: false, immediate: true });
  syncHistoryToPage();
  scheduleResolutionRefresh();
  invalidateClampCache();
  _scrollToInsertedPage(newPage, insertIdx);
  return newPage;
}

export function duplicatePage(index = state.activePageIndex) {
  const src = state.pages[index];
  if (!src) return null;
  if (state.pendingShape) finalizePendingShape();
  if (hasLassoSelection()) clearSelection();
  if (state.editingTextBoxId || state.selectedTextBoxId) commitActiveTextBox({ deselect: true });

  const clonedStrokes = Array.isArray(src.strokes) ? deepClone(src.strokes) : [];
  const clonedTextBoxes = Array.isArray(src.textBoxes)
    ? normalizeTextBoxes(src.textBoxes.map(tb => ({
        ...tb,
        id: generateTextBoxId()
      })))
    : [];

  const copy = insertPageAt(index + 1, {
    inkCad: src.inkCad ? structuredClone(src.inkCad) : null,
    cadScale: state.cadPageScales?.[src.pageId],
    initialStrokes: clonedStrokes,
    initialTextBoxes: clonedTextBoxes,
    alreadyUnpacked: true
  });
  if (copy) {
    viewportCompositor.invalidateAndRender(copy, null, { allowSyncTransient: true });
    showToast(`Pagina ${index + 1} duplicata`, 'file');
  }
  return copy;
}

export function changeBackgroundPattern(pattern) {
  state.bgPattern = pattern;
  emit('thumbnail:notebook-dirty', {
    notebookId: getCurrentNotebook()?.id || null,
    reason: 'pattern'
  });
  scheduleSave({ markDirty: false });
  viewportCompositor.scheduleRender();
  pushHistory();

  window.dispatchEvent(new CustomEvent('inknote:pages-changed'));
}

export function changePatternSpacing(spacing) {
  const next = spacing === 'tight' || spacing === 'wide' ? spacing : 'normal';
  if (state.patternSpacing === next) return;
  updateToolbarSettings({ patternSpacing: next });
  emit('thumbnail:notebook-dirty', {
    notebookId: getCurrentNotebook()?.id || null,
    reason: 'spacing'
  });
  scheduleSave({ markDirty: false });
  viewportCompositor.scheduleRender();
  pushHistory();
  window.dispatchEvent(new CustomEvent('inknote:pages-changed'));
}

export function changePageOrientation(orientation) {
  const next = normalizePageOrientation(orientation);
  const { changed } = syncPageOrientationDOM(next);
  if (!changed && state.pageOrientation === next) return;
  updateToolbarSettings({ pageOrientation: next });
  for (let i = 0; i < state.pages.length; i++) {
    invalidatePageTiles(state.pages[i]);
    invalidatePageOverview(state.pages[i]);
    evictPageRenderCaches(state.pages[i]);
  }
  invalidatePageLayoutCache();
  invalidateClampCache();
  invalidateStrokeRect();
  emit('thumbnail:notebook-dirty', {
    notebookId: getCurrentNotebook()?.id || null,
    reason: 'orientation'
  });
  scheduleSave({ markDirty: false });
  viewportCompositor.invalidateWorkerJobs();
  requestAnimationFrame(() => {
    const activePage = state.pages[state.activePageIndex];
    if (activePage) {
      scrollToPage(activePage.index);
    } else {
      centerViewport();
    }
    viewportCompositor.renderNow({ syncUncached: true });
  });
  pushHistory();
  window.dispatchEvent(new CustomEvent('inknote:pages-changed'));
}

export function applyPageStyleToAll() {
  for (let i = 0; i < state.pages.length; i++) {
    invalidatePageTiles(state.pages[i]);
    invalidatePageOverview(state.pages[i]);
  }
  emit('thumbnail:notebook-dirty', {
    notebookId: getCurrentNotebook()?.id || null,
    reason: 'apply-style-all'
  });
  scheduleSave({ markDirty: false, immediate: true });
  viewportCompositor.invalidateWorkerJobs();
  viewportCompositor.renderNow({ syncUncached: true });
  window.dispatchEvent(new CustomEvent('inknote:pages-changed'));
  showToast(`Stile applicato a tutte le pagine (${state.pages.length})`, 'check');
}

export async function clearCurrentPage() {
  const initialPage = state.pages[state.activePageIndex];
  const initialHasContent = initialPage &&
    (initialPage.inkCad || initialPage.strokes.length > 0 || (initialPage.textBoxes && initialPage.textBoxes.length > 0));
  if (!initialHasContent) return;

  const targetPageId = initialPage.pageId;
  const confirmed = await showConfirmDialog({
    title: 'Pulisci pagina',
    message: 'Vuoi cancellare tutti i tratti, i testi e i rilievi di questa pagina? Puoi ripristinarli con Annulla (Ctrl+Z).',
    confirmText: 'Pulisci',
    cancelText: 'Annulla',
    danger: true
  });
  if (!confirmed) return;

  const page = state.pages.find(p => p.pageId === targetPageId);
  const pageHasContent = page &&
    (page.inkCad || page.strokes.length > 0 || (page.textBoxes && page.textBoxes.length > 0));
  if (!pageHasContent) return;

  const isActive = page.index === state.activePageIndex;
  if (isActive) {
    if (state.pendingShape) state.pendingShape = null;
    if (hasLassoSelection()) clearSelection();
    resetTextToolState();
  }
  page.strokes = [];
  page.textBoxes = [];
  page.inkCad = null;
  renderPageWalls(page);
  viewportCompositor.invalidateAndRender(page, null, {
    allowSyncTransient: true,
    scheduleWorkerRefetch: false
  });
  markPageDirty(page.pageId);
  emit('thumbnail:page-dirty', {
    notebookId: getCurrentNotebook()?.id || null,
    pageId: page.pageId
  });
  scheduleSave({ markDirty: false });
  if (isActive) pushHistory();

  window.dispatchEvent(new CustomEvent('inknote:page-content-dirty', {
    detail: { key: page.pageId }
  }));
  window.dispatchEvent(new CustomEvent('inknote:pages-changed'));
}

// ============================================================
// ELIMINA / RIORDINA / SCROLL-TO-PAGE
// ============================================================

export function deletePage(index) {
  if (state.pages.length <= 1) return false;
  if (index < 0 || index >= state.pages.length) return false;

  const page = state.pages[index];
  if (!page) return false;

  if (state.activePageIndex === index) {
    state.pendingShape = null;
    if (hasLassoSelection()) clearSelection();
    resetTextToolState();
  } else if (state.editingTextBoxId || state.selectedTextBoxId) {
    commitActiveTextBox({ deselect: true });
  }

  invalidatePageTiles(page, null);
  invalidatePageOverview(page);
  invalidatePageThumbnail(getCurrentNotebook()?.id, page.pageId, {
    persistDelete: false,
    purgeMetadata: true
  });
  viewportCompositor.forgetPage(page);
  releasePredictionCanvasForPage(page);
  hideEraserCursor();
  hidePenCursor();
  invalidateStrokeRect();

  page.wrapper.remove();
  state.pages.splice(index, 1);

  state.pages.forEach((p, i) => {
    p.index = i;
    p.wrapper.dataset.index = String(i);
  });

  if (state.activePageIndex >= state.pages.length) {
    state.activePageIndex = state.pages.length - 1;
  } else if (state.activePageIndex > index) {
    state.activePageIndex--;
  }

  if (state.cadPageScales?.[page.pageId]) {
    const cadPageScales = { ...state.cadPageScales };
    delete cadPageScales[page.pageId];
    updateToolbarSettings({ cadPageScales }, { silent: true, persistLast: false });
  }
  markPageDeleted(page.pageId);
  markOrderDirty();

  invalidateClampCache();
  const c = clampViewport(viewport.x, viewport.y);
  if (c.x !== viewport.x || c.y !== viewport.y) {
    viewport.x = c.x;
    viewport.y = c.y;
    applyTransform(false);
  }

  emit('editor:page-count-changed');
  viewportCompositor.invalidateWorkerJobs();
  viewportCompositor.scheduleRender();
  dropPageHistory(page.pageId);
  syncHistoryToPage();
  scheduleSave({ markDirty: false, immediate: true });

  const activePage = state.pages[state.activePageIndex];
  window.dispatchEvent(new CustomEvent('inknote:pages-changed'));
  window.dispatchEvent(new CustomEvent('inknote:active-page-changed', {
    detail: { index: state.activePageIndex, pageId: activePage?.pageId }
  }));

  return true;
}

export function movePage(from, to) {
  if (from === to) return false;
  if (from < 0 || from >= state.pages.length) return false;
  if (to < 0 || to >= state.pages.length) return false;

  if (state.pendingShape) finalizePendingShape();
  if (hasLassoSelection()) clearSelection();
  if (state.editingTextBoxId || state.selectedTextBoxId) {
    commitActiveTextBox({ deselect: true });
  }
  hidePasteContextMenu();

  const container = document.getElementById('canvasContainer');

  const [moved] = state.pages.splice(from, 1);
  state.pages.splice(to, 0, moved);

  state.pages.forEach((p, i) => {
    p.index = i;
    p.wrapper.dataset.index = String(i);
    container.appendChild(p.wrapper);
  });

  if (state.activePageIndex === from) {
    state.activePageIndex = to;
  } else if (from < state.activePageIndex && to >= state.activePageIndex) {
    state.activePageIndex--;
  } else if (from > state.activePageIndex && to <= state.activePageIndex) {
    state.activePageIndex++;
  }

  markOrderDirty();

  emit('editor:page-count-changed');
  invalidateClampCache();
  viewportCompositor.scheduleRender();
  syncHistoryToPage();
  scheduleSave({ markDirty: false, immediate: true });

  const activePage = state.pages[state.activePageIndex];
  window.dispatchEvent(new CustomEvent('inknote:pages-reordered'));
  window.dispatchEvent(new CustomEvent('inknote:active-page-changed', {
    detail: { index: state.activePageIndex, pageId: activePage?.pageId }
  }));

  return true;
}

/**
 * Porta la pagina `index` centrata nel viewport e la rende attiva.
 * @param {number} index
 */
export function scrollToPage(index) {
  const page = state.pages[index];
  if (!page) return;
  const vp = document.getElementById('viewport');
  if (!vp) return;

  // Evita che updateActivePageFromViewport() sovrascriva activePageIndex
  // durante i 300ms della transizione CSS di applyTransform(true).
  _programmaticScrollUntil = performance.now() + 420;
  if (_activePageCheckTimer !== null) {
    clearTimeout(_activePageCheckTimer);
    _activePageCheckTimer = null;
  }

  const scale = viewport.scale || 1;
  const pageLeft = page.wrapper.offsetLeft;
  const pageTop = page.wrapper.offsetTop;
  const pageW = page.wrapper.offsetWidth || PAGE_WIDTH;
  const pageH = page.wrapper.offsetHeight || PAGE_HEIGHT;

  // Centra orizzontalmente tenendo conto di zoom e padding di #canvasContainer
  const targetX = vp.clientWidth / 2 - (pageLeft + pageW / 2) * scale;

  const dockClearance = getViewportDockClearance();
  const scaledH = pageH * scale;
  const targetY = scaledH <= (vp.clientHeight - dockClearance)
    ? dockClearance + (vp.clientHeight - dockClearance - scaledH) / 2 - pageTop * scale
    : -pageTop * scale + dockClearance;

  viewport.x = targetX;
  viewport.y = targetY;
  const c = clampViewport(viewport.x, viewport.y);
  viewport.x = c.x;
  viewport.y = c.y;

  const pageChanged = state.activePageIndex !== index;
  if (pageChanged) {
    if (state.pendingShape) finalizePendingShape();
    if (hasLassoSelection()) clearSelection();
    if (state.editingTextBoxId || state.selectedTextBoxId) commitActiveTextBox({ deselect: true });
  }

  state.activePageIndex = index;
  emit('editor:page-count-changed');
  if (pageChanged) syncHistoryToPage();
  applyTransform(true);
  viewportCompositor.startTransitionSync(420);
  scheduleSave({ markDirty: false, silent: true });

  window.dispatchEvent(new CustomEvent('inknote:active-page-changed', {
    detail: { index, pageId: page.pageId }
  }));
}

// ============================================================
// RESTORE DA HISTORY
// ============================================================

function restorePageFromSnapshot(snap) {
  if (!snap) return;
  let page = snap.pageId
    ? state.pages.find(p => p.pageId === snap.pageId)
    : null;
  if (!page && typeof snap.pageIndex === 'number') {
    page = state.pages[snap.pageIndex] || null;
  }
  if (!page) return;

  if (snap.cadScale !== undefined && snap.cadScale !== (state.cadPageScales?.[page.pageId] ?? null)) {
    const cadPageScales = { ...state.cadPageScales };
    if (snap.cadScale === null) delete cadPageScales[page.pageId];
    else cadPageScales[page.pageId] = snap.cadScale;
    updateToolbarSettings({ cadPageScales }, { silent: true, persistLast: false });
  }
  if (snap.inkCad !== undefined) page.inkCad = snap.inkCad;
  renderPageWalls(page);
  const selPage = getSelectionPage();
  if (shouldClearSelectionOnRestore({
    hasSelection: hasLassoSelection(),
    hasLassoPath: Array.isArray(state.lassoPath) && state.lassoPath.length > 0,
    selectionPageId: selPage?.pageId || null,
    targetPageId: page.pageId || null,
    targetPageIndex: page.index,
    activePageIndex: state.activePageIndex
  })) {
    clearSelection();
  }
  const activeTextId = state.editingTextBoxId || state.selectedTextBoxId;
  if (activeTextId) {
    const belongsToPage = Array.isArray(page.textBoxes) && page.textBoxes.some(tb => tb && tb.id === activeTextId);
    if (belongsToPage || page.index === state.activePageIndex) {
      resetTextToolState();
    }
  }
  hidePasteContextMenu();

  let usedIncremental = false;
  if (
    snap._incrementalStrokes &&
    Array.isArray(page.strokes) &&
    (snap._strokesChanged === false ||
      (snap._strokeDiff && page.strokes.length === snap._expectedPrevLength))
  ) {
    if (snap._strokesChanged === false) {
      usedIncremental = true;
    } else {
      const patched = applyStrokeDiffToLiveArray(
        page.strokes,
        snap._strokeDiff,
        (packedStroke) => unpackEditorStrokes([packedStroke])[0]
      );
      if (patched) {
        page.strokes = patched;
        syncPageTileMetaStrokesRef(page, patched);
        invalidateSpatialIndex(page);
        usedIncremental = true;
      }
    }
  }
  if (!usedIncremental) {
    page.strokes = unpackEditorStrokes(snap.strokes || []);
    invalidateSpatialIndex(page);
  }

  page.textBoxes = normalizeTextBoxes(snap.textBoxes || []);
  markPageDirty(page.pageId);
  clearOverlay(page);

  if (snap.patternChanged || snap.paperAppearanceChanged) {
    const orientRes = syncPageOrientationDOM(state.pageOrientation);
    if (orientRes.changed) {
      for (let i = 0; i < state.pages.length; i++) {
        invalidatePageTiles(state.pages[i]);
        invalidatePageOverview(state.pages[i]);
        evictPageRenderCaches(state.pages[i]);
      }
      invalidatePageLayoutCache();
      invalidateClampCache();
      invalidateStrokeRect();
      viewportCompositor.invalidateWorkerJobs();
    }
    emit('thumbnail:notebook-dirty', {
      notebookId: getCurrentNotebook()?.id || null,
      reason: 'appearance'
    });
    window.dispatchEvent(new CustomEvent('inknote:pages-changed'));
  } else {
    emit('thumbnail:page-dirty', {
      notebookId: getCurrentNotebook()?.id || null,
      pageId: page.pageId
    });
  }

  emit('editor:page-count-changed');
  invalidateClampCache();
  const canUseDirtyRect = Boolean(
    usedIncremental &&
    snap._dirtyRect &&
    !snap.patternChanged &&
    !snap.paperAppearanceChanged &&
    !snap._textBoxesChanged
  );
  if (usedIncremental && snap._strokesChanged === false && !snap._textBoxesChanged && !snap.patternChanged && !snap.paperAppearanceChanged) {
    viewportCompositor.scheduleRender({ pageData: page });
  } else {
    viewportCompositor.invalidateAndRender(
      page,
      canUseDirtyRect ? snap._dirtyRect : null,
      {
        allowSyncTransient: true,
        preserveWorkerEpoch: canUseDirtyRect
      }
    );
  }
}

on('history:restore', restorePageFromSnapshot);

on('settings:changed', ({ changed, before } = {}) => {
  if (!Array.isArray(changed) || changed.length === 0) return;
  if (state.pages.length === 0) return;

  const pipeChanged = changed.includes('inkPipeline') || changed.includes('showDeveloperOptions');
  const changedRenderPipeKeys = pipeChanged
    ? getChangedRenderPipelineKeys(resolveActivePipeline(before?.inkPipeline, before?.showDeveloperOptions), getInkPipelineConfig())
    : [];
  const activePipe = getInkPipelineConfig();
  const diagStrengthChanged =
    changed.includes('diagonalWobbleStrength') &&
    activePipe.enableDiagonalWobbleFilter === true;
  const legacyStrengthChanged =
    changed.includes('legacySmoothingStrength') &&
    activePipe.enablePostSmoothing !== false;
  const widthSmoothStrengthChanged =
    changed.includes('widthSmoothingStrength') &&
    activePipe.enableWidthSmoothing !== false;

  if (
    changedRenderPipeKeys.length > 0 ||
    diagStrengthChanged ||
    legacyStrengthChanged ||
    widthSmoothStrengthChanged
  ) {
    const clearRenderCaches =
      changedRenderPipeKeys.includes('enablePostSmoothing') ||
      changedRenderPipeKeys.includes('enableZoomOutPostSmoothing') ||
      changedRenderPipeKeys.includes('enableDiagonalWobbleFilter') ||
      changedRenderPipeKeys.includes('enableWidthSmoothing') ||
      changedRenderPipeKeys.includes('disableVisualFilters') ||
      diagStrengthChanged ||
      legacyStrengthChanged ||
      widthSmoothStrengthChanged ||
      !activePipe.enablePostSmoothing;
    for (let i = 0; i < state.pages.length; i++) {
      invalidatePageTiles(state.pages[i]);
      invalidatePageOverview(state.pages[i]);
      if (clearRenderCaches) {
        evictPageRenderCaches(state.pages[i]);
      }
    }
    viewportCompositor.scheduleSettingsRefresh();
  }

  if (changed.includes('horizontalScrollLock')) {
    invalidateClampCache();
    const c = clampViewport(viewport.x, viewport.y);
    if (c.x !== viewport.x || c.y !== viewport.y) {
      viewport.x = c.x;
      viewport.y = c.y;
      applyTransform(true);
      scheduleResolutionRefresh();
    }
  }
});
