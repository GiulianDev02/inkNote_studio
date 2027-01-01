// ============================================================
// EDITOR: apri/chiudi quaderno + aggiornamento formato + orchestrazione
// ============================================================

import { state, viewport } from '../../shared/core/state.js';
import { emit, on } from '../../shared/core/events.js';
import { PAGE_WIDTH, isPaperDark, getEffectiveColor } from '../render/canvas-helpers.js';
import { showToast } from '../../shared/ui-components/toast.js';
import { showCompatibilityDialog } from '../../shared/ui-components/compatibility-dialog.js';
import {
  loadNotebookWithPages, saveNotebookToDB
} from '../../shared/persistence/db.js';
import { setCurrentNotebook, getCurrentNotebook } from '../../shared/persistence/session.js';
import { scheduleSave, hasPendingSave, cancelPendingSave, flushAutoSave } from '../../shared/persistence/autosave.js';
import {
  DEFAULT_NOTEBOOK_TITLE,
  normalizeNotebookTitle
} from '../../shared/persistence/notebook-title.js';
import { exportRecoveryCopy } from '../../shared/persistence/backup/fileManager.js';
import { saveBeforeLeave } from './save-before-leave.js';
import { createOpenGuard } from './open-guard.js';
import {
  countPageWorkUnits,
  shouldYieldPageBatch,
  formatNotebookOpeningTitle
} from './open-loader-plan.js';
import { packStrokes, unpackStrokes } from '../../shared/persistence/serialization.js';
import { repairLoadedNotebook } from '../../shared/persistence/notebook-repair.js';
import { showProgressDialog } from '../../shared/ui-components/progress-dialog.js';
import {
  createNewPageDOM,
  updateActivePageFromViewport, installViewportResizeObserver,
  centerViewport, cancelPendingPageTimers,
  getViewportDockClearance,
  syncPageOrientationDOM
} from './pages.js';
import { invalidateStrokeRect } from '../tools/pointer-utils.js';
import { viewportCompositor } from './viewport-compositor.js';
import { invalidatePageLayoutCache } from './page-layout-geometry.js';
import { clearTileCache, trimTileCacheToPage } from '../render/tiles/tile-cache.js';
import { clearPageOverviewCache, trimPageOverviewCacheToPage } from '../render/tiles/page-overview-cache.js';
import { releaseHighlighterLayerSurface } from '../render/highlighter-layer.js';
import { releaseStrokeScratchSurface } from '../render/ink-ribbon.js';
import { releasePencilGrainCaches, prewarmPencilGrainCache } from '../render/pencil-grain.js';
import { disposeViewportLiveCanvas, prewarmViewportLiveCanvas } from '../render/canvas-overlay.js';
import { disposeSharedPredictionCanvas, prewarmPredictionCanvas } from '../render/prediction.js';
import { getInkPipelineConfig } from '../tools/filters/pipeline-config.js';
import {
  getDeviceProfile,
  getPenCapabilities,
  getStartupDevicePerfTier
} from '../platform/profiles/index.js';
import { isDelegatedInkReady } from '../render/delegated-ink.js';
import { releaseRenderWorkerMemory, releaseRenderWorkerScratch } from '../render/render-worker-client.js';
import { releasePostSmoothingScratch } from '../tools/filters/post-smoothing.js';
import { releaseDiagonalWobbleScratch } from '../tools/filters/diagonal-wobble-filter.js';
import {
  setThumbnailMemoryCacheLimit,
  EDITOR_THUMBNAIL_MEMORY_CACHE_LIMIT,
  LIBRARY_THUMBNAIL_MEMORY_CACHE_LIMIT
} from '../../shared/persistence/thumbnail-service.js';
import {
  refreshPageCounter, setDockDrawingHidden,
  applyBgPatternToUI, applySnapTogglesToUI, applyEraserLevelToUI,
  closeAllEditorMenus, syncLazyStringToggleState
} from '../toolbar/toolbar.js';
import { resetHistory, flushHistory } from '../history/history.js';
import {
  setViewportChangeHandler, applyTransform, clampViewport, invalidateClampCache
} from '../viewport/transform.js';
import {
  clearSelection,
  hasLassoSelection,
  isPinnedPasteMode,
  updateSelectionMenuPosition,
  hidePasteContextMenu
} from '../tools/selection/lazo.js';
import { finalizePendingShape } from '../tools/shapes/shapes.js';
import {
  commitActiveTextBox, resetTextToolState, updateTextSelectionMenuPosition
} from '../tools/text.js';
import { abortCurrentDrawing } from '../tools/dispatcher.js';
import {
  initToolbarSettings, resetToolbarSettings,
  getToolbarSettings, getActiveToolConfig, getToolbarSettingsForSave
} from '../toolbar/toolbar-settings.js';
import {
  pushEditorBackState,
  popEditorBackStateIfActive
} from '../../shared/core/back-navigation.js';

const _openGuard = createOpenGuard();
let _returningPromise = null;
let _activeOpenDialog = null;
let _firstStrokePrewarmTimer = null;

function _cancelFirstStrokePrewarm() {
  if (_firstStrokePrewarmTimer !== null) {
    clearTimeout(_firstStrokePrewarmTimer);
    _firstStrokePrewarmTimer = null;
  }
}

function _scheduleFirstStrokePrewarm(targetPage, openToken) {
  _cancelFirstStrokePrewarm();
  if (typeof window === 'undefined' || typeof document === 'undefined' || document.hidden) return;
  _firstStrokePrewarmTimer = setTimeout(() => {
    _firstStrokePrewarmTimer = null;
    if (!_openGuard.isCurrent(openToken) || !getCurrentNotebook() || state.isDrawing) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    prewarmViewportLiveCanvas();
    const activePage = targetPage && targetPage.wrapper?.isConnected
      ? targetPage
      : state.pages[state.activePageIndex];
    const pipeCfg = getInkPipelineConfig();
    if (activePage && activePage.wrapper && pipeCfg.enablePrediction) {
      const delegatedActive = state.settings?.delegatedInk === true && isDelegatedInkReady(activePage.wrapper);
      if (!delegatedActive) {
        prewarmPredictionCanvas(activePage, {
          profile: getDeviceProfile(state.platform?.family),
          caps: getPenCapabilities()
        });
      }
    }
    if (state.activeTool === 'pencil') {
      const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
      prewarmPencilGrainCache(getEffectiveColor(state.currentColor, inkDark));
    }
  }, 16);
}

function _yieldToUI() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

function _yieldToPaint() {
  if (typeof document !== 'undefined' && document.hidden) {
    return _yieldToUI();
  }
  return new Promise(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const fallback = setTimeout(finish, 50);
    requestAnimationFrame(() => {
      setTimeout(() => {
        clearTimeout(fallback);
        finish();
      }, 0);
    });
  });
}

function _ensureOpenDialog(title) {
  if (!_activeOpenDialog) {
    _activeOpenDialog = showProgressDialog(title);
  } else {
    _activeOpenDialog.setTitle(title);
  }
  return _activeOpenDialog;
}

function _closeOpenDialog() {
  if (_activeOpenDialog) {
    _activeOpenDialog.close();
    _activeOpenDialog = null;
  }
}

let _menuPosRaf = null;
function _scheduleSelectionMenuReposition() {
  if (_menuPosRaf !== null) return;
  _menuPosRaf = requestAnimationFrame(() => {
    _menuPosRaf = null;
    if (hasLassoSelection() || isPinnedPasteMode()) updateSelectionMenuPosition();
    if (state.selectedTextBoxId && !state.editingTextBoxId) updateTextSelectionMenuPosition();
  });
}

export function initEditorHandlers() {
  setViewportChangeHandler(() => {
    if (!viewport.isPinching) {
      updateActivePageFromViewport();
    }
    if (hasLassoSelection() || isPinnedPasteMode() || (state.selectedTextBoxId && !state.editingTextBoxId)) {
      _scheduleSelectionMenuReposition();
    }
  });
  window.addEventListener('resize', () => {
    invalidateStrokeRect();
    updateActivePageFromViewport();
  });
  on('toolbar:menu-changed', () => {
    invalidateStrokeRect();
    if (hasLassoSelection() || isPinnedPasteMode() || (state.selectedTextBoxId && !state.editingTextBoxId)) {
      _scheduleSelectionMenuReposition();
    }
  });
  window.addEventListener('inknote:pages-sidebar-changed', invalidateStrokeRect);
  if (window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
    window.visualViewport.addEventListener('resize', invalidateStrokeRect);
  }
  installViewportResizeObserver();
}

function _resetEditorWorkspace({ keepNotebook = false } = {}) {
  _cancelFirstStrokePrewarm();
  closeAllEditorMenus();
  hidePasteContextMenu();
  cancelPendingPageTimers();
  abortCurrentDrawing();
  clearSelection({ dismissPinnedPaste: true });
  viewportCompositor.reset();
  disposeViewportLiveCanvas();
  invalidateStrokeRect();
  invalidatePageLayoutCache();
  clearTileCache();
  clearPageOverviewCache();
  releaseHighlighterLayerSurface();
  releaseStrokeScratchSurface();
  releasePencilGrainCaches();
  disposeSharedPredictionCanvas();
  releasePostSmoothingScratch();
  releaseDiagonalWobbleScratch();
  releaseRenderWorkerMemory();
  const container = document.getElementById('canvasContainer');
  if (container) container.innerHTML = '';
  state.pages = [];
  state.pendingShape = null;
  state.currentStroke = null;
  state.currentPointerId = null;
  state.currentPageForPointer = null;
  state.isDrawing = false;
  resetTextToolState();
  if (!keepNotebook) {
    setCurrentNotebook(null);
  }
  setDockDrawingHidden(false, { immediate: true });
  resetToolbarSettings();
  resetHistory();
}

/**
 * Rilascia i buffer scratch GPU/RAM, il live canvas e le cache VRAM non essenziali
 * quando la scheda/app va in background, senza chiudere il quaderno aperto.
 */
export function releaseBackgroundMemory() {
  disposeViewportLiveCanvas();
  releaseHighlighterLayerSurface();
  releaseStrokeScratchSurface();
  releasePencilGrainCaches();
  disposeSharedPredictionCanvas();
  releasePostSmoothingScratch();
  releaseDiagonalWobbleScratch();
  releaseRenderWorkerScratch();

  const family = state.platform?.family || 'desktop';
  const perfTier = getStartupDevicePerfTier();
  const activePage = Array.isArray(state.pages) ? (state.pages[state.activePageIndex] || null) : null;
  if (family === 'ios') {
    clearTileCache();
    trimPageOverviewCacheToPage(activePage);
  } else if (family === 'android' || perfTier === 'low') {
    trimTileCacheToPage(activePage);
    trimPageOverviewCacheToPage(activePage);
  }
}

export function getActiveOrOpeningNotebookId() {
  return _openGuard.getActiveOrOpeningId(getCurrentNotebook()?.id ?? null);
}

export function isEditorActive() {
  if (getCurrentNotebook() !== null || _openGuard.getState().isOpening) return true;
  const lib = document.getElementById('libraryView');
  return !!(lib && lib.classList.contains('hidden'));
}

let _leavingEditor = null;

function _saveForNavigation(notebook) {
  if (!_leavingEditor) {
    _leavingEditor = saveBeforeLeave(notebook, { backup: exportRecoveryCopy })
      .finally(() => { _leavingEditor = null; });
  }
  return _leavingEditor;
}

export async function openNotebook(id) {
  if (_returningPromise && !(await _returningPromise)) return false;
  const myToken = _openGuard.beginOpen(id);
  const prevNb = getCurrentNotebook();
  if (prevNb) {
    _prepareEditorForSave(true);
    // A clean notebook can be reloaded after cloud sync without writing it back.
    if (hasPendingSave() && !(await _saveForNavigation(prevNb))) {
      _openGuard.finishOpen(myToken);
      return false;
    }
    if (!_openGuard.isCurrent(myToken) || getCurrentNotebook() !== prevNb) return false;
    _resetEditorWorkspace();
  } else {
    cancelPendingSave();
  }

  pushEditorBackState(id);
  setThumbnailMemoryCacheLimit(EDITOR_THUMBNAIL_MEMORY_CACHE_LIMIT);
  _closeOpenDialog();

  const openDlg = _ensureOpenDialog('Apertura quaderno...');
  openDlg.update({ done: 0, total: 0, label: 'Lettura quaderno dal database...' });

  let nb;
  try {
    nb = await loadNotebookWithPages(id);
  } catch (err) {
    if (!_openGuard.isCurrent(myToken)) return false;
    console.error('[editor] load failed:', err);
    if (!showCompatibilityDialog(err, { closeLabel: 'Torna alla libreria' })) {
      showToast('Errore nel caricamento del quaderno', '❌');
    }
  }

  // A stale load must not close a newer request's progress dialog.
  if (!_openGuard.isCurrent(myToken)) return false;
  if (!nb) {
    _openGuard.finishOpen(myToken);
    _closeOpenDialog();
    if (!getCurrentNotebook()) {
      setThumbnailMemoryCacheLimit(LIBRARY_THUMBNAIL_MEMORY_CACHE_LIMIT);
      popEditorBackStateIfActive();
      if (document.getElementById('libraryView')?.classList.contains('hidden')) {
        window.dispatchEvent(new CustomEvent('inknote:notebook-closed'));
        document.getElementById('libraryView').classList.remove('hidden');
        emit('library:refresh');
      }
    }
    return false;
  }

  let wasUpgraded = false;
  const unpackedByPageId = new Map();

  try {
    nb.title = normalizeNotebookTitle(nb.title, DEFAULT_NOTEBOOK_TITLE);
    openDlg.setTitle(formatNotebookOpeningTitle(nb.title));

    const needsUpgrade = !!nb._needsFormatUpgrade;
    const orderReconstructed = !!nb._orderReconstructed;
    const legacyPageIds = Array.isArray(nb._legacyPageIds) ? nb._legacyPageIds : [];
    const legacyIdSet = new Set(legacyPageIds);

    initToolbarSettings(nb.toolbarSettings || null);

    const repairSummary = repairLoadedNotebook(nb);
    let wasRepaired = false;

    if (needsUpgrade || repairSummary.repaired) {
      if (needsUpgrade) wasUpgraded = true;
      if (
        repairSummary.removedCorruptStrokes > 0 ||
        repairSummary.repairedStrokes > 0 ||
        repairSummary.repairedTextBoxes > 0
      ) {
        wasRepaired = true;
      }

      const dlg = _ensureOpenDialog(
        needsUpgrade ? 'Aggiornamento quaderno al nuovo formato...' : 'Riparazione quaderno in corso...'
      );
      const totalPages = nb.pages.length || 1;
      dlg.update({
        done: 0,
        total: totalPages,
        label: needsUpgrade ? 'Conversione pagine in corso...' : 'Verifica e pulizia pagine...'
      });
      await _yieldToUI();
      if (!_openGuard.isCurrent(myToken)) return;

      const pagesToPersistSet = new Set(repairSummary.repairedPageIds);
      for (let i = 0; i < nb.pages.length; i++) {
        if (!_openGuard.isCurrent(myToken)) return;
        const pageData = nb.pages[i];
        if (legacyIdSet.has(pageData.pageId) || pagesToPersistSet.has(pageData.pageId)) {
          const unpacked = unpackStrokes(pageData.strokes || []);
          pageData.strokes = packStrokes(unpacked);
          unpackedByPageId.set(pageData.pageId, unpacked);
          pagesToPersistSet.add(pageData.pageId);
        }
        dlg.update({
          done: i + 1,
          total: totalPages,
          label: needsUpgrade ? 'Conversione pagine al nuovo formato' : 'Riparazione pagine in corso'
        });
        if ((i & 3) === 3) await _yieldToUI();
      }

      if (!_openGuard.isCurrent(myToken)) return;

      if (needsUpgrade) {
        nb.pattern = nb.pattern || 'ruled';
        nb.lastEditAt = nb.lastEditAt || nb.updatedAt || nb.createdAt || new Date().toISOString();
        nb.toolbarSettings = getToolbarSettingsForSave();
      }

      dlg.update({
        done: totalPages,
        total: totalPages,
        label: needsUpgrade ? 'Salvataggio nel nuovo formato...' : 'Salvataggio dati riparati...'
      });
      await _yieldToUI();
      if (!_openGuard.isCurrent(myToken)) return;

      try {
        await saveNotebookToDB(nb, Array.from(pagesToPersistSet), {
          saveOrder: needsUpgrade || orderReconstructed || repairSummary.orderRepaired,
          replaceAllPages: orderReconstructed || repairSummary.orderRepaired,
          preserveLastEditAt: true,
          preserveUpdatedAt: true
        });
      } catch (saveErr) {
        console.warn('[editor] Salvataggio upgrade/riparazione fallito:', saveErr);
      }

      if (!_openGuard.isCurrent(myToken)) return;
      openDlg.setTitle(formatNotebookOpeningTitle(nb.title));
    }

    delete nb._needsFormatUpgrade;
    delete nb._orderReconstructed;
    delete nb._legacyPageIds;

    setCurrentNotebook(nb);
    const docTitleEl = document.getElementById('docTitle');
    if (docTitleEl) docTitleEl.value = nb.title;
    state.bgPattern = nb.pattern || 'ruled';
    state.utilityMode = null;
    syncPageOrientationDOM(state.pageOrientation);
    applyToolbarControlsToUI();

    viewportCompositor.reset();
    disposeViewportLiveCanvas();
    releasePencilGrainCaches();
    clearTileCache();
    clearPageOverviewCache();
    releaseRenderWorkerMemory();

    const container = document.getElementById('canvasContainer');
    container.innerHTML = '';
    state.pages = [];
    state.pendingShape = null;
    clearSelection({ dismissPinnedPaste: true });
    state.currentStroke = null;
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    state.isDrawing = false;
    resetTextToolState();

    if (nb.pages && nb.pages.length > 0) {
      const total = nb.pages.length;
      const frag = document.createDocumentFragment();
      let pendingWorkUnits = 0;
      for (let i = 0; i < total; i++) {
        if (!_openGuard.isCurrent(myToken)) return;
        const pageData = nb.pages[i];
        const preUnpacked = unpackedByPageId.get(pageData.pageId);
        const initialStrokes = preUnpacked || pageData.strokes || [];
        createNewPageDOM(
          pageData.pageIndex,
          initialStrokes,
          pageData.pageId,
          pageData.textBoxes || [],
          { parent: frag, alreadyUnpacked: !!preUnpacked, inkCad: pageData.inkCad }
        );

        pendingWorkUnits += countPageWorkUnits(pageData);
        if (_activeOpenDialog) {
          _activeOpenDialog.update({ done: i + 1, total, label: 'Preparazione pagine' });
        }
        if (shouldYieldPageBatch({ index: i, total, pendingWorkUnits })) {
          pendingWorkUnits = 0;
          await _yieldToUI();
        }
      }
      if (!_openGuard.isCurrent(myToken)) return;
      container.appendChild(frag);
    } else {
      createNewPageDOM(0, [], null, []);
    }

    if (!_openGuard.isCurrent(myToken)) return;

    const rawLastPage = (typeof nb.lastPageIndex === 'number' && Number.isFinite(nb.lastPageIndex))
      ? Math.floor(nb.lastPageIndex)
      : 0;
    const targetIndex = Math.min(rawLastPage, state.pages.length - 1);
    state.activePageIndex = Math.max(0, targetIndex);

    if (_activeOpenDialog) {
      _activeOpenDialog.update({
        done: 0,
        total: 1,
        label: 'Rendering iniziale...'
      });
    }

    document.getElementById('libraryView').classList.add('hidden');
    window.dispatchEvent(new CustomEvent('inknote:notebook-opened', {
      detail: { id: nb.id }
    }));

    // Cede un frame affinché il browser dipinga il loader sopra l'editor
    // prima della preparazione e composizione del viewport.
    await _yieldToPaint();
    if (!_openGuard.isCurrent(myToken)) return;

    const targetPage = state.pages[state.activePageIndex];
    if (targetPage) {
      const vp = document.getElementById('viewport');
      viewport.scale = 1.0;
      viewport.fitWidthAnchored = false;
      const pageLeft = targetPage.wrapper.offsetLeft;
      const pageW = targetPage.wrapper.offsetWidth || PAGE_WIDTH;
      viewport.x = vp.clientWidth / 2 - (pageLeft + pageW / 2) * viewport.scale;
      viewport.y = -targetPage.wrapper.offsetTop * viewport.scale + getViewportDockClearance();
      invalidateClampCache();
      const c = clampViewport(viewport.x, viewport.y);
      viewport.x = c.x;
      viewport.y = c.y;
      applyTransform(false);
    } else {
      centerViewport();
    }

    await viewportCompositor.ensureVisiblePagesPrepared();
    if (!_openGuard.isCurrent(myToken)) return;
    if (_activeOpenDialog) {
      _activeOpenDialog.update({
        done: 1,
        total: 1,
        label: 'Rendering pagine'
      });
    }

    if (!_openGuard.isCurrent(myToken)) return;

    refreshPageCounter();
    resetHistory();
    if (!_openGuard.isCurrent(myToken)) return;

    _scheduleFirstStrokePrewarm(targetPage, myToken);

    if (wasRepaired) {
      showToast(`Quaderno "${nb.title}" riparato automaticamente`, 'wrench');
    } else if (wasUpgraded) {
      showToast(`Quaderno "${nb.title}" aggiornato al nuovo formato`, 'sparkles');
    }
  } finally {
    if (_openGuard.isCurrent(myToken)) {
      _openGuard.finishOpen(myToken);
      _closeOpenDialog();
    }
  }
}

export async function returnToLibrary({ fromPopstate = false } = {}) {
  if (_returningPromise) return _returningPromise;

  _returningPromise = (async () => {
    _openGuard.cancelAll();
    _closeOpenDialog();
    closeAllEditorMenus();
    hidePasteContextMenu();
    cancelPendingPageTimers();

    const notebook = getCurrentNotebook();
    if (notebook) {
      _prepareEditorForSave(true);
      abortCurrentDrawing();
      if (!(await _saveForNavigation(notebook)) || getCurrentNotebook() !== notebook) {
        if (fromPopstate && getCurrentNotebook() === notebook) pushEditorBackState(notebook.id);
        return false;
      }
    }

    _resetEditorWorkspace();
    setThumbnailMemoryCacheLimit(LIBRARY_THUMBNAIL_MEMORY_CACHE_LIMIT);

    window.dispatchEvent(new CustomEvent('inknote:notebook-closed'));
    document.getElementById('libraryView').classList.remove('hidden');
    if (!fromPopstate) {
      popEditorBackStateIfActive();
    }
    emit('library:refresh');
    return true;
  })().finally(() => {
    _returningPromise = null;
  });

  return _returningPromise;
}

function _prepareEditorForSave(deselect) {
  if (!getCurrentNotebook()) return;
  const docTitleEl = document.getElementById('docTitle');
  if (docTitleEl) {
    updateCurrentNotebookTitle(docTitleEl.value);
  }
  if (state.pendingShape) {
    finalizePendingShape();
  }
  if (state.editingTextBoxId || state.selectedTextBoxId) {
    commitActiveTextBox({ deselect });
  }
  flushHistory();
}

export function flushActiveEditorBeforeLeave({ deselect = false } = {}) {
  _prepareEditorForSave(deselect);
  return flushAutoSave();
}

export function updateCurrentNotebookTitle(newTitle) {
  const nb = getCurrentNotebook();
  const docTitleEl = document.getElementById('docTitle');
  const resolved = normalizeNotebookTitle(newTitle, nb?.title || DEFAULT_NOTEBOOK_TITLE);
  if (docTitleEl && docTitleEl.value !== resolved) {
    docTitleEl.value = resolved;
  }
  if (!nb) return resolved;
  if (nb.title !== resolved) {
    nb.title = resolved;
    scheduleSave({ markDirty: false });
  }
  return resolved;
}

export function closeNotebookIfOpen(id) {
  const nb = getCurrentNotebook();
  const res = _openGuard.cancelIfTarget(id, nb?.id ?? null);
  if (!res.cancelled) return false;

  _closeOpenDialog();
  cancelPendingSave();
  if (res.isCurrentTarget) {
    _resetEditorWorkspace();
  } else {
    closeAllEditorMenus();
    cancelPendingPageTimers();
    abortCurrentDrawing();
  }
  if (!getCurrentNotebook()) {
    setThumbnailMemoryCacheLimit(LIBRARY_THUMBNAIL_MEMORY_CACHE_LIMIT);
    popEditorBackStateIfActive();
  }
  window.dispatchEvent(new CustomEvent('inknote:notebook-closed'));
  return true;
}

function applyToolbarControlsToUI() {
  const s = getToolbarSettings();
  const conf = getActiveToolConfig();
  const activeStabilization = (conf && typeof conf.stabilization === 'number')
    ? conf.stabilization
    : s.stabilization;
  const stabSlider = document.getElementById('stabilizationSlider');
  const stabLabel  = document.getElementById('stabilizationValue');
  if (stabSlider) stabSlider.value = activeStabilization;
  if (stabLabel)  stabLabel.innerText = activeStabilization;

  const activeAlgo = (conf && typeof conf.stabilizerAlgorithm === 'string')
    ? conf.stabilizerAlgorithm
    : (s.stabilizerAlgorithm || 'one-euro');
  const isSpringAlgo = activeAlgo === 'spring';
  const stabAlgoSel = document.getElementById('stabilizerAlgoSelect');
  if (stabAlgoSel) {
    stabAlgoSel.value = isSpringAlgo ? 'spring' : 'one-euro';
  }

  const lazyToggle = document.getElementById('lazyStringToggle');
  if (lazyToggle) {
    lazyToggle.checked = (conf && typeof conf.lazyString === 'boolean')
      ? conf.lazyString
      : !!s.lazyString;
  }
  syncLazyStringToggleState(isSpringAlgo ? 'spring' : 'one-euro');

  const activePressureSmoothing = (conf && typeof conf.pressureSmoothing === 'number')
    ? conf.pressureSmoothing
    : (s.pressureSmoothing ?? 0);
  const psSlider = document.getElementById('pressureSmoothingSlider');
  const psLabel  = document.getElementById('pressureSmoothingValue');
  if (psSlider) psSlider.value = activePressureSmoothing;
  if (psLabel)  psLabel.innerText = activePressureSmoothing;

  const activeSmoothing = (conf && typeof conf.smoothing === 'number')
    ? conf.smoothing
    : s.smoothing;

  const slider = document.getElementById('smoothingSlider');
  const label  = document.getElementById('smoothingValue');
  if (slider) slider.value = activeSmoothing;
  if (label)  label.innerText = activeSmoothing;

  const eraserModeSel = document.getElementById('eraserModeSelect');
  if (eraserModeSel) eraserModeSel.value = s.eraserMode;

  applySnapTogglesToUI();
  applyEraserLevelToUI();
  applyBgPatternToUI();
}
