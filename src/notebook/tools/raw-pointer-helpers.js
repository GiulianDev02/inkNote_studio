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
  return (Array.isArray(coalesced) && coalesced.length > 0) ? coalesced : [e];
}
