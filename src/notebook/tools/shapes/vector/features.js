// Device-independent path descriptor. No time, pressure or pen tilt required.
// 24 samples of x,y,dx,dy,pen-down and 5x5 cells of undirected tangent votes.
export const INPUTS = 24 * 5 + 75;

export function describe(paths, out = new Float32Array(INPUTS)) {
  if (!paths?.length || paths.length > 3) return null;
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity, length = 0;
  const lengths = [];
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
    lengths.push(dist);
  }
  const span = Math.max(right - left, bottom - top);
  if (!(span > 0) || !Number.isFinite(length) || length > span * 9) return null;
  out.fill(0);
  let offset = 0, remaining = 24;
  for (let s = 0; s < paths.length; s++) {
    const points = paths[s], dist = lengths[s];
    const count = s === paths.length - 1 ? remaining :
      2 + Math.floor((24 - paths.length * 2) * dist / length);
    remaining -= count;
    let j = 0, end = 0, step = 0, px = 0, py = 0;
    for (let i = 0; i < count; i++) {
      const target = dist * i / (count - 1);
      while (end < target && j + 1 < points.length) {
        j++;
        step = Math.hypot(points[j].x - points[j - 1].x, points[j].y - points[j - 1].y);
        end += step;
      }
      const a = points[j], b = points[Math.max(0, j - 1)];
      const t = step ? Math.max(0, (end - target) / step) : 0;
      const x = (2 * (a.x + t * (b.x - a.x)) - left - right) / span;
      const y = (2 * (a.y + t * (b.y - a.y)) - top - bottom) / span;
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
