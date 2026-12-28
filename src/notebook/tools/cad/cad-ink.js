// Temporary, page-space XY samples. No reference from a saved or committed
// stroke. The distance is the calibration pad's 1.2 CSS pixels at capture zoom.
const MAX_POINTS = 512;
const MIN_DISTANCE_SQ = 1.2 ** 2;
let samples;
let active = new WeakSet();
let count = 0;

export function appendCadPoint(points, x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const last = points.at(-1);
  if (last && ((x - last.x) ** 2 + (y - last.y) ** 2) < MIN_DISTANCE_SQ) return false;
  points.push({ x, y });
  return true;
}

export function captureCadBatch(stroke, batch, rect) {
  if (stroke.tool === 'highlighter' || !batch.length) return;
  if (!active.has(stroke)) {
    const first = stroke.points[0];
    if (!first) return;
    samples ??= new Float32Array(MAX_POINTS * 2);
    // Only the current stroke can own the scratch array.
    active = new WeakSet([stroke]);
    samples[0] = first.x;
    samples[1] = first.y;
    count = 2;
  }
  if (count < 0) return;
  const sx = rect?.scaleX || 1, sy = rect?.scaleY || 1;
  const zoom = stroke.captureScale || 1;
  for (const p of batch) {
    const x = p.x * sx, y = p.y * sy;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (((x - samples[count - 2]) ** 2 + (y - samples[count - 1]) ** 2) * zoom * zoom < MIN_DISTANCE_SQ) continue;
    if (count === samples.length) {
      count = -1;
      return;
    }
    samples[count++] = x;
    samples[count++] = y;
  }
}

export function takeCadPoints(stroke) {
  if (!active.delete(stroke) || count < 4) return stroke.points.map(({ x, y }) => ({ x, y }));
  const points = [];
  for (let i = 0; i < count; i += 2) points.push({ x: samples[i], y: samples[i + 1] });
  return points;
}
