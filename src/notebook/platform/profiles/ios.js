/**
 * @module notebook/platform/profiles/ios
 *
 * Profilo iPadOS / iOS + Apple Pencil (1ª/2ª gen, USB-C, Pro) per Safari, Chrome (`CriOS`) e WKWebView:
 *   - Filtro anti-hover in chiusura (`buttons === 0 && pressure === 0` dopo contatto reale) e
 *     cattura controllata di `pointerup` (previene codine/sbavature da sollevamento Apple Pencil Pro)
 *   - Stabilizzazione iniziale d'atterraggio e filtraggio pressione/spaziale a 120/240Hz
 *   - Rendering incrementale unificato per live ink + tratto finale unificato in PDF/canvas
 *   - DPR Retina adattivo allo zoom, scratch canvas ampio e prediction 2x
 *   - Pre-pulizia non distruttiva testa/coda + ricampionamento uniforme per linee e forme su vetro
 */

import { clamp01 } from '../../../shared/core/helpers.js';
import {
  cleanStylusReleasePoints,
  cleanStylusShapePoints,
  cleanStylusLinePoints,
  shouldCaptureStylusPointerUpEndpoint
} from './stroke-cleaners.js';

export function cleanIosReleasePoints(rawPoints, tailTrimRadius = 6.5, opts = null) {
  return cleanStylusReleasePoints(rawPoints, tailTrimRadius, opts);
}

export function cleanIosShapePoints(rawPoints, tailTrimRadius = 10.5, opts = null) {
  return cleanStylusShapePoints(rawPoints, tailTrimRadius, opts);
}

export function cleanIosLinePoints(rawPoints, tailTrimRadius = 7.5, opts = null) {
  return cleanStylusLinePoints(rawPoints, tailTrimRadius, opts);
}

export const iosProfile = Object.freeze({
  family: 'ios',

  pressure: Object.freeze({
    baseGain: 1.54,
    zeroPressureFallback: 0.28,
    minRenderWidthPx: 0.30,
    responseGamma: 0.94
  }),

  input: Object.freeze({
    dropZeroPressureUnpressedMove: false,
    capturePointerUpEndpoint: true,
    dedupCoalescedMinDistPx: 1.15,
    reboundHysteresisPx: 2.45,
    landingStabilizePx: 2.6,
    shouldIgnoreUnpressedPenMove(e, drawingState) {
      if (drawingState && drawingState.isDrawing && e && e.pointerId === drawingState.currentPointerId) {
        // Apple Pencil Pro / iPadOS Hover: se nello stroke corrente abbiamo già ricevuto pressione reale,
        // un evento successivo con buttons===0 e pressure<=0 indica che la punta si è staccata in hover:
        // scartarlo previene le sbavature a fine tratto.
        const hasRealPressure = Boolean(drawingState.currentStroke && drawingState.currentStroke._hasSeenRealPressure);
        if (hasRealPressure && e.pointerType === 'pen' && e.buttons === 0 && !(e.pressure > 0)) {
          return true;
        }
        return false;
      }
      return Boolean(e && e.pointerType === 'pen' && e.buttons === 0 && !(e.pressure > 0));
    },
    shouldCapturePointerUpEndpoint(e, prevPt, lastPt, upPt, opts = null) {
      return shouldCaptureStylusPointerUpEndpoint(
        e,
        prevPt,
        lastPt,
        upPt,
        opts ? { platform: 'ios', ...opts } : null
      );
    }
  }),

  stabilizer: Object.freeze({
    defaultDtMs: 8.33,
    gaussianBlendScale: 0.92,
    gaussianShiftScale: 0.96,
    defaultPressureSmoothing: 50,
    minDeadzonePx(s) {
      const clamped = clamp01(s);
      return clamped > 0.02 ? Math.min(0.85, 0.18 + 0.67 * ((clamped - 0.02) / 0.73)) : 0;
    },
    restDeadzoneMinPx: 1.85,
    holdToleranceMinPx: 10.5
  }),

  rendering: Object.freeze({
    alwaysJoinThinSegments: true,
    jointMinWidthThresholdPx: 0,
    useContinuousRibbon: false,
    smoothPressurePass: true,
    redrawActiveStrokeOnOverlay: false,
    redrawActiveMaxPoints: 480,
    redrawActiveMaxPixels: 2_400_000,
    nibTangentMinSpanPx: 11,
    scratchMaxDim: 3600,
    maxZoomDprBoost: 1.85,
    maxRenderDpr: 3.8,
    maxOverlayDpr: 3.0,
    predictionDpr: 2,
    adjustSegmentSteps(baseSteps, segLen) {
      if (baseSteps <= 1 || segLen <= 1.0) return 1;
      if (segLen <= 2.4) return Math.min(baseSteps, 2);
      if (segLen <= 10.0) return Math.min(baseSteps, 3);
      if (segLen <= 24.0) return Math.min(baseSteps, 4);
      return Math.min(baseSteps, 5);
    }
  }),

  recognition: Object.freeze({
    cleanReleasePoints: cleanIosReleasePoints,
    cleanLinePoints: cleanIosLinePoints,
    cleanShapePoints: cleanIosShapePoints,
    shapeDetection: 'ios-istraw-rdp',
    releaseTailTrimRadius: 6.5,
    lineHold: Object.freeze({
      minChordLen: 38,
      minPathRatio: 0.89,
      maxRmsBase: 3.6,
      maxRmsFactor: 0.032,
      minTailCos: 0.54,
      signHysteresis: 3.1,
      tailTrimRadius: 10.5
    }),
    lineAuto: Object.freeze({
      minChordLen: 75,
      minPathRatio: 0.980,
      maxRmsBase: 1.45,
      maxRmsFactor: 0.009,
      maxPerpBase: 2.8,
      maxPerpFactor: 0.015,
      minEndCos: 0.90,
      axisSnapDeg: 3.0,
      maxSignChangesDivisor: 100,
      tailTrimRadius: 7.5
    })
  })
});
