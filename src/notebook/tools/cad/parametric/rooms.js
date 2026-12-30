import { distancePointToSegment } from './model.js';
import { wallGeometry } from './wall-arc.js';

// Escludi facce con incroci non risolti. La discretizzazione serve solo per
// questo controllo; superficie e sviluppo usano sempre gli archi esatti.
function crosses(ring) {
  function side(a, b, p) { return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x); }
  const ends = ring.slice(1).concat(ring[0]);
  for (let i = 0; i < ring.length; i++) {
    for (let j = i + 2; j < ring.length; j++) {
      if (!i && j === ring.length - 1) continue;
      const a = ring[i], b = ends[i], c = ring[j], d = ends[j];
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
    }
  }
  return false;
}

// Percorri le mezze pareti in ordine angolare. Le T dividono il bordo solo
// per il calcolo dei vani. Le diagonali e i punti di costruzione non sono muri.
export function closedRooms(sketch) {
  const nodes = new Map(sketch.points.map(p => [p.id, p]));
  const outgoing = new Map(sketch.points.map(p => [p.id, []]));
  function edge(a, b, sweep = 0, radius = 0, center = null) {
    const direction = Math.atan2(b.y - a.y, b.x - a.x);
    const length = center ? Math.abs(sweep) * radius : Math.hypot(b.x - a.x, b.y - a.y);
    // Area orientata del triangolo più segmento circolare.
    const area = (a.x * b.y - a.y * b.x + radius ** 2 * (sweep - Math.sin(sweep))) / 2;
    const f = { a, b, length, area, angle: direction - sweep / 2, center, sweep, radius };
    const r = { a: b, b: a, length, area: -area, angle: direction + Math.PI + sweep / 2, center, sweep: -sweep, radius };
    f.reverse = r;
    r.reverse = f;
    outgoing.get(a.id).push(f);
    outgoing.get(b.id).push(r);
  }
  for (const seg of sketch.segments) {
    const a = nodes.get(seg.p1), b = nodes.get(seg.p2);
    const cuts = [];
    for (const c of sketch.constraints) {
      if (c.type !== 'pointOnLine' || c.seg !== seg.id) continue;
      const p = nodes.get(c.p);
      if (p.virtual) continue;
      const { t, dist } = distancePointToSegment(p.x, p.y, a, b);
      if (t > 1e-6 && t < 1 - 1e-6 && dist < 1e-4) cuts.push({ p, t });
    }
    const chain = [a, ...cuts.sort((u, v) => u.t - v.t).map(c => c.p), b];
    for (let i = 1; i < chain.length; i++) edge(chain[i - 1], chain[i]);
  }
  for (const arc of sketch.arcs) {
    const g = wallGeometry(sketch, arc);
    edge(g.a, g.b, arc.ccw ? g.angle : -g.angle, g.radius, g.center);
  }
  const queue = [...outgoing.values()].filter(list => list.length === 1);
  while (queue.length) {
    const e = queue.pop().pop();
    if (!e) continue;
    const other = outgoing.get(e.b.id);
    other.splice(other.indexOf(e.reverse), 1);
    if (other.length === 1) queue.push(other);
  }
  const circle = 2 * Math.PI;
  const order = e => (e.angle + circle) % circle;
  for (const list of outgoing.values()) list.sort((a, b) => order(a) - order(b));
  const rooms = [];
  for (const list of outgoing.values()) for (const start of list) {
    if (start.used) continue;
    const path = [], vertices = new Set();
    let area = 0, perimeter = 0, e = start;
    do {
      path.push(e);
      vertices.add(e.a.id);
      area += e.area;
      perimeter += e.length;
      e.used = true;
      const next = outgoing.get(e.b.id);
      e = next[(next.indexOf(e.reverse) + next.length - 1) % next.length];
    } while (e !== start);
    if (area <= 1e-6 || vertices.size !== path.length) continue;
    const ring = [];
    for (const { a, center, sweep, radius } of path) {
      ring.push(a);
      if (!center) continue;
      const angle = Math.atan2(a.y - center.y, a.x - center.x);
      const n = Math.ceil(Math.abs(sweep) * 24 / Math.PI);
      for (let i = 1; i < n; i++) {
        const t = angle + sweep * i / n;
        ring.push({ x: center.x + radius * Math.cos(t), y: center.y + radius * Math.sin(t) });
      }
    }
    if (!crosses(ring)) rooms.push({ area, perimeter, vertices: [...vertices] });
  }
  return rooms;
}
