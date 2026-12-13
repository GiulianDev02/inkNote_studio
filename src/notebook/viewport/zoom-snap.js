/**
 * @module notebook/viewport/zoom-snap
 *
 * Logica pura (zero DOM) per:
 *   - Calcolo della scala di adattamento alla larghezza schermo (`fitWidthScale`)
 *   - Snap magnetico ai bordi del viewport durante pinch, Ctrl+rotella e step
 *   - Mantenimento della larghezza ancorata allo schermo finché l'utente non forza lo zoom
 */

import { PAGE_WIDTH } from '../render/canvas-helpers.js';

export const FIT_WIDTH_EDGE_TOLERANCE_PX = 12;
export const FIT_WIDTH_SNAP_MIN_RATIO = 0.012;
export const FIT_WIDTH_SNAP_MAX_RATIO = 0.022;
export const FIT_WIDTH_BREAKOUT_RATIO = 0.025;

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
 * Calcola la tolleranza relativa di snap attorno a `fitWidthScale` in modo che
 * corrisponda a un avvicinamento visivo dei bordi pagina ai bordi dello schermo (~12px per lato).
 */
export function computePinchSnapTolerance({ viewportWidth } = {}) {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return 0.022;
  }
  const edgeRatio = (FIT_WIDTH_EDGE_TOLERANCE_PX * 2) / viewportWidth;
  return Math.min(FIT_WIDTH_SNAP_MAX_RATIO, Math.max(FIT_WIDTH_SNAP_MIN_RATIO, edgeRatio));
}

/**
 * Risolve la scala di un gesto pinch applicando snap magnetico leggero ai bordi e sgancio fluido.
 */
export function resolvePinchScaleWithSnap({
  rawScale,
  startScale = null,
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

  const relDiff = Math.abs(clampedRaw - fitWidthScale) / fitWidthScale;

  if (anchored) {
    if (relDiff < FIT_WIDTH_BREAKOUT_RATIO) {
      return {
        scale: fitWidthScale,
        anchored: true,
        snappedNow: false,
        brokeOutNow: false,
        breakoutLocked
      };
    }
    const sign = clampedRaw >= fitWidthScale ? 1 : -1;
    const excessRatio = relDiff - FIT_WIDTH_BREAKOUT_RATIO;
    const brokenScale = _clampScale(fitWidthScale * (1 + sign * excessRatio), minScale, maxScale);
    return {
      scale: brokenScale,
      anchored: false,
      snappedNow: false,
      brokeOutNow: true,
      breakoutLocked: true
    };
  }

  if (!breakoutLocked) {
    const snapTol = computePinchSnapTolerance({ viewportWidth });
    const hasStart = Number.isFinite(startScale) && startScale > 0;
    const movingTowardOrCrossingFit = !hasStart ||
      Math.abs(clampedRaw - fitWidthScale) <= Math.abs(startScale - fitWidthScale) + 1e-6 ||
      (startScale < fitWidthScale && clampedRaw >= fitWidthScale) ||
      (startScale > fitWidthScale && clampedRaw <= fitWidthScale);
    if (movingTowardOrCrossingFit && relDiff <= snapTol) {
      return {
        scale: fitWidthScale,
        anchored: true,
        snappedNow: true,
        brokeOutNow: false,
        breakoutLocked: false
      };
    }
  }

  return {
    scale: clampedRaw,
    anchored: false,
    snappedNow: false,
    brokeOutNow: false,
    breakoutLocked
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
    // Se si inverte direzione durante il tentativo di breakout, azzera l'accumulo precedente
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

