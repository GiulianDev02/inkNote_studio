/**
 * @module notebook/tools/raw-pointer-helpers
 *
 * Helper puro per l'estrazione dei sottocampioni ad alta frequenza (`getCoalescedEvents`)
 * dagli eventi `pointermove`.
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
