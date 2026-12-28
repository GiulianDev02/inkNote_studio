// Device-independent path descriptor. No time, pressure or pen tilt required.
// 24 samples of x,y,dx,dy,pen-down and 5x5 cells of undirected tangent votes.
import { normalizedStrokes, SAMPLE_POINTS_PER_STROKE } from '../user-symbol-profile.js';

export const INPUTS = 24 * 5 + 75;

export function describe(paths, out = new Float32Array(INPUTS)) {
  if (!paths?.length || paths.length > 3) return null;
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity, length = 0;
  for (const points of paths) {
    if (!points?.length) return null;
    let dist = 0;
    for (let i = 0; i < points.length; i++) {
      const { x, y } = points[i];
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      if (i) dist += Math.hypot(x - points[i - 1].x, y - points[i - 1].y);
    }
    length += dist;
  }
  const span = Math.max(right - left, bottom - top);
  if (!(span > 0) || !Number.isFinite(length) || length > span * 9) return null;
  return describeSample(normalizedStrokes(paths, (left + right) / 2, (top + bottom) / 2, span), out);
}

// Calibration has already normalized the sample. Do not resample it twice.
export function describeSample(strokes, out = new Float32Array(INPUTS)) {
  if (!strokes?.length || strokes.length > 3) return null;
  let length = 0;
  const lengths = [];
  for (const xy of strokes) {
    if (xy?.length !== SAMPLE_POINTS_PER_STROKE * 2) return null;
    let dist = 0;
    for (let j = 2; j < xy.length; j += 2) dist += Math.hypot(xy[j] - xy[j-2], xy[j+1] - xy[j-1]);
    if (!Number.isFinite(dist) || !dist) return null;
    lengths.push(dist);
    length += dist;
  }
  if (length > 9) return null;
  out.fill(0);
  let offset = 0, remaining = 24;
  for (let s = 0; s < strokes.length; s++) {
    const points = strokes[s], dist = lengths[s];
    const count = s === strokes.length - 1 ? remaining :
      2 + Math.floor((24 - strokes.length * 2) * dist / length);
    remaining -= count;
    let j = 0, end = 0, step = 0, px = 0, py = 0;
    for (let i = 0; i < count; i++) {
      const target = dist * i / (count - 1);
      while (end < target && j + 2 < points.length) {
        j += 2;
        step = Math.hypot(points[j] - points[j-2], points[j+1] - points[j-1]);
        end += step;
      }
      const prev = Math.max(0, j - 2);
      const t = step ? Math.max(0, Math.min(1, (end - target) / step)) : 0;
      const x = 2 * (points[j] + t * (points[prev] - points[j]));
      const y = 2 * (points[j+1] + t * (points[prev+1] - points[j+1]));
      const dx = i ? x - px : 0, dy = i ? y - py : 0;
      const norm = Math.hypot(dx, dy) || 1;
      out[offset++] = x;
      out[offset++] = y;
      out[offset++] = dx / norm;
      out[offset++] = dy / norm;
      out[offset++] = i ? 0 : 1;
      // Bilinear voting, invariant to reversing the direction of a segment.
      const u = 2 + 1.99 * x, v = 2 + 1.99 * y;
      for (let r = Math.floor(v); r <= v + 1; r++) {
        for (let c = Math.floor(u); c <= u + 1; c++) {
          const weight = (1 - Math.abs(u - c)) * (1 - Math.abs(v - r));
          const k = 120 + 3 * (5 * r + c);
          out[k] += weight;
          out[k + 1] += weight * (dx * dx - dy * dy) / (norm * norm);
          out[k + 2] += weight * 2 * dx * dy / (norm * norm);
        }
      }
      px = x;
      py = y;
    }
  }
  return out;
}
