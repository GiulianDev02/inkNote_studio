import test from 'node:test';
import assert from 'node:assert/strict';
import { packEditorStrokes, packStrokes, unpackEditorStrokes } from '../../shared/persistence/serialization.js';
import { ensureSpatialIndex, applyStrokeReplacements } from '../ink-engine/spatial-index.js';
import { findStrokesIntersectingScribble as hits } from './scribble-hit-test.js';
import { buildReleaseCandidateSnapshots } from './shapes/release-recognition-core.js';
import { measurePointMemory } from '../ink-engine/ink-memory.js';

function stroke(x, y, varying = false) {
  return {
    tool: 'pen', size: 2, color: '#221144', postBaked: true,
    points: Array.from({ length: 10 }, (_, i) => ({
      x, y: y + i, speed: 0.1, pressure: 0.4, tiltX: varying ? i : 10, pointerType: 'pen'
    }))
  };
}
const path = [{ x: 8, y: 33 }, { x: 65, y: 33 }, { x: 155, y: 33 }];

test('incremental preview includes the joining segment and leaves packed candidates asleep', () => {
  const raw = [...packStrokes([stroke(12, 30)]), ...packEditorStrokes([stroke(103, 30, true), stroke(137, 30), stroke(28, 76)])];
  const page = { strokes: unpackEditorStrokes(raw) };
  assert.deepEqual(hits(path.slice(0, 2), page, 3), [0]);
  assert.deepEqual(hits(path, page, 3, 1), [1, 2]);
  assert.deepEqual(hits(path, page, 3), [0, 1, 2]);
  assert.deepEqual(hits([], page), []);
  assert.ok(page.strokes.every(s => s._deferredPoints));
});

test('release uses current indices after a change, keeping stroke identities and index', () => {
  const page = { strokes: [stroke(12,30), stroke(103,30), stroke(510,98)] };
  const index = ensureSpatialIndex(page);
  const original = page.strokes;
  const last = original.at(-1);
  assert.deepEqual(hits(path, page), [0, 1]);
  applyStrokeReplacements(page, new Map([[0, []]]));
  const indices = hits(path, page);
  assert.deepEqual(indices, [0]);
  applyStrokeReplacements(page, new Map(indices.map(i => [i, []])));
  assert.equal(ensureSpatialIndex(page), index);
  assert.equal(page.strokes, original);
  assert.deepEqual(page.strokes, [last]);
  assert.deepEqual(hits(path, page), []);
});

test('recognition returns the same recent and nearby XY without retaining newly expanded strokes', () => {
  const raw = packEditorStrokes([stroke(14,32), ...Array.from({ length: 44 }, (_, i) => stroke(560, 420+i, i%2))]);
  const page = { strokes: unpackEditorStrokes(raw) };
  const result = buildReleaseCandidateSnapshots(path, page.strokes, { scale: 3 });
  assert.equal(result.candidates.length, 31);
  assert.equal(result.targetRefs.get(0), page.strokes[0]);
  assert.ok(page.strokes.every(s => s._deferredPoints));
  ensureSpatialIndex(page);
  void page.strokes[3].points;
  const stats = measurePointMemory(page, { minX: 0, minY: 0, maxX: 100, maxY: 100 });
  assert.equal(stats.expandedOutsideView, 1);
  assert.equal(stats.compactStrokes, 44);
  for (const s of page.strokes) void s.points;
  assert.deepEqual(buildReleaseCandidateSnapshots(path, page.strokes, { scale: 3 }).candidates, result.candidates);
});
