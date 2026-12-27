import { CAD_STANDARD_SCALES } from './cad-scale.js';
import { CAD_MIN_LENGTH_PX, normalizeCadDimOffset } from './cad-dimensioning.js';
import { buildStraightLinePoints } from '../shapes/line-snap.js';

const scales = [...CAD_STANDARD_SCALES, 1000, 2000, 5000, 10000, 20000, 50000, 100000];

// No point allocation proportional to an untrusted handwritten length.
export function segmentAtLength(line, length) {
  const a = line.points[0], b = line.points.at(-1);
  const k = length / Math.hypot(b.x - a.x, b.y - a.y);
  return [a, { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }];
}

export function fitsSheet(points, width, height, margin) {
  return points.every(p => p.x >= margin && p.x <= width - margin &&
    p.y >= margin && p.y <= height - margin);
}

// The very same point arrays feed the preview and the atomic commit.
// Older notebooks have isShape but no explicit CAD classification.
export function planCadScale({ strokes, width, height, from, to, target, segment, digits = [] }) {
  const items = [];
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity, margin = 8;
  for (const stroke of strokes) {
    if (digits.includes(stroke) || stroke.tool === 'highlighter') continue;
    if (stroke !== target && !stroke.cadDimOffset && !(stroke.cadGeometry ?? stroke.isShape)) continue;
    const points = stroke === target ? segment : stroke.points;
    if (!points?.length) continue;
    margin = Math.max(margin, (stroke.size || 1) / 2 + 2);
    for (const p of points) {
      left = Math.min(left, p.x);
      top = Math.min(top, p.y);
      right = Math.max(right, p.x);
      bottom = Math.max(bottom, p.y);
    }
    items.push({ stroke, points, original: stroke.points });
  }
  if (!items.length) return to ? { to, items, width, height } : null;
  const fits = n => (right - left) * from / n <= width - margin * 2 &&
    (bottom - top) * from / n <= height - margin * 2;
  const next = to ?? scales.find(n => n > from && fits(n));
  if (!next || !fits(next)) return null;
  const k = from / next;
  const anchor = segment?.[0] ?? { x: (left + right) / 2, y: (top + bottom) / 2 };
  const shift = (origin, min, max, limit) =>
    Math.max(margin - min * k, Math.min(origin * (1 - k), limit - margin - max * k));
  const dx = shift(anchor.x, left, right, width), dy = shift(anchor.y, top, bottom, height);
  for (const item of items) {
    const { stroke } = item;
    const pts = item.points.map(p => ({ ...p, x: p.x * k + dx, y: p.y * k + dy }));
    if (stroke === target || stroke.cadDimOffset) {
      if (Math.hypot(pts[0].x - pts.at(-1).x, pts[0].y - pts.at(-1).y) < CAD_MIN_LENGTH_PX) return null;
    }
    item.points = stroke === target ? buildStraightLinePoints(pts[0], pts[1]) : pts;
    if (stroke.cadDimOffset) item.offset = normalizeCadDimOffset(stroke.cadDimOffset * k);
  }
  return { to: next, items, width, height };
}
