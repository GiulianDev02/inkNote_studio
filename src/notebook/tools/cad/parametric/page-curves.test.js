import test from 'node:test';
import assert from 'node:assert/strict';
import { readCadPageFields } from '../../../../shared/persistence/cad-page-format.js';
import { cadPageView } from '../cad-coordinates.js';
import { createInkCadDocument } from './inkcad.js';
import { addPoint, addSegment, getPoint, segmentLength } from './model.js';
import { prepareCadCommand } from './commands.js';
import { wallGeometry } from './wall-arc.js';
import { arcScene, wallHit } from './page-wall-layer.js';
import { bendTarget, curveMeasurements, curveWritingScene, filletTarget } from './page-curves.js';
import { extendWriting } from './measurements.js';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, a + ' ≠ ' + b);
const view = zoom => cadPageView({ cadScaleDenominator: 100 }, { pageId: 'pg' },
  { left: -52, top: 31, width: 794 * zoom, height: 1123 * zoom });

function corner() {
  const doc = createInkCadDocument();
  const [a, b, c] = [[0, 0], [4000, 0], [4000, 3000]].map(([x, y]) => addPoint(doc, x, y).id);
  addSegment(doc, a, b);
  addSegment(doc, c, b);
  return doc;
}

function apply(doc, op) {
  const snapshot = structuredClone(doc);
  const tx = prepareCadCommand(doc, op);
  assert.ok(tx.preview, op.type);
  const result = tx.commit(doc);
  assert.deepEqual(doc, snapshot);
  assert.equal(tx.commit(doc), null);
  return readCadPageFields({ inkCad: result.after }).inkCad;
}

test('Retta quotata → arco → retta: corda e orientamento sopravvivono al salvataggio', () => {
  const doc = corner(), id = doc.segments[0].id;
  const aligned = apply(doc, { type: 'axis', id, direction: 'horizontal' });
  const measured = apply(aligned, { type: 'length', seg: id, value: 4000 });
  const curved = apply(measured, { type: 'convert', id });
  assert.deepEqual(curved.constraints.map(c => c.type), ['chordH', 'chord']);
  const shaped = apply(curved, { type: 'sagitta', arc: id, value: 500 });
  const metrics = curveMeasurements(shaped, shaped.arcs[0]);
  assert.deepEqual(metrics.map(m => m.derived), [false, false, true]);
  near(metrics[2].value, 4250);
  assert.equal(prepareCadCommand(shaped, { type: 'convert', id }).preview, null);
  const unlocked = apply(shaped, { type: 'remove', id: metrics[1].constraint.id });
  const restored = apply(unlocked, { type: 'convert', id });
  assert.deepEqual(restored.constraints, measured.constraints);
  assert.deepEqual(restored.points, measured.points);
});

test('Sposta: maniglia indipendente da zoom e pan, trascinamento con scarto, inversione e blocco', () => {
  const doc = corner(), id = doc.segments[0].id;
  const curved = apply(doc, { type: 'convert', id }), arc = curved.arcs[0];
  const g = wallGeometry(curved, arc);
  for (const zoom of [0.5, 1, 3]) {
    const v = view(zoom), p = v.modelToScreen(g.handle);
    assert.equal(bendTarget(curved, arc, v, { x: p.x + 14, y: p.y }, 12), null);
    const bend = bendTarget(curved, arc, v, { x: p.x, y: p.y + 6 }, 12);
    const target = v.modelToScreen({ x: g.mid.x + 240, y: g.mid.y + 550 });
    const moved = apply(curved, bend.command({ x: target.x, y: target.y + 6 }));
    near(wallGeometry(moved, moved.arcs[0]).height, 550);
    assert.equal(moved.arcs[0].ccw, false);
    assert.deepEqual(moved.points.slice(0, 3), doc.points);
    const locked = apply(curved, { type: 'sagitta', arc: id, value: g.sagitta });
    assert.equal(bendTarget(locked, locked.arcs[0], v, p, 12).command(target), null);
  }
});

test('Quota per arco: l’etichetta è selezionabile e la riga di scrittura non aggiunge una parete', () => {
  const doc = corner(), id = doc.segments[0].id, v = view(1);
  const curved = apply(doc, { type: 'convert', id });
  const measured = apply(curved, { type: 'chord', arc: id, value: 4000 });
  const curves = arcScene(measured, v), [{ labels, handle }] = curves;
  const at = v.pageToScreen(labels[0]);
  assert.equal(wallHit(measured, v, at, 12).metric, 'chord');
  assert.equal(wallHit(measured, v, at, 12, false).arc, null);
  const scene = curveWritingScene(measured, curves, 'radius', v);
  const job = extendWriting(scene, null, { points: [handle, { x: handle.x, y: handle.y + 18 }] });
  assert.equal(job.seg.arc.id, id);
  assert.equal(job.seg.metric, 'radius');
  assert.equal(measured.segments.length, 1);
  measured.layers[0].visible = false;
  assert.equal(curveWritingScene(measured, arcScene(measured, v), 'radius', v).lines.length, 0);
});

test('Raccordo: selezione per vertice o due lati; nessun distacco di diramazioni', () => {
  const doc = corner(), [a, b] = doc.segments;
  const vertex = getPoint(doc, a.p2);
  const tap = (hit, selected) => filletTarget(doc, hit, selected, 450);
  assert.equal(tap({ line: { seg: a } }).selected, a.id);
  assert.deepEqual(tap({ vertex }), tap({ line: { seg: b } }, a.id));
  assert.equal(tap({ vertex }).fillet.radius, 450);
  addSegment(doc, vertex.id, addPoint(doc, 5000, 0).id);
  assert.equal(tap({ vertex }), null);
  assert.equal(tap({ line: { seg: b } }, a.id), null);
});

test('Raccordo: ridimensiona senza ruotare le pareti e ripristina lo spigolo anche se fissato', () => {
  for (const fixed of [false, true]) {
    let doc = corner();
    const [a, b] = doc.segments;
    if (fixed) doc = apply(doc, { type: 'pin', id: a.p2 });
    const rounded = apply(doc, { type: 'fillet', segA: a.id, segB: b.id, radius: 1000 });
    const arc = rounded.arcs[0], [{ constraint }] = curveMeasurements(rounded, arc);
    const edit = { type: 'filletRadius', id: constraint.id, value: 800 };
    const resized = apply(rounded, edit);
    assert.equal(prepareCadCommand(rounded, { ...edit, value: 3500 }).preview, null);
    near(resized.arcs[0].r, 800);
    near(getPoint(resized, arc.p1).y, 0);
    near(getPoint(resized, arc.p2).x, 4000);
    assert.deepEqual(getPoint(resized, a.p1), getPoint(doc, a.p1));
    assert.deepEqual(getPoint(resized, b.p1), getPoint(doc, b.p1));
    const restored = apply(resized, { type: 'removeFillet', id: arc.id });
    assert.equal(restored.arcs.length, 0);
    assert.equal(restored.points.length, 3);
    assert.equal(restored.segments[0].p2, restored.segments[1].p2);
    near(segmentLength(restored, restored.segments[0]), 4000);
    near(segmentLength(restored, restored.segments[1]), 3000);
    assert.deepEqual(restored.constraints, doc.constraints);
    assert.ok(restored.points.every(p => !p.virtual));
  }
});

test('Ripristina spigolo non elimina una nuova quota o un vertice di tangenza fissato', () => {
  const doc = corner(), [a, b] = doc.segments;
  const rounded = apply(doc, { type: 'fillet', segA: a.id, segB: b.id, radius: 600 });
  const arc = rounded.arcs[0];
  const pinned = apply(rounded, { type: 'pin', id: arc.p1 });
  assert.equal(prepareCadCommand(pinned, { type: 'removeFillet', id: arc.id }).preview, null);
  const scene = arcScene(pinned, view(1));
  assert.equal(curveWritingScene(pinned, scene, 'chord', view(1)).lines.length, 0);
  assert.equal(curveWritingScene(pinned, scene, 'radius', view(1)).lines.length, 1);
});
