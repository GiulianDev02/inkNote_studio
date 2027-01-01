/**
 * Risolutore geometrico 2D parametrico scritto da zero in JavaScript puro.
 * Metodo: Levenberg-Marquardt smorzato con Jacobiano analitico, vincolo morbido
 * per il trascinamento interattivo, continuazione a piccoli passi per evitare
 * ribaltamenti e stima base di gradi di libertà / conflitti.
 *
 * Ispirato ai concetti matematici di PlaneGCS (residui + LM + rango),
 * SolveSpace (vincolo morbido al cursore) e assemble2d (moduli puri JS).
 * Nessuna dipendenza esterna.
 */

import { angleEndpoints, cloneSketch } from './model.js';
import { partitionSketch } from './components.js';

const ANGLE_SCALE = 100; // bilancia errori in radianti (~0.01) con pixel/mm (~1)
const EPS = 1e-9;
const TOLERANCE = 1e-6;
// A segment collapsed to the accuracy of the solver has no usable direction.
const MIN_SPAN = 2 * TOLERANCE;

function buildIndex(sketch) {
  const pointIdx = new Map();
  const segMap = new Map();
  const arcMap = new Map();
  const params = [];

  for (let i = 0; i < sketch.points.length; i++) {
    const p = sketch.points[i];
    pointIdx.set(p.id, params.length);
    params.push(p.x, p.y);
  }
  for (let i = 0; i < sketch.segments.length; i++) {
    segMap.set(sketch.segments[i].id, sketch.segments[i]);
  }
  const arcRadiusIdx = new Map();
  for (let i = 0; i < sketch.arcs.length; i++) {
    const a = sketch.arcs[i];
    arcMap.set(a.id, a);
    arcRadiusIdx.set(a.id, params.length);
    params.push(a.r);
  }
  // Pins are exact boundary conditions. Keep their values available for
  // geometry, but never allocate columns for them in the linear system.
  const pins = new Map();
  for (const c of sketch.constraints) {
    if (c.type !== 'fixed' || pins.has(c.p)) continue;
    pins.set(c.p, c);
    const i = pointIdx.get(c.p);
    params[i] = c.x;
    params[i + 1] = c.y;
  }
  const free = [];
  for (const p of sketch.points) {
    const i = pointIdx.get(p.id);
    if (!pins.has(p.id)) free.push(i, i + 1);
  }
  free.push(...arcRadiusIdx.values());
  const column = new Int32Array(params.length).fill(-1);
  free.forEach((i, k) => { column[i] = k; });
  const n = free.length;
  const anchor = sketch.points.find(p => p.id === sketch.anchorPointId);
  return { pointIdx, segMap, arcMap, arcRadiusIdx, pins, free, column,
    params: Float64Array.from(params), trial: new Float64Array(params.length),
    anchor: anchor && { ...anchor }, stride: 0,
    rhs: new Float64Array(n), step: new Float64Array(n) };
}

function writeBack(sketch, idx, params) {
  for (const p of sketch.points) {
    const i = idx.pointIdx.get(p.id);
    p.x = params[i];
    p.y = params[i + 1];
  }
  for (const a of sketch.arcs) {
    const i = idx.arcRadiusIdx.get(a.id);
    a.r = params[i];
  }
}

function segEndpoints(idx, segId) {
  const seg = idx.segMap.get(segId);
  if (!seg) return null;
  const i1 = idx.pointIdx.get(seg.p1);
  const i2 = idx.pointIdx.get(seg.p2);
  if (i1 === undefined || i2 === undefined) return null;
  return { seg, i1, i2 };
}

function normalizeAngleDiff(diff) {
  let d = diff % (2 * Math.PI);
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

/**
 * Calcola tutte le righe di residuo e derivate analitiche per un vincolo.
 * Ogni riga è `{ r, grads: Array<[paramIndex, derivative]>, hard, constraintId }`.
 */
function appendConstraintRows(rows, c, idx, params) {
  const cid = c.id || null;
  const push = (r, grads) => rows.push({ r, grads, hard: true, constraintId: cid });

  if (c.type === 'fixed') {
    const i = idx.pointIdx.get(c.p);
    if (i === undefined) return;
    push(params[i] - c.x, [[i, 1]]);
    push(params[i + 1] - c.y, [[i + 1, 1]]);
    return;
  }

  if (c.type === 'coincident') {
    const i1 = idx.pointIdx.get(c.p1);
    const i2 = idx.pointIdx.get(c.p2);
    if (i1 === undefined || i2 === undefined || i1 === i2) return;
    push(params[i1] - params[i2], [[i1, 1], [i2, -1]]);
    push(params[i1 + 1] - params[i2 + 1], [[i1 + 1, 1], [i2 + 1, -1]]);
    return;
  }

  if (c.type === 'horizontal') {
    const ep = segEndpoints(idx, c.seg);
    if (!ep) return;
    push(params[ep.i2 + 1] - params[ep.i1 + 1], [[ep.i2 + 1, 1], [ep.i1 + 1, -1]]);
    return;
  }

  if (c.type === 'vertical') {
    const ep = segEndpoints(idx, c.seg);
    if (!ep) return;
    push(params[ep.i2] - params[ep.i1], [[ep.i2, 1], [ep.i1, -1]]);
    return;
  }

  if (c.type === 'sagitta' || c.type === 'chordH' || c.type === 'chordV') {
    const arc = idx.arcMap.get(c.arc);
    const i = idx.pointIdx.get(arc.p1), j = idx.pointIdx.get(arc.p2);
    if (c.type !== 'sagitta') {
      const k = c.type === 'chordH' ? 1 : 0;
      push(params[j + k] - params[i + k], [[j + k, 1], [i + k, -1]]);
      return;
    }
    // f = R + (centro - medio) · normale orientata verso il punto C.
    const ic = idx.pointIdx.get(arc.cx), ir = idx.arcRadiusIdx.get(arc.id);
    const dx = params[j] - params[i], dy = params[j + 1] - params[i + 1];
    const len = Math.hypot(dx, dy), sign = arc.ccw ? -1 : 1;
    const nx = -sign * dy / len, ny = sign * dx / len;
    const x = params[ic] - (params[i] + params[j]) / 2;
    const y = params[ic + 1] - (params[i + 1] + params[j + 1]) / 2;
    const t = (x * dx + y * dy) / (len * len);
    push(params[ir] + x * nx + y * ny - c.value, [
      [ir, 1], [ic, nx], [ic + 1, ny],
      [i, nx * (t - 0.5)], [i + 1, ny * (t - 0.5)],
      [j, -nx * (t + 0.5)], [j + 1, -ny * (t + 0.5)]
    ]);
    return;
  }

  if (c.type === 'length' || c.type === 'chord' || c.type === 'diagonal') {
    const pair = c.type === 'diagonal' ? c : idx.arcMap.get(c.arc);
    const ep = pair
      ? { i1: idx.pointIdx.get(pair.p1), i2: idx.pointIdx.get(pair.p2) }
      : segEndpoints(idx, c.seg);
    if (!ep) return;
    const dx = params[ep.i2] - params[ep.i1];
    const dy = params[ep.i2 + 1] - params[ep.i1 + 1];
    const len = Math.hypot(dx, dy);
    if (len < EPS) return;
    const nx = dx / len, ny = dy / len;
    push(len - c.value, [[ep.i1, -nx], [ep.i1 + 1, -ny], [ep.i2, nx], [ep.i2 + 1, ny]]);
    return;
  }

  if (c.type === 'angle' || c.type === 'parallel' || c.type === 'perpendicular') {
    const a = segEndpoints(idx, c.segA);
    const b = segEndpoints(idx, c.segB);
    const [a1, a2, b1, b2] = angleEndpoints(a.seg, b.seg).map(id => idx.pointIdx.get(id));
    const ax = params[a2] - params[a1], ay = params[a2 + 1] - params[a1 + 1];
    const bx = params[b2] - params[b1], by = params[b2 + 1] - params[b1 + 1];
    const la2 = ax * ax + ay * ay, lb2 = bx * bx + by * by;
    if (la2 < EPS * EPS || lb2 < EPS * EPS) return;

    const angA = Math.atan2(ay, ax);
    const angB = Math.atan2(by, bx);
    const signed = normalizeAngleDiff(angB - angA);
    // Angular distance modulo PI has a nonzero derivative even when
    // starting exactly perpendicular to the requested parallel direction.
    const sign = c.sign ?? (signed >= 0 ? 1 : -1);
    let diff;
    if (c.type === 'angle') diff = normalizeAngleDiff(signed - sign * Math.abs(c.value));
    else {
      diff = signed - (c.type === 'perpendicular' ? Math.PI / 2 : 0);
      diff -= Math.PI * Math.round(diff / Math.PI);
    }
    // d(atan2(y,x))/dx = -y/r^2, d/dy = x/r^2
    const daX = -ay / la2, daY = ax / la2;
    const dbX = -by / lb2, dbY = bx / lb2;
    push(diff * ANGLE_SCALE, [
      [b1, -dbX * ANGLE_SCALE], [b1 + 1, -dbY * ANGLE_SCALE], [b2, dbX * ANGLE_SCALE], [b2 + 1, dbY * ANGLE_SCALE],
      [a1, daX * ANGLE_SCALE], [a1 + 1, daY * ANGLE_SCALE], [a2, -daX * ANGLE_SCALE], [a2 + 1, -daY * ANGLE_SCALE]
    ]);
    return;
  }

  if (c.type === 'radius') {
    const ir = idx.arcRadiusIdx.get(c.arc);
    push(params[ir] - c.value, [[ir, 1]]);
    return;
  }

  if (c.type === 'tangent') {
    const ep = segEndpoints(idx, c.seg);
    const arc = idx.arcMap.get(c.arc);
    if (!ep || !arc) return;
    const ic = idx.pointIdx.get(arc.cx);
    const ir = idx.arcRadiusIdx.get(arc.id);
    if (ic === undefined || ir === undefined) return;
    const x1 = params[ep.i1], y1 = params[ep.i1 + 1];
    const x2 = params[ep.i2], y2 = params[ep.i2 + 1];
    const cx = params[ic], cy = params[ic + 1];
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < EPS) return;

    // Se il segmento e l'arco condividono il punto di tangenza,
    // (shared - C) · dir(seg) = 0 è ortogonale al vincolo di raggio (rango pieno!)
    const sharedId = (ep.seg.p1 === arc.p1 || ep.seg.p1 === arc.p2)
      ? ep.seg.p1
      : ((ep.seg.p2 === arc.p1 || ep.seg.p2 === arc.p2) ? ep.seg.p2 : null);
    if (sharedId) {
      const ip = idx.pointIdx.get(sharedId);
      const sx = params[ip], sy = params[ip + 1];
      const rx = sx - cx, ry = sy - cy;
      const r = (rx * dx + ry * dy) / len;
      const invLen = 1 / len;
      const num = rx * dx + ry * dy;
      const invLen3 = invLen * invLen * invLen;
      const gX1 = (-rx) * invLen + num * dx * invLen3;
      const gY1 = (-ry) * invLen + num * dy * invLen3;
      const gX2 = rx * invLen - num * dx * invLen3;
      const gY2 = ry * invLen - num * dy * invLen3;
      // Aggiungi anche la derivata rispetto al punto condiviso (sx, sy)
      const grads = [
        [ic, -dx * invLen], [ic + 1, -dy * invLen],
        [ep.i1, gX1], [ep.i1 + 1, gY1],
        [ep.i2, gX2], [ep.i2 + 1, gY2],
        [ip, dx * invLen], [ip + 1, dy * invLen]
      ];
      // Combina eventuali indici duplicati (ip == ep.i1 o ep.i2)
      const merged = new Map();
      for (const [k, v] of grads) merged.set(k, (merged.get(k) || 0) + v);
      push(r, [...merged.entries()]);
      return;
    }

    const nx = -dy / len, ny = dx / len;
    const signedDist = (cx - x1) * nx + (cy - y1) * ny;
    const sign = c.side != null ? c.side : (signedDist >= 0 ? 1 : -1);
    const r = signedDist - sign * params[ir];
    const num = (cx - x1) * (-dy) + (cy - y1) * dx;
    const invLen = 1 / len;
    const invLen3 = invLen * invLen * invLen;
    const gX1 = (dy - (cy - y1)) * invLen + num * dx * invLen3;
    const gY1 = (-dx + (cx - x1)) * invLen + num * dy * invLen3;
    const gX2 = (cy - y1) * invLen - num * dx * invLen3;
    const gY2 = -(cx - x1) * invLen - num * dy * invLen3;
    push(r, [
      [ic, nx], [ic + 1, ny], [ir, -sign],
      [ep.i1, gX1], [ep.i1 + 1, gY1], [ep.i2, gX2], [ep.i2 + 1, gY2]
    ]);
    return;
  }

  if (c.type === 'pointOnLine') {
    const ep = segEndpoints(idx, c.seg);
    const ip = idx.pointIdx.get(c.p);
    if (!ep || ip === undefined) return;
    const x1 = params[ep.i1], y1 = params[ep.i1 + 1];
    const x2 = params[ep.i2], y2 = params[ep.i2 + 1];
    const px = params[ip], py = params[ip + 1];
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < EPS) return;
    const invLen = 1 / len;
    const invLen3 = invLen * invLen * invLen;
    const rx = px - x1, ry = py - y1;
    const num = -rx * dy + ry * dx;
    const r = num * invLen;
    const nx = -dy * invLen, ny = dx * invLen;
    const gX1 = (dy - ry) * invLen + num * dx * invLen3;
    const gY1 = (-dx + rx) * invLen + num * dy * invLen3;
    const gX2 = ry * invLen - num * dx * invLen3;
    const gY2 = -rx * invLen - num * dy * invLen3;
    const merged = new Map();
    for (const [k, v] of [
      [ip, nx], [ip + 1, ny],
      [ep.i1, gX1], [ep.i1 + 1, gY1],
      [ep.i2, gX2], [ep.i2 + 1, gY2]
    ]) {
      merged.set(k, (merged.get(k) || 0) + v);
    }
    push(r, [...merged.entries()]);
  }
}

// Return no system for a degenerate trial, so LM can increase damping.
// A missing equation must never make the candidate appear more accurate.
function buildSystem(sketch, idx, params, options) {
  const rows = [];
  for (const seg of sketch.segments) {
    const i = idx.pointIdx.get(seg.p1), j = idx.pointIdx.get(seg.p2);
    if (!(Math.hypot(params[i] - params[j], params[i + 1] - params[j + 1]) > MIN_SPAN)) return null;
  }
  // An arc always has two points on its circle, even without a dimension.
  for (const a of sketch.arcs) {
    const i = idx.pointIdx.get(a.cx), ir = idx.arcRadiusIdx.get(a.id);
    const start = idx.pointIdx.get(a.p1), end = idx.pointIdx.get(a.p2);
    if (!(params[ir] > MIN_SPAN) ||
        !(Math.hypot(params[start] - params[end], params[start + 1] - params[end + 1]) > MIN_SPAN)) return null;
    for (const id of [a.p1, a.p2]) {
      const j = idx.pointIdx.get(id);
      const x = params[j] - params[i], y = params[j + 1] - params[i + 1];
      const d = Math.hypot(x, y);
      if (!(d > EPS)) return null;
      rows.push({ r: d - params[ir], hard: true, constraintId: null,
        grads: [[i, -x / d], [i + 1, -y / d], [j, x / d], [j + 1, y / d], [ir, -1]] });
    }
  }
  for (const c of sketch.constraints) {
    if (idx.pins.get(c.p) === c) continue;
    const count = rows.length;
    appendConstraintRows(rows, c, idx, params);
    if (c.type === 'diagonal' && count === rows.length) return null;
  }
  function spring(id, x, y, w) {
    const i = idx.pointIdx.get(id);
    rows.push({ r: (params[i] - x) * w, grads: [[i, w]], hard: false });
    rows.push({ r: (params[i + 1] - y) * w, grads: [[i + 1, w]], hard: false });
  }
  // Solo durante la quotatura: limita spostamenti e cambi di direzione.
  // Le coordinate di riferimento restano quelle precedenti all'intera modifica.
  if (options.preserveShape) {
    for (const p of sketch.points) {
      if (!idx.pins.has(p.id)) spring(p.id, p.x, p.y, 0.008);
    }
    for (const seg of sketch.segments) {
      const i = idx.pointIdx.get(seg.p1), j = idx.pointIdx.get(seg.p2);
      const a = sketch.points[i / 2], b = sketch.points[j / 2];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length <= MIN_SPAN) continue;
      const nx = (a.y - b.y) * 0.05 / length, ny = (b.x - a.x) * 0.05 / length;
      rows.push({ hard: false, r: (params[j] - params[i]) * nx + (params[j + 1] - params[i + 1]) * ny,
        grads: [[i, -nx], [i + 1, -ny], [j, nx], [j + 1, ny]] });
    }
  }
  const a = idx.anchor, drag = options.drag;
  if (options.softAnchor && a && !idx.pins.has(a.id) && drag?.pointId !== a.id) spring(a.id, a.x, a.y, 0.08);
  if (drag) spring(drag.pointId, drag.x, drag.y, drag.weight ?? 0.12);

  let cost = 0, error = 0;
  for (const row of rows) {
    cost += row.r * row.r;
    if (row.hard) error = Math.max(error, Math.abs(row.r));
  }
  return Number.isFinite(cost) ? { rows, cost, error } : null;
}

// Cholesky preserves the bandwidth of a positive definite matrix.
// Compute the envelope from parameter indices, including zero derivatives.
// A chain in drawing order needs only a few diagonals, not an n-by-n array.
function allocateBand(idx, rows) {
  const n = idx.free.length;
  let stride = 1;
  for (const { grads } of rows) {
    let first = n, last = -1;
    for (const [k] of grads) {
      const col = idx.column[k];
      if (col < 0) continue;
      first = Math.min(first, col);
      last = Math.max(last, col);
    }
    stride = Math.max(stride, last - first + 1);
  }
  idx.stride = stride;
  idx.normal = new Float64Array(n * stride);
  idx.matrix = new Float64Array(n * stride);
}

function assemble(idx, rows) {
  if (!idx.stride) allocateBand(idx, rows);
  const { normal, rhs, column, stride } = idx;
  normal.fill(0);
  rhs.fill(0);
  for (const { r, grads } of rows) {
    for (const [k, v] of grads) {
      const i = column[k];
      if (i < 0) continue;
      rhs[i] -= v * r;
      for (const [l, w] of grads) {
        const j = column[l];
        if (j >= 0 && j <= i) normal[i * stride + i - j] += v * w;
      }
    }
  }
}

function dampedStep(idx, lambda) {
  const { normal, matrix: a, rhs, step, free, stride } = idx;
  const n = free.length;
  // Row i stores the diagonal first, then L(i,i-1), L(i,i-2), ...
  for (let i = 0; i < n; i++) {
    const off = i * stride;
    const first = Math.max(0, i - stride + 1);
    let b = rhs[i];
    for (let j = first; j <= i; j++) {
      let v = normal[off + i - j];
      if (i === j) v += lambda * Math.max(v, 1);
      const base = j * stride;
      for (let k = first; k < j; k++) v -= a[off + i - k] * a[base + j - k];
      if (i === j) {
        if (!(v > 0)) return false;
        a[off] = Math.sqrt(v);
        step[i] = b / a[off];
      } else {
        a[off + i - j] = v / a[base];
        b -= a[off + i - j] * step[j];
      }
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    let v = step[i];
    for (let j = i + 1; j < Math.min(n, i + stride); j++) v -= a[j * stride + j - i] * step[j];
    step[i] = v / a[i * stride];
  }
  return true;
}

function minimize(group, idx, options, maxIter, tol) {
  let system = buildSystem(group, idx, idx.params, options);
  let lambda = 1e-3, iterations = 0;
  while (system && idx.free.length && iterations < maxIter && (options.drag || system.error > tol)) {
    iterations++;
    assemble(idx, system.rows);
    let accepted = false;
    for (let attempt = 0; attempt < 8; attempt++) {
      if (dampedStep(idx, lambda)) {
        idx.trial.set(idx.params);
        let maxStep = 0;
        for (let i = 0; i < idx.free.length; i++) {
          idx.trial[idx.free[i]] += idx.step[i];
          maxStep = Math.max(maxStep, Math.abs(idx.step[i]));
        }
        if (maxStep < 1e-10) return { system, iterations };
        const trial = buildSystem(group, idx, idx.trial, options);
        if (trial && trial.cost < system.cost) {
          idx.params.set(idx.trial);
          system = trial;
          lambda = Math.max(1e-9, lambda * 0.35);
          accepted = true;
          if (maxStep < 1e-6 && trial.error <= tol) return { system, iterations };
          break;
        }
      }
      lambda *= 5;
    }
    if (!accepted) break;
  }
  return { system, iterations };
}

function projectFree(v, basis) {
  for (const u of basis) {
    let d = 0;
    for (let i = 0; i < v.length; i++) d += v[i] * u[i];
    for (let i = 0; i < v.length; i++) v[i] -= d * u[i];
  }
}

// Incremental row rank in constraint order. Report a constraint only when
// none of its equations adds information. Never count the drag springs.
function diagnostics(idx, rows, basis = []) {
  const ids = new Set(), independent = new Set();
  const fixed = 2 * idx.pins.size;
  let equations = fixed;
  for (const row of rows) {
    if (!row.hard) continue;
    equations++;
    if (row.constraintId) ids.add(row.constraintId);
    const v = new Float64Array(idx.free.length);
    for (const [k, value] of row.grads) {
      const col = idx.column[k];
      if (col >= 0) v[col] += value;
    }
    const original = Math.hypot(...v);
    projectFree(v, basis);
    const length = Math.hypot(...v);
    if (length <= 1e-9 * original) continue;
    for (let i = 0; i < v.length; i++) v[i] /= length;
    basis.push(v);
    independent.add(row.constraintId);
  }
  return { rank: fixed + basis.length, equations, dof: idx.free.length - basis.length,
    redundantIds: [...ids].filter(id => !independent.has(id)) };
}

function failure(conflicts = [], reason = 'invalid') {
  return { status: 'conflict', converged: false, reason, conflicts, redundant: false, redundantIds: [],
    dof: 0, rank: 0, equations: 0, iterations: 0, elapsedMs: 0, maxError: Infinity };
}

export { failure as cadFailure };

function solveGroup(group, idx, options, cachedRank, skipRank = false) {
  const tol = options.tol ?? TOLERANCE;
  if (!(Number.isFinite(tol) && tol > 0)) return failure();
  const drag = options.drag;
  if (drag && (!Number.isFinite(drag.x) || !Number.isFinite(drag.y) ||
      !Number.isFinite(drag.weight ?? 0.12))) return failure();
  let { system, iterations } = minimize(group, idx, options, options.maxIter ?? 45, tol);
  // A soft objective must never relax a hard dimension. Project back onto
  // the hard constraints without the cursor and anchor springs.
  if (system && system.error > tol && (drag || options.softAnchor || options.preserveShape)) {
    const projection = minimize(group, idx, {}, 18, tol);
    system = projection.system;
    iterations += projection.iterations;
  }
  if (!system) return failure(group.constraints.map(c => c.id), 'degenerate');
  const converged = system.error <= tol;
  if (skipRank && converged) return { converged, iterations };
  const info = cachedRank ?? diagnostics(idx, system.rows);
  const redundant = converged && info.equations > info.rank;
  const conflicts = new Set();
  if (!converged) {
    for (const row of system.rows) {
      if (!row.hard || Math.abs(row.r) <= tol) continue;
      if (row.constraintId) conflicts.add(row.constraintId);
      for (const [k] of row.grads) {
        if (idx.column[k] >= 0) continue;
        const id = group.points[Math.floor(k / 2)].id;
        conflicts.add(idx.pins.get(id).id);
      }
    }
  }
  return { ...info, iterations, converged, maxError: system.error, redundant,
    status: !converged ? 'conflict' : redundant ? 'redundant' : 'ok',
    conflicts: [...conflicts], elapsedMs: 0 };
}

function summary(results) {
  const total = { status: 'ok', converged: true, redundant: false, conflicts: [], redundantIds: [],
    rank: 0, equations: 0, dof: 0, iterations: 0, maxError: 0, elapsedMs: 0 };
  for (const r of results) {
    for (const key of ['rank', 'equations', 'dof', 'iterations']) total[key] += r[key];
    total.maxError = Math.max(total.maxError, r.maxError);
    total.redundantIds.push(...r.redundantIds);
    total.conflicts.push(...r.conflicts);
    if (!r.converged) total.converged = false;
    if (r.redundant) total.redundant = true;
  }
  if (!total.converged) total.redundant = false;
  total.status = !total.converged ? 'conflict' : total.redundant ? 'redundant' : 'ok';
  return total;
}

// For a one-shot drag, diagnostics refer only to the affected component.
// A regular solve validates the whole sketch and commits all groups together.
export function solveSketch(sketch, options = {}) {
  const started = performance.now();
  const { groups, invalid } = partitionSketch(sketch);
  if (invalid) return failure(invalid);
  const target = options.drag?.pointId;
  const active = options.drag ? groups.filter(g => g.points.some(p => p.id === target)) : groups;
  if (options.drag && !active.length) return failure();
  const pending = [], results = [];
  for (const group of active) {
    const idx = buildIndex(group);
    const result = solveGroup(group, idx, options);
    results.push(result);
    pending.push({ group, idx });
  }
  const result = summary(results);
  if (result.converged && !options.dryRun) {
    for (const { group, idx } of pending) writeBack(group, idx, idx.params);
  }
  result.elapsedMs = performance.now() - started;
  return result;
}

// One gesture owns the graph and workspace until release/cancel. The
// starting sketch must be valid. Structural edits end the gesture first.
export function beginSketchDrag(sketch, pointId) {
  const { groups, invalid } = partitionSketch(sketch);
  const group = groups.find(g => g.points.some(p => p.id === pointId));
  if (invalid || !group) return null;
  const idx = buildIndex(group);
  if (idx.pins.has(pointId)) return null;
  const initial = buildSystem(group, idx, idx.params, {});
  if (!initial || initial.error > TOLERANCE) return null;
  const rank = diagnostics(idx, initial.rows);
  const start = idx.params.slice(), valid = start.slice();
  let active = true;
  return {
    component: group,
    move(x, y, magnetic = false) {
      if (!active) return failure([], 'closed');
      const started = performance.now();
      const result = solveGroup(group, idx, {
        // Durante un aggancio non far competere la molla di ancoraggio con il bersaglio.
        softAnchor: !magnetic, drag: { pointId, x, y, weight: 0.16 }, maxIter: 32
      }, rank);
      if (result.converged) {
        valid.set(idx.params);
        writeBack(group, idx, valid);
      } else idx.params.set(valid);
      result.elapsedMs = performance.now() - started;
      return result;
    },
    finish(cancel = false) {
      if (!active) return false;
      active = false;
      if (cancel) writeBack(group, idx, start);
      return !cancel && valid.some((v, i) => v !== start[i]);
    }
  };
}

// A failed step never changes the original constraint, points, or radii.
export function updateConstraintValue(sketch, constraintId, nextValue, steps = 8, { preserveShape = false } = {}) {
  const started = performance.now();
  const { groups, invalid } = partitionSketch(sketch);
  if (invalid) return failure(invalid);
  const group = groups.find(g => g.constraints.some(c => c.id === constraintId));
  if (!group) return { ...failure(), status: 'missing' };
  const draft = cloneSketch(group);
  const c = draft.constraints.find(item => item.id === constraintId);
  if (!['angle', 'radius', 'length', 'chord', 'sagitta', 'diagonal'].includes(c.type) || !Number.isFinite(nextValue) ||
      (c.type === 'angle' ? nextValue < 0 || nextValue > Math.PI : nextValue <= 0)) return failure([constraintId]);
  const prev = c.value, idx = buildIndex(draft);
  const count = Number.isFinite(steps) ? Math.max(1, Math.min(20, Math.trunc(steps))) : 8;
  let result, iterations = 0;
  for (let i = 1; i <= count; i++) {
    c.value = i === count ? nextValue : prev + (nextValue - prev) * (i / count);
    // Only the final accepted geometry needs a rank estimate.
    result = solveGroup(draft, idx, { softAnchor: !preserveShape, preserveShape, maxIter: 40 }, null, i < count);
    iterations += result.iterations;
    if (!result.converged) break;
  }
  if (result.converged) {
    writeBack(group, idx, idx.params);
    group.constraints.find(item => item.id === constraintId).value = nextValue;
  } else if (!result.conflicts.includes(constraintId)) result.conflicts.push(constraintId);
  return { ...result, iterations, elapsedMs: performance.now() - started };
}

// Topology changes (including trims) are staged before entering undo history.
export function trySketchEdit(sketch, edit) {
  const draft = cloneSketch(sketch);
  if (edit(draft) === false) return failure();
  const result = solveSketch(draft, { softAnchor: true });
  if (result.converged) Object.assign(sketch, draft);
  return result;
}

// Gradi di libertà interni, senza traslazioni e rotazione dell'intero gruppo.
// H/V fissa la rotazione; un solo punto fisso lascia ruotare attorno a sé.
function rigidFreedom(group, idx) {
  const pins = [...idx.pins.values()];
  const aligned = group.constraints.some(c => ['horizontal', 'vertical', 'chordH', 'chordV'].includes(c.type));
  const distinct = pins.some(p => Math.hypot(p.x - pins[0].x, p.y - pins[0].y) > MIN_SPAN);
  return (pins.length ? 0 : 2) + (aligned || distinct || group.points.length < 2 ? 0 : 1);
}

export function networkRank(group) {
  const idx = buildIndex(group);
  const system = buildSystem(group, idx, idx.params, {});
  if (!system) return null;
  const info = diagnostics(idx, system.rows);
  return { missing: Math.max(0, info.dof - rigidFreedom(group, idx)), rank: info.rank };
}

// Minimi quadrati vincolati. Ad ogni iterazione proiettiamo i gradienti delle
// osservazioni sullo spazio tangente ai vincoli esatti. Dopo il passo LM
// risolviamo di nuovo i soli vincoli esatti PRIMA di confrontare i costi.
// Lavora esclusivamente su un componente della copia di anteprima.
export function fitSurveyGroup(group, weighted) {
  const fixed = { ...group, constraints: group.constraints.filter(c => !weighted.has(c.id)) };
  const observations = group.constraints.filter(c => weighted.has(c.id));
  const idx = buildIndex(fixed);
  const { system: initial } = minimize(fixed, idx, {}, 80, TOLERANCE);
  if (!initial || initial.error > TOLERANCE) return false;
  if (!observations.length) {
    writeBack(group, idx, idx.params);
    return true;
  }
  const stepIndex = buildIndex(fixed);
  const read = () => {
    const rows = [];
    for (const c of observations) appendConstraintRows(rows, c, idx, idx.params);
    if (rows.length !== observations.length) return null;
    const cost = rows.reduce((sum, row) => sum + weighted.get(row.constraintId) * row.r ** 2, 0);
    return Number.isFinite(cost) ? { rows, cost } : null;
  };
  let current = read(), hard = initial, damping = 0.001;
  if (!current) return false;
  for (let iteration = 0; iteration < 80; iteration++) {
    const basis = [];
    diagnostics(idx, hard.rows, basis);
    const rows = current.rows.map(row => {
      const w = Math.sqrt(weighted.get(row.constraintId));
      const v = new Float64Array(idx.free.length);
      for (const [k, g] of row.grads) {
        const col = idx.column[k];
        if (col >= 0) v[col] += w * g;
      }
      projectFree(v, basis);
      return { r: row.r * w, grads: idx.free.map((k, i) => [k, v[i]]) };
    });
    assemble(stepIndex, rows);
    const gradient = Math.hypot(...stepIndex.rhs);
    if (gradient < 1e-7 * Math.max(1, Math.sqrt(current.cost))) {
      writeBack(group, idx, idx.params);
      return true;
    }
    const before = idx.params.slice();
    let accepted = false;
    for (let trial = 0; trial < 14; trial++) {
      if (dampedStep(stepIndex, damping)) {
        projectFree(stepIndex.step, basis);
        idx.params.set(before);
        idx.free.forEach((k, i) => { idx.params[k] += stepIndex.step[i]; });
        const projected = minimize(fixed, idx, {}, 32, TOLERANCE * 0.01).system;
        const candidate = projected && projected.error <= TOLERANCE && read();
        if (candidate && candidate.cost < current.cost) {
          current = candidate;
          hard = projected;
          damping = Math.max(1e-10, damping / 3);
          accepted = true;
          break;
        }
      }
      damping *= 5;
    }
    if (!accepted) return false;
  }
  return false;
}
