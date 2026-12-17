import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeFitWidthScale,
  computePinchSnapTolerance,
  computeFitWidthAlignedX,
  computePinchTranslation,
  resolvePinchScaleWithSnap,
  resolvePinchReleaseSnap,
  resolveWheelScaleWithSnap,
  resolveStepZoomWithSnap,
  resolveWebkitGestureScale,
  FIT_WIDTH_BREAKOUT_RATIO,
  FIT_WIDTH_REARM_RATIO,
  WHEEL_BREAKOUT_DELTA
} from './zoom-snap.js';

describe('viewport/zoom-snap: magnetic edge snap, smooth breakout hysteresis & margin alignment', () => {
  it('computes exact fitWidthScale clamped to viewport limits', () => {
    const fitSurfaceGo = computeFitWidthScale({ viewportWidth: 1200, pageWidth: 794 });
    assert.ok(Math.abs(fitSurfaceGo - (1200 / 794)) < 1e-6);

    const fitWide = computeFitWidthScale({ viewportWidth: 3800, pageWidth: 794, maxScale: 4.0 });
    assert.equal(fitWide, 4.0);

    assert.equal(computeFitWidthScale({ viewportWidth: 0 }), null);
  });

  it('computes exact horizontal alignment so page edges touch viewport margins (0 and vw)', () => {
    const vw = 1000;
    const fit = computeFitWidthScale({ viewportWidth: vw, pageWidth: 794 });
    const x = computeFitWidthAlignedX({
      viewportWidth: vw,
      pageWidth: 794,
      pageLeftOffset: 40,
      scale: fit
    });
    const screenLeft = x + 40 * fit;
    const screenRight = screenLeft + 794 * fit;
    assert.ok(Math.abs(screenLeft) < 1e-6);
    assert.ok(Math.abs(screenRight - vw) < 1e-6);
  });

  it('magnetically snaps during active pinch near fitWidthScale and breaks out smoothly without jumping', () => {
    const vw = 1200;
    const fit = computeFitWidthScale({ viewportWidth: vw, pageWidth: 794 });
    const tol = computePinchSnapTolerance({ viewportWidth: vw });

    // Avvicinamento entro tolleranza -> aggancio magnetico immediato
    const snapped = resolvePinchScaleWithSnap({
      rawScale: fit * (1 - tol * 0.5),
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: false,
      breakoutLocked: false
    });
    assert.equal(snapped.snappedNow, true);
    assert.equal(snapped.anchored, true);
    assert.equal(snapped.scale, fit);

    // Piccole oscillazioni mentre ancorato restano bloccate su fitWidthScale
    const held = resolvePinchScaleWithSnap({
      rawScale: fit * (1 + FIT_WIDTH_BREAKOUT_RATIO * 0.6),
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: true,
      breakoutLocked: false
    });
    assert.equal(held.anchored, true);
    assert.equal(held.brokeOutNow, false);
    assert.equal(held.scale, fit);

    // Superando la soglia di breakout si sgancia dolcemente partendo da fitWidthScale (zero salto del 4.8%)
    const broke = resolvePinchScaleWithSnap({
      rawScale: fit * (1 + FIT_WIDTH_BREAKOUT_RATIO + 0.01),
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: true,
      breakoutLocked: false
    });
    assert.equal(broke.anchored, false);
    assert.equal(broke.brokeOutNow, true);
    assert.equal(broke.breakoutLocked, true);
    assert.ok(broke.scale > fit && broke.scale < fit * 1.02);

    // Finché breakoutLocked è attivo e si resta vicini, non ri-aggancia subito oscillando
    const noImmediateResnap = resolvePinchScaleWithSnap({
      rawScale: fit * 1.01,
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: false,
      breakoutLocked: true
    });
    assert.equal(noImmediateResnap.anchored, false);
    assert.equal(noImmediateResnap.breakoutLocked, true);

    // Allontanandosi molto oltre FIT_WIDTH_REARM_RATIO si riarma per il ritorno
    const rearmed = resolvePinchScaleWithSnap({
      rawScale: fit * (1 + FIT_WIDTH_REARM_RATIO + 0.02),
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: false,
      breakoutLocked: true
    });
    assert.equal(rearmed.breakoutLocked, false);
  });

  it('snaps cleanly to fitWidthScale on pinch release unless user actively broke out', () => {
    const vw = 1200;
    const fit = computeFitWidthScale({ viewportWidth: vw, pageWidth: 794 });
    const tol = computePinchSnapTolerance({ viewportWidth: vw });

    const snapped = resolvePinchReleaseSnap({
      currentScale: fit * (1 - tol * 0.75),
      fitWidthScale: fit,
      viewportWidth: vw
    });
    assert.equal(snapped.anchored, true);
    assert.equal(snapped.snapped, true);
    assert.equal(snapped.scale, fit);

    // Se l'utente aveva fatto breakout intenzionale nella stessa gesture, il release lo rispetta
    const respectedBreakout = resolvePinchReleaseSnap({
      currentScale: fit * 1.02,
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: false,
      breakoutLocked: true
    });
    assert.equal(respectedBreakout.anchored, false);
    assert.equal(respectedBreakout.snapped, false);

    const freeZoom = resolvePinchReleaseSnap({
      currentScale: fit * 1.15,
      fitWidthScale: fit,
      viewportWidth: vw
    });
    assert.equal(freeZoom.anchored, false);
    assert.equal(freeZoom.snapped, false);
    assert.ok(Math.abs(freeZoom.scale - fit * 1.15) < 1e-6);
  });

  it('handles Ctrl+wheel magnetic snap, breakout accumulation, and cooldown', () => {
    const vw = 1200;
    const fit = computeFitWidthScale({ viewportWidth: vw, pageWidth: 794 });

    const snapped = resolveWheelScaleWithSnap({
      currentScale: fit * 0.96,
      zoomFactor: 1.04,
      deltaY: -4,
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: false,
      now: 1000
    });
    assert.equal(snapped.anchored, true);
    assert.equal(snapped.snappedNow, true);
    assert.equal(snapped.scale, fit);

    const held = resolveWheelScaleWithSnap({
      currentScale: fit,
      zoomFactor: 1.10,
      deltaY: -10,
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: true,
      breakoutAccum: 0,
      now: 1040,
      lastWheelTs: 1000
    });
    assert.equal(held.anchored, true);
    assert.equal(held.scale, fit);
    assert.equal(held.breakoutAccum, -10);

    const broke = resolveWheelScaleWithSnap({
      currentScale: fit,
      zoomFactor: 1.25,
      deltaY: -(WHEEL_BREAKOUT_DELTA),
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: true,
      breakoutAccum: -10,
      now: 1060,
      lastWheelTs: 1040
    });
    assert.equal(broke.anchored, false);
    assert.equal(broke.brokeOutNow, true);
    assert.ok(broke.scale > fit);
    assert.ok(broke.cooldownUntil > 1060);

    const duringCooldown = resolveWheelScaleWithSnap({
      currentScale: broke.scale,
      zoomFactor: 0.95,
      deltaY: 5,
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: false,
      now: 1120,
      cooldownUntil: broke.cooldownUntil
    });
    assert.equal(duringCooldown.anchored, false);
  });

  it('snaps step zoom (+/-) when approaching fitWidthScale and un-anchors when already anchored', () => {
    const vw = 1200;
    const fit = computeFitWidthScale({ viewportWidth: vw, pageWidth: 794 });

    const snapped = resolveStepZoomWithSnap({
      currentScale: 1.30,
      factor: 1.2,
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: false
    });
    assert.equal(snapped.anchored, true);
    assert.equal(snapped.scale, fit);

    const steppedOut = resolveStepZoomWithSnap({
      currentScale: fit,
      factor: 1.2,
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: true
    });
    assert.equal(steppedOut.anchored, false);
    assert.ok(steppedOut.scale > fit * 1.19);
  });

  it('keeps pinch and trackpad zoom anchored strictly under finger midpoint despite toolbar/sidebar viewport offset', () => {
    const viewportOrigin = { left: 240, top: 104 };
    const startTransform = { x: 40, y: -120, scale: 1.0 };
    const startCenter = { x: 640, y: 404 };
    const newCenter = { x: 670, y: 424 };
    const targetScale = 2.0;

    const next = computePinchTranslation({
      startCenter,
      startTransform,
      newCenter,
      targetScale,
      viewportOrigin
    });

    const contentX = (startCenter.x - viewportOrigin.left - startTransform.x) / startTransform.scale;
    const contentY = (startCenter.y - viewportOrigin.top - startTransform.y) / startTransform.scale;
    const resultScreenX = viewportOrigin.left + next.x + contentX * targetScale;
    const resultScreenY = viewportOrigin.top + next.y + contentY * targetScale;

    assert.ok(Math.abs(resultScreenX - newCenter.x) < 1e-9);
    assert.ok(Math.abs(resultScreenY - newCenter.y) < 1e-9);
  });

  it('maps cumulative WebKit GestureEvent e.scale relative to breakout anchor and clamps to limits', () => {
    assert.ok(Math.abs(resolveWebkitGestureScale({
      gestureScale: 1.25,
      anchorGestureScale: 1.0,
      anchorScale: 1.0
    }) - 1.25) < 1e-9);

    assert.ok(Math.abs(resolveWebkitGestureScale({
      gestureScale: 1.59,
      anchorGestureScale: 1.06,
      anchorScale: 1.2
    }) - 1.8) < 1e-9);

    assert.equal(resolveWebkitGestureScale({
      gestureScale: 10,
      anchorGestureScale: 1.0,
      anchorScale: 1.5,
      minScale: 0.25,
      maxScale: 4.0
    }), 4.0);
  });
});
