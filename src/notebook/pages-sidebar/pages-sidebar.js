import { activeInkTiming } from '../ink-engine/input-diagnostics.js';
/**
 * @module features/pages-sidebar/pages-sidebar
 *
 * SIDEBAR PAGINE — thumbnails persistenti WebP, riordino via drag (hcg-sortable),
 * eliminazione, scroll nativo touch + drag-scroll con penna (stylus).
 *
 * Ottimizzazioni tablet:
 *   - Nessun `window.dispatchEvent(new Event('resize'))` su open/close
 *     (evita redraw inutili del compositor ad ogni toggle).
 *   - Cache condivisa in memoria + IndexedDB (`thumbnails` WebP 0.84) con Libreria:
 *     riaprire la sidebar o la libreria senza modifiche riusa la Pagina 1 già rasterizzata.
 *   - Disegno progressivo delle sole anteprime vicine alla finestra visibile.
 *   - Rigenerazione con cooldown >= 1000 ms e rinvio automatico durante `state.isDrawing`.
 *
 * @see features/editor/pages.js — deletePage, movePage, scrollToPage
 * @see shared/persistence/thumbnail-service.js
 * @see shared/persistence/thumbnail-scheduler.js
 */

import HcgSortable from 'hcg-sortable';
import 'hcg-sortable/hcg-sortable.css';

import './pages-sidebar.css';
import sidebarHtml from './pages-sidebar.html?raw';

import { state } from '../../shared/core/state.js';
import { on } from '../../shared/core/events.js';
import { showToast } from '../../shared/ui-components/toast.js';
import { showConfirmDialog } from '../../shared/ui-components/confirm-dialog.js';
import {
  getSettings, updateSettings, onSettingsChanged
} from '../../shared/core/app-settings.js';
import { getCurrentNotebook } from '../../shared/persistence/session.js';
import {
  createThumbnailScheduler,
  MIN_THUMBNAIL_COOLDOWN_MS,
  DEFAULT_THUMBNAIL_DRAW_DEFER_MS
} from '../../shared/persistence/thumbnail-scheduler.js';
import {
  PAGE_THUMB_W,
  PAGE_THUMB_H,
  buildPageThumbnailKey,
  registerThumbnailOffThreadRenderer,
  resolvePersistedThumbnailsBatch,
  renderAndPersistThumbnailBatch,
  invalidateNotebookThumbnails,
  bindThumbnailInvalidationListeners
} from '../../shared/persistence/thumbnail-service.js';
import { deferBackgroundGraphics, renderLibraryThumbnailsOffThread } from '../render/render-worker-client.js';
import { onToolbarSettingsChanged } from '../toolbar/toolbar-settings.js';
import { invalidateClampCache } from '../viewport/transform.js';
import { shouldBlockEdgeTouchForPalm } from '../viewport/gestures.js';
import {
  deletePage, movePage, addNewPage, scrollToPage
} from '../editor/pages.js';
import {
  resolveSidebarViewportTop,
  evaluateSidebarSwipeStart,
  resolveSidebarSwipeDecision
} from './sidebar-layout.js';

const THUMB_W = PAGE_THUMB_W;
const THUMB_H = PAGE_THUMB_H;

const PEN_SCROLL_THRESHOLD_PX = 6;
const THUMB_BATCH_SIZE = 4;
const THUMB_MARGIN_PX = 300;

registerThumbnailOffThreadRenderer(renderLibraryThumbnailsOffThread);
bindThumbnailInvalidationListeners();

let _mounted = false;
let _isOpen = false;
/** @type {Map<string|number, HTMLCanvasElement>} pageId -> canvas thumb */
const _thumbCanvases = new Map();
/** @type {HcgSortable|null} */
let _sortableInstance = null;
let _redrawAllRaf = null;
let _suppressClickUntil = 0;

// Dirty tracking per evitare rebuild/redraw inutili all'apertura
let _thumbsNeedFullRebuild = true;
let _thumbsNeedFullRedraw = false;
const _dirtyThumbKeys = new Set();

const _contentRefreshScheduler = createThumbnailScheduler({
  minCooldownMs: MIN_THUMBNAIL_COOLDOWN_MS,
  debounceMs: MIN_THUMBNAIL_COOLDOWN_MS,
  deferWhileDrawingMs: DEFAULT_THUMBNAIL_DRAW_DEFER_MS,
  isDrawing: () => !!state.isDrawing || deferBackgroundGraphics(),
  onFlush: (_schedKey, meta) => {
    const targetKey = meta?.pageKey ?? _schedKey;
    if (!_isOpen) {
      if (targetKey != null) _dirtyThumbKeys.add(targetKey);
      return;
    }
    _updateThumbnail(targetKey);
  }
});

// Batch progressivo per disegno thumbnail
const _drawQueue = new Set();
let _stopObservingThumbs = null;
let _drawInFlight = false;
let _drawDefer = null;
let _drawBatchRaf = null;
let _drawBatchToken = 0;

// Sync altezza header / dock mobile → top sidebar
let _lastHeaderTopPx = null;
let _syncTopRaf = null;
let _headerResizeObserver = null;
let _dockMutationObserver = null;
let _suppressTabClickUntil = 0;

// ============================================================
// MOUNT + BOOTSTRAP
// ============================================================

export function mountPagesSidebar() {
  if (_mounted || document.getElementById('pagesSidebar')) {
    _mounted = true;
    return;
  }
  document.body.insertAdjacentHTML('beforeend', sidebarHtml);
  _mounted = true;

  const s = getSettings().pagesSidebar;
  _applyPosition(s.position, { notifyResize: false });
  _updateTabTitle();

  _syncSidebarTop();
  window.addEventListener('resize', _scheduleSyncSidebarTop);
  _observeHeaderHeight();

  _bindUI();

  if (s.open) openPagesSidebar({ silent: true });

  onSettingsChanged(({ changed }) => {
    if (changed.includes('pagesSidebar')) {
      const next = getSettings().pagesSidebar;
      _applyPosition(next.position);
      _updateTabTitle();
      if (next.open !== _isOpen) {
        if (next.open) openPagesSidebar({ silent: true });
        else closePagesSidebar({ silent: true });
      }
    }
    if (changed.includes('theme') || changed.includes('theme.effective')) {
      if (_isOpen) _scheduleRedrawAllThumbs();
      else _thumbsNeedFullRedraw = true;
    }
    if (
      changed.includes('dockSize') ||
      changed.includes('mainMenuOrder') ||
      changed.includes('mainMenuHidden')
    ) {
      _scheduleSyncSidebarTop();
    }
  });

  // Colori foglio/pattern/margini/spaziatura/orientamento o reset toolbar → ridisegna le thumbnail
  onToolbarSettingsChanged(({ changed }) => {
    const appearanceChanged =
      changed.includes('paperColor') ||
      changed.includes('patternColor') ||
      changed.includes('showMargins') ||
      changed.includes('patternSpacing') ||
      changed.includes('pageOrientation') ||
      changed.includes('reset');
    if (appearanceChanged) {
      const nbId = getCurrentNotebook()?.id;
      if (nbId) invalidateNotebookThumbnails(nbId);
    }
    if (appearanceChanged || changed.includes('init')) {
      if (_isOpen) _scheduleRedrawAllThumbs();
      else _thumbsNeedFullRedraw = true;
    }
    if (
      changed.includes('compactMode') ||
      changed.includes('reset') ||
      changed.includes('init')
    ) {
      _scheduleSyncSidebarTop();
    }
  });

  // Struttura pagine cambiata (add/delete/clear/pattern) → rebuild completo.
  window.addEventListener('inknote:pages-changed', () => {
    _thumbsNeedFullRebuild = true;
    if (_isOpen) refreshThumbnails();
  });

  // Riordino (drag): aggiorna solo data-index + numeri in place.
  window.addEventListener('inknote:pages-reordered', () => {
    if (_isOpen) _syncThumbsAfterReorder();
    else _thumbsNeedFullRebuild = true;
  });

  window.addEventListener('inknote:notebook-opened', () => {
    _thumbsNeedFullRebuild = true;
    _dirtyThumbKeys.clear();
    _scheduleSyncSidebarTop();
    if (_isOpen) refreshThumbnails();
  });

  window.addEventListener('inknote:notebook-closed', () => {
    _clearThumbnailsDOM();
    _thumbsNeedFullRebuild = true;
    _thumbsNeedFullRedraw = false;
    _dirtyThumbKeys.clear();
  });

  window.addEventListener('inknote:active-page-changed', () => {
    if (_isOpen) _highlightActivePage(true);
  });

  on('history:restore', (detail) => {
    queueMicrotask(() => {
      if (detail?.patternChanged || detail?.paperAppearanceChanged) {
        if (_isOpen) _redrawAllThumbCanvases();
        else _thumbsNeedFullRedraw = true;
        return;
      }
      const targetKey = detail?.pageId || state.pages[state.activePageIndex]?.pageId || state.activePageIndex;
      if (targetKey == null) return;
      if (_isOpen) _contentRefreshScheduler.schedule(String(targetKey), { pageKey: targetKey });
      else _dirtyThumbKeys.add(targetKey);
    });
  });

  window.addEventListener('inknote:page-content-dirty', (e) => {
    const targetKey = e.detail?.key;
    if (targetKey == null) return;

    if (!_isOpen) {
      _dirtyThumbKeys.add(targetKey);
      return;
    }

    _contentRefreshScheduler.schedule(String(targetKey), { pageKey: targetKey });
  });
}

// ============================================================
// OPEN / CLOSE / TOGGLE
// ============================================================

export function togglePagesSidebar() {
  if (_isOpen) closePagesSidebar();
  else openPagesSidebar();
}

export function openPagesSidebar({ silent = false } = {}) {
  const sidebar = document.getElementById('pagesSidebar');
  if (!sidebar || _isOpen) {
    if (!silent) {
      updateSettings(
        { pagesSidebar: { ...getSettings().pagesSidebar, open: true } },
        { persist: true }
      );
    }
    return;
  }

  sidebar.classList.remove('hidden');
  document.body.classList.add('pages-sidebar-open');
  _isOpen = true;
  _updateTabTitle();
  _syncSidebarTop();
  invalidateClampCache();
  window.dispatchEvent(new CustomEvent('inknote:pages-sidebar-changed', {
    detail: { open: true, position: sidebar.dataset.position || 'left' }
  }));

  if (_thumbsNeedFullRebuild) {
    refreshThumbnails();
  } else if (_thumbsNeedFullRedraw) {
    _redrawAllThumbCanvases();
    _highlightActivePage(true);
  } else if (_dirtyThumbKeys.size > 0) {
    for (const key of _dirtyThumbKeys) {
      _updateThumbnail(key);
    }
    _dirtyThumbKeys.clear();
    _highlightActivePage(true);
  } else {
    _highlightActivePage(true);
  }

  if (!silent) {
    updateSettings(
      { pagesSidebar: { ...getSettings().pagesSidebar, open: true } },
      { persist: true }
    );
  }
}

export function closePagesSidebar({ silent = false } = {}) {
  const sidebar = document.getElementById('pagesSidebar');
  if (!sidebar || !_isOpen) {
    if (!silent) {
      updateSettings(
        { pagesSidebar: { ...getSettings().pagesSidebar, open: false } },
        { persist: true }
      );
    }
    return;
  }

  _clearThumbnailsDOM();
  _thumbsNeedFullRebuild = true;
  _thumbsNeedFullRedraw = false;
  _dirtyThumbKeys.clear();
  sidebar.classList.add('hidden');
  document.body.classList.remove('pages-sidebar-open');
  _isOpen = false;
  _updateTabTitle();
  invalidateClampCache();
  window.dispatchEvent(new CustomEvent('inknote:pages-sidebar-changed', {
    detail: { open: false, position: sidebar.dataset.position || 'left' }
  }));

  if (!silent) {
    updateSettings(
      { pagesSidebar: { ...getSettings().pagesSidebar, open: false } },
      { persist: true }
    );
  }
}

// ============================================================
// POSIZIONE + ALTEZZA + TITOLO LINGUETTA
// ============================================================

function _applyPosition(position, { notifyResize = true } = {}) {
  const sidebar = document.getElementById('pagesSidebar');
  if (!sidebar) return;
  const pos = position === 'right' ? 'right' : 'left';
  sidebar.dataset.position = pos;

  document.body.classList.toggle('pages-sidebar-left',  pos === 'left');
  document.body.classList.toggle('pages-sidebar-right', pos === 'right');

  if (notifyResize) invalidateClampCache();
  window.dispatchEvent(new CustomEvent('inknote:pages-sidebar-changed', {
    detail: { open: _isOpen, position: pos }
  }));
}

function _updateTabTitle() {
  const tab = document.getElementById('pagesSidebarTab');
  if (!tab) return;
  const label = _isOpen ? 'Nascondi pagine' : 'Mostra pagine';
  tab.title = label;
  tab.setAttribute('aria-label', label);
}

function _syncSidebarTop() {
  const header = document.getElementById('mainHeader');
  const topBar = document.getElementById('editorTopBar') || header;
  const sidebar = document.getElementById('pagesSidebar');
  if (!topBar || !sidebar) return;

  const isCompactMode = document.body.classList.contains('compact-mode');
  const sidebarPosition = sidebar.dataset.position === 'right' ? 'right' : 'left';
  const sidebarWidth = sidebar.getBoundingClientRect().width ||
    parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pages-sidebar-width')) ||
    180;

  // Il dock contestuale è un menu fluttuante sopra la sidebar (z-index superiore):
  // non deve mai spostare verso il basso il pannello laterale delle pagine.
  const nextTop = resolveSidebarViewportTop({
    headerRect: topBar.getBoundingClientRect(),
    dockRect: null,
    dockVisible: false,
    isCompactMode,
    sidebarPosition,
    sidebarWidth,
    viewportWidth: window.innerWidth || document.documentElement.clientWidth || 1024,
    dockGap: 0,
    lastTop: _lastHeaderTopPx
  });
  if (nextTop === null) return;
  _lastHeaderTopPx = nextTop;
  document.documentElement.style.setProperty(
    '--pages-sidebar-header-height', `${nextTop}px`
  );
}

function _scheduleSyncSidebarTop() {
  if (_syncTopRaf !== null) return;
  _syncTopRaf = requestAnimationFrame(() => {
    _syncTopRaf = null;
    _syncSidebarTop();
  });
}

function _observeHeaderHeight() {
  const header = document.getElementById('mainHeader');
  const topBar = document.getElementById('editorTopBar');
  const secondaryToolbar = document.getElementById('secondaryToolbar');
  if (!header && !topBar) return;
  if (typeof ResizeObserver !== 'undefined' && !_headerResizeObserver) {
    _headerResizeObserver = new ResizeObserver(() => {
      _scheduleSyncSidebarTop();
    });
    if (topBar) _headerResizeObserver.observe(topBar);
    if (header) _headerResizeObserver.observe(header);
    if (secondaryToolbar) _headerResizeObserver.observe(secondaryToolbar);
  }
  if (typeof MutationObserver !== 'undefined' && !_dockMutationObserver) {
    _dockMutationObserver = new MutationObserver(() => {
      _scheduleSyncSidebarTop();
    });
    _dockMutationObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class']
    });
    if (secondaryToolbar) {
      _dockMutationObserver.observe(secondaryToolbar, {
        attributes: true,
        attributeFilter: ['class']
      });
    }
  }
  (topBar || header)?.addEventListener('transitionend', (e) => {
    if (e.target !== (topBar || header)) return;
    _scheduleSyncSidebarTop();
  });
  secondaryToolbar?.addEventListener('transitionend', (e) => {
    if (e.target !== secondaryToolbar) return;
    _scheduleSyncSidebarTop();
  });
}

// ============================================================
// BIND UI + SWIPE DA BORDO / LINGUETTA + SCROLL CON PENNA (STYLUS)
// ============================================================

function _setupEdgeSwipe() {
  let swipe = null;

  const clearSwipe = () => {
    swipe = null;
  };

  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    // Non interferire se libreria aperta o se si sta riordinando una miniatura
    const libView = document.getElementById('libraryView');
    if (libView && !libView.classList.contains('hidden')) return;
    if (e.target?.closest?.('.page-thumb-drag-handle')) return;

    const sidebar = document.getElementById('pagesSidebar');
    const tab = document.getElementById('pagesSidebarTab');
    if (!sidebar || !tab) return;

    const startedOnTab = Boolean(e.target?.closest?.('#pagesSidebarTab'));
    const startedInSidebar = Boolean(e.target?.closest?.('#pagesSidebar'));
    if (!startedOnTab && !startedInSidebar && shouldBlockEdgeTouchForPalm(e)) {
      swipe = null;
      return;
    }

    const sidebarPosition = sidebar.dataset.position === 'right' ? 'right' : 'left';
    const tabRect = tab.getBoundingClientRect();

    const evalRes = evaluateSidebarSwipeStart({
      clientX: e.clientX,
      clientY: e.clientY,
      viewportWidth: window.innerWidth || document.documentElement.clientWidth || 1024,
      sidebarPosition,
      sidebarOpen: _isOpen,
      pointerType: e.pointerType || 'touch',
      tabRect,
      startedOnTab,
      startedInSidebar
    });

    if (!evalRes.accept) {
      swipe = null;
      return;
    }

    swipe = {
      pointerId: e.pointerId,
      mode: evalRes.mode,
      sidebarPosition,
      startX: e.clientX,
      startY: e.clientY,
      startedOnTab
    };
  }, { capture: true, passive: true });

  window.addEventListener('pointermove', (e) => {
    if (!swipe) return;
    if (e.pointerId !== swipe.pointerId || (!swipe.startedOnTab && shouldBlockEdgeTouchForPalm(e))) {
      // Secondo dito (es. pinch) o arrivo penna/palmo → annulla subito lo swipe sidebar
      clearSwipe();
      return;
    }

    const dx = e.clientX - swipe.startX;
    const dy = e.clientY - swipe.startY;
    const decision = resolveSidebarSwipeDecision({
      mode: swipe.mode,
      dx,
      dy,
      sidebarPosition: swipe.sidebarPosition
    });

    if (!decision) {
      // Se l'utente sta chiaramente scorrendo in verticale, abbandona lo swipe
      if (Math.abs(dy) > 22 && Math.abs(dy) > Math.abs(dx) * 1.4) {
        clearSwipe();
      }
      return;
    }

    const wasOnTab = swipe.startedOnTab;
    clearSwipe();
    if (wasOnTab) _suppressTabClickUntil = performance.now() + 300;
    _suppressClickUntil = performance.now() + 260;

    if (decision === 'open') {
      openPagesSidebar();
    } else {
      closePagesSidebar();
    }

    window.dispatchEvent(new CustomEvent('inknote:sidebar-swipe-committed', {
      detail: { action: decision }
    }));
  }, { capture: true, passive: true });

  window.addEventListener('pointerup', (e) => {
    if (swipe && e.pointerId === swipe.pointerId) clearSwipe();
  }, { capture: true, passive: true });

  window.addEventListener('pointercancel', (e) => {
    if (swipe && e.pointerId === swipe.pointerId) clearSwipe();
  }, { capture: true, passive: true });
}

function _bindUI() {
  document.getElementById('pagesSidebarTab')
    ?.addEventListener('click', (e) => {
      if (performance.now() < _suppressTabClickUntil) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      togglePagesSidebar();
    });

  document.getElementById('pagesSidebarCloseBtn')
    ?.addEventListener('click', () => closePagesSidebar());

  document.getElementById('pagesSidebarAddBtn')
    ?.addEventListener('click', () => {
      addNewPage();
      setTimeout(() => _highlightActivePage(true), 120);
    });

  _setupThumbDelegation();
  _setupPenScroll();
  _setupEdgeSwipe();
}

function _resolveThumbIndex(thumb) {
  if (!thumb) return -1;
  const pageId = thumb.dataset.pageId;
  if (pageId) {
    const byId = state.pages.findIndex(p => p.pageId === pageId);
    if (byId !== -1) return byId;
  }
  const idx = parseInt(thumb.dataset.index, 10);
  return Number.isFinite(idx) ? idx : -1;
}

function _setupThumbDelegation() {
  const list = document.getElementById('pagesThumbnailsList');
  if (!list) return;

  list.addEventListener('click', async (e) => {
    if (performance.now() < _suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    if (e.target.closest('.page-thumb-drag-handle')) return;

    const delBtn = e.target.closest('.page-thumb-delete');
    const thumb = (delBtn || e.target).closest('.page-thumb');
    const idx = _resolveThumbIndex(thumb);
    if (idx < 0) return;

    if (delBtn) {
      e.stopPropagation();
      if (state.pages.length <= 1) {
        showToast('Non puoi eliminare l\'unica pagina', '⚠️');
        return;
      }

      const confirmed = await showConfirmDialog({
        title: `Eliminare la pagina ${idx + 1}?`,
        message: 'L\'operazione non è reversibile.',
        confirmText: 'Elimina',
        danger: true
      });
      if (!confirmed) return;

      const currentIdx = _resolveThumbIndex(thumb);
      if (currentIdx < 0 || state.pages.length <= 1) return;

      deletePage(currentIdx);
      return;
    }

    scrollToPage(idx);
  });
}

function _setupPenScroll() {
  const list = document.getElementById('pagesThumbnailsList');
  if (!list) return;

  let penState = null;
  let inertiaRaf = null;
  let inertiaVy = 0;
  let inertiaLastTime = 0;

  const stopInertia = () => {
    if (inertiaRaf !== null) {
      cancelAnimationFrame(inertiaRaf);
      inertiaRaf = null;
    }
    inertiaVy = 0;
  };

  const stepInertia = (now) => {
    inertiaRaf = null;
    if (!inertiaLastTime) inertiaLastTime = now;
    const dt = Math.min(now - inertiaLastTime, 32);
    inertiaLastTime = now;

    const prevTop = list.scrollTop;
    list.scrollTop = prevTop + inertiaVy * dt;
    inertiaVy *= Math.pow(0.995, dt);

    if (Math.abs(inertiaVy) < 0.03 || list.scrollTop === prevTop) {
      stopInertia();
      return;
    }
    inertiaRaf = requestAnimationFrame(stepInertia);
  };

  list.addEventListener('pointerdown', (e) => {
    stopInertia();
    if (e.pointerType !== 'pen') return;
    if (e.target.closest('.page-thumb-drag-handle, .page-thumb-delete')) return;

    penState = {
      id: e.pointerId,
      startY: e.clientY,
      startScrollTop: list.scrollTop,
      lastY: e.clientY,
      lastTime: performance.now(),
      vy: 0,
      dragging: false
    };
  }, { passive: true });

  list.addEventListener('pointermove', (e) => {
    if (!penState || e.pointerId !== penState.id) return;

    const dy = e.clientY - penState.startY;
    if (!penState.dragging) {
      if (Math.abs(dy) < PEN_SCROLL_THRESHOLD_PX) return;
      penState.dragging = true;
      try { list.setPointerCapture(e.pointerId); } catch {}
    }

    const now = performance.now();
    const dt = now - penState.lastTime;
    if (dt > 0) {
      const instVy = -(e.clientY - penState.lastY) / dt;
      penState.vy = penState.vy * 0.5 + instVy * 0.5;
    }
    penState.lastY = e.clientY;
    penState.lastTime = now;

    list.scrollTop = penState.startScrollTop - dy;
    e.preventDefault();
  }, { passive: false });

  const endPen = (e) => {
    if (!penState || e.pointerId !== penState.id) return;
    const wasDragging = penState.dragging;
    const vy = penState.vy;
    const stale = performance.now() - penState.lastTime > 90;
    try {
      if (list.hasPointerCapture && list.hasPointerCapture(e.pointerId)) {
        list.releasePointerCapture(e.pointerId);
      }
    } catch {}
    penState = null;

    if (wasDragging) {
      _suppressClickUntil = performance.now() + 180;
      if (!stale && Math.abs(vy) > 0.12) {
        inertiaVy = vy;
        inertiaLastTime = 0;
        inertiaRaf = requestAnimationFrame(stepInertia);
      }
    }
  };

  list.addEventListener('pointerup', endPen);
  list.addEventListener('pointercancel', endPen);
  list.addEventListener('wheel', stopInertia, { passive: true });
}

// ============================================================
// SORTABLE (hcg-sortable) — riordino con maniglia
// ============================================================

function _setupSortable() {
  const list = document.getElementById('pagesThumbnailsList');
  if (!list) return;

  if (_sortableInstance) {
    try { _sortableInstance.destroy(); } catch {}
    _sortableInstance = null;
  }

  _sortableInstance = new HcgSortable(list, {
    axis: 'y',
    animation: 180,
    handle: '.page-thumb-drag-handle',
    cursor: false,
    dragThreshold: 3,
    scroll: true,
    onUpdate(detail) {
      if (detail.oldIndex === detail.newIndex) return;
      movePage(detail.oldIndex, detail.newIndex);
    },
  });
}

// ============================================================
// RENDER THUMBNAILS (cache condivisa + IDB WebP + Worker batch)
// ============================================================

const _retries = new Map();

function _clearRetry(canvas) {
  const entry = _retries.get(canvas);
  if (entry) clearTimeout(entry.timer);
  _retries.delete(canvas);
}

function _retryThumb({ pageKey, canvas }, token) {
  if (!_isOpen || _thumbCanvases.get(pageKey) !== canvas) return;
  const previous = _retries.get(canvas);
  if (previous?.timer) return;
  const count = previous?.count || 0;
  if (count >= 3) {
    activeInkTiming()?.recordSurface('thumbnailFailed');
    _clearRetry(canvas);
    return;
  }
  activeInkTiming()?.recordSurface('thumbnailRetry');
  const entry = { count: count + 1 };
  entry.timer = setTimeout(() => {
    entry.timer = null;
    if (_isOpen && token === _drawBatchToken && _thumbCanvases.get(pageKey) === canvas) {
      _updateThumbnail(pageKey);
    } else _clearRetry(canvas);
  }, [250, 750, 1500][count]);
  _retries.set(canvas, entry);
}

function _blitThumbSurface(source, canvas) {
  if (!source?.width || !source.height || !canvas?.isConnected) return false;
  const ctx = canvas.getContext('2d');
  if (!ctx || ctx.isContextLost?.()) return false;
  ctx.save();
  try {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    return true;
  } catch {
    return false;
  } finally {
    ctx.restore();
  }
}

function _buildPageThumbSpec(pageData, canvas) {
  const nb = getCurrentNotebook();
  const notebookId = nb?.id || '';
  const pageId = pageData?.pageId || `idx_${pageData?.index ?? 0}`;
  const isDarkMode = !!state.isDarkMode;
  const pattern = state.bgPattern || 'ruled';
  const paperColor = state.paperColor || null;
  const patternColor = state.patternColor || null;
  const showMargins = state.showMargins !== false;
  const patternSpacing = state.patternSpacing || 'normal';
  const pageOrientation = state.pageOrientation === 'landscape' ? 'landscape' : 'portrait';
  const thumbW = pageOrientation === 'landscape' ? THUMB_H : THUMB_W;
  const thumbH = pageOrientation === 'landscape' ? THUMB_W : THUMB_H;

  if (canvas && (canvas.width !== thumbW || canvas.height !== thumbH)) {
    canvas.width = thumbW;
    canvas.height = thumbH;
  }

  const key = buildPageThumbnailKey({
    notebookId,
    pageId,
    isDarkMode,
    pattern,
    paperColor,
    patternColor,
    showMargins,
    patternSpacing,
    pageOrientation
  });

  return {
    key,
    notebookId,
    pageId: pageData?.pageId || null,
    stamp: String(nb?.lastEditAt || nb?.updatedAt || ''),
    nb: {
      id: notebookId,
      pattern,
      toolbarSettings: { paperColor, patternColor, showMargins, patternSpacing, pageOrientation }
    },
    pageData,
    isDarkMode,
    canvas,
    width: thumbW,
    height: thumbH
  };
}

function _cancelDrawBatch() {
  _drawBatchToken++;
  for (const canvas of _retries.keys()) _clearRetry(canvas);
  if (_drawBatchRaf !== null) cancelAnimationFrame(_drawBatchRaf);
  if (_drawDefer !== null) clearTimeout(_drawDefer);
  _drawBatchRaf = _drawDefer = null;
  _drawInFlight = false;
  _drawQueue.clear();
}

function _scheduleBatch() {
  if (!_isOpen || !_drawQueue.size || _drawInFlight || _drawBatchRaf !== null || _drawDefer !== null) return;
  if (state.isDrawing || state.currentStroke || deferBackgroundGraphics()) {
    _drawDefer = setTimeout(() => {
      _drawDefer = null;
      _scheduleBatch();
    }, DEFAULT_THUMBNAIL_DRAW_DEFER_MS);
    return;
  }
  _drawBatchRaf = requestAnimationFrame(_drawNextBatch);
}

async function _drawNextBatch() {
  _drawBatchRaf = null;
  if (state.isDrawing || state.currentStroke || deferBackgroundGraphics()) return _scheduleBatch();
  const token = _drawBatchToken;
  const isCurrent = () => _isOpen && token === _drawBatchToken;
  const canWork = () => isCurrent() && !state.isDrawing && !state.currentStroke && !deferBackgroundGraphics();
  const batch = [];
  for (const key of _drawQueue) {
    _drawQueue.delete(key);
    const canvas = _thumbCanvases.get(key);
    const index = Number(canvas?.closest('.page-thumb')?.dataset.index);
    const page = state.pages[index];
    if (canvas && page && (page.pageId ?? index) === key) {
      batch.push({ ..._buildPageThumbSpec(page, canvas), pageKey: key });
    }
    if (batch.length === THUMB_BATCH_SIZE) break;
  }
  if (!batch.length) return;

  _drawInFlight = true;
  const mounted = spec => _thumbCanvases.get(spec.pageKey) === spec.canvas;
  const consume = (specs, hits) => {
    const missing = [];
    for (const spec of specs) {
      if (!mounted(spec)) continue;
      const surface = hits.get(spec.key);
      if (!canWork()) _drawQueue.add(spec.pageKey);
      else if (_blitThumbSurface(surface, spec.canvas)) _clearRetry(spec.canvas);
      else missing.push(spec);
    }
    return missing;
  };
  try {
    // Skip a failed cached surface when retrying, then regenerate at idle.
    const lookups = batch.filter(s => !_retries.has(s.canvas));
    const hits = await resolvePersistedThumbnailsBatch(lookups, { isCurrent: canWork });
    if (!isCurrent()) return;
    const missing = consume(batch, hits);
    if (!missing.length) return;
    const rendered = await renderAndPersistThumbnailBatch(missing, {
      persist: missing.every(s => s.notebookId && s.pageId),
      forceMainThread: missing.some(s => _retries.get(s.canvas)?.count >= 2),
      isCurrent: canWork
    });
    if (isCurrent()) for (const spec of consume(missing, rendered)) _retryThumb(spec, token);
  } catch (error) {
    if (isCurrent()) {
      console.warn('[sidebar] Preview unavailable', error);
      for (const spec of batch) _retryThumb(spec, token);
    }
  } finally {
    if (isCurrent()) {
      _drawInFlight = false;
      _scheduleBatch();
    }
  }
}

// Keep the sortable rows and their dimensions stable. Allocate canvases
// only for rows in or just outside the scroll viewport.
function _setThumbVisible(row, visible) {
  const key = row.dataset.pageId || Number(row.dataset.index);
  let canvas = _thumbCanvases.get(key);
  if (!visible) {
    if (!canvas) return;
    _drawQueue.delete(key);
    _clearRetry(canvas);
    _thumbCanvases.delete(key);
    canvas.width = canvas.height = 0;
    canvas.remove();
  } else if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.className = 'page-thumb-canvas';
    canvas.addEventListener('contextlost', () => activeInkTiming()?.recordSurface('thumbnailLost'));
    canvas.addEventListener('contextrestored', () => {
      if (_thumbCanvases.get(key) !== canvas) return;
      activeInkTiming()?.recordSurface('thumbnailRestored');
      _clearRetry(canvas);
      _updateThumbnail(key);
    });
    row.querySelector('.page-thumb-preview').appendChild(canvas);
    _thumbCanvases.set(key, canvas);
    _updateThumbnail(key);
  }
}

function _observeThumbs(list) {
  if (typeof IntersectionObserver !== 'undefined') {
    const observer = new IntersectionObserver(entries => {
      if (!_isOpen) return;
      for (const entry of entries) {
        if (entry.target.parentElement === list) _setThumbVisible(entry.target, entry.isIntersecting);
      }
    }, { root: list, rootMargin: THUMB_MARGIN_PX + 'px 0px' });
    for (const row of list.children) observer.observe(row);
    return () => observer.disconnect();
  }

  const update = () => {
    const { top, bottom } = list.getBoundingClientRect();
    for (const row of list.children) {
      const rect = row.getBoundingClientRect();
      _setThumbVisible(row, rect.bottom >= top - THUMB_MARGIN_PX && rect.top <= bottom + THUMB_MARGIN_PX);
    }
  };
  update();
  list.addEventListener('scroll', update, { passive: true });
  window.addEventListener('resize', update);
  return () => {
    list.removeEventListener('scroll', update);
    window.removeEventListener('resize', update);
  };
}

function _clearThumbnailsDOM() {
  _stopObservingThumbs?.();
  _stopObservingThumbs = null;
  if (_redrawAllRaf !== null) cancelAnimationFrame(_redrawAllRaf);
  _redrawAllRaf = null;
  _cancelDrawBatch();
  _contentRefreshScheduler.cancelAll();
  if (_sortableInstance) {
    try { _sortableInstance.destroy(); } catch {}
    _sortableInstance = null;
  }
  for (const canvas of _thumbCanvases.values()) {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
  _thumbCanvases.clear();
  const list = document.getElementById('pagesThumbnailsList');
  if (list) list.innerHTML = '';
}

export function refreshThumbnails() {
  const list = document.getElementById('pagesThumbnailsList');
  if (!list) return;

  _clearThumbnailsDOM();
  _thumbsNeedFullRebuild = false;
  _thumbsNeedFullRedraw = false;
  _dirtyThumbKeys.clear();

  const frag = document.createDocumentFragment();
  state.pages.forEach((page, i) => {
    const thumb = _buildThumbElement(page, i);
    frag.appendChild(thumb);
  });
  list.appendChild(frag);

  _setupSortable();
  _highlightActivePage(true);
  _stopObservingThumbs = _observeThumbs(list);
}

function _syncThumbsAfterReorder() {
  const list = document.getElementById('pagesThumbnailsList');
  if (!list) return;

  const thumbs = [...list.querySelectorAll('.page-thumb')];
  let outOfSync = thumbs.length !== state.pages.length;

  _thumbCanvases.clear();
  thumbs.forEach((el, i) => {
    el.dataset.index = String(i);
    const num = el.querySelector('.page-thumb-number');
    if (num) num.textContent = String(i + 1);

    const pageId = el.dataset.pageId;
    const expectedId = state.pages[i]?.pageId;
    if (expectedId && pageId !== expectedId) {
      outOfSync = true;
    }

    const canvas = el.querySelector('.page-thumb-canvas');
    if (canvas) _thumbCanvases.set(pageId || i, canvas);
  });

  if (outOfSync) {
    requestAnimationFrame(() => {
      if (_isOpen) refreshThumbnails();
    });
    return;
  }

  _highlightActivePage(true);
}

function _buildThumbElement(pageData, index) {
  const div = document.createElement('div');
  div.className = 'page-thumb';
  div.dataset.index = String(index);
  if (pageData && pageData.pageId) {
    div.dataset.pageId = pageData.pageId;
  }

  const handle = document.createElement('div');
  handle.className = 'page-thumb-drag-handle';
  handle.title = 'Trascina per riordinare';
  handle.innerHTML = `
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="9" cy="6" r="1.4"/><circle cx="15" cy="6" r="1.4"/>
      <circle cx="9" cy="12" r="1.4"/><circle cx="15" cy="12" r="1.4"/>
      <circle cx="9" cy="18" r="1.4"/><circle cx="15" cy="18" r="1.4"/>
    </svg>`;
  div.appendChild(handle);

  const preview = document.createElement('div');
  preview.className = 'page-thumb-preview';

  const footer = document.createElement('div');
  footer.className = 'page-thumb-footer';
  const num = document.createElement('span');
  num.className = 'page-thumb-number';
  num.textContent = String(index + 1);
  footer.appendChild(num);

  const del = document.createElement('button');
  del.className = 'page-thumb-delete';
  del.title = 'Elimina pagina';
  del.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
         stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
      <line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>
    </svg>`;

  div.appendChild(preview);
  div.appendChild(footer);
  div.appendChild(del);
  return div;
}

function _updateThumbnail(pageKey) {
  const key = typeof pageKey === 'number' ? (state.pages[pageKey]?.pageId ?? pageKey) : pageKey;
  if (!_thumbCanvases.has(key)) return;
  _drawQueue.add(key);
  _scheduleBatch();
}

function _scheduleRedrawAllThumbs() {
  if (_redrawAllRaf !== null) return;
  _redrawAllRaf = requestAnimationFrame(() => {
    _redrawAllRaf = null;
    if (_isOpen) _redrawAllThumbCanvases();
  });
}

function _redrawAllThumbCanvases() {
  _thumbsNeedFullRedraw = false;
  _dirtyThumbKeys.clear();
  _cancelDrawBatch();
  for (const key of _thumbCanvases.keys()) _updateThumbnail(key);
}

// ============================================================
// HIGHLIGHT + SCROLL TO ACTIVE
// ============================================================

function _highlightActivePage(scrollIntoView) {
  const list = document.getElementById('pagesThumbnailsList');
  if (!list) return;
  const activeIndex = state.activePageIndex;
  const activePageId = state.pages[activeIndex]?.pageId;

  let activeEl = null;
  list.querySelectorAll('.page-thumb').forEach((el) => {
    const isMatch = activePageId
      ? el.dataset.pageId === activePageId
      : parseInt(el.dataset.index, 10) === activeIndex;
    el.classList.toggle('active', isMatch);
    if (isMatch) activeEl = el;
  });

  if (scrollIntoView && activeEl) {
    activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}