import test from 'node:test';
import assert from 'node:assert/strict';
import { addConstraint, addPoint, addSegment, createSketch, segmentLength } from './model.js';
import { beginSketchDrag, solveSketch } from './solver.js';
import { buildCanonicalDigitGeometry } from '../../shapes/number-recognition.js';
import { recognizeCadWriting } from '../cad-dimensioning.js';
import {
  canCalibrate, displayLength, extendWriting, measurementScene, modelLength, setMeasuredLength
} from './measurements.js';

function line(s, x, y, x2, y2) {
  return addSegment(s, addPoint(s, x, y).id, addPoint(s, x2, y2).id);
}
function digit(n, x, y) {
  return buildCanonicalDigitGeometry('digit_' + n, { minX: x, minY: y, maxX: x + 20, maxY: y + 34, w: 20, h: 34 });
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, a + ' ≠ ' + b);

test('prima quota come scala, conversioni senza arrotondare né spostare i vertici', () => {
  const s = createSketch();
  const wall = line(s, 100, 100, 300, 100);
  const old = structuredClone(s.points);
  assert.ok(canCalibrate(s));
  const scale = modelLength(4.25, 'm', 1) / segmentLength(s, wall);
  const length = modelLength(4.25, 'm', scale);
  assert.ok(setMeasuredLength(s, wall.id, length).converged);
  assert.deepEqual(s.points, old);
  assert.equal(canCalibrate(s), false);
  near(displayLength(length, 'cm', scale), 425);
  near(displayLength(length, 'mm', scale), 4250);
  near(displayLength(modelLength(312.58, 'cm', scale), 'm', scale), 3.1258);
});

test('A e B sono ancoraggi esatti ma temporanei; la seconda misura sostituisce la prima', () => {
  const s = createSketch();
  const wall = line(s, 100, 100, 300, 100);
  assert.ok(setMeasuredLength(s, wall.id, 250, wall.p1).converged);
  assert.equal(s.points[0].x, 100);
  near(s.points[1].x, 350);
  const end = structuredClone(s.points[1]);
  const id = s.constraints[0].id;
  assert.ok(setMeasuredLength(s, wall.id, 180, wall.p2).converged);
  assert.deepEqual(s.points[1], end);
  near(s.points[0].x, 170);
  assert.equal(s.constraints.length, 1);
  assert.equal(s.constraints[0].id, id);
  assert.equal(s.constraints[0].value, 180);
  assert.ok(beginSketchDrag(s, wall.p2));
});

test('conflitto con punto fisso: nessun movimento, nessun vincolo residuo', () => {
  const s = createSketch();
  const wall = line(s, 0, 0, 100, 0);
  const pin = addConstraint(s, { type: 'fixed', p: wall.p1, x: 0, y: 0 });
  assert.equal(canCalibrate(s), false);
  const before = structuredClone(s);
  const fail = setMeasuredLength(s, wall.id, 160, wall.p2);
  assert.equal(fail.converged, false);
  assert.ok(fail.conflicts.includes(pin.id));
  assert.deepEqual(s, before);
  assert.ok(setMeasuredLength(s, wall.id, 160, wall.p1).converged);
  const measured = structuredClone(s);
  for (const value of [0, Infinity, NaN, -4, 161]) {
    assert.equal(setMeasuredLength(s, wall.id, value, wall.p2).converged, false);
    assert.deepEqual(s, measured);
  }
});

test('auto distribuisce la correzione, conserva le quote e lascia isolato il secondo gruppo', () => {
  const s = createSketch();
  const p = [[100,100],[300,100],[300,200],[100,200]].map(([x,y]) => addPoint(s,x,y));
  const walls = p.map((a,i) => addSegment(s, a.id, p[(i+1)%4].id));
  line(s, 500, 60, 540, 130);
  const isolated = structuredClone(s.points.slice(4));
  assert.ok(setMeasuredLength(s, walls[0].id, 200).converged);
  assert.ok(setMeasuredLength(s, walls[1].id, 130).converged);
  near(segmentLength(s, walls[0]), 200);
  near(segmentLength(s, walls[1]), 130);
  assert.ok(Math.abs(s.points[0].y - s.points[1].y) < 1);
  assert.ok(Math.abs(s.points[1].y - 85) < 1);
  assert.deepEqual(s.points.slice(4), isolated);
  assert.ok(solveSketch(s, { dryRun: true }).converged);
  const scene = measurementScene(s, 800, 600);
  assert.equal(scene.layouts.length, 2);
  assert.ok(scene.byId.get(walls[0].id).labelY < s.points[0].y);
  assert.ok(scene.byId.get(walls[1].id).labelX > s.points[1].x);
});

test('sequenza manoscritta con separatore: mantiene il bersaglio e non modifica il modello', () => {
  const s = createSketch();
  const wall = line(s, 100, 200, 400, 200);
  const scene = measurementScene(s, 800, 600);
  const strokes = [digit(4, 190, 156), { points: [{ x: 215, y: 188 }, { x: 216, y: 191 }] },
    digit(5, 224, 156), digit(0, 250, 156)];
  let job = null;
  for (const stroke of strokes) {
    job = extendWriting(scene, job, stroke);
    assert.equal(job.seg.id, wall.id);
  }
  const reading = recognizeCadWriting(job.strokes, job.angleRad, { physScale: 1, preview: true });
  assert.equal(reading.value, 4.5);
  assert.equal(s.constraints.length, 0);
  assert.equal(extendWriting(scene, job, digit(2, 650, 400)), null);
});

test('non interpreta un segno equidistante tra pareti; una quota visibile resta un bersaglio', () => {
  const s = createSketch();
  const a = line(s, 100, 200, 400, 200);
  line(s, 100, 240, 400, 240);
  assert.equal(extendWriting(measurementScene(s, 800, 600), null, digit(5, 240, 203)), null);
  setMeasuredLength(s, a.id, 300);
  const scene = measurementScene(s, 800, 600);
  const g = scene.byId.get(a.id);
  assert.equal(extendWriting(scene, null, digit(5, g.labelX - 10, g.labelY - 17)).seg.id, a.id);
});
