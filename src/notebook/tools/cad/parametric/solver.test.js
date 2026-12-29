import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSketch, addPoint, addSegment, addConstraint, getPoint,
  segmentLength, segmentAngle, createSampleBracketSketch, createSampleAngleSketch,
  inferOrthogonalConstraint, mergePoints
} from './model.js';
import { solveSketch, updateConstraintValue } from './solver.js';
import { computeCornerFillet, applyCornerFillet } from './fillet.js';

const deg = rad => rad * 180 / Math.PI;

test('sample L-bracket converges accurately and quickly', () => {
  const sketch = createSampleBracketSketch(180, 400);
  const res = solveSketch(sketch);
  assert.equal(res.status, 'ok');
  assert.ok(res.elapsedMs < 50, `expected fast solve, got ${res.elapsedMs}ms`);
  assert.ok(Math.abs(segmentLength(sketch, sketch.segments[0]) - 260) < 0.05);
  assert.ok(Math.abs(segmentLength(sketch, sketch.segments[5]) - 220) < 0.05);
});

test('updateConstraintValue edits length with continuation and keeps anchor fixed', () => {
  const sketch = createSampleBracketSketch(180, 400);
  const lenC = sketch.constraints.find(c => c.type === 'length' && c.seg === 's0');
  const res = updateConstraintValue(sketch, lenC.id, 340, 8);
  assert.equal(res.status, 'ok');
  const p0 = getPoint(sketch, 'p0');
  assert.ok(Math.abs(p0.x - 180) < 0.05 && Math.abs(p0.y - 400) < 0.05);
  assert.ok(Math.abs(segmentLength(sketch, sketch.segments[0]) - 340) < 0.1);
  // Segmento s2 resta orizzontale e s1 verticale
  assert.ok(Math.abs(getPoint(sketch, 'p1').y - getPoint(sketch, 'p0').y) < 0.05);
  assert.ok(Math.abs(getPoint(sketch, 'p1').x - getPoint(sketch, 'p2').x) < 0.05);
});

test('angular constraint updates angle from 45° to 60° and 90° keeping lengths exact', () => {
  const sketch = createSampleAngleSketch(200, 380);
  const angC = sketch.constraints.find(c => c.type === 'angle');

  let res = updateConstraintValue(sketch, angC.id, 60 * Math.PI / 180, 6);
  assert.equal(res.status, 'ok');
  assert.ok(Math.abs(deg(segmentAngle(sketch, sketch.segments[0], sketch.segments[1])) - 60) < 0.15);
  assert.ok(Math.abs(segmentLength(sketch, sketch.segments[0]) - 260) < 0.1);
  assert.ok(Math.abs(segmentLength(sketch, sketch.segments[1]) - 250) < 0.1);

  res = updateConstraintValue(sketch, angC.id, 90 * Math.PI / 180, 6);
  assert.equal(res.status, 'ok');
  assert.ok(Math.abs(deg(segmentAngle(sketch, sketch.segments[0], sketch.segments[1])) - 90) < 0.15);
});

test('soft drag moves unconstrained vertex along circle without breaking length constraint', () => {
  const sketch = createSketch();
  const p0 = addPoint(sketch, 100, 300, 'p0');
  const p1 = addPoint(sketch, 220, 300, 'p1');
  const s0 = addSegment(sketch, p0.id, p1.id, 's0');
  addConstraint(sketch, { type: 'fixed', p: p0.id, x: 100, y: 300 });
  addConstraint(sketch, { type: 'length', seg: s0.id, value: 120 });

  // Trascina verso l'alto-destra fuori dalla circonferenza: la lunghezza deve restare 120
  const res = solveSketch(sketch, { drag: { pointId: p1.id, x: 250, y: 120, weight: 0.15 } });
  assert.equal(res.converged, true);
  assert.ok(Math.abs(segmentLength(sketch, s0) - 120) < 0.15);
  assert.ok(getPoint(sketch, 'p1').y < 240, 'expected dragged point to move upward');
});

test('parallel and perpendicular constraints converge accurately', () => {
  const sketch = createSketch();
  const p0 = addPoint(sketch, 0, 0, 'p0');
  const p1 = addPoint(sketch, 100, 0, 'p1');
  const p2 = addPoint(sketch, 110, 80, 'p2');
  const p3 = addPoint(sketch, 10, 95, 'p3');
  const s0 = addSegment(sketch, p0.id, p1.id, 's0');
  const s1 = addSegment(sketch, p1.id, p2.id, 's1');
  const s2 = addSegment(sketch, p2.id, p3.id, 's2');
  addConstraint(sketch, { type: 'fixed', p: p0.id, x: 0, y: 0 });
  addConstraint(sketch, { type: 'horizontal', seg: s0.id });
  addConstraint(sketch, { type: 'perpendicular', segA: s0.id, segB: s1.id });
  addConstraint(sketch, { type: 'parallel', segA: s0.id, segB: s2.id });

  const res = solveSketch(sketch);
  assert.equal(res.status, 'ok');
  assert.ok(Math.abs(deg(segmentAngle(sketch, s0, s1)) - 90) < 0.1);
  assert.ok(Math.abs(getPoint(sketch, 'p2').y - getPoint(sketch, 'p3').y) < 0.1);
});

test('conflict detection preserves last valid geometry and reports conflicting constraint', () => {
  const sketch = createSketch();
  const p0 = addPoint(sketch, 0, 0, 'p0');
  const p1 = addPoint(sketch, 100, 0, 'p1');
  const s0 = addSegment(sketch, p0.id, p1.id, 's0');
  addConstraint(sketch, { type: 'fixed', p: p0.id, x: 0, y: 0 });
  addConstraint(sketch, { type: 'fixed', p: p1.id, x: 100, y: 0 });
  const cLen = addConstraint(sketch, { type: 'length', seg: s0.id, value: 100 });

  // Cambiare la lunghezza a 180 con entrambi gli estremi fissi deve fallire senza rompere p1
  const res = updateConstraintValue(sketch, cLen.id, 180, 4);
  assert.equal(res.status, 'conflict');
  assert.equal(res.converged, false);
  assert.ok(res.conflicts.length > 0);
  assert.equal(getPoint(sketch, 'p1').x, 100);
  assert.equal(cLen.value, 100);
});

test('redundant constraint is detected accurately', () => {
  const sketch = createSketch();
  const p0 = addPoint(sketch, 0, 0, 'p0');
  const p1 = addPoint(sketch, 100, 0, 'p1');
  const s0 = addSegment(sketch, p0.id, p1.id, 's0');
  addConstraint(sketch, { type: 'fixed', p: p0.id, x: 0, y: 0 });
  addConstraint(sketch, { type: 'fixed', p: p1.id, x: 100, y: 0 });
  addConstraint(sketch, { type: 'horizontal', seg: s0.id });

  const res = solveSketch(sketch);
  assert.equal(res.status, 'redundant');
  assert.equal(res.redundant, true);
});

test('corner fillet builds tangent arc and keeps radius constraint converged', () => {
  const sketch = createSketch();
  const p0 = addPoint(sketch, 0, 0, 'p0');
  const p1 = addPoint(sketch, 120, 0, 'p1');
  const p2 = addPoint(sketch, 120, 100, 'p2');
  const s0 = addSegment(sketch, p0.id, p1.id, 's0');
  const s1 = addSegment(sketch, p1.id, p2.id, 's1');
  addConstraint(sketch, { type: 'fixed', p: p0.id, x: 0, y: 0 });
  addConstraint(sketch, { type: 'horizontal', seg: s0.id });
  addConstraint(sketch, { type: 'vertical', seg: s1.id });

  const preview = computeCornerFillet(sketch, s0.id, s1.id, 25);
  assert.ok(preview);
  assert.ok(Math.abs(preview.radius - 25) < 0.01);
  assert.ok(Math.abs(preview.center.x - 95) < 0.01);
  assert.ok(Math.abs(preview.center.y - 25) < 0.01);

  const built = applyCornerFillet(sketch, s0.id, s1.id, 25);
  assert.ok(built);
  const res = solveSketch(sketch);
  assert.equal(res.status, 'ok');
  assert.ok(Math.abs(built.arc.r - 25) < 0.05);

  // Modifica raggio del raccordo da 25 a 40 con continuazione
  const radC = sketch.constraints.find(c => c.type === 'radius' && c.arc === built.arc.id);
  const res2 = updateConstraintValue(sketch, radC.id, 40, 6);
  assert.equal(res2.status, 'ok');
  assert.ok(Math.abs(built.arc.r - 40) < 0.1);
});

test('inferOrthogonalConstraint and mergePoints work cleanly', () => {
  assert.equal(inferOrthogonalConstraint({ x: 0, y: 0 }, { x: 100, y: 3 }), 'horizontal');
  assert.equal(inferOrthogonalConstraint({ x: 0, y: 0 }, { x: 4, y: 100 }), 'vertical');
  assert.equal(inferOrthogonalConstraint({ x: 0, y: 0 }, { x: 100, y: 100 }), null);

  const sketch = createSketch();
  const a = addPoint(sketch, 0, 0, 'a');
  const b = addPoint(sketch, 100, 0, 'b');
  const c = addPoint(sketch, 102, 1, 'c');
  const d = addPoint(sketch, 102, 80, 'd');
  addSegment(sketch, a.id, b.id, 's0');
  addSegment(sketch, c.id, d.id, 's1');
  assert.equal(mergePoints(sketch, b.id, c.id), true);
  assert.equal(sketch.points.length, 3);
  assert.equal(sketch.segments[1].p1, b.id);
});
