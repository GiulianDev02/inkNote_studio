import { cloneSketch, getPoint, segmentLength } from './model.js';
import { crossing, distance, ends, other, projection, refineTrial, vertices } from './refine.js';
import { squarePairs } from './straighten.js';
import { solveSketch } from './solver.js';

export const DEFAULT_REFINE = Object.freeze({
  join: 12, trim: 25, extend: 20, short: 10, angle: 3, square: 2,
  corners: true, merge: true, tees: true, overlap: true, align: true,
  right: true, scraps: false
});

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dot = (p, a, b) => ((a.x - p.x) * (b.x - p.x) + (a.y - p.y) * (b.y - p.y)) /
  (distance(a, p) * distance(b, p));
const rad = degrees => degrees * Math.PI / 180;

// Non riadattare quote o raggi in automatico. I comandi espliciti, invece,
// possono trasferire i riferimenti e verificare la nuova topologia col solver.
function index(s) {
  const points = new Map(s.points.map(p => [p.id, p]));
  const links = new Map(s.points.map(p => [p.id, []]));
  const lines = new Map(s.segments.map(e => [e.id, e]));
  const protectedIds = new Set();
  for (const e of [...s.segments, ...s.arcs]) {
    for (const id of ends(e)) {
      links.get(id).push(e);
      if (e.cx) protectedIds.add(id);
    }
  }
  for (const c of s.constraints) {
    for (const id of [c.p, c.p1, c.p2]) if (id) protectedIds.add(id);
    if (['horizontal', 'vertical'].includes(c.type)) continue;
    for (const id of [c.seg, c.segA, c.segB]) {
      if (lines.has(id)) for (const p of ends(lines.get(id))) protectedIds.add(p);
    }
  }
  return { points, links, protectedIds };
}

function candidates(s, opt, inside) {
  const { points, links, protectedIds } = index(s);
  const px = opt.mmPerPagePx;
  const items = [], reserved = new Set();
  const point = id => points.get(id);
  const free = id => links.get(id).length === 1;
  function add(type, a, b, where, ids, extra = {}) {
    if (!inside(where) || !ids.every(id => inside(point(id)))) return false;
    const key = [type, a, b].join(':');
    items.push({ type, a, b, point: where, key, ids, blocked: ids.some(id => protectedIds.has(id)), ...extra });
    return true;
  }
  // Preferire l'intersezione al punto medio: è la distanza di ciascuna
  // punta dall'incrocio a decidere se il prolungamento o il taglio è plausibile.
  for (const [k, a] of s.segments.entries()) {
    const p = point(a.p1), q = point(a.p2), len = distance(p, q);
    for (const b of s.segments.slice(k + 1)) {
      if (a.layerId !== b.layerId) continue;
      if (ends(b).some(id => ends(a).includes(id))) continue;
      const r = point(b.p1), u = point(b.p2);
      const along = v => ((v.x - p.x) * (q.x - p.x) + (v.y - p.y) * (q.y - p.y)) / len;
      const offset = v => Math.abs((v.x - p.x) * (q.y - p.y) - (v.y - p.y) * (q.x - p.x)) / len;
      const left = Math.min(along(r), along(u)), right = Math.max(along(r), along(u));
      if (opt.overlap && Math.max(offset(r), offset(u)) < px &&
          Math.min(right, len) - Math.max(left, 0) > 0.1 * px) {
        const sorted = [p, q, r, u].sort((x, y) => along(x) - along(y));
        add('overlap', a.id, b.id, mid(sorted[1], sorted[2]), sorted.map(v => v.id),
          { i: sorted[0].id, j: sorted[3].id });
        continue;
      }
      if (!opt.corners) continue;
      const hit = crossing(s, a, b);
      if (!hit) continue;
      const i = hit.t < 0.5 ? p : q, j = hit.v < 0.5 ? r : u;
      if (!free(i.id) || !free(j.id)) continue;
      const limit = t => t < 0 || t > 1 ? opt.extend : opt.trim;
      const d = distance(hit, i), e = distance(hit, j);
      if (d > limit(hit.t) || e > limit(hit.v) || d > len * 0.45 || e > distance(r, u) * 0.45) continue;
      if (Math.abs(dot(hit, i === p ? q : p, j === r ? u : r)) > 0.98) continue;
      if (d + e < 1e-6) continue;
      if (add('corner', a.id, b.id, hit, [i.id, j.id], { score: d + e })) {
        reserved.add(i.id);
        reserved.add(j.id);
      }
    }
  }
  const visible = vertices(s);
  const positions = new Map(visible.map((p, i) => [p.id, i]));
  for (const [k, p] of visible.entries()) {
    const branch = links.get(p.id);
    if (opt.align && branch.length === 2 && branch[0].layerId === branch[1].layerId && !branch.some(e => e.cx)) {
      const [a, b] = branch.map(e => point(other(e, p.id)));
      if (dot(p, a, b) <= -Math.cos(rad(opt.angle)) + 1e-10)
        add('remove', p.id, null, p, [p.id]);
    }
    if (!free(p.id) || reserved.has(p.id)) continue;
    const edge = branch[0], far = point(other(edge, p.id));
    if (opt.merge) for (const q of visible) {
      if (!links.get(q.id).some(e => e.layerId === edge.layerId)) continue;
      if (q === p || reserved.has(q.id) || q === far || (free(q.id) && positions.get(q.id) <= k)) continue;
      const d = distance(p, q);
      if (d > opt.join) continue;
      // Non saldare pareti parallele vicine né chiudere varchi collineari.
      if (d > px && !edge.cx && free(q.id)) {
        const end = point(other(links.get(q.id)[0], q.id));
        const cos = ((far.x - p.x) * (end.x - q.x) + (far.y - p.y) * (end.y - q.y)) /
          (distance(p, far) * distance(q, end));
        if (Math.abs(cos) > 0.985 && (cos > 0 || d > 3 * px)) continue;
      }
      add('join', p.id, q.id, mid(p, q), [p.id, q.id], { score: d });
    }
    if (opt.tees && !edge.cx) for (const host of s.segments) {
      if (host === edge || host.layerId !== edge.layerId || ends(host).includes(far.id)) continue;
      if (s.constraints.some(c => c.type === 'pointOnLine' && c.seg === host.id && c.p === p.id)) continue;
      const h = crossing(s, edge, host);
      if (!h || h.v <= 0 || h.v >= 1 || Math.min(h.v, 1 - h.v) * segmentLength(s, host) <= opt.join) continue;
      const d = distance(p, h);
      if (d > opt.join || d > distance(p, far) * 0.45 || projection(s, host, far).dist < 2 * px) continue;
      add('tee', p.id, host.id, h, [p.id], { score: d });
    }
    if (opt.scraps && !edge.cx && !free(far.id) && distance(p, far) <= opt.short)
      add('erase', edge.id, null, mid(p, far), [p.id, far.id]);
  }
  const order = ['overlap', 'corner', 'join', 'tee', 'erase', 'remove'];
  return items.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || (a.score || 0) - (b.score || 0));
}

function rectify(s, opt, inside, excluded, list) {
  const { points, links, protectedIds } = index(s);
  for (const c of s.constraints) {
    if (c.type === 'horizontal' || c.type === 'vertical') {
      const edge = s.segments.find(e => e.id === c.seg);
      for (const id of ends(edge)) protectedIds.add(id);
    }
  }
  const pairs = [];
  for (const [id, edges] of links) {
    if (edges.length !== 2 || edges[0].layerId !== edges[1].layerId || edges.some(e => e.cx)) continue;
    const p = points.get(id), [a, b] = edges.map(e => points.get(other(e, id)));
    const cos = Math.abs(dot(p, a, b));
    if (cos > Math.sin(rad(opt.square)) || ![p, a, b].every(inside)) continue;
    const key = 'square:' + id;
    const blocked = [p, a, b].some(v => protectedIds.has(v.id));
    if (cos >= 1e-7) list.push({ type: 'square', point: { ...p }, key, blocked });
    if (!blocked && !excluded.has(key)) pairs.push({ p, a, b });
  }
  if (list.some(op => op.type === 'square' && !op.blocked && !excluded.has(op.key))) squarePairs(pairs);
}

export function refinePreview(sketch, settings = {}, excluded = new Set(), inside = () => true) {
  const opt = { ...DEFAULT_REFINE, mmPerPagePx: 1, ...settings };
  for (const key of ['join', 'trim', 'extend', 'short']) opt[key] *= opt.mmPerPagePx;
  // Il solver conserva la pagina intera. Escludere anche i nodi condivisi
  // con pareti nascoste: non devono spostarsi correggendo il disegno visibile.
  if (sketch.layers) {
    const hidden = new Set(sketch.layers.filter(l => !l.visible).map(l => l.id));
    const excludedIds = new Set([...sketch.segments, ...sketch.arcs]
      .filter(e => hidden.has(e.layerId)).flatMap(ends));
    const inArea = inside;
    inside = p => !excludedIds.has(p.id) && inArea(p);
  }
  let draft = cloneSketch(sketch);
  const list = [], seen = new Set(), reserved = new Set();
  // Operazioni disgiunte per passata. Ricalcola sulle nuove adiacenze fino
  // a stabilità; le esclusioni riservano le punte anche contro azioni alternative.
  for (;;) {
    const touched = new Set();
    for (const op of candidates(draft, opt, inside)) {
      if (seen.has(op.key) || op.ids.some(id => reserved.has(id) || touched.has(id))) continue;
      const edgeIds = [op.a, op.b].filter(Boolean);
      if (edgeIds.some(id => touched.has(id))) continue;
      seen.add(op.key);
      list.push(op);
      if (!op.blocked && !excluded.has(op.key)) {
        const trial = refineTrial(draft, op);
        if (!trial || trial.points.some(p => {
          const prev = getPoint(draft, p.id);
          return prev && !op.ids.includes(p.id) && distance(prev, p) > 1e-5;
        })) op.blocked = true;
        else {
          draft = trial;
          for (const id of [...op.ids, ...edgeIds]) touched.add(id);
          continue;
        }
      }
      for (const id of op.ids) reserved.add(id);
    }
    if (!touched.size) break;
  }
  if (opt.right) rectify(draft, opt, inside, excluded, list);
  const valid = solveSketch(draft, { dryRun: true }).converged;
  const count = list.filter(op => !op.blocked && !excluded.has(op.key)).length;
  return { draft: valid ? draft : null, list, count: valid ? count : 0 };
}
