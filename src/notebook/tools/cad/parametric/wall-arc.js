import { addArc, addConstraint, addPoint, addSegment, checkLayer, DEFAULT_LAYER, getArc, getPoint, getSegment, removeConstraint } from './model.js';

// Coordinate SVG: la normale positiva punta in basso per una corda da sinistra a destra.
function frame(a, b) {
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  return { chord, nx: (a.y - b.y) / chord, ny: (b.x - a.x) / chord,
    mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
}

export function signedHeight(a, b, p) {
  const { mid, nx, ny } = frame(a, b);
  return (p.x - mid.x) * nx + (p.y - mid.y) * ny;
}

export function circularWall(a, b, height) {
  const { mid, nx, ny, chord } = frame(a, b);
  const sagitta = Math.abs(height);
  if (!(chord > 1e-6 && sagitta > 0 && Number.isFinite(sagitta))) return null;
  const radius = sagitta / 2 + chord * chord / (8 * sagitta);
  if (!Number.isFinite(radius)) return null;
  const angle = 4 * Math.atan2(2 * sagitta, chord);
  const offset = height - Math.sign(height) * radius;
  return { a, b, mid, chord, sagitta, radius, angle, length: angle * radius, height,
    center: { x: mid.x + nx * offset, y: mid.y + ny * offset },
    handle: { x: mid.x + nx * height, y: mid.y + ny * height } };
}

export function wallGeometry(sketch, arc) {
  const a = getPoint(sketch, arc.p1), b = getPoint(sketch, arc.p2);
  const d = signedHeight(a, b, getPoint(sketch, arc.cx));
  const sign = arc.ccw ? -1 : 1;
  // Evita la sottrazione fra numeri quasi uguali sugli archi molto piatti.
  const f = d * sign < 0 ? ((a.x - b.x) ** 2 + (a.y - b.y) ** 2) / (4 * (arc.r + Math.abs(d)))
    : arc.r + Math.abs(d);
  return circularWall(a, b, sign * f);
}

export function wallPath({ a, b, radius, angle, height }) {
  return `M ${a.x} ${a.y} A ${radius} ${radius} 0 ${angle > Math.PI ? 1 : 0} ${height < 0 ? 1 : 0} ${b.x} ${b.y}`;
}

export function wallDistance(wall, p) {
  const { a, b, height, center, radius } = wall;
  if (signedHeight(a, b, p) * height < 0)
    return Math.min(Math.hypot(p.x - a.x, p.y - a.y), Math.hypot(p.x - b.x, p.y - b.y));
  return Math.abs(Math.hypot(p.x - center.x, p.y - center.y) - radius);
}

export function addWall(sketch, p1, p2, height, layerId = DEFAULT_LAYER) {
  checkLayer(layerId);
  const g = circularWall(getPoint(sketch, p1), getPoint(sketch, p2), height);
  if (!g) return false;
  const center = addPoint(sketch, g.center.x, g.center.y);
  return addArc(sketch, { p1, p2, cx: center.id, cy: center.id, r: g.radius, ccw: height < 0, layerId });
}

function reshape(sketch, arc, height) {
  const g = circularWall(getPoint(sketch, arc.p1), getPoint(sketch, arc.p2), height);
  if (!g) return false;
  Object.assign(getPoint(sketch, arc.cx), g.center);
  arc.r = g.radius;
  arc.ccw = height < 0;
  return true;
}

export function bendWall(sketch, id, height) {
  const arc = getArc(sketch, id);
  if (!arc || arc.isFillet || sketch.constraints.some(c => c.arc === id &&
      ['sagitta', 'radius', 'tangent'].includes(c.type))) return false;
  return reshape(sketch, arc, height);
}

// Conserva le misure e gli allineamenti della corda. Non reinterpretare
// vincoli su rette di appoggio, raccordi o giunzioni a T come vincoli sull'arco.
const chordTypes = { length: 'chord', horizontal: 'chordH', vertical: 'chordV' };
export function convertWall(sketch, id) {
  const seg = getSegment(sketch, id);
  if (seg) {
    const linked = sketch.constraints.filter(c => [c.seg, c.segA, c.segB].includes(id));
    if (linked.some(c => !chordTypes[c.type]) || sketch.arcs.some(a => a.segA === id || a.segB === id)) return false;
    const { chord } = frame(getPoint(sketch, seg.p1), getPoint(sketch, seg.p2));
    const arc = addWall(sketch, seg.p1, seg.p2, -chord / 6, seg.layerId);
    if (!arc) return false;
    sketch.segments.splice(sketch.segments.indexOf(seg), 1);
    arc.id = seg.id;
    if (seg.metadata) arc.metadata = seg.metadata;
    for (const c of linked) {
      c.type = chordTypes[c.type];
      c.arc = arc.id;
      delete c.seg;
    }
    return true;
  }
  const arc = getArc(sketch, id);
  if (!arc || arc.isFillet) return false;
  const linked = sketch.constraints.filter(c => c.arc === id);
  if (linked.some(c => !Object.values(chordTypes).includes(c.type))) return false;
  // Non eliminare un centro usato anche da altre entità o misure.
  if (sketch.constraints.some(c => [c.p, c.p1, c.p2].includes(arc.cx)) ||
      sketch.segments.some(s => s.p1 === arc.cx || s.p2 === arc.cx) ||
      sketch.arcs.some(a => a !== arc && [a.p1, a.p2, a.cx].includes(arc.cx))) return false;
  sketch.arcs.splice(sketch.arcs.indexOf(arc), 1);
  const line = addSegment(sketch, arc.p1, arc.p2, arc.id, arc.layerId);
  if (arc.metadata) line.metadata = arc.metadata;
  for (const c of linked) {
    c.type = Object.keys(chordTypes).find(type => chordTypes[type] === c.type);
    c.seg = line.id;
    delete c.arc;
  }
  sketch.points = sketch.points.filter(p => p.id !== arc.cx);
  if (sketch.anchorPointId === arc.cx) sketch.anchorPointId = arc.p1;
  return true;
}

export function toggleTangent(sketch, arcId, segId) {
  const arc = getArc(sketch, arcId), seg = getSegment(sketch, segId);
  if (!arc || arc.isFillet || !seg || ![seg.p1, seg.p2].some(id => id === arc.p1 || id === arc.p2)) return false;
  const old = sketch.constraints.find(c => c.type === 'tangent' && c.seg === segId && c.arc === arcId);
  if (old) return removeConstraint(sketch, old.id);
  return addConstraint(sketch, { type: 'tangent', arc: arcId, seg: segId });
}

// Inizializza la soluzione esatta prima di risolvere i vincoli adiacenti.
// Due quote indipendenti determinano la terza, che resta di sola lettura.
export function measureWall(draft, id, type, value) {
  const arc = getArc(draft, id);
  if (!arc || arc.isFillet || !(value > 0 && Number.isFinite(value)) ||
      !['chord', 'sagitta', 'radius'].includes(type)) return false;
  const g = wallGeometry(draft, arc);
  const locks = draft.constraints.filter(c => c.arc === id && ['chord', 'sagitta', 'radius'].includes(c.type));
  const old = locks.find(c => c.type === type);
  if (!old && locks.length >= 2) return false;
  const values = Object.fromEntries(locks.map(c => [c.type, c.value]));
  values[type] = value;
  const { radius } = values;
  let chord = values.chord ?? g.chord, f = values.sagitta ?? g.sagitta;
  if (radius) {
    if (values.sagitta) {
      if (f >= 2 * radius) return false;
      chord = 2 * Math.sqrt(f * (2 * radius - f));
    } else {
      if (chord > 2 * radius + 1e-7) return false;
      const d = Math.sqrt(Math.max(0, radius * radius - chord * chord / 4));
      f = g.angle > Math.PI ? radius + d : chord * chord / (4 * (radius + d));
    }
  } else if (!values.sagitta) f *= chord / g.chord;
  if (Math.abs(chord - g.chord) > 1e-8) {
    const pinned = draft.constraints.some(c => c.type === 'fixed' && c.p === arc.p2);
    const [a, b] = pinned ? [g.b, g.a] : [g.a, g.b];
    b.x = a.x + (b.x - a.x) * chord / g.chord;
    b.y = a.y + (b.y - a.y) * chord / g.chord;
  }
  if (!reshape(draft, arc, Math.sign(g.height) * f)) return false;
  if (old) {
    old.value = value;
    delete old.observed;
    delete old.weight;
  }
  else addConstraint(draft, { type, arc: id, value });
  return true;
}
