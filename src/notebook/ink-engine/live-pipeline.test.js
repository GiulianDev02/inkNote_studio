import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createStrokeSoABuffer, SOA_FLAG_PRESSURE_FALLBACK } from './stroke-buffer.js';
import {
  canCollapseCollinearSample,
  refineMidpointWithMicroGaussian,
  createLiveInkPipeline
} from './live-pipeline.js';

describe('ink-engine: TypedArray SoA buffer + adaptive decimation + 1-point sliding antitremor', () => {
  it('stores and grows compact TypedArray SoA stroke samples with zero object churn', () => {
    const soa = createStrokeSoABuffer(16);
    for (let i = 0; i < 40; i++) {
      soa.push(i * 2.5, i * 1.25, 0.3 + i * 0.01, 5, -3, 1.5, 1000 + i * 8, i === 0 ? SOA_FLAG_PRESSURE_FALLBACK : 0);
    }
    assert.equal(soa.getLength(), 40);
    assert.ok(soa.getCapacity() >= 40);

    soa.setPressureAt(0, 0.42, true);
    const p0 = soa.toPointObject(0, 'pen');
    assert.ok(Math.abs(p0.pressure - 0.42) < 1e-6);
    assert.ok(Math.abs(p0.x - 0) < 1e-6);

    const packed = soa.exportPackedData();
    assert.equal(packed.count, 40);
    assert.ok(packed.x instanceof Float32Array && packed.x.length === 40);
    assert.ok(packed.timeStamp instanceof Float64Array && packed.timeStamp.length === 40);
  });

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
    const bypassPipe = createLiveInkPipeline({ initialPoint: p0, platform: 'desktop' });
    const bypassPts = [p0];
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

    // 30% stabilized straight stroke at dense 240Hz: 1-point lookahead bridge + major collinear point reduction
    const pipe30 = createLiveInkPipeline({
      initialPoint: p0,
      platform: 'android',
      caps: { perfTier: 'low', refreshTier: 'standard', hasDynamicPressure: true, hasTilt: false }
    });
    const committedPts = [p0];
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
    assert.equal(pipe30.soa.getLength(), committedPts.length);
  });
});
