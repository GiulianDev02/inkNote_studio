import { peekPackedStrokes, peekUnpackedStrokes } from '../../shared/persistence/lazy-strokes.js';

// Count attached point buffers once. Never open a lazy page or deferred
// stroke to collect telemetry. JS objects and graphics allocations are separate.
export function measurePointMemory(page) {
  const result = { compactStrokes: 0, expandedStrokes: 0, compactPoints: 0, expandedPoints: 0, pointBufferBytes: 0 };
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
    }
    if (compact !== stroke._packedCache) countBuffers(stroke._packedCache);
  }
  return result;
}
