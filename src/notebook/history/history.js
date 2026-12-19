/**
 * @module features/history
 *
 * UNDO / REDO — snapshot per-pagina (identificati da pageId), debounced 800ms.
 */

import { state } from '../../shared/core/state.js';
import { emit } from '../../shared/core/events.js';
import { scheduleSave } from '../../shared/persistence/autosave.js';
import { packStroke } from '../../shared/persistence/serialization.js';
import { normalizeTextBoxes } from '../tools/text-helpers.js';
import { isAnyModalOpen } from '../../shared/ui-components/modal.js';
import { computeHistoryStateHash } from './history-helpers.js';
import {
  createDeltaHistoryEntry,
  materializeHistorySnapshotAt,
  pushDeltaHistorySnapshot,
  replaceDeltaHistorySnapshotAt
} from './history-delta.js';
import { getStartupDevicePerfTier } from '../platform/profiles/index.js';

let _commitActiveTextBox = () => false;
let _resetTextToolState = () => {};

export function registerHistoryTextAdapters({ commitActiveTextBox, resetTextToolState } = {}) {
  if (typeof commitActiveTextBox === 'function') _commitActiveTextBox = commitActiveTextBox;
  if (typeof resetTextToolState === 'function') _resetTextToolState = resetTextToolState;
}

const MAX_HISTORY_STEPS = 20;
const MAX_CACHED_PAGES_BY_TIER = {
  low: 20,
  balanced: 40,
  high: 64
};
const _pageHistories = new Map(); // pageId -> { base: Snapshot, stack: DeltaStep[], index: number }
let _activeHistoryPageId = null;

export function getMaxCachedHistoryPages(perfTier = 'balanced') {
  return MAX_CACHED_PAGES_BY_TIER[perfTier] || MAX_CACHED_PAGES_BY_TIER.balanced;
}

const historyState = { base: null, stack: [], index: -1, maxSteps: MAX_HISTORY_STEPS, isRestoring: false };

function _syncActiveFromEntry(entry) {
  historyState.base = entry ? entry.base : null;
  historyState.stack = entry ? entry.stack : [];
  historyState.index = entry ? entry.index : -1;
}

function _getActiveEntry() {
  if (!historyState.base || !Array.isArray(historyState.stack) || historyState.stack.length === 0) {
    return null;
  }
  return { base: historyState.base, stack: historyState.stack, index: historyState.index };
}

const HISTORY_DEBOUNCE_MS = 1000;
const MAX_CONTINUOUS_DRAW_MS = 8000;

let _pushHistoryTimer = null;
let _idlePushId = null;
let _idlePushIsRic = false;
let _lastSnapshotTime = 0;
let _batchStartTime = 0;

function _cancelIdlePush() {
  if (_idlePushId === null) return;
  if (_idlePushIsRic && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(_idlePushId);
  } else {
    clearTimeout(_idlePushId);
  }
  _idlePushId = null;
  _idlePushIsRic = false;
}


function _resolveHistoryPage(targetPageId = _activeHistoryPageId) {
  if (targetPageId) {
    const found = state.pages.find(p => p && p.pageId === targetPageId);
    if (found) return found;
  }
  return state.pages[state.activePageIndex] || null;
}

function _touchPageEntry(pageId, entry) {
  if (!pageId) return;
  if (_pageHistories.has(pageId)) _pageHistories.delete(pageId);
  _pageHistories.set(pageId, entry);
  const maxCachedPages = getMaxCachedHistoryPages(getStartupDevicePerfTier());
  while (_pageHistories.size > maxCachedPages) {
    const oldestKey = _pageHistories.keys().next().value;
    if (oldestKey === pageId) break;
    _pageHistories.delete(oldestKey);
  }
}

function _computeStateHash(page = _resolveHistoryPage()) {
  return computeHistoryStateHash(page, {
    bgPattern: state.bgPattern,
    paperColor: state.paperColor || null,
    patternColor: state.patternColor || null,
    showMargins: state.showMargins !== false
  });
}

function captureSnapshot(page = _resolveHistoryPage()) {
  if (!page) return null;
  const strokesClone = page.strokes.map(packStroke);
  const textBoxesClone = normalizeTextBoxes(page.textBoxes || []);
  return {
    pageId: page.pageId,
    pageIndex: page.index,
    strokes: strokesClone,
    textBoxes: textBoxesClone,
    bgPattern: state.bgPattern,
    paperColor: state.paperColor || null,
    patternColor: state.patternColor || null,
    showMargins: state.showMargins !== false
  };
}

export function pushHistory() {
  if (historyState.isRestoring) return;
  if (_pushHistoryTimer) clearTimeout(_pushHistoryTimer);

  const now = performance.now();
  if (_batchStartTime === 0) _batchStartTime = now;

  const elapsed = now - _batchStartTime;
  const forceNow = elapsed > MAX_CONTINUOUS_DRAW_MS;

  if (forceNow) {
    _pushHistoryTimer = null;
    _batchStartTime = 0;
    _scheduleIdlePush();
    return;
  }

  _pushHistoryTimer = setTimeout(() => {
    _pushHistoryTimer = null;
    _batchStartTime = 0;
    _doPushHistory();
  }, HISTORY_DEBOUNCE_MS);
}

function _scheduleIdlePush() {
  _cancelIdlePush();
  const run = () => {
    _idlePushId = null;
    _idlePushIsRic = false;
    _doPushHistory();
  };
  if ('requestIdleCallback' in window) {
    _idlePushIsRic = true;
    _idlePushId = requestIdleCallback(run, { timeout: 2000 });
  } else {
    _idlePushIsRic = false;
    _idlePushId = setTimeout(run, 0);
  }
}

function _doPushHistory() {
  if (historyState.isRestoring) return;

  const page = _resolveHistoryPage();
  if (!page) return;
  if (!_activeHistoryPageId) _activeHistoryPageId = page.pageId;

  const newHash = _computeStateHash(page);
  const lastStep = historyState.stack[historyState.index];

  if (lastStep && lastStep._hash === newHash) return;

  const newSnap = captureSnapshot(page);
  if (!newSnap) return;
  newSnap._hash = newHash;

  const entry = pushDeltaHistorySnapshot(_getActiveEntry(), newSnap, historyState.maxSteps);
  _syncActiveFromEntry(entry);

  _touchPageEntry(page.pageId, entry);
  _lastSnapshotTime = performance.now();

  updateUndoRedoUI();
}

export function flushHistory() {
  const hadPending = _pushHistoryTimer !== null || _idlePushId !== null;
  if (_pushHistoryTimer) {
    clearTimeout(_pushHistoryTimer);
    _pushHistoryTimer = null;
  }
  _cancelIdlePush();
  _batchStartTime = 0;
  if (hadPending) {
    _doPushHistory();
  }
}

/**
 * Aggiorna in-place l'ultimo snapshot della pagina dopo il completamento asincrono
 * del post-smoothing in background, evitando di generare un secondo passo Undo/Redo
 * per lo stesso tratto.
 */
export function coalescePostBakeHistory(pageId = null) {
  if (historyState.isRestoring) return false;
  const page = _resolveHistoryPage(pageId);
  if (!page) return false;

  const isActivePage = _activeHistoryPageId
    ? _activeHistoryPageId === page.pageId
    : (state.pages[state.activePageIndex]?.pageId === page.pageId);

  if (isActivePage && (_pushHistoryTimer !== null || _idlePushId !== null)) {
    return true;
  }

  const entry = page.pageId ? _pageHistories.get(page.pageId) : null;
  const targetEntry = entry || (isActivePage ? _getActiveEntry() : null);
  const targetIndex = targetEntry ? targetEntry.index : -1;
  if (!targetEntry || targetEntry.stack.length === 0 || targetIndex < 0) {
    return false;
  }

  if (targetIndex !== targetEntry.stack.length - 1) {
    return false;
  }

  const prevSnap = materializeHistorySnapshotAt(targetEntry, targetIndex);
  const updatedSnap = captureSnapshot(page);
  if (!updatedSnap) return false;

  if (!isActivePage && prevSnap) {
    updatedSnap.bgPattern = prevSnap.bgPattern;
    updatedSnap.paperColor = prevSnap.paperColor;
    updatedSnap.patternColor = prevSnap.patternColor;
    updatedSnap.showMargins = prevSnap.showMargins;
    updatedSnap._hash = computeHistoryStateHash(page, {
      bgPattern: prevSnap.bgPattern,
      paperColor: prevSnap.paperColor || null,
      patternColor: prevSnap.patternColor || null,
      showMargins: prevSnap.showMargins !== false
    });
  } else {
    updatedSnap._hash = _computeStateHash(page);
  }

  if (!replaceDeltaHistorySnapshotAt(targetEntry, targetIndex, updatedSnap)) {
    return false;
  }
  if (isActivePage) {
    _syncActiveFromEntry(targetEntry);
    _lastSnapshotTime = performance.now();
  }
  return true;
}

export function dropPageHistory(pageId) {
  if (!pageId) return;
  _pageHistories.delete(pageId);
  if (_activeHistoryPageId === pageId) {
    if (_pushHistoryTimer) { clearTimeout(_pushHistoryTimer); _pushHistoryTimer = null; }
    _cancelIdlePush();
    _batchStartTime = 0;
    _activeHistoryPageId = null;
    _syncActiveFromEntry(null);
  }
}

export function syncHistoryToPage() {
  flushHistory();

  const activePage = state.pages[state.activePageIndex];
  if (!activePage) {
    _activeHistoryPageId = null;
    _syncActiveFromEntry(null);
    updateUndoRedoUI();
    return;
  }

  const pageId = activePage.pageId;
  _activeHistoryPageId = pageId;

  let entry = pageId ? _pageHistories.get(pageId) : null;
  if (entry && entry.base && entry.stack.length > 0) {
    entry.index = Math.min(entry.index, entry.stack.length - 1);
    _touchPageEntry(pageId, entry);
    _syncActiveFromEntry(entry);
  } else {
    const snap = captureSnapshot(activePage);
    if (!snap) {
      _syncActiveFromEntry(null);
      updateUndoRedoUI();
      return;
    }
    snap._hash = _computeStateHash(activePage);
    entry = createDeltaHistoryEntry(snap);
    _touchPageEntry(pageId, entry);
    _syncActiveFromEntry(entry);
  }

  _lastSnapshotTime = performance.now();
  updateUndoRedoUI();
}

export function resetHistory() {
  if (_pushHistoryTimer) { clearTimeout(_pushHistoryTimer); _pushHistoryTimer = null; }
  _cancelIdlePush();
  _batchStartTime = 0;
  _pageHistories.clear();
  _activeHistoryPageId = null;
  _syncActiveFromEntry(null);
  const activePage = state.pages[state.activePageIndex];
  const snap = captureSnapshot(activePage);
  _lastSnapshotTime = performance.now();
  if (!snap || !activePage) { updateUndoRedoUI(); return; }
  snap._hash = _computeStateHash(activePage);
  const entry = createDeltaHistoryEntry(snap);
  _syncActiveFromEntry(entry);
  _activeHistoryPageId = activePage.pageId;
  _touchPageEntry(activePage.pageId, entry);
  updateUndoRedoUI();
}

export function undo() {
  if (state.editingTextBoxId) {
    _commitActiveTextBox({ deselect: true });
  }
  flushHistory();
  if (historyState.index <= 0) return;
  historyState.index--;
  const entry = _getActiveEntry();
  const pageId = _activeHistoryPageId || state.pages[state.activePageIndex]?.pageId;
  if (pageId && entry) _touchPageEntry(pageId, entry);
  _applySnapshot(materializeHistorySnapshotAt(entry, historyState.index));
}

export function redo() {
  if (state.editingTextBoxId) {
    _commitActiveTextBox({ deselect: true });
  }
  flushHistory();
  if (historyState.index >= historyState.stack.length - 1) return;
  historyState.index++;
  const entry = _getActiveEntry();
  const pageId = _activeHistoryPageId || state.pages[state.activePageIndex]?.pageId;
  if (pageId && entry) _touchPageEntry(pageId, entry);
  _applySnapshot(materializeHistorySnapshotAt(entry, historyState.index));
}

function _applySnapshot(snap) {
  if (!snap) return;
  const activePage = state.pages[state.activePageIndex];
  const matchesPage = activePage && (
    snap.pageId ? snap.pageId === activePage.pageId : snap.pageIndex === state.activePageIndex
  );
  if (!matchesPage) {
    syncHistoryToPage();
    return;
  }

  historyState.isRestoring = true;

  state.pendingShape = null;
  state.isDrawing = false;
  state.currentStroke = null;
  state.currentPointerId = null;
  state.currentPageForPointer = null;
  _resetTextToolState();

  const prevPattern = state.bgPattern;
  const prevPaperColor = state.paperColor || null;
  const prevPatternColor = state.patternColor || null;
  const prevShowMargins = state.showMargins !== false;
  const patternChanged = !!(snap.bgPattern && snap.bgPattern !== prevPattern);
  if (snap.bgPattern) {
    state.bgPattern = snap.bgPattern;
  }
  const nextPaperColor = snap.paperColor !== undefined ? (snap.paperColor || null) : prevPaperColor;
  const nextPatternColor = snap.patternColor !== undefined ? (snap.patternColor || null) : prevPatternColor;
  const nextShowMargins = snap.showMargins !== undefined ? snap.showMargins !== false : prevShowMargins;
  state.paperColor = nextPaperColor;
  state.patternColor = nextPatternColor;
  state.showMargins = nextShowMargins;
  const paperAppearanceChanged =
    patternChanged ||
    nextPaperColor !== prevPaperColor ||
    nextPatternColor !== prevPatternColor ||
    nextShowMargins !== prevShowMargins;

  emit('history:restore', { ...snap, patternChanged, paperAppearanceChanged });

  if (
    (state.selectedStrokes && state.selectedStrokes.length > 0) ||
    (state.selectedTextBoxes && state.selectedTextBoxes.length > 0) ||
    (state.lassoPath && state.lassoPath.length > 0) ||
    state.isDraggingSelection ||
    state.isResizingSelection
  ) {
    state.selectedStrokes = [];
    state.selectedTextBoxes = [];
    state.initialStrokesSnapshot = null;
    state.initialTextBoxesSnapshot = null;
    state.lassoPath = [];
    state.isDraggingSelection = false;
    state.isResizingSelection = false;
    state.dragStartPoint = null;
    state.selectionMoved = false;
    document.getElementById('selectionMenu')?.classList.add('hidden');
  }

  historyState.isRestoring = false;
  _lastSnapshotTime = performance.now();
  updateUndoRedoUI();
  scheduleSave();
}

export function updateUndoRedoUI() {
  const undoBtn = document.getElementById('undoBtn');
  const redoBtn = document.getElementById('redoBtn');
  if (undoBtn) undoBtn.disabled = historyState.index <= 0;
  if (redoBtn) redoBtn.disabled = historyState.index >= historyState.stack.length - 1;
}

export function handleHistoryKeyboard(e, { skipGuard = false } = {}) {
  if (!e || !e.key) return false;
  if (!skipGuard) {
    const target = e.target;
    if (target && target.matches && target.matches('input, textarea, select, [contenteditable="true"]')) return false;
    const lib = document.getElementById('libraryView');
    if (lib && !lib.classList.contains('hidden')) return false;
    if (isAnyModalOpen()) return false;
  }

  const isCtrl = e.ctrlKey || e.metaKey;
  if (!isCtrl || e.altKey) return false;
  const key = e.key.toLowerCase();
  if (key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return true; }
  if (key === 'y' || (key === 'z' && e.shiftKey)) { e.preventDefault(); redo(); return true; }
  return false;
}