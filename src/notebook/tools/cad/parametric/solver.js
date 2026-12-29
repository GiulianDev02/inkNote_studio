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

const ANGLE_SCALE = 100; // bilancia errori in radianti (~0.01) con pixel/mm (~1)
const EPS = 1e-9;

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
  return { pointIdx, segMap, arcMap, arcRadiusIdx, params };
}

function writeBack(sketch, idx, params) {
  for (const p of sketch.points) {
    const i = idx.pointIdx.get(p.id);
    p.x = params[i];
    p.y = params[i + 1];
  }
  for (const a of sketch.arcs) {
    const i = idx.arcRadiusIdx.get(a.id);
    a.r = Math.max(1e-3, params[i]);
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
  let d = diff;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

/**
 * Calcola tutte le righe di residuo e derivate analitiche per un vincolo.
 * Ogni riga è `{ r, grads: Array<[paramIndex, derivative]>, w, hard, constraintId }`.
 */
function appendConstraintRows(rows, c, idx, params, weight = 1, hard = true) {
  const cid = c.id || null;
  const push = (r, grads, w = weight) => {
    rows.push({ r: r * w, grads: grads.map(([k, v]) => [k, v * w]), raw: r, w, hard, constraintId: cid });
  };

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

  if (c.type === 'length') {
    const ep = segEndpoints(idx, c.seg);
    if (!ep) return;
    const dx = params[ep.i2] - params[ep.i1];
    const dy = params[ep.i2 + 1] - params[ep.i1 + 1];
    const len = Math.hypot(dx, dy);
    if (len < EPS) return;
    const nx = dx / len, ny = dy / len;
    push(len - c.value, [[ep.i1, -nx], [ep.i1 + 1, -ny], [ep.i2, nx], [ep.i2 + 1, ny]]);
    return;
  }

  if (c.type === 'parallel' || c.type === 'perpendicular') {
    const a = segEndpoints(idx, c.segA);
    const b = segEndpoints(idx, c.segB);
    if (!a || !b) return;
    const ax = params[a.i2] - params[a.i1], ay = params[a.i2 + 1] - params[a.i1 + 1];
    const bx = params[b.i2] - params[b.i1], by = params[b.i2 + 1] - params[b.i1 + 1];
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (la < EPS || lb < EPS) return;
    const uax = ax / la, uay = ay / la;
    const ubx = bx / lb, uby = by / lb;
    const invLa = 1 / la, invLb = 1 / lb;
    // Derivata vettore unitario u lungo il proprio segmento
    const dUax = (1 - uax * uax) * invLa, dUay_x = (-uax * uay) * invLa;
    const dUay = (1 - uay * uay) * invLa;
    const dUbx = (1 - ubx * ubx) * invLb, dUby_x = (-ubx * uby) * invLb;
    const dUby = (1 - uby * uby) * invLb;

    if (c.type === 'parallel') {
      const r = (uax * uby - uay * ubx) * ANGLE_SCALE;
      const gAx = (dUax * uby - dUay_x * ubx) * ANGLE_SCALE;
      const gAy = (dUay_x * uby - dUay * ubx) * ANGLE_SCALE;
      const gBx = (uax * dUby_x - uay * dUbx) * ANGLE_SCALE;
      const gBy = (uax * dUby - uay * dUby_x) * ANGLE_SCALE;
      push(r, [
        [a.i1, -gAx], [a.i1 + 1, -gAy], [a.i2, gAx], [a.i2 + 1, gAy],
        [b.i1, -gBx], [b.i1 + 1, -gBy], [b.i2, gBx], [b.i2 + 1, gBy]
      ]);
    } else {
      const r = (uax * ubx + uay * uby) * ANGLE_SCALE;
      const gAx = (dUax * ubx + dUay_x * uby) * ANGLE_SCALE;
      const gAy = (dUay_x * ubx + dUay * uby) * ANGLE_SCALE;
      const gBx = (uax * dUbx + uay * dUby_x) * ANGLE_SCALE;
      const gBy = (uax * dUby_x + uay * dUby) * ANGLE_SCALE;
      push(r, [
        [a.i1, -gAx], [a.i1 + 1, -gAy], [a.i2, gAx], [a.i2 + 1, gAy],
        [b.i1, -gBx], [b.i1 + 1, -gBy], [b.i2, gBx], [b.i2 + 1, gBy]
      ]);
    }
    return;
  }

  if (c.type === 'angle') {
    const a = segEndpoints(idx, c.segA);
    const b = segEndpoints(idx, c.segB);
    if (!a || !b) return;
    // Se i segmenti condividono un vertice, usa i raggi uscenti dal vertice
    let a1 = a.i1, a2 = a.i2, b1 = b.i1, b2 = b.i2;
    if (a.seg.p2 === b.seg.p1) { a1 = a.i2; a2 = a.i1; b1 = b.i1; b2 = b.i2; }
    else if (a.seg.p2 === b.seg.p2) { a1 = a.i2; a2 = a.i1; b1 = b.i2; b2 = b.i1; }
    else if (a.seg.p1 === b.seg.p2) { a1 = a.i1; a2 = a.i2; b1 = b.i2; b2 = b.i1; }

    const ax = params[a2] - params[a1], ay = params[a2 + 1] - params[a1 + 1];
    const bx = params[b2] - params[b1], by = params[b2 + 1] - params[b1 + 1];
    const la2 = ax * ax + ay * ay, lb2 = bx * bx + by * by;
    if (la2 < EPS || lb2 < EPS) return;

    const angA = Math.atan2(ay, ax);
    const angB = Math.atan2(by, bx);
    const signed = normalizeAngleDiff(angB - angA);
    // Rispetta il verso corrente se il vincolo non forza un segno esplicito
    const targetSign = c.sign != null ? c.sign : (signed >= 0 ? 1 : -1);
    const diff = normalizeAngleDiff(signed - targetSign * Math.abs(c.value));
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
    const arc = idx.arcMap.get(c.arc);
    if (!arc) return;
    const ic = idx.pointIdx.get(arc.cx);
    const ip1 = idx.pointIdx.get(arc.p1);
    const ip2 = idx.pointIdx.get(arc.p2);
    const ir = idx.arcRadiusIdx.get(arc.id);
    if (ic === undefined || ip1 === undefined || ip2 === undefined || ir === undefined) return;
    // Raggio fissato esplicitamente
    if (Number.isFinite(c.value)) {
      push(params[ir] - c.value, [[ir, 1]]);
    }
    // Coerenza geometrica centro-estremi arco
    for (const ip of [ip1, ip2]) {
      const dx = params[ip] - params[ic];
      const dy = params[ip + 1] - params[ic + 1];
      const d = Math.hypot(dx, dy);
      if (d < EPS) continue;
      const nx = dx / d, ny = dy / d;
      push(d - params[ir], [[ip, nx], [ip + 1, ny], [ic, -nx], [ic + 1, -ny], [ir, -1]]);
    }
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
  }
}

function buildSystem(sketch, idx, params, options) {
  const rows = [];
  for (const c of sketch.constraints) {
    appendConstraintRows(rows, c, idx, params, 1, true);
  }
  // Ancoraggio morbido sul primo punto se non è già fissato esplicitamente
  const hasExplicitFixed = sketch.constraints.some(c => c.type === 'fixed' && c.p === sketch.anchorPointId);
  if (options.softAnchor && sketch.anchorPointId && !hasExplicitFixed && options.drag?.pointId !== sketch.anchorPointId) {
    const i = idx.pointIdx.get(sketch.anchorPointId);
    const pt = sketch.points.find(p => p.id === sketch.anchorPointId);
    if (i !== undefined && pt) {
      const w = 0.08;
      rows.push({ r: (params[i] - pt.x) * w, grads: [[i, w]], raw: 0, w, hard: false, constraintId: null });
      rows.push({ r: (params[i + 1] - pt.y) * w, grads: [[i + 1, w]], raw: 0, w, hard: false, constraintId: null });
    }
  }
  // Vincolo morbido per il trascinamento interattivo (stile SolveSpace)
  if (options.drag) {
    const { pointId, x, y, weight = 0.12 } = options.drag;
    const i = idx.pointIdx.get(pointId);
    if (i !== undefined) {
      rows.push({ r: (params[i] - x) * weight, grads: [[i, weight]], raw: 0, w: weight, hard: false, constraintId: null });
      rows.push({ r: (params[i + 1] - y) * weight, grads: [[i + 1, weight]], raw: 0, w: weight, hard: false, constraintId: null });
    }
  }
  return rows;
}

/**
 * Risoluzione sistema lineare denso Ax = b con eliminazione gaussiana + pivoting parziale.
 */
function solveLinear(A, b, n) {
  const M = new Array(n);
  for (let i = 0; i < n; i++) {
    M[i] = new Float64Array(n + 1);
    M[i].set(A[i]);
    M[i][n] = b[i];
  }
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxVal) { maxVal = v; pivotRow = r; }
    }
    if (maxVal < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = M[col]; M[col] = M[pivotRow]; M[pivotRow] = tmp;
    }
    const pv = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / pv;
      if (Math.abs(f) < 1e-15) continue;
      for (let k = col; k <= n; k++) M[r][k] -= f * M[col][k];
    }
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i][n];
    for (let k = i + 1; k < n; k++) sum -= M[i][k] * x[k];
    x[i] = sum / M[i][i];
  }
  return x;
}

function estimateRank(rows, n, tol = 1e-5) {
  const hardRows = rows.filter(r => r.hard);
  const m = hardRows.length;
  if (m === 0 || n === 0) return { rank: 0, equations: m };
  const M = hardRows.map(row => {
    const arr = new Float64Array(n);
    for (const [k, v] of row.grads) arr[k] += v;
    return arr;
  });
  let rank = 0;
  for (let col = 0; col < n && rank < m; col++) {
    let pivot = rank;
    let best = Math.abs(M[rank][col]);
    for (let r = rank + 1; r < m; r++) {
      const v = Math.abs(M[r][col]);
      if (v > best) { best = v; pivot = r; }
    }
    if (best < tol) continue;
    const tmp = M[rank]; M[rank] = M[pivot]; M[pivot] = tmp;
    const pv = M[rank][col];
    for (let k = col; k < n; k++) M[rank][k] /= pv;
    for (let r = rank + 1; r < m; r++) {
      const f = M[r][col];
      if (Math.abs(f) < 1e-12) continue;
      for (let k = col; k < n; k++) M[r][k] -= f * M[rank][k];
    }
    rank++;
  }
  return { rank, equations: m };
}

function evalCost(rows, onlyHard = false) {
  let sum = 0;
  for (const row of rows) {
    if (onlyHard && !row.hard) continue;
    sum += row.r * row.r;
  }
  return 0.5 * sum;
}

function maxHardResidual(rows) {
  let m = 0;
  for (const row of rows) {
    if (!row.hard) continue;
    const v = Math.abs(row.r);
    if (v > m) m = v;
  }
  return m;
}

/**
 * Risolve i vincoli dello schizzo **sul posto** (o senza alterare se `dryRun: true`).
 * Restituisce stato, conflitti, gradi di libertà stimati e tempo impiegato.
 */
export function solveSketch(sketch, options = {}) {
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const maxIter = options.maxIter ?? 45;
  const tol = options.tol ?? 1e-3;
  const idx = buildIndex(sketch);
  const n = idx.params.length;
  const params = Float64Array.from(idx.params);
  let lambda = 1e-3;
  let iterations = 0;

  if (n > 0) {
    for (let iter = 0; iter < maxIter; iter++) {
      iterations = iter + 1;
      const rows = buildSystem(sketch, idx, params, options);
      if (rows.length === 0) break;
      const hardErr = maxHardResidual(rows);
      const cost = evalCost(rows, false);
      if (hardErr < tol && !options.drag) break;

      // Assembla J^T J e -J^T r
      const JTJ = Array.from({ length: n }, () => new Float64Array(n));
      const JTr = new Float64Array(n);
      for (const row of rows) {
        const g = row.grads;
        for (let a = 0; a < g.length; a++) {
          const [ia, va] = g[a];
          JTr[ia] -= va * row.r;
          for (let b = 0; b < g.length; b++) {
            const [ib, vb] = g[b];
            JTJ[ia][ib] += va * vb;
          }
        }
      }

      let accepted = false;
      for (let attempt = 0; attempt < 8; attempt++) {
        const A = JTJ.map((row, i) => {
          const copy = new Float64Array(row);
          copy[i] += lambda * (copy[i] > 1e-6 ? copy[i] : 1);
          return copy;
        });
        const step = solveLinear(A, JTr, n);
        if (!step) {
          lambda *= 10;
          continue;
        }
        const stepNorm = Math.hypot(...step);
        const trial = Float64Array.from(params);
        for (let i = 0; i < n; i++) trial[i] += step[i];
        const trialRows = buildSystem(sketch, idx, trial, options);
        const trialCost = evalCost(trialRows, false);
        if (trialCost < cost - 1e-12) {
          params.set(trial);
          lambda = Math.max(1e-7, lambda * 0.35);
          accepted = true;
          if (stepNorm < 1e-5 && maxHardResidual(trialRows) < tol) iter = maxIter;
          break;
        }
        lambda = Math.min(1e7, lambda * 5);
      }
      if (!accepted) break;
    }

    // Fase 2 (solo durante drag): proiezione esatta sui vincoli rigidi
    // senza la molla del cursore, così lunghezze e angoli restano esatti!
    if (options.drag) {
      const hardOpts = { ...options, drag: null, softAnchor: false };
      let pLambda = 1e-3;
      for (let iter = 0; iter < 18; iter++) {
        const rows = buildSystem(sketch, idx, params, hardOpts);
        if (maxHardResidual(rows) < tol) break;
        const cost = evalCost(rows, true);
        const JTJ = Array.from({ length: n }, () => new Float64Array(n));
        const JTr = new Float64Array(n);
        for (const row of rows) {
          const g = row.grads;
          for (let a = 0; a < g.length; a++) {
            const [ia, va] = g[a];
            JTr[ia] -= va * row.r;
            for (let b = 0; b < g.length; b++) {
              const [ib, vb] = g[b];
              JTJ[ia][ib] += va * vb;
            }
          }
        }
        let ok = false;
        for (let attempt = 0; attempt < 6; attempt++) {
          const A = JTJ.map((row, i) => {
            const copy = new Float64Array(row);
            copy[i] += pLambda * (copy[i] > 1e-6 ? copy[i] : 1);
            return copy;
          });
          const step = solveLinear(A, JTr, n);
          if (!step) { pLambda *= 10; continue; }
          const trial = Float64Array.from(params);
          for (let i = 0; i < n; i++) trial[i] += step[i];
          const trialCost = evalCost(buildSystem(sketch, idx, trial, hardOpts), true);
          if (trialCost < cost - 1e-12) {
            params.set(trial);
            pLambda = Math.max(1e-7, pLambda * 0.35);
            ok = true;
            break;
          }
          pLambda = Math.min(1e7, pLambda * 5);
        }
        if (!ok) break;
      }
    }
  }

  const finalRows = buildSystem(sketch, idx, params, options);
  const { rank, equations } = estimateRank(finalRows, n);
  const conflictSet = new Set();
  for (const row of finalRows) {
    if (row.hard && row.constraintId && Math.abs(row.r) > Math.max(tol * 20, 0.25)) {
      conflictSet.add(row.constraintId);
    }
  }
  const hardErr = maxHardResidual(finalRows);
  const converged = conflictSet.size === 0 && hardErr < Math.max(tol * 20, 0.25);
  const redundant = converged && equations > rank;
  const dof = Math.max(0, n - rank);

  if (!options.dryRun && (converged || options.applyPartial)) {
    writeBack(sketch, idx, params);
  }
  const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - start;
  return {
    status: !converged ? 'conflict' : (redundant ? 'redundant' : 'ok'),
    converged,
    redundant,
    dof,
    rank,
    equations,
    maxError: hardErr,
    conflicts: [...conflictSet],
    iterations,
    elapsedMs
  };
}

/**
 * Aggiorna il valore di una quota (lunghezza, angolo o raggio) procedendo
 * a piccoli passi (continuazione) per ridurre drasticamente i ribaltamenti.
 * In caso di conflitto mantiene intatta l'ultima geometria valida!
 */
export function updateConstraintValue(sketch, constraintId, nextValue, steps = 8) {
  const c = sketch.constraints.find(item => item.id === constraintId);
  if (!c) return { status: 'missing', converged: false, conflicts: [] };
  const prevValue = c.value;
  const backupPoints = sketch.points.map(p => ({ ...p }));
  const backupArcs = sketch.arcs.map(a => ({ ...a }));
  const numSteps = Math.max(1, Math.min(20, steps));
  let result = null;

  for (let i = 1; i <= numSteps; i++) {
    const t = i / numSteps;
    c.value = prevValue + (nextValue - prevValue) * t;
    result = solveSketch(sketch, { softAnchor: true, maxIter: 40 });
    if (!result.converged) {
      // Blocco morbido: ripristina la geometria precedente e segnala i conflitti
      c.value = prevValue;
      for (let k = 0; k < sketch.points.length; k++) {
        sketch.points[k].x = backupPoints[k].x;
        sketch.points[k].y = backupPoints[k].y;
      }
      for (let k = 0; k < sketch.arcs.length; k++) {
        sketch.arcs[k].r = backupArcs[k].r;
      }
      return result;
    }
  }
  return result;
}
