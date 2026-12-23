/**
 * @module notebook/viewport/finger-writing-gestures
 *
 * Logica pura (zero DOM) per coordinare il passaggio tra scrittura con un dito
 * (`state.fingerWriting === true`, i.e. `!state.palmRejection`) e gesture viewport
 * a 2 dita (pinch-to-zoom, pan e scorrimento a due dita) su smartphone e tablet,
 * mantenendo il blocco touch quando è attivo lo stilo.
 */

import { isPenPointerType } from './palm-rejection.js';

export const FINGER_WRITING_ORPHAN_GRACE_MS = 250;
export const FINGER_WRITING_PINCH_MIN_INITIAL_DIST = 10;

function _isTouchLikePointer(ptr) {
  if (!ptr || !ptr.pointerType) return false;
  return !isPenPointerType(ptr.pointerType) && ptr.pointerType !== 'mouse';
}

export function hasActiveTouchPointer(activePointers) {
  if (!activePointers || typeof activePointers.values !== 'function') return false;
  for (const ptr of activePointers.values()) {
    if (_isTouchLikePointer(ptr)) return true;
  }
  return false;
}

/**
 * Stabilisce se l'arrivo di un 2° dito mentre il 1° dito sta disegnando può
 * annullare il tratto nascente per avviare il pinch/pan a 2 dita.
 */
export function canAbortTouchDrawingForPinch({
  fingerWriting = false,
  pointerType = 'touch',
  pointerCount = 1,
  activePointers = null,
  penEraserActive = false,
  penBlockingTouches = false
} = {}) {
  return Boolean(
    fingerWriting &&
    pointerType === 'touch' &&
    pointerCount >= 2 &&
    !penEraserActive &&
    !penBlockingTouches &&
    hasActiveTouchPointer(activePointers)
  );
}

/**
 * Durante la scrittura con un dito, i `pointermove` di quel dito devono aggiornare
 * la posizione in `viewport.activePointers` invece di svuotare i puntatori touch,
 * così l'arrivo del 2° dito trova coordinate reali e aggiornate per il pinch/scroll.
 */
export function shouldPreserveTouchMoveDuringDrawing({
  fingerWriting = false,
  pointerType = 'touch',
  isDrawing = false,
  penEraserActive = false,
  penBlockingTouches = false
} = {}) {
  return Boolean(
    fingerWriting &&
    pointerType === 'touch' &&
    isDrawing &&
    !penEraserActive &&
    !penBlockingTouches
  );
}

/**
 * Riconosce puntatori `fingerWriting` orfani (cui il sistema non ha recapitato
 * `pointerup`), evitando però di eliminare un 1° dito tenuto sul margine/pausa
 * o rimasto giù nella transizione `2 -> 1 -> 2`.
 */
export function shouldPruneOrphanFingerWritingPointer({
  ptrId,
  ptr,
  eventPointerId = null,
  isPrimary = false,
  now = 0,
  orphanGraceMs = FINGER_WRITING_ORPHAN_GRACE_MS
} = {}) {
  if (!ptr || !ptr.fingerWriting || !_isTouchLikePointer(ptr)) return false;
  if (eventPointerId !== null && eventPointerId === ptrId) return false;
  if (!isPrimary) return false;
  const lastActiveTs = Number.isFinite(ptr.lastActivityTime)
    ? ptr.lastActivityTime
    : (Number.isFinite(ptr.downTime) ? ptr.downTime : 0);
  return (now - lastActiveTs) > orphanGraceMs;
}

export const STALE_TOUCH_POINTER_IDLE_MS = 600;

/**
 * Riconosce un puntatore touch orfano (rimasto bloccato in `activePointers` dopo
 * un `pointerup`/`pointercancel` perso su iPadOS Safari/WKWebView), anche quando
 * `palmRejection` è attivo.
 */
export function shouldPruneStaleTouchPointer({
  ptrId,
  ptr,
  eventPointerId = null,
  isPrimary = false,
  now = 0,
  maxIdleMs = STALE_TOUCH_POINTER_IDLE_MS
} = {}) {
  if (!ptr || !_isTouchLikePointer(ptr)) return false;
  if (eventPointerId !== null && eventPointerId === ptrId) return true;
  if (!isPrimary) return false;
  const lastActiveTs = Number.isFinite(ptr.lastActivityTime)
    ? ptr.lastActivityTime
    : (Number.isFinite(ptr.downTime) ? ptr.downTime : 0);
  return (now - lastActiveTs) > maxIdleMs;
}

export function shouldEnforcePinchMaxInitialDist({ palmRejection = true } = {}) {
  return Boolean(palmRejection);
}
