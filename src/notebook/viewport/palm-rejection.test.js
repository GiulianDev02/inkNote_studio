import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPalmRejectionTracker,
  isPalmContact,
  isTouchInHandedPalmZone,
  evaluatePalmAreaGrowth,
  shouldDelayPanCommitInPalmZone,
  evaluateThirdTouchDuringPinch,
  normalizePalmRejectionLevel,
  resolvePalmRejectionPolicy,
  shouldCommitPinch,
  PEN_CONTACT_GRACE_MS,
  PEN_CONTACT_GRACE_STANDARD_MS,
  PEN_LEAVE_GRACE_MS,
  PEN_HOVER_TIMEOUT_MS,
  PEN_CANCEL_GESTURE_WINDOW_MS
} from './palm-rejection.js';

test('normalizePalmRejectionLevel and resolvePalmRejectionPolicy handle levels cleanly', () => {
  assert.equal(normalizePalmRejectionLevel('standard'), 'standard');
  assert.equal(normalizePalmRejectionLevel('strict'), 'strict');
  assert.equal(normalizePalmRejectionLevel('pen-only'), 'pen-only');
  assert.equal(normalizePalmRejectionLevel('unknown'), 'strict');

  const strictPolicy = resolvePalmRejectionPolicy('strict', false);
  const standardPolicy = resolvePalmRejectionPolicy('standard', false);
  assert.equal(strictPolicy.isStrict, true);
  assert.equal(standardPolicy.isStrict, false);
  assert.ok(strictPolicy.penContactGraceMs > standardPolicy.penContactGraceMs);
  assert.ok(strictPolicy.pinchMaxInitialDist < standardPolicy.pinchMaxInitialDist);
});

test('isPalmContact enforces calibrated palm thresholds, elliptical knuckle shape, while allowing normal fingertips and thumbs', () => {
  // Normal fingertips, thumbs, and drivers reporting 0/1 are allowed in both modes
  assert.equal(isPalmContact({ width: 28, height: 30 }, false), false);
  assert.equal(isPalmContact({ width: 42, height: 44 }, false), false);
  assert.equal(isPalmContact({ width: 48, height: 50 }, true), false);
  assert.equal(isPalmContact({ width: 0, height: 0 }, false), false);
  assert.equal(isPalmContact({ width: 1, height: 1 }, true), false);
  assert.equal(isPalmContact({ width: 40, height: 1 }, false), false);

  // Flat palm / broad heel contacts (58x56 non-iOS, 82x80 iOS) are blocked in 'strict'
  // while allowing up to standard tolerances
  assert.equal(isPalmContact({ width: 58, height: 56 }, false, 'strict'), true);
  assert.equal(isPalmContact({ width: 58, height: 56 }, false, 'standard'), false);
  assert.equal(isPalmContact({ width: 82, height: 80 }, true, 'strict'), true);
  assert.equal(isPalmContact({ width: 82, height: 80 }, true, 'standard'), false);

  // Area-based flat knuckle/palm detection (44x46 in strict >= 2000; 62x60 in standard >= 3600)
  assert.equal(isPalmContact({ width: 44, height: 46 }, false, 'strict'), true);
  assert.equal(isPalmContact({ width: 62, height: 60 }, false, 'standard'), true);

  // Elongated elliptical edge-of-palm / pinky knuckle contacts (aspect >= 1.85)
  assert.equal(isPalmContact({ width: 42, height: 18 }, false, 'strict'), true);
  assert.equal(isPalmContact({ width: 20, height: 46 }, false, 'standard'), true);
  assert.equal(isPalmContact({ width: 54, height: 24 }, true, 'strict'), true);

  // Genuine large palm contacts blocked in both modes
  assert.equal(isPalmContact({ width: 72, height: 50 }, false, 'standard'), true);
  assert.equal(isPalmContact({ width: 105, height: 50 }, true, 'standard'), true);
});

test('isTouchInHandedPalmZone blocks single knuckle near pen/corner while allowing 2-finger pinch and narrow scroll', () => {
  const viewportRect = { left: 0, top: 0, width: 1000, height: 800 };

  // Right-handed writer right after stroke: single contact in palm cone below pen is blocked; top-left is free
  assert.equal(
    isTouchInHandedPalmZone({
      clientX: 540,
      clientY: 460,
      handedness: 'right',
      lastPenPos: { x: 420, y: 360 },
      lastPenPosTime: 1000,
      now: 1800,
      viewportRect
    }).blocked,
    true
  );
  assert.equal(
    isTouchInHandedPalmZone({
      clientX: 180,
      clientY: 160,
      handedness: 'right',
      lastPenPos: { x: 420, y: 360 },
      lastPenPosTime: 1000,
      now: 1800,
      viewportRect
    }).blocked,
    false
  );

  // Voluntary 2-finger pinch in bottom-right corner or near recent pen position is NEVER blocked
  assert.equal(
    isTouchInHandedPalmZone({
      clientX: 780,
      clientY: 640,
      width: 28,
      height: 28,
      handedness: 'right',
      lastPenPos: { x: 420, y: 360 },
      lastPenPosTime: 1000,
      now: 1600,
      viewportRect,
      pointerCount: 2
    }).blocked,
    false
  );

  // Left-handed writer right after stroke: palm cone to bottom-left blocked; right side free
  assert.equal(
    isTouchInHandedPalmZone({
      clientX: 430,
      clientY: 450,
      handedness: 'left',
      lastPenPos: { x: 580, y: 360 },
      lastPenPosTime: 1000,
      now: 1800,
      viewportRect
    }).blocked,
    true
  );
  assert.equal(
    isTouchInHandedPalmZone({
      clientX: 820,
      clientY: 220,
      handedness: 'left',
      lastPenPos: { x: 580, y: 360 },
      lastPenPosTime: 1000,
      now: 1800,
      viewportRect
    }).blocked,
    false
  );

  // After pen memory expires (>1.8s), narrow fingertip scroll in bottom-right corner is allowed
  assert.equal(
    isTouchInHandedPalmZone({
      clientX: 820,
      clientY: 640,
      width: 24,
      height: 24,
      handedness: 'right',
      level: 'strict',
      lastPenPos: { x: 420, y: 360 },
      lastPenPosTime: 1000,
      now: 3000,
      viewportRect,
      pointerCount: 1
    }).blocked,
    false
  );

  // Wide knuckle/palm contact in bottom-right resting corner in 'strict' mode is still blocked
  assert.equal(
    isTouchInHandedPalmZone({
      clientX: 820,
      clientY: 640,
      width: 36,
      height: 36,
      handedness: 'right',
      level: 'strict',
      viewportRect,
      pointerCount: 1
    }).blocked,
    true
  );

  // Same wide contact in opposite corner or in 'standard' mode without recent pen is allowed
  assert.equal(
    isTouchInHandedPalmZone({
      clientX: 180,
      clientY: 640,
      width: 36,
      height: 36,
      handedness: 'right',
      level: 'strict',
      viewportRect,
      pointerCount: 1
    }).blocked,
    false
  );
  assert.equal(
    isTouchInHandedPalmZone({
      clientX: 820,
      clientY: 640,
      width: 36,
      height: 36,
      handedness: 'right',
      level: 'standard',
      viewportRect,
      pointerCount: 1
    }).blocked,
    false
  );
});

test('pen grace blocks inter-stroke knuckle bounces and allows intentional touch right after', () => {
  const tracker = createPalmRejectionTracker({ isIOS: false });

  tracker.onPenDown(1000, { x: 300, y: 300 });
  assert.equal(tracker.evaluateTouchDown({ width: 20, height: 20 }, {
    now: 1050, palmRejection: true, isDrawing: true
  }).allow, false);

  // Lift pen: still blocked within PEN_CONTACT_GRACE_MS (650ms in strict)
  tracker.onPenUp(1100, { x: 320, y: 310 });
  assert.equal(tracker.evaluateTouchDown({ width: 20, height: 20 }, {
    now: 1100 + PEN_CONTACT_GRACE_MS - 40, palmRejection: true, isDrawing: false
  }).allow, false);

  // In 'standard' mode grace expires earlier (320ms)
  assert.equal(tracker.evaluateTouchDown({ width: 20, height: 20, clientX: 120, clientY: 120 }, {
    now: 1100 + PEN_CONTACT_GRACE_STANDARD_MS + 20,
    palmRejection: true,
    isDrawing: false,
    level: 'standard'
  }).allow, true);

  // After strict grace expires: intentional finger scroll outside handed palm zone is allowed
  assert.equal(tracker.evaluateTouchDown({ width: 28, height: 28, clientX: 120, clientY: 120 }, {
    now: 1100 + PEN_CONTACT_GRACE_MS + 20,
    palmRejection: true,
    isDrawing: false,
    level: 'strict',
    handedness: 'right'
  }).allow, true);
});

test('pen-only level blocks all touch navigation while preserving mouse', () => {
  const tracker = createPalmRejectionTracker({ isIOS: false });

  const touchRes = tracker.evaluateTouchDown({ width: 16, height: 16, clientX: 100, clientY: 100 }, {
    now: 2000,
    palmRejection: true,
    isDrawing: false,
    level: 'pen-only',
    pointerType: 'touch'
  });
  assert.equal(touchRes.allow, false);
  assert.equal(touchRes.reason, 'pen-only');

  const mouseRes = tracker.evaluateTouchDown({ width: 1, height: 1, clientX: 100, clientY: 100 }, {
    now: 2000,
    palmRejection: true,
    isDrawing: false,
    level: 'pen-only',
    pointerType: 'mouse'
  });
  assert.equal(mouseRes.allow, true);
});

test('palm contact on touch down triggers cooldown without cancelling active scroll', () => {
  const tracker = createPalmRejectionTracker({ isIOS: false });

  const res = tracker.evaluateTouchDown({ width: 72, height: 64 }, {
    now: 2000, palmRejection: true, isDrawing: false
  });
  assert.equal(res.allow, false);
  assert.equal(res.reason, 'palm-contact');
  assert.equal(Boolean(res.cancelExisting), false);

  // Secondary knuckle edge arriving 100ms later is blocked by cooldown
  const res2 = tracker.evaluateTouchDown({ width: 22, height: 22 }, {
    now: 2100, palmRejection: true, isDrawing: false
  });
  assert.equal(res2.allow, false);
  assert.equal(res2.reason, 'cooldown');
});

test('shouldCommitPinch ignores tiny jitter and commits intentional pinch/pan quickly', () => {
  assert.equal(
    shouldCommitPinch(120, { x: 400, y: 500 }, 124, { x: 403, y: 503 }, 'strict'),
    false
  );
  assert.equal(
    shouldCommitPinch(120, { x: 400, y: 500 }, 128, { x: 400, y: 500 }, 'strict'),
    true
  );
  assert.equal(
    shouldCommitPinch(120, { x: 400, y: 500 }, 121, { x: 410, y: 500 }, 'strict'),
    true
  );
  assert.equal(
    shouldCommitPinch(120, { x: 400, y: 500 }, 126, { x: 400, y: 500 }, 'standard'),
    true
  );
});

test('shouldRollbackGestureOnPenArrival rolls back accidental pinch/pan and extends window for palm-zone touches', () => {
  const tracker = createPalmRejectionTracker({ isIOS: false });
  const origin = { x: 100, y: 200, scale: 1.0 };

  // Accidental pinch triggered before pen lands
  assert.equal(tracker.shouldRollbackGestureOnPenArrival({
    isPanning: false,
    isPinching: true,
    panCommitted: false,
    pinchCommitted: true,
    gestureStartTime: 1000,
    now: 1700,
    originTransform: origin,
    currentTransform: { x: 130, y: 240, scale: 1.35 }
  }), true);

  // Uncommitted pan or pinch always rolls back cleanly
  assert.equal(tracker.shouldRollbackGestureOnPenArrival({
    isPanning: false,
    isPinching: true,
    panCommitted: false,
    pinchCommitted: false,
    gestureStartTime: 1000,
    now: 4000,
    originTransform: origin,
    currentTransform: origin
  }), true);

  // Gesture starting inside dominant-hand palm zone gets doubled rollback window
  assert.equal(tracker.shouldRollbackGestureOnPenArrival({
    isPanning: true,
    isPinching: false,
    panCommitted: true,
    pinchCommitted: false,
    gestureStartTime: 1000,
    now: 1000 + PEN_CANCEL_GESTURE_WINDOW_MS + 400,
    originTransform: origin,
    currentTransform: { x: 100, y: 460, scale: 1.0 },
    startedInPalmZone: true
  }), true);

  // Large intentional pinch (>1800ms and >38% zoom) outside palm zone is preserved
  assert.equal(tracker.shouldRollbackGestureOnPenArrival({
    isPanning: false,
    isPinching: true,
    panCommitted: false,
    pinchCommitted: true,
    gestureStartTime: 1000,
    now: 1000 + PEN_CANCEL_GESTURE_WINDOW_MS + 500,
    originTransform: origin,
    currentTransform: { x: 80, y: 150, scale: 1.55 }
  }), false);

  // Large intentional pan (>1800ms and >240px) outside palm zone is preserved
  assert.equal(tracker.shouldRollbackGestureOnPenArrival({
    isPanning: true,
    isPinching: false,
    panCommitted: true,
    pinchCommitted: false,
    gestureStartTime: 1000,
    now: 1000 + PEN_CANCEL_GESTURE_WINDOW_MS + 500,
    originTransform: origin,
    currentTransform: { x: 100, y: 460, scale: 1.0 }
  }), false);
});

test('pen hover locks pan and zoom immediately even when palmRejection setting is disabled', () => {
  const tracker = createPalmRejectionTracker({ isIOS: false });

  tracker.onPenEnter(1000, { x: 400, y: 400 });
  assert.deepEqual(tracker.getLastPenPos(), { x: 400, y: 400, time: 1000 });

  // Steady hover blocks touch pan/pinch even with palmRejection=false
  assert.equal(tracker.evaluateTouchDown({ width: 16, height: 16 }, {
    now: 1600, palmRejection: false, isDrawing: false
  }).allow, false);

  // Moving pen in hover refreshes timer and pen position
  tracker.onPenHoverMove(2000, { x: 415, y: 405 });
  assert.equal(tracker.evaluateTouchDown({ width: 16, height: 16 }, {
    now: 2500, palmRejection: false, isDrawing: false
  }).allow, false);

  // Leave pen: stays locked during PEN_LEAVE_GRACE_MS then unlocks
  tracker.onPenLeave(2600);
  assert.equal(tracker.evaluateTouchDown({ width: 16, height: 16 }, {
    now: 2600 + PEN_LEAVE_GRACE_MS - 20, palmRejection: false, isDrawing: false
  }).allow, false);
  assert.equal(tracker.evaluateTouchDown({ width: 16, height: 16 }, {
    now: 2600 + PEN_LEAVE_GRACE_MS + 20, palmRejection: false, isDrawing: false
  }).allow, true);

  // If hover leaves silently without pointerleave, timeout eventually unlocks
  tracker.onPenEnter(4000, { x: 420, y: 410 });
  assert.equal(tracker.evaluateTouchDown({ width: 16, height: 16 }, {
    now: 4000 + PEN_HOVER_TIMEOUT_MS + 50, palmRejection: false, isDrawing: false
  }).allow, true);
});

test('evaluatePalmAreaGrowth catches edge-first palms flattening in place without blocking stable drags', () => {
  // Small edge touch that rapidly expands into palm within 90ms with minimal displacement
  assert.equal(evaluatePalmAreaGrowth({
    initWidth: 20,
    initHeight: 20,
    currWidth: 38,
    currHeight: 34,
    displacementPx: 6,
    elapsedMs: 90,
    isIOS: false,
    level: 'strict'
  }), true);

  // Narrow fingertip scrolling fast/far with steady contact size -> allowed
  assert.equal(evaluatePalmAreaGrowth({
    initWidth: 22,
    initHeight: 22,
    currWidth: 24,
    currHeight: 25,
    displacementPx: 32,
    elapsedMs: 90,
    isIOS: false,
    level: 'strict'
  }), false);

  // Stub drivers reporting 1x1 -> never flagged
  assert.equal(evaluatePalmAreaGrowth({
    initWidth: 1,
    initHeight: 1,
    currWidth: 40,
    currHeight: 40,
    displacementPx: 2,
    elapsedMs: 50
  }), false);
});

test('shouldDelayPanCommitInPalmZone enforces posture delay in rest corner while allowing larger drags', () => {
  assert.equal(shouldDelayPanCommitInPalmZone({
    startedInRestCorner: false,
    elapsedMs: 10,
    displacementPx: 7
  }), false);
  assert.equal(shouldDelayPanCommitInPalmZone({
    startedInRestCorner: true,
    elapsedMs: 25,
    displacementPx: 7,
    level: 'strict'
  }), true);
  assert.equal(shouldDelayPanCommitInPalmZone({
    startedInRestCorner: true,
    elapsedMs: 70,
    displacementPx: 7,
    level: 'strict'
  }), false);
  assert.equal(shouldDelayPanCommitInPalmZone({
    startedInRestCorner: true,
    elapsedMs: 20,
    displacementPx: 14,
    level: 'strict'
  }), false);
});

test('evaluateThirdTouchDuringPinch drops stray palm 3rd contact without cancelling active pinch', () => {
  const viewportRect = { left: 0, top: 0, width: 1000, height: 800 };
  const pinchMidpoint = { x: 420, y: 380 };

  // Palm / knuckle touching bottom-right rest corner during active pinch -> drop only 3rd touch
  assert.equal(evaluateThirdTouchDuringPinch({
    thirdContact: { clientX: 840, clientY: 660, width: 32, height: 32 },
    pinchMidpoint,
    handedness: 'right',
    level: 'strict',
    viewportRect
  }).action, 'drop-third');

  // Elongated palm touch anywhere during pinch -> drop only 3rd touch
  assert.equal(evaluateThirdTouchDuringPinch({
    thirdContact: { clientX: 300, clientY: 300, width: 46, height: 20 },
    pinchMidpoint,
    handedness: 'right',
    level: 'strict',
    viewportRect
  }).action, 'drop-third');

  // Genuine 3rd narrow fingertip right next to active pinch fingers -> cancel gesture
  assert.equal(evaluateThirdTouchDuringPinch({
    thirdContact: { clientX: 460, clientY: 400, width: 22, height: 22 },
    pinchMidpoint,
    handedness: 'right',
    level: 'strict',
    viewportRect
  }).action, 'cancel-gesture');
});

test('evaluateTouchDown allows 2nd touch for pinch/scroll when palmRejection is disabled and 1st touch is drawing, while keeping pen lock', () => {
  const tracker = createPalmRejectionTracker({ isIOS: false });

  // Blocked if palmRejection is enabled (pen/mouse drawing)
  assert.equal(tracker.evaluateTouchDown({ width: 20, height: 20 }, {
    now: 1000,
    palmRejection: true,
    isDrawing: true,
    pointerCount: 2,
    pointerType: 'touch',
    allowMultiTouchDrawingAbort: true
  }).allow, false);

  // Blocked if only 1st touch is arriving or abort flag is false (e.g., mouse is drawing)
  assert.equal(tracker.evaluateTouchDown({ width: 20, height: 20 }, {
    now: 1000,
    palmRejection: false,
    isDrawing: true,
    pointerCount: 1,
    pointerType: 'touch',
    allowMultiTouchDrawingAbort: true
  }).allow, false);
  assert.equal(tracker.evaluateTouchDown({ width: 20, height: 20 }, {
    now: 1000,
    palmRejection: false,
    isDrawing: true,
    pointerCount: 2,
    pointerType: 'touch',
    allowMultiTouchDrawingAbort: false
  }).allow, false);

  // Allowed when palmRejection=false, pointerCount>=2, and touch stroke initiated drawing
  assert.equal(tracker.evaluateTouchDown({ width: 20, height: 20 }, {
    now: 1000,
    palmRejection: false,
    isDrawing: true,
    pointerCount: 2,
    pointerType: 'touch',
    allowMultiTouchDrawingAbort: true
  }).allow, true);

  // If a real stylus is down or hovering, even 2nd touch with palmRejection=false is STILL blocked
  tracker.onPenDown(1050, { x: 200, y: 200 });
  assert.equal(tracker.evaluateTouchDown({ width: 20, height: 20 }, {
    now: 1060,
    palmRejection: false,
    isDrawing: true,
    pointerCount: 2,
    pointerType: 'touch',
    allowMultiTouchDrawingAbort: true
  }).allow, false);
});


