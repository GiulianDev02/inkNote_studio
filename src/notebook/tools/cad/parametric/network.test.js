import test from 'node:test';
import assert from 'node:assert/strict';
import { addConstraint, addPoint, addSegment, cloneSketch, createSketch, getPoint, segmentLength } from './model.js';
import { networkReadings, networkStats, adjustNetwork, rescaleControls, setDiagonal, diagonalWritingScene } from './network.js';
import { partitionSketch } from './components.js';
import { solveSketch, trySketchEdit } from './solver.js';
import { canCalibrate, extendWriting } from './measurements.js';
import { closedRooms } from './rooms.js';
import { addWall } from './wall-arc.js';
import { applyCornerFillet } from './fillet.js';

const near = (x, y, tol = 1e-5) => assert.ok(Math.abs(x - y) < tol, x + ' ≠ ' + y);
function room() {
  const s = createSketch();
  const ids = [[0, 0], [400, 0], [400, 300], [0, 300]].map(([x, y]) => addPoint(s, x, y).id);
  ids.forEach((p, i) => {
    const seg = addSegment(s, p, ids[(i + 1) % 4]);
    addConstraint(s, { type: 'length', seg: seg.id, value: segmentLength(s, seg) });
  });
  return s;
}
const pair = (s, i = 0) => ({ p1: s.points[i].id, p2: s.points[i + 2].id });
function sample() {
  const s = room();
  setDiagonal(s, pair(s), 500, 1);
  setDiagonal(s, pair(s, 1), 503, 1);
  return s;
}

test('quattro lati non determinano il vano; una diagonale fissa lo triangola senza aggiungere muri', () => {
  const s = room();
  assert.equal(networkStats(s).missing, 1);
  assert.ok(trySketchEdit(s, d => setDiagonal(d, pair(s), 480, 0)).converged);
  near(segmentLength(s, pair(s)), 480);
  assert.equal(networkStats(s).missing, 0);
  assert.equal(s.segments.length, 4);
  near(closedRooms(s)[0].perimeter, 1400);
  const original = cloneSketch(s);
  assert.ok(!trySketchEdit(s, d => setDiagonal(d, pair(s, 1), 600, 0)).converged);
  assert.deepEqual(s, original);
});

test('sovrabbondanza: con i lati esatti le due diagonali rispettano la legge del parallelogramma', () => {
  const s = sample(), before = cloneSketch(s);
  assert.equal(networkStats(s).missing, 1);
  const r = adjustNetwork(s);
  assert.deepEqual(s, before);
  assert.equal(r.missing, 0);
  assert.equal(r.redundancy, 1);
  assert.equal(r.count, 2);
  const rows = networkReadings(r.draft);
  for (const row of rows.slice(0, 4)) near(row.residual, 0);
  const k = Math.sqrt(500000 / (500 ** 2 + 503 ** 2));
  near(rows[4].actual, 500 * k);
  near(rows[5].actual, 503 * k);
  near(r.max, 503 * (1 - k));
  near(r.rms, Math.hypot(500, 503) * (1 - k) / Math.SQRT2);
  assert.ok(solveSketch(r.draft).converged);
  const repeat = adjustNetwork(r.draft);
  near(repeat.rms, r.rms);
  assert.deepEqual(networkReadings(repeat.draft).slice(-2).map(row => row.observed), [500, 503]);
});

test('letture ripetute della stessa distanza: media pesata, controllo esterno indipendente', () => {
  const s = createSketch();
  const p1 = addPoint(s, 0, 0).id, p2 = addPoint(s, 100, 0).id;
  addConstraint(s, { type: 'fixed', p: p1, x: 0, y: 0 });
  for (const [value, weight] of [[100, 4], [105, 1], [190, -1]]) setDiagonal(s, { p1, p2 }, value, weight);
  assert.equal(partitionSketch(s).groups.length, 2);
  const fit = adjustNetwork(s);
  assert.equal(fit.count, 2);
  assert.equal(fit.redundancy, 1);
  near(fit.rms, 2);
  near(fit.max, 4);
  near(getPoint(fit.draft, p1).x, 0);
  near(getPoint(fit.draft, p2).x, 101);
  near(networkReadings(fit.draft)[2].residual, -89);
  const reverse = cloneSketch(s);
  reverse.constraints.reverse();
  near(segmentLength(adjustNetwork(reverse).draft, { p1, p2 }), 101);
});

test('un controllo non collega componenti, non blocca un trascinamento e non entra nel rango', () => {
  const s = room();
  const stats = networkStats(s);
  setDiagonal(s, pair(s), 542, -1);
  assert.deepEqual(networkStats(s), stats);
  const fit = adjustNetwork(s);
  assert.equal(fit.count, 0);
  assert.deepEqual(fit.draft.points, s.points);
  near(networkReadings(fit.draft).at(-1).residual, -42);
  assert.ok(solveSketch(s, { drag: { pointId: s.points[2].id, x: 430, y: 290 } }).converged);
  assert.ok(Math.abs(networkReadings(s).at(-1).residual + 42) > 1);
});

test('compensazione estesa ai lati, ritorno ai valori rilevati e conflitto atomico', () => {
  const s = sample();
  const sides = s.constraints.slice(0, 4).map(c => [c.id, { weight: 1 }]);
  const fit = adjustNetwork(s, new Map(sides));
  assert.equal(fit.count, 6);
  assert.equal(fit.redundancy, 1);
  near(networkReadings(fit.draft)[0].actual, 400.6009, 0.0001);
  const locked = adjustNetwork(fit.draft, new Map(sides.map(([id]) => [id, { weight: 0 }])));
  near(networkReadings(locked.draft)[0].actual, 400);
  const before = cloneSketch(fit.draft);
  assert.equal(adjustNetwork(fit.draft, new Map(s.constraints.map(c => [c.id, { weight: 0 }]))), null);
  assert.deepEqual(fit.draft, before);
});

test('gli allineamenti, le quote fisse e i punti fissati prevalgono su misure incompatibili', () => {
  const s = sample();
  addConstraint(s, { type: 'horizontal', seg: s.segments[0].id });
  addConstraint(s, { type: 'vertical', seg: s.segments[1].id });
  addConstraint(s, { type: 'fixed', p: s.points[0].id, x: 0, y: 0 });
  const result = adjustNetwork(s);
  assert.equal(result.redundancy, 2);
  near(result.max, 3);
  assert.deepEqual(result.draft.points, s.points);
  assert.equal(networkStats(result.draft).missing, 0);
});

test('diagonale: selezione manoscritta, scala e rifiuto delle letture non valide', () => {
  const s = room();
  s.constraints = [];
  assert.ok(canCalibrate(s));
  const d = pair(s);
  for (const v of [0, -2, Infinity, NaN]) assert.ok(!setDiagonal(s, d, v, 1));
  assert.ok(!setDiagonal(s, { p1: d.p1, p2: d.p1 }, 23, 1));
  assert.ok(setDiagonal(s, d, 5030, -1));
  assert.ok(canCalibrate(s));
  rescaleControls(s, 1, 10);
  near(networkReadings(s)[0].observed, 503);
  assert.ok(setDiagonal(s, d, 510, 1));
  assert.ok(!canCalibrate(s));
  const target = diagonalWritingScene(s, d);
  const job = extendWriting(target, null, { points: [{ x: 200, y: 130 }, { x: 200, y: 162 }] });
  assert.equal(job.seg.diagonal, d);
  assert.equal(extendWriting(target, null, { points: [{ x: 40, y: 400 }, { x: 40, y: 430 }] }), null);
});

test('superficie e perimetro di due vani con T, senza includere le diagonali', () => {
  const s = sample();
  const a = addPoint(s, 100, 0), b = addPoint(s, 100, 300);
  addSegment(s, a.id, b.id);
  addConstraint(s, { type: 'pointOnLine', p: a.id, seg: s.segments[0].id });
  addConstraint(s, { type: 'pointOnLine', p: b.id, seg: s.segments[2].id });
  const rooms = closedRooms(s).sort((a, b) => a.area - b.area);
  assert.deepEqual(rooms.map(r => [r.area, r.perimeter]), [[30000, 800], [90000, 1200]]);
  const open = room();
  open.segments.pop();
  assert.deepEqual(closedRooms(open), []);
});

test('superficie esatta per semicirconferenze in entrambi i versi e per raccordi', () => {
  for (const sign of [-1, 1]) {
    const s = createSketch();
    const a = addPoint(s, 0, 0), b = addPoint(s, 200, 0);
    addSegment(s, a.id, b.id);
    addWall(s, a.id, b.id, sign * 100);
    const [r] = closedRooms(s);
    near(r.area, 5000 * Math.PI);
    near(r.perimeter, 200 + 100 * Math.PI);
  }
  const s = room();
  s.constraints = [];
  assert.ok(applyCornerFillet(s, s.segments[0].id, s.segments[1].id, 20));
  const [r] = closedRooms(s);
  near(r.area, 120000 - 400 + 100 * Math.PI);
  near(r.perimeter, 1400 - 40 + 10 * Math.PI);
});
