/**
 * @module features/tools/dispatcher
 *
 * POINTER EVENT DISPATCHER — cuore dell'input.
 *
 * Listener sul WRAPPER (non sul canvas) perché il canvas può essere
 * assente finché il pool non assegna uno slot alla pagina.
 *
 * @see core/types.js
 * @see tools/tool-shared.js
 * @see tools/ink.js, tools/eraser.js, tools/lazo.js
 */

import { state, viewport } from '../../shared/core/state.js';
import {
  getDeviceProfile,
  getPenCapabilities,
  recordPenCapabilityEvent,
  resolveRelativePhysicalDensity
} from '../platform/profiles/index.js';
import { emit } from '../../shared/core/events.js';
import {
  getCanvasCoords, getCanvasRect, getPageSurfaceElement,
  invalidateStrokeRect, resetPointPool, isPenEraser,
  resetLastValidPenPressure, setCanvasCursor
} from './pointer-utils.js';
import {
  forceFlushNow, cancelFlush, clearLineHoldTimer
} from './tool-shared.js';
import {
  classifyPointerCancelAction,
  shouldSuppressPasteContextMenu
} from './pointer-cancel-helpers.js';
import {
  resolveHoverCursorMode,
  resolvePointerMoveAction,
  resolvePointerUpAction,
  shouldRecoverPressedPenMove
} from './dispatcher-helpers.js';
import {
  updateEraserCursor, hideEraserCursor, shouldShowEraserCursor,
  beginEraserStroke, moveEraserStroke, flushEraserFrame,
  cancelEraserFrame, consumeEraserModified, getEraserCursorDiagState
} from './eraser.js';
import {
  updatePenCursor, hidePenCursor, shouldShowPenCursor, syncBodyInkCursorClass, notifyPenLift
} from './pen-cursor.js';
import { getDefaultCanvasCursorForTool } from './pen-cursor-helpers.js';
import { viewportCompositor } from '../editor/viewport-compositor.js';
import { clearPredictions } from '../render/prediction.js';
import {
  isCadCalibrationActive,
  handleCadCalibrationPointerDown,
  handleCadCalibrationPointerMove,
  handleCadCalibrationPointerUp,
  handleCadCalibrationPointerCancel
} from './cad/cad-calibration.js';
import { cancelPendingCadDimension } from './cad/cad-dimension-controller.js';
import { flushHistory, hasPendingHistoryBoundary, pushHistory, syncHistoryToPage } from '../history/history.js';
import { scheduleSave } from '../../shared/persistence/autosave.js';
import { finalizePendingShape } from './shapes/shapes.js';
import { syncShapePreviewLiveCallback } from './shapes/shape-preview.js';
import { resolveRecognitionPhysScale } from './shapes/recognition-scale.js';
import { cancelScribble, resetScribbleState } from './scribble.js';
import {
  clearSelection, applyResizeSelection, endResizeSelection,
  beginLasso, moveLasso, endLasso, flushLassoFrame,
  moveSelectionDrag, endSelectionDrag,
  resetSelectionDragState, updateCursorForSelection,
  hasLassoSelection, hasLassoClipboard, canStartLassoDragOnTouch,
  isDraggingCadDimension,
  isSelectionStylePopoverOpen, hideSelectionStylePopover,
  showPasteContextMenu, hidePasteContextMenu, isPasteContextMenuOpen
} from './selection/lazo.js';
import { clearOverlay, resetLiveOverlayStrokeStyles } from '../render/canvas-overlay.js';
import { activeInkTiming, isInputDiagRecording, recordDiagStrokeEnd } from '../ink-engine/input-diagnostics.js';
import { flushDeferredWorkerEpochGC } from '../render/tiles/tile-cache.js';
import { invalidatePageOverview } from '../render/tiles/page-overview-cache.js';
import { beginInkStroke, moveInkStroke, appendRecoveredDipPoints, endInkStroke } from './ink.js';
import {
  beginTextPointer, moveTextPointer, endTextPointer,
  commitActiveTextBox, canStartTextDragOnTouch, updateCursorForText
} from './text.js';
import {
  setRenderWorkerDrawingPaused,
  getActiveRenderWorkerJobDiag
} from '../render/render-worker-client.js';
import { getInkPipelineConfig } from './filters/pipeline-config.js';
import { recordPenHoverSample, clearHoverBuffer } from '../ink-engine/hover-buffer.js';
import {
  isRawPointerUpdateSupported,
  shouldHandleRawPointerUpdate
} from './raw-pointer-helpers.js';
import {
  isLaserStrokeActive,
  startLaserStroke,
  moveLaserStroke,
  endLaserStroke,
  hideLaserHoverDot
} from './laser.js';

const LASSO_LONG_PRESS_PASTE_MS = 480;
const LASSO_LONG_PRESS_MOVE_PX = 8;

let _gestureUsedEraser = false;
let _lastGestureWasEraser = false;
let _lassoLongPress = null;
let _lastPenActivityTs = 0;
const _pendingUnpressedMoves = [];
const MAX_PENDING_UNPRESSED_MOVES = 2;
const PENDING_UNPRESSED_MAX_AGE_MS = 80;

function _clearPendingUnpressedMoves() {
  _pendingUnpressedMoves.length = 0;
}

function _flushPendingUnpressedMoves(pageData, e) {
  if (_pendingUnpressedMoves.length === 0 || !state.currentStroke) return;
  const nowTs = Number.isFinite(e.timeStamp) ? e.timeStamp : 0;
  const toReplay = [];
  for (let i = 0; i < _pendingUnpressedMoves.length; i++) {
    const snap = _pendingUnpressedMoves[i];
    const age = (nowTs > 0 && snap.timeStamp > 0) ? (nowTs - snap.timeStamp) : 0;
    if (age >= -5 && age <= PENDING_UNPRESSED_MAX_AGE_MS && snap.pointerId === e.pointerId) {
      toReplay.push(snap);
    }
  }
  _clearPendingUnpressedMoves();
  if (toReplay.length > 0) {
    appendRecoveredDipPoints(pageData, toReplay);
  }
}

function _markPenActivity(e) {
  if (!e) return;
  if (e.pointerType === 'pen' || e.pointerType === 'eraser' || isPenEraser(e)) {
    _lastPenActivityTs = Date.now();
  }
}

function _scheduleEraserTileRebuild(pageData) {
  if (!pageData || !Array.isArray(pageData.strokes) || pageData.strokes.length === 0) return;
  const prevDirtyOps = pageData._tileMeta?.workerDirtyOps || 0;
  if (flushDeferredWorkerEpochGC(pageData)) {
    activeInkTiming()?.timeline.event('workerEpochGc', performance.now(), {
      source: 'eraser',
      prevDirtyOps,
      workerEpoch: pageData._tileMeta?.workerEpoch || 1
    });
  }
  invalidatePageOverview(pageData);
  viewportCompositor.scheduleDeferredWorkerRefresh(pageData, 900);
}

function _cancelLassoLongPress() {
  if (!_lassoLongPress) return;
  clearTimeout(_lassoLongPress.timer);
  _lassoLongPress = null;
}

function _startLassoLongPress(e, pageData, point) {
  _cancelLassoLongPress();
  if (!hasLassoClipboard() || !pageData || state.activeTool !== 'lasso' || !state.isDrawing) return;
  const pointerId = e.pointerId;
  const startClientX = e.clientX;
  const startClientY = e.clientY;
  const timer = setTimeout(() => {
    const active = _lassoLongPress;
    _lassoLongPress = null;
    if (!active || !state.isDrawing || state.activeTool !== 'lasso') return;
    if (state.currentPointerId !== pointerId || viewport.isPanning || viewport.isPinching) return;
    if (!hasLassoClipboard()) return;

    if (pageData.wrapper) {
      try { pageData.wrapper.releasePointerCapture(pointerId); } catch {}
    }
    emit('editor:dock-drawing-hidden', { hidden: false });
    state.isDrawing = false;
    state.lassoPath = [];
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    resetSelectionDragState();
    resetPointPool();
    invalidateStrokeRect();
    clearOverlay(pageData);
    showPasteContextMenu({
      clientX: startClientX,
      clientY: startClientY,
      pageData,
      canvasPoint: point
    });
  }, LASSO_LONG_PRESS_PASTE_MS);

  _lassoLongPress = {
    timer,
    pointerId,
    startClientX,
    startClientY,
    pageData,
    point
  };
}

export function attachPointerListeners(pageData) {
  const target = pageData.wrapper;

  target.addEventListener('pointerdown', (e) => {
    if (!getPageSurfaceElement(pageData)) return;
    handlePointerDown(e, pageData);
  });

  target.addEventListener('pointermove', (e) => {
    if (!getPageSurfaceElement(pageData)) return;
    handlePointerMove(e, pageData);
  }, { passive: false });

  if (isRawPointerUpdateSupported()) {
    target.addEventListener('pointerrawupdate', (e) => {
      if (state.settings?.useRawPointerUpdate !== true) return;
      if (!getPageSurfaceElement(pageData)) return;
      handlePointerRawUpdate(e, pageData);
    }, { passive: true });
  }

  target.addEventListener('pointerup', (e) => {
    _markPenActivity(e);
    if (e.pointerType === 'pen' || e.pointerType === 'eraser' || isPenEraser(e)) {
      notifyPenLift();
    }
    if (!getPageSurfaceElement(pageData)) return;
    handlePointerUp(e, pageData);
  });
  target.addEventListener('mousedown', (e) => {
    if (state.activeTool === 'text' && state.editingTextBoxId &&
        !e.target?.closest?.('.text-box-editor-wrap, #textSelectionMenu')) {
      e.preventDefault();
    }
  });
  target.addEventListener('pointercancel', (e) => {
    _markPenActivity(e);
    if (e.pointerType === 'pen' || e.pointerType === 'eraser' || isPenEraser(e)) {
      notifyPenLift();
    }
    if (!getPageSurfaceElement(pageData)) return;
    handlePointerCancel(e, pageData);
  });
  target.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    _cancelLassoLongPress();
    if (shouldSuppressPasteContextMenu({
      hasClipboard: hasLassoClipboard(),
      editingTextBoxId: state.editingTextBoxId,
      isDrawing: state.isDrawing,
      penEraserActive: state._penEraserActive,
      isPenEraserEvent: isPenEraser(e),
      pointerType: e.pointerType || '',
      activeTool: state.activeTool,
      lastPenActivityTs: _lastPenActivityTs,
      now: Date.now()
    })) {
      hidePasteContextMenu();
      return;
    }
    showPasteContextMenu({
      clientX: e.clientX,
      clientY: e.clientY,
      pageData
    });
  });
  target.addEventListener('pointerenter', (e) => {
    _markPenActivity(e);
    if (!getPageSurfaceElement(pageData)) return;
    if (state.utilityMode === 'hand') {
      hidePenCursor();
      hideEraserCursor();
      setCanvasCursor(pageData, 'grab');
      return;
    }
    if (state.utilityMode === 'laser') {
      hidePenCursor();
      hideEraserCursor();
      setCanvasCursor(pageData, 'crosshair');
      return;
    }
    if (shouldShowEraserCursor(e)) {
      hidePenCursor();
      setCanvasCursor(pageData, 'none');
      updateEraserCursor(e, pageData);
    } else if (shouldShowPenCursor(e)) {
      hideEraserCursor();
      updatePenCursor(e, pageData);
    } else {
      hidePenCursor();
    }
  });
  target.addEventListener('pointerleave', () => {
    clearHoverBuffer();
    hideEraserCursor();
    hidePenCursor();
    if (state.utilityMode === 'laser') hideLaserHoverDot();
  });
}

export function handlePointerDown(e, pageData, { recoveredFromMove = false } = {}) {
  const pointerDownAt = activeInkTiming() ? performance.now() : null;
  _markPenActivity(e);
  _cancelLassoLongPress();
  if (e.target && e.target.closest &&
      e.target.closest('.text-box-editor-wrap, #textSelectionMenu, #pasteContextMenu')) {
    hidePenCursor();
    return;
  }

  if (isPasteContextMenuOpen()) {
    hidePenCursor();
    hidePasteContextMenu();
    return;
  }

  if (isSelectionStylePopoverOpen()) {
    hidePenCursor();
    hideSelectionStylePopover();
    return;
  }

  if (e.pointerType === 'mouse' && e.button !== 0) {
    return;
  }

  if (state.utilityMode === 'hand') {
    hidePenCursor();
    hideEraserCursor();
    setCanvasCursor(pageData, 'grab');
    return;
  }

  if (state.utilityMode === 'laser') {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (state.palmRejection && e.pointerType === 'touch') return;
    if (viewport.isPanning || viewport.isPinching || viewport.activePointers.size > 1) return;
    hidePenCursor();
    hideEraserCursor();
    setCanvasCursor(pageData, 'crosshair');
    try { pageData.wrapper.setPointerCapture(e.pointerId); } catch {}
    startLaserStroke(e.clientX, e.clientY, e.pointerId);
    return;
  }

  if (isCadCalibrationActive()) {
    hidePenCursor();
    hideEraserCursor();
    setCanvasCursor(pageData, 'crosshair');
    const surfaceEl = getPageSurfaceElement(pageData);
    const point = surfaceEl ? getCanvasCoords(e, surfaceEl) : null;
    if (handleCadCalibrationPointerDown(e, pageData, point)) return;
  }

  if (e.pointerType === 'pen' || e.pointerType === 'eraser') {
    recordPenCapabilityEvent(e);
  }
  const penEraser = isPenEraser(e);

  const cursorBeforeDown = (pointerDownAt !== null && (penEraser || state.activeTool === 'eraser'))
    ? getEraserCursorDiagState()
    : null;
  if (penEraser || state.activeTool === 'eraser') {
    hidePenCursor();
    setCanvasCursor(pageData, 'none');
    updateEraserCursor(e, pageData, 'down');
  } else {
    hideEraserCursor();
    hidePenCursor();
  }

  const isTextTool = state.activeTool === 'text' && !penEraser;
  const isLassoTool = state.activeTool === 'lasso' && !penEraser;
  const palmCheck = state.palmRejection;
  const isPenLike = e.pointerType === 'pen' || e.pointerType === 'eraser' || penEraser;

  if (isTextTool) {
    const canTextTouch = e.pointerType === 'touch' &&
      (state.fingerWriting || canStartTextDragOnTouch(e));
    if (!isPenLike && e.pointerType !== 'mouse' && !canTextTouch) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
  } else if (isLassoTool && e.pointerType === 'touch' && canStartLassoDragOnTouch(e)) {
    // Consente spostamento/ridimensionamento selezione lazo con 1 dito
  } else if (palmCheck && !isPenLike) {
    return;
  }

  if (viewport.isPanning || viewport.isPinching || viewport.isGestureSettling) return;
  if (viewport.activePointers.size > 1) return;

  // Fix A.1 (rafforzato): chiude qualsiasi gesto/tratto orfano anche su pagina o pointerId diversi
  if (state.isDrawing || state.currentStroke || state.isDraggingSelection || state.isResizingSelection) {
    const orphanPage = state.currentPageForPointer || pageData;
    const prevPointerId = state.currentPointerId;
    if (prevPointerId !== null && orphanPage?.wrapper) {
      try { orphanPage.wrapper.releasePointerCapture(prevPointerId); } catch {}
    }
    if (getPageSurfaceElement(orphanPage)) {
      if (state.activeTool === 'text' && !state._penEraserActive && !_gestureUsedEraser && state.isDrawing) {
        state.isDrawing = false;
        endTextPointer(orphanPage);
      } else if (_gestureUsedEraser || state._penEraserActive) {
        flushEraserFrame(orphanPage);
        if (consumeEraserModified({ reason: 'orphan', workerActive: getActiveRenderWorkerJobDiag() })) {
          pushHistory({ delayMs: 260 });
          scheduleSave({ pageId: orphanPage.pageId });
          _scheduleEraserTileRebuild(orphanPage);
        }
        _gestureUsedEraser = false;
        _lastGestureWasEraser = true;
      } else if (state.isResizingSelection) {
        endResizeSelection(orphanPage, state.selectionMoved);
      } else if (state.isDraggingSelection) {
        endSelectionDrag(orphanPage, state.selectionMoved);
      } else if (state.currentStroke && state.isDrawing) {
        forceFlushNow(orphanPage);
        clearPredictions(orphanPage, true);
        endInkStroke(orphanPage);
      } else if (state.activeTool === 'lasso' && state.isDrawing) {
        flushLassoFrame(orphanPage);
        endLasso(orphanPage);
      }
    }
    state.isDrawing = false;
    state.currentStroke = null;
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    state._penEraserActive = false;
    resetLastValidPenPressure();
  }

  const isEraserGesture = penEraser || state.activeTool === 'eraser';
  if (isEraserGesture !== _lastGestureWasEraser || hasPendingHistoryBoundary()) {
    // Keep an undo boundary before the first new stroke.
    const diag = activeInkTiming()?.timeline;
    const start = diag ? performance.now() : 0;
    flushHistory();
    diag?.work('flushHistory', start);
  }
  _gestureUsedEraser = false;

  resetPointPool();
  invalidateStrokeRect();
  _clearPendingUnpressedMoves();

  const pageChanged = state.activePageIndex !== pageData.index;
  if (pageChanged && hasLassoSelection()) clearSelection();

  if (state.pendingShape) finalizePendingShape();
  state.scribbleMode = false;
  state.scribbleTargets = [];
  cancelFlush();

  clearPredictions(pageData);

  if (isTextTool) {
    clearHoverBuffer();
    state.activePageIndex = pageData.index;
    if (pageChanged) syncHistoryToPage();
    state.currentPointerId = e.pointerId;
    state.currentPageForPointer = pageData;
    state._penEraserActive = false;
    emit('editor:page-count-changed');
    const surfaceEl = getPageSurfaceElement(pageData);
    const point = getCanvasCoords(e, surfaceEl);
    beginTextPointer(pageData, point);
    if (state.isDrawing) {
      try { pageData.wrapper.setPointerCapture(e.pointerId); } catch {}
    }
    return;
  }

  if (state.editingTextBoxId || state.selectedTextBoxId) {
    commitActiveTextBox({ deselect: true });
  }

  try { pageData.wrapper.setPointerCapture(e.pointerId); } catch {}

  state.activePageIndex = pageData.index;
  if (pageChanged) syncHistoryToPage();
  state.currentPointerId = e.pointerId;
  state.currentPageForPointer = pageData;
  state._penEraserActive = penEraser;
  emit('editor:page-count-changed');

  const surfaceEl = getPageSurfaceElement(pageData);
  const point = getCanvasCoords(e, surfaceEl);

  const effectiveTool = penEraser ? 'eraser' : state.activeTool;
  if (state.cadEnabled && (pageChanged || effectiveTool === 'eraser' || effectiveTool === 'lasso')) {
    cancelPendingCadDimension();
  }

  emit('editor:dock-drawing-hidden', { hidden: true });

  if (effectiveTool === 'lasso') {
    const mode = beginLasso(pageData, point);
    if (mode === 'lasso') {
      _startLassoLongPress(e, pageData, point);
    }
    return mode;
  }

  clearSelection();
  if (pageData._overlayDirty) {
    clearOverlay(pageData);
  }
  setRenderWorkerDrawingPaused(true, pointerDownAt, effectiveTool);
  state.isDrawing = true;

  if (effectiveTool === 'eraser') {
    _gestureUsedEraser = true;
    setCanvasCursor(pageData, 'none');
    const diag = activeInkTiming()?.timeline;
    const result = beginEraserStroke(point, pageData, diag ? {
      pointerType: e.pointerType || '',
      button: e.button ?? null,
      buttons: e.buttons ?? null,
      pressure: e.pressure,
      eventTs: e.timeStamp,
      receivedAtMs: pointerDownAt,
      clientX: e.clientX,
      clientY: e.clientY,
      recovered: recoveredFromMove,
      cursorWasVisible: cursorBeforeDown?.cursorVisible ?? false,
      cursorOpacity: cursorBeforeDown?.cursorOpacity ?? null,
      cursorRafPending: cursorBeforeDown?.cursorRafPending ?? false,
      workerActive: getActiveRenderWorkerJobDiag()
    } : null);
    diag?.work('pointerDown', pointerDownAt);
    return result;
  }

  const diag = activeInkTiming()?.timeline;
  const result = beginInkStroke(point, pageData, e, pointerDownAt);
  diag?.work('pointerDown', pointerDownAt, diag.activeStroke?.strokeId);
  return result;
}

export function handlePointerMove(e, pageData) {
  const received = activeInkTiming() ? performance.now() : 0;
  _markPenActivity(e);
  const surfaceEl = getPageSurfaceElement(pageData);
  if (!surfaceEl) return;
  if (e.target && e.target.closest &&
      e.target.closest('.text-box-editor-wrap, #textSelectionMenu')) {
    hidePenCursor();
    return;
  }

  if (state.utilityMode === 'hand') {
    hidePenCursor();
    hideEraserCursor();
    setCanvasCursor(pageData, 'grab');
    return;
  }
  if (state.utilityMode === 'laser') {
    hidePenCursor();
    hideEraserCursor();
    setCanvasCursor(pageData, 'crosshair');
    if (!state.palmRejection || e.pointerType !== 'touch') {
      moveLaserStroke(e.clientX, e.clientY, e.pointerId);
    }
    return;
  }

  if (isCadCalibrationActive()) {
    hidePenCursor();
    hideEraserCursor();
    setCanvasCursor(pageData, 'crosshair');
    const point = getCanvasCoords(e, surfaceEl);
    handleCadCalibrationPointerMove(e, pageData, point);
    return;
  }

  const isEraserGestureActive = Boolean(
    state._penEraserActive || _gestureUsedEraser || state.activeTool === 'eraser'
  );
  if (!state.isDrawing) {
    if (shouldShowEraserCursor(e)) {
      hidePenCursor();
      setCanvasCursor(pageData, 'none');
      updateEraserCursor(e, pageData);
    } else {
      hideEraserCursor();
      if (shouldShowPenCursor(e)) updatePenCursor(e, pageData);
      else hidePenCursor();
    }
  } else if (isEraserGestureActive && !state.scribbleMode && e.pointerId === state.currentPointerId) {
    updateEraserCursor(e, pageData);
  }

  const isPenEraserEvent = isPenEraser(e);
  const eraserPriorityHover = Boolean(
    state._penEraserActive || _gestureUsedEraser || isPenEraserEvent || state.activeTool === 'eraser'
  );
  const eraserPriorityDrag = Boolean(
    state._penEraserActive || _gestureUsedEraser || state.activeTool === 'eraser'
  );
  const isTextToolGesture = state.activeTool === 'text' &&
    !(state.isDrawing ? eraserPriorityDrag : eraserPriorityHover);
  const isLassoTouchGesture = state.activeTool === 'lasso' &&
    !(state.isDrawing ? eraserPriorityDrag : eraserPriorityHover) &&
    (state.isDraggingSelection || state.isResizingSelection || isDraggingCadDimension()) &&
    e.pointerId === state.currentPointerId;
  const palmCheck = state.palmRejection;
  const isPenLike = e.pointerType === 'pen' || e.pointerType === 'eraser' || state._penEraserActive || isPenEraserEvent;
  if (!isTextToolGesture && !isLassoTouchGesture && palmCheck && !isPenLike) return;
  if (viewport.isPanning || viewport.isPinching) {
    if (received > 0 && isPenEraserEvent) {
      activeInkTiming()?.timeline.eraseIgnoredMove(received, {
        reason: viewport.isPinching ? 'pinching' : 'panning',
        pointerType: e.pointerType || '', button: e.button ?? null, buttons: e.buttons ?? null,
        pressure: e.pressure ?? null, isDrawing: !!state.isDrawing
      });
    }
    return;
  }

  if ((e.pointerType === 'pen' || e.pointerType === 'eraser') &&
      (state.isDrawing || e.buttons > 0 || (Number.isFinite(e.pressure) && e.pressure > 0) || !getPenCapabilities().hoverSupported)) {
    recordPenCapabilityEvent(e);
  }
  // Fix A.1: ignora hover durante stroke attivo secondo il profilo dispositivo
  const profile = getDeviceProfile(state.platform?.family);
  if (state.isDrawing && profile.input.shouldIgnoreUnpressedPenMove(e, state)) {
    if (profile.family === 'desktop' &&
        state.currentStroke &&
        e.pointerType === 'pen' &&
        e.pointerId === state.currentPointerId &&
        Number.isFinite(e.clientX) &&
        Number.isFinite(e.clientY)) {
      const snap = {
        pointerType: 'pen',
        pointerId: e.pointerId,
        clientX: e.clientX,
        clientY: e.clientY,
        timeStamp: Number.isFinite(e.timeStamp) ? e.timeStamp : 0,
        tiltX: e.tiltX || 0,
        tiltY: e.tiltY || 0,
        altitudeAngle: e.altitudeAngle,
        azimuthAngle: e.azimuthAngle,
        twist: e.twist || 0,
        buttons: 0,
        pressure: 0
      };
      if (_pendingUnpressedMoves.length >= MAX_PENDING_UNPRESSED_MOVES) {
        _pendingUnpressedMoves.shift();
      }
      _pendingUnpressedMoves.push(snap);
    }
    return;
  }

  if (!state.isDrawing && e.pointerType !== 'touch') {
    const hoverMode = resolveHoverCursorMode({
      activeTool: state.activeTool,
      scribbleMode: state.scribbleMode,
      penEraserActive: state._penEraserActive,
      isPenEraserEvent
    });
    if (hoverMode === 'eraser') {
      setCanvasCursor(pageData, 'none');
    } else if (hoverMode === 'lasso') {
      updateCursorForSelection(e, pageData);
    } else if (hoverMode === 'text') {
      updateCursorForText(e, pageData);
    } else {
      setCanvasCursor(pageData, getDefaultCanvasCursorForTool(state.activeTool, {
        penEraserActive: false
      }));
    }
  }
  if (!state.isDrawing &&
      !state.currentStroke &&
      !state.isDraggingSelection &&
      !state.isResizingSelection &&
      !viewport.isPanning &&
      !viewport.isPinching &&
      (viewport.activePointers?.size || 0) <= 1) {
    const penOrEraser = e.pointerType === 'pen' || e.pointerType === 'eraser' || isPenEraserEvent;
    const isPressedPenMove = penOrEraser && (
      (typeof e.buttons === 'number' && (e.buttons & 1) !== 0) ||
      (Number.isFinite(e.pressure) && e.pressure > 0.0002)
    );
    if (isPressedPenMove &&
        shouldRecoverPressedPenMove({
          activeTool: state.activeTool,
          isPenEraserEvent,
          utilityMode: state.utilityMode || null
        }) &&
        !e.target?.closest?.('.text-box-editor-wrap, #textSelectionMenu, #pasteContextMenu')) {
      return handlePointerDown(e, pageData, { recoveredFromMove: true });
    }
    if (received > 0 && isPenEraserEvent && !isPressedPenMove && typeof e.buttons === 'number' && (e.buttons & 32) !== 0) {
      activeInkTiming()?.timeline.eraseIgnoredMove(received, {
        reason: 'no-recovery-button32',
        pointerType: e.pointerType || '', button: e.button ?? null, buttons: e.buttons,
        pressure: e.pressure ?? null, isDrawing: false, activeTool: state.activeTool
      });
    }
    if (e.pointerType === 'pen' &&
        !isPenEraserEvent &&
        !state.scribbleMode &&
        !state._penEraserActive &&
        !state.pendingShape &&
        state.activeTool !== 'lasso' &&
        state.activeTool !== 'text' &&
        state.activeTool !== 'eraser') {
      const pipeCfg = getInkPipelineConfig();
      if (pipeCfg.enablePrediction && pipeCfg.enableHoverPrediction) {
        const hoverPt = getCanvasCoords(e, surfaceEl, 'pen');
        const relPhys = resolveRelativePhysicalDensity(
          profile.family,
          state.platform?.physicalDensityRatio ?? null
        );
        recordPenHoverSample(hoverPt, pageData.index, {
          scale: viewport?.scale || 1,
          relPhys
        });
      }
    }
  }
  if (!state.isDrawing) return;
  if (e.pointerId !== state.currentPointerId) return;

  if (_lassoLongPress && _lassoLongPress.pointerId === e.pointerId) {
    if (Math.hypot(e.clientX - _lassoLongPress.startClientX, e.clientY - _lassoLongPress.startClientY) >= LASSO_LONG_PRESS_MOVE_PX) {
      _cancelLassoLongPress();
    }
  }

  const moveAction = resolvePointerMoveAction({
    activeTool: state.activeTool,
    penEraserActive: state._penEraserActive,
    gestureUsedEraser: _gestureUsedEraser,
    isTextToolGesture,
    pendingShape: Boolean(state.pendingShape),
    isResizingSelection: Boolean(state.isResizingSelection),
    isDraggingSelection: Boolean(state.isDraggingSelection),
    hasCurrentStroke: Boolean(state.currentStroke)
  });

  if (moveAction === 'eraser') {
    _gestureUsedEraser = true;
    moveEraserStroke(pageData, e, received);
    return;
  }
  if (moveAction === 'text') {
    moveTextPointer(pageData, e);
    return;
  }
  if (moveAction === 'pending-shape' || moveAction === 'ink') {
    if (moveAction === 'ink') {
      _flushPendingUnpressedMoves(pageData, e);
    }
    moveInkStroke(pageData, e, null, received);
    return;
  }
  if (moveAction === 'lasso-resize') {
    applyResizeSelection(getCanvasCoords(e, surfaceEl));
    return;
  }
  if (moveAction === 'lasso-drag') {
    moveSelectionDrag(pageData, getCanvasCoords(e, surfaceEl));
    return;
  }
  if (moveAction === 'lasso') {
    moveLasso(pageData, e);
  }
}

export function handlePointerRawUpdate(e, pageData) {
  const received = activeInkTiming() ? performance.now() : 0;
  if (!shouldHandleRawPointerUpdate({
    enabled: state.settings?.useRawPointerUpdate === true,
    supported: true,
    isDrawing: state.isDrawing,
    hasCurrentStroke: Boolean(state.currentStroke),
    hasPendingShape: Boolean(state.pendingShape),
    pointerType: e?.pointerType || '',
    pointerId: e?.pointerId ?? null,
    currentPointerId: state.currentPointerId ?? null,
    activeTool: state.activeTool,
    penEraserActive: Boolean(state._penEraserActive),
    gestureUsedEraser: Boolean(_gestureUsedEraser)
  })) {
    return;
  }
  if (viewport.isPanning || viewport.isPinching) return;
  if (e.target && e.target.closest &&
      e.target.closest('.text-box-editor-wrap, #textSelectionMenu')) {
    return;
  }
  if (state.palmRejection && e.pointerType !== 'pen') return;
  const profile = getDeviceProfile(state.platform?.family);
  if (profile.input.shouldIgnoreUnpressedPenMove(e, state)) return;
  _flushPendingUnpressedMoves(pageData, e);
  moveInkStroke(pageData, e, { fromRawUpdate: true }, received);
}

export function handlePointerUp(e, pageData) {
  _cancelLassoLongPress();
  const surfaceEl = getPageSurfaceElement(pageData);
  if (!surfaceEl) return;

  if (state.utilityMode === 'hand') return;
  if (state.utilityMode === 'laser' || isLaserStrokeActive(e?.pointerId)) {
    try { pageData.wrapper.releasePointerCapture(e.pointerId); } catch {}
    endLaserStroke(e?.pointerId);
    return;
  }

  if (isCadCalibrationActive()) {
    const point = getCanvasCoords(e, surfaceEl);
    if (handleCadCalibrationPointerUp(e, pageData, point)) return;
  }

  const wasPenEraserActive = Boolean(state._penEraserActive);
  const wasGestureUsedEraser = Boolean(_gestureUsedEraser);
  const isPenEraserEvent = isPenEraser(e);
  const isTextToolGesture = state.activeTool === 'text' && !wasPenEraserActive && !wasGestureUsedEraser;
  const isLassoTouchGesture = state.activeTool === 'lasso' && !wasPenEraserActive && !wasGestureUsedEraser &&
    (state.isDraggingSelection || state.isResizingSelection || isDraggingCadDimension()) &&
    e.pointerId === state.currentPointerId;
  const palmCheck = state.palmRejection;
  const isPenLike = e.pointerType === 'pen' || e.pointerType === 'eraser' || wasPenEraserActive || isPenEraserEvent;
  if (!isTextToolGesture && !isLassoTouchGesture && palmCheck && !isPenLike) return;
  if (e.pointerId !== state.currentPointerId) return;

  if (e.pointerType === 'pen' || e.pointerType === 'eraser') {
    recordPenCapabilityEvent(e);
  }

  const upAction = resolvePointerUpAction({
    activeTool: state.activeTool,
    penEraserActive: wasPenEraserActive,
    gestureUsedEraser: wasGestureUsedEraser,
    isTextToolGesture,
    pendingShape: Boolean(state.pendingShape),
    scribbleMode: Boolean(state.scribbleMode),
    isResizingSelection: Boolean(state.isResizingSelection),
    isDraggingSelection: Boolean(state.isDraggingSelection),
    isDrawing: Boolean(state.isDrawing)
  });

  if (upAction === 'text') {
    try { pageData.wrapper.releasePointerCapture(e.pointerId); } catch {}
    const wasDraggingText = state.isDrawing;
    state.isDrawing = false;
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    state._penEraserActive = false;
    if (wasDraggingText) endTextPointer(pageData);
    return;
  }

  emit('editor:dock-drawing-hidden', { hidden: false });

  state._penEraserActive = false;
  syncBodyInkCursorClass();
  if (!isPenLike) hidePenCursor();
  const keepEraserCursor = state.activeTool === 'eraser' || e.pointerType === 'eraser';
  if (!keepEraserCursor) hideEraserCursor();
  _clearPendingUnpressedMoves();
  let capturedEndpointPt = null;
  if (upAction !== 'eraser') {
    forceFlushNow(pageData);
    const profile = getDeviceProfile(state.platform?.family);
    if (profile.input.capturePointerUpEndpoint &&
        state.isDrawing &&
        state.currentStroke &&
        !state.pendingShape &&
        !state.scribbleMode &&
        !state.isResizingSelection &&
        !state.isDraggingSelection &&
        state.activeTool !== 'lasso' &&
        Number.isFinite(e.clientX) &&
        Number.isFinite(e.clientY)) {
      const upPagePt = getCanvasCoords(e, surfaceEl, e.pointerType, null, false);
      const pts = state.currentStroke.points;
      const lastPt = pts && pts.length > 0 ? pts[pts.length - 1] : null;
      const prevPt = pts && pts.length > 1 ? pts[pts.length - 2] : null;
      const captureScale = (Number.isFinite(state.currentStroke?.captureScale) && state.currentStroke.captureScale > 0)
        ? state.currentStroke.captureScale
        : (viewport.scale || 1.0);
      const captureOpts = {
        scale: captureScale,
        platform: profile.family,
        physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
        points: pts,
        hasSeenRealPressure: Boolean(state.currentStroke?._hasSeenRealPressure)
      };
      const shouldCapture = typeof profile.input.shouldCapturePointerUpEndpoint === 'function'
        ? profile.input.shouldCapturePointerUpEndpoint(e, prevPt, lastPt, upPagePt, captureOpts)
        : (!lastPt || Math.hypot(upPagePt.x - lastPt.x, upPagePt.y - lastPt.y) * resolveRecognitionPhysScale(captureOpts) > 0.5);
      if (shouldCapture) {
        const isScreen = state.currentStroke._coordSpace === 'screen';
        const srcRect = isScreen ? getCanvasRect(surfaceEl) : null;
        const srcX = isScreen && srcRect && srcRect.scaleX > 0 ? (upPagePt.x / srcRect.scaleX) : upPagePt.x;
        const srcY = isScreen && srcRect && srcRect.scaleY > 0 ? (upPagePt.y / srcRect.scaleY) : upPagePt.y;
        capturedEndpointPt = {
          x: srcX,
          y: srcY,
          pressure: upPagePt.pressure,
          tiltX: upPagePt.tiltX || 0,
          tiltY: upPagePt.tiltY || 0,
          speed: 0,
          pointerType: upPagePt.pointerType || 'pen',
          timeStamp: upPagePt.timeStamp || 0,
          ...(upPagePt.twist ? { twist: upPagePt.twist } : {})
        };
      }
    }
  }
  clearPredictions(pageData, true);

  try {
    if (upAction === 'eraser') {
      flushEraserFrame(pageData);
      if (consumeEraserModified({ reason: 'pointerup', workerActive: getActiveRenderWorkerJobDiag() })) {
        pushHistory({ delayMs: 260 });
        scheduleSave({ pageId: pageData.pageId });
        _scheduleEraserTileRebuild(pageData);
      }
      _gestureUsedEraser = false;
      _lastGestureWasEraser = true;
      try { pageData.wrapper.releasePointerCapture(e.pointerId); } catch {}
      state.isDrawing = false;
      state.currentPointerId = null;
      state.currentPageForPointer = null;
      resetSelectionDragState();
      resetPointPool();
      invalidateStrokeRect();
      return;
    }

    _gestureUsedEraser = false;
    _lastGestureWasEraser = false;

    if (upAction === 'pending-shape') {
      try { pageData.wrapper.releasePointerCapture(e.pointerId); } catch {}
      state.isDrawing = false;
      state.currentPointerId = null;
      state.currentPageForPointer = null;
      endInkStroke(pageData);
      resetSelectionDragState(); resetPointPool(); invalidateStrokeRect();
      return;
    }

    try { pageData.wrapper.releasePointerCapture(e.pointerId); } catch {}

    if (upAction === 'scribble') {
      endInkStroke(pageData);
      state.isDrawing = false; state.currentPointerId = null; state.currentPageForPointer = null;
      resetSelectionDragState(); resetPointPool(); invalidateStrokeRect();
      return;
    }

    if (upAction === 'lasso-resize') {
      const wasMoved = state.selectionMoved;
      endResizeSelection(pageData, wasMoved);
      state.isDrawing = false; state.currentPointerId = null; state.currentPageForPointer = null;
      resetPointPool(); invalidateStrokeRect();
      return;
    }

    if (upAction === 'lasso-drag') {
      const wasMoved = state.selectionMoved;
      endSelectionDrag(pageData, wasMoved);
      state.isDrawing = false; state.currentPointerId = null; state.currentPageForPointer = null;
      resetPointPool(); invalidateStrokeRect();
      return;
    }

    if (upAction === 'cleanup') {
      resetSelectionDragState(); resetPointPool(); invalidateStrokeRect();
      return;
    }
    state.isDrawing = false; state.currentPointerId = null; state.currentPageForPointer = null;

    if (upAction === 'lasso') {
      flushLassoFrame(pageData);
      endLasso(pageData);
      resetSelectionDragState(); resetPointPool(); invalidateStrokeRect();
      return;
    }

    endInkStroke(pageData, capturedEndpointPt ? { endpointPt: capturedEndpointPt } : null);
    resetSelectionDragState(); resetPointPool(); invalidateStrokeRect();
  } finally {
    setRenderWorkerDrawingPaused(false);
    if (e.type !== 'pointercancel' && !state.isDrawing) {
      if (keepEraserCursor || shouldShowEraserCursor(e)) {
        setCanvasCursor(pageData, 'none');
      } else if (e.pointerType !== 'touch') {
        if (state.activeTool === 'lasso') {
          updateCursorForSelection(e, pageData);
        } else if (state.activeTool === 'text') {
          updateCursorForText(e, pageData);
        } else {
          setCanvasCursor(pageData, getDefaultCanvasCursorForTool(state.activeTool, {
            penEraserActive: false
          }));
        }
        if (e.pointerType === 'mouse' && shouldShowPenCursor(e)) {
          updatePenCursor(e, pageData);
        }
      }
    }
  }
}

export function handlePointerCancel(e, pageData) {
  _clearPendingUnpressedMoves();
  clearHoverBuffer();
  _cancelLassoLongPress();
  if (state.utilityMode === 'laser' || isLaserStrokeActive(e?.pointerId)) {
    if (e && e.pointerId != null && pageData?.wrapper) {
      try { pageData.wrapper.releasePointerCapture(e.pointerId); } catch {}
    }
    endLaserStroke(e?.pointerId);
    return;
  }
  if (isCadCalibrationActive()) {
    handleCadCalibrationPointerCancel(e, pageData);
    return;
  }
  if (!getPageSurfaceElement(pageData)) return;

  const action = classifyPointerCancelAction({
    pointerId: e?.pointerId ?? null,
    currentPointerId: state.currentPointerId,
    pointerType: e?.pointerType || '',
    isDrawing: state.isDrawing,
    activeTool: state.activeTool,
    penEraserActive: state._penEraserActive,
    gestureUsedEraser: _gestureUsedEraser,
    isResizingSelection: state.isResizingSelection,
    isDraggingSelection: state.isDraggingSelection,
    hasPendingShape: Boolean(state.pendingShape),
    scribbleMode: Boolean(state.scribbleMode),
    currentStroke: state.currentStroke,
    platform: state.platform?.family || 'desktop',
    now: performance.now()
  });

  if (action === 'ignore') return;

  if (e && (e.pointerType === 'pen' || e.pointerType === 'eraser')) {
    recordPenCapabilityEvent(e);
  }

  if (e && e.pointerId != null && pageData.wrapper) {
    try { pageData.wrapper.releasePointerCapture(e.pointerId); } catch {}
  }

  if (action === 'text') {
    const wasDraggingText = state.isDrawing;
    state.isDrawing = false;
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    state._penEraserActive = false;
    if (wasDraggingText) endTextPointer(pageData);
    return;
  }

  emit('editor:dock-drawing-hidden', { hidden: false });
  hideEraserCursor();
  if (!(e && (e.pointerType === 'pen' || e.pointerType === 'eraser' || isPenEraser(e)))) {
    hidePenCursor();
  }
  clearLineHoldTimer();

  try {
    if (action === 'eraser') {
      cancelFlush();
      cancelEraserFrame();
      clearPredictions(pageData, true);
      clearOverlay(pageData);
      if (consumeEraserModified({ reason: 'pointercancel', workerActive: getActiveRenderWorkerJobDiag() })) {
        pushHistory({ delayMs: 260 });
        scheduleSave({ pageId: pageData.pageId });
        _scheduleEraserTileRebuild(pageData);
      }
      _gestureUsedEraser = false;
      _lastGestureWasEraser = true;
      return;
    }

    if (action === 'lasso-resize') {
      endResizeSelection(pageData, state.selectionMoved);
      return;
    }

    if (action === 'lasso-drag') {
      endSelectionDrag(pageData, state.selectionMoved);
      return;
    }

    if (action === 'ink-commit') {
      forceFlushNow(pageData);
      clearPredictions(pageData, true);
      state.isDrawing = false;
      endInkStroke(pageData);
      return;
    }

    // Azioni distruttive annullate dal sistema operativo (palmo, tocco accidentale,
    // Scribble/gesture iPadOS-Android, shape/lasso interrotti): scarta senza salvare.
    cancelFlush();
    if (action === 'pending-shape') {
      state.pendingShape = null;
      syncShapePreviewLiveCallback();
    } else if (action === 'scribble') {
      cancelScribble();
    } else if (action === 'lasso-path') {
      state.lassoPath = [];
      flushLassoFrame(pageData);
    }

    const cancelledStroke = state.currentStroke;
    if (cancelledStroke && state.cadEnabled) cancelPendingCadDimension();
    if (isInputDiagRecording() && cancelledStroke?._diagStrokeId) {
      const ptCount = cancelledStroke.points?.length || 0;
      const outcome = `pointercancel:${action}`;
      recordDiagStrokeEnd({ strokeId: cancelledStroke._diagStrokeId, pointCount: ptCount, outcome });
      activeInkTiming()?.timeline.event('pointerCancel', performance.now(), {
        strokeId: cancelledStroke._diagStrokeId,
        action,
        points: ptCount
      });
    }
    state.currentStroke = null;
    resetLiveOverlayStrokeStyles();
    clearOverlay(pageData);
    clearPredictions(pageData, true);
  } finally {
    state.isDrawing = false;
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    state._penEraserActive = false;
    _gestureUsedEraser = false;
    if (action !== 'eraser') _lastGestureWasEraser = false;
    syncBodyInkCursorClass();
    resetLastValidPenPressure();
    resetSelectionDragState();
    resetPointPool();
    invalidateStrokeRect();
    setRenderWorkerDrawingPaused(false);
  }
}

export function abortCurrentDrawing() {
  _clearPendingUnpressedMoves();
  clearHoverBuffer();
  _cancelLassoLongPress();
  hidePasteContextMenu();
  emit('editor:dock-drawing-hidden', { hidden: false });
  if (state.pendingShape) finalizePendingShape();
  hideEraserCursor();
  notifyPenLift();
  cancelFlush();
  cancelEraserFrame();
  const currPage = state.currentPageForPointer || state.pages[state.activePageIndex];
  if (state.activeTool === 'text' && state.isDrawing) {
    if (state.currentPointerId !== null && state.currentPageForPointer) {
      try { state.currentPageForPointer.wrapper.releasePointerCapture(state.currentPointerId); } catch {}
    }
    state.isDrawing = false;
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    endTextPointer(currPage);
  }
  if (state.isResizingSelection) {
    if (state.currentPointerId !== null && state.currentPageForPointer) {
      try { state.currentPageForPointer.wrapper.releasePointerCapture(state.currentPointerId); } catch {}
    }
    if (getPageSurfaceElement(currPage)) endResizeSelection(currPage, state.selectionMoved, { skipMenuReveal: true });
    state.currentPointerId = null;
    state.currentPageForPointer = null;
  } else if (state.isDraggingSelection) {
    if (state.currentPointerId !== null && state.currentPageForPointer) {
      try { state.currentPageForPointer.wrapper.releasePointerCapture(state.currentPointerId); } catch {}
    }
    if (getPageSurfaceElement(currPage)) endSelectionDrag(currPage, state.selectionMoved, { skipMenuReveal: true });
    state.currentPointerId = null;
    state.currentPageForPointer = null;
  }
  if (state.isDrawing || state.currentStroke) {
    if (_gestureUsedEraser && consumeEraserModified()) {
      pushHistory();
      scheduleSave({ pageId: currPage?.pageId });
    }
    if (state.currentPointerId !== null && state.currentPageForPointer) {
      try { state.currentPageForPointer.wrapper.releasePointerCapture(state.currentPointerId); } catch {}
    }
    state.isDrawing = false;
    state.currentStroke = null;
    state.currentPointerId = null;
    state.currentPageForPointer = null;
    clearSelection();
    resetScribbleState();
    resetLiveOverlayStrokeStyles();
    const curr = state.pages[state.activePageIndex];
    const pagesToClear = curr && currPage && curr !== currPage ? [currPage, curr] : [curr || currPage];
    for (const p of pagesToClear) {
      if (getPageSurfaceElement(p)) {
        clearOverlay(p);
        clearPredictions(p, true);
      }
    }
    viewportCompositor.renderNow({ allowSyncTransient: true });
  }
  state._penEraserActive = false;
  syncBodyInkCursorClass();
  _gestureUsedEraser = false;
  _lastGestureWasEraser = false;
  resetLastValidPenPressure();
  flushLassoFrame(currPage);
  resetSelectionDragState();
  resetPointPool();
  invalidateStrokeRect();
  setRenderWorkerDrawingPaused(false);
}