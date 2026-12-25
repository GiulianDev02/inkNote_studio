import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packStrokes, unpackStrokes, unpackEditorStrokes } from '../../shared/persistence/serialization.js';
import { attachLazyStrokes, isPageStrokesUnpacked } from '../../shared/persistence/lazy-strokes.js';
import { prepareThumbnailPagePayload } from '../../library/library-thumbnail-core.js';
import { getRawStrokeBBox, translateStrokeInPlace } from '../render/stroke-geometry.js';
import { computeHistoryStateHash } from '../history/history-helpers.js';
import { collectTileStrokes, encodeTileBatchStrokes } from '../render/tiles/tile-renderer.js';
import { ensureSpatialIndex, querySpatialIndicesForRect } from '../ink-engine/spatial-index.js';
import { getDiagnosticPageStats } from '../ink-engine/input-diagnostics.js';
import { preparePdfPage, decodePdfPage } from './pdf-page.js';
import { createStrokeWindowScheduler, warmRect, updateStrokeWindow } from './stroke-window.js';

const left = { minX: 0, minY: 0, maxX: 120, maxY: 200, sx: 3 };
const right = { ...left, minX: 540, maxX: 740 };

function stroke(x, tool = 'marker') {
  return {
    tool, color: '#004477', size: 3, opacity: 1, style: 'solid',
    postBaked: true, curveInterpolation: 'bspline',
    ...(tool === 'pencil' ? { grainSeed: 4321 } : {}),
    points: Array.from({ length: 60 }, (_, j) => ({
      x: x + j / 3, y: 50 + Math.sin(j), pressure: 0.1 + j / 100,
      tiltX: 20, tiltY: -10, speed: 0.22, pointerType: 'pen',
      timeStamp: 240 + j / 3, twist: 315 - j
    }))
  };
}

function fixture() {
  const packed = packStrokes([stroke(10), stroke(210, 'pencil'), stroke(610, 'pen'), stroke(630, 'highlighter')]);
  return { packed, page: { strokes: unpackEditorStrokes(packed) } };
}

function cold(strokes) {
  return strokes.map(s => !!s._deferredPoints);
}

test('spatial lookup, history, diagnostics, thumbnail, worker and PDF leave compact strokes asleep', () => {
  const { packed, page } = fixture();
  const eager = { strokes: unpackStrokes(packed) };
  assert.deepEqual(getRawStrokeBBox(page.strokes[2]), getRawStrokeBBox(eager.strokes[2]));
  assert.deepEqual(querySpatialIndicesForRect(page, left), querySpatialIndicesForRect(eager, left));
  assert.deepEqual(collectTileStrokes(page, right).hlIndices, [3]);
  assert.deepEqual(collectTileStrokes(page, right).inkIndices, [2]);
  assert.equal(computeHistoryStateHash(page), computeHistoryStateHash(eager));
  assert.deepEqual(getDiagnosticPageStats(page), getDiagnosticPageStats(eager));
  assert.deepEqual(encodeTileBatchStrokes(page.strokes), encodeTileBatchStrokes(eager.strokes));
  assert.deepEqual(prepareThumbnailPagePayload(page).strokes, packed);
  const pdf = preparePdfPage(page, 0);
  assert.deepEqual(decodePdfPage(structuredClone(pdf.page, { transfer: pdf.transfer })),
    decodePdfPage(preparePdfPage(eager, 0).page));
  assert.ok(packed.every(s => s.packed.byteLength && s.twist.byteLength));
  assert.deepEqual(packStrokes(page.strokes), packed);
  assert.deepEqual(cold(page.strokes), [true, true, true, true]);
});

test('directional prefetch and hysteresis preserve identity, index, order and grain on return', () => {
  const { packed, page } = fixture();
  const { strokes } = page;
  const before = strokes.slice();
  const index = ensureSpatialIndex(page);
  updateStrokeWindow(strokes, left);
  assert.deepEqual(cold(strokes), [false, true, true, true]);
  updateStrokeWindow(strokes, warmRect({ ...left, minX: 25 }, left));
  assert.deepEqual(cold(strokes), [false, false, true, true]);
  updateStrokeWindow(strokes, left, { release: true });
  assert.deepEqual(cold(strokes), [false, false, true, true]);
  updateStrokeWindow(strokes, right);
  updateStrokeWindow(strokes, right, { release: true });
  assert.deepEqual(cold(strokes), [true, true, false, false]);
  assert.equal(ensureSpatialIndex(page), index);
  assert.ok(strokes.every((s, i) => s === before[i]));
  assert.equal(strokes[1].grainSeed, 4321);
  assert.deepEqual(strokes[1].points, unpackStrokes(packed)[1].points);
  assert.deepEqual(packStrokes(strokes), packed);
});

test('writes invalidate deferred data and stale or pending geometry is never discarded', () => {
  const { page: { strokes } } = fixture();
  const [a, b, c, d] = strokes;
  const replacement = stroke(460).points;
  getRawStrokeBBox(a);
  a.points = replacement;
  assert.equal(getRawStrokeBBox(a).minX, 460);
  assert.equal(packStrokes([a])[0].packed[0], 460);
  translateStrokeInPlace(b, 100, 40);
  c.points[8].y = 190;
  assert.equal(d.points.length, 60);
  d._postSmoothPending = true;
  updateStrokeWindow(strokes, left, { release: true });
  assert.deepEqual(cold(strokes), [true, false, false, false]);
  assert.deepEqual(a.points, replacement);
  assert.equal(b.points[0].x, 310);
  assert.equal(c.points[8].y, 190);
});

test('new ballpoint omits tilt on disk while legacy and other tools keep it', () => {
  const live = [stroke(410), stroke(455), stroke(530, 'pencil'), stroke(580, 'pen')];
  live[0]._omitTilt = true;
  const original = structuredClone(live);
  const packed = packStrokes(live);
  const expected = encodeTileBatchStrokes(live, { fullPrecision: true });
  assert.deepEqual(packed.map(s => s.packed[3]), [0,20,20,20]);
  assert.deepEqual(packed.map(s => s.packed[4]), [0,-10,-10,-10]);
  updateStrokeWindow(live, left, { release: true });
  assert.ok(live.every(s => s._deferredPoints));
  assert.deepEqual(encodeTileBatchStrokes(live, { fullPrecision: true }), expected);
  assert.deepEqual(packStrokes(live), packed);
  assert.ok(live.every(s => s._deferredPoints));
  assert.deepEqual(live.map(s => s.points), original.map(s => s.points));
});

test('a budgeted pass resumes, then yields to edits and ignores pages closed or still packed', t => {
  const { page, packed } = fixture();
  const lazy = {};
  attachLazyStrokes(lazy, packed, unpackEditorStrokes);
  const next = updateStrokeWindow(page.strokes, right, { shouldYield: () => true });
  assert.equal(next, 1);
  updateStrokeWindow(page.strokes, right, { start: next });
  assert.deepEqual(cold(page.strokes), [true, true, false, false]);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let drawing = true;
  const scheduler = createStrokeWindowScheduler({
    busy: () => drawing, moving: () => false, current: p => !!p, now: Date.now
  });
  scheduler.update([{ page, vis: left }, { page: lazy, vis: right }], 'low');
  t.mock.timers.tick(20);
  assert.equal(cold(page.strokes)[0], true);
  drawing = false;
  t.mock.timers.tick(180);
  assert.equal(cold(page.strokes)[0], false);
  assert.equal(isPageStrokesUnpacked(lazy), false);
  scheduler.forget(page);
  t.mock.timers.tick(1000);
  assert.deepEqual(cold(page.strokes), [false, true, false, false]);
  scheduler.update([{ page, vis: left }], 'low');
  t.mock.timers.tick(20);
  t.mock.timers.tick(900);
  assert.deepEqual(cold(page.strokes), [false, true, true, true]);
  scheduler.update([{ page, vis: right }], 'high');
  scheduler.reset();
  t.mock.timers.tick(1000);
  assert.deepEqual(cold(page.strokes), [false, true, true, true]);
});

test('editing at constant zoom schedules only an idle release after the last edit', t => {
  const { page } = fixture();
  const s = page.strokes;
  void s[2].points;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const scheduler = createStrokeWindowScheduler({
    busy: () => false, moving: () => false, current: p => p === page, now: Date.now
  });
  scheduler.releaseAfterEdit([{ page, vis: left }], 'balanced');
  t.mock.timers.tick(500);
  scheduler.releaseAfterEdit([{ page, vis: left }], 'balanced');
  t.mock.timers.tick(500);
  assert.deepEqual(cold(s), [true, true, false, true]);
  t.mock.timers.tick(500);
  assert.ok(cold(s).every(Boolean));
});
