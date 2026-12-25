import { peekPackedStrokes, peekUnpackedStrokes } from '../../shared/persistence/lazy-strokes.js';

// Count attached point buffers once. Never open a lazy page or deferred
// stroke to collect telemetry. JS objects and graphics allocations are separate.
export function measurePointMemory(page, visible = null) {
  const result = { compactStrokes: 0, expandedStrokes: 0, compactPoints: 0, expandedPoints: 0, pointBufferBytes: 0 };
  if (visible) {
    result.expandedOutsideView = 0;
    result.expandedPending = 0;
    result.expandedWithoutSnapshot = 0;
  }
  const seen = new Set();
  function countBuffers(source) {
    if (!source) return;
    for (const channel of [source.packed, source.times, source.twist]) {
      const buffer = channel?.buffer;
      if (!buffer || seen.has(buffer)) continue;
      seen.add(buffer);
      result.pointBufferBytes += buffer.byteLength;
    }
  }
  for (const stroke of peekUnpackedStrokes(page) || peekPackedStrokes(page) || []) {
    if (!stroke) continue;
    const compact = stroke._deferredPoints || (stroke.packed && stroke);
    if (compact) {
      result.compactStrokes++;
      result.compactPoints += compact.count || 0;
      countBuffers(compact);
    } else {
      result.expandedStrokes++;
      result.expandedPoints += stroke.points?.length || 0;
      if (visible) {
        const bounds = stroke._bbox;
        if (!bounds || bounds.len !== stroke.points?.length) {
          result.unknownBounds = (result.unknownBounds || 0) + 1;
        } else if (bounds.maxX < visible.minX || bounds.minX > visible.maxX ||
                   bounds.maxY < visible.minY || bounds.minY > visible.maxY) {
          result.expandedOutsideView++;
        }
        if (stroke._postSmoothPending || stroke._awaitingCommit || stroke._pendingTileFill) result.expandedPending++;
        if (!stroke._packedCache) result.expandedWithoutSnapshot++;
      }
    }
    if (compact !== stroke._packedCache) countBuffers(stroke._packedCache);
  }
  return result;
}
