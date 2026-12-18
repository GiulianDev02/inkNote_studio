/**
 * @module notebook/tools/filters/packed-stroke-points
 *
 * Codifica/decodifica compatta e trasferibile (`Float32Array`, stride 9)
 * dei punti di un tratto per evitare la serializzazione di array di oggetti JS
 * nei messaggi verso i Web Worker (`recognition.worker.js`).
 */

export const PACKED_WORKER_POINT_STRIDE = 9;

const PT_PEN = 0;
const PT_TOUCH = 1;
const PT_MOUSE = 2;
const PT_ERASER = 3;

function _pointerTypeToInt(pt) {
  switch (pt) {
    case 'touch': return PT_TOUCH;
    case 'mouse': return PT_MOUSE;
    case 'eraser': return PT_ERASER;
    default: return PT_PEN;
  }
}

function _intToPointerType(n) {
  switch (n) {
    case PT_TOUCH: return 'touch';
    case PT_MOUSE: return 'mouse';
    case PT_ERASER: return 'eraser';
    default: return 'pen';
  }
}

function _resolveBaseTsMs(points) {
  if (!Array.isArray(points)) return 0;
  for (let i = 0; i < points.length; i++) {
    const ts = points[i]?.timeStamp;
    if (Number.isFinite(ts) && ts > 0) return ts;
  }
  return 0;
}

export function packStrokePointsToFloat32(points) {
  if (!Array.isArray(points) || points.length === 0) {
    return {
      packedPoints: new Float32Array(0),
      pointCount: 0,
      baseTsMs: 0
    };
  }
  const n = points.length;
  const baseTsMs = _resolveBaseTsMs(points);
  const packedPoints = new Float32Array(n * PACKED_WORKER_POINT_STRIDE);

  for (let i = 0; i < n; i++) {
    const p = points[i];
    const o = i * PACKED_WORKER_POINT_STRIDE;
    packedPoints[o] = p?.x || 0;
    packedPoints[o + 1] = p?.y || 0;
    packedPoints[o + 2] = p?.pressure != null ? p.pressure : 0.5;
    packedPoints[o + 3] = p?.tiltX || 0;
    packedPoints[o + 4] = p?.tiltY || 0;
    packedPoints[o + 5] = p?.speed || 0;
    packedPoints[o + 6] = _pointerTypeToInt(p?.pointerType);
    const ts = p?.timeStamp;
    packedPoints[o + 7] = (baseTsMs > 0 && Number.isFinite(ts) && ts > 0) ? (ts - baseTsMs) : NaN;
    const twist = p?.twist;
    packedPoints[o + 8] = (Number.isFinite(twist) && twist !== 0)
      ? (((twist % 360) + 360) % 360)
      : 0;
  }

  return {
    packedPoints,
    pointCount: n,
    baseTsMs
  };
}

export function unpackStrokePointsFromFloat32(packedPoints, pointCount = 0, baseTsMs = 0) {
  if (!(packedPoints instanceof Float32Array) || packedPoints.length === 0) return [];
  const maxCount = (packedPoints.length / PACKED_WORKER_POINT_STRIDE) | 0;
  const count = pointCount > 0 ? Math.min(pointCount | 0, maxCount) : maxCount;
  const out = new Array(count);

  for (let i = 0; i < count; i++) {
    const o = i * PACKED_WORKER_POINT_STRIDE;
    const dt = packedPoints[o + 7];
    const twist = packedPoints[o + 8];
    const pt = {
      x: packedPoints[o],
      y: packedPoints[o + 1],
      pressure: packedPoints[o + 2],
      tiltX: packedPoints[o + 3],
      tiltY: packedPoints[o + 4],
      speed: packedPoints[o + 5],
      pointerType: _intToPointerType(packedPoints[o + 6]),
      timeStamp: (baseTsMs > 0 && Number.isFinite(dt)) ? (baseTsMs + dt) : 0
    };
    if (Number.isFinite(twist) && twist !== 0) {
      pt.twist = twist;
    }
    out[i] = pt;
  }
  return out;
}
