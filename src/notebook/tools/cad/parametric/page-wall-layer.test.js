import test from 'node:test';
import assert from 'node:assert/strict';
import { cadPageView } from '../cad-coordinates.js';
import { createInkCadDocument } from './inkcad.js';
import { prepareCadCommand } from './commands.js';
import { wallScene, wallHit } from './page-wall-layer.js';

const page = { pageId: 'pg_A' };
function view(zoom, denominator = 100) {
  return cadPageView({ cadPageScales: { pg_A: denominator }, cadScaleDenominator: 20 },
    page, { left: -82, top: 47, width: 794 * zoom, height: 1123 * zoom });
}
const start = { x: 2000, y: 2000 }, end = { x: 6000, y: 2000 };
const base = createInkCadDocument();
const wall = prepareCadCommand(base, { type: 'line', start, end }).commit(base).after;
const seg = wall.segments[0];
const doc = prepareCadCommand(wall, { type: 'length', seg: seg.id, value: 4000 }).commit(wall).after;

test('Proiezione e hit test: tolleranza in pixel schermo con pan e diversi zoom', () => {
  for (const zoom of [0.5, 1, 3]) {
    const v = view(zoom);
    const p = v.modelToScreen(start);
    assert.equal(wallHit(doc, v, { x: p.x, y: p.y + 10 }, 12).vertex.id, seg.p1);
    assert.equal(wallHit(doc, v, { x: p.x, y: p.y + 13 }, 12).vertex, null);
    const mid = v.modelToScreen({ x: 4000, y: 2000 });
    assert.equal(wallHit(doc, v, mid, 12).line.seg.id, seg.id);
    const label = v.pageToScreen(wallScene(doc, v, 'm')[0].label);
    assert.equal(wallHit(doc, v, label, 4).line.seg.id, seg.id);
    assert.equal(wallHit(doc, v, label, 4, false).line, null);
  }
});

test('Il cambio di scala raddoppia la proiezione senza cambiare la misura né creare vincoli', () => {
  const a = wallScene(doc, view(1), 'm')[0];
  const b = wallScene(doc, view(1, 50), 'cm')[0];
  assert.equal(b.b.x - b.a.x, 2 * (a.b.x - a.a.x));
  assert.equal(a.mm, b.mm);
  assert.equal(a.text, '4,00 m');
  assert.equal(b.text, '400,0 cm');
  assert.equal(wallScene(wall, view(1), 'mm')[0].constraint, undefined);
  const hidden = structuredClone(doc);
  hidden.layers.find(l => l.id === 'section').visible = false;
  assert.deepEqual(wallScene(hidden, view(1), 'm'), []);
});
