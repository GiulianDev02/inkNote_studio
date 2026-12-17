/**
 * @module notebook/platform/profiles/desktop
 *
 * Profilo Desktop / Surface / Ibrido Windows-macOS-Linux.
 * Mantiene al 100% parametri, tolleranze e rendering attuali (zero regressioni su Surface/PC).
 */

import { shouldCaptureDesktopPointerUpEndpoint } from './stroke-cleaners.js';

export const desktopProfile = Object.freeze({
  family: 'desktop',

  pressure: Object.freeze({
    baseGain: 1.0,
    zeroPressureFallback: 0.28,
    minRenderWidthPx: 0.28
  }),

  input: Object.freeze({
    dropZeroPressureUnpressedMove: true,
    capturePointerUpEndpoint: true,
    dedupCoalescedMinDistPx: 0.65,
    shouldIgnoreUnpressedPenMove(e, drawingState) {
      if (drawingState && drawingState.isDrawing && e && e.pointerId === drawingState.currentPointerId) {
        const hasRealPressure = Boolean(drawingState.currentStroke && drawingState.currentStroke._hasSeenRealPressure);
        if (hasRealPressure && e.pointerType === 'pen' && e.buttons === 0 && !(e.pressure > 0)) {
          return true;
        }
        return false;
      }
      return Boolean(e && e.pointerType === 'pen' && e.buttons === 0 && !(e.pressure > 0));
    },
    shouldCapturePointerUpEndpoint(e, prevPt, lastPt, upPt, opts = null) {
      return shouldCaptureDesktopPointerUpEndpoint(
        e,
        prevPt,
        lastPt,
        upPt,
        opts ? { platform: 'desktop', ...opts } : { platform: 'desktop' }
      );
    }
  }),

  stabilizer: Object.freeze({
    defaultDtMs: 16.67,
    gaussianBlendScale: 1.0,
    gaussianShiftScale: 1.0,
    minDeadzonePx: 0,
    restDeadzoneMinPx: 1.38
  }),

  rendering: Object.freeze({
    alwaysJoinThinSegments: true,
    jointMinWidthThresholdPx: 0,
    useContinuousRibbon: false,
    redrawActiveStrokeOnOverlay: false,
    redrawActiveMaxPoints: 220,
    redrawActiveMaxPixels: 1_200_000,
    nibTangentMinSpanPx: 10,
    scratchMaxDim: 2800,
    maxOverlayDpr: 2.0,
    maxZoomDprBoost: 1.5,
    adjustSegmentSteps(baseSteps, segLen = Infinity) {
      if (baseSteps <= 1 || segLen <= 1.0) return 1;
      if (segLen <= 2.4) return Math.min(baseSteps, 2);
      return baseSteps;
    }
  }),

  recognition: Object.freeze({
    cleanReleasePoints: null,
    cleanLinePoints: null,
    releaseTailTrimRadius: 5.5,
    lineHold: Object.freeze({
      minChordLen: 45,
      minPathRatio: 0.93,
      maxRmsBase: 2.5,
      maxRmsFactor: 0.024,
      minTailCos: 0.72,
      signHysteresis: 2.5,
      tailTrimRadius: 5.5
    }),
    lineAuto: Object.freeze({
      minChordLen: 80,
      minPathRatio: 0.988,
      maxRmsBase: 1.1,
      maxRmsFactor: 0.007,
      maxPerpBase: 2.2,
      maxPerpFactor: 0.014,
      minEndCos: 0.94,
      axisSnapDeg: 2.5,
      maxSignChangesDivisor: 110,
      tailTrimRadius: 4.5
    })
  })
});
