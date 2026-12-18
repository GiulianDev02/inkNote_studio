import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createBaseJitterFilter, resolveBaseJitterParams } from './base-jitter-filter.js';

describe('tools/filters/base-jitter-filter: Stage 2.5 pre-live micro-jitter attenuation', () => {
  it('suppresses sub-pixel digitizer tremor while capping displacement <= 0.45 screen px at default 50', () => {
    const p0 = { x: 100, y: 100, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 };
    const filter = createBaseJitterFilter(p0, { platform: 'desktop', physicalDensityRatio: 1.16 });
    const scratch = {};

    let rawErr = 0;
    let outErr = 0;
    let maxStepOffsetScreen = 0;

    for (let i = 1; i <= 24; i++) {
      const jitter = i % 2 === 0 ? 0.42 : -0.42;
      const sample = {
        x: 100 + i * 1.8,
        y: 100 + jitter,
        pressure: 0.5,
        tiltX: 0,
        tiltY: 0,
        pointerType: 'pen',
        timeStamp: 1000 + i * 8.33
      };
      const out = filter.filterSample(sample, { scale: 1.2, enabled: true, out: scratch });
      const offsetScreen = Math.hypot(out.x - sample.x, out.y - sample.y) * 1.2;
      if (offsetScreen > maxStepOffsetScreen) maxStepOffsetScreen = offsetScreen;
      rawErr += Math.abs(sample.y - 100);
      outErr += Math.abs(out.y - 100);
    }

    assert.ok(outErr < rawErr * 0.72, `expected 2nd-order Stage 2.5 to damp sub-pixel micro-jitter (${outErr} vs ${rawErr})`);
    assert.ok(maxStepOffsetScreen <= 0.45 * 1.16 + 1e-6, `displacement clamp must hold (got ${maxStepOffsetScreen})`);
  });

  it('maintains identical physical screen behavior at 120% and 400% zoom and preserves L corners', () => {
    const runAtScale = (scale) => {
      const p0 = { x: 50, y: 50, pressure: 0.5, pointerType: 'pen', timeStamp: 1000 };
      const f = createBaseJitterFilter(p0, { platform: 'desktop', physicalDensityRatio: 1.0 });
      const out = {};
      let screenErr = 0;
      for (let i = 1; i <= 20; i++) {
        const s = {
          x: 50 + (i * 2.0) / scale,
          y: 50 + (i % 2 === 0 ? 0.45 : -0.45) / scale,
          pressure: 0.5,
          pointerType: 'pen',
          timeStamp: 1000 + i * 8.33
        };
        const r = f.filterSample(s, { scale, enabled: true, out });
        screenErr += Math.abs(r.y - 50) * scale;
      }
      return screenErr / 20;
    };

    const err120 = runAtScale(1.2);
    const err400 = runAtScale(4.0);
    assert.ok(Math.abs(err120 - err400) < 0.01, `120% vs 400% base jitter response must be identical (${err120} vs ${err400})`);

    // Sharp L corner guard resets both stages without rounding vertex or rebounding right after
    const fCorner = createBaseJitterFilter({ x: 10, y: 10, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop' });
    const out = {};
    for (let i = 1; i <= 5; i++) {
      fCorner.filterSample({ x: 10 + i * 2.0, y: 10, pressure: 0.5, timeStamp: 1000 + i * 8.33 }, { scale: 1.0, out });
    }
    const cornerSample = { x: 20, y: 14, pressure: 0.5, timeStamp: 1050 };
    const cornerOut = fCorner.filterSample(cornerSample, { scale: 1.0, out });
    assert.equal(cornerOut.x, cornerSample.x, 'sharp 90-degree turn preserves corner vertex X');
    assert.equal(cornerOut.y, cornerSample.y, 'sharp 90-degree turn preserves corner vertex Y');

    const postCorner = fCorner.filterSample({ x: 20, y: 18, pressure: 0.5, timeStamp: 1058 }, { scale: 1.0, out });
    assert.ok(Math.abs(postCorner.x - 20) <= 0.15, `post-corner X must not spring back (${postCorner.x})`);
  });

  it('bypasses strictly 1:1 at strength=0 and scales smoothly across 1..100 while preserving sharp L corners', () => {
    const pZero = resolveBaseJitterParams(0);
    assert.equal(pZero.active, false);
    assert.equal(pZero.maxShiftPx, 0);

    const runWithStrength = (strength) => {
      const p0 = { x: 40, y: 40, pressure: 0.5, pointerType: 'pen', timeStamp: 1000 };
      const f = createBaseJitterFilter(p0, { platform: 'desktop', physicalDensityRatio: 1.0, strength });
      const out = {};
      let sumErr = 0;
      let maxOffset = 0;
      for (let i = 1; i <= 24; i++) {
        const s = {
          x: 40 + i * 0.7,
          y: 40 + (i % 2 === 0 ? 0.75 : -0.75),
          pressure: 0.5,
          pointerType: 'pen',
          timeStamp: 1000 + i * 16.67
        };
        const r = f.filterSample(s, { scale: 1.0, enabled: true, out });
        const offset = Math.hypot(r.x - s.x, r.y - s.y);
        if (offset > maxOffset) maxOffset = offset;
        sumErr += Math.abs(r.y - 40);
      }
      return { avgErr: sumErr / 24, maxOffset };
    };

    const off = runWithStrength(0);
    const low = runWithStrength(1);
    const mid = runWithStrength(50);
    const high = runWithStrength(100);
    assert.equal(off.maxOffset, 0, 'strength 0 must produce zero displacement');
    assert.ok(Math.abs(off.avgErr - 0.75) < 1e-9, 'strength 0 must pass raw jitter untouched 1:1');
    assert.ok(high.avgErr < mid.avgErr && mid.avgErr < low.avgErr && low.avgErr < off.avgErr,
      `higher strength must suppress more tremor (off=${off.avgErr}, low=${low.avgErr}, mid=${mid.avgErr}, high=${high.avgErr})`);
    assert.ok(low.maxOffset <= 0.26 + 1e-6);
    assert.ok(mid.maxOffset <= 0.45 + 1e-6);
    assert.ok(high.maxOffset <= 0.75 + 1e-6);

    // Even at strength=100, sharp 90-degree corner preserves vertex
    const fCornerHigh = createBaseJitterFilter({ x: 10, y: 10, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop', strength: 100 });
    const out = {};
    for (let i = 1; i <= 5; i++) {
      fCornerHigh.filterSample({ x: 10 + i * 2.0, y: 10, pressure: 0.5, timeStamp: 1000 + i * 8.33 }, { scale: 1.0, out });
    }
    const cornerSample = { x: 20, y: 14, pressure: 0.5, timeStamp: 1050 };
    const cornerOut = fCornerHigh.filterSample(cornerSample, { scale: 1.0, out });
    assert.equal(cornerOut.x, cornerSample.x);
    assert.equal(cornerOut.y, cornerSample.y);
  });

  it('bypasses cleanly 1:1 when disabled or strength=0 without out buffer', () => {
    const f = createBaseJitterFilter({ x: 0, y: 0, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop', strength: 50 });
    const sample = { x: 5.5, y: 2.3, pressure: 0.6, timeStamp: 1008 };
    const resDisabled = f.filterSample(sample, { scale: 1.0, enabled: false });
    assert.equal(resDisabled, sample);

    const fZero = createBaseJitterFilter({ x: 0, y: 0, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop', strength: 0 });
    const resZero = fZero.filterSample(sample, { scale: 1.0, enabled: true });
    assert.equal(resZero, sample);
  });

  it('keeps longitudinal lag near zero at normal writing speed and fades smoothing to 0 at fast flick velocity', () => {
    // Velocita normale di scrittura (~180 px/s) lungo X: zero ritardo longitudinale apprezzabile
    const fWrite = createBaseJitterFilter({ x: 20, y: 100, pressure: 0.5, timeStamp: 1000 }, {
      platform: 'desktop',
      physicalDensityRatio: 1.0,
      strength: 50
    });
    const out = {};
    let maxLagX = 0;
    for (let i = 1; i <= 24; i++) {
      const s = { x: 20 + i * 1.5, y: 100 + (i % 2 === 0 ? 0.35 : -0.35), pressure: 0.5, timeStamp: 1000 + i * 8.33 };
      const r = fWrite.filterSample(s, { scale: 1.0, out });
      if (i >= 8) {
        maxLagX = Math.max(maxLagX, Math.abs(r.x - s.x));
      }
    }
    assert.ok(maxLagX <= 0.10, `normal handwriting longitudinal lag must stay <= 0.10px (got ${maxLagX})`);

    // Gesto rapido (~540 px/s > speedCeilingPxS=410): WobbleSmoother passa il tracciato praticamente grezzo
    const fFast = createBaseJitterFilter({ x: 20, y: 100, pressure: 0.5, timeStamp: 1000 }, {
      platform: 'desktop',
      physicalDensityRatio: 1.0,
      strength: 50
    });
    let maxFastShift = 0;
    for (let i = 1; i <= 18; i++) {
      const s = { x: 20 + i * 9.0, y: 100 + (i % 2 === 0 ? 0.45 : -0.45), pressure: 0.5, timeStamp: 1000 + i * 16.67 };
      const r = fFast.filterSample(s, { scale: 1.0, out });
      if (i >= 6) {
        maxFastShift = Math.max(maxFastShift, Math.hypot(r.x - s.x, r.y - s.y));
      }
    }
    assert.ok(maxFastShift < 0.08, `fast flick (>= speedCeiling) must preserve raw trajectory (got shift=${maxFastShift})`);
  });
});

