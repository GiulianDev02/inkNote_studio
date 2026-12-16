/**
 * @module notebook/tools/raw-pointer-helpers
 *
 * Helper puro per l'estrazione dei sottocampioni ad alta frequenza (`getCoalescedEvents`)
 * dagli eventi `pointermove` e normalizzazione temporale anti-clumping.
 */

/**
 * Estrae i sotto-eventi coalesced se disponibili, altrimenti ritorna `[e]`.
 */
export function extractPointerEventsBatch(e) {
  if (!e) return [];
  const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
  if (!Array.isArray(coalesced) || coalesced.length === 0) return [e];
  if (coalesced.length === 1) return coalesced;

  let outOfOrder = false;
  let prevTs = Number.isFinite(coalesced[0]?.timeStamp) ? coalesced[0].timeStamp : -Infinity;
  for (let i = 1; i < coalesced.length; i++) {
    const ts = coalesced[i]?.timeStamp;
    if (Number.isFinite(ts)) {
      if (ts < prevTs) {
        outOfOrder = true;
        break;
      }
      prevTs = ts;
    }
  }
  if (!outOfOrder) return coalesced;

  return coalesced
    .slice()
    .sort((a, b) => (a?.timeStamp || 0) - (b?.timeStamp || 0));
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

