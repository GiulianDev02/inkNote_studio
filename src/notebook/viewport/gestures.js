/**
 * @module features/viewport/gestures
 *
 * GESTURE VIEWPORT — pan (1 dito), pinch (2 dita), wheel, pull-to-add-page.
 */

import { state, viewport } from '../../shared/core/state.js';
import { PULL_THRESHOLD } from '../render/canvas-helpers.js';
import { getPullIndicatorIconSvg } from '../../shared/ui-components/ui-icons.js';
import { getScrollSensitivity } from '../../shared/core/app-settings.js';
import { abortCurrentDrawing } from '../tools/dispatcher.js';
import { rollbackLastQuickTapDot } from '../tools/ink.js';
import { activeInkTiming } from '../ink-engine/input-diagnostics.js';
import {
  addNewPage,
  scheduleResolutionRefresh,
  updateActivePageFromViewport
} from '../editor/pages.js';
import {
  canStartTextDragOnTouch, handleTextTapAtClientPoint
} from '../tools/text.js';
import {
  canStartLassoDragOnTouch,
  hideSelectionStylePopover,
  hasLassoClipboard,
  showPasteContextMenu,
  hidePasteContextMenu,
  isPasteContextMenuOpen
} from '../tools/selection/lazo.js';
import {
  applyTransform, applyPinchTransform,
  clampViewport, invalidateClampCache,
  getViewportFitWidthMetrics
} from './transform.js';
import {
  resolvePinchScaleWithSnap,
  resolvePinchReleaseSnap,
  resolveWheelScaleWithSnap,
  resolveWebkitGestureScale
} from './zoom-snap.js';
import {
  createPalmRejectionTracker,
  resolvePalmRejectionPolicy,
  isPenPointerType,
  isPalmContact,
  isTouchInHandedPalmZone,
  isPointInDominantRestCorner,
  evaluateActivePanPalmGuard,
  shouldDelayPanCommitInPalmZone,
  shouldDelayPinchCommit,
  evaluatePalmAreaGrowth,
  evaluateTwoFingerPinchPair,
  evaluateThirdTouchDuringPinch,
  shouldCommitPinch,
  PAN_RECENT_PALM_ROLLBACK_MS,
  PAN_ROLLBACK_MAX_DISPLACEMENT_PX,
  PINCH_MIN_INITIAL_DIST
} from './palm-rejection.js';
import {
  createViewportGestureMachine,
  computePinchMidpoint,
  computeDoubleTapZoomScale,
  DOUBLE_TAP_ZOOM_MAX_INTERVAL_MS,
  DOUBLE_TAP_ZOOM_MAX_DIST_PX,
  DOUBLE_TAP_ZOOM_COMMIT_PX
} from './gesture-state.js';
import {
  FINGER_WRITING_PINCH_MIN_INITIAL_DIST,
  canAbortTouchDrawingForPinch,
  shouldPreserveTouchMoveDuringDrawing,
  shouldPruneOrphanFingerWritingPointer,
  shouldPruneStaleTouchPointer,
  shouldEnforcePinchMaxInitialDist
} from './finger-writing-gestures.js';

// ============================================================
// COSTANTI — SCROLL AXIS LOCK
// ============================================================

const SCROLL_DECISION_WINDOW_MS = 400;
const SCROLL_DECISION_WINDOW_PX = 80;
const SCROLL_ENTER_SPEED = 1.0;
const SCROLL_AXIS_DOMINANCE = 2.5;
const SCROLL_MAX_CROSS_SPEED = 0.8;

// ============================================================
// COSTANTI — MOMENTUM
// ============================================================

const MOMENTUM_FRICTION_PER_MS = 0.997;
const MOMENTUM_VELOCITY_BOOST = 1.15;
const MOMENTUM_MIN_FLING_VELOCITY = 0.08;
const MOMENTUM_STOP_VELOCITY = 0.02;
const VELOCITY_SAMPLE_COUNT = 6;
const VELOCITY_SAMPLE_WINDOW_MS = 100;
const MOMENTUM_SPEED_BASE = 2.0;
const MOMENTUM_SPEED_SLOPE = 0.30;
const MOMENTUM_SPEED_MAX = 8.0;
const MOMENTUM_SPEED_BOOST_MAX = 2.8;

// ============================================================
// STATO MODULO
// ============================================================

const _palmTracker = createPalmRejectionTracker({ isIOS: state.platform.isIOS });

function _getPalmPolicy() {
  return resolvePalmRejectionPolicy(state.platform.isIOS);
}

export function isViewportPenBlocking(now = (typeof performance !== 'undefined' ? performance.now() : Date.now())) {
  return Boolean(state.isDrawing || _palmTracker.isPenBlockingTouches(now));
}

export function shouldBlockEdgeTouchForPalm(e, now = (typeof performance !== 'undefined' ? performance.now() : Date.now())) {
  if (!e) return false;
  if (_isPenEvent(e)) return true;
  if (isViewportPenBlocking(now)) return true;
  if (e.pointerType !== 'touch' || state.palmRejection === false) return false;
  const isIOS = Boolean(state.platform.isIOS);
  const handedness = state.settings?.handedness === 'left' ? 'left' : 'right';
  const lastPen = _palmTracker.getLastPenPos();
  if (isPalmContact(e, isIOS)) return true;
  if (lastPen && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
    const zone = isTouchInHandedPalmZone({
      clientX: e.clientX,
      clientY: e.clientY,
      width: e.width || 0,
      height: e.height || 0,
      handedness,
      isIOS,
      lastPenPos: lastPen,
      lastPenPosTime: lastPen.time,
      lastPenEndTime: _palmTracker.getLastPenEndTime(),
      now,
      viewportRect: null,
      pointerCount: 1
    });
    if (zone.blocked) return true;
  }
  return false;
}

const _gestureMachine = createViewportGestureMachine();

let _pinchBreakoutLocked = false;
let _dtzBreakoutLocked = false;
let _lastQuickTap = null;
let _pendingFingerTap = null;
let _webkitGestureActive = false;
let _webkitGestureBreakoutLocked = false;
let _webkitGestureAnchorRatio = 1;
let _webkitGestureStartTransform = { x: 0, y: 0, scale: 1 };
let _webkitGesturePivot = { x: 0, y: 0 };
let _lastWebkitGestureTs = 0;
let _lastCursorClientX = null;
let _lastCursorClientY = null;
let _wheelBreakoutAccum = 0;
let _wheelSnapCooldownUntil = 0;
let _wheelLastZoomTs = 0;

function _isDoubleTapZoomEnabledForEvent(e) {
  return Boolean(
    e &&
    e.pointerType === 'touch' &&
    state.platform?.viewportClass === 'phone' &&
    !state.zoomLocked &&
    state.utilityMode !== 'laser'
  );
}

function _resetDoubleTapTracking() {
  _lastQuickTap = null;
  _pendingFingerTap = null;
}

function _syncViewportGestureFields() {
  viewport.isPanning = _gestureMachine.isPanningState;
  viewport.isGestureSettling =
    _gestureMachine.mode === 'reanchoring' ||
    _gestureMachine.mode === 'pan-pending' ||
    _gestureMachine.mode === 'double-tap-zoom-pending';
  viewport.isPinching = _gestureMachine.isPinchingState || _gestureMachine.isDoubleTapZoomCommitted || _webkitGestureActive;
  viewport.panStart = { x: _gestureMachine.panStart.x, y: _gestureMachine.panStart.y };
  viewport.panStartTransform = {
    x: _gestureMachine.panStartTransform.x,
    y: _gestureMachine.panStartTransform.y
  };
  viewport.pinchStartDist = _gestureMachine.pinchStartDist;
  viewport.pinchStartCenter = {
    x: _gestureMachine.pinchStartCenter.x,
    y: _gestureMachine.pinchStartCenter.y
  };
  viewport.pinchStartTransform = {
    x: _gestureMachine.pinchStartTransform.x,
    y: _gestureMachine.pinchStartTransform.y,
    scale: _gestureMachine.pinchStartTransform.scale
  };
}

let _momentumRaf = null;
let _momentumVelX = 0;
let _momentumVelY = 0;
let _momentumLastTime = 0;
const _velocitySamples = [];
let _wheelScrollEndTimer = null;

function _clearWheelScrollTimer() {
  if (_wheelScrollEndTimer !== null) {
    clearTimeout(_wheelScrollEndTimer);
    _wheelScrollEndTimer = null;
  }
  viewport.isWheelScrolling = false;
}

function _scheduleWheelScrollEnd() {
  viewport.isWheelScrolling = true;
  if (_wheelScrollEndTimer !== null) {
    clearTimeout(_wheelScrollEndTimer);
  }
  _wheelScrollEndTimer = setTimeout(() => {
    _wheelScrollEndTimer = null;
    viewport.isWheelScrolling = false;
    activeInkTiming()?.timeline?.endViewportGesture(performance.now());
    scheduleResolutionRefresh({ immediate: true });
    updateActivePageFromViewport({ immediate: true });
  }, 140);
}

// Oggetti riusati nel hot path per evitare allocazioni GC ad ogni pointermove
const _pinchCenter = { x: 0, y: 0 };
let _tmpP0 = null;
let _tmpP1 = null;

const TOUCH_LONG_PRESS_PASTE_MS = 480;
let _touchLongPress = null;

function _cancelTouchLongPress() {
  if (!_touchLongPress) return;
  clearTimeout(_touchLongPress.timer);
  _touchLongPress = null;
}

function _findPageDataFromTarget(target) {
  const wrapper = target?.closest?.('.page-wrapper');
  if (!wrapper) return null;
  if (wrapper.dataset.pageId) {
    const byId = state.pages.find(p => p && p.pageId === wrapper.dataset.pageId);
    if (byId) return byId;
  }
  if (wrapper.dataset.index != null) {
    return state.pages[parseInt(wrapper.dataset.index, 10)] || null;
  }
  return null;
}

// ============================================================
// HELPER
// ============================================================

function _isPenEvent(e) {
  return isPenPointerType(e.pointerType);
}

function _readTwoPointers() {
  _tmpP0 = null;
  _tmpP1 = null;
  for (const pt of viewport.activePointers.values()) {
    if (_tmpP0 === null) _tmpP0 = pt;
    else {
      _tmpP1 = pt;
      break;
    }
  }
  return _tmpP0 !== null && _tmpP1 !== null;
}

function _clearTouchPointers(viewportEl) {
  for (const [id, ptr] of viewport.activePointers) {
    if (!isPenPointerType(ptr.pointerType)) {
      viewport.activePointers.delete(id);
      try { viewportEl.releasePointerCapture(id); } catch {}
    }
  }
}

// ============================================================
// MOMENTUM
// ============================================================

function _cancelMomentum() {
  if (_momentumRaf !== null) {
    cancelAnimationFrame(_momentumRaf);
    _momentumRaf = null;
  }
  _momentumVelX = 0;
  _momentumVelY = 0;
  _momentumLastTime = 0;
  viewport.isMomentum = false;
  activeInkTiming()?.timeline?.endViewportGesture(performance.now());
}

function _pushVelocitySample(x, y) {
  _velocitySamples.push({ x, y, t: performance.now() });
  while (_velocitySamples.length > VELOCITY_SAMPLE_COUNT) _velocitySamples.shift();
}

function _resetVelocitySamples() {
  _velocitySamples.length = 0;
}

function _computeFlingVelocity() {
  if (_velocitySamples.length < 2) return { vx: 0, vy: 0 };
  const now = performance.now();
  let firstIdx = 0;
  for (let i = 0; i < _velocitySamples.length; i++) {
    if (now - _velocitySamples[i].t <= VELOCITY_SAMPLE_WINDOW_MS) {
      firstIdx = i;
      break;
    }
  }
  const first = _velocitySamples[firstIdx];
  const last = _velocitySamples[_velocitySamples.length - 1];
  const dt = last.t - first.t;
  if (dt < 1) return { vx: 0, vy: 0 };
  return {
    vx: (last.x - first.x) / dt,
    vy: (last.y - first.y) / dt
  };
}

function _computeSpeedBoost(speed) {
  if (speed <= MOMENTUM_SPEED_BASE) return 1.0;
  const over = Math.min(speed, MOMENTUM_SPEED_MAX) - MOMENTUM_SPEED_BASE;
  return Math.min(MOMENTUM_SPEED_BOOST_MAX, 1 + over * MOMENTUM_SPEED_SLOPE);
}

function _startMomentum(vx, vy) {
  const probe = clampViewport(viewport.x, viewport.y);
  if (_gestureMachine.scrollAxisLocked || (probe.bounds && probe.bounds.isLockedCentered)) vx = 0;

  const speed = Math.hypot(vx, vy);
  const speedBoost = _computeSpeedBoost(speed);
  const userSensitivity = getScrollSensitivity();
  const totalBoost = MOMENTUM_VELOCITY_BOOST * speedBoost * userSensitivity;

  _momentumVelX = vx * totalBoost;
  _momentumVelY = vy * totalBoost;
  _momentumLastTime = 0;

  if (Math.hypot(_momentumVelX, _momentumVelY) < MOMENTUM_MIN_FLING_VELOCITY) {
    _cancelMomentum();
    return;
  }

  viewport.isMomentum = true;
  if (_momentumRaf === null) {
    _momentumRaf = requestAnimationFrame(_momentumStep);
  }
}

function _momentumStep(now) {
  _momentumRaf = null;

  if (_momentumLastTime === 0) _momentumLastTime = now;
  const dt = Math.min(now - _momentumLastTime, 32);
  _momentumLastTime = now;

  const decay = Math.pow(MOMENTUM_FRICTION_PER_MS, dt);
  _momentumVelX *= decay;
  _momentumVelY *= decay;

  if (Math.abs(_momentumVelX) < MOMENTUM_STOP_VELOCITY &&
      Math.abs(_momentumVelY) < MOMENTUM_STOP_VELOCITY) {
    _cancelMomentum();
    const c = clampViewport(viewport.x, viewport.y);
    if (c.x !== viewport.x || c.y !== viewport.y) {
      viewport.x = c.x;
      viewport.y = c.y;
      applyTransform(true);
    }
    scheduleResolutionRefresh({ immediate: true });
    updateActivePageFromViewport({ immediate: true });
    return;
  }

  viewport.x += _momentumVelX * dt;
  viewport.y += _momentumVelY * dt;

  const c = clampViewport(viewport.x, viewport.y);
  if (c.x !== viewport.x) _momentumVelX = 0;
  if (c.y !== viewport.y) _momentumVelY = 0;
  viewport.x = c.x;
  viewport.y = c.y;
  applyTransform(false, { deferCompositor: true });

  _momentumRaf = requestAnimationFrame(_momentumStep);
}

// ============================================================
// RESET / ROLLBACK
// ============================================================

function _cancelCurrentGesture(rollbackPosition) {
  _cancelMomentum();
  _clearWheelScrollTimer();
  if (rollbackPosition) {
    // Un pan può aver già mosso il foglio prima che il secondo contatto
    // lo trasformi in un pinch ancora in attesa di conferma.
    const origin = _gestureMachine.originTransform;
    const recentPair = state.palmRejection && _gestureMachine.mode === 'pinch-pending' &&
      !_gestureMachine.hadCommittedPinch && performance.now() - _gestureMachine.gestureStartTime < PAN_RECENT_PALM_ROLLBACK_MS;
    if ((recentPair || _gestureMachine.isPanCommitted || _gestureMachine.isPinchCommitted || _gestureMachine.isDoubleTapZoomCommitted) &&
        (viewport.x !== origin.x || viewport.y !== origin.y || viewport.scale !== origin.scale ||
         viewport.fitWidthAnchored !== _gestureMachine.originFitAnchored)) {
      viewport.x = origin.x;
      viewport.y = origin.y;
      viewport.scale = origin.scale;
      viewport.fitWidthAnchored = _gestureMachine.originFitAnchored;
      applyTransform(false);
    }
  }
  _gestureMachine.reset();
  _pinchBreakoutLocked = false;
  _dtzBreakoutLocked = false;
  _resetDoubleTapTracking();
  _webkitGestureActive = false;
  _webkitGestureBreakoutLocked = false;
  _syncViewportGestureFields();
  state.pullOverscrollY = 0;
  hidePullIndicator();
}

// ============================================================
// SETUP
// ============================================================

export function setupViewportGestures() {
  const viewportEl = document.getElementById('viewport');

  window.addEventListener('resize', invalidateClampCache);

  const onAppBackgrounded = () => {
    _cancelTouchLongPress();
    hidePasteContextMenu();
    hideSelectionStylePopover();
    _palmTracker.resetAll();
    viewport.activePointers.clear();
    _cancelCurrentGesture(false);
    abortCurrentDrawing();
  };
  window.addEventListener('blur', onAppBackgrounded);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) onAppBackgrounded();
  });
  window.addEventListener('inknote:sidebar-swipe-committed', () => {
    _cancelTouchLongPress();
    hidePasteContextMenu();
    hideSelectionStylePopover();
    _cancelCurrentGesture(true);
    _clearTouchPointers(viewportEl);
    abortCurrentDrawing();
  });

  // Safari/iPadOS/macOS WKWebView:
  // - blocca zoom nativo del browser su #viewport
  // - gestisce GestureEvent (pinch su trackpad MacBook) evitando doppio zoom su iPadOS 2-dita
  const preventNativeGesture = (e) => e.preventDefault();
  const resolveWebkitPivot = (e) => {
    if (e && Number.isFinite(e.clientX) && Number.isFinite(e.clientY) && (e.clientX !== 0 || e.clientY !== 0)) {
      return { x: e.clientX, y: e.clientY };
    }
    if (Number.isFinite(_lastCursorClientX) && Number.isFinite(_lastCursorClientY)) {
      return { x: _lastCursorClientX, y: _lastCursorClientY };
    }
    const rect = viewportEl?.getBoundingClientRect?.();
    if (rect && rect.width > 0 && rect.height > 0) {
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
    return { x: 0, y: 0 };
  };

  viewportEl.addEventListener('gesturestart', (e) => {
    e.preventDefault();
    if (viewport.activePointers.size >= 2) return;
    const now = performance.now();
    if (state.isDrawing || _palmTracker.isPenBlockingTouches(now)) {
      _webkitGestureActive = false;
      return;
    }
    _cancelTouchLongPress();
    hideSelectionStylePopover();
    hidePasteContextMenu();
    _cancelMomentum();
    if (viewport.activePointers.size === 0) {
      _gestureMachine.beginGestureRoot({
        transform: { x: viewport.x, y: viewport.y, scale: viewport.scale },
        fitAnchored: Boolean(viewport.fitWidthAnchored),
        now
      });
    }
    _webkitGestureActive = true;
    _webkitGestureBreakoutLocked = false;
    _webkitGestureAnchorRatio = (Number.isFinite(e.scale) && e.scale > 0) ? e.scale : 1;
    _webkitGestureStartTransform = { x: viewport.x, y: viewport.y, scale: viewport.scale };
    _webkitGesturePivot = resolveWebkitPivot(e);
    _lastWebkitGestureTs = now;
    viewport.isPinching = true;
  }, { passive: false });

  viewportEl.addEventListener('gesturechange', (e) => {
    e.preventDefault();
    if (viewport.activePointers.size >= 2) {
      _webkitGestureActive = false;
      return;
    }
    const now = performance.now();
    if (state.isDrawing || _palmTracker.isPenBlockingTouches(now)) {
      _webkitGestureActive = false;
      _webkitGestureBreakoutLocked = false;
      if (viewport.activePointers.size < 2) viewport.isPinching = false;
      return;
    }
    if (!_webkitGestureActive) {
      _webkitGestureActive = true;
      _webkitGestureBreakoutLocked = false;
      _webkitGestureAnchorRatio = (Number.isFinite(e.scale) && e.scale > 0) ? e.scale : 1;
      _webkitGestureStartTransform = { x: viewport.x, y: viewport.y, scale: viewport.scale };
      _webkitGesturePivot = resolveWebkitPivot(e);
      _lastWebkitGestureTs = now;
      viewport.isPinching = true;
      return;
    }
    _lastWebkitGestureTs = now;
    if (state.zoomLocked) return;

    const rawScale = resolveWebkitGestureScale({
      gestureScale: e.scale,
      anchorGestureScale: _webkitGestureAnchorRatio,
      anchorScale: _webkitGestureStartTransform.scale,
      minScale: viewport.minScale,
      maxScale: viewport.maxScale
    });
    const currentPivot = resolveWebkitPivot(e);
    const metrics = getViewportFitWidthMetrics();
    if (metrics) {
      const resolved = resolvePinchScaleWithSnap({
        rawScale,
        prevScale: viewport.scale,
        fitWidthScale: metrics.fitWidthScale,
        viewportWidth: metrics.viewportWidth,
        anchored: Boolean(viewport.fitWidthAnchored),
        breakoutLocked: _webkitGestureBreakoutLocked,
        minScale: viewport.minScale,
        maxScale: viewport.maxScale
      });
      viewport.fitWidthAnchored = resolved.anchored;
      _webkitGestureBreakoutLocked = resolved.breakoutLocked;

      applyPinchTransform(
        _webkitGesturePivot,
        _webkitGestureStartTransform,
        currentPivot,
        resolved.scale,
        { deferCompositor: true, snapFitEdges: resolved.anchored }
      );
      if (resolved.brokeOutNow && Number.isFinite(e.scale) && e.scale > 0) {
        _webkitGestureAnchorRatio = e.scale;
        _webkitGestureStartTransform = { x: viewport.x, y: viewport.y, scale: resolved.scale };
        _webkitGesturePivot = currentPivot;
      }
    } else {
      viewport.fitWidthAnchored = false;
      applyPinchTransform(
        _webkitGesturePivot,
        _webkitGestureStartTransform,
        currentPivot,
        rawScale,
        { deferCompositor: true }
      );
    }
  }, { passive: false });

  const finishWebkitGesture = (e) => {
    e.preventDefault();
    if (!_webkitGestureActive) return;
    const hadBreakoutLock = _webkitGestureBreakoutLocked;
    _webkitGestureActive = false;
    _webkitGestureBreakoutLocked = false;
    _lastWebkitGestureTs = performance.now();
    if (viewport.activePointers.size < 2) {
      viewport.isPinching = false;
      activeInkTiming()?.timeline?.endViewportGesture(performance.now());
    }
    const metrics = getViewportFitWidthMetrics();
    if (metrics && !state.zoomLocked) {
      const relSnap = resolvePinchReleaseSnap({
        currentScale: viewport.scale,
        fitWidthScale: metrics.fitWidthScale,
        viewportWidth: metrics.viewportWidth,
        anchored: Boolean(viewport.fitWidthAnchored),
        breakoutLocked: hadBreakoutLock,
        minScale: viewport.minScale,
        maxScale: viewport.maxScale
      });
      viewport.fitWidthAnchored = relSnap.anchored;
      if (relSnap.snapped || relSnap.anchored) {
        const pivot = resolveWebkitPivot(e);
        applyPinchTransform(
          pivot,
          { x: viewport.x, y: viewport.y, scale: viewport.scale },
          pivot,
          relSnap.scale,
          { animate: relSnap.snapped, snapFitEdges: true }
        );
      }
    }
    scheduleResolutionRefresh({ immediate: true });
    updateActivePageFromViewport({ immediate: true });
  };
  viewportEl.addEventListener('gestureend', finishWebkitGesture, { passive: false });
  viewportEl.addEventListener('gesturecancel', finishWebkitGesture, { passive: false });

  if (state.platform.isIOS) {
    viewportEl.addEventListener('touchmove', preventNativeGesture, { passive: false });
  }

  // ----------------------------------------------------------
  // PEN TRACKING
  // ----------------------------------------------------------

  const _rollbackOnPenArrival = (now) => {
    _cancelTouchLongPress();
    if (!viewport.isPanning && !viewport.isPinching) return;
    const shouldRollback = _palmTracker.shouldRollbackGestureOnPenArrival({
      isPanning: _gestureMachine.isPanningState,
      isPinching: _gestureMachine.isPinchingState,
      panCommitted: _gestureMachine.isPanCommitted,
      pinchCommitted: _gestureMachine.isPinchCommitted,
      gestureStartTime: _gestureMachine.gestureStartTime,
      now,
      originTransform: _gestureMachine.originTransform,
      currentTransform: { x: viewport.x, y: viewport.y, scale: viewport.scale },
      startedInPalmZone: _gestureMachine.startedInPalmZone
    });
    _clearTouchPointers(viewportEl);
    _cancelCurrentGesture(shouldRollback);
  };

  const _handlePenProximity = (e, mode = 'hover') => {
    if (!_isPenEvent(e)) return;
    if (state.utilityMode === 'hand') return;
    const now = performance.now();
    const pos = (Number.isFinite(e.clientX) && Number.isFinite(e.clientY))
      ? { x: e.clientX, y: e.clientY }
      : null;
    if (pos) {
      _lastCursorClientX = pos.x;
      _lastCursorClientY = pos.y;
    }
    const isRealPenContact = mode === 'down' || (typeof e.buttons === 'number' && (e.buttons & 1) !== 0) || (Number.isFinite(e.pressure) && e.pressure > 0);
    // Su iPadOS (Apple Pencil hover), un pacchetto hover non premuto arrivato mentre
    // l'utente sta già scorrendo intenzionalmente con un dito non deve attivare penInRange
    // né annullare il pan/pinch in corso.
    if (!isRealPenContact && (_gestureMachine.isPanCommitted || _gestureMachine.isPinchCommitted)) {
      return;
    }

    if (mode === 'down') _palmTracker.onPenDown(now, pos);
    else if (mode === 'enter') _palmTracker.onPenEnter(now, pos);
    else _palmTracker.onPenHoverMove(now, pos);

    _cancelMomentum();
    _cancelTouchLongPress();
    if (viewport.isPanning || viewport.isPinching) {
      _rollbackOnPenArrival(now);
    } else if (viewport.activePointers.size > 0) {
      _clearTouchPointers(viewportEl);
    }
  };

  window.addEventListener('pointerover', (e) => {
    if (_isPenEvent(e)) _handlePenProximity(e, 'enter');
  }, { capture: true, passive: true });

  window.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'touch' && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
      _lastCursorClientX = e.clientX;
      _lastCursorClientY = e.clientY;
    }
    if (_isPenEvent(e)) _handlePenProximity(e, 'hover');
  }, { capture: true, passive: true });

  if (typeof window !== 'undefined' && 'onpointerrawupdate' in window) {
    window.addEventListener('pointerrawupdate', (e) => {
      if (state.settings?.useRawPointerUpdate !== true) return;
      if (_isPenEvent(e)) _handlePenProximity(e, 'hover');
    }, { capture: true, passive: true });
  }

  document.addEventListener('pointerleave', (e) => {
    if (e.target === document.documentElement && !e.relatedTarget && _isPenEvent(e)) {
      _palmTracker.onPenLeave(performance.now());
    }
  }, { passive: true });

  window.addEventListener('pointerout', (e) => {
    if (!e.relatedTarget && _isPenEvent(e)) {
      _palmTracker.onPenLeave(performance.now());
    }
  }, { capture: true, passive: true });

  window.addEventListener('pointercancel', (e) => {
    if (_isPenEvent(e)) {
      _palmTracker.onGlobalPenEnd(performance.now());
    }
  }, { capture: true, passive: true });

  window.addEventListener('pointerdown', (e) => {
    if (_isPenEvent(e)) _handlePenProximity(e, 'down');
  }, { capture: true, passive: true });

  // ----------------------------------------------------------
  // POINTER DOWN
  // ----------------------------------------------------------
  const onPointerDown = (e) => {
    if (e.target?.closest?.('.cad-scale-marker')) return;
    if (isPasteContextMenuOpen() && !e.target?.closest?.('#pasteContextMenu')) {
      hidePasteContextMenu();
    }
    if (!e.target?.closest?.('#selectionStylePopover, #selectionStyleBtn')) {
      hideSelectionStylePopover();
    }

    const isHandMode = state.utilityMode === 'hand';
    const isLaserMode = state.utilityMode === 'laser';

    if (!isHandMode && _isPenEvent(e)) {
      _cancelTouchLongPress();
      _cancelMomentum();
      _resetVelocitySamples();
      _rollbackOnPenArrival(performance.now());
      return;
    }

    if (e.pointerType === 'mouse' && e.button !== 0) return;

    if (e.target && e.target.closest &&
        e.target.closest('.text-box-editor-wrap, #textSelectionMenu, #pasteContextMenu')) {
      return;
    }

    if (isLaserMode) {
      if (e.pointerType === 'mouse') return;
      if (e.pointerType === 'touch' && !state.palmRejection) return;
    }

    if (!isHandMode && !isLaserMode && state.activeTool === 'text') {
      if (e.pointerType === 'mouse' && e.target?.closest?.('.page-wrapper')) {
        return;
      }
      if (e.pointerType === 'touch' && viewport.activePointers.size === 0 && canStartTextDragOnTouch(e)) {
        return;
      }
    }

    if (!isHandMode && !isLaserMode && state.activeTool === 'lasso' && e.pointerType === 'touch' &&
        viewport.activePointers.size === 0 && canStartLassoDragOnTouch(e)) {
      return;
    }

    const now = performance.now();
    const policy = _getPalmPolicy();
    const vpRect = viewportEl.getBoundingClientRect();
    const handedness = state.settings?.handedness === 'left' ? 'left' : 'right';
    const nextPointerCount = viewport.activePointers.size + 1;

    // Espulsione selettiva di un 3° contatto palmare/nocca durante pinch attivo a 2 dita
    if (viewport.activePointers.size >= 2 && (_gestureMachine.isPinchingState || viewport.isPinching)) {
      _readTwoPointers();
      const pinchMid = (_tmpP0 && _tmpP1) ? computePinchMidpoint(_tmpP0, _tmpP1) : null;
      const lastPen = _palmTracker.getLastPenPos();
      const thirdEval = state.palmRejection && e.pointerType === 'touch'
        ? evaluateThirdTouchDuringPinch({
            thirdContact: e,
            pinchMidpoint: pinchMid,
            handedness,
            isIOS: state.platform.isIOS,
            lastPenPos: lastPen,
            lastPenPosTime: lastPen?.time || 0,
            now,
            viewportRect: vpRect
          })
        : { action: 'cancel-gesture', reason: 'multi-finger-cancel' };

      if (thirdEval.action === 'drop-third') {
        _palmTracker.blockGesturesUntil(now + Math.min(120, policy.palmCooldownMs));
        return;
      }
      _cancelTouchLongPress();
      _palmTracker.blockGesturesUntil(now + policy.gestureBlockCooldownMs);
      _cancelCurrentGesture(true);
      _clearTouchPointers(viewportEl);
      return;
    }

    const allowMultiTouchDrawingAbort = canAbortTouchDrawingForPinch({
      fingerWriting: state.fingerWriting,
      pointerType: e.pointerType,
      pointerCount: nextPointerCount,
      activePointers: viewport.activePointers,
      penEraserActive: state._penEraserActive,
      penBlockingTouches: _palmTracker.isPenBlockingTouches(now)
    });

    const touchEval = isHandMode
      ? { allow: true, reason: null }
      : _palmTracker.evaluateTouchDown(e, {
          now,
          palmRejection: state.palmRejection,
          isDrawing: state.isDrawing,
          handedness,
          viewportRect: vpRect,
          pointerCount: nextPointerCount,
          pointerType: e.pointerType,
          allowMultiTouchDrawingAbort
        });
    if (!touchEval.allow) {
      if (viewport.activePointers.size === 1 && _gestureMachine.isPanningState && !_gestureMachine.isPanCommitted &&
          touchEval.reason === 'palm-contact') {
        _cancelCurrentGesture(false);
        _clearTouchPointers(viewportEl);
      }
      return;
    }

    _cancelMomentum();
    _resetVelocitySamples();

    if (!state.isDrawing && viewport.activePointers.size > 0) {
      let prunedAny = false;
      for (const [id, ptr] of viewport.activePointers) {
        const pruneFinger = !viewport.isPanning && !viewport.isPinching &&
          shouldPruneOrphanFingerWritingPointer({
            ptrId: id,
            ptr,
            eventPointerId: e.pointerId,
            isPrimary: Boolean(e.isPrimary),
            now
          });
        const pruneStale = shouldPruneStaleTouchPointer({
          ptrId: id,
          ptr,
          eventPointerId: e.pointerId,
          isPrimary: Boolean(e.isPrimary),
          now
        });
        if (pruneFinger || pruneStale) {
          viewport.activePointers.delete(id);
          prunedAny = true;
        }
      }
      if (prunedAny && viewport.activePointers.size === 0) {
        _gestureMachine.reset();
        _pinchBreakoutLocked = false;
        _dtzBreakoutLocked = false;
        _syncViewportGestureFields();
      }
    }

    const hadPointers = viewport.activePointers.size > 0;
    viewport.activePointers.set(e.pointerId, {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      initX: e.clientX,
      initY: e.clientY,
      width: e.width || 0,
      height: e.height || 0,
      initWidth: e.width || 0,
      initHeight: e.height || 0,
      downTime: now,
      inPalmZone: Boolean(touchEval.inZone),
      lastActivityTime: now,
      pointerType: e.pointerType,
      fingerWriting: !!state.fingerWriting
    });

    if (!hadPointers) {
      const lastPen = _palmTracker.getLastPenPos();
      const zoneEval = e.pointerType === 'touch'
        ? isTouchInHandedPalmZone({
            clientX: e.clientX,
            clientY: e.clientY,
            width: e.width || 0,
            height: e.height || 0,
            handedness,
            isIOS: state.platform.isIOS,
            lastPenPos: lastPen,
            lastPenPosTime: lastPen?.time || 0,
            lastPenEndTime: _palmTracker.getLastPenEndTime(),
            now,
            viewportRect: vpRect,
            pointerCount: 1
          })
        : { blocked: false, inZone: false };
      const inRestCorner = e.pointerType === 'touch' && isPointInDominantRestCorner({
        clientX: e.clientX,
        clientY: e.clientY,
        handedness,
        viewportRect: vpRect
      });
      _gestureMachine.beginGestureRoot({
        transform: { x: viewport.x, y: viewport.y, scale: viewport.scale },
        fitAnchored: Boolean(viewport.fitWidthAnchored),
        now,
        inPalmZone: Boolean(zoneEval.blocked || zoneEval.inZone),
        inRestCorner
      });
    }

    const count = viewport.activePointers.size;

    if (count === 1) {
      const canDoubleTapZoom = _isDoubleTapZoomEnabledForEvent(e);
      if (canDoubleTapZoom && _lastQuickTap &&
          (now - _lastQuickTap.time) <= DOUBLE_TAP_ZOOM_MAX_INTERVAL_MS &&
          Math.hypot(e.clientX - _lastQuickTap.x, e.clientY - _lastQuickTap.y) <= DOUBLE_TAP_ZOOM_MAX_DIST_PX) {
        _lastQuickTap = null;
        _pendingFingerTap = null;
        _dtzBreakoutLocked = false;
        _cancelTouchLongPress();
        _gestureMachine.beginDoubleTapZoom({
          x: e.clientX,
          y: e.clientY,
          transform: { x: viewport.x, y: viewport.y, scale: viewport.scale },
          now
        });
        _syncViewportGestureFields();
        if (isHandMode || !state.fingerWriting) {
          try { viewportEl.setPointerCapture(e.pointerId); } catch {}
        }
        return;
      }

      if (!isHandMode && state.fingerWriting) {
        if (canDoubleTapZoom) {
          _pendingFingerTap = {
            id: e.pointerId,
            x: e.clientX,
            y: e.clientY,
            time: now,
            moved: false
          };
        } else {
          _pendingFingerTap = null;
        }
        return;
      }
      _pendingFingerTap = null;

      if (isHandMode && typeof document !== 'undefined' && document.body) {
        document.body.classList.add('hand-mode-panning');
      }

      const c0 = clampViewport(viewport.x, viewport.y);
      const isAtBottom = !!(c0.bounds && Math.abs(viewport.y - c0.bounds.minY) < 2);
      _gestureMachine.beginSingleTouch({
        x: e.clientX,
        y: e.clientY,
        transform: { x: viewport.x, y: viewport.y },
        now,
        isAtBottom
      });
      _syncViewportGestureFields();
      _pushVelocitySample(e.clientX, e.clientY);

      if (e.pointerType === 'touch' && !state.editingTextBoxId && hasLassoClipboard()) {
        const targetPage = _findPageDataFromTarget(e.target);
        if (targetPage) {
          const pointerId = e.pointerId;
          const clientX = e.clientX;
          const clientY = e.clientY;
          _cancelTouchLongPress();
          const timer = setTimeout(() => {
            const active = _touchLongPress;
            _touchLongPress = null;
            if (!active) return;
            if (viewport.activePointers.size !== 1 || !_gestureMachine.isPanningState ||
                _gestureMachine.isPanCommitted || _gestureMachine.isPinchingState || state.isDrawing) {
              return;
            }
            if (!hasLassoClipboard() || state.editingTextBoxId) return;
            _cancelCurrentGesture(false);
            _clearTouchPointers(viewportEl);
            showPasteContextMenu({ clientX, clientY, pageData: targetPage });
          }, TOUCH_LONG_PRESS_PASTE_MS);
          _touchLongPress = { timer, pointerId, clientX, clientY };
        }
      }

      try { viewportEl.setPointerCapture(e.pointerId); } catch {}
      return;
    }

    if (count === 2) {
      _cancelTouchLongPress();
      if (!_readTwoPointers()) return;
      const initDist = Math.hypot(_tmpP1.x - _tmpP0.x, _tmpP1.y - _tmpP0.y);
      const minInitialDist = state.palmRejection
        ? PINCH_MIN_INITIAL_DIST
        : FINGER_WRITING_PINCH_MIN_INITIAL_DIST;

      const lastPen = _palmTracker.getLastPenPos();
      const pairEval = state.palmRejection
        ? evaluateTwoFingerPinchPair({
            p0: _tmpP0,
            p1: _tmpP1,
            dist: initDist,
            handedness,
            isIOS: state.platform.isIOS,
            lastPenPos: lastPen,
            lastPenPosTime: lastPen?.time || 0,
            now,
            viewportRect: vpRect
          })
        : { allow: true, reason: null };

      const exceedsMaxInitialDist = shouldEnforcePinchMaxInitialDist({
        palmRejection: state.palmRejection
      }) && !pairEval.allow && pairEval.reason === 'pinch-too-wide';

      if (initDist < minInitialDist || !pairEval.allow || exceedsMaxInitialDist) {
        viewport.activePointers.delete(e.pointerId);
        try { viewportEl.releasePointerCapture(e.pointerId); } catch {}
        // Se due impronte sono troppo vicine per un pinch, non lasciare
        // che la prima avvii da sola un pan mentre la mano si appoggia.
        const closeTouches = !isHandMode && state.palmRejection && initDist < minInitialDist &&
          _tmpP0.pointerType === 'touch' && _tmpP1.pointerType === 'touch';
        if ((!pairEval.allow || closeTouches) && !_gestureMachine.isPanCommitted) {
          _palmTracker.blockGesturesUntil(now + policy.palmCooldownMs);
          _cancelCurrentGesture(false);
          _clearTouchPointers(viewportEl);
        }
        return;
      }

      hideSelectionStylePopover();
      hidePasteContextMenu();
      abortCurrentDrawing();

      _pinchBreakoutLocked = false;
      _tmpP0.pinchX = _tmpP0.x;
      _tmpP0.pinchY = _tmpP0.y;
      _tmpP1.pinchX = _tmpP1.x;
      _tmpP1.pinchY = _tmpP1.y;
      _gestureMachine.beginPinch({
        p0: _tmpP0,
        p1: _tmpP1,
        dist: initDist,
        transform: { x: viewport.x, y: viewport.y, scale: viewport.scale }
      });
      _syncViewportGestureFields();

      for (const id of viewport.activePointers.keys()) {
        try { viewportEl.setPointerCapture(id); } catch {}
      }
      return;
    }
  };

  // ----------------------------------------------------------
  // POINTER MOVE
  // ----------------------------------------------------------
  const onPointerMove = (e) => {
    const isHandMode = state.utilityMode === 'hand';
    if (!isHandMode && _isPenEvent(e)) return;
    const now = performance.now();
    const policy = _getPalmPolicy();
    const penBlockingTouches = !isHandMode && _palmTracker.isPenBlockingTouches(now);
    if (penBlockingTouches) {
      _cancelMomentum();
      _rollbackOnPenArrival(now);
      _clearTouchPointers(viewportEl);
      return;
    }
    // Doppio tap + trascinamento verticale su smartphone (funziona anche con scrittura col dito)
    if (_gestureMachine.isDoubleTapZoomState && viewport.activePointers.size === 1) {
      const dtzPtr = viewport.activePointers.get(e.pointerId);
      if (dtzPtr) {
        dtzPtr.x = e.clientX;
        dtzPtr.y = e.clientY;
        dtzPtr.lastActivityTime = now;
        const dyFromStart = e.clientY - _gestureMachine.doubleTapZoomStartY;
        if (!_gestureMachine.isDoubleTapZoomCommitted) {
          if (Math.abs(dyFromStart) >= DOUBLE_TAP_ZOOM_COMMIT_PX) {
            e.preventDefault();
            _cancelTouchLongPress();
            hideSelectionStylePopover();
            hidePasteContextMenu();
            if (state.isDrawing || state.currentStroke) {
              abortCurrentDrawing();
            }
            const dtzPivotForRollback = _gestureMachine.doubleTapZoomPivot;
            rollbackLastQuickTapDot({
              clientX: dtzPivotForRollback.x,
              clientY: dtzPivotForRollback.y,
              now
            });
            _dtzBreakoutLocked = false;
            _gestureMachine.commitDoubleTapZoom({
              y: e.clientY,
              transform: { x: viewport.x, y: viewport.y, scale: viewport.scale }
            });
            _syncViewportGestureFields();
            try { viewportEl.setPointerCapture(e.pointerId); } catch {}
          }
          return;
        }

        e.preventDefault();
        if (state.zoomLocked) return;

        const invertDir = state.settings?.invertDoubleTapZoom === true;
        const startTr = _gestureMachine.doubleTapZoomStartTransform;
        const pivot = _gestureMachine.doubleTapZoomPivot;
        const rawScale = computeDoubleTapZoomScale({
          startScale: startTr.scale,
          anchorY: _gestureMachine.doubleTapZoomStartY,
          currentY: e.clientY,
          invertDirection: invertDir,
          minScale: viewport.minScale,
          maxScale: viewport.maxScale
        });
        const metrics = getViewportFitWidthMetrics();
        if (metrics) {
          const resolved = resolvePinchScaleWithSnap({
            rawScale,
            prevScale: viewport.scale,
            fitWidthScale: metrics.fitWidthScale,
            viewportWidth: metrics.viewportWidth,
            anchored: Boolean(viewport.fitWidthAnchored),
            breakoutLocked: _dtzBreakoutLocked,
            minScale: viewport.minScale,
            maxScale: viewport.maxScale
          });
          viewport.fitWidthAnchored = resolved.anchored;
          _dtzBreakoutLocked = resolved.breakoutLocked;

          applyPinchTransform(
            pivot,
            startTr,
            pivot,
            resolved.scale,
            { snapFitEdges: resolved.anchored }
          );
          if (resolved.brokeOutNow) {
            _gestureMachine.reanchorDoubleTapZoom({
              y: e.clientY,
              transform: { x: viewport.x, y: viewport.y, scale: resolved.scale }
            });
          }
        } else {
          viewport.fitWidthAnchored = false;
          applyPinchTransform(pivot, startTr, pivot, rawScale);
        }
        return;
      }
    }

    if (_pendingFingerTap && _pendingFingerTap.id === e.pointerId && !_pendingFingerTap.moved) {
      if (Math.hypot(e.clientX - _pendingFingerTap.x, e.clientY - _pendingFingerTap.y) > 12) {
        _pendingFingerTap.moved = true;
      }
    }

    if (state.isDrawing) {
      if (shouldPreserveTouchMoveDuringDrawing({
        fingerWriting: state.fingerWriting,
        pointerType: e.pointerType,
        isDrawing: state.isDrawing,
        penEraserActive: state._penEraserActive,
        penBlockingTouches
      })) {
        const activePtr = viewport.activePointers.get(e.pointerId);
        if (activePtr) {
          activePtr.x = e.clientX;
          activePtr.y = e.clientY;
          activePtr.width = e.width || activePtr.width;
          activePtr.height = e.height || activePtr.height;
          activePtr.lastActivityTime = now;
        }
        return;
      }
      _cancelMomentum();
      _rollbackOnPenArrival(now);
      _clearTouchPointers(viewportEl);
      return;
    }
    if (_palmTracker.isGestureBlocked(now)) return;

    const ptr = viewport.activePointers.get(e.pointerId);
    if (!ptr) return;

    const prevX = ptr.x;
    const prevY = ptr.y;
    ptr.x = e.clientX;
    ptr.y = e.clientY;
    ptr.width = e.width || ptr.width;
    ptr.height = e.height || ptr.height;
    ptr.lastActivityTime = now;

    if (!isHandMode && state.palmRejection && e.pointerType === 'touch') {
      // Rilassamento dinamico: i 2 puntatori di un pinch già confermato non vengono rigettati
      // per allargamento dei polpastrelli durante lo zoom.
      const protectPinchFingers = _gestureMachine.isPinchCommitted && viewport.activePointers.size === 2;
      const dispFromDown = Math.hypot(e.clientX - (ptr.initX ?? e.clientX), e.clientY - (ptr.initY ?? e.clientY));
      const panElapsedMs = Math.max(0, now - _gestureMachine.panStartTime);
      const pastPanGuardWindow = !_gestureMachine.isPinchingState &&
        _gestureMachine.isPanCommitted &&
        (dispFromDown >= PAN_ROLLBACK_MAX_DISPLACEMENT_PX || panElapsedMs > PAN_RECENT_PALM_ROLLBACK_MS);

      if (!protectPinchFingers && !pastPanGuardWindow) {
        const lastPen = _palmTracker.getLastPenPos();
        const zone = isTouchInHandedPalmZone({
          clientX: e.clientX,
          clientY: e.clientY,
          width: e.width || 0,
          height: e.height || 0,
          handedness: state.settings?.handedness === 'left' ? 'left' : 'right',
          isIOS: state.platform.isIOS,
          lastPenPos: lastPen,
          lastPenPosTime: lastPen?.time || 0,
          lastPenEndTime: _palmTracker.getLastPenEndTime(),
          now,
          viewportRect: viewportEl.getBoundingClientRect(),
          pointerCount: viewport.activePointers.size
        });
        const inRestZone = Boolean(zone.inZone || _gestureMachine.startedInRestCorner);

        if (_gestureMachine.isPinchingState && !_gestureMachine.isPinchCommitted) {
          if (isPalmContact(e, state.platform.isIOS, { inRestZone }) || evaluatePalmAreaGrowth({
            initWidth: ptr.initWidth, initHeight: ptr.initHeight,
            currWidth: ptr.width, currHeight: ptr.height,
            displacementPx: dispFromDown, elapsedMs: now - ptr.downTime,
            isIOS: state.platform.isIOS, inRestZone
          })) {
            _cancelTouchLongPress();
            _palmTracker.blockGesturesUntil(now + policy.palmCooldownMs);
            _cancelCurrentGesture(false);
            _clearTouchPointers(viewportEl);
            return;
          }
        } else if (!_gestureMachine.isPinchingState) {
          const guard = evaluateActivePanPalmGuard({
            contact: e,
            initWidth: ptr.initWidth || 0,
            initHeight: ptr.initHeight || 0,
            displacementPx: dispFromDown,
            elapsedSinceDownMs: Math.max(0, now - (ptr.downTime || now)),
            panCommitted: _gestureMachine.isPanCommitted,
            panElapsedMs,
            isIOS: state.platform.isIOS,
            inRestZone,
            zoneBlocked: Boolean(zone.inPenGrace)
          });
          if (guard.reject) {
            _cancelTouchLongPress();
            _palmTracker.blockGesturesUntil(now + policy.palmCooldownMs);
            _cancelCurrentGesture(guard.rollback);
            _clearTouchPointers(viewportEl);
            return;
          }
        }
      }
    }

    if (_gestureMachine.isPanningState && viewport.activePointers.size === 1) {
      e.preventDefault();

      if (_gestureMachine.isReanchoring) {
        const reanchorRes = _gestureMachine.evaluateReanchorMove({
          x: e.clientX,
          y: e.clientY,
          transform: { x: viewport.x, y: viewport.y }
        });
        if (!reanchorRes.committed) {
          return;
        }
        _syncViewportGestureFields();
        _resetVelocitySamples();
        _pushVelocitySample(e.clientX, e.clientY);
        return;
      }

      const dxRaw = e.clientX - _gestureMachine.panStart.x;
      const dyRaw = e.clientY - _gestureMachine.panStart.y;
      const rawDist = Math.hypot(dxRaw, dyRaw);

      if (!_gestureMachine.isPanCommitted) {
        if (rawDist < policy.panStartThresholdPx) return;
        if (!isHandMode && state.palmRejection && e.pointerType === 'touch' && shouldDelayPanCommitInPalmZone({
          startedInRestCorner: _gestureMachine.startedInRestCorner,
          startedInPalmZone: _gestureMachine.startedInPalmZone || ptr.inPalmZone,
          elapsedMs: Math.max(0, now - _gestureMachine.panStartTime),
          displacementPx: rawDist,
          isIOS: state.platform.isIOS
        })) {
          // Non riprodurre lo spostamento accumulato durante l'appoggio.
          ptr.panHeld = true;
          _cancelTouchLongPress();
          return;
        }
        const held = Boolean(ptr.panHeld);
        if (held) _resetVelocitySamples();
        _gestureMachine.commitPan({
          x: held ? prevX : e.clientX,
          y: held ? prevY : e.clientY,
          transform: { x: viewport.x, y: viewport.y },
          fromReanchor: held
        });
        _cancelTouchLongPress();
        hideSelectionStylePopover();
        hidePasteContextMenu();
      }

      _pushVelocitySample(e.clientX, e.clientY);

      const probe = clampViewport(viewport.x, viewport.y);
      const canHorizontalPan = !(probe.bounds && probe.bounds.isLockedCentered);

      if (!_gestureMachine.scrollDecisionMade) {
        const { vx, vy } = _computeFlingVelocity();
        const speed = Math.hypot(vx, vy);
        const absVx = Math.abs(vx);
        const absVy = Math.abs(vy);

        if (speed >= SCROLL_ENTER_SPEED &&
            absVy > absVx * SCROLL_AXIS_DOMINANCE &&
            absVx < SCROLL_MAX_CROSS_SPEED) {
          _gestureMachine.lockScrollVerticalAxis({
            x: e.clientX,
            currentTransformX: viewport.x
          });
        } else {
          const elapsed = now - _gestureMachine.panStartTime;
          const dist = Math.hypot(
            e.clientX - _gestureMachine.panStart.x,
            e.clientY - _gestureMachine.panStart.y
          );
          if (elapsed > SCROLL_DECISION_WINDOW_MS || dist > SCROLL_DECISION_WINDOW_PX) {
            _gestureMachine.markScrollDecisionMade();
          }
        }
      } else {
        _gestureMachine.maybeBreakoutHorizontalScroll({
          x: e.clientX,
          currentTransformX: viewport.x,
          canHorizontalPan
        });
      }

      const dx = e.clientX - _gestureMachine.panStart.x;
      const dy = e.clientY - _gestureMachine.panStart.y;
      const lockX = _gestureMachine.scrollAxisLocked || !canHorizontalPan;
      const effectiveDx = lockX ? 0 : dx;
      const effectiveDy = dy;

      const rawX = _gestureMachine.panStartTransform.x + effectiveDx;
      const rawY = _gestureMachine.panStartTransform.y + effectiveDy;
      const c = clampViewport(rawX, rawY);
      viewport.x = c.x;
      viewport.y = c.y;
      _syncViewportGestureFields();
      applyTransform();

      if (_gestureMachine.startedAtBottom && c.clampY < 0) {
        const pullY = -c.clampY;
        state.pullOverscrollY = pullY;
        showPullIndicator(pullY >= PULL_THRESHOLD);
      } else {
        state.pullOverscrollY = 0;
        hidePullIndicator();
      }

    } else if (_gestureMachine.isPinchingState && viewport.activePointers.size === 2) {
      e.preventDefault();
      if (!_readTwoPointers()) return;

      const currentDist = Math.hypot(_tmpP1.x - _tmpP0.x, _tmpP1.y - _tmpP0.y);
      _pinchCenter.x = (_tmpP0.x + _tmpP1.x) / 2;
      _pinchCenter.y = (_tmpP0.y + _tmpP1.y) / 2;

      if (!_gestureMachine.isPinchCommitted) {
        if (!shouldCommitPinch(
          _gestureMachine.pinchStartDist,
          _gestureMachine.pinchStartCenter,
          currentDist,
          _pinchCenter,
          state.platform.isIOS
        )) {
          return;
        }
        if (!isHandMode && state.palmRejection &&
            _tmpP0.pointerType === 'touch' && _tmpP1.pointerType === 'touch' &&
            shouldDelayPinchCommit(_tmpP0, _tmpP1, now)) return;
        _gestureMachine.commitPinch({
          dist: currentDist,
          center: _pinchCenter,
          transform: { x: viewport.x, y: viewport.y, scale: viewport.scale }
        });
        _syncViewportGestureFields();
        return;
      }

      if (_gestureMachine.pinchStartDist > 0) {
        if (state.zoomLocked) {
          applyPinchTransform(
            _gestureMachine.pinchStartCenter,
            _gestureMachine.pinchStartTransform,
            _pinchCenter,
            _gestureMachine.pinchStartTransform.scale
          );
          return;
        }

        const factor = currentDist / _gestureMachine.pinchStartDist;
        const rawScale = Math.min(
          Math.max(_gestureMachine.pinchStartTransform.scale * factor, viewport.minScale),
          viewport.maxScale
        );
        const metrics = getViewportFitWidthMetrics();
        if (metrics) {
          const resolved = resolvePinchScaleWithSnap({
            rawScale,
            prevScale: viewport.scale,
            fitWidthScale: metrics.fitWidthScale,
            viewportWidth: metrics.viewportWidth,
            anchored: Boolean(viewport.fitWidthAnchored),
            breakoutLocked: _pinchBreakoutLocked,
            minScale: viewport.minScale,
            maxScale: viewport.maxScale
          });
          viewport.fitWidthAnchored = resolved.anchored;
          _pinchBreakoutLocked = resolved.breakoutLocked;

          applyPinchTransform(
            _gestureMachine.pinchStartCenter,
            _gestureMachine.pinchStartTransform,
            _pinchCenter,
            resolved.scale,
            { snapFitEdges: resolved.anchored }
          );
          if (resolved.brokeOutNow) {
            _gestureMachine.reanchorPinch({
              dist: currentDist,
              center: _pinchCenter,
              transform: { x: viewport.x, y: viewport.y, scale: resolved.scale }
            });
            _syncViewportGestureFields();
          }
        } else {
          viewport.fitWidthAnchored = false;
          applyPinchTransform(
            _gestureMachine.pinchStartCenter,
            _gestureMachine.pinchStartTransform,
            _pinchCenter,
            rawScale
          );
        }
      }
    }
  };

  // ----------------------------------------------------------
  // POINTER END (globale su window per ripulire anche puntatori usciti da #viewport)
  // ----------------------------------------------------------
  const onPointerEnd = (e) => {
    const isHandMode = state.utilityMode === 'hand';
    if (!isHandMode && _isPenEvent(e)) {
      const now = performance.now();
      if (typeof Node !== 'undefined' && e.target instanceof Node && viewportEl.contains(e.target)) {
        _palmTracker.onPenUp(now);
      } else {
        _palmTracker.onGlobalPenEnd(now);
      }
      return;
    }
    _cancelTouchLongPress();
    if (!viewport.activePointers.has(e.pointerId)) return;

    const ended = viewport.activePointers.get(e.pointerId);
    viewport.activePointers.delete(e.pointerId);
    try { viewportEl.releasePointerCapture(e.pointerId); } catch {}

    const now = performance.now();

    if (viewport.activePointers.size === 0) {
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.remove('hand-mode-panning');
      }
      const wasDtzState = _gestureMachine.isDoubleTapZoomState;
      const wasDtzCommitted = _gestureMachine.isDoubleTapZoomCommitted;
      const hadDtzBreakoutLock = _dtzBreakoutLocked;
      const dtzPivot = _gestureMachine.doubleTapZoomPivot;
      const shouldAddPage = _gestureMachine.isPanCommitted &&
        _gestureMachine.startedAtBottom &&
        state.pullOverscrollY >= PULL_THRESHOLD;
      const wasQuickTap = _gestureMachine.isPanningState &&
        !ended.panHeld &&
        !_gestureMachine.isPanCommitted &&
        !_gestureMachine.hadCommittedPinch &&
        (now - _gestureMachine.panStartTime) < 350 &&
        e.type !== 'pointercancel';
      const pendingFinger = (_pendingFingerTap && _pendingFingerTap.id === e.pointerId)
        ? _pendingFingerTap
        : null;
      _pendingFingerTap = null;
      const wasQuickFingerTap = Boolean(
        pendingFinger &&
        !pendingFinger.moved &&
        e.type !== 'pointercancel' &&
        (now - pendingFinger.time) <= DOUBLE_TAP_ZOOM_MAX_INTERVAL_MS
      );

      state.pullOverscrollY = 0;
      hidePullIndicator();

      const wasPanning = _gestureMachine.isPanCommitted;
      const wasPinching = _gestureMachine.isPinchCommitted || _gestureMachine.hadCommittedPinch;
      const hadBreakoutLock = _pinchBreakoutLocked;
      const allowMomentum = _gestureMachine.shouldAllowMomentumOnRelease({ now });
      _gestureMachine.reset();
      _pinchBreakoutLocked = false;
      _dtzBreakoutLocked = false;
      _syncViewportGestureFields();

      if (wasDtzState) {
        if (wasDtzCommitted) {
          const metrics = getViewportFitWidthMetrics();
          if (metrics && !state.zoomLocked) {
            const relSnap = resolvePinchReleaseSnap({
              currentScale: viewport.scale,
              fitWidthScale: metrics.fitWidthScale,
              viewportWidth: metrics.viewportWidth,
              anchored: Boolean(viewport.fitWidthAnchored),
              breakoutLocked: hadDtzBreakoutLock,
              minScale: viewport.minScale,
              maxScale: viewport.maxScale
            });
            viewport.fitWidthAnchored = relSnap.anchored;
            if (relSnap.snapped || relSnap.anchored) {
              applyPinchTransform(
                dtzPivot,
                { x: viewport.x, y: viewport.y, scale: viewport.scale },
                dtzPivot,
                relSnap.scale,
                { animate: relSnap.snapped, snapFitEdges: true }
              );
            }
          }
          scheduleResolutionRefresh({ immediate: true });
          updateActivePageFromViewport({ immediate: true });
        }
        _resetVelocitySamples();
        return;
      }

      if (shouldAddPage) {
        _lastQuickTap = null;
        addNewPage();
        _resetVelocitySamples();
        return;
      }

      if ((wasQuickTap || wasQuickFingerTap) && _isDoubleTapZoomEnabledForEvent(e)) {
        _lastQuickTap = {
          x: e.clientX,
          y: e.clientY,
          time: now
        };
      } else if (!wasPinching && (wasPanning || e.type === 'pointercancel' || pendingFinger)) {
        _lastQuickTap = null;
      }

      if (wasQuickTap && state.activeTool === 'text' &&
          (e.pointerType === 'touch' || (e.pointerType === 'mouse' && !e.target?.closest?.('.page-wrapper')))) {
        handleTextTapAtClientPoint(e.clientX, e.clientY);
      }

      if (wasPinching) {
        _lastQuickTap = null;
        const metrics = getViewportFitWidthMetrics();
        if (metrics && !state.zoomLocked) {
          const relSnap = resolvePinchReleaseSnap({
            currentScale: viewport.scale,
            fitWidthScale: metrics.fitWidthScale,
            viewportWidth: metrics.viewportWidth,
            anchored: Boolean(viewport.fitWidthAnchored),
            breakoutLocked: hadBreakoutLock,
            minScale: viewport.minScale,
            maxScale: viewport.maxScale
          });
          viewport.fitWidthAnchored = relSnap.anchored;
          if (relSnap.snapped || relSnap.anchored) {
            applyPinchTransform(
              _pinchCenter,
              { x: viewport.x, y: viewport.y, scale: viewport.scale },
              _pinchCenter,
              relSnap.scale,
              { animate: relSnap.snapped, snapFitEdges: true }
            );
          }
        }
      }

      if (wasPanning && allowMomentum) {
        const { vx, vy } = _computeFlingVelocity();
        const speed = Math.hypot(vx, vy);

        if (speed >= MOMENTUM_MIN_FLING_VELOCITY) {
          _startMomentum(vx, vy);
        } else {
          const c = clampViewport(viewport.x, viewport.y);
          if (c.x !== viewport.x || c.y !== viewport.y) {
            viewport.x = c.x;
            viewport.y = c.y;
            applyTransform(true);
          }
          activeInkTiming()?.timeline?.endViewportGesture(performance.now());
          scheduleResolutionRefresh({ immediate: true });
          updateActivePageFromViewport({ immediate: true });
        }
      } else {
        const c = clampViewport(viewport.x, viewport.y);
        if (c.x !== viewport.x || c.y !== viewport.y) {
          viewport.x = c.x;
          viewport.y = c.y;
          applyTransform(true);
        }
        if (wasPanning || wasPinching) {
          activeInkTiming()?.timeline?.endViewportGesture(performance.now());
          scheduleResolutionRefresh({ immediate: true });
          updateActivePageFromViewport({ immediate: true });
        }
      }

      _resetVelocitySamples();
      return;
    }

    if (viewport.activePointers.size === 1 && _gestureMachine.isPinchingState) {
      const wasPinchCommitted = _gestureMachine.isPinchCommitted;
      if (!state.fingerWriting) {
        const remaining = viewport.activePointers.values().next().value;
        if (remaining) {
          remaining.panHeld = false;
          _gestureMachine.transitionPinchToSingleFinger({
            remaining,
            transform: { x: viewport.x, y: viewport.y },
            now
          });
          _syncViewportGestureFields();
          _resetVelocitySamples();
          if (wasPinchCommitted) {
            scheduleResolutionRefresh({ immediate: true });
          }
        }
      } else {
        const remaining = viewport.activePointers.values().next().value;
        if (remaining) {
          remaining.lastActivityTime = now;
        }
        _gestureMachine.finishPinchHoldSingleFinger();
        _syncViewportGestureFields();
        if (wasPinchCommitted) {
          scheduleResolutionRefresh({ immediate: true });
          updateActivePageFromViewport({ immediate: true });
        }
      }
    }
  };

  viewportEl.addEventListener('pointerdown', onPointerDown, { capture: true });
  viewportEl.addEventListener('pointermove', onPointerMove, { capture: true, passive: false });
  viewportEl.addEventListener('lostpointercapture', (e) => {
    if (e.target !== viewportEl) return;
    if (_isPenEvent(e)) return;
    if (!viewport.activePointers.has(e.pointerId)) return;
    onPointerEnd(e);
  });
  window.addEventListener('pointerup', onPointerEnd, { capture: true });
  window.addEventListener('pointercancel', onPointerEnd, { capture: true });

  // ----------------------------------------------------------
  // WHEEL
  // ----------------------------------------------------------
  viewportEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
      _lastCursorClientX = e.clientX;
      _lastCursorClientY = e.clientY;
    }
    const now = performance.now();
    if (state.isDrawing || _palmTracker.isPenBlockingTouches(now)) {
      _cancelTouchLongPress();
      _cancelMomentum();
      return;
    }
    _cancelTouchLongPress();
    hideSelectionStylePopover();
    hidePasteContextMenu();
    _cancelMomentum();
    if (e.ctrlKey) {
      if (_webkitGestureActive || (now - _lastWebkitGestureTs) < 120) return;
      if (state.zoomLocked) return;
      const clampedDelta = Math.max(-50, Math.min(50, e.deltaY));
      const zoomFactor = Math.exp(-clampedDelta * 0.01);
      const metrics = getViewportFitWidthMetrics();
      let newScale;
      if (metrics) {
        const resolved = resolveWheelScaleWithSnap({
          currentScale: viewport.scale,
          zoomFactor,
          deltaY: clampedDelta,
          fitWidthScale: metrics.fitWidthScale,
          viewportWidth: metrics.viewportWidth,
          anchored: Boolean(viewport.fitWidthAnchored),
          breakoutAccum: _wheelBreakoutAccum,
          now,
          cooldownUntil: _wheelSnapCooldownUntil,
          lastWheelTs: _wheelLastZoomTs,
          minScale: viewport.minScale,
          maxScale: viewport.maxScale
        });
        newScale = resolved.scale;
        viewport.fitWidthAnchored = resolved.anchored;
        _wheelBreakoutAccum = resolved.breakoutAccum;
        _wheelSnapCooldownUntil = resolved.cooldownUntil;
        _wheelLastZoomTs = now;
      } else {
        newScale = Math.min(
          Math.max(viewport.scale * zoomFactor, viewport.minScale),
          viewport.maxScale
        );
        viewport.fitWidthAnchored = false;
      }
      if (newScale === viewport.scale) return;
      _scheduleWheelScrollEnd();
      const pivot = { x: e.clientX, y: e.clientY };
      applyPinchTransform(
        pivot,
        { x: viewport.x, y: viewport.y, scale: viewport.scale },
        pivot,
        newScale,
        { deferCompositor: true, snapFitEdges: Boolean(viewport.fitWidthAnchored) }
      );
    } else {
      _scheduleWheelScrollEnd();
      const c0 = clampViewport(viewport.x, viewport.y);
      if (!(c0.bounds && c0.bounds.isLockedCentered)) {
        viewport.x -= e.deltaX;
      }
      viewport.y -= e.deltaY;
      const c = clampViewport(viewport.x, viewport.y);
      viewport.x = c.x;
      viewport.y = c.y;
      applyTransform(false, { deferCompositor: true });
    }
  }, { passive: false });
}

// ============================================================
// PULL INDICATOR
// ============================================================

function showPullIndicator(isReady) {
  const ind = document.getElementById('pullPageIndicator');
  const txt = document.getElementById('pullText');
  const icon = document.getElementById('pullIcon');
  if (!ind) return;
  ind.classList.remove('hidden');
  ind.classList.add('flex');
  if (isReady) {
    ind.classList.remove('bg-indigo-600', 'dark:bg-indigo-500');
    ind.classList.add('bg-emerald-600', 'dark:bg-emerald-500', 'scale-105');
    if (txt)  txt.innerText  = 'Rilascia per creare una nuova pagina!';
    if (icon) icon.innerHTML = getPullIndicatorIconSvg(true);
  } else {
    ind.classList.remove('bg-emerald-600', 'dark:bg-emerald-500', 'scale-105');
    ind.classList.add('bg-indigo-600', 'dark:bg-indigo-500');
    if (txt)  txt.innerText  = 'Scorri in su per aggiungere una nuova pagina...';
    if (icon) icon.innerHTML = getPullIndicatorIconSvg(false);
  }
}

function hidePullIndicator() {
  const ind = document.getElementById('pullPageIndicator');
  if (!ind) return;
  ind.classList.add('hidden');
  ind.classList.remove('flex');
}