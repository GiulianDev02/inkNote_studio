import test from 'node:test';
import assert from 'node:assert/strict';
import { addConstraint, addPoint, addSegment, createSketch, findNearestPoint, getPoint, segmentLength } from './model.js';
import { straighten } from './straighten.js';
import { appendProposal } from './survey.js';
import { beginSketchDrag, trySketchEdit } from './solver.js';
import { canCalibrate, displayLength, extendWriting, modelLength, wallWritingScene } from './measurements.js';
import { addWall, bendWall, circularWall, convertWall, measureWall, toggleTangent,
  wallDistance, wallGeometry, wallPath } from './wall-arc.js';

const near = (x, y, tol = 1e-4) => assert.ok(Math.abs(x - y) <= tol, x + ' ≠ ' + y);
const point = (x, y) => ({ x, y });
const sweep = (r, angle, noise = 0) => Array.from({ length: 101 }, (_, k) => {
  const rad = r + noise * Math.sin(k / 4);
  return point(rad * Math.sin(angle * k / 100), -rad * Math.cos(angle * k / 100));
});

test('ricostruisce un arco nei due versi, anche con rumore, conserva gli esclusi', () => {
  for (const raw of [sweep(120, Math.PI / 2, 1.2), sweep(120, Math.PI / 2, 1.2).reverse()]) {
    const original = structuredClone(raw);
    const p = straighten([raw]);
    assert.equal(p.arcs.length, 1);
    assert.equal(p.lines.length, 0);
    near(p.arcs[0].radius, 120, 2);
    assert.equal(p.points.length, 2);
    const s = createSketch();
    assert.ok(trySketchEdit(s, draft => appendProposal(draft, p)).converged);
    assert.equal(s.constraints.length, 0);
    const g = wallGeometry(s, s.arcs[0]);
    near(wallDistance(g, raw[50]), 0, 2);
    assert.ok(wallDistance(g, g.mid) > 25);
    for (const result of [straighten([raw], {}, new Set([p.candidates[0].key])),
      straighten([raw], { arcs: false }), straighten([raw], { minSagitta: 25 }),
      straighten([raw], { minSweep: 110 }), straighten([raw], { radialError: 0.1 })]) {
      assert.deepEqual(result.rest, [original]);
      assert.equal(result.arcs.length, 0);
    }
    assert.deepEqual(raw, original);
  }
});

test('un solo gesto retta-arco-retta, estremi condivisi senza tangenze implicite', () => {
  const raw = [point(-100, -90), ...sweep(90, Math.PI / 2), point(90, 100)];
  const p = straighten([raw]);
  assert.equal(p.arcs.length, 1);
  assert.equal(p.lines.length, 2);
  assert.equal(p.points.length, 4);
  assert.equal(p.lines[0].b, p.arcs[0].a);
  assert.equal(p.lines[1].a, p.arcs[0].b);
  assert.equal(p.rest.length, 0);
  const s = createSketch();
  appendProposal(s, p);
  assert.equal(s.constraints.length, 0);
  assert.equal(s.segments[0].p2, s.arcs[0].p1);
  assert.equal(s.segments[1].p1, s.arcs[0].p2);
  const partial = straighten([raw], {}, new Set([p.arcs[0].sources[0].key]));
  assert.equal(partial.lines.length, 2);
  assert.equal(partial.arcs.length, 0);
  assert.equal(partial.rest.length, 1);
});

test('nessun arco per tremolio, spigoli, andamento a S o cerchio completo', () => {
  const wave = h => Array.from({ length: 101 }, (_, k) => point(3 * k, h * Math.sin(k * Math.PI / 50)));
  for (const raw of [wave(1), wave(32), sweep(55, 2 * Math.PI),
    [point(0, 0), point(50, 0), point(95, 22)]]) {
    assert.equal(straighten([raw]).arcs.length, 0);
  }
  assert.equal(straighten([wave(1)]).lines.length, 1);
  assert.deepEqual(straighten([wave(32)]).rest, [wave(32)]);
});

test('corda 4 m e freccia 50 cm: raggio 4,25 m calcolato e quote persistenti dopo drag', () => {
  const s = createSketch();
  const a = addPoint(s, 100, 200), b = addPoint(s, 500, 200);
  const arc = addWall(s, a.id, b.id, -80);
  const measure = (type, val) => trySketchEdit(s, d => measureWall(d, arc.id, type, val)).converged;
  const scale = modelLength(4, 'm', 1) / 400;
  assert.ok(canCalibrate(s));
  assert.ok(measure('chord', 400));
  assert.ok(!canCalibrate(s));
  assert.ok(measure('sagitta', modelLength(50, 'cm', scale)));
  const g = wallGeometry(s, s.arcs[0]);
  near(displayLength(g.radius, 'm', scale), 4.25);
  near(g.length, 416.463727, 0.001);
  near(g.handle.y, 150);
  const before = structuredClone(s);
  assert.ok(!measure('radius', 300));
  assert.ok(!trySketchEdit(s, d => bendWall(d, arc.id, 100)).converged);
  assert.deepEqual(s, before);
  const drag = beginSketchDrag(s, b.id);
  assert.ok(drag.move(510, 225).converged);
  assert.ok(drag.finish());
  const after = wallGeometry(s, s.arcs[0]);
  near(after.chord, 400, 0.002);
  near(after.sagitta, 50, 0.002);
  assert.ok(measure('sagitta', 65));
  near(wallGeometry(s, s.arcs[0]).sagitta, 65);
});

test('arco maggiore, inversione della freccia e centro non agganciabile', () => {
  const s = createSketch();
  const a = addPoint(s, 0, 0), b = addPoint(s, 0, 100);
  const arc = addWall(s, a.id, b.id, 80);
  const g = wallGeometry(s, arc);
  assert.ok(g.angle > Math.PI);
  assert.match(wallPath(g), / 0 1 0 /);
  near(g.handle.x, -80);
  assert.equal(findNearestPoint(s, g.center.x, g.center.y), null);
  assert.ok(bendWall(s, arc.id, -20));
  near(wallGeometry(s, arc).handle.x, 20);
  assert.deepEqual([a.x, a.y, b.x, b.y], [0, 0, 0, 100]);
  assert.equal(circularWall(a, b, 0), null);
});

test('conversione reversibile con quota e H/V, raggio incompatibile respinto', () => {
  const s = createSketch();
  const a = addPoint(s, 0, 0), b = addPoint(s, 100, 0);
  const line = addSegment(s, a.id, b.id);
  addConstraint(s, { type: 'horizontal', seg: line.id });
  addConstraint(s, { type: 'length', seg: line.id, value: 100 });
  assert.ok(trySketchEdit(s, d => convertWall(d, line.id)).converged);
  const id = s.arcs[0].id;
  const before = structuredClone(s);
  assert.ok(!trySketchEdit(s, d => measureWall(d, id, 'radius', 40)).converged);
  assert.deepEqual(s, before);
  assert.ok(trySketchEdit(s, d => measureWall(d, id, 'radius', 65)).converged);
  near(s.arcs[0].r, 65);
  assert.ok(!convertWall(s, id));
  s.constraints.pop();
  assert.ok(trySketchEdit(s, d => convertWall(d, id)).converged);
  assert.equal(s.points.length, 2);
  assert.equal(s.arcs.length, 0);
  near(segmentLength(s, s.segments[0]), 100);
  assert.deepEqual(s.constraints.map(c => c.type), ['horizontal', 'length']);
});

test('tangenza esplicita solo su estremi comuni, rimovibile', () => {
  const s = createSketch();
  const a = addPoint(s, 0, 0), b = addPoint(s, 100, 100);
  const arc = addWall(s, a.id, b.id, -30);
  const line = addSegment(s, addPoint(s, -90, 3).id, a.id);
  const other = addSegment(s, addPoint(s, 110, 0).id, addPoint(s, 120, 10).id);
  assert.ok(!toggleTangent(s, arc.id, other.id));
  const toggle = () => trySketchEdit(s, d => toggleTangent(d, arc.id, line.id)).converged;
  assert.ok(toggle());
  const p = getPoint(s, line.p2), q = getPoint(s, line.p1), c = getPoint(s, arc.cx);
  near(((q.x-p.x)*(c.x-p.x) + (q.y-p.y)*(c.y-p.y)) / segmentLength(s, line), 0, 0.001);
  assert.ok(!convertWall(s, line.id));
  assert.ok(toggle());
  assert.equal(s.constraints.length, 0);
});

test('scrittura in C: la quota scelta segue la riga senza aggiungere una retta', () => {
  const s = createSketch();
  const arc = addWall(s, addPoint(s, 0, 100).id, addPoint(s, 300, 100).id, -50);
  const scene = wallWritingScene(s, arc, 'sagitta');
  const job = extendWriting(scene, null, { points: [point(143, 30), point(143, 60)] });
  assert.equal(job.seg.arc, arc);
  assert.equal(job.seg.metric, 'sagitta');
  assert.equal(s.segments.length, 0);
  assert.equal(extendWriting(scene, null, { points: [point(700, 40), point(700, 65)] }), null);
});

test('raggio e freccia determinano la corda; due estremi fissi impediscono di variarla', () => {
  const s = createSketch();
  const a = addPoint(s, 0, 100), b = addPoint(s, 300, 100);
  const arc = addWall(s, a.id, b.id, -50);
  const measure = (type, val) => trySketchEdit(s, d => measureWall(d, arc.id, type, val)).converged;
  assert.ok(measure('radius', 425));
  assert.ok(measure('sagitta', 50));
  near(wallGeometry(s, s.arcs[0]).chord, 400);
  for (const p of s.points.slice(0, 2)) addConstraint(s, { type: 'fixed', p: p.id, x: p.x, y: p.y });
  const original = structuredClone(s);
  assert.ok(!measure('sagitta', 75));
  assert.deepEqual(s, original);
});
