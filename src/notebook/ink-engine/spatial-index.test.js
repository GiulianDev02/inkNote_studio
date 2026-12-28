import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  SPATIAL_CELL_SIZE,
  SPATIAL_COLS,
  SPATIAL_ROWS,
  SPATIAL_CELL_COUNT,
  applyStrokeReplacements,
  ensureSpatialIndex,
  indexAppendedStroke,
  invalidateSpatialIndex,
  querySpatialIndicesForRect,
  doesDirtyRectOverlapOtherStrokes
} from './spatial-index.js';
import { invalidateStrokeBBox } from '../render/stroke-geometry.js';

function makeStroke(x0, y0, x1, y1, tool = 'pen', size = 6) {
  return {
    tool,
    size,
    points: [
      { x: x0, y: y0, pressure: 0.5 },
      { x: x1, y: y1, pressure: 0.5 }
    ]
  };
}

describe('ink-engine/spatial-index', () => {
  it('indexes A4 strokes into a 64px 13x18 grid non-enumerably and preserves ascending draw order', () => {
    assert.equal(SPATIAL_CELL_SIZE, 64);
    assert.equal(SPATIAL_COLS, 13);
    assert.equal(SPATIAL_ROWS, 18);
    assert.equal(SPATIAL_CELL_COUNT, 234);

    const s0 = makeStroke(20, 20, 90, 90);
    const s1 = makeStroke(500, 700, 620, 760);
    const s2 = makeStroke(70, 70, 180, 160);
    const pageData = { pageId: 'sp-1', strokes: [s0, s1, s2] };

    const idx = ensureSpatialIndex(pageData);
    assert.ok(idx);
    assert.equal(Object.keys(pageData).includes('_spatialIndex'), false);

    const topLeft = querySpatialIndicesForRect(pageData, { minX: 10, minY: 10, maxX: 120, maxY: 120 }, 16);
    assert.deepEqual(topLeft, [0, 2]);

    const bottomRight = querySpatialIndicesForRect(pageData, { minX: 520, minY: 680, maxX: 600, maxY: 750 }, 16);
    assert.deepEqual(bottomRight, [1]);

    const empty = querySpatialIndicesForRect(pageData, { minX: 250, minY: 400, maxX: 320, maxY: 450 }, 8);
    assert.deepEqual(empty, []);
  });

  it('indexes known appends incrementally and rebuilds on an array replacement', () => {
    const page = { strokes: [makeStroke(8, 8, 18, 18)] };
    indexAppendedStroke(page);
    assert.equal(page._spatialIndex, undefined);
    const index = ensureSpatialIndex(page);
    Object.defineProperty(page.strokes[0], 'points', {
      get() { throw new Error('an append must not traverse existing ink'); }
    });
    for (let i = 0; i < 80; i++) {
      page.strokes.push(makeStroke(300, 300, 330, 330));
      indexAppendedStroke(page);
    }
    assert.equal(index.strokesLen, 81);
    assert.deepEqual(querySpatialIndicesForRect(page, { x: 310, y: 310 }), Array.from({ length: 80 }, (_, i) => i + 1));
    page.strokes = [makeStroke(8, 8, 18, 18)];
    indexAppendedStroke(page);
    assert.deepEqual(querySpatialIndicesForRect(page, { x: 310, y: 310 }), []);
  });

  it('auto-rebuilds when strokes array length/reference changes and respects explicit invalidation', () => {
    const s0 = makeStroke(30, 30, 60, 60);
    const pageData = { pageId: 'sp-2', strokes: [s0] };
    assert.deepEqual(querySpatialIndicesForRect(pageData, { minX: 20, minY: 20, maxX: 80, maxY: 80 }, 12), [0]);

    const s1 = makeStroke(40, 40, 70, 70);
    pageData.strokes.push(s1);
    assert.deepEqual(querySpatialIndicesForRect(pageData, { minX: 20, minY: 20, maxX: 80, maxY: 80 }, 12), [0, 1]);

    // In-place coordinate mutation requires invalidateSpatialIndex
    s1.points[0].x = 400;
    s1.points[0].y = 400;
    s1.points[1].x = 430;
    s1.points[1].y = 430;
    invalidateStrokeBBox(s1);
    invalidateSpatialIndex(pageData);

    assert.deepEqual(querySpatialIndicesForRect(pageData, { minX: 20, minY: 20, maxX: 80, maxY: 80 }, 12), [0]);
    assert.deepEqual(querySpatialIndicesForRect(pageData, { minX: 390, minY: 390, maxX: 440, maxY: 440 }, 12), [1]);
  });

  it('detects dirty-rect overlap against neighboring strokes while ignoring targetStroke', () => {
    const target = makeStroke(40, 40, 100, 100);
    const neighbor = makeStroke(112, 50, 160, 110);
    const distant = makeStroke(500, 800, 600, 850);
    const pageData = { pageId: 'sp-3', strokes: [target, neighbor, distant] };

    assert.equal(
      doesDirtyRectOverlapOtherStrokes(pageData, target, { minX: 20, minY: 20, maxX: 110, maxY: 110 }),
      true
    );
    assert.equal(
      doesDirtyRectOverlapOtherStrokes(pageData, target, { minX: 0, minY: 0, maxX: 50, maxY: 50 }),
      false
    );
  });
});


it('remaps erasures and splits without losing draw order, including growth and empty cells', () => {
  const page = { strokes: Array.from({ length: 42 }, (_, i) =>
    makeStroke(i * 16, 5, i * 16 + 75, 120 + i * 21)) };
  const ref = page.strokes;
  const index = ensureSpatialIndex(page);
  const fragments = [makeStroke(25, 30, 25, 50), makeStroke(25, 110, 67, 151)];
  for (const edits of [
    new Map([[0, fragments], [1, fragments], [33, []]]),
    new Map([[4, []], [28, [makeStroke(100, 25, 115, 40)]]]),
    new Map([[1, fragments]])
  ]) {
    const expected = page.strokes.flatMap((stroke, i) => edits.get(i) ?? [stroke]);
    applyStrokeReplacements(page, edits);
    assert.equal(page.strokes, ref);
    assert.equal(ensureSpatialIndex(page), index);
    assert.deepEqual(page.strokes, expected);
    const fresh = { strokes: expected };
    for (let x = 0; x < 794; x += 64) {
      for (let y = 0; y < 1123; y += 64) {
        const rect = { x, y, w: 60, h: 60 };
        assert.deepEqual(querySpatialIndicesForRect(page, rect, 0), querySpatialIndicesForRect(fresh, rect, 0));
      }
    }
  }
  applyStrokeReplacements(page, new Map(page.strokes.map((_, i) => [i, []])));
  assert.equal(page.strokes.length, 0);
  assert.ok(index.cells.every(cell => cell.length === 0));
});
