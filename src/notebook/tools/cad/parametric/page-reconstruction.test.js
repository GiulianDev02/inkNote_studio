import test from 'node:test';
import assert from 'node:assert/strict';
import { cadPageSpace, cadPageView } from '../cad-coordinates.js';
import { readCadPageFields } from '../../../../shared/persistence/cad-page-format.js';
import { prepareReconstruction, sketchSource } from './page-reconstruction.js';
import { straighten } from './straighten.js';
import { arcScene, wallHit } from './page-wall-layer.js';
import { prepareCadCommand } from './commands.js';

const state = { cadPageScales: { A: 50 }, cadScaleDenominator: 100 };
const ink = (...pairs) => ({ tool: 'pencil', size: 2, color: '#113355',
  points: pairs.map(([x, y], i) => ({ x, y, pressure: .3 + i / 10, tiltX: 21 })) });
const page = (...strokes) => ({ pageId: 'A', strokes, inkCad: null });
function convert(p, exclude = []) {
  const source = sketchSource(p);
  const proposal = straighten(source.ink, {}, new Set(exclude));
  const result = prepareReconstruction(p, source, proposal, proposal.rest, cadPageSpace(state, p));
  assert.ok(result);
  return { strokes: result.strokes, inkCad: readCadPageFields({ inkCad: result.tx.commit(result.base).after }).inkCad };
}

test('Ricostruzione metrica e giunzione a T: rispetta la scala esplicita, ignora evidenziatore e quote CAD', () => {
  const mark = { ...ink([0,5],[90,5]), tool: 'highlighter' };
  const existing = { ...ink([10,30],[10,80]), cadGeometry: true };
  const note = ink([25,20],[26,22]);
  const p = page(mark, ink([0,0],[200,0]), existing, ink([100,90],[100,5]), note);
  const before = structuredClone(p);
  const { strokes, inkCad } = convert(p);
  assert.deepEqual(p, before);
  assert.deepEqual(strokes, [mark, existing, note]);
  assert.equal(strokes[2], note);
  assert.equal(inkCad.segments.length, 2);
  assert.equal(inkCad.constraints[0].type, 'pointOnLine');
  assert.ok(Math.abs(inkCad.points[1].x - 200 * cadPageSpace(state, p).mmPerPagePx) < 1e-6);
  const tx = prepareCadCommand(inkCad, { type: 'removeLine', id: inkCad.segments[0].id });
  assert.equal(tx.commit(inkCad).after.constraints.length, 0);
});

test('Il lato escluso conserva stile e campioni originali nella posizione iniziale tra le note', () => {
  const a = ink([0,0],[3,4]), b = ink([80,90],[81,94]);
  const room = ink([0,0],[120,0],[120,33],[120,100],[0,100]);
  const key = straighten([a.points, room.points, b.points]).candidates[1].key;
  const { strokes, inkCad } = convert(page(a, room, b), [key]);
  assert.equal(inkCad.segments.length, 2);
  assert.equal(strokes.length, 3);
  assert.equal(strokes[0], a);
  assert.equal(strokes[2], b);
  assert.equal(strokes[1].tool, room.tool);
  assert.equal(strokes[1].color, room.color);
  assert.deepEqual(strokes[1].points, room.points.slice(1, 4));
});

test('Arco riconosciuto accanto a una linea: proiezione, aggancio e persistenza', () => {
  const curve = ink(...Array.from({ length: 61 }, (_, i) =>
    [150 - 70 * Math.cos(i * Math.PI / 60), 100 - 70 * Math.sin(i * Math.PI / 60)]));
  const p = page(curve, ink([220,100],[310,100]));
  const { inkCad } = convert(p);
  const view = cadPageView(state, p, { left: 10, top: 20, width: 794, height: 1123 });
  const [arc] = arcScene(inkCad, view);
  assert.ok(Math.abs(arc.a.x - 80) < 1);
  assert.ok(arc.d.includes(' A '));
  assert.equal(arc.arc.p2, inkCad.segments[0].p1);
  assert.equal(wallHit(inkCad, view, view.pageToScreen(arc.a), 12).vertex.id, arc.arc.p1);
  assert.equal(wallHit(inkCad, view, view.modelToScreen(arc.geometry.handle), 12).arc.id, arc.arc.id);
  const single = prepareCadCommand(inkCad, { type: 'removeLine', id: inkCad.segments[0].id }).commit(inkCad).after;
  assert.equal(readCadPageFields({ inkCad: single }).inkCad.arcs.length, 1);
  const empty = prepareCadCommand(single, { type: 'removeArc', id: arc.arc.id }).commit(single).after;
  assert.equal(empty.arcs.length + empty.points.length, 0);
});

test('Selezione circoscritta: aggiunge senza riconvertire, rifiuta anteprime scadute', () => {
  const note = ink([0,0],[80,40]);
  const p = page(note, ink([80,60],[200,60]));
  p.inkCad = convert(page(ink([20,20],[120,20]))).inkCad;
  const source = sketchSource(p);
  const proposal = straighten([source.ink[1]]);
  const build = () => prepareReconstruction(p, source, proposal, [source.ink[0]], cadPageSpace(state, p));
  const edit = build();
  assert.deepEqual(edit.strokes, [note]);
  assert.equal(edit.tx.preview.segments.length, 2);
  assert.deepEqual(edit.tx.preview.segments[0], p.inkCad.segments[0]);
  p.strokes[1].points = [...p.strokes[1].points];
  assert.equal(build(), null);
  p.strokes[1].points = source.ink[1];
  p.inkCad = null;
  assert.equal(build(), null);
});
