import test from 'node:test';
import assert from 'node:assert/strict';
import { createInkCadDocument, inkCadMeasurements } from './inkcad.js';
import { addConstraint, addPoint, addSegment, cloneSketch, createSketch } from './model.js';
import { solveSketch, trySketchEdit } from './solver.js';
import { setMeasuredLength } from './measurements.js';
import { adjustNetwork, networkReadings, setDiagonal } from './network.js';
import { addWall, convertWall, measureWall } from './wall-arc.js';
import { applyCornerFillet } from './fillet.js';
import { refineTrial } from './refine.js';
import { refinePreview } from './refine-auto.js';
import { appendProposal } from './survey.js';

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-4, actual + ' ≠ ' + expected);
}

test('InkCAD: quote e solver mantengono identità, layer e metadati senza condividere le anteprime', () => {
  const s = createInkCadDocument({ metadata: { notes: ['vano A'] } });
  assert.deepEqual(s.layers.map(l => l.id), ['section', 'below', 'above']);
  s.layers[1].visible = false;
  assert.ok(createInkCadDocument().layers[1].visible);
  const a = addPoint(s, 0, 0), b = addPoint(s, 3800, 0);
  a.metadata = { source: ['A'] };
  assert.equal(s.anchorPointId, a.id);
  const wall = addSegment(s, a.id, b.id);
  assert.equal(wall.layerId, 'section');
  assert.ok(setMeasuredLength(s, wall.id, 4000, a.id).converged);
  s.constraints[0].metadata = { device: { name: 'laser' } };
  const before = cloneSketch(s);
  const result = trySketchEdit(s, draft => {
    draft.metadata.notes.push('escludere');
    draft.points[0].metadata.source.pop();
    draft.constraints[0].metadata.device.name = 'altro';
    draft.layers[1].visible = true;
    draft.segments[0].p2 = 'missing';
  });
  assert.equal(result.converged, false);
  assert.deepEqual(s, before);
  assert.ok(setMeasuredLength(s, wall.id, 4200, a.id).converged);
  assert.ok(solveSketch(s).converged);
  assert.deepEqual(s.layers, before.layers);
  assert.deepEqual(s.constraints[0], { ...before.constraints[0], value: 4200 });
  assert.deepEqual(s.segments, before.segments);
  assert.deepEqual(s.points[0].metadata, a.metadata);
  assert.equal(inkCadMeasurements(s)[0].measurementId, inkCadMeasurements(before)[0].measurementId);
  near(inkCadMeasurements(s)[0].actual, 4200);
});

test('La conversione della demo scala distanze e posizioni una volta sola, non i radianti', () => {
  const s = createSketch();
  const a = addPoint(s, 1, 2), b = addPoint(s, 401, 2), c = addPoint(s, 1, 302);
  const ab = addSegment(s, a.id, b.id), ac = addSegment(s, a.id, c.id);
  delete ab.layerId; // geometria precedente ai layer
  addConstraint(s, { type: 'fixed', p: a.id, x: 1, y: 2 });
  addConstraint(s, { type: 'length', seg: ab.id, value: 400, offset: -3 });
  addConstraint(s, { type: 'angle', segA: ab.id, segB: ac.id, value: Math.PI / 2, radius: 12 });
  const d = createInkCadDocument(s, { mmPerUnit: 10 });
  assert.equal(s.points[0].x, 1);
  assert.equal(d.segments[0].layerId, 'section');
  assert.deepEqual(d.constraints[0], { ...s.constraints[0], x: 10, y: 20 });
  assert.equal(d.constraints[1].offset, -30);
  assert.equal(d.constraints[2].radius, 120);
  assert.ok(solveSketch(d).converged);
  const [length, angle] = inkCadMeasurements(d);
  near(length.actual, 4000);
  assert.equal(length.observed, 4000);
  assert.equal(length.unit, 'mm');
  near(angle.actual, Math.PI / 2);
  assert.equal(angle.observed, Math.PI / 2);
  assert.equal(angle.unit, 'rad');
  assert.deepEqual(createInkCadDocument(d), d);
  assert.throws(() => createInkCadDocument(d, { mmPerUnit: 10 }), RangeError);
});

test('Diagonali ripetute: osservazioni, pesi e scarti restano distinti dopo la compensazione', () => {
  const s = createSketch();
  const p1 = addPoint(s, 0, 0).id, p2 = addPoint(s, 100, 0).id;
  addConstraint(s, { type: 'fixed', p: p1, x: 0, y: 0 });
  for (const [value, weight] of [[100, 4], [105, 1], [190, -1]]) {
    assert.ok(setDiagonal(s, { p1, p2 }, value, weight));
  }
  const original = networkReadings(s);
  assert.deepEqual(original.map(r => r.pending), [true, true, false]);
  const ids = original.map(r => r.measurementId);
  assert.equal(new Set(ids).size, 3);
  const doc = createInkCadDocument(adjustNetwork(s).draft, { mmPerUnit: 10 });
  const rows = inkCadMeasurements(doc);
  assert.deepEqual(rows.map(r => r.measurementId), ids);
  assert.deepEqual(rows.map(r => r.observed), [1000, 1050, 1900]);
  assert.deepEqual(rows.map(r => r.weight), [4, 1, -1]);
  near(rows[0].adjusted, 1010);
  near(rows[1].adjusted, 1010);
  assert.equal(rows[2].adjusted, null);
  rows.forEach((r, i) => near(r.residual, [10, -40, -890][i]));
  doc.constraints.reverse();
  const again = inkCadMeasurements(adjustNetwork(doc).draft);
  assert.deepEqual(again.map(r => [r.measurementId, r.observed]),
    rows.map(r => [r.measurementId, r.observed]).reverse());
  assert.deepEqual(networkReadings(s), original);
});

test('Conversione parete ↔ arco: stessa parete e quota, nessuna cancellazione di un centro in uso', () => {
  const s = createInkCadDocument();
  const a = addPoint(s, 0, 0), b = addPoint(s, 100, 0);
  const edge = addSegment(s, a.id, b.id, 'parete', 'above');
  edge.metadata = { room: 'A' };
  addConstraint(s, { type: 'length', seg: edge.id, value: 100, metadata: { source: 'laser' } });
  const original = cloneSketch(s);
  assert.ok(trySketchEdit(s, d => convertWall(d, edge.id)).converged);
  assert.equal(s.arcs[0].id, edge.id);
  assert.equal(s.arcs[0].layerId, 'above');
  assert.deepEqual(s.arcs[0].metadata, edge.metadata);
  const [chord] = inkCadMeasurements(s);
  assert.equal(chord.type, 'chord');
  assert.equal(chord.measurementId, inkCadMeasurements(original)[0].measurementId);
  assert.throws(() => addSegment(s, a.id, b.id, edge.id), RangeError);
  const other = cloneSketch(s);
  assert.ok(setDiagonal(other, { p1: a.id, p2: other.arcs[0].cx }, 90, -1));
  const protectedWall = cloneSketch(other);
  assert.equal(convertWall(other, edge.id), false);
  assert.deepEqual(other, protectedWall);
  assert.ok(trySketchEdit(s, d => convertWall(d, edge.id)).converged);
  assert.deepEqual(s.segments, original.segments);
  assert.deepEqual(s.constraints, original.constraints);
});

test('Ricostruzione e divisione ereditano il layer; la rifinitura automatica non unisce piani diversi', () => {
  const s = createInkCadDocument();
  const a = { x: 0, y: 0 }, b = { x: 100, y: 0 }, c = { x: 100, y: 100 };
  appendProposal(s, { points: [a, b, c], lines: [{ a, b }], arcs: [{ a: b, b: c, height: 25 }], links: [] }, 'below');
  assert.equal(s.arcs[0].layerId, 'below');
  assert.ok(measureWall(s, s.arcs[0].id, 'sagitta', 25));
  near(inkCadMeasurements(s)[0].actual, 25);
  const line = s.segments[0];
  line.metadata = { rooms: ['A'] };
  const split = refineTrial(s, { type: 'split', a: line.id, point: { x: 50, y: 0 } });
  assert.deepEqual(split.segments.map(e => e.layerId), ['below', 'below']);
  assert.notEqual(split.segments[0].id, split.segments[1].id);
  split.segments[1].metadata.rooms.push('B');
  assert.deepEqual(split.segments[0].metadata.rooms, ['A']);
  const extra = addSegment(s, addPoint(s, -2, 0).id, addPoint(s, -2, 100).id);
  assert.equal(refinePreview(s).count, 0);
  extra.layerId = 'below';
  assert.ok(refinePreview(s).count > 0);
});

test('Un raccordo appartiene al piano delle pareti e la sua quota segue il raggio reale', () => {
  const s = createInkCadDocument();
  const p = addPoint(s, 0, 0).id;
  const x = addSegment(s, p, addPoint(s, 100, 0).id, 'x', 'below');
  const y = addSegment(s, p, addPoint(s, 0, 100).id, 'y', 'above');
  assert.equal(applyCornerFillet(s, x.id, y.id, 20), null);
  y.layerId = x.layerId;
  const { arc } = applyCornerFillet(s, x.id, y.id, 20);
  assert.equal(arc.layerId, 'below');
  near(inkCadMeasurements(createInkCadDocument(s))[0].actual, 20);
});

test('InkCAD non accetta ID ambigui, riferimenti interrotti o unità, layer e pesi non supportati', () => {
  const s = createInkCadDocument();
  const a = addPoint(s, 1, 2), b = addPoint(s, 101, 2);
  assert.throws(() => addPoint(s, 1, 1, a.id), RangeError);
  assert.throws(() => addWall(s, a.id, b.id, 25, 'other'), RangeError);
  assert.equal(s.points.length, 2);
  const wall = addWall(s, a.id, b.id, 25);
  const chord = addConstraint(s, { type: 'chord', arc: wall.id, value: 100 });
  for (const fields of [
    { version: 2 }, { lengthUnit: 'cm' }, { angleUnit: 'deg' }, { layers: [] },
    { anchorPointId: 'missing' }, { points: [a, a, b] }, { arcs: [{ ...wall, layerId: 'unknown' }] },
    { segments: [{ id: wall.id, p1: a.id, p2: b.id }] }, { constraints: [{ ...chord, id: 1 }] },
    { constraints: [{ ...chord, weight: -1 }] }, { constraints: [{ ...chord, observed: NaN }] },
    { constraints: [{ ...chord, arc: 'unknown' }] }
  ]) assert.throws(() => createInkCadDocument({ ...s, ...fields }), RangeError);
  assert.throws(() => createInkCadDocument({}, { mmPerUnit: 0 }), RangeError);
});
