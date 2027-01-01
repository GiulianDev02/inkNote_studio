import test from 'node:test';
import assert from 'node:assert/strict';
import { cadPageSpace } from '../cad-coordinates.js';
import { beginVertexMove, prepareCadCommand, prepareCalibratedSketch } from './commands.js';
import { createInkCadDocument } from './inkcad.js';
import { createSketch, getPoint, segmentLength } from './model.js';
import { adjustNetwork } from './network.js';
import { wallGeometry } from './wall-arc.js';

const xy = (x, y) => ({ x, y });
const line = (start, end) => ({ type: 'line', start, end });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, a + ' ≠ ' + b);

function apply(base, op) {
  const snapshot = structuredClone(base);
  const command = prepareCadCommand(base, op);
  assert.ok(command.result.converged, op.type + ': ' + JSON.stringify(command.result));
  const result = command.commit(base);
  assert.ok(result, op.type);
  assert.equal(result.before, base);
  assert.notEqual(result.after, base);
  assert.deepEqual(base, snapshot);
  assert.equal(command.commit(base), null);
  return result.after;
}

function reject(base, op) {
  const snapshot = structuredClone(base);
  const command = prepareCadCommand(base, op);
  assert.equal(command.result.converged, false, op.type);
  assert.equal(command.preview, null);
  assert.equal(command.commit(base), null);
  assert.deepEqual(base, snapshot);
}

function wall(base = createInkCadDocument()) {
  return apply(base, line(xy(10, 20), xy(210, 20)));
}

function corner() {
  const doc = wall();
  return apply(doc, line({ id: doc.points[1].id }, xy(210, 140)));
}

test('Creazione su layer, annullamento e conferma su una pagina cambiata', () => {
  const doc = createInkCadDocument();
  const op = { ...line(xy(0, 0), xy(80, 2)), layerId: 'below', axis: 'horizontal' };
  const canceled = prepareCadCommand(doc, op);
  canceled.preview.layers[0].visible = false;
  canceled.cancel();
  assert.equal(canceled.commit(doc), null);
  assert.equal(doc.layers[0].visible, true);
  assert.equal(doc.segments.length, 0);
  const stale = prepareCadCommand(doc, op);
  const after = apply(doc, op);
  assert.equal(stale.commit(after), null);
  assert.equal(stale.commit(doc), null);
  assert.equal(after.segments[0].layerId, 'below');
  near(after.points[0].y, after.points[1].y);
  reject(doc, { ...op, layerId: 'unknown' });
  reject(doc, { ...op, end: { id: 'missing' } });
  reject(doc, { ...op, end: op.start });
});

test('Quote successive bloccano un estremo solo durante il calcolo; la stessa misura non crea cronologia', () => {
  const doc = wall();
  const { id: seg, p1: anchor } = doc.segments[0];
  const op = { type: 'length', seg, anchor, value: 260 };
  const first = apply(doc, op);
  const second = apply(first, { ...op, value: 310 });
  assert.equal(second.constraints.length, 1);
  assert.equal(first.constraints[0].id, second.constraints[0].id);
  near(segmentLength(second, second.segments[0]), 310);
  near(getPoint(second, anchor).x, 10);
  const same = prepareCadCommand(first, op);
  assert.ok(same.result.unchanged);
  assert.equal(same.commit(first), null);
  assert.equal(apply(second, { type: 'remove', id: second.constraints[0].id }).constraints.length, 0);
});

test('Estremi fissi: quota e diagonale impossibili non lasciano modifiche parziali', () => {
  let doc = wall();
  const { id: seg, p1, p2 } = doc.segments[0];
  for (const id of [p1, p2]) doc = apply(doc, { type: 'pin', id });
  assert.equal(beginVertexMove(doc, p1), null);
  reject(doc, { type: 'length', seg, value: 400 });
  reject(doc, { type: 'diagonal', p1, p2, value: 400, weight: 0 });
  assert.equal(apply(doc, { type: 'pin', id: p1 }).constraints.length, 1);
});

test('Vertice condiviso, angolo in radianti e vincoli geometrici', () => {
  const doc = corner();
  assert.equal(doc.points.length, 3);
  const [segA, segB] = doc.segments.map(s => s.id);
  const angle = apply(doc, { type: 'angle', segA, segB, value: Math.PI / 3, radius: 32 });
  const corrected = apply(angle, { type: 'angle', segA, segB, value: Math.PI / 2 });
  assert.equal(corrected.constraints.length, 1);
  near(corrected.constraints[0].value, Math.PI / 2);
  reject(doc, { type: 'angle', segA, segB, value: 4 });
  const ortho = apply(doc, { type: 'perpendicular', segA, segB });
  assert.ok(prepareCadCommand(ortho, { type: 'perpendicular', segA: segB, segB: segA }).result.unchanged);
  const axis = { type: 'axis', id: segA };
  assert.equal(apply(apply(ortho, axis), axis).constraints.length, 1);
});

test('Conversione, curvatura, corda e freccia conservano l’identità della parete', () => {
  const doc = wall();
  const id = doc.segments[0].id;
  const arc = apply(doc, { type: 'convert', id });
  const bent = apply(arc, { type: 'bend', id, height: 40 });
  const chord = apply(bent, { type: 'chord', arc: id, value: 210 });
  const measured = apply(chord, { type: 'sagitta', arc: id, value: 45 });
  const geometry = wallGeometry(measured, measured.arcs[0]);
  near(geometry.chord, 210);
  near(geometry.sagitta, 45);
  reject(measured, { type: 'bend', id, height: 50 });
  assert.equal(apply(chord, { type: 'convert', id }).segments[0].id, id);
});

test('Raccordo e modifica del raggio sono operazioni distinte', () => {
  const doc = corner();
  const [segA, segB] = doc.segments.map(s => s.id);
  const op = { type: 'fillet', segA, segB, radius: 18 };
  reject(doc, { ...op, radius: 500 });
  const rounded = apply(doc, op);
  const { id } = rounded.constraints.find(c => c.type === 'radius');
  const resized = apply(rounded, { type: 'filletRadius', id, value: 24 });
  near(resized.arcs[0].r, 24);
  near(rounded.arcs[0].r, 18);
});

test('Ricostruzione mista: un arco impossibile scarta anche le rette proposte', () => {
  const [a, b, c] = [xy(0, 0), xy(200, 0), xy(200, 150)];
  const proposal = { points: [a, b, c], lines: [{ a, b }], arcs: [{ a: b, b: c, height: 25 }], links: [] };
  const doc = createInkCadDocument();
  const op = { type: 'reconstruct', proposal, layerId: 'above' };
  const next = apply(doc, op);
  assert.equal(next.segments[0].layerId, 'above');
  assert.equal(next.arcs[0].layerId, 'above');
  assert.equal(next.arcs[0].p1, next.segments[0].p2);
  proposal.arcs[0].height = 0;
  reject(doc, op);
});

test('Calibrazione: la demo cambia fattore, la selezione del quaderno diventa metrica in un passo', () => {
  const sketch = wall(createSketch());
  const { id: seg, p1, p2 } = sketch.segments[0];
  const base = apply(sketch, { type: 'diagonal', p1, p2, weight: -1, value: 3990 });
  const op = { type: 'length', seg, value: 4000 };
  const demo = prepareCadCommand(base, { ...op, calibrate: true }).commit(base);
  assert.equal(demo.mmPerUnit, 20);
  near(demo.after.constraints[0].value * demo.mmPerUnit, 3990);
  near(demo.after.constraints[1].value, 200);
  const space = cadPageSpace({ cadScaleDenominator: 50 }, { pageId: 'A' });
  const selection = prepareCalibratedSketch(sketch, space, op);
  const doc = selection.commit(sketch).after;
  assert.equal(doc.kind, 'inkcad');
  near(doc.constraints[0].value, 4000);
  near(doc.points[0].x, space.pageToModel(sketch.points[0]).x);
  near(segmentLength(doc, doc.segments[0]), 4000);
  assert.equal(sketch.constraints.length, 0);
  assert.equal(selection.commit(sketch), null);
  assert.equal(prepareCalibratedSketch(doc, space, op).preview, null);
  reject(doc, { ...op, calibrate: true });
});

test('Letture sovrabbondanti e anteprima di compensazione: isolamento e controllo delle unità', () => {
  const doc = wall();
  const { p1, p2 } = doc.segments[0];
  const op = { type: 'diagonal', p1, p2, value: 201, weight: 1 };
  const base = apply(apply(doc, op), { ...op, value: 199 });
  const { draft } = adjustNetwork(base);
  const adjusted = apply(base, { type: 'applyPreview', draft });
  assert.equal(adjusted.constraints.length, 2);
  assert.equal(adjusted.constraints[0].observed, 201);
  assert.equal(base.constraints[0].pending, true);
  draft.constraints[0].value = 100;
  near(adjusted.constraints[0].value, 200);
  reject(base, { type: 'applyPreview', draft: { ...draft, lengthUnit: 'cm' } });
});

function dragFixture() {
  const doc = apply(wall(), line(xy(250, 60), xy(350, 60)));
  const id = doc.points[1].id;
  const drag = beginVertexMove(doc, id, { snapRadius: 12, threshold: 3, tolerance: 1 });
  assert.ok(drag.move(xy(220, 30)).converged);
  assert.ok(drag.move(xy(249, 62)).converged);
  assert.equal(getPoint(doc, id).x, 210);
  return { doc, id, drag };
}

test('Rimuovere una parete conserva il vertice condiviso e le quote della parete rimasta', () => {
  const doc = corner();
  const [a, b] = doc.segments;
  const first = apply(doc, { type: 'length', seg: a.id, value: 200 });
  const quoted = apply(first, { type: 'length', seg: b.id, value: 120 });
  const single = apply(quoted, { type: 'removeLine', id: a.id });
  assert.deepEqual(single.points.map(p => p.id), [b.p1, b.p2]);
  assert.equal(single.anchorPointId, b.p1);
  assert.deepEqual(single.constraints.map(c => c.seg), [b.id]);
  const empty = apply(single, { type: 'removeLine', id: b.id });
  assert.equal(empty.anchorPointId, null);
  assert.equal(empty.points.length + empty.segments.length + empty.constraints.length, 0);
  reject(apply(doc, { type: 'axis', id: a.id }), { type: 'removeLine', id: a.id });
});

test('Sposta + Unisci produce una sola operazione; Solo sposta conserva i due vertici', () => {
  for (const join of [true, false]) {
    const { doc, drag } = dragFixture();
    const command = drag.finish();
    assert.equal(command.snap.type, 'join');
    assert.equal(command.snap.invalid, false);
    const operation = command.commit(doc, join);
    assert.equal(operation.before, doc);
    assert.equal(operation.before.points.length, 4);
    assert.equal(operation.after.points.length, join ? 3 : 4);
    assert.equal(command.commit(doc), null);
    assert.equal(drag.finish(), null);
    assert.equal(drag.move(xy(99, 99)).converged, false);
  }
});

test('Interruzione durante e dopo il gesto, ultimo campione invalido e semplice tocco', () => {
  const { doc, id, drag } = dragFixture();
  assert.equal(drag.finish(true), null);
  assert.equal(beginVertexMove(doc, id).finish(), null);
  const pending = dragFixture();
  const command = pending.drag.finish();
  command.cancel();
  assert.equal(command.commit(pending.doc, true), null);
  const invalid = dragFixture();
  assert.equal(invalid.drag.move(xy(NaN, 0)).converged, false);
  assert.equal(invalid.drag.finish(), null);
  for (const d of [doc, pending.doc, invalid.doc]) assert.equal(d.points[1].x, 210);
});
