import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { isScribbleAllowedForTool, isScribbleShape } from './scribble-recognition.js';

function makeScribblePts(scaleFactor = 1.0) {
  const pts = [];
  // Dense 8-pass overlapping zigzag over ~45px x 12px physical CSS px (within 180px max diag)
  const passes = 8;
  const stepsPerPass = 6;
  const yOffsets = [0, 3, 6, 2, 5, 1, 4, 2, 5];
  for (let pass = 0; pass < passes; pass++) {
    const x0 = pass % 2 === 0 ? 100 : 145;
    const x1 = pass % 2 === 0 ? 145 : 100;
    const y0 = 200 + yOffsets[pass];
    const y1 = 200 + yOffsets[pass + 1];
    for (let s = 0; s < stepsPerPass; s++) {
      const t = s / stepsPerPass;
      pts.push({
        x: (x0 + (x1 - x0) * t) / scaleFactor,
        y: (y0 + (y1 - y0) * t) / scaleFactor
      });
    }
  }
  pts.push({ x: 120 / scaleFactor, y: 204 / scaleFactor });
  return pts;
}

describe('scribble tool eligibility & zoom invariance', () => {
  it('disables scribble-to-erase for highlighter and pencil while keeping it enabled for pen/marker', () => {
    assert.equal(isScribbleAllowedForTool('highlighter'), false);
    assert.equal(isScribbleAllowedForTool('pencil'), false);
    assert.equal(isScribbleAllowedForTool('eraser'), false);
    assert.equal(isScribbleAllowedForTool('lasso'), false);
    assert.equal(isScribbleAllowedForTool('text'), false);

    assert.equal(isScribbleAllowedForTool('marker'), true);
    assert.equal(isScribbleAllowedForTool('pen'), true);
  });

  it('recognizes identical physical scribble gestures consistently at 50%, 100%, and 200% zoom', () => {
    const durationMs = 420;
    for (const scale of [0.5, 1.0, 2.0]) {
      const pts = makeScribblePts(scale);
      assert.equal(
        isScribbleShape(pts, durationMs, { scale }),
        true,
        `expected scribble match for same glass gesture at scale=${scale}`
      );
    }

    // Without scale normalization at 200% zoom, a small 45px-on-glass gesture would be 22.5px in page coords,
    // while a wide 225px-on-glass shading motion at 50% zoom (450px page width) must be rejected cleanly
    const wideAt50 = makeScribblePts(0.1); // ~225px wide on glass at scale=0.5 (>180px diag)
    assert.equal(isScribbleShape(wideAt50, durationMs, { scale: 0.5 }), false);
  });
});
