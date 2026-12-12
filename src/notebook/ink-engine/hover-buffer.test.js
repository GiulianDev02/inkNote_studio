import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createHoverPreContactBuffer,
  recordPenHoverSample,
  consumeHoverPreContactTrail,
  clearHoverBuffer
} from './hover-buffer.js';

describe('ink-engine/hover-buffer: pre-contact hover ring buffer', () => {
  it('records fresh pen hover samples in bounded ring and consumes single-shot trail on touchdown', () => {
    const buf = createHoverPreContactBuffer({ capacity: 6, maxAgeMs: 85, maxAnchorGapPx: 32 });

    // Non-pen events are ignored
    assert.equal(buf.recordSample({ x: 10, y: 10, pointerType: 'mouse', timeStamp: 100 }, 0), false);
    assert.equal(buf.getSize(), 0);

    for (let i = 0; i < 8; i++) {
      assert.equal(
        buf.recordSample({ x: 100 + i * 5, y: 200 + i * 2, pointerType: 'pen', timeStamp: 1000 + i * 8 }, 0),
        true
      );
    }
    assert.equal(buf.getSize(), 6);

    const trail = buf.consumeTrail({ x: 140, y: 216, timeStamp: 1066 }, 0);
    assert.equal(trail.length, 4);
    assert.deepEqual(trail[0], { x: 120, y: 208, timeStamp: 1032 });
    assert.deepEqual(trail[3], { x: 135, y: 214, timeStamp: 1056 });

    // Single-shot consumption: buffer is now empty
    assert.equal(buf.getSize(), 0);
    assert.deepEqual(buf.consumeTrail({ x: 142, y: 217, timeStamp: 1070 }, 0), []);
  });

  it('rejects stale trails, page mismatches, stationary jitter, and large jumps', () => {
    const buf = createHoverPreContactBuffer();

    // 1. Stale timestamps (> 85 ms)
    buf.recordSample({ x: 10, y: 10, pointerType: 'pen', timeStamp: 100 }, 1);
    buf.recordSample({ x: 16, y: 12, pointerType: 'pen', timeStamp: 110 }, 1);
    assert.deepEqual(buf.consumeTrail({ x: 20, y: 13, timeStamp: 250 }, 1), []);

    // 2. Stationary jitter (< 1.5 px total span)
    buf.recordSample({ x: 50, y: 50, pointerType: 'pen', timeStamp: 500 }, 1);
    buf.recordSample({ x: 50.1, y: 50.1, pointerType: 'pen', timeStamp: 508 }, 1);
    buf.recordSample({ x: 50.2, y: 50.2, pointerType: 'pen', timeStamp: 516 }, 1);
    assert.equal(buf.getSize(), 1, 'sub-threshold jitter merges into current slot');
    assert.deepEqual(buf.consumeTrail({ x: 50.4, y: 50.3, timeStamp: 524 }, 1), []);

    // 3. Large spatial gap (> 32 px)
    buf.recordSample({ x: 10, y: 10, pointerType: 'pen', timeStamp: 600 }, 1);
    buf.recordSample({ x: 18, y: 12, pointerType: 'pen', timeStamp: 608 }, 1);
    assert.deepEqual(buf.consumeTrail({ x: 90, y: 90, timeStamp: 616 }, 1), []);

    // 4. Page mismatch
    buf.recordSample({ x: 10, y: 10, pointerType: 'pen', timeStamp: 700 }, 1);
    buf.recordSample({ x: 18, y: 12, pointerType: 'pen', timeStamp: 708 }, 1);
    assert.deepEqual(buf.consumeTrail({ x: 24, y: 14, timeStamp: 716 }, 2), []);
  });

  it('shared module singleton records, consumes, and clears cleanly', () => {
    clearHoverBuffer();
    recordPenHoverSample({ x: 40, y: 60, pointerType: 'pen', timeStamp: 2000 }, 0);
    recordPenHoverSample({ x: 48, y: 64, pointerType: 'pen', timeStamp: 2008 }, 0);
    const out = consumeHoverPreContactTrail({ x: 55, y: 68, timeStamp: 2016 }, 0);
    assert.equal(out.length, 2);
    clearHoverBuffer();
    assert.deepEqual(consumeHoverPreContactTrail({ x: 58, y: 70, timeStamp: 2020 }, 0), []);
  });

  it('normalizes minStepPx, maxAnchorGapPx, and minSpanPx across viewport scale and relPhys', () => {
    const buf = createHoverPreContactBuffer({ minStepPx: 0.75, maxAnchorGapPx: 32, minSpanPx: 1.5 });

    // At 2.5x zoom-in, a 0.5 page-px step equals 1.25 CSS screen px (> 0.75) and must be recorded distinctly
    const zoomIn = { scale: 2.5, relPhys: 1.0 };
    buf.recordSample({ x: 100.0, y: 100.0, pointerType: 'pen', timeStamp: 100 }, 0, zoomIn);
    buf.recordSample({ x: 100.5, y: 100.0, pointerType: 'pen', timeStamp: 108 }, 0, zoomIn);
    buf.recordSample({ x: 101.0, y: 100.0, pointerType: 'pen', timeStamp: 116 }, 0, zoomIn);
    assert.equal(buf.getSize(), 3);
    // Total span 1.0 page px = 2.5 screen px (> 1.5)
    const trailIn = buf.consumeTrail({ x: 101.5, y: 100.0, timeStamp: 124 }, 0, zoomIn);
    assert.equal(trailIn.length, 3);

    // At 2.5x zoom-in, a 20 page-px gap equals 50 screen px (> 32) and must be rejected
    buf.recordSample({ x: 10, y: 10, pointerType: 'pen', timeStamp: 200 }, 0, zoomIn);
    buf.recordSample({ x: 11, y: 10, pointerType: 'pen', timeStamp: 208 }, 0, zoomIn);
    assert.deepEqual(buf.consumeTrail({ x: 31, y: 10, timeStamp: 216 }, 0, zoomIn), []);

    // At 0.5x zoom-out, a 48 page-px gap equals 24 screen px (< 32) and remains accepted
    const zoomOut = { scale: 0.5, relPhys: 1.5 };
    buf.recordSample({ x: 10, y: 10, pointerType: 'pen', timeStamp: 300 }, 0, zoomOut);
    buf.recordSample({ x: 18, y: 10, pointerType: 'pen', timeStamp: 308 }, 0, zoomOut);
    const trailOut = buf.consumeTrail({ x: 66, y: 10, timeStamp: 316 }, 0, zoomOut);
    assert.equal(trailOut.length, 2);
  });
});

