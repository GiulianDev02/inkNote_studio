import { CAD_LAYERS } from './model.js';

// A component contains references to the original entities. Only a successful
// solve writes coordinates back. Rebuild on structural edits, once per drag.
export function partitionSketch(sketch) {
  const parent = new Map(), segments = new Map(), arcs = new Map(), constraints = new Map();
  const invalid = id => ({ groups: [], invalid: id ? [id] : [] });
  function root(id) {
    while (parent.get(id) !== id) {
      parent.set(id, parent.get(parent.get(id)));
      id = parent.get(id);
    }
    return id;
  }
  function join(a, b) {
    const x = root(a), y = root(b);
    if (x !== y) parent.set(y, x);
  }
  for (const p of sketch.points) {
    if (!p.id || parent.has(p.id) || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return invalid(p.id);
    parent.set(p.id, p.id);
  }
  for (const s of sketch.segments) {
    if (sketch.kind === 'inkcad' && !CAD_LAYERS.includes(s.layerId)) return invalid(s.id);
    if (!s.id || segments.has(s.id) || !parent.has(s.p1) || !parent.has(s.p2) || s.p1 === s.p2) return invalid(s.id);
    segments.set(s.id, s.p1);
    join(s.p1, s.p2);
  }
  for (const a of sketch.arcs) {
    if (segments.has(a.id) || (sketch.kind === 'inkcad' &&
        (!CAD_LAYERS.includes(a.layerId) || (a.cy != null && a.cy !== a.cx) ||
         (a.isFillet && (!segments.has(a.segA) || !segments.has(a.segB) || a.segA === a.segB))))) return invalid(a.id);
    if (!a.id || arcs.has(a.id) || !parent.has(a.cx) || !parent.has(a.p1) || !parent.has(a.p2) ||
        new Set([a.cx, a.p1, a.p2]).size !== 3 || !Number.isFinite(a.r) || a.r <= 0) return invalid(a.id);
    arcs.set(a.id, a.cx);
    join(a.cx, a.p1);
    join(a.cx, a.p2);
  }
  for (const c of sketch.constraints) {
    if (!c.id || constraints.has(c.id)) return invalid(c.id);
    let point, other;
    switch (c.type) {
      case 'fixed':
        if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) return invalid(c.id);
        point = c.p;
        break;
      case 'diagonal':
        if (c.p1 === c.p2 || !parent.has(c.p1) || !parent.has(c.p2) ||
            !(Number.isFinite(c.value) && c.value > 0)) return invalid(c.id);
        // Le letture in attesa e di solo controllo non collegano i componenti.
        if (c.pending || c.weight === -1) {
          constraints.set(c.id, null);
          continue;
        }
        point = c.p1; other = c.p2;
        break;
      case 'coincident':
        point = c.p1; other = c.p2;
        break;
      case 'horizontal': case 'vertical': case 'length':
        if (c.type === 'length' && !(Number.isFinite(c.value) && c.value > 0)) return invalid(c.id);
        point = segments.get(c.seg);
        break;
      case 'angle': case 'parallel': case 'perpendicular':
        if (c.segA === c.segB || (c.type === 'angle' &&
            (!Number.isFinite(c.value) || Math.abs(c.value) > Math.PI ||
             (c.sign != null && Math.abs(c.sign) !== 1)))) return invalid(c.id);
        point = segments.get(c.segA); other = segments.get(c.segB);
        break;
      case 'chordH': case 'chordV':
        point = arcs.get(c.arc);
        break;
      case 'chord': case 'sagitta': case 'radius':
        if (!Number.isFinite(c.value) || c.value <= 0) return invalid(c.id);
        point = arcs.get(c.arc);
        break;
      case 'tangent':
        if (c.side != null && Math.abs(c.side) !== 1) return invalid(c.id);
        point = arcs.get(c.arc); other = segments.get(c.seg);
        break;
      case 'pointOnLine':
        point = c.p; other = segments.get(c.seg);
        break;
      default: return invalid(c.id);
    }
    if (!parent.has(point)) return invalid(c.id);
    if (['diagonal', 'coincident', 'angle', 'parallel', 'perpendicular', 'tangent', 'pointOnLine'].includes(c.type)) {
      if (!parent.has(other)) return invalid(c.id);
      join(point, other);
    }
    constraints.set(c.id, point);
  }
  const groups = new Map();
  const group = id => groups.get(root(id));
  for (const p of sketch.points) {
    if (!group(p.id)) groups.set(root(p.id), {
      points: [], segments: [], arcs: [], constraints: [], anchorPointId: p.id
    });
    const g = group(p.id);
    g.points.push(p);
    if (sketch.anchorPointId === p.id) g.anchorPointId = p.id;
  }
  for (const s of sketch.segments) group(s.p1).segments.push(s);
  for (const a of sketch.arcs) group(a.cx).arcs.push(a);
  for (const c of sketch.constraints) {
    const point = constraints.get(c.id);
    if (point != null) group(point).constraints.push(c);
  }
  return { groups: [...groups.values()] };
}
