import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { buildEraserRedrawOptions, replaceArrayInPlace } from './eraser-helpers.js';

describe('eraser helpers (no sync tile rebuild & stable strokes array ref)', () => {
  it('always disables synchronous base and HD tile cache rebuilds during eraser batches', () => {
    const optsNoRect = buildEraserRedrawOptions(null);
    assert.deepEqual(optsNoRect, {
      skipCacheBuild: true,
      skipHdCacheBuild: true
    });

    const dirtyRect = { minX: 10, minY: 20, maxX: 90, maxY: 120 };
    const optsWithRect = buildEraserRedrawOptions(dirtyRect);
    assert.deepEqual(optsWithRect, {
      dirtyRect,
      skipCacheBuild: true,
      skipHdCacheBuild: true
    });
  });

  it('updates pageData.strokes in place without changing array reference identity', () => {
    const s1 = { id: 1 };
    const s2 = { id: 2 };
    const s3 = { id: 3 };
    const strokes = [s1, s2, s3];
    const refBefore = strokes;

    const res = replaceArrayInPlace(strokes, [s1, s3]);
    assert.equal(res, refBefore);
    assert.equal(strokes, refBefore);
    assert.deepEqual(strokes, [s1, s3]);

    replaceArrayInPlace(strokes, []);
    assert.equal(strokes, refBefore);
    assert.equal(strokes.length, 0);
  });
});
