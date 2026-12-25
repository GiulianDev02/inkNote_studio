// Short-lived page-space geometry for repeated local repaints. Widths are
// freshly allocated on each vector rebuild. Never retain strokes or pages.
const MAX_ENTRIES = 192;
const MAX_COST = 1536 * 1024;
const MAX_ITEM = 96 * 1024;
const recent = new Map();
let cost = 0;

export function dropEditGeometry(widths) {
  const entry = recent.get(widths);
  if (!entry) return;
  cost -= entry.cost;
  recent.delete(widths);
}

export function clearEditGeometry() {
  recent.clear();
  cost = 0;
}

export function getEditGeometry(widths, key, stats, pencil) {
  const entry = recent.get(widths);
  if (entry?.key !== key) {
    if (stats) stats.geometryMisses = (stats.geometryMisses || 0) + 1;
    return null;
  }
  recent.delete(widths);
  recent.set(widths, entry);
  if (stats) {
    stats.geometryHits = (stats.geometryHits || 0) + 1;
    if (pencil) stats.pencilGeometryHits = (stats.pencilGeometryHits || 0) + 1;
  }
  return entry.data;
}

export function keepEditGeometry(widths, key, data, payloadCost) {
  // Native Path2D storage is opaque. Charge by command as well as limiting
  // entry count. Typed array sizes are exact. No canvas or bitmap is retained.
  const size = payloadCost + widths.byteLength + 256;
  if (!(size > 0 && size <= MAX_ITEM)) return;
  dropEditGeometry(widths);
  while (recent.size >= MAX_ENTRIES || cost + size > MAX_COST) {
    dropEditGeometry(recent.keys().next().value);
  }
  recent.set(widths, { key, data, cost: size });
  cost += size;
}
