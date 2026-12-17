/**
 * @module features/viewport/palm-rejection
 *
 * Logica pura (zero DOM) per palm rejection rigoroso, personalizzato per mano
 * dominante ('right' | 'left'), blocco immediato in prossimità/hover stilo e
 * validazione gesture touch (pan 1 dito / pinch 2 dita).
 */

export const PALM_REJECTION_LEVELS = Object.freeze(['standard', 'strict', 'pen-only']);
export const DEFAULT_PALM_REJECTION_LEVEL = 'strict';

export const PALM_CONTACT_SIZE_IOS = 78;
export const PALM_CONTACT_SIZE_IOS_STANDARD = 96;
export const PALM_CONTACT_SIZE_DEFAULT = 54;
export const PALM_CONTACT_SIZE_DEFAULT_STANDARD = 66;

export const PEN_CONTACT_GRACE_MS = 280;
export const PEN_CONTACT_GRACE_STANDARD_MS = 160;
export const PEN_LEAVE_GRACE_MS = 200;
export const PEN_LEAVE_GRACE_STANDARD_MS = 120;
export const PEN_HOVER_TIMEOUT_MS = 850;
export const PEN_HOVER_TIMEOUT_STANDARD_MS = 500;
export const PEN_POS_MEMORY_MS = 1800;
export const PEN_POS_MEMORY_STANDARD_MS = 900;

export const PAN_START_THRESHOLD_PX = 6;
export const PAN_START_THRESHOLD_STANDARD_PX = 5;
export const PAN_RECENT_PALM_ROLLBACK_MS = 260;

export const PINCH_MIN_INITIAL_DIST = 26;
export const PINCH_MAX_INITIAL_DIST_IOS = 860;
export const PINCH_MAX_INITIAL_DIST_IOS_STANDARD = 1000;
export const PINCH_MAX_INITIAL_DIST_DEFAULT = 760;
export const PINCH_MAX_INITIAL_DIST_DEFAULT_STANDARD = 900;
export const PINCH_START_DIST_DELTA_PX = 7;
export const PINCH_START_DIST_DELTA_STANDARD_PX = 5;
export const PINCH_START_MOVE_PX = 9;
export const PINCH_START_MOVE_STANDARD_PX = 7;

export const GESTURE_BLOCK_COOLDOWN_MS = 260;
export const GESTURE_BLOCK_COOLDOWN_STANDARD_MS = 160;
export const PALM_CONTACT_COOLDOWN_MS = 220;
export const PALM_CONTACT_COOLDOWN_STANDARD_MS = 120;

export const PEN_CANCEL_GESTURE_WINDOW_MS = 1200;
export const PEN_CANCEL_GESTURE_WINDOW_STANDARD_MS = 750;
export const PEN_CANCEL_MAX_PAN_PX = 180;
export const PEN_CANCEL_MAX_PAN_STANDARD_PX = 120;
export const PEN_CANCEL_MAX_ZOOM_DELTA = 0.30;
export const PEN_CANCEL_MAX_ZOOM_DELTA_STANDARD = 0.18;

export const PAN_REST_CORNER_DELAY_MS = 60;
export const PAN_REST_CORNER_DELAY_STANDARD_MS = 35;

export function normalizePalmRejectionLevel(level) {
  if (level === 'standard' || level === 'strict' || level === 'pen-only') {
    return level;
  }
  return DEFAULT_PALM_REJECTION_LEVEL;
}

export function resolvePalmRejectionPolicy(level = DEFAULT_PALM_REJECTION_LEVEL, isIOS = false) {
  const norm = normalizePalmRejectionLevel(level);
  const isStandard = norm === 'standard';
  return {
    level: norm,
    isPenOnly: norm === 'pen-only',
    isStrict: norm === 'strict' || norm === 'pen-only',
    palmSize: isIOS
      ? (isStandard ? PALM_CONTACT_SIZE_IOS_STANDARD : PALM_CONTACT_SIZE_IOS)
      : (isStandard ? PALM_CONTACT_SIZE_DEFAULT_STANDARD : PALM_CONTACT_SIZE_DEFAULT),
    palmArea: isIOS
      ? (isStandard ? 7600 : 4200)
      : (isStandard ? 3600 : 2000),
    cornerPalmSize: isIOS
      ? (isStandard ? 60 : 44)
      : (isStandard ? 44 : 34),
    elongatedMajorSize: isIOS
      ? (isStandard ? 58 : 48)
      : (isStandard ? 42 : 34),
    panRestDelayMs: isStandard ? PAN_REST_CORNER_DELAY_STANDARD_MS : PAN_REST_CORNER_DELAY_MS,
    penContactGraceMs: isStandard ? PEN_CONTACT_GRACE_STANDARD_MS : PEN_CONTACT_GRACE_MS,
    penLeaveGraceMs: isStandard ? PEN_LEAVE_GRACE_STANDARD_MS : PEN_LEAVE_GRACE_MS,
    penHoverTimeoutMs: isStandard ? PEN_HOVER_TIMEOUT_STANDARD_MS : PEN_HOVER_TIMEOUT_MS,
    penPosMemoryMs: isStandard ? PEN_POS_MEMORY_STANDARD_MS : PEN_POS_MEMORY_MS,
    panStartThresholdPx: isStandard ? PAN_START_THRESHOLD_STANDARD_PX : PAN_START_THRESHOLD_PX,
    pinchMaxInitialDist: isIOS
      ? (isStandard ? PINCH_MAX_INITIAL_DIST_IOS_STANDARD : PINCH_MAX_INITIAL_DIST_IOS)
      : (isStandard ? PINCH_MAX_INITIAL_DIST_DEFAULT_STANDARD : PINCH_MAX_INITIAL_DIST_DEFAULT),
    pinchStartDistDeltaPx: isStandard ? PINCH_START_DIST_DELTA_STANDARD_PX : PINCH_START_DIST_DELTA_PX,
    pinchStartMovePx: isStandard ? PINCH_START_MOVE_STANDARD_PX : PINCH_START_MOVE_PX,
    gestureBlockCooldownMs: isStandard ? GESTURE_BLOCK_COOLDOWN_STANDARD_MS : GESTURE_BLOCK_COOLDOWN_MS,
    palmCooldownMs: isStandard ? PALM_CONTACT_COOLDOWN_STANDARD_MS : PALM_CONTACT_COOLDOWN_MS,
    cancelWindowMs: isStandard ? PEN_CANCEL_GESTURE_WINDOW_STANDARD_MS : PEN_CANCEL_GESTURE_WINDOW_MS,
    cancelMaxPanPx: isStandard ? PEN_CANCEL_MAX_PAN_STANDARD_PX : PEN_CANCEL_MAX_PAN_PX,
    cancelMaxZoomDelta: isStandard ? PEN_CANCEL_MAX_ZOOM_DELTA_STANDARD : PEN_CANCEL_MAX_ZOOM_DELTA
  };
}

export function isPenPointerType(pointerType) {
  return pointerType === 'pen' || pointerType === 'eraser';
}

/**
 * Rileva contatti larghi/piatti o ellittici allungati tipici di nocca del mignolo o bordo del palmo.
 * Driver che riportano width/height 0 o 1 non vengono bloccati da questo filtro.
 */
export function isPalmContact(contact, isIOS = false, level = DEFAULT_PALM_REJECTION_LEVEL) {
  if (!contact) return false;
  const w = Number(contact.width) || 0;
  const h = Number(contact.height) || 0;
  const policy = resolvePalmRejectionPolicy(level, isIOS);
  if (w > policy.palmSize || h > policy.palmSize) {
    return true;
  }
  const minCornerSide = isIOS ? 48 : 38;
  if (w >= minCornerSide && h >= minCornerSide && (w * h) >= policy.palmArea) {
    return true;
  }
  const minSide = Math.min(w, h);
  const maxSide = Math.max(w, h);
  if (minSide >= 6 && maxSide >= policy.elongatedMajorSize && (maxSide / minSide) >= 1.85) {
    return true;
  }
  return false;
}

/**
 * Rileva la crescita rapida dell'area di contatto nei primi millisecondi (palmo che appoggia
 * di taglio e si schiaccia sul vetro prima di generare uno spostamento reale).
 */
export function evaluatePalmAreaGrowth({
  initWidth = 0,
  initHeight = 0,
  currWidth = 0,
  currHeight = 0,
  displacementPx = 0,
  elapsedMs = 0,
  isIOS = false,
  level = DEFAULT_PALM_REJECTION_LEVEL
} = {}) {
  const iw = Number(initWidth) || 0;
  const ih = Number(initHeight) || 0;
  const cw = Number(currWidth) || 0;
  const ch = Number(currHeight) || 0;
  if (iw < 6 || ih < 6 || cw < 6 || ch < 6) return false;
  if (elapsedMs > 160 || displacementPx >= 20) return false;

  const isStandard = normalizePalmRejectionLevel(level) === 'standard';
  const initArea = iw * ih;
  const currArea = cw * ch;
  const areaRatio = currArea / initArea;
  const minGrowthArea = isIOS ? (isStandard ? 3200 : 2100) : (isStandard ? 1600 : 1050);
  if (currArea < minGrowthArea) return false;

  const widthGrow = Math.max(cw - iw, ch - ih);
  const minWidthDelta = isIOS ? (isStandard ? 26 : 18) : (isStandard ? 18 : 13);
  return areaRatio >= 2.1 || widthGrow >= minWidthDelta;
}

export function isPointInDominantRestCorner({
  clientX,
  clientY,
  handedness = 'right',
  viewportRect = null
} = {}) {
  if (
    !Number.isFinite(clientX) ||
    !Number.isFinite(clientY) ||
    !viewportRect ||
    !Number.isFinite(viewportRect.left) ||
    !Number.isFinite(viewportRect.top) ||
    !Number.isFinite(viewportRect.width) ||
    !Number.isFinite(viewportRect.height) ||
    viewportRect.width <= 0 ||
    viewportRect.height <= 0
  ) {
    return false;
  }
  const isLeft = handedness === 'left';
  const relX = (clientX - viewportRect.left) / viewportRect.width;
  const relY = (clientY - viewportRect.top) / viewportRect.height;
  return isLeft
    ? ((relX <= 0.44 && relY >= 0.68) || (relX <= 0.22 && relY >= 0.48))
    : ((relX >= 0.56 && relY >= 0.68) || (relX >= 0.78 && relY >= 0.48));
}

export function shouldDelayPanCommitInPalmZone({
  startedInRestCorner = false,
  elapsedMs = 0,
  displacementPx = 0,
  level = DEFAULT_PALM_REJECTION_LEVEL,
  isIOS = false
} = {}) {
  if (!startedInRestCorner) return false;
  const policy = resolvePalmRejectionPolicy(level, isIOS);
  return elapsedMs < policy.panRestDelayMs && displacementPx < (policy.panStartThresholdPx + 6);
}

/**
 * Verifica se un contatto singolo touch cade nella zona di appoggio tipica della
 * mano dominante ('right' = basso-destra rispetto a punta/schermo; 'left' = basso-sinistra).
 * Un pinch volontario a 2 dita con contatti di dimensioni normali non viene mai bloccato qui.
 */
export function isTouchInHandedPalmZone({
  clientX,
  clientY,
  width = 0,
  height = 0,
  handedness = 'right',
  level = DEFAULT_PALM_REJECTION_LEVEL,
  isIOS = false,
  lastPenPos = null,
  lastPenPosTime = 0,
  now = 0,
  viewportRect = null,
  pointerCount = 1
} = {}) {
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
    return { blocked: false, reason: null };
  }
  // Un pinch a due dita con polpastrelli di dimensioni non palmari è sempre intenzionale,
  // anche nella parte in basso a destra dello schermo.
  if (pointerCount >= 2) {
    return { blocked: false, reason: null };
  }

  const policy = resolvePalmRejectionPolicy(level, isIOS);
  const isLeft = handedness === 'left';
  const w = Number(width) || 0;
  const h = Number(height) || 0;

  // 1. Settore geometrico subito dopo la scrittura rispetto all'ultima posizione nota della penna
  if (
    lastPenPos &&
    Number.isFinite(lastPenPos.x) &&
    Number.isFinite(lastPenPos.y) &&
    lastPenPosTime > 0 &&
    now >= lastPenPosTime &&
    (now - lastPenPosTime) <= policy.penPosMemoryMs
  ) {
    const dx = clientX - lastPenPos.x;
    const dy = clientY - lastPenPos.y;
    const inPenPalmCone = isLeft
      ? ((dx <= 20 && dy >= -14) || (dx <= -18 && dy >= -55))
      : ((dx >= -20 && dy >= -14) || (dx >= 18 && dy >= -55));
    if (inPenPalmCone) {
      return { blocked: true, reason: 'palm-zone-pen' };
    }
  }

  // 2. Fascia di appoggio bordo/angolo mano dominante solo per contatti medio-larghi da nocca/palmo
  if (
    policy.isStrict &&
    (w >= policy.cornerPalmSize || h >= policy.cornerPalmSize) &&
    isPointInDominantRestCorner({ clientX, clientY, handedness, viewportRect })
  ) {
    return { blocked: true, reason: 'palm-zone-handed' };
  }

  return { blocked: false, reason: null };
}

/**
 * Valuta un 3° contatto arrivato durante un pinch attivo a 2 dita:
 * se ha impronta larga/allungata, cade nell'angolo mano dominante o è distante dai polpastrelli
 * del pinch, espelle solo il 3° contatto senza interrompere lo zoom in corso.
 */
export function evaluateThirdTouchDuringPinch({
  thirdContact,
  pinchMidpoint = null,
  handedness = 'right',
  level = DEFAULT_PALM_REJECTION_LEVEL,
  isIOS = false,
  lastPenPos = null,
  lastPenPosTime = 0,
  now = 0,
  viewportRect = null
} = {}) {
  const policy = resolvePalmRejectionPolicy(level, isIOS);
  if (!thirdContact) {
    return { action: 'cancel-gesture', reason: 'multi-finger-cancel' };
  }
  if (isPalmContact(thirdContact, isIOS, policy.level)) {
    return { action: 'drop-third', reason: 'palm-third-touch' };
  }
  const zone = isTouchInHandedPalmZone({
    clientX: thirdContact.clientX,
    clientY: thirdContact.clientY,
    width: thirdContact.width || 0,
    height: thirdContact.height || 0,
    handedness,
    level: policy.level,
    isIOS,
    lastPenPos,
    lastPenPosTime,
    now,
    viewportRect,
    pointerCount: 1
  });
  if (zone.blocked || isPointInDominantRestCorner({
    clientX: thirdContact.clientX,
    clientY: thirdContact.clientY,
    handedness,
    viewportRect
  })) {
    return { action: 'drop-third', reason: zone.reason || 'rest-corner-third-touch' };
  }
  if (pinchMidpoint && Number.isFinite(thirdContact.clientX) && Number.isFinite(thirdContact.clientY)) {
    const distFromPinch = Math.hypot(
      thirdContact.clientX - pinchMidpoint.x,
      thirdContact.clientY - pinchMidpoint.y
    );
    if (distFromPinch > policy.pinchMaxInitialDist * 0.85) {
      return { action: 'drop-third', reason: 'distant-third-touch' };
    }
  }
  return { action: 'cancel-gesture', reason: 'multi-finger-cancel' };
}

function _normalizePos(pos) {
  if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return null;
  return { x: pos.x, y: pos.y };
}

/**
 * Crea una macchina a stati deterministica per tracciare presenza stilo
 * e stabilire quando bloccare/annullare/ripristinare gesture touch accidentali.
 */
export function createPalmRejectionTracker({ isIOS = false } = {}) {
  let penDown = false;
  let penInRange = false;
  let lastPenContactEndTime = 0;
  let lastPenLeaveTime = 0;
  let lastPenEventTime = 0;
  let gestureBlockedUntil = 0;
  let lastPenPos = null;
  let lastPenPosTime = 0;

  function _recordPos(pos, now) {
    const next = _normalizePos(pos);
    if (next) {
      lastPenPos = next;
      lastPenPosTime = now;
    }
  }

  function resetAll() {
    penDown = false;
    penInRange = false;
    lastPenContactEndTime = 0;
    lastPenLeaveTime = 0;
    lastPenEventTime = 0;
    gestureBlockedUntil = 0;
    lastPenPos = null;
    lastPenPosTime = 0;
  }

  function onPenEnter(now, pos = null) {
    penInRange = true;
    lastPenEventTime = now;
    _recordPos(pos, now);
  }

  function onPenHoverMove(now, pos = null) {
    penInRange = true;
    lastPenEventTime = now;
    _recordPos(pos, now);
  }

  function onPenLeave(now) {
    penInRange = false;
    lastPenEventTime = 0;
    lastPenLeaveTime = now;
  }

  function onPenDown(now, pos = null) {
    penDown = true;
    penInRange = true;
    lastPenEventTime = now;
    gestureBlockedUntil = 0;
    _recordPos(pos, now);
  }

  function onPenUp(now, pos = null) {
    penDown = false;
    penInRange = false;
    lastPenContactEndTime = now;
    _recordPos(pos, now);
    if (!pos && lastPenPos) {
      lastPenPosTime = now;
    }
  }

  function onGlobalPenEnd(now) {
    if (penDown || penInRange) {
      penDown = false;
      penInRange = false;
      lastPenContactEndTime = now;
      if (lastPenPos) lastPenPosTime = now;
    }
  }

  function blockGesturesUntil(untilMs) {
    if (untilMs > gestureBlockedUntil) {
      gestureBlockedUntil = untilMs;
    }
  }

  function isPenBlockingTouches(now, level = DEFAULT_PALM_REJECTION_LEVEL) {
    if (penDown) return true;

    const policy = resolvePalmRejectionPolicy(level, isIOS);

    if (lastPenContactEndTime > 0 &&
        (now - lastPenContactEndTime) < policy.penContactGraceMs) {
      return true;
    }

    if (lastPenLeaveTime > 0 &&
        (now - lastPenLeaveTime) < policy.penLeaveGraceMs) {
      return true;
    }

    if (penInRange) {
      if (lastPenEventTime > 0 &&
          (now - lastPenEventTime) > policy.penHoverTimeoutMs) {
        penInRange = false;
        lastPenEventTime = 0;
        return false;
      }
      return true;
    }

    return false;
  }

  function isGestureBlocked(now) {
    return now < gestureBlockedUntil;
  }

  /**
   * Valuta se una gesture touch (pan o pinch) interrotta dall'arrivo dello stilo
   * debba eseguire il rollback alla trasformazione iniziale pre-tocco.
   */
  function shouldRollbackGestureOnPenArrival({
    isPanning,
    isPinching,
    panCommitted,
    pinchCommitted,
    gestureStartTime,
    now,
    originTransform,
    currentTransform,
    level = DEFAULT_PALM_REJECTION_LEVEL,
    startedInPalmZone = false
  }) {
    if (!isPanning && !isPinching) return false;
    if (isPanning && !panCommitted && !isPinching) return true;
    if (isPinching && !pinchCommitted) return true;

    const policy = resolvePalmRejectionPolicy(level, isIOS);
    const zoneScale = startedInPalmZone ? 2.0 : 1.0;

    const elapsed = Math.max(0, now - (gestureStartTime || 0));
    if (elapsed < policy.cancelWindowMs * zoneScale) {
      return true;
    }

    if (originTransform && currentTransform) {
      const dx = currentTransform.x - originTransform.x;
      const dy = currentTransform.y - originTransform.y;
      const panDist = Math.hypot(dx, dy);
      const originScale = originTransform.scale || 1;
      const zoomRatio = (currentTransform.scale || originScale) / originScale;
      const zoomDelta = Math.abs(zoomRatio - 1);

      if (isPinching) {
        return zoomDelta < (policy.cancelMaxZoomDelta * zoneScale) &&
          panDist < (policy.cancelMaxPanPx * zoneScale);
      }
      if (isPanning) {
        return panDist < (policy.cancelMaxPanPx * zoneScale);
      }
    }

    return false;
  }

  function evaluateTouchDown(contact, {
    now,
    palmRejection,
    isDrawing,
    level = DEFAULT_PALM_REJECTION_LEVEL,
    handedness = 'right',
    hasSeenPen = false,
    viewportRect = null,
    pointerCount = 1,
    pointerType = contact?.pointerType || 'touch',
    allowMultiTouchDrawingAbort = false
  }) {
    const policy = resolvePalmRejectionPolicy(level, isIOS);

    const allowMultiTouchAbort =
      Boolean(allowMultiTouchDrawingAbort) &&
      !palmRejection &&
      pointerType === 'touch' &&
      pointerCount >= 2;
    if (isPenBlockingTouches(now, policy.level) || (isDrawing && !allowMultiTouchAbort)) {
      return { allow: false, reason: 'pen-active' };
    }

    const isTouch = pointerType !== 'mouse';
    if (palmRejection && isTouch && policy.isPenOnly) {
      return { allow: false, reason: 'pen-only' };
    }

    if (palmRejection && isTouch && isPalmContact(contact, isIOS, policy.level)) {
      blockGesturesUntil(now + policy.palmCooldownMs);
      return { allow: false, reason: 'palm-contact' };
    }

    if (palmRejection && isTouch && Number.isFinite(contact?.clientX) && Number.isFinite(contact?.clientY)) {
      const zone = isTouchInHandedPalmZone({
        clientX: contact.clientX,
        clientY: contact.clientY,
        width: contact.width || 0,
        height: contact.height || 0,
        handedness,
        level: policy.level,
        isIOS,
        lastPenPos,
        lastPenPosTime,
        now,
        hasSeenPen,
        viewportRect,
        pointerCount
      });
      if (zone.blocked) {
        blockGesturesUntil(now + policy.palmCooldownMs);
        return { allow: false, reason: zone.reason };
      }
    }

    if (isGestureBlocked(now)) {
      return { allow: false, reason: 'cooldown' };
    }

    return { allow: true };
  }

  return {
    resetAll,
    onPenEnter,
    onPenHoverMove,
    onPenLeave,
    onPenDown,
    onPenUp,
    onGlobalPenEnd,
    blockGesturesUntil,
    isPenBlockingTouches,
    isGestureBlocked,
    shouldRollbackGestureOnPenArrival,
    evaluateTouchDown,
    getLastPenPos: () => (lastPenPos ? { ...lastPenPos, time: lastPenPosTime } : null),
    getSnapshot: () => ({
      penDown,
      penInRange,
      lastPenContactEndTime,
      lastPenLeaveTime,
      lastPenEventTime,
      gestureBlockedUntil,
      lastPenPos: lastPenPos ? { ...lastPenPos } : null,
      lastPenPosTime
    })
  };
}

export function shouldCommitPinch(
  startDist,
  startCenter,
  currentDist,
  currentCenter,
  level = DEFAULT_PALM_REJECTION_LEVEL
) {
  const policy = resolvePalmRejectionPolicy(level, false);
  const distDelta = Math.abs(currentDist - startDist);
  const centerMove = Math.hypot(
    currentCenter.x - startCenter.x,
    currentCenter.y - startCenter.y
  );
  return distDelta >= policy.pinchStartDistDeltaPx || centerMove >= policy.pinchStartMovePx;
}
