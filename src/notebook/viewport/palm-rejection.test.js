import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPalmRejectionTracker,
  isPalmContact,
  isTouchInHandedPalmZone,
  evaluatePalmAreaGrowth,
  shouldDelayPanCommitInPalmZone,
  evaluateTwoFingerPinchPair,
  evaluateThirdTouchDuringPinch,
  resolvePalmRejectionPolicy,
  shouldCommitPinch,
  PEN_HARDWARE_BOUNCE_GUARD_MS,
  PEN_PALM_CONE_GRACE_MS,
  PEN_HOVER_TIMEOUT_MS,
  PEN_CANCEL_GESTURE_WINDOW_MS
} from './palm-rejection.js';

test('resolvePalmRejectionPolicy returns single calibrated adaptive policy per platform', () => {
  const defaultPolicy = resolvePalmRejectionPolicy(false);
  const iosPolicy = resolvePalmRejectionPolicy(true);
  assert.ok(iosPolicy.palmSize > defaultPolicy.palmSize);
  assert.ok(iosPolicy.cornerPalmSize > defaultPolicy.cornerPalmSize);
  assert.ok(defaultPolicy.hardwareBounceGuardMs <= 50);
  assert.ok(defaultPolicy.penHoverTimeoutMs <= 350);
});

test('isPalmContact catches palm heels, elongated blades and zone knuckles while allowing fingertips and 0/1 drivers', () => {
  // Polpastrelli normali, pollici e driver stub 0/1 sempre consentiti
  assert.equal(isPalmContact({ width: 26, height: 28 }, false), false);
  assert.equal(isPalmContact({ width: 44, height: 46 }, true), false);
  assert.equal(isPalmContact({ width: 0, height: 0 }, false), false);
  assert.equal(isPalmContact({ width: 1, height: 1 }, true), false);
  assert.equal(isPalmContact({ width: 40, height: 1 }, false), false);

  // Palmo largo / ipotenar piatto
  assert.equal(isPalmContact({ width: 56, height: 54 }, false), true);
  assert.equal(isPalmContact({ width: 80, height: 78 }, true), true);
  assert.equal(isPalmContact({ width: 44, height: 46 }, false), true);

  // Taglio ellittico allungato di palmo / nocca (aspect >= 1.75)
  assert.equal(isPalmContact({ width: 38, height: 18 }, false), true);
  assert.equal(isPalmContact({ width: 20, height: 46 }, true), true);

  // Sensibilità potenziata nella zona mano dominante: nocca media bloccata in zona, consentita fuori
  assert.equal(isPalmContact({ width: 33, height: 32 }, false, { inRestZone: true }), true);
  assert.equal(isPalmContact({ width: 33, height: 32 }, false, { inRestZone: false }), false);
  assert.equal(isPalmContact({ width: 43, height: 40 }, true, { inRestZone: true }), true);
  assert.equal(isPalmContact({ width: 43, height: 40 }, true, { inRestZone: false }), false);
  assert.equal(isPalmContact({ width: 28, height: 18 }, false, { inRestZone: true }), true);
});

test('post-pen lift allows immediate fingertip scroll outside palm cone while protecting resting cone/knuckles', () => {
  const tracker = createPalmRejectionTracker({ isIOS: false });
  const viewportRect = { left: 0, top: 0, width: 1000, height: 800 };

  tracker.onPenDown(1000, { x: 450, y: 380 });
  assert.equal(tracker.evaluateTouchDown({ width: 20, height: 20, clientX: 200, clientY: 200 }, {
    now: 1050, palmRejection: true, isDrawing: true, handedness: 'right', viewportRect
  }).allow, false);

  tracker.onPenUp(1100, { x: 460, y: 385 });

  // Nella micro-finestra anti-rimbalzo (~42ms) blocca qualsiasi rimbalzo meccanico
  assert.equal(tracker.evaluateTouchDown({ width: 20, height: 20, clientX: 200, clientY: 200 }, {
    now: 1100 + PEN_HARDWARE_BOUNCE_GUARD_MS - 10,
    palmRejection: true,
    isDrawing: false,
    handedness: 'right',
    viewportRect
  }).allow, false);

  // Subito dopo (~50ms dal distacco!), un dito sottile FUORI dal cono mano dominante scorre IMMEDIATAMENTE
  assert.equal(tracker.evaluateTouchDown({ width: 22, height: 22, clientX: 200, clientY: 200 }, {
    now: 1100 + PEN_HARDWARE_BOUNCE_GUARD_MS + 10,
    palmRejection: true,
    isDrawing: false,
    handedness: 'right',
    viewportRect
  }).allow, true);

  // DENTRO il cono della mano destra nei primi 340ms: bloccato anche se piccolo
  assert.equal(tracker.evaluateTouchDown({ width: 22, height: 22, clientX: 580, clientY: 460 }, {
    now: 1100 + PEN_PALM_CONE_GRACE_MS - 40,
    palmRejection: true,
    isDrawing: false,
    handedness: 'right',
    viewportRect
  }).allow, false);

  // Dopo 340ms (+ scadenza eventuale cooldown del tocco precedente):
  // una nocca medio-larga nel cono resta bloccata, un polpastrello sottile può tornare a navigare
  const postGraceTime = 1100 + PEN_PALM_CONE_GRACE_MS + 200;
  assert.equal(tracker.evaluateTouchDown({ width: 22, height: 22, clientX: 580, clientY: 460 }, {
    now: postGraceTime,
    palmRejection: true,
    isDrawing: false,
    handedness: 'right',
    viewportRect
  }).allow, true);
  assert.equal(tracker.evaluateTouchDown({ width: 34, height: 32, clientX: 580, clientY: 460 }, {
    now: postGraceTime + 50,
    palmRejection: true,
    isDrawing: false,
    handedness: 'right',
    viewportRect
  }).allow, false);

  // Specularità per mancino ('left'): lato basso-sinistra protetto, lato destro libero subito
  const leftTracker = createPalmRejectionTracker({ isIOS: false });
  leftTracker.onPenUp(1100, { x: 460, y: 385 });
  assert.equal(leftTracker.evaluateTouchDown({ width: 22, height: 22, clientX: 700, clientY: 460 }, {
    now: 1100 + 150,
    palmRejection: true,
    isDrawing: false,
    handedness: 'left',
    viewportRect
  }).allow, true);
  assert.equal(leftTracker.evaluateTouchDown({ width: 22, height: 22, clientX: 350, clientY: 460 }, {
    now: 1100 + 150,
    palmRejection: true,
    isDrawing: false,
    handedness: 'left',
    viewportRect
  }).allow, false);
});

test('isTouchInHandedPalmZone raises sensitivity in resting corner without blocking 2-finger pinch', () => {
  const viewportRect = { left: 0, top: 0, width: 1000, height: 800 };

  assert.equal(
    isTouchInHandedPalmZone({
      clientX: 820,
      clientY: 640,
      width: 34,
      height: 32,
      handedness: 'right',
      viewportRect,
      pointerCount: 1
    }).blocked,
    true
  );

  // Stesso contatto medio-sottile a 2 dita con polpastrelli reali -> lasciato valutare a pinch pair
  assert.equal(
    isTouchInHandedPalmZone({
      clientX: 820,
      clientY: 640,
      width: 24,
      height: 24,
      handedness: 'right',
      viewportRect,
      pointerCount: 2
    }).blocked,
    false
  );
});

test('evaluateTwoFingerPinchPair rejects finger+knuckle/palm in rest corner while allowing real pinch fingers', () => {
  const viewportRect = { left: 0, top: 0, width: 1000, height: 800 };

  // Indice fuori zona + nocca larga nell'angolo basso-destra -> blocco coppia
  assert.equal(
    evaluateTwoFingerPinchPair({
      p0: { x: 420, y: 340, width: 24, height: 24 },
      p1: { x: 860, y: 690, width: 34, height: 32 },
      dist: 560,
      handedness: 'right',
      viewportRect
    }).allow,
    false
  );

  // Due polpastrelli normali (anche nella metà destra) -> consentito
  assert.equal(
    evaluateTwoFingerPinchPair({
      p0: { x: 640, y: 420, width: 24, height: 24 },
      p1: { x: 780, y: 560, width: 25, height: 23 },
      dist: 198,
      handedness: 'right',
      viewportRect
    }).allow,
    true
  );
});

test('evaluatePalmAreaGrowth detects flattening edge palms and stationary knuckles in rest zone', () => {
  // Crescita rapida dell'area nei primi ms con poco spostamento -> blocco
  assert.equal(evaluatePalmAreaGrowth({
    initWidth: 20,
    initHeight: 20,
    currWidth: 36,
    currHeight: 32,
    displacementPx: 6,
    elapsedMs: 90,
    isIOS: false
  }), true);

  // Nocca che resta appoggiata sul posto (>= 65ms, <= 8px) nella zona d'appoggio -> blocco
  assert.equal(evaluatePalmAreaGrowth({
    initWidth: 28,
    initHeight: 26,
    currWidth: 29,
    currHeight: 28,
    displacementPx: 4,
    elapsedMs: 80,
    isIOS: false,
    inRestZone: true
  }), true);

  // Dito sottile che scorre velocemente mantenendo impronta stabile -> consentito
  assert.equal(evaluatePalmAreaGrowth({
    initWidth: 22,
    initHeight: 22,
    currWidth: 24,
    currHeight: 24,
    displacementPx: 32,
    elapsedMs: 90,
    isIOS: false,
    inRestZone: true
  }), false);

  // Driver 1x1 stub -> mai bloccato
  assert.equal(evaluatePalmAreaGrowth({
    initWidth: 1,
    initHeight: 1,
    currWidth: 40,
    currHeight: 40,
    displacementPx: 2,
    elapsedMs: 50
  }), false);
});

test('shouldDelayPanCommitInPalmZone requires higher displacement and dwell in rest zone', () => {
  assert.equal(shouldDelayPanCommitInPalmZone({
    startedInRestCorner: false,
    startedInPalmZone: false,
    elapsedMs: 10,
    displacementPx: 6
  }), false);
  assert.equal(shouldDelayPanCommitInPalmZone({
    startedInRestCorner: true,
    elapsedMs: 25,
    displacementPx: 8
  }), true);
  assert.equal(shouldDelayPanCommitInPalmZone({
    startedInPalmZone: true,
    elapsedMs: 75,
    displacementPx: 11
  }), false);
  assert.equal(shouldDelayPanCommitInPalmZone({
    startedInRestCorner: true,
    elapsedMs: 20,
    displacementPx: 16
  }), false);
});

test('palm contact on touch down triggers cooldown and pen hover unlocks within shorter timeout', () => {
  const tracker = createPalmRejectionTracker({ isIOS: false });

  const res = tracker.evaluateTouchDown({ width: 72, height: 64 }, {
    now: 2000, palmRejection: true, isDrawing: false
  });
  assert.equal(res.allow, false);
  assert.equal(res.reason, 'palm-contact');

  const res2 = tracker.evaluateTouchDown({ width: 22, height: 22 }, {
    now: 2100, palmRejection: true, isDrawing: false
  });
  assert.equal(res2.allow, false);
  assert.equal(res2.reason, 'cooldown');

  // Hover attivo blocca, ma se lo stilo esce senza pointerleave sblocca dopo PEN_HOVER_TIMEOUT_MS
  tracker.onPenEnter(4000, { x: 420, y: 410 });
  assert.equal(tracker.evaluateTouchDown({ width: 16, height: 16 }, {
    now: 4120, palmRejection: false, isDrawing: false
  }).allow, false);
  assert.equal(tracker.evaluateTouchDown({ width: 16, height: 16 }, {
    now: 4000 + PEN_HOVER_TIMEOUT_MS + 20, palmRejection: false, isDrawing: false
  }).allow, true);
});

test('shouldCommitPinch ignores tiny jitter and commits intentional pinch quickly', () => {
  assert.equal(shouldCommitPinch(120, { x: 400, y: 500 }, 124, { x: 403, y: 503 }, false), false);
  assert.equal(shouldCommitPinch(120, { x: 400, y: 500 }, 127, { x: 400, y: 500 }, false), true);
  assert.equal(shouldCommitPinch(120, { x: 400, y: 500 }, 121, { x: 409, y: 500 }, false), true);
});

test('shouldRollbackGestureOnPenArrival rolls back accidental pinch/pan', () => {
  const tracker = createPalmRejectionTracker({ isIOS: false });
  const origin = { x: 100, y: 200, scale: 1.0 };

  assert.equal(tracker.shouldRollbackGestureOnPenArrival({
    isPanning: false,
    isPinching: true,
    panCommitted: false,
    pinchCommitted: true,
    gestureStartTime: 1000,
    now: 1500,
    originTransform: origin,
    currentTransform: { x: 130, y: 240, scale: 1.25 }
  }), true);

  assert.equal(tracker.shouldRollbackGestureOnPenArrival({
    isPanning: true,
    isPinching: false,
    panCommitted: true,
    pinchCommitted: false,
    gestureStartTime: 1000,
    now: 1000 + PEN_CANCEL_GESTURE_WINDOW_MS + 400,
    originTransform: origin,
    currentTransform: { x: 100, y: 360, scale: 1.0 },
    startedInPalmZone: true
  }), true);

  assert.equal(tracker.shouldRollbackGestureOnPenArrival({
    isPanning: true,
    isPinching: false,
    panCommitted: true,
    pinchCommitted: false,
    gestureStartTime: 1000,
    now: 1000 + PEN_CANCEL_GESTURE_WINDOW_MS + 400,
    originTransform: origin,
    currentTransform: { x: 100, y: 460, scale: 1.0 },
    startedInPalmZone: false
  }), false);
});

test('evaluateThirdTouchDuringPinch drops stray palm/knuckle 3rd contact without cancelling active pinch', () => {
  const viewportRect = { left: 0, top: 0, width: 1000, height: 800 };
  const pinchMidpoint = { x: 420, y: 380 };

  assert.equal(evaluateThirdTouchDuringPinch({
    thirdContact: { clientX: 840, clientY: 660, width: 32, height: 32 },
    pinchMidpoint,
    handedness: 'right',
    viewportRect
  }).action, 'drop-third');

  assert.equal(evaluateThirdTouchDuringPinch({
    thirdContact: { clientX: 460, clientY: 400, width: 22, height: 22 },
    pinchMidpoint,
    handedness: 'right',
    viewportRect
  }).action, 'cancel-gesture');
});

test('evaluateTouchDown allows 2nd touch for pinch/scroll when palmRejection is disabled and 1st touch is drawing', () => {
  const tracker = createPalmRejectionTracker({ isIOS: false });

  assert.equal(tracker.evaluateTouchDown({ width: 20, height: 20 }, {
    now: 1000,
    palmRejection: false,
    isDrawing: true,
    pointerCount: 2,
    pointerType: 'touch',
    allowMultiTouchDrawingAbort: true
  }).allow, true);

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
