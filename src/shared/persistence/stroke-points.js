import { pointStride, LEGACY_STRIDE } from './point-format.js';
import { setNonEnumerable } from '../core/helpers.js';

export const PACKED_STRIDE = LEGACY_STRIDE;
const POINTERS = ['pen', 'touch', 'mouse', 'eraser'];

// History and worker cache entries outlive a viewport. Compare identities
// without keeping the old array (or a whole smoothing cache) reachable.
const identities = new WeakMap();
export function referenceToken(value) {
  if (!value) return null;
  let token = identities.get(value);
  if (!token) {
    token = {};
    identities.set(value, token);
  }
  return token;
}

export function strokePointCount(stroke) {
  return stroke?._deferredPoints?.count ?? (Array.isArray(stroke?.points) ? stroke.points.length : 0);
}

// Cache probes need only three channels. Callers own their scratch objects.
export function readPackedSample(source, i, out) {
  const j = i * pointStride(source);
  out.x = source.packed[j];
  out.y = source.packed[j + 1];
  out.pressure = source.packed[j + 2];
  return out;
}

function readPackedPoint(source, i) {
  const b = source.packed;
  const j = i * pointStride(source);
  const stride = pointStride(source);
  const point = {
    x: b[j], y: b[j + 1], pressure: b[j + 2],
    tiltX: stride === 4 ? source.fixedTiltX || 0 : b[j + 3],
    tiltY: stride === 4 ? source.fixedTiltY || 0 : b[j + 4],
    speed: b[j + (stride === 4 ? 3 : 5)],
    pointerType: POINTERS[stride === 7 ? b[j + 6] : source.pointer] || 'pen'
  };
  const twist = source.twist?.[i] ?? source.fixedTwist;
  if (source.times) {
    point.timeStamp = source.times[i];
    if (twist) point.twist = twist;
  } else if (Number.isFinite(twist) && twist !== 0) {
    point.twist = ((twist % 360) + 360) % 360;
  }
  return point;
}

export function decodePoints(source) {
  const points = new Array(source.count);
  for (let i = 0; i < points.length; i++) points[i] = readPackedPoint(source, i);
  return points;
}

function installPoints(stroke, points) {
  stroke._deferredPoints = null;
  Object.defineProperty(stroke, 'points', { value: points, configurable: true, writable: true, enumerable: true });
  return points;
}

// Keep the stroke identity and draw order. A tool that needs the actual
// objects can always read or replace .points, even outside the prefetched area.
const pointAccess = {
  configurable: true, enumerable: true,
  get() {
    const source = this._deferredPoints;
    const points = decodePoints(source);
    // Expanding the same data must not allocate a new worker stroke ID.
    const token = identities.get(source);
    if (token) identities.set(points, token);
    return installPoints(this, points);
  },
  set(points) {
    this._packedCache = null;
    if (this._bbox) this._bbox = null;
    installPoints(this, points);
  }
};

export function deferPoints(stroke, source) {
  // Called on a new shell or after comparing every point with the snapshot.
  const token = identities.get(stroke.points);
  if (token) identities.set(source, token);
  setNonEnumerable(stroke, '_deferredPoints', source);
  Object.defineProperty(stroke, 'points', pointAccess);
}

// Reuse the validated snapshot only if the samples still agree. For newly
// written strokes keep JS precision and timestamps in RAM, never in the file.
export function compactPointSource(stroke) {
  const saved = stroke._packedCache;
  if (!saved || stroke._deferredPoints || stroke._postSmoothPending ||
      stroke._awaitingCommit || stroke._pendingTileFill || stroke._pipeline) return null;
  const pts = stroke.points;
  const stride = pointStride(saved);
  if (!pts?.length || pts.length !== saved.count || saved.packed.length !== pts.length * stride) return null;
  const timed = Number.isFinite(pts[0].timeStamp);
  const b = saved.packed;
  const omitTilt = timed && stroke.tool === 'marker' && stroke._omitTilt;
  const eq = timed ? Math.fround : exact;
  // Never reuse a stale record, including after an in-place edit.
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], j = i * stride;
    const tx = stride === 4 ? saved.fixedTiltX || 0 : b[j+3];
    const ty = stride === 4 ? saved.fixedTiltY || 0 : b[j+4];
    if (p.pointerType !== POINTERS[stride === 7 ? b[j + 6] : saved.pointer] || (timed ? !Number.isFinite(p.timeStamp) : p.timeStamp !== undefined)) return null;
    if (eq(p.x) !== b[j] || eq(p.y) !== b[j+1] || eq(p.pressure) !== b[j+2] ||
        (!omitTilt && (eq(p.tiltX) !== tx || eq(p.tiltY) !== ty)) || eq(p.speed) !== b[j + (stride === 4 ? 3 : 5)] ||
        eq(p.twist || 0) !== (saved.twist?.[i] ?? saved.fixedTwist ?? 0)) return null;
  }
  if (!timed) return saved;
  const packed = new Float64Array(pts.length * PACKED_STRIDE);
  const times = new Float64Array(pts.length);
  const twist = saved.twist || saved.fixedTwist ? new Float64Array(pts.length) : null;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], j = i * PACKED_STRIDE;
    packed[j] = p.x;
    packed[j+1] = p.y;
    packed[j+2] = p.pressure;
    packed[j+3] = p.tiltX;
    packed[j+4] = p.tiltY;
    packed[j+5] = p.speed;
    packed[j+6] = stride === 7 ? b[j+6] : saved.pointer;
    times[i] = p.timeStamp;
    if (twist) twist[i] = p.twist || 0;
  }
  return { packed, times, twist, count: pts.length };
}

function exact(value) { return value; }
