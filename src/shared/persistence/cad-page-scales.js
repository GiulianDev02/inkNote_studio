export function normalizeCadPageScales(map) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
  return Object.fromEntries(Object.entries(map).filter(([id, n]) =>
    id && !Object.hasOwn(Object.prototype, id) && Number.isFinite(n) && n >= 0.01 && n <= 100000));
}

// Le due sequenze seguono la stessa operazione di copia, non l'ordine delle
// chiavi della mappa. Una pagina senza scala propria deve restare tale.
export function remapCadPageScales(settings, sourceIds, copyIds) {
  if (!settings || !Object.hasOwn(settings, 'cadPageScales')) return settings;
  const source = normalizeCadPageScales(settings.cadPageScales);
  const entries = [];
  sourceIds.forEach((id, index) => {
    const target = copyIds[index];
    if (typeof id === 'string' && Object.hasOwn(source, id) &&
        typeof target === 'string' && target && !Object.hasOwn(Object.prototype, target)) {
      entries.push([target, source[id]]);
    }
  });
  return { ...settings, cadPageScales: Object.fromEntries(entries) };
}
