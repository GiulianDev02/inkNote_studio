import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveLiveOverlayFilterAlpha,
  buildLiveOverlayDisplayPoints
} from './live-overlay-filter.js';

function makeStraightZigzag(count = 12, stepX = 4, jitterY = 0.7) {
  const pts = [];
  for (let i = 0; i < count; i++) {
    pts.push({
      x: i * stepX,
      y: i === 0 || i === count - 1 ? 50 : 50 + (i % 2 === 0 ? jitterY : -jitterY),
      pressure: 0.5,
      tiltX: 0,
      tiltY: 0,
      speed: 120,
      pointerType: 'pen'
    });
  }
  return pts;
}

describe('tools/filters/live-overlay-filter', () => {
  it('returns input array untouched in O(1) when Stage 4 will not run or outside rebase', () => {
    const pts = makeStraightZigzag(10);

    // 1. 0% smoothing at >= 100% zoom -> alpha = 0 -> identity reference
    assert.equal(resolveLiveOverlayFilterAlpha({ smoothness: 0, captureScale: 1.0 }), 0);
    assert.equal(buildLiveOverlayDisplayPoints(pts, { fromIdx: 1, smoothness: 0, captureScale: 1.0 }), pts);

    // 2. Non-rebase incremental segment (fromIdx > 1) -> identity reference
    assert.equal(buildLiveOverlayDisplayPoints(pts, { fromIdx: 4, smoothness: 0.6, captureScale: 1.0 }), pts);

    // 3. Shapes, highlighters, dashed styles, or disabled zoom-out at 0% -> identity reference
    assert.equal(buildLiveOverlayDisplayPoints(pts, { fromIdx: 1, smoothness: 0.6, isShape: true }), pts);
    assert.equal(buildLiveOverlayDisplayPoints(pts, { fromIdx: 1, smoothness: 0.6, tool: 'highlighter' }), pts);
    assert.equal(buildLiveOverlayDisplayPoints(pts, { fromIdx: 1, smoothness: 0.6, style: 'dashed' }), pts);
    assert.equal(buildLiveOverlayDisplayPoints(pts, { fromIdx: 1, smoothness: 0, captureScale: 0.45, enableZoomOutPostSmoothing: false }), pts);
    assert.notEqual(buildLiveOverlayDisplayPoints(pts, { fromIdx: 1, smoothness: 0.6, captureScale: 1.0, enableZoomOutPostSmoothing: false }), pts);
  });

  it('bypasses short strokes (< 4 pts) cleanly', () => {
    const shortPts = makeStraightZigzag(3);
    assert.equal(buildLiveOverlayDisplayPoints(shortPts, { fromIdx: 1, smoothness: 0.8, captureScale: 0.35 }), shortPts);
  });

  it('activates in zoom-out (<0.90x) even at 0% smoothing without mutating caller points or tips', () => {
    const pts = makeStraightZigzag(12, 4, 0.7);
    const snapshot = pts.map((p) => ({ ...p }));

    const out = buildLiveOverlayDisplayPoints(pts, {
      fromIdx: 1,
      tool: 'pen',
      smoothness: 0,
      captureScale: 0.35,
      platformFamily: 'desktop'
    });

    assert.notEqual(out, pts);
    assert.equal(out.length, pts.length);

    // Endpoints stay exact (zero tip lag)
    assert.equal(out[0].x, pts[0].x);
    assert.equal(out[0].y, pts[0].y);
    assert.equal(out[out.length - 1].x, pts[pts.length - 1].x);
    assert.equal(out[out.length - 1].y, pts[pts.length - 1].y);

    // Internal zigzag amplitude shrinks visibly toward 50
    for (let i = 1; i < out.length - 1; i++) {
      assert.ok(Math.abs(out[i].y - 50) < Math.abs(pts[i].y - 50), `point ${i} y should move closer to 50`);
    }

    // Caller points remain completely unmutated
    assert.deepEqual(pts, snapshot);
  });

  it('preserves sharp 90-degree corners while smoothing surrounding straight legs', () => {
    const pts = [
      { x: 0, y: 50, pressure: 0.5 },
      { x: 10, y: 51, pressure: 0.5 },
      { x: 20, y: 49, pressure: 0.5 },
      { x: 30, y: 50, pressure: 0.5 }, // exact 90-deg corner
      { x: 31, y: 40, pressure: 0.5 },
      { x: 29, y: 30, pressure: 0.5 },
      { x: 30, y: 20, pressure: 0.5 }
    ];

    const out = buildLiveOverlayDisplayPoints(pts, {
      fromIdx: 1,
      tool: 'pen',
      smoothness: 0.8,
      captureScale: 1.0,
      platformFamily: 'desktop'
    });

    // Corner at index 3 stays crisp
    assert.ok(Math.hypot(out[3].x - pts[3].x, out[3].y - pts[3].y) < 0.05);
    // Neighbor noise shrinks
    assert.ok(Math.abs(out[1].y - 50) < Math.abs(pts[1].y - 50));
    assert.ok(Math.abs(out[5].x - 30) < Math.abs(pts[5].x - 30));
  });

  it('reuses pooled points across successive rebase calls without leaking stale length or coordinates', () => {
    const longPts = makeStraightZigzag(20, 3, 0.8);
    const out1 = buildLiveOverlayDisplayPoints(longPts, {
      fromIdx: 1,
      smoothness: 0.5,
      captureScale: 0.5
    });
    assert.equal(out1.length, 20);

    const shorterPts = makeStraightZigzag(6, 5, 0.4);
    const out2 = buildLiveOverlayDisplayPoints(shorterPts, {
      fromIdx: 1,
      smoothness: 0.5,
      captureScale: 0.5
    });
    assert.equal(out2.length, 6);
    assert.equal(out2[5].x, shorterPts[5].x);
    assert.equal(out2[5].y, shorterPts[5].y);
  });
});
