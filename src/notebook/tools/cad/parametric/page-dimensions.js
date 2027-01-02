import { angleEndpoints, getPoint, getSegment, samePair, segmentAngle } from './model.js';
import { angleSuffix, fromRadians } from '../cad-angle.js';

export function pairTarget(doc, a, b, type = 'angle') {
  if (!a || !b || a.id === b.id || a.layerId !== b.layerId) return null;
  const pair = { type, segA: a.id, segB: b.id };
  const existing = doc.constraints.find(c => c.type === type && samePair(c, pair));
  return existing ?? (type === 'angle' ? { ...pair, value: segmentAngle(doc, a, b) } : pair);
}

export function constraintAction(doc, tool, hit, first) {
  if (tool === 'pin') return hit.vertex && { type: 'pin', id: hit.vertex.id };
  const seg = hit.line?.seg;
  if (!seg) return null;
  if (tool === 'horizontal' || tool === 'vertical') return { type: 'axis', id: seg.id, direction: tool };
  if (!first) return { selected: seg.id };
  const pair = pairTarget(doc, getSegment(doc, first), seg, tool);
  return pair?.id ? { type: 'remove', id: pair.id } : pair;
}

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const norm = t => Math.atan2(Math.sin(t), Math.cos(t));

export function angleGeometry(doc, pair, space) {
  const a = getSegment(doc, pair.segA), b = getSegment(doc, pair.segB);
  const [i, j, k, l] = angleEndpoints(a, b);
  const [v, p, w, q] = [i, j, k, l].map(id => space.modelToPage(getPoint(doc, id)));
  if (i !== k) return { label: mid(mid(v, p), mid(w, q)) };
  const start = Math.atan2(p.y - v.y, p.x - v.x);
  const sweep = norm(Math.atan2(q.y - v.y, q.x - v.x) - start);
  const radius = Math.min(42, Math.hypot(p.x - v.x, p.y - v.y) * 0.4,
    Math.hypot(q.x - v.x, q.y - v.y) * 0.4);
  const at = (t, r) => ({ x: v.x + r * Math.cos(t), y: v.y + r * Math.sin(t) });
  const from = at(start, radius), to = at(start + sweep, radius);
  const bisector = start + sweep / 2;
  return { v, bisector, sweep, label: at(bisector, radius + 16),
    d: `M ${from.x} ${from.y} A ${radius} ${radius} 0 0 ${sweep > 0 ? 1 : 0} ${to.x} ${to.y}` };
}

export function angleText(value, unit) {
  return Number(fromRadians(value, unit).toFixed(4)).toLocaleString('it-IT', {
    maximumFractionDigits: 4, useGrouping: false
  }) + angleSuffix(unit);
}

// Un incrocio a più rami non identifica da solo una coppia. Non scegliere
// arbitrariamente fra settori sovrapposti: chiedere i due lati.
export function angleAt(doc, lines, space, pt, radius, vertex = null) {
  const branches = new Map();
  for (const { seg, a, b } of lines) for (const [id, pos] of [[seg.p1, a], [seg.p2, b]]) {
    if (vertex ? vertex !== id : Math.hypot(pt.x - pos.x, pt.y - pos.y) > radius) continue;
    if (!branches.has(id)) branches.set(id, []);
    branches.get(id).push(seg);
  }
  let match = null;
  for (const edges of branches.values()) {
    if (vertex && edges.length !== 2) return null;
    for (let i = 0; i < edges.length; i++) for (const b of edges.slice(i + 1)) {
      const pair = pairTarget(doc, edges[i], b);
      if (!pair) continue;
      if (vertex) return pair;
      const { v, sweep, bisector } = angleGeometry(doc, pair, space);
      const dx = pt.x - v.x, dy = pt.y - v.y;
      if (Math.hypot(dx, dy) > radius ||
          Math.abs(norm(Math.atan2(dy, dx) - bisector)) > Math.abs(sweep) / 2) continue;
      if (match) return null;
      match = pair;
    }
  }
  return match;
}

export function pageWritingScene(lines, withLabels) {
  const strokes = lines.map(({ seg, a, b }) => ({ seg, isShape: true, points: [a, b] }));
  return { lines: strokes, layouts: withLabels ? lines.map(({ label }, i) => ({
    stroke: strokes[i], geom: { labelX: label.x, labelY: label.y }
  })) : [] };
}
