/**
 * @module notebook/tools/raw-pointer-helpers
 *
 * Helper puro per l'estrazione dei sottocampioni ad alta frequenza (`getCoalescedEvents`)
 * dagli eventi `pointermove` e normalizzazione temporale anti-clumping.
 */

const _singleEventBatch = [null];
const _emptyEventBatch = [];

/**
 * Estrae i sotto-eventi coalesced se disponibili, altrimenti ritorna un wrapper riusabile `[e]`.
 */
export function extractPointerEventsBatch(e) {
  if (!e) return _emptyEventBatch;
  const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
  if (!Array.isArray(coalesced) || coalesced.length === 0) {
    _singleEventBatch[0] = e;
    return _singleEventBatch;
  }
  if (coalesced.length === 1) return coalesced;

  let outOfOrder = false;
  let prevTs = -Infinity;
  let hasPrevTs = false;
  for (let i = 0; i < coalesced.length; i++) {
    const ts = coalesced[i]?.timeStamp;
    if (Number.isFinite(ts) && ts > 0) {
      if (hasPrevTs && ts < prevTs) {
        outOfOrder = true;
        break;
      }
      prevTs = ts;
      hasPrevTs = true;
    }
  }
  if (!outOfOrder) return coalesced;

  // Preserva la posizione relativa dei campioni privi di timestamp (0/NaN)
  // ancorandoli all'ultimo timestamp valido precedente invece di spostarli in testa.
  const keyed = new Array(coalesced.length);
  let anchorTs = 0;
  let firstValidTs = 0;
  for (let i = 0; i < coalesced.length; i++) {
    const ts = coalesced[i]?.timeStamp;
    if (Number.isFinite(ts) && ts > 0) {
      firstValidTs = ts;
      break;
    }
  }
  anchorTs = firstValidTs;
  for (let i = 0; i < coalesced.length; i++) {
    const ev = coalesced[i];
    const ts = ev?.timeStamp;
    const sortTs = (Number.isFinite(ts) && ts > 0) ? ts : anchorTs;
    anchorTs = sortTs;
    keyed[i] = { ev, sortTs, idx: i };
  }
  keyed.sort((a, b) => (a.sortTs - b.sortTs) || (a.idx - b.idx));
  const sorted = new Array(keyed.length);
  for (let i = 0; i < keyed.length; i++) sorted[i] = keyed[i].ev;
  return sorted;
}

const RAW_POINTER_INK_TOOLS = new Set(['pen', 'marker', 'pencil', 'highlighter']);

/**
 * Ritorna true se il browser espone l'evento Pointer Events Level 2 `pointerrawupdate`.
 */
export function isRawPointerUpdateSupported() {
  return typeof window !== 'undefined' && 'onpointerrawupdate' in window;
}

/**
 * Valida se un evento `pointerrawupdate` deve essere instradato alla pipeline di inchiostro.
 * Attivo solo con flag A/B abilitato, tratto libero attivo e stilo (`pointerType === 'pen'`).
 */
export function shouldHandleRawPointerUpdate({
  enabled = false,
  supported = true,
  isDrawing = false,
  hasCurrentStroke = false,
  hasPendingShape = false,
  pointerType = '',
  pointerId = null,
  currentPointerId = null,
  activeTool = '',
  penEraserActive = false,
  gestureUsedEraser = false
} = {}) {
  if (!enabled || !supported) return false;
  if (!isDrawing || !hasCurrentStroke || hasPendingShape) return false;
  if (pointerType !== 'pen') return false;
  if (currentPointerId != null && pointerId != null && pointerId !== currentPointerId) return false;
  if (penEraserActive || gestureUsedEraser) return false;
  return RAW_POINTER_INK_TOOLS.has(activeTool);
}

/**
 * Scarta da un batch ordinato i campioni già elaborati (`timeStamp <= minExclusiveTs`).
 * Zero allocazioni quando tutti i campioni sono nuovi oppure tutti già visti.
 */
export function filterUnseenPointerMoveEvents(events, minExclusiveTs = 0) {
  if (!Array.isArray(events) || events.length === 0) return _emptyEventBatch;
  if (!Number.isFinite(minExclusiveTs) || minExclusiveTs <= 0) return events;

  let firstNewIdx = -1;
  for (let i = 0; i < events.length; i++) {
    const ts = events[i]?.timeStamp;
    if (!Number.isFinite(ts) || ts <= 0 || ts > minExclusiveTs) {
      firstNewIdx = i;
      break;
    }
  }
  if (firstNewIdx === -1) return _emptyEventBatch;
  if (firstNewIdx === 0) return events;

  const filtered = [];
  for (let i = firstNewIdx; i < events.length; i++) {
    const ev = events[i];
    const ts = ev?.timeStamp;
    if (!Number.isFinite(ts) || ts <= 0 || ts > minExclusiveTs) {
      filtered.push(ev);
    }
  }
  return filtered.length > 0 ? filtered : _emptyEventBatch;
}

/**
 * Normalizza lo stato di contatto (`buttons`, `pressure`, `pointerId`, `pointerType`)
 * di un sottocampione coalesced rispetto all'evento padre:
 *   - non promuove mai a premuto un sub-evento di hover reale (`buttons === 0 && !(pressure > 0)`)
 *     dopo che lo stroke ha già visto pressione reale (previene codine allo stacco su iPadOS / Apple Pencil);
 *   - preserva il workaround Windows/Surface quando il sub-evento riporta `pressure > 0` reale
 *     con `buttons === 0` stantio, o campi esplicitamente `null`/`undefined`.
 */
export function resolveSubEventContactState(subEv, parentEvent = null, {
  fallbackPointerType = '',
  hasRealPressure = false,
  out = null
} = {}) {
  const ptrType = subEv?.pointerType || fallbackPointerType || parentEvent?.pointerType || '';
  const parentButtons = typeof parentEvent?.buttons === 'number' ? parentEvent.buttons : 0;
  const parentPressure = Number.isFinite(parentEvent?.pressure) ? parentEvent.pressure : 0;
  const parentPressed = (parentButtons & 1) !== 0 || parentPressure > 0;

  const hasExplicitSubButtons = subEv?.buttons != null;
  const hasExplicitSubPressure = Number.isFinite(subEv?.pressure);
  const subRawButtons = hasExplicitSubButtons ? subEv.buttons : 0;
  const subRawPressure = hasExplicitSubPressure ? subEv.pressure : 0;

  const isRealLiftHover = Boolean(
    ptrType === 'pen' &&
    hasRealPressure &&
    hasExplicitSubButtons &&
    subRawButtons === 0 &&
    hasExplicitSubPressure &&
    !(subRawPressure > 0)
  );

  let buttons;
  let pressure;
  if (isRealLiftHover) {
    buttons = 0;
    pressure = 0;
  } else {
    buttons = hasExplicitSubButtons
      ? ((subRawButtons !== 0)
          ? subRawButtons
          : ((subRawPressure > 0 && parentPressed) ? (parentButtons || 1) : subRawButtons))
      : (parentPressed ? (parentButtons || 1) : parentButtons);
    pressure = (hasExplicitSubPressure && subRawPressure > 0)
      ? subRawPressure
      : (!hasExplicitSubPressure && parentPressed && parentPressure > 0 ? parentPressure : (subEv?.pressure ?? parentEvent?.pressure));
  }

  const pointerId = subEv?.pointerId != null ? subEv.pointerId : parentEvent?.pointerId;
  if (out) {
    out.pointerType = ptrType;
    out.buttons = buttons;
    out.pressure = pressure;
    out.pointerId = pointerId;
    return out;
  }
  return {
    pointerType: ptrType,
    buttons,
    pressure,
    pointerId
  };
}

/**
 * Normalizza i `timeStamp` di un batch `events` già ordinato senza mutare gli eventi DOM nativi:
 *   - preserva 1:1 i timestamp hardware quando sono già strettamente crescenti (`> prevTimeStamp`)
 *   - su batch raggruppati con timestamp identici/piatti (es. Safari/iPadOS WKWebView o `timeStamp=0`),
 *     distribuisce linearmente i sub-campioni sull'intervallo reale `[prevTimeStamp .. endTs]`
 *     ancorando l'ultimo punto al `timeStamp` reale dell'evento padre e limitando il backfill
 *     dopo eventuali pause lunghe dello stilo.
 */
export function resolveBatchEventTimestamps(events, parentEvent = null, {
  prevTimeStamp = 0,
  stepDtMs = 8.33,
  out = null
} = {}) {
  const target = Array.isArray(out) ? out : [];
  if (!Array.isArray(events) || events.length === 0) {
    target.length = 0;
    return target;
  }

  const n = events.length;
  target.length = n;

  const parentTs = (parentEvent && Number.isFinite(parentEvent.timeStamp) && parentEvent.timeStamp > 0)
    ? parentEvent.timeStamp
    : 0;
  const prevTs = (Number.isFinite(prevTimeStamp) && prevTimeStamp > 0) ? prevTimeStamp : 0;
  const safeStep = (Number.isFinite(stepDtMs) && stepDtMs > 0)
    ? Math.max(1.5, Math.min(20, stepDtMs))
    : 8.33;

  if (n === 1) {
    const t0 = events[0]?.timeStamp;
    target[0] = (Number.isFinite(t0) && t0 > 0) ? t0 : parentTs;
    return target;
  }

  let strictlyIncreasing = true;
  let maxEventTs = parentTs;
  for (let i = 0; i < n; i++) {
    const ts = events[i]?.timeStamp;
    if (!Number.isFinite(ts) || ts <= 0) {
      strictlyIncreasing = false;
      target[i] = 0;
    } else {
      target[i] = ts;
      if (ts > maxEventTs) maxEventTs = ts;
      if (i === 0) {
        if (prevTs > 0 && ts <= prevTs) strictlyIncreasing = false;
      } else if (ts <= target[i - 1]) {
        strictlyIncreasing = false;
      }
    }
  }

  if (strictlyIncreasing) {
    return target;
  }

  const ceilingEnd = maxEventTs > prevTs
    ? maxEventTs
    : (prevTs > 0 ? prevTs + Math.min(33.33, n * safeStep) : n * safeStep);

  let floorAnchor;
  if (prevTs > 0 && ceilingEnd > prevTs) {
    const maxBatchSpan = Math.max(36, n * 18);
    if (ceilingEnd - prevTs > maxBatchSpan) {
      floorAnchor = Math.max(prevTs, ceilingEnd - Math.min(24, n * Math.min(safeStep, 8.33)));
    } else {
      floorAnchor = prevTs;
    }
  } else if (prevTs > 0) {
    floorAnchor = prevTs;
  } else {
    floorAnchor = Math.max(0.001, ceilingEnd - Math.min(24, n * safeStep));
  }

  // Marca come ancore fisse solo i timestamp strettamente crescenti e terminali di eventuale plateau
  let anchorCount = 0;
  for (let i = 0; i < n; i++) {
    if (i === n - 1) {
      target[i] = ceilingEnd;
      anchorCount++;
      continue;
    }
    const ts = target[i];
    const nextTs = target[i + 1];
    if (ts > floorAnchor && ts < ceilingEnd && (nextTs <= 0 || nextTs > ts)) {
      anchorCount++;
    } else {
      target[i] = -1;
    }
  }

  if (anchorCount === 0) {
    target[n - 1] = ceilingEnd;
  }

  let spanStart = floorAnchor;
  let idx = 0;
  while (idx < n) {
    let endIdx = idx;
    while (endIdx < n - 1 && target[endIdx] < 0) {
      endIdx++;
    }
    const spanEnd = target[endIdx] >= 0 ? target[endIdx] : ceilingEnd;
    const steps = endIdx - idx + 1;
    const totalDt = Math.max(0.1 * steps, spanEnd - spanStart);
    for (let k = 0; k < steps; k++) {
      target[idx + k] = spanStart + (totalDt * (k + 1)) / steps;
    }
    target[endIdx] = spanEnd;
    spanStart = spanEnd;
    idx = endIdx + 1;
  }

  return target;
}

