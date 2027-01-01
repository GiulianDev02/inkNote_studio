import test from 'node:test';
import assert from 'node:assert/strict';
import { readCadPageFields, writeCadPageFields, CLEAR_CAD_FIELD } from './cad-page-format.js';
import { createInkCadDocument, inkCadMeasurements } from '../../notebook/tools/cad/parametric/inkcad.js';
import { addConstraint, addPoint, addSegment, createSampleAngleSketch } from '../../notebook/tools/cad/parametric/model.js';
import { adjustNetwork, setDiagonal } from '../../notebook/tools/cad/parametric/network.js';
import { applyCornerFillet } from '../../notebook/tools/cad/parametric/fillet.js';
import { addWall, measureWall } from '../../notebook/tools/cad/parametric/wall-arc.js';
import { prepareCadCommand } from '../../notebook/tools/cad/parametric/commands.js';

function survey() {
  const doc = createInkCadDocument({ metadata: { notes: ['vano A'] } });
  doc.layers[1].visible = false;
  const a = addPoint(doc, -12.345, 10), b = addPoint(doc, 3987.655, 10);
  const c = addPoint(doc, b.x, 3010);
  const line = addSegment(doc, a.id, b.id, 'wall', 'below');
  line.metadata = { source: { instrument: 'laser' } };
  addConstraint(doc, { type: 'length', seg: line.id, value: 4000, offset: -50 });
  const arc = addWall(doc, b.id, c.id, -300, 'above');
  assert.ok(measureWall(doc, arc.id, 'sagitta', 300));
  return doc;
}

function roundTrip(fields) {
  const encoded = writeCadPageFields({ pageId: 'pg_A' }, fields);
  const local = readCadPageFields(structuredClone(encoded));
  const json = readCadPageFields(JSON.parse(JSON.stringify(encoded)));
  assert.deepEqual(json, local);
  assert.deepEqual(writeCadPageFields(encoded, local), encoded);
  return local;
}

test('Pagina con o senza scala propria e con o senza rilievo: quattro combinazioni indipendenti', () => {
  for (const scale of [{}, { cadScaleDenominator: 100 }]) {
    for (const drawing of [{}, { inkCad: survey() }]) {
      const fields = { ...scale, ...drawing };
      assert.deepEqual(roundTrip(fields), fields);
    }
  }
  assert.deepEqual(roundTrip({ inkCad: createInkCadDocument() }), { inkCad: createInkCadDocument() });
});

test('Gli appunti, il CAD tradizionale e i testi restano opachi; nessuna scala inventata o conversione implicita', () => {
  const page = { pageId: 'A', strokes: [{ cadGeometry: true, packed: new Float32Array([1, 2]) }],
    textBoxes: [{ text: 'rilievo' }], extension: 'allegato' };
  const before = structuredClone(page);
  assert.deepEqual(readCadPageFields(page), {});
  const full = writeCadPageFields(page, { cadScaleDenominator: 50, inkCad: survey() });
  assert.equal(full.strokes, page.strokes);
  assert.equal(full.textBoxes, page.textBoxes);
  const inherited = writeCadPageFields(full, { cadScaleDenominator: CLEAR_CAD_FIELD });
  assert.equal(Object.hasOwn(inherited, 'cadScaleDenominator'), false);
  assert.deepEqual(inherited.inkCad, full.inkCad);
  const plain = writeCadPageFields(inherited, { inkCad: CLEAR_CAD_FIELD });
  assert.deepEqual(plain, before);
  assert.deepEqual(page, before);
  assert.equal(full.cadScaleDenominator, 50);
  assert.throws(() => writeCadPageFields(full, { strokes: [] }), RangeError);
});

test('Scala numerica senza arrotondamento o sostituzione con quella predefinita', () => {
  for (const n of [0.01, 42.375, 100000]) assert.equal(roundTrip({ cadScaleDenominator: n }).cadScaleDenominator, n);
  for (const n of [0, -1, 0.001, 100001, Infinity, NaN, true, '50', undefined, null]) {
    const bad = { cadScaleDenominator: n };
    assert.throws(() => readCadPageFields(bad), RangeError);
    assert.throws(() => writeCadPageFields({}, bad), RangeError);
    assert.throws(() => writeCadPageFields(bad, { cadScaleDenominator: CLEAR_CAD_FIELD }), RangeError);
  }
});

test('Scrittura e lettura isolano anche i metadati; apertura senza ricalcolo né correzione delle coordinate', () => {
  const inkCad = survey();
  inkCad.points[0].x += 0.000001;
  const before = structuredClone(inkCad);
  const record = writeCadPageFields({}, { inkCad });
  inkCad.metadata.notes.push('nuova');
  const read = readCadPageFields(record);
  assert.deepEqual(read.inkCad, before);
  read.inkCad.segments[0].metadata.source.instrument = 'altro';
  read.inkCad.points[0].x++;
  assert.deepEqual(record.inkCad, before);
  const command = prepareCadCommand(record.inkCad, { type: 'length', seg: 'wall', value: 4100 });
  assert.equal(command.commit(record.inkCad).after.constraints[0].value, 4100);
  assert.deepEqual(record.inkCad, before);
});

test('Angoli, vincoli e raccordo tangente restano modificabili dopo la rilettura', () => {
  const doc = createInkCadDocument(createSampleAngleSketch());
  assert.deepEqual(roundTrip({ inkCad: doc }).inkCad, doc);
  const corner = createInkCadDocument();
  const v = addPoint(corner, 0, 0);
  const a = addSegment(corner, v.id, addPoint(corner, 500, 0).id);
  const b = addSegment(corner, v.id, addPoint(corner, 0, 700).id);
  const { arc } = applyCornerFillet(corner, a.id, b.id, 180);
  const restored = roundTrip({ inkCad: corner }).inkCad;
  assert.equal(restored.arcs[0].id, arc.id);
  assert.deepEqual(inkCadMeasurements(restored), inkCadMeasurements(corner));
  const id = restored.constraints.find(c => c.type === 'radius').id;
  const command = prepareCadCommand(restored, { type: 'filletRadius', id, value: 200 });
  assert.equal(command.commit(restored).after.constraints.find(c => c.id === id).value, 200);
});

test('Diagonali ripetute, in attesa, compensate e di controllo: conservare letture, pesi e ID', () => {
  const doc = createInkCadDocument();
  const p1 = addPoint(doc, 0, 0).id, p2 = addPoint(doc, 4000, 0).id;
  for (const [value, weight] of [[4000, 4], [4010, 1], [4016, -1]]) {
    assert.ok(setDiagonal(doc, { p1, p2 }, value, weight));
  }
  const pending = roundTrip({ inkCad: doc }).inkCad;
  assert.deepEqual(pending, doc);
  const adjusted = adjustNetwork(pending).draft;
  const restored = roundTrip({ inkCad: adjusted }).inkCad;
  assert.deepEqual(restored, adjusted);
  const readings = inkCadMeasurements(restored);
  assert.deepEqual(readings.map(r => r.observed), [4000, 4010, 4016]);
  assert.deepEqual(readings.map(r => r.weight), [4, 1, -1]);
  assert.equal(new Set(readings.map(r => r.measurementId)).size, 3);
  assert.deepEqual(inkCadMeasurements(adjustNetwork(restored).draft), inkCadMeasurements(adjustNetwork(adjusted).draft));
});

test('Versione futura: una modifica indipendente conserva il blocco opaco; sostituzione e cancellazione vietate', () => {
  const future = { pageId: 'A', inkCad: { kind: 'inkcad', version: 2, extra: ['originale'] } };
  const original = structuredClone(future);
  assert.throws(() => readCadPageFields(future), /Versione InkCAD/);
  const scaled = writeCadPageFields(future, { cadScaleDenominator: 50 });
  assert.deepEqual(scaled.inkCad, original.inkCad);
  for (const inkCad of [survey(), CLEAR_CAD_FIELD]) {
    assert.throws(() => writeCadPageFields(future, { cadScaleDenominator: 200, inkCad }), /Versione InkCAD/);
  }
  assert.deepEqual(future, original);
});

test('Un blocco presente ma illeggibile non equivale mai a nessun rilievo', () => {
  for (const inkCad of [null, undefined, [], false, '', {}, { kind: 'inkcad', version: 1 }]) {
    assert.throws(() => readCadPageFields({ inkCad }), RangeError);
    assert.throws(() => writeCadPageFields({}, { inkCad }), RangeError);
  }
});

test('Rifiuto atomico di record troncati, riferimenti interrotti, campi sconosciuti e letture non valide', () => {
  for (const corrupt of [
    d => delete d.version, d => delete d.lengthUnit, d => d.angleUnit = 'deg',
    d => d.kind = 'sketch', d => d.lengthUnit = 'cm', d => d.history = [],
    d => delete d.layers, d => d.layers[0].visible = 1, d => d.layers[0].id = 'above',
    d => delete d.constraints, d => d.segments = null, d => d.points.push(null),
    d => d.points[0].x = NaN, d => d.points[0].y = Infinity, d => d.points.push(d.points[0]),
    d => d.points[1].x = d.points[0].x,
    d => delete d.anchorPointId, d => d.anchorPointId = 'missing',
    d => delete d.segments[0].layerId, d => d.segments[0].p2 = 'missing',
    d => d.arcs[0].r = 0, d => d.arcs[0].cx = 'missing', d => d.arcs[0].ccw = 1,
    d => d.arcs[0].cy = d.points[0].id, d => d.arcs[0].segA = 'missing',
    d => d.arcs[0].id = 'wall', d => d.constraints[0].type = 'future',
    d => d.constraints[0].seg = 'missing', d => d.constraints[0].value = 0,
    d => d.constraints[0].weight = 2, d => d.constraints[0].observed = -1,
    d => d.constraints[0].weight = 1, d => d.constraints[0].pending = true,
    d => d.metadata.notes.push(NaN), d => d.metadata.self = d.metadata,
    d => d.metadata.notes.extra = true,
    d => d.metadata.notes = new Map(), d => d.metadata.notes.push(undefined)
  ]) {
    const inkCad = survey();
    corrupt(inkCad);
    const before = structuredClone(inkCad);
    assert.throws(() => readCadPageFields({ inkCad }), RangeError, String(corrupt));
    assert.throws(() => writeCadPageFields({}, { inkCad }), RangeError, String(corrupt));
    assert.throws(() => writeCadPageFields({ inkCad }, { inkCad: CLEAR_CAD_FIELD }), RangeError, String(corrupt));
    assert.deepEqual(inkCad, before);
  }
});
