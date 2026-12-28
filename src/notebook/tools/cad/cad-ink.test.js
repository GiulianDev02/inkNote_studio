import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  beginNumericInk, captureNumericBatch, takeNumericInk, appendPadSamples,
  clearNumericInk, recordNumericCandidate, wantsNumericInk, MAX_TRACE_POINTS
} from '../shapes/recognition-ink.js';
import { validLength } from './cad-length-editor.js';

test('CAD snapshot uses raw XY and the pad distance at different page zoom levels', () => {
  for (const zoom of [2,3,4]) {
    const stroke = {points: [{x:10,y:15}], captureScale: zoom};
    const pad = [{x:10*zoom,y:15*zoom}];
    const batch = [0.2,0.6,2,2.1,5].map(dx => ({x:10*zoom+dx,y:15*zoom,pressure:0.3}));
    const event = p => ({ clientX: p.x + 10, clientY: p.y + 10 });
    appendPadSamples(pad, { ...event(batch.at(-1)), getCoalescedEvents: () =>
      batch.slice(0, -1).map(event) }, { left: 10, top: 10 });
    beginNumericInk(stroke);
    captureNumericBatch(stroke, batch, {scaleX:1/zoom, scaleY:1/zoom});
    stroke.points.push({x:100,y:100});
    batch[2].x = -1;
    const points = takeNumericInk(stroke);
    assert.equal(points.length, 3);
    points.forEach(({x,y},i) => assert.ok(Math.hypot(x*zoom-pad[i].x,y*zoom-pad[i].y) < 0.001));
    assert.deepEqual(takeNumericInk(stroke), stroke.points);
    assert.deepEqual(Object.keys(stroke), ['points','captureScale']);
  }
});

test('An overflow rejects the entire recognition trace, never a prefix or the live path', () => {
  const stroke = {points: [{x:0,y:0},{x:0,y:2000}]};
  beginNumericInk(stroke);
  captureNumericBatch(stroke, Array.from({length:MAX_TRACE_POINTS + 2}, (_,i) => ({x:0,y:i*2})));
  assert.deepEqual(takeNumericInk(stroke), []);
  assert.deepEqual(takeNumericInk(stroke), []); // CAD and notebook both decline it.
});

test('Manual CAD values must be finite positive decimal amounts', () => {
  for (const text of ['123,5','123.5','0,025','10']) assert.ok(validLength(text));
  for (const text of ['','0','0,00','12,','12.','1,2.3','-1','1e3','1 2','9'.repeat(310)]) {
    assert.equal(validLength(text), false);
  }
});

test('Capture is opt-in in the notebook and independent of Numbers in CAD', () => {
  assert.ok(wantsNumericInk({ cadEnabled: true, snapNumbers: false }));
  assert.ok(wantsNumericInk({ snapShapes: true, snapNumbers: true }));
  assert.ok(!wantsNumericInk({ snapShapes: false, snapNumbers: true }));
  assert.ok(!wantsNumericInk({ snapShapes: true, snapNumbers: false }));
});

test('Two recent raw paths are not attached to ink, carried across profiles or matched to distant ink', () => {
  const stroke = { points: [{x: 2, y: 3}, {x: 10, y: 13}] };
  const refs = new Map([[0, stroke]]);
  const next = () => [{origIndex: 0}];
  clearNumericInk();
  recordNumericCandidate(stroke, stroke.points, [], refs);
  const c = next();
  assert.ok(recordNumericCandidate({}, [{x:0, y:8}, {x:20, y:8}], c, refs));
  assert.deepEqual(c[0].numericPoints, stroke.points);
  assert.deepEqual(Object.keys(stroke), ['points']);
  assert.ok(!recordNumericCandidate({}, [{x:80, y:0}, {x:90, y:20}], next(), refs));
  recordNumericCandidate(stroke, stroke.points, [], refs);
  clearNumericInk();
  assert.ok(!recordNumericCandidate({}, stroke.points, next(), refs));
});
