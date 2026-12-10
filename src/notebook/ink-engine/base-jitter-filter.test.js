import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createBaseJitterFilter } from './base-jitter-filter.js';

describe('ink-engine/base-jitter-filter: Stage 2.5 pre-live micro-jitter attenuation', () => {
  it('suppresses sub-pixel digitizer tremor while capping displacement <= 0.45 screen px', () => {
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

    assert.ok(outErr < rawErr * 0.80, `expected Stage 2.5 to damp sub-pixel micro-jitter (${outErr} vs ${rawErr})`);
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

    // Sharp L corner guard resets state without rounding vertex
    const fCorner = createBaseJitterFilter({ x: 10, y: 10, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop' });
    const out = {};
    for (let i = 1; i <= 5; i++) {
      fCorner.filterSample({ x: 10 + i * 2.0, y: 10, pressure: 0.5, timeStamp: 1000 + i * 8.33 }, { scale: 1.0, out });
    }
    const cornerSample = { x: 20, y: 14, pressure: 0.5, timeStamp: 1050 };
    const cornerOut = fCorner.filterSample(cornerSample, { scale: 1.0, out });
    assert.equal(cornerOut.x, cornerSample.x, 'sharp 90-degree turn preserves corner vertex X');
    assert.equal(cornerOut.y, cornerSample.y, 'sharp 90-degree turn preserves corner vertex Y');
  });

  it('bypasses cleanly 1:1 when disabled', () => {
    const f = createBaseJitterFilter({ x: 0, y: 0, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop' });
    const sample = { x: 5.5, y: 2.3, pressure: 0.6, timeStamp: 1008 };
    const res = f.filterSample(sample, { scale: 1.0, enabled: false });
    assert.equal(res, sample);
  });
});
