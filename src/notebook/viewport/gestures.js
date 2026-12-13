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
  resolveWheelScaleWithSnap,
  resolveWebkitGestureScale
} from './zoom-snap.js';
import {
  createPalmRejectionTracker,
  resolvePalmRejectionPolicy,
  isPenPointerType,
  isPalmContact,
  isTouchInHandedPalmZone,
  shouldCommitPinch,
  PAN_RECENT_PALM_ROLLBACK_MS,
  PINCH_MIN_INITIAL_DIST
} from './palm-rejection.js';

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
  return resolvePalmRejectionPolicy(state.palmRejectionLevel, state.platform.isIOS);
}

export function isViewportPenBlocking(now = (typeof performance !== 'undefined' ? performance.now() : Date.now())) {
  return Boolean(state.isDrawing || _palmTracker.isPenBlockingTouches(now, state.palmRejectionLevel));
}

export function shouldBlockEdgeTouchForPalm(e, now = (typeof performance !== 'undefined' ? performance.now() : Date.now())) {
  if (!e) return false;
  if (_isPenEvent(e)) return true;
  if (isViewportPenBlocking(now)) return true;
  if (e.pointerType !== 'touch' || state.palmRejection === false) return false;
  const policy = _getPalmPolicy();
  if (policy.isPenOnly) return true;
  if (isPalmContact(e, state.platform.isIOS, policy.level)) return true;
  const lastPen = _palmTracker.getLastPenPos();
  if (lastPen && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
    const zone = isTouchInHandedPalmZone({
      clientX: e.clientX,
      clientY: e.clientY,
      width: e.width || 0,
      height: e.height || 0,
      handedness: state.settings?.handedness || 'right',
      level: policy.level,
      isIOS: state.platform.isIOS,
      lastPenPos: lastPen,
      lastPenPosTime: lastPen.time,
      now,
      hasSeenPen: Boolean(state.platform?.hasSeenPen),
      viewportRect: null,
      pointerCount: 1
    });
    if (zone.blocked) return true;
  }
  return false;
}

let _panStartTime = 0;
let _gestureStartTime = 0;
let _gestureOriginTransform = { x: 0, y: 0, scale: 1 };
let _gestureOriginFitAnchored = false;
let _gestureStartedInPalmZone = false;
let _panCommitted = false;
let _pinchCommitted = false;
let _pinchBreakoutLocked = false;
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
let _startedAtBottom = false;
let _scrollDecisionMade = false;
let _scrollAxisLocked = false;

let _momentumRaf = null;
let _momentumVelX = 0;
let _momentumVelY = 0;
let _momentumLastTime = 0;
const _velocitySamples = [];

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
  if (_scrollAxisLocked || (probe.bounds && probe.bounds.isLockedCentered)) vx = 0;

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
  applyTransform();

  _momentumRaf = requestAnimationFrame(_momentumStep);
}

// ============================================================
// RESET / ROLLBACK
// ============================================================

function _cancelCurrentGesture(rollbackPosition) {
  if (rollbackPosition) {
    if ((viewport.isPinching && _pinchCommitted) || (viewport.isPanning && _panCommitted)) {
      viewport.x = _gestureOriginTransform.x;
      viewport.y = _gestureOriginTransform.y;
      viewport.scale = _gestureOriginTransform.scale;
      viewport.fitWidthAnchored = _gestureOriginFitAnchored;
      applyTransform(false);
    }
  }
  viewport.isPanning = false;
  viewport.isPinching = false;
  _panCommitted = false;
  _pinchCommitted = false;
  _gestureStartedInPalmZone = false;
  _pinchBreakoutLocked = false;
  _webkitGestureActive = false;
  _webkitGestureBreakoutLocked = false;
  _startedAtBottom = false;
  _scrollDecisionMade = false;
  _scrollAxisLocked = false;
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
    if (state.isDrawing ||
        _palmTracker.isPenBlockingTouches(now, state.palmRejectionLevel) ||
        (state.palmRejection && _getPalmPolicy().isPenOnly)) {
      _webkitGestureActive = false;
      return;
    }
    _cancelTouchLongPress();
    hideSelectionStylePopover();
    hidePasteContextMenu();
    _cancelMomentum();
    if (viewport.activePointers.size === 0) {
      _gestureStartTime = now;
      _gestureOriginTransform = { x: viewport.x, y: viewport.y, scale: viewport.scale };
      _gestureOriginFitAnchored = Boolean(viewport.fitWidthAnchored);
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
    if (state.isDrawing ||
        _palmTracker.isPenBlockingTouches(now, state.palmRejectionLevel) ||
        (state.palmRejection && _getPalmPolicy().isPenOnly)) {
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
        startScale: _webkitGestureStartTransform.scale,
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
        { deferCompositor: true }
      );

      if (resolved.snappedNow || resolved.brokeOutNow) {
        _webkitGestureAnchorRatio = (Number.isFinite(e.scale) && e.scale > 0) ? e.scale : 1;
        _webkitGestureStartTransform = { x: viewport.x, y: viewport.y, scale: viewport.scale };
        _webkitGesturePivot = { x: currentPivot.x, y: currentPivot.y };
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
    _webkitGestureActive = false;
    _webkitGestureBreakoutLocked = false;
    _lastWebkitGestureTs = performance.now();
    if (viewport.activePointers.size < 2) {
      viewport.isPinching = false;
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
      isPanning: viewport.isPanning,
      isPinching: viewport.isPinching,
      panCommitted: _panCommitted,
      pinchCommitted: _pinchCommitted,
      gestureStartTime: _gestureStartTime,
      now,
      originTransform: _gestureOriginTransform,
      currentTransform: { x: viewport.x, y: viewport.y, scale: viewport.scale },
      level: state.palmRejectionLevel,
      startedInPalmZone: _gestureStartedInPalmZone
    });
    _clearTouchPointers(viewportEl);
    _cancelCurrentGesture(shouldRollback);
  };

  const _handlePenProximity = (e, mode = 'hover') => {
    if (!_isPenEvent(e)) return;
    const now = performance.now();
    const pos = (Number.isFinite(e.clientX) && Number.isFinite(e.clientY))
      ? { x: e.clientX, y: e.clientY }
      : null;
    if (pos) {
      _lastCursorClientX = pos.x;
      _lastCursorClientY = pos.y;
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
    if (isPasteContextMenuOpen() && !e.target?.closest?.('#pasteContextMenu')) {
      hidePasteContextMenu();
    }
    if (!e.target?.closest?.('#selectionStylePopover, #selectionStyleBtn')) {
      hideSelectionStylePopover();
    }

    if (_isPenEvent(e)) {
      _cancelTouchLongPress();
      _cancelMomentum();
      _resetVelocitySamples();
      _scrollAxisLocked = false;
      _scrollDecisionMade = false;
      _startedAtBottom = false;

      _rollbackOnPenArrival(performance.now());
      return;
    }

    if (e.pointerType === 'mouse' && e.button !== 0) return;

    if (e.target && e.target.closest &&
        e.target.closest('.text-box-editor-wrap, #textSelectionMenu, #pasteContextMenu')) {
      return;
    }

    if (state.activeTool === 'text') {
      if (e.pointerType === 'mouse' && e.target?.closest?.('.page-wrapper')) {
        return;
      }
      if (e.pointerType === 'touch' && viewport.activePointers.size === 0 && canStartTextDragOnTouch(e)) {
        return;
      }
    }

    if (state.activeTool === 'lasso' && e.pointerType === 'touch' &&
        viewport.activePointers.size === 0 && canStartLassoDragOnTouch(e)) {
      return;
    }

    const now = performance.now();
    const policy = _getPalmPolicy();
    const vpRect = viewportEl.getBoundingClientRect();
    const handedness = state.settings?.handedness === 'left' ? 'left' : 'right';
    const hasSeenPen = Boolean(state.platform?.hasSeenPen);
    const nextPointerCount = viewport.activePointers.size + 1;

    const touchEval = _palmTracker.evaluateTouchDown(e, {
      now,
      palmRejection: state.palmRejection,
      isDrawing: state.isDrawing,
      level: policy.level,
      handedness,
      hasSeenPen,
      viewportRect: vpRect,
      pointerCount: nextPointerCount,
      pointerType: e.pointerType
    });
    if (!touchEval.allow) {
      if (viewport.activePointers.size === 1 && viewport.isPanning && !_panCommitted &&
          touchEval.reason === 'palm-contact') {
        _cancelCurrentGesture(false);
        _clearTouchPointers(viewportEl);
      }
      return;
    }

    _cancelMomentum();
    _resetVelocitySamples();
    _scrollAxisLocked = false;
    _scrollDecisionMade = false;

    if (!state.isDrawing && !viewport.isPanning && !viewport.isPinching && viewport.activePointers.size > 0) {
      for (const [id, ptr] of viewport.activePointers) {
        if (ptr.fingerWriting && !isPenPointerType(ptr.pointerType)) {
          viewport.activePointers.delete(id);
        }
      }
    }

    const hadPointers = viewport.activePointers.size > 0;
    viewport.activePointers.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      pointerType: e.pointerType,
      width: e.width || 0,
      height: e.height || 0,
      fingerWriting: !!state.fingerWriting
    });

    if (!hadPointers) {
      _gestureStartTime = now;
      _gestureOriginTransform = { x: viewport.x, y: viewport.y, scale: viewport.scale };
      _gestureOriginFitAnchored = Boolean(viewport.fitWidthAnchored);
      _gestureStartedInPalmZone = e.pointerType === 'touch' && isTouchInHandedPalmZone({
        clientX: e.clientX,
        clientY: e.clientY,
        width: e.width || 0,
        height: e.height || 0,
        handedness,
        level: policy.level,
        isIOS: state.platform.isIOS,
        lastPenPos: _palmTracker.getLastPenPos(),
        lastPenPosTime: _palmTracker.getLastPenPos()?.time || 0,
        now,
        viewportRect: vpRect,
        pointerCount: 1
      }).blocked;
    }

    const count = viewport.activePointers.size;

    if (count >= 3) {
      _cancelTouchLongPress();
      _palmTracker.blockGesturesUntil(now + policy.gestureBlockCooldownMs);
      _cancelCurrentGesture(true);
      _clearTouchPointers(viewportEl);
      return;
    }

    if (count === 1) {
      if (state.fingerWriting) {
        return;
      }

      viewport.isPanning = true;
      _panCommitted = false;
      _pinchCommitted = false;
      viewport.panStart = { x: e.clientX, y: e.clientY };
      viewport.panStartTransform = { x: viewport.x, y: viewport.y };
      _panStartTime = now;
      _pushVelocitySample(e.clientX, e.clientY);

      const c0 = clampViewport(viewport.x, viewport.y);
      _startedAtBottom = !!(c0.bounds &&
        Math.abs(viewport.y - c0.bounds.minY) < 2);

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
            if (viewport.activePointers.size !== 1 || !viewport.isPanning || _panCommitted || viewport.isPinching || state.isDrawing) {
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

      if (initDist < PINCH_MIN_INITIAL_DIST || initDist > policy.pinchMaxInitialDist) {
        viewport.activePointers.delete(e.pointerId);
        try { viewportEl.releasePointerCapture(e.pointerId); } catch {}
        if (initDist > policy.pinchMaxInitialDist && isPalmContact(e, state.platform.isIOS, policy.level) && !_panCommitted) {
          _palmTracker.blockGesturesUntil(now + policy.palmCooldownMs);
          _cancelCurrentGesture(false);
          _clearTouchPointers(viewportEl);
        }
        return;
      }

      viewport.isPanning = false;
      _panCommitted = false;
      viewport.isPinching = true;
      _pinchCommitted = false;
      _pinchBreakoutLocked = false;
      _startedAtBottom = false;
      hideSelectionStylePopover();
      hidePasteContextMenu();
      abortCurrentDrawing();

      viewport.pinchStartDist = initDist;
      viewport.pinchStartCenter = {
        x: (_tmpP0.x + _tmpP1.x) / 2,
        y: (_tmpP0.y + _tmpP1.y) / 2
      };
      viewport.pinchStartTransform = { x: viewport.x, y: viewport.y, scale: viewport.scale };

      try { viewportEl.setPointerCapture(e.pointerId); } catch {}
      return;
    }
  };

  // ----------------------------------------------------------
  // POINTER MOVE
  // ----------------------------------------------------------
  const onPointerMove = (e) => {
    if (_isPenEvent(e)) return;
    const now = performance.now();
    const policy = _getPalmPolicy();
    if (state.isDrawing || _palmTracker.isPenBlockingTouches(now, policy.level)) {
      _cancelMomentum();
      _rollbackOnPenArrival(now);
      _clearTouchPointers(viewportEl);
      return;
    }
    if (_palmTracker.isGestureBlocked(now)) return;

    const ptr = viewport.activePointers.get(e.pointerId);
    if (!ptr) return;

    if (state.palmRejection && e.pointerType === 'touch') {
      if (policy.isPenOnly) {
        _cancelTouchLongPress();
        _cancelCurrentGesture(true);
        _clearTouchPointers(viewportEl);
        return;
      }
      const isPalmNow = isPalmContact(e, state.platform.isIOS, policy.level);
      const canRollbackRecentPan = _panCommitted && !viewport.isPinching &&
        (now - _panStartTime) <= PAN_RECENT_PALM_ROLLBACK_MS;
      if ((!_panCommitted && !_pinchCommitted) || canRollbackRecentPan) {
        let rejectPalm = isPalmNow;
        if (!rejectPalm && policy.isStrict && !_panCommitted && viewport.activePointers.size === 1) {
          const lastPen = _palmTracker.getLastPenPos();
          const zone = isTouchInHandedPalmZone({
            clientX: e.clientX,
            clientY: e.clientY,
            width: e.width || 0,
            height: e.height || 0,
            handedness: state.settings?.handedness === 'left' ? 'left' : 'right',
            level: policy.level,
            isIOS: state.platform.isIOS,
            lastPenPos: lastPen,
            lastPenPosTime: lastPen?.time || 0,
            now,
            viewportRect: viewportEl.getBoundingClientRect(),
            pointerCount: viewport.activePointers.size
          });
          rejectPalm = zone.blocked;
        }
        if (rejectPalm) {
          _cancelTouchLongPress();
          _palmTracker.blockGesturesUntil(now + policy.palmCooldownMs);
          _cancelCurrentGesture(canRollbackRecentPan);
          _clearTouchPointers(viewportEl);
          return;
        }
      }
    }

    ptr.x = e.clientX;
    ptr.y = e.clientY;
    ptr.width = e.width || ptr.width;
    ptr.height = e.height || ptr.height;

    if (viewport.isPanning && viewport.activePointers.size === 1) {
      e.preventDefault();

      const dxRaw = e.clientX - viewport.panStart.x;
      const dyRaw = e.clientY - viewport.panStart.y;

      if (!_panCommitted) {
        if (Math.hypot(dxRaw, dyRaw) < policy.panStartThresholdPx) return;
        _panCommitted = true;
        _cancelTouchLongPress();
        hideSelectionStylePopover();
        hidePasteContextMenu();
      }

      _pushVelocitySample(e.clientX, e.clientY);

      if (!_scrollDecisionMade) {
        const { vx, vy } = _computeFlingVelocity();
        const speed = Math.hypot(vx, vy);
        const absVx = Math.abs(vx);
        const absVy = Math.abs(vy);

        if (speed >= SCROLL_ENTER_SPEED &&
            absVy > absVx * SCROLL_AXIS_DOMINANCE &&
            absVx < SCROLL_MAX_CROSS_SPEED) {
          _scrollAxisLocked = true;
          _scrollDecisionMade = true;
          viewport.panStartTransform.x = viewport.x;
          viewport.panStart.x = e.clientX;
        } else {
          const elapsed = performance.now() - _panStartTime;
          const dist = Math.hypot(
            e.clientX - viewport.panStart.x,
            e.clientY - viewport.panStart.y
          );
          if (elapsed > SCROLL_DECISION_WINDOW_MS || dist > SCROLL_DECISION_WINDOW_PX) {
            _scrollDecisionMade = true;
          }
        }
      }

      const dx = e.clientX - viewport.panStart.x;
      const dy = e.clientY - viewport.panStart.y;
      const probe = clampViewport(viewport.x, viewport.y);
      const lockX = _scrollAxisLocked || Boolean(probe.bounds && probe.bounds.isLockedCentered);
      const effectiveDx = lockX ? 0 : dx;
      const effectiveDy = dy;

      const rawX = viewport.panStartTransform.x + effectiveDx;
      const rawY = viewport.panStartTransform.y + effectiveDy;
      const c = clampViewport(rawX, rawY);
      viewport.x = c.x;
      viewport.y = c.y;
      applyTransform();

      if (_startedAtBottom && c.clampY < 0) {
        const pullY = -c.clampY;
        state.pullOverscrollY = pullY;
        showPullIndicator(pullY >= PULL_THRESHOLD);
      } else {
        state.pullOverscrollY = 0;
        hidePullIndicator();
      }

    } else if (viewport.isPinching && viewport.activePointers.size === 2) {
      e.preventDefault();
      if (!_readTwoPointers()) return;

      const currentDist = Math.hypot(_tmpP1.x - _tmpP0.x, _tmpP1.y - _tmpP0.y);
      _pinchCenter.x = (_tmpP0.x + _tmpP1.x) / 2;
      _pinchCenter.y = (_tmpP0.y + _tmpP1.y) / 2;

      if (!_pinchCommitted) {
        if (!shouldCommitPinch(viewport.pinchStartDist, viewport.pinchStartCenter, currentDist, _pinchCenter, policy.level)) {
          return;
        }
        _pinchCommitted = true;
        viewport.pinchStartDist = currentDist;
        viewport.pinchStartCenter = { x: _pinchCenter.x, y: _pinchCenter.y };
        viewport.pinchStartTransform = { x: viewport.x, y: viewport.y, scale: viewport.scale };
        return;
      }

      if (viewport.pinchStartDist > 0) {
        if (state.zoomLocked) {
          applyPinchTransform(
            viewport.pinchStartCenter,
            viewport.pinchStartTransform,
            _pinchCenter,
            viewport.pinchStartTransform.scale
          );
          return;
        }

        const factor = currentDist / viewport.pinchStartDist;
        const rawScale = Math.min(
          Math.max(viewport.pinchStartTransform.scale * factor, viewport.minScale),
          viewport.maxScale
        );
        const metrics = getViewportFitWidthMetrics();
        if (metrics) {
          const resolved = resolvePinchScaleWithSnap({
            rawScale,
            startScale: viewport.pinchStartTransform.scale,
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
            viewport.pinchStartCenter,
            viewport.pinchStartTransform,
            _pinchCenter,
            resolved.scale
          );

          if (resolved.snappedNow || resolved.brokeOutNow) {
            viewport.pinchStartDist = currentDist;
            viewport.pinchStartCenter = { x: _pinchCenter.x, y: _pinchCenter.y };
            viewport.pinchStartTransform = {
              x: viewport.x,
              y: viewport.y,
              scale: viewport.scale
            };
          }
        } else {
          viewport.fitWidthAnchored = false;
          applyPinchTransform(
            viewport.pinchStartCenter,
            viewport.pinchStartTransform,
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
    if (_isPenEvent(e)) {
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

    viewport.activePointers.delete(e.pointerId);
    try { viewportEl.releasePointerCapture(e.pointerId); } catch {}

    if (viewport.activePointers.size === 0) {
      const shouldAddPage = _panCommitted && _startedAtBottom && state.pullOverscrollY >= PULL_THRESHOLD;
      const wasQuickTap = viewport.isPanning && !_panCommitted &&
        (performance.now() - _panStartTime) < 350 && e.type !== 'pointercancel';

      state.pullOverscrollY = 0;
      hidePullIndicator();

      const wasPanning = viewport.isPanning && _panCommitted;
      const wasPinching = viewport.isPinching && _pinchCommitted;
      viewport.isPanning = false;
      viewport.isPinching = false;
      _panCommitted = false;
      _pinchCommitted = false;

      if (shouldAddPage) {
        addNewPage();
        _resetVelocitySamples();
        _scrollAxisLocked = false;
        _scrollDecisionMade = false;
        _startedAtBottom = false;
        return;
      }

      if (wasQuickTap && state.activeTool === 'text' &&
          (e.pointerType === 'touch' || (e.pointerType === 'mouse' && !e.target?.closest?.('.page-wrapper')))) {
        handleTextTapAtClientPoint(e.clientX, e.clientY);
      }

      if (wasPanning) {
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
          scheduleResolutionRefresh({ immediate: true });
          updateActivePageFromViewport({ immediate: true });
        }
      } else if (wasPinching) {
        scheduleResolutionRefresh({ immediate: true });
        updateActivePageFromViewport({ immediate: true });
      }

      _resetVelocitySamples();
      _scrollAxisLocked = false;
      _scrollDecisionMade = false;
      _startedAtBottom = false;
      return;
    }

    if (viewport.activePointers.size === 1 && viewport.isPinching) {
      const wasPinchCommitted = _pinchCommitted;
      viewport.isPinching = false;
      _pinchCommitted = false;

      if (!state.fingerWriting) {
        const remaining = viewport.activePointers.values().next().value;
        if (remaining) {
          viewport.isPanning = true;
          _panCommitted = wasPinchCommitted;
          viewport.panStart = { x: remaining.x, y: remaining.y };
          viewport.panStartTransform = { x: viewport.x, y: viewport.y };
          _panStartTime = performance.now();
          _resetVelocitySamples();
          _pushVelocitySample(remaining.x, remaining.y);
        }
      } else if (wasPinchCommitted) {
        scheduleResolutionRefresh({ immediate: true });
        updateActivePageFromViewport({ immediate: true });
      }
      _startedAtBottom = false;
    }
  };

  viewportEl.addEventListener('pointerdown', onPointerDown, { capture: true });
  viewportEl.addEventListener('pointermove', onPointerMove, { capture: true, passive: false });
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
    if (state.isDrawing || _palmTracker.isPenBlockingTouches(now, state.palmRejectionLevel)) {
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
      const pivot = { x: e.clientX, y: e.clientY };
      applyPinchTransform(
        pivot,
        { x: viewport.x, y: viewport.y, scale: viewport.scale },
        pivot,
        newScale,
        { deferCompositor: true }
      );
    } else {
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