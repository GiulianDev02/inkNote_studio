import test from 'node:test';
import assert from 'node:assert/strict';
import { readCadPageFields } from '../../../../shared/persistence/cad-page-format.js';
import { cadPageView } from '../cad-coordinates.js';
import { beginVertexMove, prepareCadCommand } from './commands.js';
import { createInkCadDocument } from './inkcad.js';
import { addPoint, addSegment, getPoint, segmentLength } from './model.js';
import { wallHit } from './page-wall-layer.js';
import { snapTarget, touchesMeasures } from './refine.js';
import { manualTap, refinementScale } from './refine-manual.js';

function view(zoom = 1, denominator = 100) {
  return cadPageView({ cadPageScales: { a: denominator } }, { pageId: 'a' },
    { left: 67, top: -34, width: 794 * zoom, height: 1123 * zoom });
}
function line(s, x, y, u, v, layer) {
  return addSegment(s, addPoint(s, x, y).id, addPoint(s, u, v).id, undefined, layer);
}
function command(s, mode, first, second) {
  const a = manualTap(s, mode, null, first);
  const { op } = second ? manualTap(s, mode, a.selected, second) : a;
  assert.ok(op, mode);
  return prepareCadCommand(s, { type: 'refine', edit: op });
}
function apply(s, ...args) {
  const tx = command(s, ...args);
  const { after } = tx.commit(s);
  assert.equal(tx.commit(s), null);
  return readCadPageFields({ inkCad: after }).inkCad;
}

test('Presa, aggancio e margine di Spezza restano costanti sullo schermo', () => {
  for (const [zoom, scale] of [[0.5, 200], [1, 100], [3, 20]]) {
    const v = view(zoom, scale), opts = refinementScale(v, 12);
    const doc = createInkCadDocument();
    const a = line(doc, 0, 0, 20000, 0);
    const b = line(doc, 40000, 0, 40000, 20000);
    const p = v.modelToScreen(getPoint(doc, b.p1));
    const at = dx => v.screenToModel({ x: p.x + dx, y: p.y });
    assert.equal(manualTap(doc, 'join', null, at(11), opts).selected, b.p1);
    assert.equal(manualTap(doc, 'join', null, at(13), opts).selected, undefined);
    assert.equal(snapTarget(doc, a.p2, at(11), opts.snapRadius).b, b.p1);
    assert.equal(snapTarget(doc, a.p2, at(13), opts.snapRadius), null);
    for (const dy of [1, 3]) {
      const pt = v.screenToModel({ x: p.x, y: p.y + dy });
      const { op } = manualTap(doc, 'split', null, pt, opts);
      assert.equal(!!prepareCadCommand(doc, { type: 'refine', edit: op }).preview, dy === 3);
    }
  }
});

test('Solo sposta mantiene due estremi coincidenti: due tocchi nello stesso posto li uniscono', () => {
  const doc = createInkCadDocument();
  const a = line(doc, 0, 0, 3000, 0), b = line(doc, 4000, 0, 4000, 3200);
  const move = beginVertexMove(doc, a.p2, refinementScale(view(), 12));
  move.move({ x: 4020, y: 30 });
  const tx = move.finish();
  assert.equal(tx.snap.type, 'join');
  const moved = tx.commit(doc, false).after;
  assert.equal(getPoint(doc, a.p2).x, 3000);
  assert.ok(Math.abs(getPoint(moved, a.p2).x - 4000) < 1e-6);
  assert.equal(moved.points.length, 4);
  const pt = getPoint(moved, b.p1);
  const joined = apply(moved, 'join', pt, pt);
  assert.equal(joined.segments[0].p2, joined.segments[1].p1);
  assert.equal(joined.points.length, 3);
  const separated = apply(joined, 'separate', pt, { x: 1800, y: 0 });
  const id = separated.segments[0].p2;
  assert.notEqual(id, separated.segments[1].p1);
  const v = view(), screen = v.modelToScreen(pt);
  assert.equal(wallHit(separated, v, screen, 12, true, id).vertex.id, id);
});

test('Giunzione a T e distacco non spezzano la parete di appoggio', () => {
  const doc = createInkCadDocument();
  const a = line(doc, 0, 0, 4000, 0), b = line(doc, 2000, 200, 2000, 2000);
  const pt = { x: 2000, y: 0 };
  const joined = apply(doc, 'join', getPoint(doc, b.p1), pt);
  assert.equal(joined.segments.length, 2);
  assert.equal(joined.constraints[0].type, 'pointOnLine');
  assert.equal(joined.constraints[0].seg, a.id);
  assert.equal(getPoint(joined, b.p1).y, 0);
  const detached = apply(joined, 'separate', pt, { x: 2000, y: 1000 });
  assert.equal(detached.constraints.length, 0);
  assert.equal(detached.points.length, 4);
});

test('Spigolo, Spezza ed Elimina vertice conservano gli estremi esterni', () => {
  const doc = createInkCadDocument();
  line(doc, 0, 0, 2900, 0);
  line(doc, 3000, 200, 3000, 3000);
  const pt = { x: 1800, y: 0 };
  const corner = apply(doc, 'corner', pt, { x: 3000, y: 1000 });
  assert.equal(corner.segments[0].p2, corner.segments[1].p1);
  assert.equal(segmentLength(corner, corner.segments[0]), 3000);
  const split = apply(corner, 'split', pt);
  assert.equal(split.segments.length, 3);
  const restored = apply(split, 'remove', pt);
  assert.deepEqual(restored.points, corner.points);
  assert.equal(restored.segments.length, 2);
});

test('Taglia rimuove solo la coda selezionata; Cancella rimuove un tratto indipendente', () => {
  const doc = createInkCadDocument();
  line(doc, 0, 0, 3400, 0);
  line(doc, 3000, -500, 3000, 3000);
  line(doc, 4500, 0, 4900, 0);
  const trimmed = apply(doc, 'trim', { x: 3250, y: 0 });
  assert.equal(segmentLength(trimmed, trimmed.segments[0]), 3000);
  const erased = apply(trimmed, 'erase', { x: 4700, y: 0 });
  assert.equal(erased.segments.length, 2);
  assert.equal(erased.points.length, 4);
});

test('Le quote non vengono perse: operazioni distruttive bloccate e unione annullabile', () => {
  const doc = createInkCadDocument();
  const a = line(doc, 0, 0, 3000, 0), b = line(doc, 3500, 0, 3500, 3000);
  const base = prepareCadCommand(doc, { type: 'length', seg: a.id, value: 3000 }).commit(doc).after;
  for (const mode of ['split', 'erase']) {
    assert.equal(command(base, mode, { x: 1500, y: 0 }).commit(base), null);
  }
  const tx = command(base, 'join', getPoint(base, a.p2), getPoint(base, b.p1));
  assert.ok(touchesMeasures(base, tx.preview));
  tx.cancel();
  assert.equal(tx.commit(base), null);
  const move = beginVertexMove(base, a.p2, refinementScale(view(), 12));
  move.move({ x: 3490, y: 10 });
  const result = move.finish().commit(base, true);
  assert.equal(result.before, base);
  assert.equal(result.before.points.length, 4);
  assert.equal(result.after.points.length, 3);
  assert.equal(result.after.constraints[0].value, 3000);
  assert.ok(Math.abs(segmentLength(result.after, result.after.segments[0]) - 3000) < 1e-4);
});

test('Nessuna selezione nascosta o giunzione involontaria fra layer', () => {
  const doc = createInkCadDocument();
  const a = line(doc, 0, 0, 2900, 0);
  line(doc, 3000, 0, 3000, 3000, 'above');
  const pt = { x: 3000, y: 0 };
  assert.equal(snapTarget(doc, a.p2, pt, 20), null);
  assert.equal(manualTap(doc, 'join', a.p2, pt).op, undefined);
  assert.equal(manualTap(doc, 'corner', a.id, pt).op, undefined);
  doc.layers.find(l => l.id === 'above').visible = false;
  assert.equal(manualTap(doc, 'join', null, pt).selected, undefined);
  assert.equal(manualTap(doc, 'erase', null, pt).op, undefined);
});
