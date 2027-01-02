import test from 'node:test';
import assert from 'node:assert/strict';
import { readCadPageFields } from '../../../../shared/persistence/cad-page-format.js';
import { cadPageSpace } from '../cad-coordinates.js';
import { toRadians } from '../cad-angle.js';
import { recognizeCadWriting } from '../cad-dimensioning.js';
import { buildCanonicalDigitGeometry } from '../../shapes/number-recognition.js';
import { addPoint, addSegment, getPoint, segmentAngle, segmentLength } from './model.js';
import { calibrationGroup, prepareCadCommand } from './commands.js';
import { createInkCadDocument } from './inkcad.js';
import { refinePreview } from './refine-auto.js';
import { extendWriting } from './measurements.js';
import { wallScene } from './page-wall-layer.js';
import { angleAt, angleGeometry, angleText, constraintAction, pageWritingScene, pairTarget } from './page-dimensions.js';

const space = cadPageSpace({ cadScaleDenominator: 100 }, { pageId: 'pg' });
const point = (s, x, y) => addPoint(s, x, y).id;
const line = (s, x, y, u, v, layer) => addSegment(s, point(s, x, y), point(s, u, v), undefined, layer);
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-5, x + ' ≠ ' + y);
function apply(s, op) {
  const tx = prepareCadCommand(s, op);
  assert.ok(tx.preview);
  const { after } = tx.commit(s);
  return readCadPageFields({ inkCad: after }).inkCad;
}
function corner() {
  const s = createInkCadDocument();
  const a = line(s, 1000, 1000, 5000, 1000);
  addSegment(s, point(s, 5000, 4000), a.p2);
  return s;
}

test('Automatico: le soglie seguono i pixel del foglio, non i millimetri del modello', () => {
  for (const mmPerPagePx of [0.26, 13, 26.46, 132]) {
    const s = createInkCadDocument();
    const add = (...coords) => line(s, ...coords.map(v => v * mmPerPagePx));
    add(0, 0, 180, 0);
    add(196, 16, 196, 170);
    add(0, 300, 180, 300);
    add(196, 316, 196, 470);
    const before = structuredClone(s);
    const all = refinePreview(s, { mmPerPagePx });
    assert.equal(all.count, 2);
    const area = refinePreview(s, { mmPerPagePx }, new Set(), p => p.y < 200 * mmPerPagePx);
    assert.equal(area.count, 1);
    const skip = refinePreview(s, { mmPerPagePx }, new Set([area.list[0].key]));
    assert.equal(skip.count, 1);
    assert.equal(refinePreview(s, { mmPerPagePx, extend: 10 }).count, 0);
    const result = apply(s, { type: 'applyPreview', draft: all.draft });
    assert.equal(result.points.length, 6);
    assert.deepEqual(s, before);
    assert.equal(refinePreview(result, { mmPerPagePx }).count, 0);
  }
});

test('Automatico: dopo Solo sposta unisce estremi coincidenti, protegge quote e livelli nascosti', () => {
  const s = createInkCadDocument();
  const a = line(s, 0, 0, 4000, 0);
  line(s, 4000, 0, 4000, 3000);
  line(s, 0, 7000, 4000, 7000, 'above');
  line(s, 4000, 7000, 4000, 8000, 'above');
  s.layers.find(l => l.id === 'above').visible = false;
  const opts = { mmPerPagePx: space.mmPerPagePx };
  const proposal = refinePreview(s, opts);
  assert.equal(proposal.count, 1);
  assert.equal(proposal.list[0].type, 'join');
  const measured = apply(s, { type: 'length', seg: a.id, value: 4000 });
  const guarded = refinePreview(measured, opts);
  assert.equal(guarded.count, 0);
  assert.ok(guarded.list[0].blocked);
  assert.deepEqual(guarded.draft, measured);
});

test('Vincoli: orientamento, coppie in ordine inverso e punto fisso sono reversibili', () => {
  const s = corner(), [a, b] = s.segments;
  const hit = seg => ({ line: { seg } });
  const h = apply(s, constraintAction(s, 'horizontal', hit(a)));
  const v = apply(h, constraintAction(h, 'vertical', hit(b)));
  assert.deepEqual(v.constraints.map(c => c.type), ['horizontal', 'vertical']);
  const pinned = apply(v, constraintAction(v, 'pin', { vertex: getPoint(v, a.p1) }));
  assert.equal(pinned.constraints.at(-1).type, 'fixed');
  const first = constraintAction(pinned, 'perpendicular', hit(a)).selected;
  const pair = apply(pinned, constraintAction(pinned, 'perpendicular', hit(b), first));
  const undone = apply(pair, constraintAction(pair, 'perpendicular', hit(a), b.id));
  assert.deepEqual(undone.constraints, pinned.constraints);
  assert.equal(prepareCadCommand(v, constraintAction(v, 'parallel', hit(b), a.id)).preview, null);
  const p = line(s, 1000, 6000, 5000, 6300);
  const parallel = apply(s, constraintAction(s, 'parallel', hit(p), a.id));
  near(segmentAngle(parallel, a, p), 0);
  assert.equal(constraintAction(s, 'parallel', hit(a), a.id), null);
});

test('Prima quota: adatta solo la componente scelta e mantiene il primo estremo', () => {
  const s = corner(), [a, b] = s.segments;
  line(s, 10000, 0, 20000, 0);
  const before = structuredClone(s);
  const op = { type: 'calibrateGroup', seg: a.id, value: 6000 };
  const result = apply(s, op);
  near(segmentLength(result, a), 6000);
  near(segmentLength(result, b), 4500);
  assert.deepEqual(getPoint(result, a.p1), getPoint(s, a.p1));
  assert.deepEqual(result.points.slice(3), s.points.slice(3));
  assert.deepEqual(s, before);
  assert.equal(calibrationGroup(result, b.id), null);
  assert.equal(prepareCadCommand(result, op).preview, null);
  const fixed = apply(s, { type: 'pin', id: b.p1 });
  assert.equal(calibrationGroup(fixed, a.id), null);
  s.segments[1].layerId = 'below';
  s.layers.find(l => l.id === 'below').visible = false;
  assert.equal(calibrationGroup(s, a.id), null);
});

test('Elimina parete rispetta i vincoli propri senza farsi bloccare da altri rilievi', () => {
  const s = corner(), [a] = s.segments;
  const separate = line(s, 8000, 0, 10000, 0);
  const constrained = apply(s, { type: 'axis', id: a.id, direction: 'horizontal' });
  const result = apply(constrained, { type: 'removeLine', id: separate.id });
  assert.deepEqual(result.constraints, constrained.constraints);
  assert.equal(prepareCadCommand(result, { type: 'removeLine', id: a.id }).preview, null);
  const pinned = apply(s, { type: 'pin', id: separate.p1 });
  assert.equal(prepareCadCommand(pinned, { type: 'removeLine', id: separate.id }).preview, null);
});

test('Quota a penna: lettura 4,50 sulla parete proiettata, senza applicazione implicita', () => {
  const s = createInkCadDocument();
  const mm = space.mmPerPagePx;
  const wall = line(s, 100 * mm, 200 * mm, 400 * mm, 200 * mm);
  line(s, 100 * mm, 181 * mm, 400 * mm, 181 * mm, 'above');
  s.layers.find(l => l.id === 'above').visible = false;
  const scene = pageWritingScene(wallScene(s, space, 'm'), true);
  assert.equal(scene.lines.length, 1);
  const digit = (n, x) => buildCanonicalDigitGeometry('digit_' + n,
    { minX: x, minY: 156, maxX: x + 20, maxY: 190, w: 20, h: 34 });
  let job = null;
  for (const stroke of [digit(4, 190), { points: [{ x: 215, y: 188 }, { x: 216, y: 191 }] },
    digit(5, 224), digit(0, 250)]) job = extendWriting(scene, job, stroke);
  assert.equal(job.seg.id, wall.id);
  assert.equal(recognizeCadWriting(job.strokes, job.angleRad, { physScale: 1, preview: true }).value, 4.5);
  assert.equal(s.constraints.length, 0);
});

test('Angolo nel settore: orientamento dei lati, conversione gon e conservazione alla riapertura', () => {
  const s = corner(), [a, b] = s.segments;
  const lines = wallScene(s, space, 'm');
  const v = lines[0].b;
  const pair = angleAt(s, lines, space, { x: v.x - 25, y: v.y + 25 }, 80);
  near(pair.value, Math.PI / 2);
  assert.equal(angleText(pair.value, 'gon'), '100 gon');
  assert.equal(angleAt(s, lines, space, { x: v.x + 25, y: v.y + 25 }, 80), null);
  const measured = apply(s, { ...pair, value: toRadians(90, 'gon') });
  const reverse = pairTarget(measured, b, a);
  assert.equal(reverse.id, measured.constraints[0].id);
  near(segmentAngle(measured, a, b), toRadians(81, 'deg'));
  assert.equal(angleText(reverse.value, 'deg'), '81°');
  assert.ok(angleGeometry(measured, reverse, space).d);
  const corrected = apply(measured, { ...pair, value: Math.PI / 2 });
  assert.equal(corrected.constraints.length, 1);
  const removed = apply(corrected, { type: 'remove', id: reverse.id });
  assert.equal(removed.constraints.length, 0);
});

test('Angolo ambiguo: servono due lati espliciti, anche per segmenti senza vertice comune', () => {
  const s = corner(), [a, b] = s.segments;
  addSegment(s, a.p2, point(s, 3000, 3000));
  const lines = wallScene(s, space, 'm');
  const v = lines[0].b;
  assert.equal(angleAt(s, lines, space, v, 80, a.p2), null);
  assert.equal(angleAt(s, lines, space, { x: v.x - 36, y: v.y + 20 }, 80), null);
  const c = line(s, 10000, 0, 10000, 2600);
  const pair = pairTarget(s, a, c);
  assert.ok(angleGeometry(s, pair, space).label);
  assert.equal(angleGeometry(s, pair, space).d, undefined);
  assert.ok(pairTarget(s, a, b));
  assert.equal(pairTarget(s, a, a), null);
});
