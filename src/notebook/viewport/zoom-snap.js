/**
 * @module notebook/viewport/zoom-snap
 *
 * Logica pura (zero DOM) per:
 *   - Calcolo della scala di adattamento alla larghezza schermo (`fitWidthScale`)
 *   - Snap magnetico morbido ai bordi del viewport durante pinch, Ctrl+rotella e step
 *   - Isteresi di sgancio (breakout) e riallineamento orizzontale sui margini
 */

import { PAGE_WIDTH } from '../render/canvas-helpers.js';

export const FIT_WIDTH_EDGE_TOLERANCE_PX = 20;
export const FIT_WIDTH_SNAP_MIN_RATIO = 0.022;
export const FIT_WIDTH_SNAP_MAX_RATIO = 0.036;
export const FIT_WIDTH_BREAKOUT_RATIO = 0.048;
export const FIT_WIDTH_REARM_RATIO = 0.075;

export const WHEEL_BREAKOUT_DELTA = 32;
export const WHEEL_BREAKOUT_COOLDOWN_MS = 320;
export const WHEEL_IDLE_RESET_MS = 260;

function _clampScale(scale, minScale, maxScale) {
  const min = Number.isFinite(minScale) && minScale > 0 ? minScale : 0.25;
  const max = Number.isFinite(maxScale) && maxScale >= min ? maxScale : 4.0;
  if (!Number.isFinite(scale)) return min;
  return Math.min(max, Math.max(min, scale));
}

/**
 * Calcola il fattore di scala per cui la pagina occupa esattamente l'intera
 * larghezza utile del viewport.
 */
export function computeFitWidthScale({
  viewportWidth,
  pageWidth = PAGE_WIDTH,
  minScale = 0.25,
  maxScale = 4.0
} = {}) {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return null;
  const baseW = Number.isFinite(pageWidth) && pageWidth > 0 ? pageWidth : PAGE_WIDTH;
  return _clampScale(viewportWidth / baseW, minScale, maxScale);
}

/**
 * Calcola la tolleranza relativa di snap attorno a `fitWidthScale` calibrata
 * sui margini visivi dello schermo (~20px complessivi).
 */
export function computePinchSnapTolerance({ viewportWidth } = {}) {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return FIT_WIDTH_SNAP_MAX_RATIO;
  }
  const edgeRatio = (FIT_WIDTH_EDGE_TOLERANCE_PX * 2) / viewportWidth;
  return Math.min(FIT_WIDTH_SNAP_MAX_RATIO, Math.max(FIT_WIDTH_SNAP_MIN_RATIO, edgeRatio));
}

/**
 * Calcola la coordinata `viewport.x` che centra esattamente il foglio sui margini
 * destro e sinistro dello schermo quando è ancorato a `fitWidthScale`.
 */
export function computeFitWidthAlignedX({
  viewportWidth,
  pageWidth = PAGE_WIDTH,
  pageLeftOffset = 0,
  scale = 1
} = {}) {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return 0;
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const basePageW = Number.isFinite(pageWidth) && pageWidth > 0 ? pageWidth : PAGE_WIDTH;
  const safeOffset = Number.isFinite(pageLeftOffset) ? pageLeftOffset : 0;
  const scaledPageW = basePageW * safeScale;
  return (viewportWidth - scaledPageW) / 2 - safeOffset * safeScale;
}

/**
 * Risolve la scala durante un pinch attivo applicando uno snap magnetico fluido
 * sui margini dello schermo con isteresi di breakout senza salti bruschi.
 */
export function resolvePinchScaleWithSnap({
  rawScale,
  prevScale = null,
  fitWidthScale,
  viewportWidth,
  anchored = false,
  breakoutLocked = false,
  minScale = 0.25,
  maxScale = 4.0
} = {}) {
  const clampedRaw = _clampScale(rawScale, minScale, maxScale);
  if (!Number.isFinite(fitWidthScale) || fitWidthScale <= 0) {
    return {
      scale: clampedRaw,
      anchored: false,
      snappedNow: false,
      brokeOutNow: false,
      breakoutLocked
    };
  }

  const snapTol = computePinchSnapTolerance({ viewportWidth });
  const relDiff = Math.abs(clampedRaw - fitWidthScale) / fitWidthScale;

  if (anchored) {
    if (relDiff < FIT_WIDTH_BREAKOUT_RATIO) {
      return {
        scale: fitWidthScale,
        anchored: true,
        snappedNow: false,
        brokeOutNow: false,
        breakoutLocked: false
      };
    }

    // Sgancio progressivo a partire da fitWidthScale senza salto istantaneo del 4.8%
    const sign = clampedRaw >= fitWidthScale ? 1 : -1;
    const thresholdScale = fitWidthScale * (1 + sign * FIT_WIDTH_BREAKOUT_RATIO);
    const excessRatio = (thresholdScale > 0) ? (clampedRaw / thresholdScale) : 1;
    const smoothBroken = _clampScale(fitWidthScale * excessRatio, minScale, maxScale);
    return {
      scale: smoothBroken,
      anchored: false,
      snappedNow: false,
      brokeOutNow: true,
      breakoutLocked: true
    };
  }

  if (breakoutLocked) {
    const unlockedByDistance = relDiff >= FIT_WIDTH_REARM_RATIO;
    return {
      scale: clampedRaw,
      anchored: false,
      snappedNow: false,
      brokeOutNow: false,
      breakoutLocked: !unlockedByDistance
    };
  }

  const crossedFit =
    Number.isFinite(prevScale) &&
    prevScale > 0 &&
    ((prevScale < fitWidthScale * (1 - 1e-4) && clampedRaw > fitWidthScale) ||
     (prevScale > fitWidthScale * (1 + 1e-4) && clampedRaw < fitWidthScale));

  if (relDiff <= snapTol || (crossedFit && relDiff <= snapTol * 1.45)) {
    return {
      scale: fitWidthScale,
      anchored: true,
      snappedNow: true,
      brokeOutNow: false,
      breakoutLocked: false
    };
  }

  return {
    scale: clampedRaw,
    anchored: false,
    snappedNow: false,
    brokeOutNow: false,
    breakoutLocked: false
  };
}

/**
 * Al termine del pinch (rilascio dita o gestureend trackpad), aggancia con precisione
 * a `fitWidthScale` se lo zoom finale si è fermato entro la tolleranza ai bordi schermo.
 */
export function resolvePinchReleaseSnap({
  currentScale,
  fitWidthScale,
  viewportWidth,
  anchored = false,
  breakoutLocked = false,
  minScale = 0.25,
  maxScale = 4.0
} = {}) {
  const clamped = _clampScale(currentScale, minScale, maxScale);
  if (!Number.isFinite(fitWidthScale) || fitWidthScale <= 0) {
    return { scale: clamped, anchored: false, snapped: false };
  }
  if (anchored) {
    return {
      scale: fitWidthScale,
      anchored: true,
      snapped: Math.abs(clamped - fitWidthScale) / fitWidthScale > 1e-5
    };
  }
  const snapTol = computePinchSnapTolerance({ viewportWidth });
  const relDiff = Math.abs(clamped - fitWidthScale) / fitWidthScale;
  if (!breakoutLocked && relDiff <= snapTol * 1.15) {
    return {
      scale: fitWidthScale,
      anchored: true,
      snapped: relDiff > 1e-5
    };
  }
  return {
    scale: clamped,
    anchored: false,
    snapped: false
  };
}

/**
 * Risolve lo zoom tramite rotella Ctrl+wheel / pinch trackpad applicando snap e resistenza d'uscita.
 */
export function resolveWheelScaleWithSnap({
  currentScale,
  zoomFactor,
  deltaY = 0,
  fitWidthScale,
  viewportWidth,
  anchored = false,
  breakoutAccum = 0,
  now = 0,
  cooldownUntil = 0,
  lastWheelTs = 0,
  minScale = 0.25,
  maxScale = 4.0
} = {}) {
  const safeCurrent = _clampScale(currentScale, minScale, maxScale);
  const rawNext = _clampScale(safeCurrent * (Number.isFinite(zoomFactor) ? zoomFactor : 1), minScale, maxScale);

  if (!Number.isFinite(fitWidthScale) || fitWidthScale <= 0) {
    return {
      scale: rawNext,
      anchored: false,
      breakoutAccum: 0,
      cooldownUntil,
      snappedNow: false,
      brokeOutNow: false
    };
  }

  const absDelta = Math.abs(Number.isFinite(deltaY) ? deltaY : 0);
  const idleExpired = lastWheelTs > 0 && now > 0 && (now - lastWheelTs) > WHEEL_IDLE_RESET_MS;
  let nextAccum = idleExpired ? 0 : breakoutAccum;

  if (anchored) {
    if ((nextAccum > 0 && deltaY < 0) || (nextAccum < 0 && deltaY > 0)) {
      nextAccum = 0;
    }
    nextAccum += deltaY;

    if (Math.abs(nextAccum) < WHEEL_BREAKOUT_DELTA) {
      return {
        scale: fitWidthScale,
        anchored: true,
        breakoutAccum: nextAccum,
        cooldownUntil,
        snappedNow: false,
        brokeOutNow: false
      };
    }

    const overflowSign = nextAccum > 0 ? 1 : -1;
    const excess = Math.max(4, Math.min(40, Math.abs(nextAccum) - WHEEL_BREAKOUT_DELTA + Math.min(12, absDelta * 0.5)));
    const breakFactor = Math.exp(-overflowSign * excess * 0.01);
    const brokenScale = _clampScale(fitWidthScale * breakFactor, minScale, maxScale);

    return {
      scale: brokenScale,
      anchored: false,
      breakoutAccum: 0,
      cooldownUntil: now + WHEEL_BREAKOUT_COOLDOWN_MS,
      snappedNow: false,
      brokeOutNow: true
    };
  }

  if (now >= cooldownUntil) {
    const snapTol = computePinchSnapTolerance({ viewportWidth });
    const relNext = Math.abs(rawNext - fitWidthScale) / fitWidthScale;
    const crossedFit =
      (safeCurrent < fitWidthScale && rawNext > fitWidthScale) ||
      (safeCurrent > fitWidthScale && rawNext < fitWidthScale);

    if (relNext <= snapTol || (crossedFit && relNext <= snapTol * 1.4)) {
      return {
        scale: fitWidthScale,
        anchored: true,
        breakoutAccum: 0,
        cooldownUntil: 0,
        snappedNow: true,
        brokeOutNow: false
      };
    }
  }

  return {
    scale: rawNext,
    anchored: false,
    breakoutAccum: 0,
    cooldownUntil,
    snappedNow: false,
    brokeOutNow: false
  };
}

/**
 * Risolve lo zoom a passi (+/- o scorciatoie tastiera):
 * - se già ancorato alla larghezza schermo, l'azione esplicita dell'utente sblocca e applica il passo
 * - se non ancorato e il passo avvicina o attraversa `fitWidthScale`, aggancia alla larghezza schermo
 */
export function resolveStepZoomWithSnap({
  currentScale,
  factor,
  fitWidthScale,
  viewportWidth,
  anchored = false,
  minScale = 0.25,
  maxScale = 4.0
} = {}) {
  const safeCurrent = _clampScale(currentScale, minScale, maxScale);
  const safeFactor = Number.isFinite(factor) && factor > 0 ? factor : 1;
  const rawNext = _clampScale(safeCurrent * safeFactor, minScale, maxScale);

  if (!Number.isFinite(fitWidthScale) || fitWidthScale <= 0) {
    return { scale: rawNext, anchored: false };
  }

  if (anchored) {
    const forced = _clampScale(fitWidthScale * safeFactor, minScale, maxScale);
    return { scale: forced, anchored: false };
  }

  const snapTol = computePinchSnapTolerance({ viewportWidth });
  const relNext = Math.abs(rawNext - fitWidthScale) / fitWidthScale;
  const crossedFit =
    (safeCurrent < fitWidthScale * (1 - 1e-4) && rawNext > fitWidthScale) ||
    (safeCurrent > fitWidthScale * (1 + 1e-4) && rawNext < fitWidthScale);

  if (relNext <= snapTol || crossedFit) {
    return { scale: fitWidthScale, anchored: true };
  }

  return { scale: rawNext, anchored: false };
}

/**
 * Calcola la traslazione `(x, y)` del foglio mantenendo il punto sotto `startCenter`
 * ancorato sotto `newCenter` nello spazio locale di `#viewport` (`viewportOrigin`).
 */
export function computePinchTranslation({
  startCenter,
  startTransform,
  newCenter,
  targetScale,
  viewportOrigin = { left: 0, top: 0 }
} = {}) {
  const originLeft = Number.isFinite(viewportOrigin?.left) ? viewportOrigin.left : 0;
  const originTop = Number.isFinite(viewportOrigin?.top) ? viewportOrigin.top : 0;
  const startScale = (Number.isFinite(startTransform?.scale) && startTransform.scale > 0)
    ? startTransform.scale
    : 1;
  const nextScale = (Number.isFinite(targetScale) && targetScale > 0)
    ? targetScale
    : startScale;
  const sx = Number.isFinite(startTransform?.x) ? startTransform.x : 0;
  const sy = Number.isFinite(startTransform?.y) ? startTransform.y : 0;
  const cx0 = Number.isFinite(startCenter?.x) ? startCenter.x : originLeft;
  const cy0 = Number.isFinite(startCenter?.y) ? startCenter.y : originTop;
  const cx1 = Number.isFinite(newCenter?.x) ? newCenter.x : cx0;
  const cy1 = Number.isFinite(newCenter?.y) ? newCenter.y : cy0;

  const contentX = (cx0 - originLeft - sx) / startScale;
  const contentY = (cy0 - originTop - sy) / startScale;

  return {
    x: cx1 - originLeft - contentX * nextScale,
    y: cy1 - originTop - contentY * nextScale
  };
}

/**
 * Converte il fattore cumulativo `e.scale` dei WebKit `GestureEvent` (trackpad macOS / Safari)
 * rispetto all'ultimo ancoraggio in una scala target clampata ai limiti viewport.
 */
export function resolveWebkitGestureScale({
  gestureScale,
  anchorGestureScale = 1,
  anchorScale = 1,
  minScale = 0.25,
  maxScale = 4.0
} = {}) {
  const safeAnchorScale = _clampScale(anchorScale, minScale, maxScale);
  const safeAnchorRatio = (Number.isFinite(anchorGestureScale) && anchorGestureScale > 0)
    ? anchorGestureScale
    : 1;
  const safeGestureScale = (Number.isFinite(gestureScale) && gestureScale > 0)
    ? gestureScale
    : safeAnchorRatio;
  const factor = safeGestureScale / safeAnchorRatio;
  return _clampScale(safeAnchorScale * factor, minScale, maxScale);
}
