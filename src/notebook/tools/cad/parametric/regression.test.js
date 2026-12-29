import test from 'node:test';
import assert from 'node:assert/strict';
import * as m from './model.js';
import * as solver from './solver.js';
import { applyCornerFillet } from './fillet.js';

const { solveSketch, updateConstraintValue } = solver;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, `${a} vs ${b}`);
function chain(points) {
  const s = m.createSketch();
  for (const [i, [x, y]] of points.entries()) {
    m.addPoint(s, x, y, 'p' + i);
    if (i) m.addSegment(s, 'p' + (i - 1), 'p' + i, 's' + i);
  }
  return s;
}
function pin(s, i) {
  const { id, x, y } = s.points[i];
  return m.addConstraint(s, { type: 'fixed', p: id, x, y });
}

test('reopening a sketch cannot reuse a saved id', () => {
  const s = m.createSketch({ points: [{ id: 'p_1', x: 0, y: 0 }] });
  assert.notEqual(m.addPoint(s, 1, 1).id, 'p_1');
});

test('even a small impossible edit cannot move fixed coordinates or change the value', () => {
  const s = chain([[0, 0], [100, 0]]);
  pin(s, 0); pin(s, 1);
  const c = m.addConstraint(s, { type: 'length', seg: 's1', value: 100 });
  const original = structuredClone(s);
  const r = updateConstraintValue(s, c.id, 100.5, 10);
  assert.equal(r.status, 'conflict');
  assert.ok(r.conflicts.includes(c.id));
  assert.deepEqual(s, original);
  assert.ok(solveSketch(s).redundantIds.includes(c.id));
});

test('degenerate geometry and dangling constraints never count as satisfied', () => {
  for (const seg of ['s1', 'ghost']) {
    const s = chain([[0, 0], [0, 0]]);
    m.addConstraint(s, { type: 'length', seg, value: 100 });
    assert.equal(solveSketch(s).converged, false);
  }
  const s = chain([[0, 0], [3, 4]]);
  const c = m.addConstraint(s, { type: 'length', seg: 's1', value: 5 });
  for (const value of [NaN, Infinity, -2, 0]) {
    assert.equal(updateConstraintValue(s, c.id, value).converged, false);
    assert.equal(c.value, 5);
  }
});

test('the inner angle is invariant under reversing either segment', () => {
  for (const mask of [0, 1, 2, 3]) {
    const s = chain([[0, 0], [100, 0], [150, -50 * Math.sqrt(3)]]);
    s.segments.forEach((g, i) => { if (mask & (1 << i)) [g.p1, g.p2] = [g.p2, g.p1]; });
    const a = m.segmentAngle(s, ...s.segments);
    near(a, 2 * Math.PI / 3);
    const before = structuredClone(s.points);
    m.addConstraint(s, { type: 'angle', segA: 's1', segB: 's2', value: a });
    assert.ok(solveSketch(s).converged);
    assert.deepEqual(s.points, before);
  }
});

test('exactly orthogonal or parallel starting positions do not stall the solver', () => {
  for (const type of ['parallel', 'perpendicular']) {
    const s = chain([[0, 0], [100, 0]]);
    m.addPoint(s, 0, 50, 'p2');
    m.addPoint(s, type === 'parallel' ? 0 : 80, type === 'parallel' ? 130 : 50, 'p3');
    m.addSegment(s, 'p2', 'p3', 's2');
    pin(s, 0); pin(s, 1);
    m.addConstraint(s, { type, segA: 's1', segB: 's2' });
    assert.ok(solveSketch(s).converged);
    near(Math.abs(Math.cos(m.segmentAngle(s, ...s.segments))), type === 'parallel' ? 1 : 0);
  }
});

test('a fillet stays circular with a free radius, even after dragging', () => {
  const s = chain([[0, 0], [100, 0], [100, 100]]);
  pin(s, 0);
  m.addConstraint(s, { type: 'horizontal', seg: 's1' });
  m.addConstraint(s, { type: 'vertical', seg: 's2' });
  const { arc } = applyCornerFillet(s, 's1', 's2', 20);
  m.removeConstraint(s, s.constraints.find(c => c.type === 'radius').id);
  assert.ok(solveSketch(s, { drag: { pointId: arc.p1, x: 40, y: 0, weight: 0.16 } }).converged);
  for (const p of [arc.p1, arc.p2]) near(m.segmentLength(s, { p1: p, p2: arc.cx }), arc.r);
});

test('a failed structural edit rolls back pins, constraints and geometry together', () => {
  const s = chain([[0, 0], [40, 20]]);
  pin(s, 0); pin(s, 1);
  const original = structuredClone(s);
  const r = solver.trySketchEdit(s, draft => m.addConstraint(draft, { type: 'horizontal', seg: 's1' }));
  assert.equal(r.status, 'conflict');
  assert.deepEqual(s, original);
  assert.ok(solver.trySketchEdit(s, draft => m.removeConstraint(draft, draft.constraints[1].id)).converged);
  assert.ok(solver.trySketchEdit(s, draft => m.addConstraint(draft, { type: 'horizontal', seg: 's1' })).converged);
  near(s.points[1].y, 0);
});

test('one drag processes only its connected group, supports cancel and rejects stale updates', () => {
  const s = chain([[0, 0], [100, 0]]);
  pin(s, 0);
  m.addConstraint(s, { type: 'length', seg: 's1', value: 100 });
  for (let i = 0; i < 40; i++) {
    const a = m.addPoint(s, 200, i * 20), b = m.addPoint(s, 300, i * 20);
    const seg = m.addSegment(s, a.id, b.id);
    m.addConstraint(s, { type: 'horizontal', seg: seg.id });
  }
  const original = structuredClone(s);
  assert.equal(solver.beginSketchDrag(s, 'p0'), null);
  const drag = solver.beginSketchDrag(s, 'p1');
  assert.equal(drag.component.points.length, 2);
  for (let i = 0; i < 40; i++) {
    const result = drag.move(80, i * 2);
    assert.ok(result.converged);
    assert.equal(result.dof, 1);
    near(m.segmentLength(s, s.segments[0]), 100);
  }
  assert.ok(s.points[1].y > 60);
  assert.deepEqual(s.points.slice(2), original.points.slice(2));
  const last = structuredClone(s);
  assert.equal(drag.move(NaN, 50).converged, false);
  assert.deepEqual(s, last);
  drag.finish(true);
  assert.deepEqual(s, original);
  assert.equal(drag.move(0, 100).converged, false);
  assert.deepEqual(s, original);
});

test('coincidence and relational constraints join groups, removal splits them again', () => {
  const s = chain([[0, 0], [100, 0]]);
  m.addPoint(s, 100, 0, 'b'); m.addPoint(s, 100, 100, 'c');
  m.addSegment(s, 'b', 'c', 's2');
  for (const link of [{ type: 'coincident', p1: 'p1', p2: 'b' },
    { type: 'perpendicular', segA: 's1', segB: 's2' }]) {
    const c = m.addConstraint(s, link);
    assert.equal(solver.beginSketchDrag(s, 'p1').component.points.length, 4);
    m.removeConstraint(s, c.id);
    assert.equal(solver.beginSketchDrag(s, 'p1').component.points.length, 2);
  }
});

test('dry runs and failure of a second group never commit changes in the first', () => {
  const s = chain([[0, 0], [80, 40]]);
  m.addConstraint(s, { type: 'horizontal', seg: 's1' });
  const before = structuredClone(s);
  assert.ok(solveSketch(s, { dryRun: true }).converged);
  assert.deepEqual(s, before);
  m.addPoint(s, 0, 100, 'a'); m.addPoint(s, 100, 100, 'b');
  m.addSegment(s, 'a', 'b', 's2');
  pin(s, 2); pin(s, 3);
  m.addConstraint(s, { type: 'vertical', seg: 's2' });
  const original = structuredClone(s);
  assert.equal(solveSketch(s).status, 'conflict');
  assert.deepEqual(s, original);
});

test('an oversized fillet cannot alter the sketch, and filleting a pinned corner preserves the pin as a virtual corner', () => {
  const s = chain([[0, 0], [100, 0], [100, 100]]);
  const original = structuredClone(s);
  assert.equal(applyCornerFillet(s, 's1', 's2', 150), null);
  assert.deepEqual(s, original);
  pin(s, 1);
  m.addConstraint(s, { type: 'horizontal', seg: 's1' });
  m.addConstraint(s, { type: 'vertical', seg: 's2' });
  const res = applyCornerFillet(s, 's1', 's2', 20);
  assert.ok(res);
  const corner = m.getPoint(s, 'p1');
  assert.ok(corner && corner.virtual);
  assert.ok(s.constraints.some(c => c.type === 'fixed' && c.p === 'p1'));
  const solved = solveSketch(s);
  assert.equal(solved.status, 'ok');
  near(corner.x, 100);
  near(corner.y, 0);
  const radC = s.constraints.find(c => c.type === 'radius');
  assert.ok(updateConstraintValue(s, radC.id, 30).converged);
  near(corner.x, 100);
  near(corner.y, 0);
  near(m.getPoint(s, res.arc.p1).x, 70);
  near(m.getPoint(s, res.arc.p2).y, 30);
});

test('filleting the pinned anchor corner of the sample L-bracket stays full-rank with zero dof', () => {
  const s = m.createSampleBracketSketch(180, 400);
  const res = applyCornerFillet(s, 's0', 's5', 24);
  assert.ok(res);
  const solved = solveSketch(s);
  assert.equal(solved.status, 'ok');
  assert.equal(solved.dof, 0);
  const p0 = m.getPoint(s, 'p0');
  assert.ok(p0.virtual);
  near(p0.x, 180);
  near(p0.y, 400);
  const radC = s.constraints.find(c => c.type === 'radius');
  assert.ok(updateConstraintValue(s, radC.id, 36).converged);
  near(p0.x, 180);
  near(p0.y, 400);
  near(m.getPoint(s, res.arc.p1).x, 216);
  near(m.getPoint(s, res.arc.p2).y, 364);
});

test('a redundant relation is attributed to the later constraint', () => {
  const s = chain([[0, 0], [80, 0]]);
  pin(s, 0);
  m.addConstraint(s, { type: 'horizontal', seg: 's1' });
  const duplicate = m.addConstraint(s, { type: 'horizontal', seg: 's1' });
  const result = solveSketch(s);
  assert.equal(result.status, 'redundant');
  assert.deepEqual(result.redundantIds, [duplicate.id]);
  assert.equal(result.dof, 1);
});

test('incompatible directions cannot be satisfied by collapsing a segment', () => {
  const s = chain([[0, 0], [100, 10]]);
  m.addConstraint(s, { type: 'horizontal', seg: 's1' });
  m.addConstraint(s, { type: 'vertical', seg: 's1' });
  const before = structuredClone(s);
  assert.equal(solveSketch(s).converged, false);
  assert.deepEqual(s, before);
});

test('a rejected radius edit preserves the complete arc and constraints', () => {
  const s = chain([[0, 0], [100, 0], [100, 100]]);
  const { arc } = applyCornerFillet(s, 's1', 's2', 20);
  const c = s.constraints.find(x => x.type === 'radius');
  for (const id of [arc.cx, arc.p1, arc.p2]) pin(s, s.points.findIndex(p => p.id === id));
  const before = structuredClone(s);
  assert.equal(updateConstraintValue(s, c.id, 25).status, 'conflict');
  assert.deepEqual(s, before);
});

test('a closed loop keeps nonlocal couplings in the band during repeated solves', () => {
  const s = m.createSampleBracketSketch();
  const c = s.constraints.find(x => x.type === 'length' && x.seg === 's0');
  for (const value of [320, 180, 405, 260]) {
    const result = updateConstraintValue(s, c.id, value);
    assert.ok(result.converged);
    assert.equal(result.dof, 0);
    for (const d of s.constraints.filter(x => x.type === 'length')) {
      near(m.segmentLength(s, m.getSegment(s, d.seg)), d.value);
    }
    assert.deepEqual([s.points[0].x, s.points[0].y], [180, 400]);
  }
});
