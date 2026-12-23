import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveProfileFamily,
  getDeviceProfile,
  initDeviceProfile,
  getActiveDeviceProfile,
  desktopProfile,
  iosProfile,
  androidProfile
} from './index.js';
import { cleanIosLinePoints, cleanIosShapePoints, cleanIosReleasePoints } from './ios.js';
import { cleanAndroidLinePoints, cleanAndroidShapePoints, cleanAndroidReleasePoints } from './android.js';
import {
  evaluateLineHoldCandidate,
  evaluateUltraStraightLineCandidate
} from '../../tools/shapes/line-snap.js';
import { detectGeometricShape } from '../../tools/shapes/geometric-shapes.js';
import { computePlatformSegmentSteps } from '../../render/stroke-geometry.js';

function makeLine(x0, y0, x1, y1, count = 24, wobbleAmp = 0) {
  const pts = [];
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const w = wobbleAmp * Math.sin(t * Math.PI * 3);
    pts.push({ x: x0 + dx * t + nx * w, y: y0 + dy * t + ny * w, pressure: 0.25 });
  }
  return pts;
}

describe('platform profiles registry & Surface/iPadOS/Android separation', () => {
  it('resolves desktop, ios, android and defaults safely to desktop', () => {
    assert.equal(resolveProfileFamily('ios'), 'ios');
    assert.equal(resolveProfileFamily('android'), 'android');
    assert.equal(resolveProfileFamily('desktop'), 'desktop');
    assert.equal(resolveProfileFamily({ family: 'ios' }), 'ios');
    assert.equal(resolveProfileFamily('unknown'), 'desktop');
    assert.equal(resolveProfileFamily(null), 'desktop');

    assert.equal(getDeviceProfile('desktop'), desktopProfile);
    assert.equal(getDeviceProfile('ios'), iosProfile);
    assert.equal(getDeviceProfile('android'), androidProfile);

    initDeviceProfile({ family: 'ios' });
    assert.equal(getActiveDeviceProfile(), iosProfile);
    assert.equal(getActiveDeviceProfile('desktop'), desktopProfile);
    initDeviceProfile({ family: 'desktop' });
    assert.equal(getActiveDeviceProfile(), desktopProfile);
  });

  it('configures crisp desktop (Windows/Surface/PC) rendering while preserving Surface Go 1 step & overlay-redraw guards', () => {
    assert.equal(desktopProfile.pressure.baseGain, 1.0);
    assert.equal(desktopProfile.pressure.minRenderWidthPx, 0.28);
    assert.equal(desktopProfile.rendering.alwaysJoinThinSegments, true);
    assert.equal(desktopProfile.rendering.jointMinWidthThresholdPx, 0);
    assert.equal(desktopProfile.rendering.useContinuousRibbon, false);
    assert.equal(desktopProfile.rendering.redrawActiveStrokeOnOverlay, false);
    assert.equal(desktopProfile.rendering.redrawActiveMaxPoints, 220);
    assert.equal(desktopProfile.rendering.redrawActiveMaxPixels, 1_200_000);
    assert.equal(desktopProfile.rendering.nibTangentMinSpanPx, 10);
    assert.equal(desktopProfile.rendering.maxOverlayDpr, 2.0);
    assert.equal(desktopProfile.rendering.maxZoomDprBoost, 1.5);
    assert.equal(desktopProfile.input.capturePointerUpEndpoint, true);
    assert.equal(desktopProfile.input.dedupCoalescedMinDistPx, 0.65);

    // Desktop, iOS and Android all provide smooth spline subdivision without polygonal cap
    assert.equal(computePlatformSegmentSteps(34, 0.9, 'desktop'), 7);
    assert.equal(computePlatformSegmentSteps(48, 0.9, 'ios'), 5);
    assert.equal(computePlatformSegmentSteps(48, 0.9, 'android'), 5);

    // Desktop still rejects bowed lines, short strokes, and entry hooks
    const casualLine = makeLine(50, 200, 230, 204, 18, 3.2);
    assert.equal(evaluateUltraStraightLineCandidate(casualLine, { platform: 'desktop' }), null);

    const hooked = makeLine(50, 100, 220, 100, 20, 0.2);
    hooked[0] = { x: 46, y: 112, pressure: 0.4 };
    assert.equal(evaluateUltraStraightLineCandidate(hooked, { platform: 'desktop' }), null);
  });

  it('prevents dropping valid mid-stroke pen moves at pressure=0 while dropping Apple Pencil Pro hover lift-off on iOS only', () => {
    const activeState = { isDrawing: true, currentPointerId: 42 };
    const activeRealState = {
      isDrawing: true,
      currentPointerId: 42,
      currentStroke: { _hasSeenRealPressure: true }
    };
    const zeroMoveSamePen = { pointerType: 'pen', pointerId: 42, buttons: 0, pressure: 0 };
    const zeroMoveHoverPen = { pointerType: 'pen', pointerId: 42, buttons: 0, pressure: 0 };
    const zeroMoveOtherPen = { pointerType: 'pen', pointerId: 99, buttons: 0, pressure: 0 };

    assert.equal(desktopProfile.input.shouldIgnoreUnpressedPenMove(zeroMoveSamePen, activeState), false);
    assert.equal(desktopProfile.input.shouldIgnoreUnpressedPenMove(zeroMoveSamePen, activeRealState), true);
    assert.equal(
      desktopProfile.input.shouldIgnoreUnpressedPenMove(zeroMoveHoverPen, { isDrawing: false, currentPointerId: 42 }),
      true
    );
    assert.equal(desktopProfile.input.shouldIgnoreUnpressedPenMove(zeroMoveOtherPen, activeState), true);
    assert.equal(androidProfile.input.shouldIgnoreUnpressedPenMove(zeroMoveSamePen, activeState), true);
    assert.equal(androidProfile.pressure.minRenderWidthPx, 0.25);
    assert.equal(androidProfile.rendering.alwaysJoinThinSegments, true);
    assert.equal(androidProfile.rendering.jointMinWidthThresholdPx, 0);

    assert.equal(iosProfile.input.shouldIgnoreUnpressedPenMove(zeroMoveSamePen, activeState), false);
    assert.equal(iosProfile.input.shouldIgnoreUnpressedPenMove(zeroMoveSamePen, activeRealState), true);
    assert.equal(
      iosProfile.input.shouldIgnoreUnpressedPenMove(zeroMoveHoverPen, { isDrawing: false, currentPointerId: 42 }),
      true
    );
    assert.equal(iosProfile.input.shouldIgnoreUnpressedPenMove(zeroMoveOtherPen, activeState), true);

    // Desktop fast 60Hz pointerup capture accepts Chromium buttons=0/pressure=0 after real contact,
    // including fast ~11px and rapid ~32px liftoff tails, single-point strokes, and curved fast ends,
    // while still rejecting unpressed hover taps and short backward hooks.
    const deskPrev = { x: 100, y: 100 };
    const deskLast = { x: 100, y: 112 };
    const fastLiftoff = { pointerType: 'pen', buttons: 0, pressure: 0 };
    assert.equal(
      desktopProfile.input.shouldCapturePointerUpEndpoint(fastLiftoff, deskPrev, deskLast, { x: 100, y: 124 }, {
        hasSeenRealPressure: true,
        points: [deskPrev, deskLast]
      }),
      true
    );
    assert.equal(
      desktopProfile.input.shouldCapturePointerUpEndpoint(fastLiftoff, deskPrev, deskLast, { x: 100, y: 144 }, {
        hasSeenRealPressure: true,
        points: [deskPrev, deskLast]
      }),
      true,
      'fast 60Hz stroke liftoff leap (32px) must be captured cleanly'
    );
    assert.equal(
      desktopProfile.input.shouldCapturePointerUpEndpoint(fastLiftoff, deskPrev, deskLast, { x: 112, y: 110 }, {
        hasSeenRealPressure: true,
        points: [deskPrev, deskLast]
      }),
      true,
      'curved fast stroke ending turning slightly backward/sideways (> 6px) must be captured'
    );
    assert.equal(
      desktopProfile.input.shouldCapturePointerUpEndpoint(fastLiftoff, null, { x: 100, y: 100 }, { x: 128, y: 112 }, {
        hasSeenRealPressure: true,
        points: [{ x: 100, y: 100 }]
      }),
      true,
      'single-point ultra-fast stroke endpoint must be captured on pointerup'
    );
    assert.equal(
      desktopProfile.input.shouldCapturePointerUpEndpoint(fastLiftoff, null, { x: 100, y: 100 }, { x: 100, y: 105 }, {
        hasSeenRealPressure: false,
        points: [{ x: 100, y: 100 }]
      }),
      false
    );
    assert.equal(
      desktopProfile.input.shouldCapturePointerUpEndpoint(fastLiftoff, deskPrev, deskLast, { x: 100, y: 108 }, {
        hasSeenRealPressure: true,
        points: [deskPrev, deskLast]
      }),
      false,
      'short <= 6px backward liftoff hook must remain blocked'
    );
    assert.equal(
      desktopProfile.input.shouldCapturePointerUpEndpoint(fastLiftoff, deskPrev, deskLast, { x: 104, y: 112 }, {
        hasSeenRealPressure: true,
        points: [deskPrev, deskLast]
      }),
      true,
      'short <= 6px crisp 90-degree corner at desktop pointerup must be captured'
    );
  });

  it('configures iOS unified incremental live rendering, safe pointerup filtering, and anti-smudge cleaners', () => {
    assert.equal(iosProfile.rendering.alwaysJoinThinSegments, true);
    assert.equal(iosProfile.rendering.jointMinWidthThresholdPx, 0);
    assert.equal(iosProfile.rendering.useContinuousRibbon, false);
    assert.equal(iosProfile.rendering.redrawActiveStrokeOnOverlay, false);
    assert.equal(iosProfile.rendering.predictionDpr, 2);
    assert.equal(iosProfile.pressure.minRenderWidthPx, 0.30);
    assert.equal(iosProfile.input.capturePointerUpEndpoint, true);
    assert.ok(iosProfile.input.dedupCoalescedMinDistPx > 0);
    assert.equal(iosProfile.stabilizer.defaultPressureSmoothing, 50);
    assert.equal('pressureTauMs' in iosProfile.stabilizer, false);
    assert.equal(iosProfile.rendering.smoothPressurePass, true);
    assert.equal(iosProfile.stabilizer.minDeadzonePx, 0);
    assert.equal(iosProfile.stabilizer.restDeadzoneMinPx, 1.38);

    const prev = { x: 100, y: 100 };
    const last = { x: 110, y: 100 };
    // Hover pointerup (pressure=0, buttons=0) or big jump (>4px) or reversal must be rejected
    assert.equal(
      iosProfile.input.shouldCapturePointerUpEndpoint({ pointerType: 'pen', buttons: 0, pressure: 0 }, prev, last, { x: 112, y: 100 }),
      false
    );
    assert.equal(
      iosProfile.input.shouldCapturePointerUpEndpoint({ pointerType: 'pen', buttons: 1, pressure: 0.2 }, prev, last, { x: 118, y: 100 }),
      false
    );
    assert.equal(
      iosProfile.input.shouldCapturePointerUpEndpoint({ pointerType: 'pen', buttons: 1, pressure: 0.2 }, prev, last, { x: 108, y: 102 }),
      false
    );
    // Clean forward tip within <= 4px is captured
    assert.equal(
      iosProfile.input.shouldCapturePointerUpEndpoint({ pointerType: 'pen', buttons: 1, pressure: 0.2 }, prev, last, { x: 112, y: 100.3 }),
      true
    );
    // Zoom-invariant thresholds: at 4x zoom, 0.4px page step (1.6px screen) is captured while 2.5px page jump (10px screen) is rejected
    assert.equal(
      iosProfile.input.shouldCapturePointerUpEndpoint({ pointerType: 'pen', buttons: 1, pressure: 0.2 }, prev, last, { x: 110.4, y: 100 }, { scale: 4.0 }),
      true
    );
    assert.equal(
      iosProfile.input.shouldCapturePointerUpEndpoint({ pointerType: 'pen', buttons: 1, pressure: 0.2 }, prev, last, { x: 112.5, y: 100 }, { scale: 4.0 }),
      false
    );
    // At 0.45x zoom-out, 6px page step (2.7px screen) is still within 4px screen limit and captured
    assert.equal(
      iosProfile.input.shouldCapturePointerUpEndpoint({ pointerType: 'pen', buttons: 1, pressure: 0.2 }, prev, last, { x: 116, y: 100 }, { scale: 0.45 }),
      true
    );

    // 240Hz sub-pixel tail (<2px between last two samples) still scans opts.points backward >=2px to catch lift-off reversals
    const dense240Tail = [
      { x: 100, y: 100 },
      { x: 101.2, y: 100 },
      { x: 102.4, y: 100 },
      { x: 103.5, y: 100 },
      { x: 104.2, y: 100 }
    ];
    assert.equal(
      iosProfile.input.shouldCapturePointerUpEndpoint(
        { pointerType: 'pen', buttons: 1, pressure: 0.15 },
        dense240Tail[dense240Tail.length - 2],
        dense240Tail[dense240Tail.length - 1],
        { x: 102.7, y: 100.8 },
        { points: dense240Tail }
      ),
      false,
      'backward lift-off hook after sub-2px 240Hz tail samples must be rejected'
    );
    assert.equal(
      iosProfile.input.shouldCapturePointerUpEndpoint(
        { pointerType: 'pen', buttons: 1, pressure: 0.15 },
        dense240Tail[dense240Tail.length - 2],
        dense240Tail[dense240Tail.length - 1],
        { x: 105.8, y: 100.1 },
        { points: dense240Tail }
      ),
      true,
      'forward continuation after sub-2px 240Hz tail samples must still be captured'
    );

    // iOS reboundHysteresisPx override removed (aligned to desktop/android) and short segments stay curved
    assert.equal(iosProfile.input.reboundHysteresisPx, 0);
    assert.equal(iosProfile.rendering.adjustSegmentSteps(6, 0.4, 0), 1);
    assert.equal(iosProfile.rendering.adjustSegmentSteps(6, 0.9, 0), 2);
    assert.equal(iosProfile.rendering.adjustSegmentSteps(6, 0.9, 0.85), 2);
    assert.equal(iosProfile.rendering.adjustSegmentSteps(6, 2.0, 0), 2);
    assert.equal(iosProfile.rendering.adjustSegmentSteps(6, 3.0, 0), iosProfile.rendering.adjustSegmentSteps(6, 3.0, 0.85));

    const smudgeShape = [
      { x: 94, y: 112, pressure: 0.05 },
      ...makeLine(100, 100, 200, 100, 14, 0),
      { x: 205, y: 108, pressure: 0.02 }
    ];
    const cleanedShape = cleanIosShapePoints(smudgeShape, 8);
    assert.ok(cleanedShape.length < smudgeShape.length);

    const releaseArr = makeLine(100, 100, 200, 100, 12, 0);
    releaseArr.push({ x: 204, y: 106, pressure: 0.01 });
    const cleanedRelease = cleanIosReleasePoints(releaseArr, 6.5);
    assert.ok(cleanedRelease.length < releaseArr.length);

    // Su tratti piccoli e curvi (es. β su rigo da 16x26px), non tronca pance né codine
    const smallBeta = [
      ...makeLine(101, 125, 103, 105, 8, 0),
      ...makeLine(103, 105, 112, 108, 6, 0).slice(1),
      ...makeLine(112, 108, 106, 113, 6, 0).slice(1),
      ...makeLine(106, 113, 113, 121, 6, 0).slice(1),
      ...makeLine(113, 121, 103, 120, 6, 0).slice(1)
    ];
    const cleanedSmallBeta = cleanIosReleasePoints(smallBeta, 6.5);
    assert.ok(cleanedSmallBeta.length >= smallBeta.length - 4);

    // Su parentesi quadre [ ] con serifs corti da ~7px a pressione normale, preserva gli angoli
    const bracketWithSerifs = [
      ...makeLine(107, 100, 100, 100, 5, 0).map(p => ({ ...p, pressure: 0.35 })),
      ...makeLine(100, 100, 100, 150, 16, 0).slice(1).map(p => ({ ...p, pressure: 0.35 })),
      ...makeLine(100, 150, 107, 150, 5, 0).slice(1).map(p => ({ ...p, pressure: 0.35 }))
    ];
    const cleanedBracket = cleanIosReleasePoints(bracketWithSerifs, 6.5);
    assert.equal(cleanedBracket.length, bracketWithSerifs.length);
  });

  it('recognizes 120/240Hz iPadOS straight lines with landing/lift-off micro-hooks without mutating input', () => {
    const pts = [];
    // Micro-gancio di atterraggio inclinato (6px)
    pts.push({ x: 75, y: 207, pressure: 0.08 });
    pts.push({ x: 77, y: 204, pressure: 0.12 });
    pts.push({ x: 79, y: 201.5, pressure: 0.16 });
    // Corpo centrale a ~120Hz (55 punti lungo 200px) con micro-jitter +-0.65px
    for (let i = 0; i <= 54; i++) {
      const t = i / 54;
      const jitter = (i % 2 === 0 ? 0.6 : -0.6) * Math.sin(i * 0.7);
      pts.push({
        x: 80 + 200 * t,
        y: 200 + 2 * t + jitter,
        pressure: 0.22
      });
    }
    // Micro-gancio finale da sollevamento (7px verso l'alto-destra)
    pts.push({ x: 282, y: 199, pressure: 0.09 });
    pts.push({ x: 285, y: 195, pressure: 0.03 });

    const originalCopy = JSON.parse(JSON.stringify(pts));

    // Su desktop la stessa linea con micro-ganci non deve cambiare comportamento (resta rifiutata)
    assert.equal(evaluateUltraStraightLineCandidate(pts, { platform: 'desktop' }), null);

    // Su iOS/iPadOS viene riconosciuta e snappata in orizzontale
    const res = evaluateUltraStraightLineCandidate(pts, { platform: 'ios' });
    assert.ok(res, 'iPadOS straight line with landing/lift-off micro-hooks should snap');
    assert.equal(res.end.y, res.start.y);
    assert.ok(res.end.x - res.start.x >= 180);

    // Non distruttivo: pts originali intatti
    assert.deepEqual(pts, originalCopy);
  });

  it('does NOT falsely snap casual curves, short "1"/"l", genuine "L", or "c" arcs on iPadOS', () => {
    // Linea ondulata / curva casuale (3.2px bow)
    const casualLine = makeLine(50, 200, 230, 204, 36, 3.2);
    assert.equal(evaluateUltraStraightLineCandidate(casualLine, { platform: 'ios' }), null);

    // Tratto corto come cifra "1" o lettera "l" (55px)
    const shortStroke = makeLine(120, 100, 122, 155, 16, 0.2);
    assert.equal(evaluateUltraStraightLineCandidate(shortStroke, { platform: 'ios' }), null);

    // Lettera "L" genuina (asta verticale 80px + piede orizzontale 40px)
    const letterL = [
      ...makeLine(100, 100, 100, 180, 20, 0.2),
      ...makeLine(102, 180, 140, 180, 12, 0.2)
    ];
    assert.equal(evaluateUltraStraightLineCandidate(letterL, { platform: 'ios' }), null);

    // Arco "c"
    const arcC = [];
    for (let i = 0; i <= 24; i++) {
      const a = -Math.PI * 0.35 + (i / 24) * Math.PI * 1.1;
      arcC.push({ x: 160 - Math.cos(a) * 38, y: 160 + Math.sin(a) * 48, pressure: 0.25 });
    }
    assert.equal(evaluateUltraStraightLineCandidate(arcC, { platform: 'ios' }), null);
  });

  it('snaps hold-to-snap lines on iPadOS even with tail jitter cluster and final lift-off slip', () => {
    const pts = makeLine(80, 220, 240, 220, 28, 0.8);
    for (let j = 0; j < 30; j++) {
      pts.push({
        x: 240 + (j % 2 === 0 ? 2.1 : -2.1),
        y: 220 + (j % 3 === 0 ? -1.9 : 1.9),
        pressure: 0.15
      });
    }
    // Scatto finale da sollevamento Apple Pencil
    pts.push({ x: 245, y: 213, pressure: 0.02 });

    const cleaned = cleanIosLinePoints(pts, 6.5);
    assert.ok(cleaned.length < pts.length);

    const holdRes = evaluateLineHoldCandidate(pts, { platform: 'ios' });
    assert.ok(holdRes, 'iPadOS hold-to-snap should absorb tail cluster and lift-off slip');
    assert.ok(holdRes.end.x - holdRes.start.x >= 140);
  });

  it('brings Android profile to parity with unified incremental live rendering, HiDPI caps, sub-pixel dedup, cleaners, and RDP shape snap', () => {
    assert.equal(androidProfile.rendering.useContinuousRibbon, false);
    assert.equal(androidProfile.rendering.redrawActiveStrokeOnOverlay, false);
    assert.equal(androidProfile.rendering.smoothPressurePass, true);
    assert.ok(androidProfile.rendering.nibTangentMinSpanPx >= 4);
    assert.equal(androidProfile.rendering.maxOverlayDpr, 2.5);
    assert.equal(androidProfile.rendering.maxZoomDprBoost, 1.65);
    assert.equal(androidProfile.rendering.maxRenderDpr, 3.6);
    assert.equal(androidProfile.rendering.scratchMaxDim, 2400);
    assert.equal(iosProfile.rendering.scratchMaxDim, 2048);

    assert.equal(androidProfile.input.capturePointerUpEndpoint, true);
    assert.ok(androidProfile.input.dedupCoalescedMinDistPx > 0);
    assert.ok(androidProfile.input.landingStabilizePx > 0);
    assert.equal(androidProfile.recognition.shapeDetection, 'ios-istraw-rdp');
    assert.equal(androidProfile.recognition.cleanReleasePoints, cleanAndroidReleasePoints);
    assert.equal(androidProfile.recognition.cleanLinePoints, cleanAndroidLinePoints);
    assert.equal(androidProfile.recognition.cleanShapePoints, cleanAndroidShapePoints);

    const prev = { x: 100, y: 100 };
    const last = { x: 110, y: 100 };
    assert.equal(
      androidProfile.input.shouldCapturePointerUpEndpoint({ pointerType: 'pen', buttons: 0, pressure: 0 }, prev, last, { x: 112, y: 100 }),
      false
    );
    assert.equal(
      androidProfile.input.shouldCapturePointerUpEndpoint({ pointerType: 'pen', buttons: 1, pressure: 0.25 }, prev, last, { x: 112, y: 100.2 }),
      true
    );

    // Line snap with micro-hooks on Android
    const linePts = [
      { x: 75, y: 207, pressure: 0.08 },
      { x: 77, y: 204, pressure: 0.12 },
      ...makeLine(80, 200, 280, 202, 48, 0.5),
      { x: 284, y: 196, pressure: 0.03 }
    ];
    const lineRes = evaluateUltraStraightLineCandidate(linePts, { platform: 'android' });
    assert.ok(lineRes, 'Android straight line with micro-hooks should snap');

    // Rotated rectangle recognition via ios-istraw-rdp on Android
    const angle = 25 * Math.PI / 180;
    const ux = Math.cos(angle), uy = Math.sin(angle);
    const vx = -uy, vy = ux;
    const corners = [
      { x: 200 - 60 * ux - 35 * vx, y: 200 - 60 * uy - 35 * vy },
      { x: 200 + 60 * ux - 35 * vx, y: 200 + 60 * uy - 35 * vy },
      { x: 200 + 60 * ux + 35 * vx, y: 200 + 60 * uy + 35 * vy },
      { x: 200 - 60 * ux + 35 * vx, y: 200 - 60 * uy + 35 * vy }
    ];
    const rectPts = [];
    for (let s = 0; s < 4; s++) {
      const a = corners[s];
      const b = corners[(s + 1) % 4];
      const seg = makeLine(a.x, a.y, b.x, b.y, 12, 0.4);
      if (s > 0) seg.shift();
      rectPts.push(...seg);
    }
    const shapeRes = detectGeometricShape(rectPts, { platform: 'android' });
    assert.ok(shapeRes && shapeRes.kind === 'rectangle', `expected rotated rectangle on Android, got ${shapeRes?.kind}`);
  });
});
