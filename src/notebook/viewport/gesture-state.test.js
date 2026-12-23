import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createViewportGestureMachine,
  computePinchMidpoint,
  computeDoubleTapZoomScale,
  isQuickTapDotStroke,
  PINCH_REANCHOR_DEADZONE_PX,
  PINCH_REANCHOR_FLING_COOLDOWN_MS,
  SCROLL_AXIS_BREAKOUT_PX
} from './gesture-state.js';
import { computePinchTranslation } from './zoom-snap.js';

describe('viewport/gesture-state: pinch focal lock, 2->1 re-anchor deadzone & scroll breakout', () => {
  it('computes focal midpoint and locks sheet point strictly under fingers', () => {
    const p0 = { x: 200, y: 300 };
    const p1 = { x: 400, y: 500 };
    const startCenter = computePinchMidpoint(p0, p1);
    assert.deepEqual(startCenter, { x: 300, y: 400 });

    const startTransform = { x: 50, y: -100, scale: 1.0 };
    const newCenter = { x: 330, y: 420 };
    const next = computePinchTranslation({
      startCenter,
      startTransform,
      newCenter,
      targetScale: 1.8,
      viewportOrigin: { left: 0, top: 0 }
    });

    const contentX = (startCenter.x - startTransform.x) / startTransform.scale;
    const contentY = (startCenter.y - startTransform.y) / startTransform.scale;
    assert.ok(Math.abs(next.x + contentX * 1.8 - newCenter.x) < 1e-9);
    assert.ok(Math.abs(next.y + contentY * 1.8 - newCenter.y) < 1e-9);
  });

  it('handles 2 -> 1 finger lift with re-anchor deadzone and blocks accidental residual fling', () => {
    const gm = createViewportGestureMachine();
    gm.beginGestureRoot({
      transform: { x: 0, y: 0, scale: 1 },
      fitAnchored: false,
      now: 1000
    });
    gm.beginPinch({
      p0: { x: 200, y: 300 },
      p1: { x: 400, y: 500 },
      dist: 282.8,
      transform: { x: 0, y: 0, scale: 1 }
    });
    gm.commitPinch({
      dist: 320,
      center: { x: 310, y: 410 },
      transform: { x: -40, y: -80, scale: 1.5 }
    });
    assert.equal(gm.isPinchCommitted, true);

    // Solleviamo un dito lasciando il dito rimanente a (400, 500) -> entra in reanchoring, NON panCommitted
    const trRes = gm.transitionPinchToSingleFinger({
      remaining: { x: 400, y: 500 },
      transform: { x: -40, y: -80 },
      now: 1200
    });
    assert.equal(trRes.enteredReanchor, true);
    assert.equal(gm.mode, 'reanchoring');
    assert.equal(gm.isPanCommitted, false);
    assert.equal(gm.shouldAllowMomentumOnRelease({ now: 1250 }), false);

    // Micro-scatto fisiologico (< 12 px) mentre si solleva il secondo dito -> ignorato completamente
    const inside = gm.evaluateReanchorMove({
      x: 406,
      y: 505,
      transform: { x: -40, y: -80 }
    });
    assert.equal(inside.insideDeadzone, true);
    assert.equal(inside.committed, false);
    assert.equal(gm.mode, 'reanchoring');

    // Rilascio rapido dopo il primo dito: zero fling residuo
    assert.equal(
      gm.shouldAllowMomentumOnRelease({ now: 1200 + PINCH_REANCHOR_FLING_COOLDOWN_MS - 20 }),
      false
    );

    // Se invece il dito rimanente trascina intenzionalmente oltre la deadzone (>= 12 px):
    // passa a panning ri-ancorando senza salto improvviso di 12 px
    const outside = gm.evaluateReanchorMove({
      x: 400 + PINCH_REANCHOR_DEADZONE_PX + 2,
      y: 500,
      transform: { x: -40, y: -80 }
    });
    assert.equal(outside.committed, true);
    assert.equal(gm.mode, 'panning');
    assert.equal(gm.panStart.x, 400 + PINCH_REANCHOR_DEADZONE_PX + 2);
    assert.equal(gm.panStartTransform.x, -40);

    // Dopo la finestra anti-fling il momentum è consentito se si prosegue in pan intenzionale
    assert.equal(
      gm.shouldAllowMomentumOnRelease({ now: 1200 + PINCH_REANCHOR_FLING_COOLDOWN_MS + 40 }),
      true
    );
  });

  it('unlocks vertical scroll axis lock when dragging diagonally sideways on zoomed page', () => {
    const gm = createViewportGestureMachine();
    gm.beginSingleTouch({
      x: 300,
      y: 400,
      transform: { x: -120, y: -200 },
      now: 2000
    });
    gm.commitPan({ x: 300, y: 360, transform: { x: -120, y: -240 } });
    gm.lockScrollVerticalAxis({ x: 300, currentTransformX: -120 });
    assert.equal(gm.scrollAxisLocked, true);

    // Se la pagina è centrata/non scorrevole in X non sblocca
    assert.equal(gm.maybeBreakoutHorizontalScroll({
      x: 300 + SCROLL_AXIS_BREAKOUT_PX + 10,
      currentTransformX: -120,
      canHorizontalPan: false
    }), false);
    assert.equal(gm.scrollAxisLocked, true);

    // Piccolo spostamento laterale sotto soglia mantiene il blocco verticale
    assert.equal(gm.maybeBreakoutHorizontalScroll({
      x: 315,
      currentTransformX: -120,
      canHorizontalPan: true
    }), false);
    assert.equal(gm.scrollAxisLocked, true);

    // Spostamento laterale netto (>= 24 px) a pagina zoomata sblocca lo scorrimento orizzontale senza salto
    assert.equal(gm.maybeBreakoutHorizontalScroll({
      x: 300 + SCROLL_AXIS_BREAKOUT_PX + 2,
      currentTransformX: -120,
      canHorizontalPan: true
    }), true);
    assert.equal(gm.scrollAxisLocked, false);
    assert.equal(gm.panStart.x, 300 + SCROLL_AXIS_BREAKOUT_PX + 2);
  });

  it('preserves hadCommittedPinch on 2 -> 1 finger lift in fingerWriting mode without triggering single-finger pan', () => {
    const gm = createViewportGestureMachine();
    gm.beginGestureRoot({
      transform: { x: 0, y: 0, scale: 1 },
      fitAnchored: false,
      now: 1000
    });
    gm.beginPinch({
      p0: { x: 100, y: 200 },
      p1: { x: 280, y: 400 },
      dist: 268.3,
      transform: { x: 0, y: 0, scale: 1 }
    });
    gm.commitPinch({
      dist: 320,
      center: { x: 190, y: 320 },
      transform: { x: -20, y: -40, scale: 1.25 }
    });
    assert.equal(gm.hadCommittedPinch, true);

    gm.finishPinchHoldSingleFinger();
    assert.equal(gm.mode, 'idle');
    assert.equal(gm.isPinchingState, false);
    assert.equal(gm.isPanningState, false);
    assert.equal(gm.hadCommittedPinch, true);

    gm.reset();
    assert.equal(gm.hadCommittedPinch, false);
  });

  it('computes Google Maps style double-tap drag zoom scale (with optional inversion) and transitions states cleanly', () => {
    // Default Google Maps: dragging down (+Y) zooms in, dragging up (-Y) zooms out
    const zoomedIn = computeDoubleTapZoomScale({
      startScale: 1.0,
      anchorY: 200,
      currentY: 280,
      invertDirection: false
    });
    const zoomedOut = computeDoubleTapZoomScale({
      startScale: 1.0,
      anchorY: 200,
      currentY: 120,
      invertDirection: false
    });
    assert.ok(zoomedIn > 1.5, `expected zoom in > 1.5, got ${zoomedIn}`);
    assert.ok(zoomedOut < 0.7, `expected zoom out < 0.7, got ${zoomedOut}`);

    // Inverted: dragging down zooms out, dragging up zooms in
    assert.ok(
      computeDoubleTapZoomScale({ startScale: 1.0, anchorY: 200, currentY: 280, invertDirection: true }) < 0.7
    );
    assert.ok(
      computeDoubleTapZoomScale({ startScale: 1.0, anchorY: 200, currentY: 120, invertDirection: true }) > 1.5
    );

    // Clamping limits
    assert.equal(
      computeDoubleTapZoomScale({ startScale: 1.0, anchorY: 0, currentY: 5000, minScale: 0.25, maxScale: 4 }),
      4
    );
    assert.equal(
      computeDoubleTapZoomScale({ startScale: 1.0, anchorY: 0, currentY: -5000, minScale: 0.25, maxScale: 4 }),
      0.25
    );

    // Machine transitions: pending -> committed -> reanchor -> reset
    const gm = createViewportGestureMachine();
    gm.beginDoubleTapZoom({ x: 180, y: 320, transform: { x: 10, y: -20, scale: 1.2 }, now: 500 });
    assert.equal(gm.mode, 'double-tap-zoom-pending');
    assert.equal(gm.isDoubleTapZoomState, true);
    assert.equal(gm.isDoubleTapZoomCommitted, false);
    assert.deepEqual(gm.doubleTapZoomPivot, { x: 180, y: 320 });

    gm.commitDoubleTapZoom({ y: 332, transform: { x: 10, y: -20, scale: 1.2 } });
    assert.equal(gm.mode, 'double-tap-zoom');
    assert.equal(gm.isDoubleTapZoomCommitted, true);
    assert.equal(gm.doubleTapZoomStartY, 332);

    gm.reanchorDoubleTapZoom({ y: 360, transform: { x: -5, y: -40, scale: 1.6 } });
    assert.equal(gm.doubleTapZoomStartY, 360);
    assert.deepEqual(gm.doubleTapZoomStartTransform, { x: -5, y: -40, scale: 1.6 });

    gm.reset();
    assert.equal(gm.mode, 'idle');
    assert.equal(gm.isDoubleTapZoomState, false);
    assert.equal(gm.isDoubleTapZoomCommitted, false);
  });

  it('identifies quick tap dot strokes accurately across zoom scales while preserving real strokes', () => {
    // 1-point tap dot
    assert.equal(
      isQuickTapDotStroke({ points: [{ x: 100, y: 120 }], captureScale: 1.0 }, { durationMs: 80 }),
      true
    );

    // Small jitter within 14 CSS px at captureScale = 0.5 (maxSpanPage = 28)
    assert.equal(
      isQuickTapDotStroke({
        points: [{ x: 100, y: 100 }, { x: 112, y: 110 }],
        captureScale: 0.5
      }, { durationMs: 120 }),
      true
    );

    // Same page distance at captureScale = 1.0 exceeds 14 CSS px -> NOT a dot
    assert.equal(
      isQuickTapDotStroke({
        points: [{ x: 100, y: 100 }, { x: 112, y: 110 }],
        captureScale: 1.0
      }, { durationMs: 120 }),
      false
    );

    // Recognized shape, empty points, too many points, or long duration -> NOT a dot
    assert.equal(
      isQuickTapDotStroke({ isShape: true, points: [{ x: 10, y: 10 }], captureScale: 1.0 }, { durationMs: 50 }),
      false
    );
    assert.equal(
      isQuickTapDotStroke({ points: [], captureScale: 1.0 }, { durationMs: 50 }),
      false
    );
    assert.equal(
      isQuickTapDotStroke({
        points: Array.from({ length: 11 }, (_, i) => ({ x: 10 + i * 0.5, y: 10 })),
        captureScale: 1.0
      }, { durationMs: 80 }),
      false
    );
    assert.equal(
      isQuickTapDotStroke({ points: [{ x: 10, y: 10 }], captureScale: 1.0 }, { durationMs: 420 }),
      false
    );
  });
});

