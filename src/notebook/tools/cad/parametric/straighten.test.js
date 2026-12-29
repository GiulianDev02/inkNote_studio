import test from 'node:test';
import assert from 'node:assert/strict';
import { straighten } from './straighten.js';
import { appendProposal, insideArea } from './survey.js';
import { createSketch, segmentAngle, createSampleAngleSketch } from './model.js';
import { trySketchEdit } from './solver.js';
import { partitionSketch } from './components.js';

const stroke = (...pairs) => pairs.map(([x, y]) => ({ x, y }));
function convert(raw, options) {
  const proposal = straighten(raw, options);
  const sketch = createSketch();
  assert.ok(trySketchEdit(sketch, draft => appendProposal(draft, proposal)).converged);
  return sketch;
}

test('stanza a mano libera: un tratto, quattro vertici condivisi, sorgente intatta', () => {
  const raw = [stroke([0,0],[20,1],[85,3],[120,-2],[169,2],[189,5],[194,10],
    [196,30],[194,75],[197,110],[193,145],[187,148],[151,146],[110,149],
    [50,151],[3,146],[1,115],[-3,65],[1,30],[3,2])];
  const before = structuredClone(raw);
  const s = convert(raw);
  assert.equal(s.points.length, 4);
  assert.equal(s.segments.length, 4);
  assert.equal(s.constraints.length, 0);
  assert.equal(s.segments.at(-1).p2, s.segments[0].p1);
  assert.deepEqual(raw, before);
});

test('rette prolungate o tagliate nello spigolo senza imporre gli assi del foglio', () => {
  const s = convert([stroke([0,0],[103,0]), stroke([100,5],[100,80])]);
  assert.equal(s.points.length, 3);
  assert.ok(Math.hypot(s.points[1].x - 100, s.points[1].y) < 1e-6);
  assert.equal(s.segments[0].p2, s.segments[1].p1);
});

test('correzione relativa su stanza ruotata, disattivabile e senza vincoli permanenti', () => {
  function angle(deg, settings) {
    const ray = a => [120 * Math.cos(a * Math.PI / 180), 120 * Math.sin(a * Math.PI / 180)];
    const s = convert([stroke([0,0],ray(22)), stroke(ray(22 + deg),[0,0])], settings);
    assert.equal(s.constraints.length, 0);
    assert.ok(s.points[1].y > 40);
    return segmentAngle(s, ...s.segments) * 180 / Math.PI;
  }
  for (const [deg, options, expected] of [[89,{},90],[91.5,{},90],[93,{},93],
    [85,{},85],[89,{square:false},89],[93,{degrees:4},90]]) {
    assert.ok(Math.abs(angle(deg, options) - expected) < 1e-6);
  }
});

test('T collegata alla parete senza spezzarne la quota; incrocio libero', () => {
  const wall = stroke([0,0],[200,0]);
  const tee = convert([wall, stroke([100,90],[100,5])]);
  assert.equal(tee.segments.length, 2);
  assert.equal(tee.constraints[0].type, 'pointOnLine');
  assert.equal(partitionSketch(tee).groups.length, 1);
  assert.ok(Math.abs(tee.points.at(-1).y) < 1e-6);
  const cross = convert([wall, stroke([100,90],[100,-90])]);
  assert.equal(partitionSketch(cross).groups.length, 2);
});

test('soglie e fusione: non chiude il varco né collega pareti parallele', () => {
  const wall = stroke([0,0],[100,0]);
  const next = stroke([102,0],[160,0]);
  assert.equal(straighten([wall,next]).lines.length, 1);
  assert.equal(straighten([wall,next], { merge: false }).lines.length, 2);
  assert.equal(straighten([wall,next], { join: 0 }).points.length, 4);
  assert.equal(straighten([wall,stroke([108,0],[160,0])]).points.length, 4);
  assert.equal(straighten([wall,stroke([100,8],[0,8])]).points.length, 4);
});

test('cerchi, note corte e campioni ripetuti restano inchiostro', () => {
  const circle = Array.from({ length: 121 }, (_, i) =>
    ({ x: 65 * Math.cos(i * Math.PI / 60), y: 65 * Math.sin(i * Math.PI / 60) }));
  const raw = [circle, stroke([1,1],[1,1]), stroke([0,0],[10,0],[5,11])];
  const result = straighten(raw);
  assert.equal(result.lines.length, 0);
  assert.deepEqual(result.rest, raw);
});

test('esclusione di un singolo lato, ricalcolo e aggiunta a geometria già quotata', () => {
  const raw = [stroke([0,0],[120,0],[120,100],[0,100])];
  const all = straighten(raw);
  const subset = straighten(raw, {}, new Set([all.candidates[1].key]));
  assert.equal(subset.lines.length, 2);
  assert.equal(subset.rest.length, 1);
  assert.equal(subset.rest[0][0].x, 120);
  assert.equal(subset.rest[0].at(-1).y, 100);
  assert.deepEqual(straighten(raw), all);
  const s = createSampleAngleSketch();
  const old = structuredClone(s.constraints);
  assert.ok(trySketchEdit(s, draft => appendProposal(draft, subset)).converged);
  assert.deepEqual(s.constraints, old);
  assert.equal(s.segments.length, 4);
});

test('selezione temporanea concava distingue gli appunti fuori area', () => {
  const polygon = stroke([0,0],[100,0],[100,50],[50,50],[50,100],[0,100]);
  assert.ok(insideArea({x:25,y:75}, polygon));
  assert.ok(!insideArea({x:75,y:75}, polygon));
});
