// The page and both pads sample in CSS pixels. No pressure, renderer or
// predictions. Keep only the active page trace and two possible pen lifts.
export const MAX_TRACE_POINTS = 1024;
const MIN_DISTANCE_SQ = 1.2 ** 2;
const recent = [];
let buffer;
let owner = new WeakSet();
let count = 0;
const rejected = new WeakSet();

export function wantsNumericInk(state) {
  return state.cadEnabled || (state.snapShapes && state.snapNumbers === true);
}

function accepted(x, y, lastX, lastY, zoom) {
  return Number.isFinite(x) && Number.isFinite(y) &&
    (lastX === undefined || ((x-lastX)**2 + (y-lastY)**2) * zoom * zoom >= MIN_DISTANCE_SQ);
}

export function appendPadSamples(path, event, rect, onPoint) {
  const events = event.getCoalescedEvents?.();
  const add = sample => {
    const x = sample.clientX - rect.left, y = sample.clientY - rect.top;
    const prev = path.at(-1);
    if (!accepted(x, y, prev?.x, prev?.y, 1)) return true;
    if (path.length >= MAX_TRACE_POINTS) return false;
    path.push({ x, y });
    onPoint?.(x, y);
    return true;
  };
  if (events) for (const sample of events) if (!add(sample)) return false;
  return add(event);
}

export function beginNumericInk(stroke) {
  if (stroke.tool === 'highlighter' || !stroke.points?.length) return;
  const first = stroke.points[0];
  buffer ??= new Float32Array(2 * MAX_TRACE_POINTS);
  owner = new WeakSet([stroke]);
  buffer[0] = first.x;
  buffer[1] = first.y;
  count = 2;
}

export function captureNumericBatch(stroke, batch, rect) {
  if (!owner.has(stroke) || count < 0) return;
  const sx = rect?.scaleX || 1, sy = rect?.scaleY || 1;
  const zoom = stroke.captureScale || 1;
  for (const p of batch) {
    const x = p.x * sx, y = p.y * sy;
    if (!accepted(x, y, buffer[count-2], buffer[count-1], zoom)) continue;
    if (count === buffer.length) {
      count = -1;
      return;
    }
    buffer[count++] = x;
    buffer[count++] = y;
  }
}

// Synthetic strokes without a capture have only one XY source. An overflow
// is never submitted as a prefix or replaced with a filtered trajectory.
export function takeNumericInk(stroke) {
  const points = peekNumericInk(stroke);
  owner.delete(stroke);
  return points;
}

// A pending CAD sequence may reject the stroke. Leave the original samples
// available for the notebook until ownership has been decided.
export function peekNumericInk(stroke) {
  if (rejected.has(stroke)) return [];
  if (!owner.has(stroke)) return stroke.points.map(({ x, y }) => ({ x, y }));
  if (count < 0) {
    rejected.add(stroke);
    return [];
  }
  const points = [];
  for (let i = 0; i < count; i += 2) points.push({ x: buffer[i], y: buffer[i+1] });
  return points;
}

export function clearNumericInk() {
  recent.length = 0;
  count = 0;
  owner = new WeakSet();
  buffer?.fill(0);
}

// No strong references to a page or to a committed stroke. Never attach a
// second trajectory to saved ink, history, clipboard or profile storage.
export function recordNumericCandidate(stroke, points, candidates, refs) {
  const now = performance.now();
  for (const c of candidates.slice(-2)) {
    const prev = refs.get(c.origIndex);
    const r = recent.find(item => now - item.at < 1800 && item.key.has(prev));
    if (r && !prev.isShape && prev.color === stroke.color && prev.tool === stroke.tool &&
        prev.captureScale === stroke.captureScale) c.numericPoints = r.points;
  }
  const last = candidates.at(-1)?.numericPoints;
  // Do not defer a line (or change the order for Greek symbols) merely
  // because another unrelated stroke was written recently.
  const possiblePair = last && pathsOverlap(last, points);
  recent.unshift({ key: new WeakSet([stroke]), points, at: now });
  if (recent.length > 2) recent.pop();
  return Boolean(possiblePair);
}

function pathsOverlap(a, b) {
  function bounds(points) {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const pt of points) {
      left = Math.min(left, pt.x);
      right = Math.max(right, pt.x);
      top = Math.min(top, pt.y);
      bottom = Math.max(bottom, pt.y);
    }
    return { left, right, top, bottom };
  }
  const u = bounds(a), v = bounds(b);
  return u.left <= v.right && v.left <= u.right && u.top <= v.bottom && v.top <= u.bottom;
}
