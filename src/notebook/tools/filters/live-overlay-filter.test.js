import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveLiveOverlayFilterAlpha,
  buildLiveOverlayDisplayPoints,
  syncLiveOverlayStrokeDisplayPoints,
  planRollingLiveTailRedraw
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

  it('syncLiveOverlayStrokeDisplayPoints incrementally matches batch smoothing, preserves prefix immutability, and works past 400 points', () => {
    const fullPts = makeStraightZigzag(420, 4, 0.7);
    const stroke = {
      tool: 'pen',
      style: 'solid',
      points: fullPts.slice(0, 12).map((p) => ({ ...p }))
    };

    const opts = { smoothness: 0.65, captureScale: 1.0, platformFamily: 'desktop' };
    const firstOut = syncLiveOverlayStrokeDisplayPoints(stroke, opts);
    assert.equal(firstOut, stroke._liveDisplayPts);
    assert.equal(Object.keys(stroke).includes('_liveDisplayPts'), false, '_liveDisplayPts must stay non-enumerable');
    assert.equal(stroke._liveDisplaySyncedCount, 12);

    // Pin raw tip at index 11 on frame 1
    assert.equal(firstOut[11].y, stroke.points[11].y);

    // Snapshot consolidated upstream vertices <= 10 (prevSynced - 2)
    const frozenPrefix = firstOut.slice(0, 11).map((p) => ({ x: p.x, y: p.y }));

    // Stream remaining points in batches up to 420
    for (let end = 16; end <= 420; end += 7) {
      while (stroke.points.length < end) {
        stroke.points.push({ ...fullPts[stroke.points.length] });
      }
      syncLiveOverlayStrokeDisplayPoints(stroke, opts);
    }
    while (stroke.points.length < 420) {
      stroke.points.push({ ...fullPts[stroke.points.length] });
    }
    const finalOut = syncLiveOverlayStrokeDisplayPoints(stroke, opts);
    assert.equal(finalOut.length, 420);
    assert.equal(stroke._liveDisplaySyncedCount, 420);

    // Upstream vertices consolidated on frame 1 remained strictly immutable
    for (let i = 0; i <= 10; i++) {
      assert.equal(finalOut[i].x, frozenPrefix[i].x);
      assert.equal(finalOut[i].y, frozenPrefix[i].y);
    }
    // Index 11 (formerly raw tip) was smoothed once index 12 arrived
    assert.ok(Math.abs(finalOut[11].y - 50) < Math.abs(fullPts[11].y - 50));
    // New final tip 419 stays pinned to raw
    assert.equal(finalOut[419].x, fullPts[419].x);
    assert.equal(finalOut[419].y, fullPts[419].y);

    // Parity vs direct computation on first 300 pts (within 400 cap of buildLiveOverlayDisplayPoints)
    const slice300 = fullPts.slice(0, 300);
    const ref300 = buildLiveOverlayDisplayPoints(slice300, { fromIdx: 1, ...opts });
    const streamStroke = { tool: 'pen', style: 'solid', points: slice300.slice(0, 10) };
    syncLiveOverlayStrokeDisplayPoints(streamStroke, opts);
    for (let i = 10; i < 300; i++) {
      streamStroke.points.push(slice300[i]);
      if (i % 4 === 0 || i === 299) syncLiveOverlayStrokeDisplayPoints(streamStroke, opts);
    }
    for (let i = 0; i < 300; i++) {
      assert.ok(Math.abs(streamStroke._liveDisplayPts[i].x - ref300[i].x) < 1e-9);
      assert.ok(Math.abs(streamStroke._liveDisplayPts[i].y - ref300[i].y) < 1e-9);
    }

    // Disabling smoothness resets cache and returns raw points directly
    const bypassed = syncLiveOverlayStrokeDisplayPoints(stroke, { smoothness: 0, captureScale: 1.0 });
    assert.equal(bypassed, stroke.points);
    assert.equal(stroke._liveDisplaySyncedCount, 0);
  });

  it('plans full-rebase, tail-clip-slice, tail-clip-full, and incremental safely across stroke lengths and self-loops', () => {
    const shortPts = makeStraightZigzag(12, 12, 0.5);
    assert.deepEqual(
      planRollingLiveTailRedraw({ displayPts: shortPts, drawnIdx: 9, maxRebasePts: 12 }),
      { mode: 'full-rebase', fromIdx: 0, dirtyBBox: null, clipRanges: null }
    );
    assert.deepEqual(
      planRollingLiveTailRedraw({ displayPts: shortPts, drawnIdx: 12, maxRebasePts: 12 }),
      { mode: 'incremental', fromIdx: 12, dirtyBBox: null, clipRanges: null }
    );

    // Forward-moving stroke of 40 points: tail region must use O(1) tail-clip-slice
    const forwardPts = [];
    for (let i = 0; i < 40; i++) {
      forwardPts.push({ x: 20 + i * 15, y: 100 + Math.sin(i * 0.2) * 5, pressure: 0.5 });
    }
    const slicePlan = planRollingLiveTailRedraw({
      displayPts: forwardPts,
      drawnIdx: 36,
      maxRebasePts: 12,
      pad: 24,
      prevRawTip: forwardPts[35]
    });
    assert.equal(slicePlan.mode, 'tail-clip-slice');
    assert.ok(slicePlan.fromIdx > 0 && slicePlan.fromIdx < 36);
    assert.ok(slicePlan.dirtyBBox && slicePlan.dirtyBBox.minX < forwardPts[32].x);
    assert.ok(slicePlan.dirtyBBox.maxX >= forwardPts[39].x + 24);

    // Self-loop returning to the start within maxLoopRedrawPoints -> tail-clip-full
    const loopPts = [];
    for (let i = 0; i < 40; i++) {
      const a = (i / 39) * Math.PI * 2;
      loopPts.push({ x: 200 + Math.cos(a) * 45, y: 200 + Math.sin(a) * 45, pressure: 0.5 });
    }
    const loopPlan = planRollingLiveTailRedraw({
      displayPts: loopPts,
      drawnIdx: 37,
      maxRebasePts: 12,
      maxLoopRedrawPoints: 220,
      pad: 24
    });
    assert.equal(loopPlan.mode, 'tail-clip-full');
    assert.equal(loopPlan.fromIdx, 0);
    assert.ok(loopPlan.dirtyBBox !== null);

    // Long stroke with a single distant crossing emits compact clipRanges (< 65% of points)
    const crossPts = [];
    for (let i = 0; i < 120; i++) {
      const a = (i / 119) * Math.PI * 2;
      crossPts.push({ x: 300 + Math.cos(a) * 180, y: 300 + Math.sin(a) * 180, pressure: 0.5 });
    }
    const clipRangesOut = [];
    const crossPlan = planRollingLiveTailRedraw({
      displayPts: crossPts,
      drawnIdx: 116,
      maxRebasePts: 12,
      maxLoopRedrawPoints: 220,
      pad: 20,
      clipRangesOut
    });
    assert.equal(crossPlan.mode, 'tail-clip-full');
    assert.equal(crossPlan.clipRanges, clipRangesOut);
    assert.ok(crossPlan.clipRanges && crossPlan.clipRanges.length >= 2);
    const coveredPts = crossPlan.clipRanges.reduce((sum, r) => sum + (r.toIdx - r.fromIdx), 0);
    assert.ok(coveredPts < crossPts.length * 0.65, `expected compact slices, covered ${coveredPts}/${crossPts.length}`);

    // Self-loop exceeding maxLoopRedrawPoints falls back safely to incremental
    const cappedLoopPlan = planRollingLiveTailRedraw({
      displayPts: loopPts,
      drawnIdx: 37,
      maxRebasePts: 12,
      maxLoopRedrawPoints: 30,
      pad: 24
    });
    assert.deepEqual(cappedLoopPlan, { mode: 'incremental', fromIdx: 37, dirtyBBox: null, clipRanges: null });

    // Caller-supplied scratch objects avoid per-frame allocations
    const planOut = { mode: '', fromIdx: -1, dirtyBBox: null, clipRanges: null };
    const bboxOut = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
    const reused = planRollingLiveTailRedraw({
      displayPts: forwardPts,
      drawnIdx: 36,
      maxRebasePts: 12,
      pad: 24,
      prevRawTip: forwardPts[35],
      out: planOut,
      dirtyBBoxOut: bboxOut
    });
    assert.equal(reused, planOut);
    assert.equal(reused.dirtyBBox, bboxOut);
    assert.equal(reused.mode, 'tail-clip-slice');
    const reusedInc = planRollingLiveTailRedraw({
      displayPts: shortPts,
      drawnIdx: 12,
      maxRebasePts: 12,
      out: planOut,
      dirtyBBoxOut: bboxOut
    });
    assert.equal(reusedInc, planOut);
    assert.equal(reusedInc.dirtyBBox, null);
  });

  it('supports pencil strokes incrementally in syncLiveOverlayStrokeDisplayPoints past 400 points', () => {
    const pts = makeStraightZigzag(410, 4, 0.7);
    const stroke = {
      tool: 'pencil',
      style: 'solid',
      points: pts.slice(0, 8).map((p) => ({ ...p }))
    };
    const opts = { tool: 'pencil', smoothness: 0.65, captureScale: 1.0, platformFamily: 'ios' };
    syncLiveOverlayStrokeDisplayPoints(stroke, opts);
    assert.equal(stroke._liveDisplaySyncedCount, 8);
    for (let i = 8; i < 410; i++) {
      stroke.points.push({ ...pts[i] });
    }
    const out = syncLiveOverlayStrokeDisplayPoints(stroke, opts);
    assert.equal(out.length, 410);
    assert.ok(Math.abs(out[408].y - 50) < Math.abs(pts[408].y - 50));
    assert.equal(out[409].y, pts[409].y);
  });
});
