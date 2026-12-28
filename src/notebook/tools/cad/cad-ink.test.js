import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captureCadBatch, takeCadPoints, appendCadPoint } from './cad-ink.js';
import { validLength } from './cad-length-editor.js';

test('CAD snapshot uses raw XY and the pad distance at different page zoom levels', () => {
  for (const zoom of [2,3,4]) {
    const stroke = {points: [{x:10,y:15}], captureScale: zoom};
    const pad = [{x:10*zoom,y:15*zoom}];
    const batch = [0.2,0.6,2,2.1,5].map(dx => ({x:10*zoom+dx,y:15*zoom,pressure:0.3}));
    for (const p of batch) appendCadPoint(pad, p.x, p.y);
    captureCadBatch(stroke, batch, {scaleX:1/zoom, scaleY:1/zoom});
    stroke.points.push({x:100,y:100});
    batch[2].x = -1;
    const points = takeCadPoints(stroke);
    assert.equal(points.length, 3);
    points.forEach(({x,y},i) => assert.ok(Math.hypot(x*zoom-pad[i].x,y*zoom-pad[i].y) < 0.001));
    assert.deepEqual(takeCadPoints(stroke), stroke.points);
    assert.deepEqual(Object.keys(stroke), ['points','captureScale']);
  }
});

test('A long gesture falls back to the full live path without retaining a prefix', () => {
  const stroke = {points: [{x:0,y:0},{x:0,y:2000}]};
  captureCadBatch(stroke, Array.from({length:600}, (_,i) => ({x:0,y:i*2})));
  assert.deepEqual(takeCadPoints(stroke), stroke.points);
});

test('Manual CAD values must be finite positive decimal amounts', () => {
  for (const text of ['123,5','123.5','0,025','10']) assert.ok(validLength(text));
  for (const text of ['','0','0,00','12,','12.','1,2.3','-1','1e3','1 2','9'.repeat(310)]) {
    assert.equal(validLength(text), false);
  }
});
