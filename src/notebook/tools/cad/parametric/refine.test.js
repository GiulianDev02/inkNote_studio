import test from 'node:test';
import assert from 'node:assert/strict';
import { addConstraint, addPoint, addSegment, createSketch, getPoint, segmentLength } from './model.js';
import { beginSketchDrag, solveSketch } from './solver.js';
import { addWall } from './wall-arc.js';
import { refineTrial, snapTarget, touchesMeasures } from './refine.js';
import { refinePreview } from './refine-auto.js';

const point = (s, x, y) => addPoint(s, x, y).id;
const line = (s, x, y, u, v) => addSegment(s, point(s, x, y), point(s, u, v));
const xy = s => s.points.map(p => [p.x, p.y]);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, a + ' ≠ ' + b);

test('Sposta: aggancio magnetico su H/V, solo sposta e rifinitura ripetibile', () => {
  const s = createSketch();
  const a = line(s, 0, 0, 125, 0), b = line(s, 100, -20, 100, 100);
  addConstraint(s, { type: 'horizontal', seg: a.id });
  addConstraint(s, { type: 'vertical', seg: b.id });
  const snap = snapTarget(s, a.p2, { x: 103, y: -16 });
  assert.equal(snap.b, b.p1);
  const drag = beginSketchDrag(s, a.p2);
  assert.ok(drag.move(snap.point.x, snap.point.y, true).converged);
  assert.ok(drag.finish());
  near(getPoint(s, a.p2).y, -20);
  assert.notEqual(a.p2, b.p1);
  const merged = refineTrial(s, snap);
  assert.equal(merged.segments[0].p2, merged.segments[1].p1);
  const result = refinePreview(s);
  assert.equal(result.count, 1);
  assert.equal(result.draft.points.length, 3);
  assert.equal(refinePreview(result.draft).count, 0);
  assert.equal(s.points.length, 4);
  const separated = refineTrial(merged, { type: 'separate', a: b.p1, b: b.id });
  assert.equal(separated.points.length, 4);
  assert.notEqual(separated.segments[0].p2, separated.segments[1].p1);
  assert.equal(separated.constraints.length, 2);
});

test('spigolo: taglia o prolunga rispetto all’intersezione, anche oltre la soglia di unione', () => {
  for (const d of [-18, 19]) {
    const s = createSketch();
    const a = line(s, 0, 0, 100 + d, 0), b = line(s, 100, -d, 100, 100);
    const before = structuredClone(s);
    const r = refinePreview(s);
    assert.equal(r.list[0].type, 'corner');
    assert.equal(r.count, 1);
    assert.deepEqual(xy(r.draft), [[0, 0], [100, 0], [100, 100]]);
    assert.equal(refinePreview(r.draft).count, 0);
    assert.deepEqual(refineTrial(s, { type: 'corner', a: a.id, b: b.id }), r.draft);
    assert.equal(refinePreview(s, { trim: 10, extend: 10 }).count, 0);
    assert.deepEqual(refinePreview(s, {}, new Set([r.list[0].key])).draft, before);
    assert.deepEqual(s, before);
  }
});

test('area e singole esclusioni non modificano le altre pareti', () => {
  const s = createSketch();
  for (const x of [0, 300]) {
    line(s, x, 0, x + 120, 0);
    line(s, x + 100, -15, x + 100, 100);
  }
  const all = refinePreview(s);
  assert.equal(all.count, 2);
  const area = refinePreview(s, {}, new Set(), p => p.x < 200);
  assert.equal(area.count, 1);
  assert.deepEqual(area.draft.points.slice(-4), s.points.slice(-4));
  assert.deepEqual(refinePreview(s, {}, new Set([all.list[1].key])).draft, area.draft);
});

test('T: l’aggancio non spezza la parete, Separa rimuove il legame, Spezza riusa il vertice', () => {
  const s = createSketch();
  const host = line(s, 0, 0, 200, 0), arm = line(s, 80, 90, 80, 5);
  const snap = snapTarget(s, arm.p2, { x: 80, y: 4 });
  assert.equal(snap.type, 'tee');
  const tee = refineTrial(s, snap);
  assert.equal(tee.segments.length, 2);
  assert.equal(tee.constraints[0].p, arm.p2);
  assert.equal(refinePreview(s).draft.constraints[0].seg, host.id);
  assert.equal(refinePreview(tee).count, 0);
  const detached = refineTrial(tee, { type: 'separate', a: arm.p2, b: arm.id });
  assert.equal(detached.constraints.length, 0);
  const split = refineTrial(tee, { type: 'split', a: host.id, point: { x: 80, y: 1 } });
  assert.equal(split.points.length, 4);
  assert.equal(split.segments.length, 3);
  assert.equal(split.constraints.length, 0);
  assert.equal(refineTrial(split, { type: 'remove', a: arm.p2 }), null);
});

test('spezza, elimina il vertice e cancella senza lasciare estremi o vincoli orfani', () => {
  const s = createSketch(), a = line(s, 0, 0, 200, 0);
  addConstraint(s, { type: 'horizontal', seg: a.id });
  const split = refineTrial(s, { type: 'split', a: a.id, point: { x: 75, y: 4 } });
  assert.equal(split.constraints.length, 2);
  const m = split.points.at(-1);
  assert.equal(m.y, 0);
  const joined = refineTrial(split, { type: 'remove', a: m.id });
  assert.deepEqual(joined, s);
  const empty = refineTrial(joined, { type: 'erase', a: a.id });
  assert.deepEqual(empty, createSketch());
});

test('taglio terminale e fra due incroci: conserva solo i tronchi esterni', () => {
  const s = createSketch(), a = line(s, 0, 0, 300, 0);
  line(s, 100, -100, 100, 100);
  line(s, 200, -100, 200, 100);
  for (const [x, n] of [[15, 1], [150, 2], [290, 1]]) {
    const cut = refineTrial(s, { type: 'trim', a: a.id, point: { x, y: 0 } });
    assert.equal(cut.constraints.length, n);
    assert.equal(cut.segments.length, 2 + n);
    near(segmentLength(cut, cut.segments[0]), n === 2 ? 100 : 200);
    assert.ok(solveSketch(cut, { dryRun: true }).converged);
  }
});

test('sovrapposizioni reali, nessuna chiusura dei varchi o delle parallele vicine', () => {
  const s = createSketch();
  line(s, 0, 0, 130, 0);
  line(s, 200, 0, 100, 0);
  const merged = refinePreview(s);
  assert.equal(merged.draft.segments.length, 1);
  near(segmentLength(merged.draft, merged.draft.segments[0]), 200);
  for (const coords of [[110, 0, 200, 0], [0, 7, 100, 7]]) {
    const separate = createSketch();
    line(separate, 0, 0, 100, 0);
    line(separate, ...coords);
    assert.equal(refinePreview(separate).count, 0);
  }
});

test('rimozione dei residui solo su richiesta; una diagonale di controllo protegge il vertice', () => {
  const s = createSketch(), a = line(s, 0, 0, 100, 0);
  addSegment(s, a.p2, point(s, 100, 100));
  const tail = addSegment(s, a.p2, point(s, 107, 0));
  assert.equal(refinePreview(s).count, 0);
  assert.equal(refinePreview(s, { scraps: true }).draft.segments.length, 2);
  addConstraint(s, { type: 'diagonal', p1: tail.p2, p2: a.p1, weight: -1, value: 110 });
  assert.equal(refinePreview(s, { scraps: true }).count, 0);
  assert.equal(refineTrial(s, { type: 'erase', a: tail.id }), null);
});

test('quote e letture compensate: trasferimento con avviso oppure rifiuto atomico', () => {
  const s = createSketch(), a = line(s, 0, 0, 100, 0), b = line(s, 100, 0, 100, 100);
  addConstraint(s, { type: 'length', seg: a.id, value: 100, observed: 101, weight: 4 });
  addConstraint(s, { type: 'diagonal', p1: a.p2, p2: b.p2, value: 105, weight: 1, pending: true });
  const before = structuredClone(s);
  const merged = refineTrial(s, { type: 'join', a: a.p2, b: b.p1 });
  assert.ok(touchesMeasures(s, merged));
  assert.equal(merged.constraints[1].p1, b.p1);
  assert.equal(merged.constraints[0].observed, 101);
  assert.equal(refinePreview(s).count, 0);
  for (const type of ['erase', 'split', 'trim']) {
    assert.equal(refineTrial(s, { type, a: a.id, point: { x: 50, y: 0 } }), null);
  }
  assert.equal(refineTrial(s, { type: 'join', a: a.p2, b: b.p2 }), null);
  assert.deepEqual(s, before);
});

test('angoli quasi retti: correzione stabile senza una seconda passata', () => {
  const s = createSketch();
  const p = [[0,0],[100,0],[100,100],[0,101]].map(([x,y]) => point(s,x,y));
  p.forEach((v, i) => addSegment(s, v, p[(i+1)%4]));
  const r = refinePreview(s);
  assert.ok(r.count > 0);
  assert.equal(refinePreview(s, { right: false }).count, 0);
  assert.equal(refinePreview(r.draft).count, 0);
  assert.deepEqual(refinePreview(r.draft).draft, r.draft);
});

test('gli archi semplici non espongono il centro allo snap e non lasciano punti orfani', () => {
  const s = createSketch();
  const wall = addWall(s, point(s, 0, 0), point(s, 100, 0), -25);
  const a = line(s, 10, 100, 90, 100);
  assert.equal(snapTarget(s, a.p1, getPoint(s, wall.cx)), null);
  const result = refineTrial(s, { type: 'erase', a: wall.id });
  assert.equal(result.arcs.length, 0);
  assert.equal(result.points.length, 2);
});
