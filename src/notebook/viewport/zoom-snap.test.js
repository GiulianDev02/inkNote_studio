import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeFitWidthScale,
  computePinchSnapTolerance,
  computePinchTranslation,
  resolvePinchScaleWithSnap,
  resolveWheelScaleWithSnap,
  resolveStepZoomWithSnap,
  resolveWebkitGestureScale,
  WHEEL_BREAKOUT_DELTA
} from './zoom-snap.js';

describe('viewport/zoom-snap: fit-to-width magnetic snap & breakout', () => {
  it('computes exact fitWidthScale clamped to viewport limits', () => {
    const fitSurfaceGo = computeFitWidthScale({ viewportWidth: 1200, pageWidth: 794 });
    assert.ok(Math.abs(fitSurfaceGo - (1200 / 794)) < 1e-6);

    const fitWide = computeFitWidthScale({ viewportWidth: 3800, pageWidth: 794, maxScale: 4.0 });
    assert.equal(fitWide, 4.0);

    assert.equal(computeFitWidthScale({ viewportWidth: 0 }), null);
  });

  it('snaps pinch scale to fitWidthScale when page edges approach viewport edges', () => {
    const vw = 1200;
    const fit = computeFitWidthScale({ viewportWidth: vw, pageWidth: 794 });
    const tol = computePinchSnapTolerance({ viewportWidth: vw });

    const snapRes = resolvePinchScaleWithSnap({
      rawScale: fit * (1 - tol * 0.6),
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: false,
      breakoutLocked: false
    });
    assert.equal(snapRes.anchored, true);
    assert.equal(snapRes.snappedNow, true);
    assert.equal(snapRes.scale, fit);
  });

  it('holds fitWidthScale during tiny fluctuations and breaks out continuously without reverse snap', () => {
    const vw = 1200;
    const fit = computeFitWidthScale({ viewportWidth: vw, pageWidth: 794 });

    // Piccola variazione involontaria durante lo scorrimento a 2 dita (< breakout threshold 2.5%)
    const held = resolvePinchScaleWithSnap({
      rawScale: fit * 1.015,
      startScale: fit,
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: true,
      breakoutLocked: false
    });
    assert.equal(held.anchored, true);
    assert.equal(held.scale, fit);
    assert.equal(held.brokeOutNow, false);

    // L'utente forza il pinch oltre la soglia di uscita -> breakout continuo senza stallo a fitWidthScale
    const broken = resolvePinchScaleWithSnap({
      rawScale: fit * 1.15,
      startScale: fit,
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: true,
      breakoutLocked: false
    });
    assert.equal(broken.anchored, false);
    assert.equal(broken.brokeOutNow, true);
    assert.equal(broken.breakoutLocked, true);
    assert.ok(broken.scale > fit * 1.10);

    // Nel gesto già sbloccato (breakoutLocked = true) non riaggancia subito
    const afterBreak = resolvePinchScaleWithSnap({
      rawScale: fit * 1.02,
      startScale: fit,
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: false,
      breakoutLocked: true
    });
    assert.equal(afterBreak.anchored, false);
    assert.ok(Math.abs(afterBreak.scale - fit * 1.02) < 1e-6);

    // Se parto leggermente sotto fitWidthScale (0.99*fit) e faccio pinch-out (0.985*fit),
    // NON deve riagganciare in avanti verso fitWidthScale
    const movingAway = resolvePinchScaleWithSnap({
      rawScale: fit * 0.985,
      startScale: fit * 0.99,
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: false,
      breakoutLocked: false
    });
    assert.equal(movingAway.anchored, false);
    assert.equal(movingAway.snappedNow, false);
    assert.ok(Math.abs(movingAway.scale - fit * 0.985) < 1e-6);
  });

  it('handles Ctrl+wheel magnetic snap, breakout accumulation, and cooldown', () => {
    const vw = 1200;
    const fit = computeFitWidthScale({ viewportWidth: vw, pageWidth: 794 });

    // Avvicinamento con Ctrl+wheel entra nello snap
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

    // Micro-scatto involontario resta ancorato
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

    // Pressione continua oltre la soglia forza l'uscita e imposta cooldown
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

    // Durante il cooldown un piccolo ritorno non riaggancia immediatamente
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

    // Da 1.30x con +20% attraversa fit (~1.51x) -> aggancia esatto
    const snapped = resolveStepZoomWithSnap({
      currentScale: 1.30,
      factor: 1.2,
      fitWidthScale: fit,
      viewportWidth: vw,
      anchored: false
    });
    assert.equal(snapped.anchored, true);
    assert.equal(snapped.scale, fit);

    // Se già ancorato, premere + sblocca e applica lo step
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

    // Punto nel foglio sotto il centro iniziale:
    // contentX = (640 - 240 - 40) / 1 = 360
    // contentY = (404 - 104 - (-120)) / 1 = 420
    const next = computePinchTranslation({
      startCenter,
      startTransform,
      newCenter,
      targetScale,
      viewportOrigin
    });

    // Posizione a schermo risultante dello stesso punto nel foglio:
    // screenX = vpLeft + next.x + contentX * targetScale
    const contentX = (startCenter.x - viewportOrigin.left - startTransform.x) / startTransform.scale;
    const contentY = (startCenter.y - viewportOrigin.top - startTransform.y) / startTransform.scale;
    const resultScreenX = viewportOrigin.left + next.x + contentX * targetScale;
    const resultScreenY = viewportOrigin.top + next.y + contentY * targetScale;

    assert.ok(Math.abs(resultScreenX - newCenter.x) < 1e-9);
    assert.ok(Math.abs(resultScreenY - newCenter.y) < 1e-9);
  });

  it('maps cumulative WebKit GestureEvent e.scale relative to breakout anchor and clamps to limits', () => {
    // Partenza a 1.0x, e.scale = 1.25 -> 1.25x
    assert.ok(Math.abs(resolveWebkitGestureScale({
      gestureScale: 1.25,
      anchorGestureScale: 1.0,
      anchorScale: 1.0
    }) - 1.25) < 1e-9);

    // Dopo breakout a e.scale = 1.06 ri-ancorato su fitWidthScale = 1.2:
    // quando e.scale prosegue a 1.59, fattore relativo = 1.59 / 1.06 = 1.5 -> 1.8x
    assert.ok(Math.abs(resolveWebkitGestureScale({
      gestureScale: 1.59,
      anchorGestureScale: 1.06,
      anchorScale: 1.2
    }) - 1.8) < 1e-9);

    // Clamp ai limiti viewport
    assert.equal(resolveWebkitGestureScale({
      gestureScale: 10,
      anchorGestureScale: 1.0,
      anchorScale: 1.5,
      minScale: 0.25,
      maxScale: 4.0
    }), 4.0);
  });
});

