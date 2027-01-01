/**
 * @module features/history
 *
 * UNDO / REDO — snapshot per-pagina (identificati da pageId), debounced 800ms.
 */

import { referenceToken, readPackedSample } from '../../shared/persistence/stroke-points.js';
import { state } from '../../shared/core/state.js';
import { emit } from '../../shared/core/events.js';
import { scheduleSave } from '../../shared/persistence/autosave.js';
import { packEditorStroke as packStroke } from '../../shared/persistence/serialization.js';
import { normalizeTextBoxes } from '../tools/text-helpers.js';
import { isAnyModalOpen } from '../../shared/ui-components/modal.js';
import { computeHistoryStateHash, computeStrokeHash } from './history-helpers.js';
import {
  computeIncrementalRestoreInfo,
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

const MAX_HISTORY_STEPS = 50;
const MAX_CACHED_PAGES_BY_TIER = {
  low: 10,
  balanced: 20,
  high: 32
};
const MAX_CACHED_PAGES_MOBILE_BY_TIER = {
  low: 8,
  balanced: 12,
  high: 16
};
const _pageHistories = new Map(); // pageId -> { base: Snapshot, stack: DeltaStep[], index: number }
let _packedStrokeCache = new WeakMap(); // strokeObj -> { ref metadata + packed }
let _strokeHashCache = new WeakMap(); // strokeObj -> { ref metadata + hash }
let _activeHistoryPageId = null;
let _cachedHeadSnap = null;
let _cachedHeadPageId = null;
let _cachedHeadIndex = -1;

export function getMaxCachedHistoryPages(perfTier = 'balanced', { isIOS = false, isAndroid = false } = {}) {
  const map = (isIOS || isAndroid) ? MAX_CACHED_PAGES_MOBILE_BY_TIER : MAX_CACHED_PAGES_BY_TIER;
  return map[perfTier] || map.balanced;
}

const historyState = { base: null, stack: [], index: -1, maxSteps: MAX_HISTORY_STEPS, isRestoring: false };

function _invalidateCachedHead() {
  _cachedHeadSnap = null;
  _cachedHeadPageId = null;
  _cachedHeadIndex = -1;
}

function _setCachedHead(pageId, index, snap) {
  _cachedHeadPageId = pageId || null;
  _cachedHeadIndex = index;
  _cachedHeadSnap = snap || null;
}

function _getCachedHead(entry, pageId) {
  if (
    _cachedHeadSnap &&
    entry &&
    _cachedHeadPageId === (pageId || null) &&
    _cachedHeadIndex === entry.index
  ) {
    return _cachedHeadSnap;
  }
  return null;
}

function _syncActiveFromEntry(entry, pageId = _activeHistoryPageId) {
  historyState.base = entry ? entry.base : null;
  historyState.stack = entry ? entry.stack : [];
  historyState.index = entry ? entry.index : -1;
  if (!entry || _cachedHeadPageId !== (pageId || null) || _cachedHeadIndex !== entry.index) {
    _invalidateCachedHead();
  }
}

function _getActiveEntry() {
  if (!historyState.base || !Array.isArray(historyState.stack) || historyState.stack.length === 0) {
    return null;
  }
  return { base: historyState.base, stack: historyState.stack, index: historyState.index };
}

const HISTORY_DEBOUNCE_MS = 1000;
const HISTORY_DRAWING_DEFER_MS = 320;
const MAX_CONTINUOUS_DRAW_MS = 8000;

let _pushHistoryTimer = null;
// Separate a completed gesture from the next edit, even with the same tool.
let _pendingBoundary = false;

export function hasPendingHistoryBoundary() {
  return _pendingBoundary;
}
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

function _isUserActivelyDrawing() {
  return Boolean(state.isDrawing || state.currentStroke);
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
  const family = state.platform?.family || 'desktop';
  const maxCachedPages = getMaxCachedHistoryPages(getStartupDevicePerfTier(), {
    isIOS: family === 'ios',
    isAndroid: family === 'android'
  });
  while (_pageHistories.size > maxCachedPages) {
    const oldestKey = _pageHistories.keys().next().value;
    if (oldestKey === pageId) break;
    _pageHistories.delete(oldestKey);
  }
}

const probeFirst = {}, probeMiddle = {}, probeLast = {};

function _getStrokeHashCached(s) {
  if (!s || typeof s !== 'object') return 0;
  const source = s._deferredPoints;
  const pts = source ? null : s.points;
  if (!source && !Array.isArray(pts)) return computeStrokeHash(s);
  const pointsRef = referenceToken(source || pts);
  const len = source ? source.count : pts.length;
  const p0 = source ? readPackedSample(source, 0, probeFirst) : pts[0];
  const pMid = len > 2 ? (source ? readPackedSample(source, len >> 1, probeMiddle) : pts[len >> 1]) : null;
  const pL = len > 1 ? (source ? readPackedSample(source, len - 1, probeLast) : pts[len - 1]) : p0;
  const cached = _strokeHashCache.get(s);
  const p0p = p0 && p0.pressure != null ? p0.pressure : 0.5;
  const pMp = pMid && pMid.pressure != null ? pMid.pressure : 0.5;
  const pLp = pL && pL.pressure != null ? pL.pressure : 0.5;
  if (
    cached &&
    cached.pointsRef === pointsRef &&
    cached.pointsLen === len &&
    cached.x0 === (p0 ? p0.x : NaN) &&
    cached.y0 === (p0 ? p0.y : NaN) &&
    cached.p0 === p0p &&
    cached.xMid === (pMid ? pMid.x : NaN) &&
    cached.yMid === (pMid ? pMid.y : NaN) &&
    cached.pMid === pMp &&
    cached.xL === (pL ? pL.x : NaN) &&
    cached.yL === (pL ? pL.y : NaN) &&
    cached.pL === pLp &&
    cached.tool === s.tool &&
    cached.color === s.color &&
    cached.size === s.size &&
    cached.opacity === s.opacity &&
    cached.style === s.style &&
    cached.cadGeometry === s.cadGeometry &&
    cached.cadDimOffset === (Number.isFinite(s.cadDimOffset) && s.cadDimOffset !== 0 ? s.cadDimOffset : undefined)
  ) {
    return cached.hash;
  }
  const hash = computeStrokeHash(s);
  _strokeHashCache.set(s, {
    pointsRef,
    pointsLen: len,
    x0: p0 ? p0.x : NaN,
    y0: p0 ? p0.y : NaN,
    p0: p0p,
    xMid: pMid ? pMid.x : NaN,
    yMid: pMid ? pMid.y : NaN,
    pMid: pMp,
    xL: pL ? pL.x : NaN,
    yL: pL ? pL.y : NaN,
    pL: pLp,
    tool: s.tool,
    color: s.color,
    size: s.size,
    opacity: s.opacity,
    style: s.style,
    cadGeometry: s.cadGeometry,
    cadDimOffset: (Number.isFinite(s.cadDimOffset) && s.cadDimOffset !== 0) ? s.cadDimOffset : undefined,
    hash
  });
  return hash;
}

function _computeStateHash(page = _resolveHistoryPage()) {
  return computeHistoryStateHash(page, {
    bgPattern: state.bgPattern,
    paperColor: state.paperColor || null,
    patternColor: state.patternColor || null,
    showMargins: state.showMargins !== false,
    patternSpacing: state.patternSpacing || 'normal',
    cadScale: state.cadPageScales?.[page?.pageId] ?? null,
    pageOrientation: state.pageOrientation || 'portrait'
  }, _getStrokeHashCached);
}

function _packStrokeCached(s) {
  if (!s || typeof s !== 'object') return s;
  if (s._deferredPoints) return packStroke(s);
  const pts = s.points;
  if (!Array.isArray(pts)) return packStroke(s);
  const pointsRef = referenceToken(pts);
  const len = pts.length;
  const p0 = len > 0 ? pts[0] : null;
  const pMid = len > 2 ? pts[len >> 1] : null;
  const pL = len > 1 ? pts[len - 1] : p0;
  const ip = s.inkParams || null;
  const cached = _packedStrokeCache.get(s);
  if (
    cached &&
    cached.pointsRef === pointsRef &&
    cached.pointsLen === len &&
    cached.x0 === (p0 ? p0.x : NaN) &&
    cached.y0 === (p0 ? p0.y : NaN) &&
    cached.xMid === (pMid ? pMid.x : NaN) &&
    cached.yMid === (pMid ? pMid.y : NaN) &&
    cached.xL === (pL ? pL.x : NaN) &&
    cached.yL === (pL ? pL.y : NaN) &&
    cached.tool === s.tool &&
    cached.color === s.color &&
    cached.size === s.size &&
    cached.opacity === s.opacity &&
    cached.style === s.style &&
    cached.grainSeed === s.grainSeed &&
    cached.pencilHardness === s.pencilHardness &&
    cached.postBaked === Boolean(s.postBaked) &&
    cached.isShape === Boolean(s.isShape) &&
    cached.cadGeometry === s.cadGeometry &&
    cached.cadDimOffset === (Number.isFinite(s.cadDimOffset) && s.cadDimOffset !== 0 ? s.cadDimOffset : undefined) &&
    cached.cumulativeOverlap === Boolean(s.cumulativeOverlap) &&
    cached.smoothing === s.smoothing &&
    cached.smoothingAlgorithm === s.smoothingAlgorithm &&
    cached.curveInterpolation === s.curveInterpolation &&
    cached.curveTension === s.curveTension &&
    cached.captureScale === s.captureScale &&
    cached.widthScale === s.widthScale &&
    cached.inkLight === (ip ? ip.lightMul : undefined) &&
    cached.inkHeavy === (ip ? ip.heavyMul : undefined) &&
    cached.inkCurve === (ip ? ip.curve : undefined) &&
    cached.inkSpeed === (ip ? ip.speedWeight : undefined)
  ) {
    return cached.packed;
  }
  const packed = packStroke(s);
  _packedStrokeCache.set(s, {
    pointsRef,
    pointsLen: len,
    x0: p0 ? p0.x : NaN,
    y0: p0 ? p0.y : NaN,
    xMid: pMid ? pMid.x : NaN,
    yMid: pMid ? pMid.y : NaN,
    xL: pL ? pL.x : NaN,
    yL: pL ? pL.y : NaN,
    tool: s.tool,
    color: s.color,
    size: s.size,
    opacity: s.opacity,
    style: s.style,
    grainSeed: s.grainSeed,
    pencilHardness: s.pencilHardness,
    postBaked: Boolean(s.postBaked),
    isShape: Boolean(s.isShape),
    cadGeometry: s.cadGeometry,
    cadDimOffset: (Number.isFinite(s.cadDimOffset) && s.cadDimOffset !== 0) ? s.cadDimOffset : undefined,
    cumulativeOverlap: Boolean(s.cumulativeOverlap),
    smoothing: s.smoothing,
    smoothingAlgorithm: s.smoothingAlgorithm,
    curveInterpolation: s.curveInterpolation,
    curveTension: s.curveTension,
    captureScale: s.captureScale,
    widthScale: s.widthScale,
    inkLight: ip ? ip.lightMul : undefined,
    inkHeavy: ip ? ip.heavyMul : undefined,
    inkCurve: ip ? ip.curve : undefined,
    inkSpeed: ip ? ip.speedWeight : undefined,
    packed
  });
  return packed;
}

function captureSnapshot(page = _resolveHistoryPage()) {
  if (!page) return null;
  const strokes = Array.isArray(page.strokes) ? page.strokes : [];
  const strokesClone = new Array(strokes.length);
  for (let i = 0; i < strokes.length; i++) {
    strokesClone[i] = _packStrokeCached(strokes[i]);
  }
  const textBoxesClone = normalizeTextBoxes(page.textBoxes || []);
  return {
    pageId: page.pageId,
    pageIndex: page.index,
    strokes: strokesClone,
    inkCad: page.inkCad ?? null,
    textBoxes: textBoxesClone,
    bgPattern: state.bgPattern,
    paperColor: state.paperColor || null,
    patternColor: state.patternColor || null,
    showMargins: state.showMargins !== false,
    patternSpacing: state.patternSpacing || 'normal',
    cadScale: state.cadPageScales?.[page.pageId] ?? null,
    pageOrientation: state.pageOrientation || 'portrait'
  };
}

// Collapse only consecutive, isolated appends at the tip of this page.
// If another edit intervened leave its history intact. The caller immediately
// records the replacement as one delta against the pre-annotation snapshot.
export function groupRecentInkHistory(page, strokes) {
  const entry = _pageHistories.get(page.pageId);
  if (!entry || _activeHistoryPageId !== page.pageId || historyState.isRestoring ||
      entry.index !== entry.stack.length - 1 || entry.index < strokes.length ||
      _pushHistoryTimer !== null || _idlePushId !== null) return;
  const start = page.strokes.length - strokes.length;
  const base = entry.index - strokes.length;
  for (let i = 0; i < strokes.length; i++) {
    const step = entry.stack[base + 1 + i];
    const diff = step.strokeDiff;
    if (page.strokes[start + i] !== strokes[i] || step.textBoxesDiff || step.appearanceDiff || step.inkCad !== undefined ||
        diff?.prefixLen !== start + i || diff.suffixLen || diff.removed.length || diff.added.length !== 1) return;
  }
  entry.stack.length = base + 1;
  entry.index = base;
  _syncActiveFromEntry(entry, page.pageId);
}

export function pushHistory(opts = null) {
  if (historyState.isRestoring) return;
  if (opts && opts.immediate) {
    flushHistory();
    _doPushHistory();
    return;
  }
  if (opts?.isolate) {
    _pendingBoundary = true;
    updateUndoRedoUI();
  }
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

  const delayMs = (opts && Number.isFinite(opts.delayMs) && opts.delayMs >= 0)
    ? opts.delayMs
    : HISTORY_DEBOUNCE_MS;
  _pushHistoryTimer = setTimeout(() => {
    _pushHistoryTimer = null;
    if (_isUserActivelyDrawing()) {
      _pushHistoryTimer = setTimeout(() => {
        _pushHistoryTimer = null;
        if (_isUserActivelyDrawing()) {
          pushHistory({ delayMs: HISTORY_DRAWING_DEFER_MS });
          return;
        }
        _batchStartTime = 0;
        _doPushHistory();
      }, HISTORY_DRAWING_DEFER_MS);
      return;
    }
    _batchStartTime = 0;
    _doPushHistory();
  }, delayMs);
}

function _scheduleIdlePush() {
  _cancelIdlePush();
  const run = () => {
    _idlePushId = null;
    _idlePushIsRic = false;
    if (_isUserActivelyDrawing()) {
      pushHistory({ delayMs: HISTORY_DRAWING_DEFER_MS });
      return;
    }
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
  _pendingBoundary = false;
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

  const activeEntry = _getActiveEntry();
  const prevSnap = _getCachedHead(activeEntry, page.pageId);
  const entry = pushDeltaHistorySnapshot(activeEntry, newSnap, historyState.maxSteps, prevSnap);
  _setCachedHead(page.pageId, entry.index, newSnap);
  _syncActiveFromEntry(entry, page.pageId);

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

  const prevSnap = _getCachedHead(targetEntry, page.pageId) || materializeHistorySnapshotAt(targetEntry, targetIndex);
  const updatedSnap = captureSnapshot(page);
  if (!updatedSnap) return false;

  if (!isActivePage && prevSnap) {
    updatedSnap.bgPattern = prevSnap.bgPattern;
    updatedSnap.paperColor = prevSnap.paperColor;
    updatedSnap.patternColor = prevSnap.patternColor;
    updatedSnap.showMargins = prevSnap.showMargins;
    updatedSnap.patternSpacing = prevSnap.patternSpacing || 'normal';
    updatedSnap.cadScale = prevSnap.cadScale;
    updatedSnap.pageOrientation = prevSnap.pageOrientation || 'portrait';
    updatedSnap._hash = computeHistoryStateHash(page, {
      bgPattern: prevSnap.bgPattern,
      paperColor: prevSnap.paperColor || null,
      patternColor: prevSnap.patternColor || null,
      showMargins: prevSnap.showMargins !== false,
      patternSpacing: prevSnap.patternSpacing || 'normal',
      cadScale: prevSnap.cadScale,
      pageOrientation: prevSnap.pageOrientation || 'portrait'
    }, _getStrokeHashCached);
  } else {
    updatedSnap._hash = _computeStateHash(page);
  }

  if (!replaceDeltaHistorySnapshotAt(targetEntry, targetIndex, updatedSnap)) {
    return false;
  }
  if (isActivePage) {
    _setCachedHead(page.pageId, targetIndex, updatedSnap);
    _syncActiveFromEntry(targetEntry, page.pageId);
    _lastSnapshotTime = performance.now();
  }
  return true;
}

/**
 * Rimuove l'ultimo passo delta in cima allo stack della pagina (solo se è il passo
 * corrente in testa e non è la base), utile quando un puntino del 1° tap viene
 * annullato automaticamente all'avvio dello zoom doppio-tap + trascinamento.
 */
export function popLastHistorySnapshot(pageId = null) {
  if (historyState.isRestoring) return false;
  const page = _resolveHistoryPage(pageId);
  if (!page) return false;

  const isActivePage = _activeHistoryPageId
    ? _activeHistoryPageId === page.pageId
    : (state.pages[state.activePageIndex]?.pageId === page.pageId);

  const entry = page.pageId ? _pageHistories.get(page.pageId) : null;
  const targetEntry = entry || (isActivePage ? _getActiveEntry() : null);
  if (!targetEntry || !Array.isArray(targetEntry.stack) || targetEntry.stack.length <= 1) {
    return false;
  }
  if (targetEntry.index !== targetEntry.stack.length - 1) {
    return false;
  }

  targetEntry.stack.pop();
  targetEntry.index = targetEntry.stack.length - 1;
  if (isActivePage) {
    const headSnap = materializeHistorySnapshotAt(targetEntry, targetEntry.index);
    if (headSnap) _setCachedHead(page.pageId, targetEntry.index, headSnap);
    else _invalidateCachedHead();
    _syncActiveFromEntry(targetEntry, page.pageId);
    _lastSnapshotTime = performance.now();
    updateUndoRedoUI();
  }
  return true;
}

export function dropPageHistory(pageId) {
  if (!pageId) return;
  _pageHistories.delete(pageId);
  if (_cachedHeadPageId === pageId) _invalidateCachedHead();
  if (_activeHistoryPageId === pageId) {
    _pendingBoundary = false;
    if (_pushHistoryTimer) { clearTimeout(_pushHistoryTimer); _pushHistoryTimer = null; }
    _cancelIdlePush();
    _batchStartTime = 0;
    _activeHistoryPageId = null;
    _syncActiveFromEntry(null, null);
  }
}

export function syncHistoryToPage() {
  flushHistory();

  const activePage = state.pages[state.activePageIndex];
  if (!activePage) {
    _activeHistoryPageId = null;
    _invalidateCachedHead();
    _syncActiveFromEntry(null, null);
    updateUndoRedoUI();
    return;
  }

  const pageId = activePage.pageId;
  _activeHistoryPageId = pageId;

  let entry = pageId ? _pageHistories.get(pageId) : null;
  if (entry && entry.base && entry.stack.length > 0) {
    entry.index = Math.min(entry.index, entry.stack.length - 1);
    _touchPageEntry(pageId, entry);
    _invalidateCachedHead();
    _syncActiveFromEntry(entry, pageId);
  } else {
    const snap = captureSnapshot(activePage);
    if (!snap) {
      _invalidateCachedHead();
      _syncActiveFromEntry(null, pageId);
      updateUndoRedoUI();
      return;
    }
    snap._hash = _computeStateHash(activePage);
    entry = createDeltaHistoryEntry(snap);
    _touchPageEntry(pageId, entry);
    _setCachedHead(pageId, 0, snap);
    _syncActiveFromEntry(entry, pageId);
  }

  _lastSnapshotTime = performance.now();
  updateUndoRedoUI();
}

export function resetHistory() {
  _pendingBoundary = false;
  if (_pushHistoryTimer) { clearTimeout(_pushHistoryTimer); _pushHistoryTimer = null; }
  _cancelIdlePush();
  _batchStartTime = 0;
  _pageHistories.clear();
  _packedStrokeCache = new WeakMap();
  _strokeHashCache = new WeakMap();
  _activeHistoryPageId = null;
  _invalidateCachedHead();
  _syncActiveFromEntry(null, null);
  const activePage = state.pages[state.activePageIndex];
  const snap = captureSnapshot(activePage);
  _lastSnapshotTime = performance.now();
  if (!snap || !activePage) { updateUndoRedoUI(); return; }
  snap._hash = _computeStateHash(activePage);
  const entry = createDeltaHistoryEntry(snap);
  _setCachedHead(activePage.pageId, 0, snap);
  _syncActiveFromEntry(entry, activePage.pageId);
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
  const entry = _getActiveEntry();
  const pageId = _activeHistoryPageId || state.pages[state.activePageIndex]?.pageId;
  const prevSnap = _getCachedHead(entry, pageId) || materializeHistorySnapshotAt(entry, historyState.index);
  historyState.index--;
  if (entry) entry.index = historyState.index;
  const nextSnap = materializeHistorySnapshotAt(entry, historyState.index);
  if (pageId && entry) _touchPageEntry(pageId, entry);
  _setCachedHead(pageId, historyState.index, nextSnap);
  _applySnapshot(nextSnap, prevSnap);
}

export function redo() {
  if (state.editingTextBoxId) {
    _commitActiveTextBox({ deselect: true });
  }
  flushHistory();
  if (historyState.index >= historyState.stack.length - 1) return;
  const entry = _getActiveEntry();
  const pageId = _activeHistoryPageId || state.pages[state.activePageIndex]?.pageId;
  const prevSnap = _getCachedHead(entry, pageId) || materializeHistorySnapshotAt(entry, historyState.index);
  historyState.index++;
  if (entry) entry.index = historyState.index;
  const nextSnap = materializeHistorySnapshotAt(entry, historyState.index);
  if (pageId && entry) _touchPageEntry(pageId, entry);
  _setCachedHead(pageId, historyState.index, nextSnap);
  _applySnapshot(nextSnap, prevSnap);
}

function _applySnapshot(snap, prevSnap = null) {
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
  const prevSpacing = state.patternSpacing || 'normal';
  const prevOrientation = state.pageOrientation || 'portrait';
  const patternChanged = !!(snap.bgPattern && snap.bgPattern !== prevPattern);
  if (snap.bgPattern) {
    state.bgPattern = snap.bgPattern;
  }
  const nextPaperColor = snap.paperColor !== undefined ? (snap.paperColor || null) : prevPaperColor;
  const nextPatternColor = snap.patternColor !== undefined ? (snap.patternColor || null) : prevPatternColor;
  const nextShowMargins = snap.showMargins !== undefined ? snap.showMargins !== false : prevShowMargins;
  const nextSpacing = snap.patternSpacing !== undefined ? (snap.patternSpacing || 'normal') : prevSpacing;
  const nextOrientation = snap.pageOrientation !== undefined ? (snap.pageOrientation || 'portrait') : prevOrientation;
  state.paperColor = nextPaperColor;
  state.patternColor = nextPatternColor;
  state.showMargins = nextShowMargins;
  state.patternSpacing = nextSpacing;
  state.pageOrientation = nextOrientation;
  const paperAppearanceChanged =
    (snap.cadScale !== undefined && snap.cadScale !== (state.cadPageScales?.[activePage.pageId] ?? null)) ||
    patternChanged ||
    nextPaperColor !== prevPaperColor ||
    nextPatternColor !== prevPatternColor ||
    nextShowMargins !== prevShowMargins ||
    nextSpacing !== prevSpacing ||
    nextOrientation !== prevOrientation;

  const patch = computeIncrementalRestoreInfo(prevSnap, snap);
  emit('history:restore', {
    ...snap,
    patternChanged,
    paperAppearanceChanged,
    _incrementalStrokes: patch.canApplyIncrementally,
    _expectedPrevLength: patch.expectedPrevLength,
    _strokesChanged: patch.strokesChanged,
    _strokeDiff: patch.diff,
    _dirtyRect: (!patternChanged && !paperAppearanceChanged) ? patch.dirtyRect : null,
    _textBoxesChanged: patch.textBoxesChanged
  });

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
  if (undoBtn) undoBtn.disabled = historyState.index <= 0 && !_pendingBoundary;
  if (redoBtn) redoBtn.disabled = _pendingBoundary || historyState.index >= historyState.stack.length - 1;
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
