import { addWall, circularWall } from './wall-arc.js';
import { addPoint, addSegment, addConstraint, checkLayer, DEFAULT_LAYER } from './model.js';

// Una proposta usa riferimenti agli stessi oggetti per gli estremi condivisi.
// Se anche una sola parete non è valida, scartare tutta la bozza.
export function appendProposal(draft, proposal, layerId = DEFAULT_LAYER) {
  checkLayer(layerId);
  if (!proposal || ![proposal.points, proposal.lines, proposal.arcs, proposal.links].every(Array.isArray) ||
      !proposal.lines.length && !proposal.arcs.length) return false;
  const ids = new Map(proposal.points.map(p => [p, addPoint(draft, p.x, p.y).id]));
  const segments = new Map();
  for (const line of proposal.lines) {
    segments.set(line, addSegment(draft, ids.get(line.a), ids.get(line.b), undefined, layerId).id);
  }
  for (const arc of proposal.arcs) {
    if (!ids.has(arc.a) || !ids.has(arc.b) ||
        !addWall(draft, ids.get(arc.a), ids.get(arc.b), arc.height, layerId)) return false;
  }
  for (const { p, host } of proposal.links) {
    addConstraint(draft, { type: 'pointOnLine', p: ids.get(p), seg: segments.get(host) });
  }
  return true;
}

// Coordinate del foglio della demo (1 unità = 1 px CSS). Nessun DOM o solver.
export const DEFAULT_STRAIGHTEN = Object.freeze({
  minLength: 19, join: 11, corner: 5, error: 3, square: true, degrees: 2, merge: true,
  arcs: true, minSagitta: 5, minSweep: 12, radialError: 3
});

const delta = (a, b) => ({ x: b.x - a.x, y: b.y - a.y });
const dot = (a, b) => a.x * b.x + a.y * b.y;
const cross = (a, b) => a.x * b.y - a.y * b.x;
const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const offset = (p, v, t) => ({ x: p.x + t * v.x, y: p.y + t * v.y });
const direction = (a, b) => offset({ x: 0, y: 0 }, delta(a, b), 1 / (dist(a, b) || 1));

function resample(raw, indices) {
  const points = [raw[0]];
  let remaining = 2;
  for (let i = 1; i < raw.length; i++) {
    const a = raw[i - 1], b = raw[i];
    const length = dist(a, b);
    const v = direction(a, b);
    while (remaining <= length) {
      points.push(offset(a, v, remaining));
      indices.push(i - 1 + remaining / length);
      remaining += 2;
    }
    remaining -= length;
  }
  if (dist(points.at(-1), raw.at(-1)) > 0.1) {
    points.push(raw.at(-1));
    indices.push(raw.length - 1);
  }
  return points;
}

// RDP iterativo. Un cambiamento lento e continuo di direzione non è uno
// spigolo: confronta le tangenti locali prima di accettare ogni taglio.
function corners(points, tolerance) {
  const last = points.length - 1;
  const stack = [[0, last]], cuts = [0, last];
  while (stack.length) {
    const [i, j] = stack.pop();
    const a = points[i], b = points[j], v = direction(a, b);
    const length = dist(a, b);
    let far = tolerance, split = null;
    for (let k = i + 1; k < j; k++) {
      const t = Math.max(0, Math.min(length, dot(delta(a, points[k]), v)));
      const d = dist(points[k], offset(a, v, t));
      if (d > far) { far = d; split = k; }
    }
    if (split === null) continue;
    cuts.push(split);
    stack.push([i, split], [split, j]);
  }
  return cuts.sort((a, b) => a - b).filter(k => {
    if (!k || k === last) return true;
    const u = direction(points[Math.max(0, k - 5)], points[k]);
    const v = direction(points[k], points[Math.min(last, k + 5)]);
    const localTurn = Math.acos(Math.max(-1, Math.min(1, dot(u, v))));
    const before = direction(points[Math.max(0, k - 15)], points[k]);
    const after = direction(points[k], points[Math.min(last, k + 15)]);
    const wideTurn = Math.acos(Math.max(-1, Math.min(1, dot(before, after))));
    return localTurn > Math.PI / 14 && localTurn >= wideTurn * 0.55;
  });
}

// Retta ai minimi quadrati ortogonali: vale anche per pareti verticali.
function fit(points, i, j, options) {
  const length = dist(points[i], points[j]);
  if (length < options.minLength || length < (j - i - 1) * 2 * 0.89) return null;
  const mean = { x: 0, y: 0 };
  for (let k = i; k <= j; k++) {
    mean.x += points[k].x;
    mean.y += points[k].y;
  }
  mean.x /= j - i + 1;
  mean.y /= j - i + 1;
  let xx = 0, xy = 0, yy = 0;
  for (let k = i; k <= j; k++) {
    const { x, y } = delta(mean, points[k]);
    xx += x * x;
    xy += x * y;
    yy += y * y;
  }
  const theta = Math.atan2(2 * xy, xx - yy) / 2;
  const axis = { x: Math.cos(theta), y: Math.sin(theta) };
  const project = p => offset(mean, axis, dot(delta(mean, p), axis));
  let sum = 0, peak = 0;
  for (let k = i; k <= j; k++) {
    const d = Math.abs(cross(delta(mean, points[k]), axis));
    peak = Math.max(peak, d);
    sum += d * d;
  }
  const rms = Math.sqrt(sum / (j - i + 1));
  if (rms > options.error || peak > options.error * 3) return null;
  return { a: project(points[i]), b: project(points[j]),
    uncertain: rms > options.error * 0.65 || length < options.minLength * 1.5 };
}

// Cerchio ai minimi quadrati in coordinate centrate, poi verifica geometrica
// sui raggi e sulla progressione angolare. Non interpolare il tremolio.
function fitArc(points, i, j, options) {
  const count = j - i + 1, chord = dist(points[i], points[j]);
  if (count < 10 || chord < options.minLength) return null;
  let x = 0, y = 0;
  for (let k = i; k <= j; k++) { x += points[k].x; y += points[k].y; }
  const mean = { x: x / count, y: y / count };
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
  for (let k = i; k <= j; k++) {
    const { x, y } = delta(mean, points[k]), z = (x * x + y * y) / 2;
    xx += x * x; xy += x * y; yy += y * y; xz += x * z; yz += y * z;
  }
  const det = xx * yy - xy * xy;
  if (det <= 1e-9 * (xx + yy) ** 2) return null;
  const center = { x: mean.x + (xz * yy - yz * xy) / det, y: mean.y + (yz * xx - xz * xy) / det };
  let radius = 0, sweep = 0, travel = 0;
  for (let k = i; k <= j; k++) {
    radius += dist(center, points[k]) / count;
    if (k === i) continue;
    const u = delta(center, points[k - 1]), v = delta(center, points[k]);
    const turn = Math.atan2(cross(u, v), dot(u, v));
    sweep += turn;
    travel += Math.abs(turn);
  }
  const angle = Math.abs(sweep), f = radius * (1 - Math.cos(angle / 2));
  if (angle < options.minSweep * Math.PI / 180 || angle > Math.PI * 1.5 ||
      travel > angle * 1.12 || f < Math.max(3, chord * options.minSagitta / 100)) return null;
  // Due mezze rette con un solo cambio di direzione possono avere un RMS
  // radiale basso. La rotazione deve distribuirsi su entrambe le metà.
  const quarter = n => points[i + Math.round((j - i) * n / 4)];
  const axes = Array.from({ length: 4 }, (_, n) => direction(quarter(n), quarter(n + 1)));
  const turnAt = k => Math.atan2(cross(axes[k], axes[k + 1]), dot(axes[k], axes[k + 1])) * Math.sign(sweep);
  if (turnAt(0) + turnAt(2) < angle * 0.18 || turnAt(1) > angle * 0.52) return null;
  let sum = 0, peak = 0;
  for (let k = i; k <= j; k++) {
    const err = Math.abs(dist(center, points[k]) - radius);
    sum += err * err;
    peak = Math.max(peak, err);
  }
  const rms = Math.sqrt(sum / count);
  if (rms > Math.min(options.radialError, f / 4) || peak > options.radialError * 2.5) return null;
  const project = p => offset(center, direction(center, p), radius);
  const geometry = circularWall(project(points[i]), project(points[j]), -Math.sign(sweep) * f);
  if (!geometry) return null;
  return { ...geometry,
    uncertain: rms > options.radialError * 0.65 || f < chord * options.minSagitta * 0.013 };
}

// Un passaggio tangente retta-arco non produce uno spigolo. Cerca tratti
// rettilinei agli estremi, poi proietta il centro sulle loro rette di appoggio.
function mixedRun(points, i, j, options) {
  const min = Math.max(12, Math.ceil(options.minLength / 2));
  if (j - i < min * 2 || dist(points[i], points[j]) < options.minLength) return null;
  function tail(start, step) {
    const axis = direction(points[start], points[start + step * min]);
    let n = 1, flat = 0;
    while (n < j - i - min &&
      Math.abs(cross(delta(points[start], points[start + step * n]), axis)) < 1.6) {
      if (Math.abs(cross(delta(points[start], points[start + step * n]), axis)) < 0.4) flat = n;
      n++;
    }
    // Su un arco tangente lo scarto iniziale cresce come la distanza al quadrato.
    const estimate = 2 * flat - n;
    return estimate >= min ? estimate : 0;
  }
  const left = tail(i, 1), right = tail(j, -1);
  if (!left && !right) return null;
  const core = fitArc(points, i + left, j - right, options);
  if (!core) return null;
  function boundary(start, n, step) {
    if (!n) return start;
    const axis = direction(points[start], points[start + step * (n - 4)]);
    const along = dot(delta(points[start], core.center), axis);
    return start + step * Math.round(along / 2);
  }
  const p = boundary(i, left, 1), q = boundary(j, right, -1);
  if (p < i || q > j || q - p < min || Math.abs(p - i - left) > 8 || Math.abs(j - right - q) > 8) return null;
  const arc = fitArc(points, p, q, options);
  if (!arc) return null;
  const parts = [[p, q, arc]];
  if (left) parts.unshift([i, p, fit(points, i, p, options)]);
  if (right) parts.push([q, j, fit(points, q, j, options)]);
  return parts.every(([, , part]) => part) ? parts : null;
}

function joinEnds(lines, options) {
  const ends = lines.flatMap(line => ['a', 'b'].map(key => ({
    line, key, p: line[key], v: direction(line[key], line[key === 'a' ? 'b' : 'a'])
  })));
  const nodes = [];
  for (const end of ends) {
    const { p, v, line, key } = end;
    let nearest = null, position = p, best = Infinity;
    for (const node of nodes) {
      const d = dist(node.p, p);
      if (d > options.join + 1e-6 || d >= best || node.lines.has(line)) continue;
      const det = cross(v, node.v);
      let hit = node.p;
      if (Math.abs(det) < 0.15) {
        // Non chiudere varchi tra tratti allineati né unire pareti parallele.
        if (d > Math.min(3, options.join) || dot(v, node.v) > 0) continue;
      } else if (node.lines.size === 1) {
        hit = offset(p, v, cross(delta(p, node.p), node.v) / det);
        if (Math.max(dist(hit, p), dist(hit, node.p)) > options.join + 1e-6) continue;
      }
      const farEnd = l => l.a === node.p ? l.b : l.a;
      if (dist(hit, line[key === 'a' ? 'b' : 'a']) < options.minLength / 3 ||
        [...node.lines].some(l => dist(hit, farEnd(l)) < options.minLength / 3)) continue;
      nearest = node;
      position = hit;
      best = d;
    }
    if (!nearest) {
      nearest = { p, v, lines: new Set() };
      nodes.push(nearest);
    }
    Object.assign(nearest.p, position);
    nearest.lines.add(line);
    line[key] = nearest.p;
  }
  if (!options.merge) return;
  for (const { p } of nodes) {
    const adjacent = lines.filter(l => l.a === p || l.b === p);
    if (adjacent.length !== 2) continue;
    const [first, second] = adjacent;
    const a = first.a === p ? first.b : first.a;
    const b = second.a === p ? second.b : second.a;
    if (dot(direction(p, a), direction(p, b)) > -Math.cos(Math.PI / 90)) continue;
    first.a = a;
    first.b = b;
    first.sources.push(...second.sources);
    lines.splice(lines.indexOf(second), 1);
  }
}

// Una T conserva la parete intera: il terminale del ramo appartiene alla
// retta ospite. Un incrocio senza estremi vicini non crea un collegamento.
function junctions(lines, tolerance) {
  const links = [];
  const incidence = new Map();
  for (const line of lines) {
    for (const p of [line.a, line.b]) incidence.set(p, (incidence.get(p) || 0) + 1);
  }
  for (const branch of lines) {
    for (const p of [branch.a, branch.b]) {
      if (incidence.get(p) !== 1) continue;
      const v = direction(branch.a, branch.b);
      let best = Infinity, host = null, hit = null;
      for (const line of lines) {
        if (line.a === p || line.b === p) continue;
        const axis = direction(line.a, line.b);
        const det = cross(v, axis);
        if (Math.abs(det) < 0.25) continue;
        const t = cross(delta(p, line.a), axis) / det;
        if (Math.abs(t) > tolerance || Math.abs(t) >= best) continue;
        const q = offset(p, v, t);
        if (dist(q, p === branch.a ? branch.b : branch.a) < dist(branch.a, branch.b) / 2) continue;
        const along = dot(delta(line.a, q), axis);
        if (along <= tolerance || along >= dist(line.a, line.b) - tolerance) continue;
        best = Math.abs(t);
        host = line;
        hit = q;
      }
      if (host) {
        Object.assign(p, hit);
        links.push({ p, host });
      }
    }
  }
  return links;
}

// Proiezioni locali sul prodotto scalare nullo. La lista è congelata prima
// delle correzioni: un fuori squadra non entra per effetto di una correzione.
function squareCorners(lines, degrees) {
  const pairs = [];
  for (const [i, line] of lines.entries()) {
    for (const other of lines.slice(i + 1)) {
      const p = [line.a, line.b].find(q => q === other.a || q === other.b);
      if (!p) continue;
      const a = p === line.a ? line.b : line.a;
      const b = p === other.a ? other.b : other.a;
      if (Math.abs(dot(direction(p, a), direction(p, b))) <= Math.sin(degrees * Math.PI / 180))
        pairs.push({ p, a, b });
    }
  }
  squarePairs(pairs);
}

export function squarePairs(pairs) {
  for (let pass = 0; pass < 24; pass++) {
    let max = 0;
    for (const { p, a, b } of pairs) {
      const u = delta(p, a), v = delta(p, b);
      const w = { x: -u.x - v.x, y: -u.y - v.y };
      const step = -dot(u, v) / (dot(u, u) + dot(v, v) + dot(w, w) || 1);
      Object.assign(a, offset(a, v, step));
      Object.assign(b, offset(b, u, step));
      Object.assign(p, offset(p, w, step));
      max = Math.max(max, Math.abs(step));
    }
    if (max < 1e-9) break;
  }
}

/** strokes: array di polilinee XY. Restituisce una proposta senza mutare l'input.
 * Le sorgenti escluse o scartate rimangono in rest, anche su tratti misti. */
export function straighten(strokes, settings = {}, excluded = new Set()) {
  const options = { ...DEFAULT_STRAIGHTEN, ...settings };
  const lines = [], arcs = [], candidates = [], rest = [], fragments = [];
  for (const [index, raw] of strokes.entries()) {
    if (raw.length < 2 || raw.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
      rest.push(raw);
      continue;
    }
    // Per le esclusioni parziali il quaderno deve ritrovare i campioni
    // originali (pressione e inclinazione), non la polilinea ricampionata.
    const indices = [0];
    const points = resample(raw, indices);
    function keep(first, last) {
      rest.push(points.slice(first, last + 1));
      fragments.push({ raw, from: indices[first], to: last === points.length - 1 ? raw.length - 1 : indices[last] });
    }
    const whole = options.arcs && fitArc(points, 0, points.length - 1, options);
    // Una curva circolare esclusa dalla taratura non va spezzata in false
    // rette a ogni oscillazione della penna.
    const smooth = whole || fitArc(points, 0, points.length - 1, DEFAULT_STRAIGHTEN);
    const cuts = smooth ? [0, points.length - 1] : corners(points, options.corner);
    let start = 0;
    for (let k = 1; k < cuts.length; k++) {
      const i = cuts[k - 1], j = cuts[k];
      const arc = options.arcs && (i === 0 && j === points.length - 1 ? whole : fitArc(points, i, j, options));
      const single = arc || fit(points, i, j, options);
      const mixed = options.arcs && (!single || arc) && mixedRun(points, i, j, options);
      const parts = mixed || (single && [[i, j, single]]);
      if (!parts) continue;
      for (const [first, last, shape] of parts) {
        const key = index + ':' + first + ':' + last;
        const candidate = { ...shape, key };
        candidates.push(candidate);
        if (excluded.has(key)) continue;
        if (start < first) keep(start, first);
        start = last;
        const edge = { a: { ...shape.a }, b: { ...shape.b }, sources: [candidate] };
        if (shape.height) arcs.push(edge);
        else lines.push(edge);
      }
    }
    if (!start) rest.push(raw);
    else if (start < points.length - 1) keep(start, points.length - 1);
  }
  joinEnds(lines, options);
  if (options.square) squareCorners(lines, options.degrees);
  const links = junctions(lines, options.join);
  const points = [...new Set(lines.flatMap(l => [l.a, l.b]))];
  // Solo gli estremi sono condivisi: nessuna tangenza o ortogonalità implicita.
  for (const arc of arcs) {
    const source = arc.sources[0];
    for (const key of ['a', 'b']) {
      const other = key === 'a' ? arc.b : arc.a;
      let best = options.join + 1e-6, hit = null;
      for (const p of points) {
        const d = dist(p, arc[key]);
        if (d < best && dist(p, other) >= options.minLength / 3) { best = d; hit = p; }
      }
      if (hit) arc[key] = hit;
      else points.push(arc[key]);
    }
    Object.assign(arc, circularWall(arc.a, arc.b, source.height * dist(arc.a, arc.b) / source.chord));
  }
  return { lines, arcs, points, links, candidates, rest, fragments };
}
