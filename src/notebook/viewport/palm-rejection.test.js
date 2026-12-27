import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPalmRejectionTracker,
  isPalmContact,
  isTouchInHandedPalmZone,
  evaluatePalmAreaGrowth,
  evaluateActivePanPalmGuard,
  shouldDelayPanCommitInPalmZone,
  shouldDelayPinchCommit,
  evaluateTwoFingerPinchPair,
  evaluateThirdTouchDuringPinch,
  resolvePalmRejectionPolicy,
  shouldCommitPinch,
  PEN_HARDWARE_BOUNCE_GUARD_MS,
  PEN_PALM_CONE_GRACE_MS,
  PEN_HOVER_TIMEOUT_MS,
  PEN_CANCEL_GESTURE_WINDOW_MS,
  PAN_RECENT_PALM_ROLLBACK_MS,
  PAN_ROLLBACK_MAX_DISPLACEMENT_PX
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

  const cornerZone = isTouchInHandedPalmZone({
    clientX: 820,
    clientY: 640,
    width: 34,
    height: 32,
    handedness: 'right',
    viewportRect,
    pointerCount: 1
  });
  assert.equal(cornerZone.blocked, true);
  assert.equal(cornerZone.inPenGrace, false);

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

test('pre-pen contact is held even without recent hover or a reliable touch size', () => {
  const wait = (elapsedMs, displacementPx, zone = false) => shouldDelayPanCommitInPalmZone({
    elapsedMs, displacementPx, startedInPalmZone: zone
  });
  assert.equal(wait(10, 6), true);
  assert.equal(wait(36, 18), true);
  assert.equal(wait(110, 18), false);
  assert.equal(wait(110, 18, true), true);
  assert.equal(wait(160, 11, true), false);
  assert.equal(wait(250, 8, true), true);
  assert.equal(wait(30, 40, true), false);
  assert.equal(wait(30, 26), false);
  assert.equal(shouldDelayPanCommitInPalmZone({
    startedInRestCorner: true, elapsedMs: 20, displacementPx: 16
  }), true);
});

test('both hands get the longer guard on their own side even before the first pen event', () => {
  const tracker = createPalmRejectionTracker();
  for (const handedness of ['left', 'right']) {
    for (const x of [100, 900]) {
      const touch = tracker.evaluateTouchDown({
        pointerType: 'touch', clientX: x, clientY: 700, width: 1, height: 1
      }, { now: 1000, palmRejection: true, handedness,
        viewportRect: { left: 0, top: 0, width: 1000, height: 800 } });
      assert.equal(touch.allow, true);
      assert.equal(shouldDelayPanCommitInPalmZone({
        startedInPalmZone: touch.inZone, elapsedMs: 125, displacementPx: 18
      }), handedness === 'left' ? x === 100 : x === 900);
    }
  }
});

test('knuckle and heel arriving together cannot trigger pinch on the first distance change', () => {
  const a = { downTime: 100, pinchX: 540, pinchY: 390, x: 540, y: 390 };
  const b = { downTime: 115, pinchX: 640, pinchY: 425, x: 661, y: 429 };
  assert.equal(shouldDelayPinchCommit(a, b, 149), true);
  assert.equal(shouldDelayPinchCommit(b, a, 300), true);
  assert.equal(shouldDelayPinchCommit(a, b, 365), false);
  assert.equal(shouldDelayPinchCommit({ ...a, x: 556 }, b, 150), true);
  assert.equal(shouldDelayPinchCommit({ ...a, x: 556 }, b, 190), false);
  assert.equal(shouldDelayPinchCommit({ ...a, x: 524 }, b, 150), false);
  assert.equal(shouldDelayPinchCommit(a, { ...b, x: 684 }, 195), false);
});

test('pinch uses the newer contact time and movement since pairing, including a second touch in the palm zone', () => {
  const a = { downTime: 0, initX: 50, pinchX: 200, pinchY: 500, x: 200, y: 500 };
  const b = { downTime: 500, pinchX: 310, pinchY: 505, x: 337, y: 505 };
  assert.equal(shouldDelayPinchCommit(a, b, 525), true);
  assert.equal(shouldDelayPinchCommit(a, b, 610), false);
  assert.equal(shouldDelayPinchCommit(a, { ...b, inPalmZone: true }, 610), true);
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

test('evaluateActivePanPalmGuard prevents 1-finger scroll pullback on sliding/tilted fingertips while still catching palms', () => {
  // Polpastrello/pollice inclinato che scorre nella zona destra dopo il commit del pan (< 22px):
  // NON deve mai annullare né riportare indietro lo scorrimento
  assert.deepEqual(evaluateActivePanPalmGuard({
    contact: { width: 34, height: 22 },
    initWidth: 24,
    initHeight: 22,
    displacementPx: 12,
    elapsedSinceDownMs: 65,
    panCommitted: true,
    panElapsedMs: 65,
    isIOS: false,
    inRestZone: true,
    zoneBlocked: false
  }), { reject: false, rollback: false, reason: null });

  // Dito inclinato/ellittico in movimento tra 14 e 21 px -> consentito anche in rest zone
  assert.deepEqual(evaluateActivePanPalmGuard({
    contact: { width: 36, height: 19 },
    initWidth: 24,
    initHeight: 20,
    displacementPx: 18,
    elapsedSinceDownMs: 90,
    panCommitted: true,
    panElapsedMs: 90,
    isIOS: false,
    inRestZone: true,
    zoneBlocked: false
  }), { reject: false, rollback: false, reason: null });

  // Oltre 22 px di scorrimento oppure oltre 200 ms -> mai rollback anche con impronta più larga
  assert.equal(evaluateActivePanPalmGuard({
    contact: { width: 58, height: 54 },
    initWidth: 24,
    initHeight: 24,
    displacementPx: PAN_ROLLBACK_MAX_DISPLACEMENT_PX + 2,
    elapsedSinceDownMs: 120,
    panCommitted: true,
    panElapsedMs: 120,
    isIOS: false,
    inRestZone: true
  }).reject, false);

  assert.equal(evaluateActivePanPalmGuard({
    contact: { width: 58, height: 54 },
    initWidth: 24,
    initHeight: 24,
    displacementPx: 16,
    elapsedSinceDownMs: PAN_RECENT_PALM_ROLLBACK_MS + 15,
    panCommitted: true,
    panElapsedMs: PAN_RECENT_PALM_ROLLBACK_MS + 15,
    isIOS: false,
    inRestZone: true
  }).reject, false);

  // Vero palmo largo appoggiato nei primissimi ms (< 22px, <= 200ms) -> blocco + rollback
  const broadPalm = evaluateActivePanPalmGuard({
    contact: { width: 60, height: 56 },
    initWidth: 24,
    initHeight: 24,
    displacementPx: 10,
    elapsedSinceDownMs: 70,
    panCommitted: true,
    panElapsedMs: 70,
    isIOS: false,
    inRestZone: true
  });
  assert.equal(broadPalm.reject, true);
  assert.equal(broadPalm.rollback, true);

  // Pre-commit tra 10 e 14 px in rest zone con polpastrello inclinato (34x22) -> non va bloccato prima del commitPan
  assert.deepEqual(evaluateActivePanPalmGuard({
    contact: { width: 34, height: 22 },
    initWidth: 24,
    initHeight: 22,
    displacementPx: 12,
    elapsedSinceDownMs: 16,
    panCommitted: false,
    panElapsedMs: 16,
    isIOS: false,
    inRestZone: true,
    zoneBlocked: false
  }), { reject: false, rollback: false, reason: null });

  // Scatto rapido pre-commit a 40 px con polpastrello allungato (36x20) -> deve poter avviare il pan
  assert.deepEqual(evaluateActivePanPalmGuard({
    contact: { width: 36, height: 20 },
    initWidth: 24,
    initHeight: 22,
    displacementPx: 40,
    elapsedSinceDownMs: 32,
    panCommitted: false,
    panElapsedMs: 32,
    isIOS: false,
    inRestZone: true,
    zoneBlocked: false
  }), { reject: false, rollback: false, reason: null });

  // Nocca che si allarga rapidamente da fermo subito dopo un piccolo micro-spostamento (< 10px) -> blocco + rollback
  const growthPalm = evaluateActivePanPalmGuard({
    contact: { width: 38, height: 34 },
    initWidth: 20,
    initHeight: 20,
    displacementPx: 8,
    elapsedSinceDownMs: 95,
    panCommitted: true,
    panElapsedMs: 95,
    isIOS: false,
    inRestZone: true
  });
  assert.equal(growthPalm.reject, true);
  assert.equal(growthPalm.rollback, true);
});
