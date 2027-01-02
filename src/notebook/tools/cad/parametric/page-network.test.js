import test from 'node:test';
import assert from 'node:assert/strict';
import { readCadPageFields } from '../../../../shared/persistence/cad-page-format.js';
import { cadPageView } from '../cad-coordinates.js';
import { createInkCadDocument, inkCadMeasurements } from './inkcad.js';
import { addConstraint, addPoint, addSegment, createSketch, segmentLength } from './model.js';
import { prepareCadCommand } from './commands.js';
import { extendWriting } from './measurements.js';
import { adjustNetwork, networkReadings, networkStats, setDiagonal } from './network.js';
import { closedRooms } from './rooms.js';
import { diagonalAt, networkLayout, pageDiagonalScene } from './page-network.js';

const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-4, x + ' ≠ ' + y);
const pair = (doc, i = 0) => ({ p1: doc.points[i].id, p2: doc.points[i + 2].id });
function room() {
  const s = createSketch();
  const ids = [[100, 100], [500, 100], [500, 400], [100, 400]].map(([x, y]) => addPoint(s, x, y).id);
  for (const [i, id] of ids.entries()) {
    const seg = addSegment(s, id, ids[(i + 1) % 4]);
    addConstraint(s, { type: 'length', seg: seg.id, value: segmentLength(s, seg) });
  }
  return s;
}
const pageDoc = () => createInkCadDocument(room(), { mmPerUnit: 10 });
function apply(doc, op) {
  const snapshot = structuredClone(doc);
  const tx = prepareCadCommand(doc, op);
  assert.ok(tx.preview, op.type);
  const { after } = tx.commit(doc);
  assert.equal(tx.commit(doc), null);
  assert.deepEqual(doc, snapshot);
  return readCadPageFields(JSON.parse(JSON.stringify({ inkCad: after }))).inkCad;
}
function record(doc, value, weight = 1, i = 0) {
  return apply(doc, { type: 'diagonal', ...pair(doc, i), value, weight });
}

test('Pagina e demo: stessi scarti, triangolazione, superficie e perimetro in unità reali', () => {
  const demo = room();
  setDiagonal(demo, pair(demo), 500, 1);
  setDiagonal(demo, pair(demo, 1), 503, 1);
  const expected = adjustNetwork(demo);
  const doc = pageDoc();
  const pending = record(record(doc, 5000), 5030, 1, 1);
  assert.deepEqual(pending.points, doc.points);
  assert.equal(networkStats(pending).missing, 1);
  const preview = adjustNetwork(pending);
  assert.equal(preview.missing, 0);
  assert.equal(preview.redundancy, 1);
  near(preview.rms, expected.rms * 10);
  near(preview.max, expected.max * 10);
  const result = apply(pending, { type: 'applyPreview', draft: preview.draft });
  assert.equal(result.segments.length, 4);
  const [actual] = closedRooms(result), [reference] = closedRooms(expected.draft);
  near(actual.area, reference.area * 100);
  near(actual.perimeter, 14000);
  const readings = inkCadMeasurements(result).slice(-2);
  assert.deepEqual(readings.map(r => r.observed), [5000, 5030]);
  readings.forEach((r, i) => near(r.residual, networkReadings(expected.draft)[4 + i].residual * 10));
  assert.equal(prepareCadCommand(pending, { type: 'applyPreview', draft: preview.draft }).commit(doc), null);
});

test('Letture ripetute: pesi, controllo e rimozione restano indipendenti dopo la riapertura', () => {
  const pending = record(record(record(pageDoc(), 5000, 4), 5005), 5010, -1);
  const fit = adjustNetwork(pending);
  const doc = apply(pending, { type: 'applyPreview', draft: fit.draft });
  const rows = networkReadings(doc).slice(-3);
  assert.equal(new Set(rows.map(r => r.id)).size, 3);
  for (const row of rows) near(row.actual, 5001);
  near(rows[2].residual, -9);
  near(fit.rms, 2);
  const edit = { type: 'diagonal', ...pair(doc), id: rows[1].id, weight: 1, value: 5005 };
  assert.ok(prepareCadCommand(doc, edit).result.unchanged);
  const changed = apply(doc, { ...edit, value: 5007 });
  const reduced = apply(changed, { type: 'remove', id: rows[2].id });
  assert.deepEqual(networkReadings(reduced).slice(-2).map(r => [r.observed, r.pending]), [[5000, false], [5007, true]]);
});

test('Selezione distinta delle sigle sovrapposte e scrittura in coordinate pagina', () => {
  const doc = record(record(pageDoc(), 5000), 5010);
  const view = cadPageView({ cadScaleDenominator: 100 }, {}, { left: -40, top: 10, width: 1588, height: 2246 });
  const rows = networkLayout(doc, view);
  assert.deepEqual(rows.map(r => r.name), ['D1', 'D2']);
  assert.ok(rows[1].y > rows[0].y);
  for (const row of rows) {
    const p = view.screenToPage(view.pageToScreen(row));
    assert.equal(diagonalAt(rows, p, 12).id, row.id);
  }
  const scene = pageDiagonalScene(doc, pair(doc), view);
  const { x, y } = rows[0];
  const job = extendWriting(scene, null, { points: [{ x: x + 6, y: y - 8 }, { x: x - 6, y: y + 8 }] });
  assert.deepEqual(job.seg.diagonal, pair(doc));
  assert.equal(networkLayout(doc, view, true).length, 6);
  doc.layers[0].visible = false;
  assert.deepEqual(networkLayout(doc, view), []);
});

test('Una diagonale fissa incompatibile non sostituisce le quote né la geometria', () => {
  const doc = record(pageDoc(), 5000, 0);
  const snapshot = structuredClone(doc);
  assert.equal(networkStats(doc).missing, 0);
  assert.equal(prepareCadCommand(doc, { type: 'diagonal', ...pair(doc), value: 5010, weight: 0 }).preview, null);
  assert.deepEqual(doc, snapshot);
  assert.equal(adjustNetwork(record(doc, 5010), new Map([[doc.constraints.at(-1).id, { weight: 1 }]]))?.count, 2);
});

test('Compensa anche i lati conserva le letture, anche passando da una retta a una corda', () => {
  const pending = record(record(pageDoc(), 5000), 5030, 1, 1);
  const choices = new Map(pending.constraints.map(c => [c.id, { weight: 1 }]));
  const fit = adjustNetwork(pending, choices);
  const doc = apply(pending, { type: 'applyPreview', draft: fit.draft });
  const side = doc.constraints[0];
  assert.equal(side.observed, 4000);
  near(side.value, 4006.00897);
  const curved = apply(doc, { type: 'convert', id: side.seg });
  const chord = networkReadings(curved)[0];
  assert.equal(chord.type, 'chord');
  assert.equal(chord.observed, 4000);
  near(chord.actual, side.value);
  assert.ok(prepareCadCommand(curved, { type: 'chord', arc: side.seg, value: 4000 }).result.unchanged);
  const fixed = new Map(doc.constraints.map(c => [c.id, { weight: 0 }]));
  assert.equal(adjustNetwork(doc, fixed), null);
  assert.deepEqual(networkReadings(doc).map(r => r.observed), [4000, 3000, 4000, 3000, 5000, 5030]);
});
