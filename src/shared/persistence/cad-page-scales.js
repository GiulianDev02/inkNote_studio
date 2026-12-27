export function normalizeCadPageScales(map) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
  return Object.fromEntries(Object.entries(map).filter(([id, n]) =>
    id && !Object.hasOwn(Object.prototype, id) && Number.isFinite(n) && n >= 0.01 && n <= 100000));
}
