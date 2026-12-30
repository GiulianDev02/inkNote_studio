/**
 * Modello dati puro per lo schizzo CAD 2D parametrico (bozza isolata).
 * Nessuna dipendenza dall'editor, dai tratti o dalla persistenza dell'app.
 */

let _seq = 1;

export function nextParametricId(prefix = 'e') {
  return `${prefix}_${(_seq++).toString(36)}`;
}

function freshId(items, prefix) {
  let id;
  do { id = nextParametricId(prefix); } while (items.some(item => item.id === id));
  return id;
}

export function createSketch({ points = [], segments = [], arcs = [], constraints = [], anchorPointId = null } = {}) {
  return {
    version: 1,
    points: points.map(p => (p.virtual ? { id: p.id, x: p.x, y: p.y, virtual: true } : { id: p.id, x: p.x, y: p.y })),
    segments: segments.map(s => ({ id: s.id, p1: s.p1, p2: s.p2 })),
    arcs: arcs.map(a => ({ id: a.id, cx: a.cx, cy: a.cy, p1: a.p1, p2: a.p2, r: a.r, ccw: a.ccw !== false, isFillet: !!a.isFillet, segA: a.segA || null, segB: a.segB || null })),
    constraints: constraints.map(c => ({ ...c })),
    anchorPointId: anchorPointId || (points[0]?.id ?? null)
  };
}

export function cloneSketch(sketch) {
  return createSketch(sketch);
}

export function addPoint(sketch, x, y, id = freshId(sketch.points, 'p')) {
  const pt = { id, x, y };
  sketch.points.push(pt);
  if (!sketch.anchorPointId) sketch.anchorPointId = id;
  return pt;
}

export function addSegment(sketch, p1, p2, id = freshId(sketch.segments, 's')) {
  const seg = { id, p1, p2 };
  sketch.segments.push(seg);
  return seg;
}

export function addArc(sketch, { cx, cy, p1, p2, r, ccw = true, isFillet = false, segA = null, segB = null }, id = freshId(sketch.arcs, 'a')) {
  const arc = { id, cx, cy, p1, p2, r, ccw, isFillet, segA, segB };
  sketch.arcs.push(arc);
  return arc;
}

export function addConstraint(sketch, constraint) {
  const c = { ...constraint, id: constraint.id || freshId(sketch.constraints, 'c') };
  sketch.constraints.push(c);
  return c;
}

export function removeConstraint(sketch, constraintId) {
  const idx = sketch.constraints.findIndex(c => c.id === constraintId);
  if (idx >= 0) sketch.constraints.splice(idx, 1);
  return idx >= 0;
}

export function getPoint(sketch, id) {
  return sketch.points.find(p => p.id === id) || null;
}

export function getSegment(sketch, id) {
  return sketch.segments.find(s => s.id === id) || null;
}

export function getArc(sketch, id) {
  return sketch.arcs.find(a => a.id === id) || null;
}

export function segmentLength(sketch, seg) {
  const a = getPoint(sketch, seg.p1);
  const b = getPoint(sketch, seg.p2);
  if (!a || !b) return 0;
  return Math.hypot(b.x - a.x, b.y - a.y);
}

// Use the two outgoing rays for a corner, regardless of drawing order.
// A disconnected pair keeps the directions of the segments.
export function angleEndpoints(a, b) {
  const first = a.p2 === b.p1 || a.p2 === b.p2;
  const second = b.p2 === a.p1 || b.p2 === a.p2;
  return [first ? a.p2 : a.p1, first ? a.p1 : a.p2,
    second ? b.p2 : b.p1, second ? b.p1 : b.p2];
}
export function segmentAngle(sketch, segA, segB) {
  const [a1, a2, b1, b2] = angleEndpoints(segA, segB).map(id => getPoint(sketch, id));
  if (!a1 || !a2 || !b1 || !b2) return 0;
  const uax = a2.x - a1.x, uay = a2.y - a1.y;
  const ubx = b2.x - b1.x, uby = b2.y - b1.y;
  const la = Math.hypot(uax, uay), lb = Math.hypot(ubx, uby);
  if (la < 1e-9 || lb < 1e-9) return 0;
  const cos = Math.max(-1, Math.min(1, (uax * ubx + uay * uby) / (la * lb)));
  return Math.acos(cos);
}

/**
 * Trova i segmenti collegati a un punto e rileva eventuali vertici condivisi.
 */
export function findSegmentsAtPoint(sketch, pointId) {
  return sketch.segments.filter(s => s.p1 === pointId || s.p2 === pointId);
}

/**
 * Cerca un punto vicino entro `radius` unità.
 */
export function findNearestPoint(sketch, x, y, radius = 16, excludeId = null) {
  let best = null;
  let bestD = radius;
  for (const p of sketch.points) {
    if (p.id === excludeId || sketch.arcs.some(a => !a.isFillet && a.cx === p.id)) continue;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d <= bestD) {
      best = p;
      bestD = d;
    }
  }
  return best;
}

/**
 * Calcola la distanza punto-segmento e la proiezione normalizzata.
 */
export function distancePointToSegment(x, y, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return { dist: Math.hypot(x - a.x, y - a.y), t: 0 };
  const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / lenSq));
  return { dist: Math.hypot(x - (a.x + dx * t), y - (a.y + dy * t)), t };
}

/**
 * Unisce due punti in uno solo (usato per la coincidenza esplicita o snap).
 */
export function mergePoints(sketch, keepId, dropId) {
  if (!keepId || !dropId || keepId === dropId) return false;
  if (!getPoint(sketch, keepId) || !getPoint(sketch, dropId)) return false;
  for (const s of sketch.segments) {
    if (s.p1 === dropId) s.p1 = keepId;
    if (s.p2 === dropId) s.p2 = keepId;
  }
  for (const a of sketch.arcs) {
    if (a.cx === dropId) a.cx = keepId;
    if (a.p1 === dropId) a.p1 = keepId;
    if (a.p2 === dropId) a.p2 = keepId;
  }
  for (const c of sketch.constraints) {
    for (const k of ['p', 'p1', 'p2']) {
      if (c[k] === dropId) c[k] = keepId;
    }
  }
  sketch.points = sketch.points.filter(p => p.id !== dropId);
  sketch.constraints = sketch.constraints.filter(c => !(c.type === 'coincident' && c.p1 === c.p2));
  if (sketch.anchorPointId === dropId) sketch.anchorPointId = keepId;
  return true;
}

/**
 * Deduce un vincolo leggero automatico (solo H o V) per un nuovo segmento.
 * Restituisce `'horizontal'`, `'vertical'` o `null`.
 */
export function inferOrthogonalConstraint(a, b, tolDeg = 6) {
  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);
  const len = Math.hypot(dx, dy);
  if (len < 12) return null;
  const angleDeg = Math.atan2(dy, dx) * 180 / Math.PI;
  if (angleDeg <= tolDeg) return 'horizontal';
  if (90 - angleDeg <= tolDeg) return 'vertical';
  return null;
}

/**
 * Crea uno schizzo di esempio pronto per la demo: staffa ad L quotata con vincoli.
 */
export function createSampleBracketSketch(originX = 180, originY = 400) {
  const s = createSketch();
  const p0 = addPoint(s, originX, originY, 'p0');
  const p1 = addPoint(s, originX + 260, originY, 'p1');
  const p2 = addPoint(s, originX + 260, originY - 90, 'p2');
  const p3 = addPoint(s, originX + 110, originY - 90, 'p3');
  const p4 = addPoint(s, originX + 110, originY - 220, 'p4');
  const p5 = addPoint(s, originX, originY - 220, 'p5');

  const s0 = addSegment(s, p0.id, p1.id, 's0');
  const s1 = addSegment(s, p1.id, p2.id, 's1');
  const s2 = addSegment(s, p2.id, p3.id, 's2');
  const s3 = addSegment(s, p3.id, p4.id, 's3');
  const s4 = addSegment(s, p4.id, p5.id, 's4');
  const s5 = addSegment(s, p5.id, p0.id, 's5');

  addConstraint(s, { type: 'fixed', p: p0.id, x: p0.x, y: p0.y, auto: true });
  addConstraint(s, { type: 'horizontal', seg: s0.id });
  addConstraint(s, { type: 'vertical', seg: s1.id });
  addConstraint(s, { type: 'horizontal', seg: s2.id });
  addConstraint(s, { type: 'vertical', seg: s3.id });
  addConstraint(s, { type: 'horizontal', seg: s4.id });
  addConstraint(s, { type: 'vertical', seg: s5.id });

  addConstraint(s, { type: 'length', seg: s0.id, value: 260, offset: 44 });
  addConstraint(s, { type: 'length', seg: s5.id, value: 220, offset: 66 });
  addConstraint(s, { type: 'length', seg: s1.id, value: 90, offset: 42 });
  addConstraint(s, { type: 'length', seg: s4.id, value: 110, offset: 42 });

  return s;
}

/**
 * Crea uno schizzo triangolare/angolo aperto per provare quote angolari e drag morbido.
 */
export function createSampleAngleSketch(originX = 200, originY = 380) {
  const s = createSketch();
  const p0 = addPoint(s, originX, originY, 'p0');
  const p1 = addPoint(s, originX + 260, originY, 'p1');
  const p2 = addPoint(s, originX + 185, originY - 185, 'p2');

  const s0 = addSegment(s, p0.id, p1.id, 's0');
  const s1 = addSegment(s, p0.id, p2.id, 's1');

  addConstraint(s, { type: 'fixed', p: p0.id, x: p0.x, y: p0.y, auto: true });
  addConstraint(s, { type: 'horizontal', seg: s0.id });
  addConstraint(s, { type: 'length', seg: s0.id, value: 260, offset: 44 });
  addConstraint(s, { type: 'length', seg: s1.id, value: 250, offset: -40 });
  addConstraint(s, { type: 'angle', segA: s0.id, segB: s1.id, value: 45 * Math.PI / 180, radius: 74 });

  return s;
}
