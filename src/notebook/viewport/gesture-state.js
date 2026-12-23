/**
 * @module notebook/viewport/gesture-state
 *
 * Macchina a stati deterministica (zero DOM) per le gesture touch del viewport:
 *   - 'idle'
 *   - 'pan-pending'    (1 dito prima della soglia / finestra palm-zone)
 *   - 'panning'        (pan 1 dito attivo con eventuale scroll-axis breakout)
 *   - 'pinch-pending'  (2 dita prima della soglia pinch)
 *   - 'pinching'       (pinch 2 dita con centro focale ancorato sotto il punto medio)
 *   - 'reanchoring'             (transizione 2 -> 1 dito con zona morta di ri-ancoraggio anti-scatto e anti-fling)
 *   - 'double-tap-zoom-pending' (2° tap rapido su smartphone prima della soglia verticale)
 *   - 'double-tap-zoom'         (zoom 1 dito continuo stile Google Maps ancorato al punto del tap)
 */

export const PINCH_REANCHOR_DEADZONE_PX = 12;
export const PINCH_REANCHOR_FLING_COOLDOWN_MS = 140;
export const SCROLL_AXIS_BREAKOUT_PX = 24;
export const DOUBLE_TAP_ZOOM_MAX_INTERVAL_MS = 320;
export const DOUBLE_TAP_ZOOM_MAX_DIST_PX = 42;
export const DOUBLE_TAP_ZOOM_COMMIT_PX = 6;
export const DOUBLE_TAP_ZOOM_SENSITIVITY = 0.0085;

/**
 * Calcola la nuova scala per lo zoom 1 dito (doppio tap + trascinamento verticale).
 * Default (`invertDirection = false`, stile Google Maps): giù = zoom in, su = zoom out.
 */
export function computeDoubleTapZoomScale({
  startScale = 1,
  anchorY = 0,
  currentY = 0,
  invertDirection = false,
  sensitivity = DOUBLE_TAP_ZOOM_SENSITIVITY,
  minScale = 0.25,
  maxScale = 4
} = {}) {
  const baseScale = (Number.isFinite(startScale) && startScale > 0) ? startScale : 1;
  const dy = (Number.isFinite(currentY) ? currentY : 0) - (Number.isFinite(anchorY) ? anchorY : 0);
  const signedDy = invertDirection ? -dy : dy;
  const raw = baseScale * Math.exp(signedDy * sensitivity);
  const minS = (Number.isFinite(minScale) && minScale > 0) ? minScale : 0.25;
  const maxS = (Number.isFinite(maxScale) && maxScale >= minS) ? maxScale : 4;
  return Math.min(Math.max(raw, minS), maxS);
}

/**
 * Riconosce un puntino lasciato da un tap rapido (es. 1° tap del doppio tap + zoom
 * in modalità scrittura col dito), così da poterlo rimuovere senza toccare veri tratti.
 */
export function isQuickTapDotStroke(stroke, {
  maxSpanScreenPx = 14,
  maxPoints = 10,
  maxDurationMs = 360,
  durationMs = null
} = {}) {
  if (!stroke || stroke.isShape) return false;
  const pts = stroke.points;
  if (!Array.isArray(pts) || pts.length < 1 || pts.length > maxPoints) return false;
  if (Number.isFinite(durationMs) && durationMs > maxDurationMs) return false;

  const p0 = pts[0];
  if (!p0 || !Number.isFinite(p0.x) || !Number.isFinite(p0.y)) return false;
  const scale = (Number.isFinite(stroke.captureScale) && stroke.captureScale > 0)
    ? stroke.captureScale
    : 1;
  const maxSpanPage = maxSpanScreenPx / scale;
  let maxDist = 0;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
    const d = Math.hypot(p.x - p0.x, p.y - p0.y);
    if (d > maxDist) maxDist = d;
    if (maxDist > maxSpanPage) return false;
  }
  return true;
}

function _clonePoint(pt) {
  return {
    x: Number.isFinite(pt?.x) ? pt.x : 0,
    y: Number.isFinite(pt?.y) ? pt.y : 0
  };
}

function _cloneTransform(tr) {
  return {
    x: Number.isFinite(tr?.x) ? tr.x : 0,
    y: Number.isFinite(tr?.y) ? tr.y : 0,
    scale: (Number.isFinite(tr?.scale) && tr.scale > 0) ? tr.scale : 1
  };
}

export function computePinchMidpoint(p0, p1) {
  const x0 = Number.isFinite(p0?.x) ? p0.x : 0;
  const y0 = Number.isFinite(p0?.y) ? p0.y : 0;
  const x1 = Number.isFinite(p1?.x) ? p1.x : x0;
  const y1 = Number.isFinite(p1?.y) ? p1.y : y0;
  return {
    x: (x0 + x1) / 2,
    y: (y0 + y1) / 2
  };
}

export function createViewportGestureMachine() {
  let mode = 'idle';
  let gestureStartTime = 0;
  let originTransform = { x: 0, y: 0, scale: 1 };
  let originFitAnchored = false;
  let startedInPalmZone = false;
  let startedInRestCorner = false;

  let panStart = { x: 0, y: 0 };
  let panStartTransform = { x: 0, y: 0 };
  let panStartTime = 0;
  let startedAtBottom = false;

  let reanchorOrigin = { x: 0, y: 0 };
  let reanchorTime = 0;
  let hadCommittedPinch = false;

  let pinchStartDist = 0;
  let pinchStartCenter = { x: 0, y: 0 };
  let pinchStartTransform = { x: 0, y: 0, scale: 1 };

  let scrollDecisionMade = false;
  let scrollAxisLocked = false;
  let scrollLockAnchorX = 0;

  let doubleTapZoomPivot = { x: 0, y: 0 };
  let doubleTapZoomStartY = 0;
  let doubleTapZoomStartTransform = { x: 0, y: 0, scale: 1 };

  function reset() {
    mode = 'idle';
    gestureStartTime = 0;
    originTransform = { x: 0, y: 0, scale: 1 };
    originFitAnchored = false;
    startedInPalmZone = false;
    startedInRestCorner = false;

    panStart = { x: 0, y: 0 };
    panStartTransform = { x: 0, y: 0 };
    panStartTime = 0;
    startedAtBottom = false;

    reanchorOrigin = { x: 0, y: 0 };
    reanchorTime = 0;
    hadCommittedPinch = false;

    pinchStartDist = 0;
    pinchStartCenter = { x: 0, y: 0 };
    pinchStartTransform = { x: 0, y: 0, scale: 1 };

    scrollDecisionMade = false;
    scrollAxisLocked = false;
    scrollLockAnchorX = 0;

    doubleTapZoomPivot = { x: 0, y: 0 };
    doubleTapZoomStartY = 0;
    doubleTapZoomStartTransform = { x: 0, y: 0, scale: 1 };
  }

  function beginGestureRoot({ transform, fitAnchored = false, now = 0, inPalmZone = false, inRestCorner = false }) {
    gestureStartTime = now;
    originTransform = _cloneTransform(transform);
    originFitAnchored = Boolean(fitAnchored);
    startedInPalmZone = Boolean(inPalmZone);
    startedInRestCorner = Boolean(inRestCorner);
    hadCommittedPinch = false;
  }

  function beginSingleTouch({ x, y, transform, now = 0, isAtBottom = false }) {
    mode = 'pan-pending';
    panStart = { x, y };
    panStartTransform = { x: Number(transform?.x) || 0, y: Number(transform?.y) || 0 };
    panStartTime = now;
    startedAtBottom = Boolean(isAtBottom);
    scrollDecisionMade = false;
    scrollAxisLocked = false;
    scrollLockAnchorX = x;
  }

  function commitPan({ x, y, transform, fromReanchor = false }) {
    mode = 'panning';
    if (fromReanchor) {
      // Ri-ancora panStart al punto in cui esce dalla deadzone per evitare uno scatto improvviso di 12px
      panStart = { x, y };
      panStartTransform = { x: Number(transform?.x) || 0, y: Number(transform?.y) || 0 };
      scrollDecisionMade = false;
      scrollAxisLocked = false;
      scrollLockAnchorX = x;
    }
  }

  function beginPinch({ p0, p1, dist, transform }) {
    mode = 'pinch-pending';
    startedAtBottom = false;
    scrollDecisionMade = false;
    scrollAxisLocked = false;
    pinchStartDist = dist;
    pinchStartCenter = computePinchMidpoint(p0, p1);
    pinchStartTransform = _cloneTransform(transform);
  }

  function commitPinch({ dist, center, transform }) {
    mode = 'pinching';
    hadCommittedPinch = true;
    pinchStartDist = dist;
    pinchStartCenter = _clonePoint(center);
    pinchStartTransform = _cloneTransform(transform);
  }

  function reanchorPinch({ dist, center, transform }) {
    pinchStartDist = dist;
    pinchStartCenter = _clonePoint(center);
    pinchStartTransform = _cloneTransform(transform);
  }

  function beginDoubleTapZoom({ x, y, transform, now = 0 }) {
    mode = 'double-tap-zoom-pending';
    panStartTime = now;
    startedAtBottom = false;
    scrollDecisionMade = false;
    scrollAxisLocked = false;
    doubleTapZoomPivot = { x: Number(x) || 0, y: Number(y) || 0 };
    doubleTapZoomStartY = Number(y) || 0;
    doubleTapZoomStartTransform = _cloneTransform(transform);
  }

  function commitDoubleTapZoom({ y, transform }) {
    mode = 'double-tap-zoom';
    doubleTapZoomStartY = Number(y) || doubleTapZoomStartY;
    doubleTapZoomStartTransform = _cloneTransform(transform);
  }

  function reanchorDoubleTapZoom({ y, transform }) {
    doubleTapZoomStartY = Number(y) || doubleTapZoomStartY;
    doubleTapZoomStartTransform = _cloneTransform(transform);
  }

  function transitionPinchToSingleFinger({ remaining, transform, now = 0 }) {
    const wasCommitted = mode === 'pinching' || hadCommittedPinch;
    scrollDecisionMade = false;
    scrollAxisLocked = false;
    startedAtBottom = false;
    panStartTime = now;
    scrollLockAnchorX = Number(remaining?.x) || 0;

    if (wasCommitted) {
      mode = 'reanchoring';
      reanchorOrigin = _clonePoint(remaining);
      reanchorTime = now;
      panStart = _clonePoint(remaining);
      panStartTransform = { x: Number(transform?.x) || 0, y: Number(transform?.y) || 0 };
    } else {
      mode = 'pan-pending';
      panStart = _clonePoint(remaining);
      panStartTransform = { x: Number(transform?.x) || 0, y: Number(transform?.y) || 0 };
    }
    return { enteredReanchor: wasCommitted };
  }

  function finishPinchHoldSingleFinger() {
    mode = 'idle';
    scrollDecisionMade = false;
    scrollAxisLocked = false;
    startedAtBottom = false;
    reanchorTime = 0;
    panStart = { x: 0, y: 0 };
    panStartTransform = { x: 0, y: 0 };
    pinchStartDist = 0;
    pinchStartCenter = { x: 0, y: 0 };
    pinchStartTransform = { x: 0, y: 0, scale: 1 };
  }

  function evaluateReanchorMove({ x, y, transform, deadzonePx = PINCH_REANCHOR_DEADZONE_PX }) {
    if (mode !== 'reanchoring') {
      return { committed: mode === 'panning', insideDeadzone: false };
    }
    const dist = Math.hypot(x - reanchorOrigin.x, y - reanchorOrigin.y);
    if (dist < deadzonePx) {
      return { committed: false, insideDeadzone: true };
    }
    commitPan({ x, y, transform, fromReanchor: true });
    return { committed: true, insideDeadzone: false };
  }

  function lockScrollVerticalAxis({ x, currentTransformX }) {
    scrollAxisLocked = true;
    scrollDecisionMade = true;
    scrollLockAnchorX = x;
    panStartTransform.x = currentTransformX;
    panStart.x = x;
  }

  function maybeBreakoutHorizontalScroll({ x, currentTransformX, canHorizontalPan, breakoutPx = SCROLL_AXIS_BREAKOUT_PX }) {
    if (!scrollAxisLocked || !canHorizontalPan) return false;
    if (Math.abs(x - scrollLockAnchorX) < breakoutPx) return false;
    scrollAxisLocked = false;
    panStartTransform.x = currentTransformX;
    panStart.x = x;
    return true;
  }

  function markScrollDecisionMade() {
    scrollDecisionMade = true;
  }

  function shouldAllowMomentumOnRelease({ now = 0, flingCooldownMs = PINCH_REANCHOR_FLING_COOLDOWN_MS } = {}) {
    if (mode !== 'panning') return false;
    if (hadCommittedPinch && reanchorTime > 0 && (now - reanchorTime) < flingCooldownMs) {
      return false;
    }
    return true;
  }

  function getSnapshot() {
    return {
      mode,
      isPanning: mode === 'pan-pending' || mode === 'panning' || mode === 'reanchoring',
      isPanCommitted: mode === 'panning',
      isReanchoring: mode === 'reanchoring',
      isPinching: mode === 'pinch-pending' || mode === 'pinching',
      isPinchCommitted: mode === 'pinching',
      isDoubleTapZoom: mode === 'double-tap-zoom-pending' || mode === 'double-tap-zoom',
      isDoubleTapZoomCommitted: mode === 'double-tap-zoom',
      hadCommittedPinch,
      gestureStartTime,
      originTransform: { ...originTransform },
      originFitAnchored,
      startedInPalmZone,
      startedInRestCorner,
      panStart: { ...panStart },
      panStartTransform: { ...panStartTransform },
      panStartTime,
      reanchorTime,
      startedAtBottom,
      pinchStartDist,
      pinchStartCenter: { ...pinchStartCenter },
      pinchStartTransform: { ...pinchStartTransform },
      doubleTapZoomPivot: { ...doubleTapZoomPivot },
      doubleTapZoomStartY,
      doubleTapZoomStartTransform: { ...doubleTapZoomStartTransform },
      scrollDecisionMade,
      scrollAxisLocked
    };
  }

  return {
    reset,
    beginGestureRoot,
    beginSingleTouch,
    commitPan,
    beginPinch,
    commitPinch,
    reanchorPinch,
    beginDoubleTapZoom,
    commitDoubleTapZoom,
    reanchorDoubleTapZoom,
    transitionPinchToSingleFinger,
    finishPinchHoldSingleFinger,
    evaluateReanchorMove,
    lockScrollVerticalAxis,
    maybeBreakoutHorizontalScroll,
    markScrollDecisionMade,
    shouldAllowMomentumOnRelease,
    getSnapshot,
    get mode() { return mode; },
    get isPanCommitted() { return mode === 'panning'; },
    get isPinchCommitted() { return mode === 'pinching'; },
    get isDoubleTapZoomState() { return mode === 'double-tap-zoom-pending' || mode === 'double-tap-zoom'; },
    get isDoubleTapZoomCommitted() { return mode === 'double-tap-zoom'; },
    get hadCommittedPinch() { return hadCommittedPinch; },
    get isReanchoring() { return mode === 'reanchoring'; },
    get isPanningState() { return mode === 'pan-pending' || mode === 'panning' || mode === 'reanchoring'; },
    get isPinchingState() { return mode === 'pinch-pending' || mode === 'pinching'; },
    get panStart() { return panStart; },
    get panStartTransform() { return panStartTransform; },
    get panStartTime() { return panStartTime; },
    get gestureStartTime() { return gestureStartTime; },
    get originTransform() { return originTransform; },
    get originFitAnchored() { return originFitAnchored; },
    get startedInPalmZone() { return startedInPalmZone; },
    get startedInRestCorner() { return startedInRestCorner; },
    get startedAtBottom() { return startedAtBottom; },
    get pinchStartDist() { return pinchStartDist; },
    get pinchStartCenter() { return pinchStartCenter; },
    get pinchStartTransform() { return pinchStartTransform; },
    get doubleTapZoomPivot() { return doubleTapZoomPivot; },
    get doubleTapZoomStartY() { return doubleTapZoomStartY; },
    get doubleTapZoomStartTransform() { return doubleTapZoomStartTransform; },
    get scrollDecisionMade() { return scrollDecisionMade; },
    get scrollAxisLocked() { return scrollAxisLocked; }
  };
}
