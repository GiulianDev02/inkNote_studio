import { addConstraint, addPoint, addSegment, cloneSketch, distancePointToSegment, getArc,
  getPoint, getSegment, mergePoints, removeConstraint, segmentLength } from './model.js';
import { trySketchEdit } from './solver.js';
import { wallDistance, wallGeometry } from './wall-arc.js';

export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const ends = edge => [edge.p1, edge.p2];
export const incident = (s, id) => [...s.segments, ...s.arcs].filter(e => ends(e).includes(id));
export const other = (e, id) => e.p1 === id ? e.p2 : e.p1;
export const vertices = s => {
  const ids = new Set([...s.segments, ...s.arcs].flatMap(ends));
  return s.points.filter(p => !p.virtual && ids.has(p.id));
};
const axis = c => ['horizontal', 'vertical'].includes(c.type);
const refersTo = (c, id) => [c.seg, c.segA, c.segB, c.arc].includes(id);
export const mentions = (c, id) => [c.p, c.p1, c.p2].includes(id);
export const linked = (s, e) => s.constraints.filter(c => refersTo(c, e.id));
const filletSide = (s, e) => s.arcs.some(a => a.segA === e.id || a.segB === e.id);
const onLine = (s, id, seg) => s.constraints.find(c => c.type === 'pointOnLine' && c.p === id && c.seg === seg);

export function nearestVertex(s, pt, exclude, radius = 18) {
  let best = null;
  for (const p of vertices(s)) {
    const d = distance(p, pt);
    if (p.id !== exclude && d <= radius) { radius = d; best = p; }
  }
  return best;
}

export function projection(s, line, p) {
  const a = getPoint(s, line.p1), b = getPoint(s, line.p2);
  const { dist, t } = distancePointToSegment(p.x, p.y, a, b);
  return { dist, t, x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

export function nearestEdge(s, pt, arcs = false, filter = () => true, radius = 16) {
  let best = null;
  for (const e of arcs ? [...s.segments, ...s.arcs] : s.segments) {
    if (!filter(e)) continue;
    const d = e.cx ? wallDistance(wallGeometry(s, e), pt) : projection(s, e, pt).dist;
    if (d < radius) { radius = d; best = e; }
  }
  return best;
}

export function crossing(s, a, b) {
  const [p, q, r, u] = [...ends(a), ...ends(b)].map(id => getPoint(s, id));
  const dx = q.x - p.x, dy = q.y - p.y, ex = u.x - r.x, ey = u.y - r.y;
  const det = dx * ey - dy * ex;
  if (Math.abs(det) <= 1e-8 * distance(p, q) * distance(r, u)) return null;
  const t = ((r.x - p.x) * ey - (r.y - p.y) * ex) / det;
  const v = ((r.x - p.x) * dy - (r.y - p.y) * dx) / det;
  return { x: p.x + t * dx, y: p.y + t * dy, t, v };
}

function prune(s, ids) {
  for (const id of ids) {
    if (incident(s, id).length || s.arcs.some(a => a.cx === id)) continue;
    // Un'estremità con una lettura, anche solo di controllo, non è uno scarto.
    const refs = s.constraints.filter(c => mentions(c, id));
    if (refs.some(c => c.type !== 'pointOnLine')) return false;
    for (const c of refs) removeConstraint(s, c.id);
    s.points = s.points.filter(p => p.id !== id);
    if (s.anchorPointId === id) s.anchorPointId = s.points[0]?.id ?? null;
  }
  return true;
}

function join(s, from, to) {
  if (!from || !to || from === to || incident(s, from).some(e => ends(e).includes(to))) return false;
  if (s.constraints.some(c => c.type === 'diagonal' && mentions(c, from) && mentions(c, to))) return false;
  const neighbors = new Set(s.segments.filter(e => ends(e).includes(from)).map(e => other(e, from)));
  if (s.segments.some(e => ends(e).includes(to) && neighbors.has(other(e, to)))) return false;
  if (!mergePoints(s, to, from)) return false;
  // Se una T diventa uno spigolo il vincolo sulla propria retta è tautologico.
  s.constraints = s.constraints.filter(c => c.type !== 'pointOnLine' || c.p !== to ||
    !ends(getSegment(s, c.seg)).includes(to));
  return true;
}

function attach(s, id, line, point) {
  if (!line || ends(line).includes(id) || onLine(s, id, line.id)) return false;
  const p = getPoint(s, id);
  if (!p) return false;
  const hit = projection(s, line, point || p);
  if (hit.t <= 0 || hit.t >= 1) return false;
  p.x = hit.x;
  p.y = hit.y;
  addConstraint(s, { type: 'pointOnLine', p: id, seg: line.id });
  return true;
}

// Filtra solo la ricerca del bersaglio: il solver mantiene l'intero documento.
export function refinementTargets(s, id, isLine = false) {
  if (!s.layers) return s;
  const layers = new Set(s.layers.filter(l => l.visible).map(l => l.id));
  if (id) {
    const source = isLine ? [getSegment(s, id)] : incident(s, id);
    const allowed = new Set(source.map(e => e?.layerId));
    for (const layer of layers) if (!allowed.has(layer)) layers.delete(layer);
  }
  const visible = e => layers.has(e.layerId);
  return { ...s, segments: s.segments.filter(visible), arcs: s.arcs.filter(visible) };
}

export function snapTarget(sketch, id, target, tolerance = 12) {
  const s = refinementTargets(sketch, id);
  const p = nearestVertex(s, target, id, tolerance);
  if (p) return { type: 'join', a: id, b: p.id, point: { x: p.x, y: p.y } };
  let best = null;
  for (const line of s.segments) {
    if (ends(line).includes(id) || onLine(s, id, line.id)) continue;
    const hit = projection(s, line, target);
    if (hit.t > 0 && hit.t < 1 && hit.dist < tolerance) {
      tolerance = hit.dist;
      best = { type: 'tee', a: id, b: line.id, point: hit };
    }
  }
  return best;
}

function separate(s, id, edge) {
  if (!edge || edge.isFillet) return false;
  const branches = incident(s, id);
  const tee = onLine(s, id, edge.id);
  if (tee) return removeConstraint(s, tee.id);
  if (!branches.includes(edge)) return false;
  const links = s.constraints.filter(c => c.type === 'pointOnLine' && c.p === id);
  if (branches.length === 1) {
    if (!links.length) return false;
    for (const c of links) removeConstraint(s, c.id);
    return true;
  }
  if (linked(s, edge).some(c => c.type === 'tangent' || c.type === 'angle')) return false;
  const p = getPoint(s, id);
  edge[edge.p1 === id ? 'p1' : 'p2'] = addPoint(s, p.x, p.y).id;
  return true;
}

function corner(s, a, b) {
  if (!a || !b || ends(a).some(id => ends(b).includes(id))) return false;
  const hit = crossing(s, a, b);
  if (!hit) return false;
  const i = hit.t < 0.5 ? a.p1 : a.p2, j = hit.v < 0.5 ? b.p1 : b.p2;
  for (const id of [i, j]) {
    const p = getPoint(s, id);
    if (distance(p, hit) > 1e-5 && (incident(s, id).length > 1 ||
        s.constraints.some(c => c.type === 'fixed' && c.p === id))) return false;
  }
  if (!join(s, i, j)) return false;
  Object.assign(getPoint(s, j), { x: hit.x, y: hit.y });
  return true;
}

function erase(s, edge) {
  if (!edge || edge.isFillet || filletSide(s, edge)) return false;
  const refs = linked(s, edge);
  if (refs.some(c => !axis(c))) return false;
  for (const c of refs) removeConstraint(s, c.id);
  if (edge.cx) s.arcs.splice(s.arcs.indexOf(edge), 1);
  else s.segments.splice(s.segments.indexOf(edge), 1);
  return prune(s, edge.cx ? [...ends(edge), edge.cx] : ends(edge));
}

// Rimuove due rette e conserva gli estremi esterni. Non cancellare quote
// parziali o una diramazione per ottenere una parete apparentemente pulita.
function combine(s, a, b, i, j) {
  if (!a || !b || a === b || a.layerId !== b.layerId || i === j || filletSide(s, a) || filletSide(s, b)) return false;
  const refs = [...linked(s, a), ...linked(s, b)];
  if (refs.some(c => !axis(c))) return false;
  const ids = [...new Set([...ends(a), ...ends(b)])].filter(id => id !== i && id !== j);
  if (ids.some(id => incident(s, id).some(e => e !== a && e !== b) ||
      s.constraints.some(c => mentions(c, id)))) return false;
  if (s.segments.some(e => e !== a && e !== b && ends(e).includes(i) && ends(e).includes(j))) return false;
  const p = getPoint(s, i), q = getPoint(s, j);
  const axes = new Set();
  for (const c of refs) {
    if (Math.abs(c.type === 'horizontal' ? p.y - q.y : p.x - q.x) > 1e-5) return false;
    if (axes.has(c.type)) removeConstraint(s, c.id);
    else { axes.add(c.type); c.seg = a.id; }
  }
  a.p1 = i;
  a.p2 = j;
  s.segments.splice(s.segments.indexOf(b), 1);
  return prune(s, ids);
}

function split(s, line, pt, margin = 2) {
  const refs = linked(s, line);
  if (filletSide(s, line) || refs.some(c => !axis(c) && c.type !== 'pointOnLine')) return false;
  const hit = projection(s, line, pt);
  if (segmentLength(s, line) * Math.min(hit.t, 1 - hit.t) < margin) return false;
  const links = refs.filter(c => c.type === 'pointOnLine').map(c =>
    ({ c, t: projection(s, line, getPoint(s, c.p)).t }));
  const existing = links.find(l => Math.abs(l.t - hit.t) * segmentLength(s, line) < margin);
  const id = existing?.c.p ?? addPoint(s, hit.x, hit.y).id;
  const next = addSegment(s, id, line.p2, undefined, line.layerId);
  if (line.metadata) next.metadata = structuredClone(line.metadata);
  line.p2 = id;
  for (const c of refs.filter(axis)) addConstraint(s, { type: c.type, seg: next.id });
  for (const l of links) {
    if (l === existing) removeConstraint(s, l.c.id);
    else if (l.t > (existing?.t ?? hit.t)) l.c.seg = next.id;
  }
  return true;
}

function trim(s, line, pt) {
  const refs = linked(s, line);
  if (filletSide(s, line) || refs.some(c => !axis(c) && c.type !== 'pointOnLine')) return false;
  const t = projection(s, line, pt).t;
  let left = null, right = null;
  for (const host of s.segments) {
    if (host === line || host.layerId !== line.layerId) continue;
    const h = crossing(s, line, host);
    if (!h || h.t <= 1e-6 || h.t >= 1 - 1e-6 || h.v < -1e-6 || h.v > 1 + 1e-6) continue;
    if (Math.abs(t - h.t) < 1e-6) return false;
    if (h.t < t && (!left || h.t > left.t)) left = { ...h, host };
    if (h.t > t && (!right || h.t < right.t)) right = { ...h, host };
  }
  if (!left && !right) return false;
  function cut(h) {
    if (h.v <= 1e-6) return h.host.p1;
    if (h.v >= 1 - 1e-6) return h.host.p2;
    const p = addPoint(s, h.x, h.y);
    addConstraint(s, { type: 'pointOnLine', p: p.id, seg: h.host.id });
    return p.id;
  }
  const [a, b] = ends(line);
  const parts = [];
  if (left) parts.push([a, cut(left)]);
  if (right) parts.push([cut(right), b]);
  const links = refs.filter(c => !axis(c)).map(c => ({ c, t: projection(s, line, getPoint(s, c.p)).t }));
  [line.p1, line.p2] = parts[0];
  const next = parts[1] && addSegment(s, ...parts[1], undefined, line.layerId);
  if (next && line.metadata) next.metadata = structuredClone(line.metadata);
  if (next) for (const c of refs.filter(axis)) addConstraint(s, { type: c.type, seg: next.id });
  for (const { c, t } of links) {
    if (parts.some(pair => pair.includes(c.p))) removeConstraint(s, c.id);
    else if (right && t > right.t) c.seg = (next || line).id;
    else if (!left || t >= left.t) return false;
  }
  return prune(s, [a, b]);
}

// Applicare sempre su una copia: anche un rifiuto a metà operazione è atomico.
export function refineEdit(s, op) {
  const { type, a, b, point } = op;
  const line = getSegment(s, a);
  switch (type) {
    case 'join': return join(s, a, b);
    case 'tee': return attach(s, a, getSegment(s, b), point);
    case 'separate': return separate(s, a, getSegment(s, b) || getArc(s, b));
    case 'corner': return corner(s, line, getSegment(s, b));
    case 'erase': return erase(s, line || getArc(s, a));
    case 'split': return !!line && split(s, line, point, op.splitMargin);
    case 'trim': return !!line && trim(s, line, point);
    case 'overlap': return combine(s, line, getSegment(s, b), op.i, op.j);
    case 'remove': {
      const pair = incident(s, a);
      return pair.length === 2 && !pair.some(e => e.cx) &&
        combine(s, ...pair, other(pair[0], a), other(pair[1], a));
    }
    default: return false;
  }
}

export function refineTrial(sketch, op) {
  const draft = cloneSketch(sketch);
  const result = trySketchEdit(draft, s => refineEdit(s, op));
  return result.converged ? draft : null;
}

// Un riferimento può cambiare anche se i due vertici hanno le stesse
// coordinate. Avvisa anche per diagonali in attesa o di solo controllo.
export function touchesMeasures(before, after) {
  function moved(id) {
    const p = getPoint(before, id), q = getPoint(after, id);
    return !q || distance(p, q) > 1e-5;
  }
  for (const c of before.constraints) {
    if (axis(c) || c.type === 'pointOnLine' || c.type === 'coincident') continue;
    if ([c.p, c.p1, c.p2].some(id => id && moved(id))) return true;
    for (const id of [c.seg, c.segA, c.segB, c.arc]) {
      if (!id) continue;
      const a = getSegment(before, id) || getArc(before, id);
      const b = getSegment(after, id) || getArc(after, id);
      if (!b || a.p1 !== b.p1 || a.p2 !== b.p2 || ends(a).some(moved) || (a.cx && moved(a.cx))) return true;
    }
  }
  return false;
}
