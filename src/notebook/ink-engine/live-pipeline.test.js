import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  canCollapseCollinearSample,
  refineMidpointWithMicroGaussian,
  createLiveInkPipeline
} from './live-pipeline.js';

describe('ink-engine: adaptive decimation + 1-point sliding antitremor', () => {
  it('collapses redundant collinear samples while preserving corners, pressure swells, and tilt transitions', () => {
    const budget = {
      collinearTolPagePx: 0.25,
      maxMergedSpanPx: 14,
      pressureMergeTol: 0.02,
      tiltMergeTolDeg: 2.5
    };

    const a = { x: 10, y: 10, pressure: 0.4, tiltX: 0, tiltY: 0 };
    const bCollinear = { x: 13, y: 13.05, pressure: 0.405, tiltX: 0.5, tiltY: 0 };
    const c = { x: 16, y: 16, pressure: 0.41, tiltX: 1, tiltY: 0 };
    assert.equal(canCollapseCollinearSample(a, bCollinear, c, budget), true);

    const bCorner = { x: 13, y: 15.5, pressure: 0.405, tiltX: 0.5, tiltY: 0 };
    assert.equal(canCollapseCollinearSample(a, bCorner, c, budget), false);

    const bPressurePeak = { x: 13, y: 13, pressure: 0.72, tiltX: 0.5, tiltY: 0 };
    assert.equal(canCollapseCollinearSample(a, bPressurePeak, c, budget), false);

    const bTiltJump = { x: 13, y: 13, pressure: 0.405, tiltX: 12, tiltY: 0 };
    assert.equal(canCollapseCollinearSample(a, bTiltJump, c, budget), false);
  });

  it('refines interior points with zoom-aware 3-tap micro-gaussian while protecting sharp corners', () => {
    const prev = { x: 10, y: 10 };
    const midZig = { x: 15, y: 11.4 };
    const next = { x: 20, y: 10 };
    const changed = refineMidpointWithMicroGaussian(prev, midZig, next, {
      stabilization: 0.30,
      scale: 0.40
    });
    assert.equal(changed, true);
    assert.ok(midZig.y < 11.4, 'zoom-out diagonal/zig-zag ripple should relax smoothly');

    const cPrev = { x: 10, y: 10 };
    const cCorner = { x: 10, y: 30 };
    const cNext = { x: 30, y: 30 };
    const cornerMoved = refineMidpointWithMicroGaussian(cPrev, cCorner, cNext, {
      stabilization: 0.80,
      scale: 1.0
    });
    assert.equal(cornerMoved, false, '90-degree corner must stay crisp without rounding shift');
    assert.equal(cCorner.x, 10);
    assert.equal(cCorner.y, 30);
  });

  it('preserves 1:1 points at 0% bypass and cuts stored straight-line points via 1-point lookahead at 30%', () => {
    const p0 = { x: 20, y: 20, pressure: 0.45, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 };

    // 0% bypass: immediate commit, zero lookahead
    const bypassPts = [{ ...p0 }];
    const bypassPipe = createLiveInkPipeline({ initialPoint: p0, platform: 'desktop', committedPoints: bypassPts });
    for (let i = 1; i <= 10; i++) {
      const c = bypassPipe.ingestFilteredSample(
        { x: 20 + i * 4, y: 20 + i * 2, pressure: 0.45, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 + i * 8.33 },
        { stabilization: 0, scale: 1.0, dpr: 1.5 }
      );
      assert.ok(c && !Array.isArray(c));
      bypassPts.push(c);
    }
    assert.equal(bypassPipe.hasLookahead(), false);
    assert.equal(bypassPts.length, 11);
    assert.equal(bypassPipe.getStats().committedCount, 11);

    // 30% stabilized straight stroke at dense 240Hz: 1-point lookahead bridge + major collinear point reduction
    const committedPts = [{ ...p0 }];
    const pipe30 = createLiveInkPipeline({
      initialPoint: p0,
      platform: 'android',
      caps: { perfTier: 'low', refreshTier: 'standard', hasDynamicPressure: true, hasTilt: false },
      committedPoints: committedPts
    });
    const bridgeScratch = [];
    for (let i = 1; i <= 40; i++) {
      const c = pipe30.ingestFilteredSample(
        { x: 20 + i * 1.8, y: 20 + i * 0.9, pressure: 0.45, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 + i * 4.16 },
        { stabilization: 0.30, scale: 1.0, dpr: 1.5 }
      );
      if (c) committedPts.push(c);
    }
    assert.equal(pipe30.hasLookahead(), true);
    pipe30.fillBridgePoints(bridgeScratch);
    assert.equal(bridgeScratch.length, 1, '1-point lookahead must stay visible in prediction bridge');

    const flushed = pipe30.flushPending({ stabilization: 0.30, scale: 1.0 });
    for (const f of flushed) committedPts.push(f);
    assert.equal(pipe30.hasLookahead(), false);

    const stats = pipe30.getStats();
    assert.ok(stats.droppedCollinearCount >= 15, `expected substantial collinear decimation, got ${stats.droppedCollinearCount}`);
    assert.ok(committedPts.length < 28, `expected <= 27 stored points vs 41 raw, got ${committedPts.length}`);
    assert.equal(stats.committedCount, committedPts.length);
  });

  it('supports standalone mode without committedPoints array and handles flushPending with lazyString', () => {
    const p0 = { x: 10, y: 10, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 };
    const pipe = createLiveInkPipeline({ initialPoint: p0, platform: 'desktop' });
    let count = 1;
    for (let i = 1; i <= 12; i++) {
      const c = pipe.ingestFilteredSample(
        { x: 10 + i * 12, y: 10 + i * 4, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 + i * 8 },
        { stabilization: 0.50, lazyString: true, scale: 1.0, dpr: 1.0 }
      );
      if (c) count++;
    }
    const flushed = pipe.flushPending({ lazyString: true, stabilization: 0.50, scale: 1.0 });
    count += flushed.length;
    assert.equal(pipe.getStats().committedCount, count);
    assert.ok(count >= 4);
  });
});
