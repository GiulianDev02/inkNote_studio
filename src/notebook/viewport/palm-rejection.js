/**
 * @module features/viewport/palm-rejection
 *
 * Logica pura (zero DOM) per palm rejection adattivo, personalizzato sulla mano
 * dominante ('right' | 'left'):
 *   - Blocco immediato durante contatto o hover attivo dello stilo
 *   - Sblocco quasi istantaneo dopo lo stacco penna per polpastrelli fuori zona mano
 *   - Riconoscimento multi-segnale di palmo e nocche (dimensione, area, eccentricità
 *     ellittica, crescita rapida / stazionarietà in appoggio, coppia asimmetrica)
 */

export const PALM_CONTACT_SIZE_IOS = 76;
export const PALM_CONTACT_SIZE_DEFAULT = 52;
export const PALM_CONTACT_AREA_IOS = 3900;
export const PALM_CONTACT_AREA_DEFAULT = 1900;

export const PALM_ELONGATED_MAJOR_IOS = 44;
export const PALM_ELONGATED_MAJOR_DEFAULT = 36;
export const PALM_ELONGATED_ASPECT = 1.75;

export const KNUCKLE_ZONE_SIZE_IOS = 42;
export const KNUCKLE_ZONE_SIZE_DEFAULT = 31;
export const KNUCKLE_ZONE_AREA_IOS = 1450;
export const KNUCKLE_ZONE_AREA_DEFAULT = 880;
export const KNUCKLE_ZONE_ELONGATED_IOS = 36;
export const KNUCKLE_ZONE_ELONGATED_DEFAULT = 26;
export const KNUCKLE_ZONE_ASPECT = 1.48;

/** Guardia hardware brevissima (solo rimbalzo meccanico nello stesso frame di pen-up/leave). */
export const PEN_HARDWARE_BOUNCE_GUARD_MS = 42;
/** Finestra protettiva dopo stacco/uscita penna limitata al cono della mano dominante. */
export const PEN_PALM_CONE_GRACE_MS = 340;
/** Timeout hover in assenza di nuovi pacchetti pointermove dello stilo. */
export const PEN_HOVER_TIMEOUT_MS = 300;
/** Memoria spaziale dell'ultima posizione penna per tarare cono e sensibilità. */
export const PEN_POS_MEMORY_MS = 1600;

export const PAN_START_THRESHOLD_PX = 5;
export const PAN_ZONE_START_THRESHOLD_PX = 10;
// Finestra di disambiguazione PRIMA dell'hover, in ms e pixel CSS.
// Solo i movimenti incerti restano pendenti, senza timer sul percorso penna.
export const PAN_REST_CORNER_DELAY_MS = 155;
const TOUCH_SETTLE_MS = 95;
const PALM_PAIR_SETTLE_MS = 180;
const PALM_PAIR_QUIET_MS = 240;
export const PAN_RECENT_PALM_ROLLBACK_MS = 200;
export const PAN_ROLLBACK_MAX_DISPLACEMENT_PX = 22;
export const PAN_ACTIVE_SLIDE_DISP_PX = 10;

export const PINCH_MIN_INITIAL_DIST = 26;
export const PINCH_MAX_INITIAL_DIST_IOS = 880;
export const PINCH_MAX_INITIAL_DIST_DEFAULT = 780;
export const PINCH_START_DIST_DELTA_PX = 6;
export const PINCH_START_MOVE_PX = 8;

export const GESTURE_BLOCK_COOLDOWN_MS = 220;
export const PALM_CONTACT_COOLDOWN_MS = 190;

export const PEN_CANCEL_GESTURE_WINDOW_MS = 900;
export const PEN_CANCEL_MAX_PAN_PX = 160;
export const PEN_CANCEL_MAX_ZOOM_DELTA = 0.25;

export function resolvePalmRejectionPolicy(isIOS = false) {
  const ios = Boolean(isIOS);
  return {
    palmSize: ios ? PALM_CONTACT_SIZE_IOS : PALM_CONTACT_SIZE_DEFAULT,
    palmArea: ios ? PALM_CONTACT_AREA_IOS : PALM_CONTACT_AREA_DEFAULT,
    minAreaSide: ios ? 46 : 36,
    elongatedMajorSize: ios ? PALM_ELONGATED_MAJOR_IOS : PALM_ELONGATED_MAJOR_DEFAULT,
    elongatedAspect: PALM_ELONGATED_ASPECT,
    cornerPalmSize: ios ? KNUCKLE_ZONE_SIZE_IOS : KNUCKLE_ZONE_SIZE_DEFAULT,
    cornerArea: ios ? KNUCKLE_ZONE_AREA_IOS : KNUCKLE_ZONE_AREA_DEFAULT,
    cornerAreaMinSide: ios ? 36 : 26,
    cornerElongatedMajor: ios ? KNUCKLE_ZONE_ELONGATED_IOS : KNUCKLE_ZONE_ELONGATED_DEFAULT,
    cornerAspect: KNUCKLE_ZONE_ASPECT,
    panRestDelayMs: PAN_REST_CORNER_DELAY_MS,
    hardwareBounceGuardMs: PEN_HARDWARE_BOUNCE_GUARD_MS,
    palmConeGraceMs: PEN_PALM_CONE_GRACE_MS,
    penHoverTimeoutMs: PEN_HOVER_TIMEOUT_MS,
    penPosMemoryMs: PEN_POS_MEMORY_MS,
    panStartThresholdPx: PAN_START_THRESHOLD_PX,
    panZoneStartThresholdPx: PAN_ZONE_START_THRESHOLD_PX,
    pinchMaxInitialDist: ios ? PINCH_MAX_INITIAL_DIST_IOS : PINCH_MAX_INITIAL_DIST_DEFAULT,
    pinchStartDistDeltaPx: PINCH_START_DIST_DELTA_PX,
    pinchStartMovePx: PINCH_START_MOVE_PX,
    gestureBlockCooldownMs: GESTURE_BLOCK_COOLDOWN_MS,
    palmCooldownMs: PALM_CONTACT_COOLDOWN_MS,
    cancelWindowMs: PEN_CANCEL_GESTURE_WINDOW_MS,
    cancelMaxPanPx: PEN_CANCEL_MAX_PAN_PX,
    cancelMaxZoomDelta: PEN_CANCEL_MAX_ZOOM_DELTA
  };
}

export function isPenPointerType(pointerType) {
  return pointerType === 'pen' || pointerType === 'eraser';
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

export function isPointInPenPalmCone({
  clientX,
  clientY,
  handedness = 'right',
  lastPenPos = null,
  lastPenPosTime = 0,
  now = 0,
  maxMemoryMs = PEN_POS_MEMORY_MS
} = {}) {
  if (
    !Number.isFinite(clientX) ||
    !Number.isFinite(clientY) ||
    !lastPenPos ||
    !Number.isFinite(lastPenPos.x) ||
    !Number.isFinite(lastPenPos.y) ||
    lastPenPosTime <= 0 ||
    now < lastPenPosTime ||
    (now - lastPenPosTime) > maxMemoryMs
  ) {
    return false;
  }
  const dx = clientX - lastPenPos.x;
  const dy = clientY - lastPenPos.y;
  const isLeft = handedness === 'left';
  return isLeft
    ? ((dx <= 20 && dy >= -14) || (dx <= -18 && dy >= -55))
    : ((dx >= -20 && dy >= -14) || (dx >= 18 && dy >= -55));
}

/**
 * Classifica un contatto touch come palmo o nocca sfruttando dimensione, area,
 * eccentricità ellittica e sensibilità aumentata nella zona di appoggio della mano.
 * Driver che riportano width/height <= 1 non vengono mai bloccati da questo filtro.
 */
export function isPalmContact(contact, isIOS = false, { inRestZone = false } = {}) {
  if (!contact) return false;
  const w = Number(contact.width) || 0;
  const h = Number(contact.height) || 0;
  if (w <= 1 || h <= 1) return false;

  const policy = resolvePalmRejectionPolicy(isIOS);
  const minSide = Math.min(w, h);
  const maxSide = Math.max(w, h);
  const area = w * h;
  const aspect = minSide >= 6 ? maxSide / minSide : 1;

  if (w > policy.palmSize || h > policy.palmSize) {
    return true;
  }
  if (minSide >= policy.minAreaSide && area >= policy.palmArea) {
    return true;
  }
  if (minSide >= 6 && maxSide >= policy.elongatedMajorSize && aspect >= policy.elongatedAspect) {
    return true;
  }

  if (inRestZone) {
    if (maxSide >= policy.cornerPalmSize) {
      return true;
    }
    if (minSide >= policy.cornerAreaMinSide && area >= policy.cornerArea) {
      return true;
    }
    if (minSide >= 6 && maxSide >= policy.cornerElongatedMajor && aspect >= policy.cornerAspect) {
      return true;
    }
  }

  return false;
}

/**
 * Rileva sia la crescita rapida dell'area nei primi ms (palmo/nocca che si schiaccia),
 * sia la stazionarietà in zona di appoggio di un contatto medio-largo da nocca.
 */
export function evaluatePalmAreaGrowth({
  initWidth = 0,
  initHeight = 0,
  currWidth = 0,
  currHeight = 0,
  displacementPx = 0,
  elapsedMs = 0,
  isIOS = false,
  inRestZone = false
} = {}) {
  const iw = Number(initWidth) || 0;
  const ih = Number(initHeight) || 0;
  const cw = Number(currWidth) || 0;
  const ch = Number(currHeight) || 0;
  if (iw < 6 || ih < 6 || cw < 6 || ch < 6) return false;
  if (elapsedMs > 180 || displacementPx >= 20) return false;

  const initArea = iw * ih;
  const currArea = cw * ch;
  const areaRatio = currArea / initArea;
  const minGrowthArea = isIOS ? 1850 : 980;

  if (currArea >= minGrowthArea) {
    const widthGrow = Math.max(cw - iw, ch - ih);
    const minWidthDelta = isIOS ? 15 : 11;
    if (areaRatio >= 1.85 || widthGrow >= minWidthDelta) {
      return true;
    }
  }

  if (inRestZone && elapsedMs >= 65 && displacementPx <= 8) {
    const currMaxSide = Math.max(cw, ch);
    const minKnuckleSide = isIOS ? 36 : 27;
    if (currMaxSide >= minKnuckleSide || areaRatio >= 1.35) {
      return true;
    }
  }

  return false;
}

export function shouldDelayPanCommitInPalmZone({
  startedInRestCorner = false,
  startedInPalmZone = false,
  elapsedMs = 0,
  displacementPx = 0,
  isIOS = false
} = {}) {
  const inZone = Boolean(startedInRestCorner || startedInPalmZone);
  const policy = resolvePalmRejectionPolicy(isIOS);
  if (inZone && displacementPx < policy.panZoneStartThresholdPx) return true;
  // Anche al centro pagina la nocca può arrivare prima di qualsiasi evento
  // della penna. Uno scorrimento ampio può partire senza attendere la finestra.
  const wait = inZone ? policy.panRestDelayMs : TOUCH_SETTLE_MS;
  return elapsedMs < wait && displacementPx < (inZone ? 34 : 24);
}

/**
 * Dopo la soglia geometrica di pinch, distingue due dita in movimento
 * dall'appoggio quasi simultaneo di nocca e palmo. La distanza è misurata
 * dall'arrivo del secondo contatto, senza contare un pan precedente.
 */
export function shouldDelayPinchCommit(p0, p1, now) {
  const age = now - Math.max(p0.downTime, p1.downTime);
  if (age >= PALM_PAIR_QUIET_MS) return false;
  const d0 = Math.hypot(p0.x - p0.pinchX, p0.y - p0.pinchY);
  const d1 = Math.hypot(p1.x - p1.pinchX, p1.y - p1.pinchY);
  const smaller = Math.min(d0, d1);
  const larger = Math.max(d0, d1);
  const inZone = p0.inPalmZone || p1.inPalmZone;
  const nearSimultaneous = Math.abs(p0.downTime - p1.downTime) < TOUCH_SETTLE_MS;

  // Due dita che si muovono chiaramente (zoom o pan), oppure zoom
  // intenzionale con un dito fermo come perno.
  if (smaller >= (inZone ? 12 : 8) && larger >= 14) {
    const dot = (p0.x - p0.pinchX) * (p1.x - p1.pinchX) + (p0.y - p0.pinchY) * (p1.y - p1.pinchY);
    // Dita in direzioni opposte: zoom. Due impronte che slittano insieme
    // nei primi istanti possono invece appartenere alla stessa mano.
    if (dot < 0 || age >= 60) return false;
  }
  if (larger >= 36 && age >= 60) return false;
  if (smaller < 4 && larger < 22) return true;
  return age < (inZone || nearSimultaneous ? PALM_PAIR_SETTLE_MS : TOUCH_SETTLE_MS);
}

function _isBroadFlatPalm(contact, isIOS = false) {
  if (!contact) return false;
  const w = Number(contact.width) || 0;
  const h = Number(contact.height) || 0;
  if (w <= 1 || h <= 1) return false;
  const policy = resolvePalmRejectionPolicy(isIOS);
  const minSide = Math.min(w, h);
  const area = w * h;
  return w > policy.palmSize || h > policy.palmSize || (minSide >= policy.minAreaSide && area >= policy.palmArea);
}

/**
 * Valuta durante il movimento ad 1 dito se il contatto sia un palmo/nocca
 * da bloccare (con eventuale rollback limitato ai primissimi px) oppure un dito
 * che sta scorrendo intenzionalmente sulla pagina.
 */
export function evaluateActivePanPalmGuard({
  contact,
  initWidth = 0,
  initHeight = 0,
  displacementPx = 0,
  elapsedSinceDownMs = 0,
  panCommitted = false,
  panElapsedMs = 0,
  isIOS = false,
  inRestZone = false,
  zoneBlocked = false
} = {}) {
  const disp = Number.isFinite(displacementPx) ? displacementPx : 0;
  const downElapsed = Number.isFinite(elapsedSinceDownMs) ? elapsedSinceDownMs : 0;
  const panElapsed = Number.isFinite(panElapsedMs) ? panElapsedMs : downElapsed;

  if (!panCommitted) {
    if (zoneBlocked) {
      return { reject: true, rollback: false, reason: 'palm-zone' };
    }
    if (disp >= PAN_ACTIVE_SLIDE_DISP_PX) {
      if (_isBroadFlatPalm(contact, isIOS)) {
        return { reject: true, rollback: false, reason: 'palm-contact' };
      }
      if (disp < PAN_ROLLBACK_MAX_DISPLACEMENT_PX) {
        const isGrowth = evaluatePalmAreaGrowth({
          initWidth,
          initHeight,
          currWidth: contact?.width || 0,
          currHeight: contact?.height || 0,
          displacementPx: disp,
          elapsedMs: downElapsed,
          isIOS,
          inRestZone: false
        });
        if (isGrowth) {
          return { reject: true, rollback: false, reason: 'palm-growth' };
        }
      }
      return { reject: false, rollback: false, reason: null };
    }
    const isGrowth = evaluatePalmAreaGrowth({
      initWidth,
      initHeight,
      currWidth: contact?.width || 0,
      currHeight: contact?.height || 0,
      displacementPx: disp,
      elapsedMs: downElapsed,
      isIOS,
      inRestZone
    });
    const isPalmNow = isPalmContact(contact, isIOS, { inRestZone });
    if (isPalmNow || isGrowth) {
      return {
        reject: true,
        rollback: false,
        reason: isGrowth ? 'palm-growth' : 'palm-contact'
      };
    }
    return { reject: false, rollback: false, reason: null };
  }

  // Una volta superata la soglia di spostamento o la finestra iniziale di appoggio,
  // lo scorrimento è intenzionale: non annullare né riportare indietro la pagina.
  if (disp >= PAN_ROLLBACK_MAX_DISPLACEMENT_PX || panElapsed > PAN_RECENT_PALM_ROLLBACK_MS) {
    return { reject: false, rollback: false, reason: null };
  }

  // Tra 5 px e 22 px entro i primi ~200 ms: consenti polpastrelli/pollici inclinati in scorrimento;
  // annulla con rollback solo un vero palmo ampio o un rapido allargamento stazionario.
  if (_isBroadFlatPalm(contact, isIOS)) {
    return { reject: true, rollback: true, reason: 'palm-broad-rollback' };
  }

  if (disp < PAN_ACTIVE_SLIDE_DISP_PX) {
    const isGrowth = evaluatePalmAreaGrowth({
      initWidth,
      initHeight,
      currWidth: contact?.width || 0,
      currHeight: contact?.height || 0,
      displacementPx: disp,
      elapsedMs: downElapsed,
      isIOS,
      inRestZone
    });
    if (isGrowth) {
      return { reject: true, rollback: true, reason: 'palm-growth-rollback' };
    }
  }

  return { reject: false, rollback: false, reason: null };
}

/**
 * Valuta un contatto singolo rispetto alla zona mano dominante ('right' | 'left'):
 * - Nei primi PEN_PALM_CONE_GRACE_MS dopo la penna blocca tutto il cono d'appoggio.
 * - Successivamente (e sempre nell'angolo mano dominante) alza la sensibilità su nocche/palmi
 *   lasciando invece liberi i polpastrelli sottili per uno scorrimento reattivo.
 */
export function isTouchInHandedPalmZone({
  clientX,
  clientY,
  width = 0,
  height = 0,
  handedness = 'right',
  isIOS = false,
  lastPenPos = null,
  lastPenPosTime = 0,
  lastPenEndTime = 0,
  now = 0,
  viewportRect = null,
  pointerCount = 1
} = {}) {
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
    return { blocked: false, reason: null, inZone: false };
  }

  const policy = resolvePalmRejectionPolicy(isIOS);
  const inPenCone = isPointInPenPalmCone({
    clientX,
    clientY,
    handedness,
    lastPenPos,
    lastPenPosTime,
    now,
    maxMemoryMs: policy.penPosMemoryMs
  });
  const inCorner = isPointInDominantRestCorner({
    clientX,
    clientY,
    handedness,
    viewportRect
  });
  const inZone = inPenCone || inCorner;

  // Un pinch volontario con 2 polpastrelli normali viene valutato da evaluateTwoFingerPinchPair
  if (pointerCount >= 2) {
    return { blocked: false, reason: null, inZone };
  }

  if (
    inPenCone &&
    lastPenEndTime > 0 &&
    now >= lastPenEndTime &&
    (now - lastPenEndTime) < policy.palmConeGraceMs
  ) {
    return { blocked: true, reason: 'palm-zone-pen', inZone: true, inPenGrace: true };
  }

  if (inZone && isPalmContact({ width, height }, isIOS, { inRestZone: true })) {
    return {
      blocked: true,
      reason: inPenCone ? 'palm-zone-pen' : 'palm-zone-handed',
      inZone: true,
      inPenGrace: false
    };
  }

  return { blocked: false, reason: null, inZone, inPenGrace: false };
}

/**
 * Valida una coppia di contatti all'ingresso del pinch a 2 dita:
 * impedisce che dito + nocca/bordo del palmo nella fascia di appoggio avviino uno zoom accidentale,
 * preservando al 100% i pinch reali di due polpastrelli normali ovunque sullo schermo.
 */
export function evaluateTwoFingerPinchPair({
  p0,
  p1,
  dist,
  handedness = 'right',
  isIOS = false,
  lastPenPos = null,
  lastPenPosTime = 0,
  now = 0,
  viewportRect = null
} = {}) {
  const contacts = [p0, p1].filter(Boolean);
  if (contacts.length < 2) {
    return { allow: true, palmPointer: null, reason: null };
  }

  const policy = resolvePalmRejectionPolicy(isIOS);
  for (const pt of contacts) {
    const cx = pt.x ?? pt.clientX;
    const cy = pt.y ?? pt.clientY;
    if (isPalmContact(pt, isIOS)) {
      return { allow: false, palmPointer: pt, reason: 'palm-pinch-pair' };
    }
    const inCorner = isPointInDominantRestCorner({
      clientX: cx,
      clientY: cy,
      handedness,
      viewportRect
    });
    const inCone = isPointInPenPalmCone({
      clientX: cx,
      clientY: cy,
      handedness,
      lastPenPos,
      lastPenPosTime,
      now,
      maxMemoryMs: policy.penPosMemoryMs
    });
    if ((inCorner || inCone) && isPalmContact(pt, isIOS, { inRestZone: true })) {
      return { allow: false, palmPointer: pt, reason: 'palm-pinch-pair' };
    }
  }

  if (Number.isFinite(dist) && dist > policy.pinchMaxInitialDist) {
    return { allow: false, palmPointer: null, reason: 'pinch-too-wide' };
  }

  return { allow: true, palmPointer: null, reason: null };
}

/**
 * Valuta un 3° contatto arrivato durante un pinch attivo a 2 dita:
 * se ha impronta da palmo/nocca, cade nella zona d'appoggio o è distante dai polpastrelli
 * del pinch, espelle solo il 3° contatto senza interrompere lo zoom in corso.
 */
export function evaluateThirdTouchDuringPinch({
  thirdContact,
  pinchMidpoint = null,
  handedness = 'right',
  isIOS = false,
  lastPenPos = null,
  lastPenPosTime = 0,
  now = 0,
  viewportRect = null
} = {}) {
  const policy = resolvePalmRejectionPolicy(isIOS);
  if (!thirdContact) {
    return { action: 'cancel-gesture', reason: 'multi-finger-cancel' };
  }
  const inCorner = isPointInDominantRestCorner({
    clientX: thirdContact.clientX,
    clientY: thirdContact.clientY,
    handedness,
    viewportRect
  });
  const inCone = isPointInPenPalmCone({
    clientX: thirdContact.clientX,
    clientY: thirdContact.clientY,
    handedness,
    lastPenPos,
    lastPenPosTime,
    now,
    maxMemoryMs: policy.penPosMemoryMs
  });
  if (isPalmContact(thirdContact, isIOS, { inRestZone: inCorner || inCone })) {
    return { action: 'drop-third', reason: 'palm-third-touch' };
  }
  if (inCorner || inCone) {
    return { action: 'drop-third', reason: 'rest-corner-third-touch' };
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

  function _getLastPenActivityEndTime() {
    return Math.max(lastPenContactEndTime, lastPenLeaveTime);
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

  /**
   * Blocco globale immediato SOLO mentre lo stilo è giù, in hover attivo o nella
   * micro-finestra anti-rimbalzo (~42ms) dopo lo stacco, così i tocchi intenzionali
   * fuori dalla zona della mano scorrono immediatamente appena alzi la penna.
   */
  function isPenBlockingTouches(now) {
    if (penDown) return true;

    const policy = resolvePalmRejectionPolicy(isIOS);

    if (lastPenContactEndTime > 0 &&
        (now - lastPenContactEndTime) < policy.hardwareBounceGuardMs) {
      return true;
    }

    if (lastPenLeaveTime > 0 &&
        (now - lastPenLeaveTime) < policy.hardwareBounceGuardMs) {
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
    startedInPalmZone = false
  }) {
    if (!isPanning && !isPinching) return false;
    if (isPanning && !panCommitted && !isPinching) return true;
    if (isPinching && !pinchCommitted) return true;

    const policy = resolvePalmRejectionPolicy(isIOS);
    const zoneScale = startedInPalmZone ? 1.8 : 1.0;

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
    handedness = 'right',
    viewportRect = null,
    pointerCount = 1,
    pointerType = contact?.pointerType || 'touch',
    allowMultiTouchDrawingAbort = false
  }) {
    const policy = resolvePalmRejectionPolicy(isIOS);

    const allowMultiTouchAbort =
      Boolean(allowMultiTouchDrawingAbort) &&
      !palmRejection &&
      pointerType === 'touch' &&
      pointerCount >= 2;
    if (isPenBlockingTouches(now) || (isDrawing && !allowMultiTouchAbort)) {
      return { allow: false, reason: 'pen-active' };
    }

    const isTouch = pointerType !== 'mouse';
    const hasCoords = Number.isFinite(contact?.clientX) && Number.isFinite(contact?.clientY);
    const inCorner = hasCoords && isPointInDominantRestCorner({
      clientX: contact.clientX,
      clientY: contact.clientY,
      handedness,
      viewportRect
    });
    const inCone = hasCoords && isPointInPenPalmCone({
      clientX: contact.clientX,
      clientY: contact.clientY,
      handedness,
      lastPenPos,
      lastPenPosTime,
      now,
      maxMemoryMs: policy.penPosMemoryMs
    });

    if (palmRejection && isTouch && isPalmContact(contact, isIOS, { inRestZone: inCorner || inCone })) {
      blockGesturesUntil(now + policy.palmCooldownMs);
      return { allow: false, reason: 'palm-contact' };
    }

    if (palmRejection && isTouch && hasCoords) {
      const zone = isTouchInHandedPalmZone({
        clientX: contact.clientX,
        clientY: contact.clientY,
        width: contact.width || 0,
        height: contact.height || 0,
        handedness,
        isIOS,
        lastPenPos,
        lastPenPosTime,
        lastPenEndTime: _getLastPenActivityEndTime(),
        now,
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

    return { allow: true, inZone: inCorner || inCone };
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
    getLastPenEndTime: _getLastPenActivityEndTime,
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
  isIOS = false
) {
  const policy = resolvePalmRejectionPolicy(isIOS);
  const distDelta = Math.abs(currentDist - startDist);
  const centerMove = Math.hypot(
    currentCenter.x - startCenter.x,
    currentCenter.y - startCenter.y
  );
  return distDelta >= policy.pinchStartDistDeltaPx || centerMove >= policy.pinchStartMovePx;
}
