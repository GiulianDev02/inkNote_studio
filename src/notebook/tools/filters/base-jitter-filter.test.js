import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createBaseJitterFilter, resolveBaseJitterParams } from './base-jitter-filter.js';

describe('tools/filters/base-jitter-filter: Stage 2.5 2-pole critically damped FOH anti-jitter', () => {
  it('suppresses sub-pixel digitizer tremor while capping displacement <= 1.00 screen px at default 50', () => {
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

    assert.ok(outErr < rawErr * 0.50, `expected 2-pole FOH Stage 2.5 to damp sub-pixel micro-jitter strongly (${outErr} vs ${rawErr})`);
    assert.ok(maxStepOffsetScreen <= 1.00 * 1.16 + 1e-6, `displacement clamp must hold (got ${maxStepOffsetScreen})`);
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

    // Sharp L corner guard resets both poles without rounding vertex or rebounding right after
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

  it('bypasses strictly 1:1 at strength=0 and scales monotonically across 1..100 while preserving sharp L corners', () => {
    const pZero = resolveBaseJitterParams(0);
    assert.equal(pZero.active, false);
    assert.equal(pZero.cutoffHz, Infinity);
    assert.equal(pZero.maxShiftPx, 0);

    const p50 = resolveBaseJitterParams(50);
    const p100 = resolveBaseJitterParams(100);
    assert.ok(Math.abs(p50.maxShiftPx - 1.0) < 1e-9);
    assert.ok(Math.abs(p100.maxShiftPx - 1.8) < 1e-9);
    assert.ok(p100.cutoffHz < p50.cutoffHz);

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
    assert.ok(low.maxOffset <= resolveBaseJitterParams(1).maxShiftPx + 1e-6);
    assert.ok(mid.maxOffset <= 1.00 + 1e-6);
    assert.ok(high.maxOffset <= 1.80 + 1e-6);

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

  it('never amplifies 60Hz handwriting tremor across 12Hz/20Hz wobble and caps fast-stroke offset cleanly', () => {
    const measureAttenuation = (speedPxS, freqHz, ampPx, strength) => {
      const f = createBaseJitterFilter({ x: 0, y: 100, pressure: 0.5, timeStamp: 1000 }, {
        platform: 'desktop',
        physicalDensityRatio: 1.0,
        strength
      });
      const out = {};
      let rawErr = 0;
      let outErr = 0;
      let maxOffset = 0;
      for (let i = 1; i <= 40; i++) {
        const dtMs = i * 16.67;
        const s = {
          x: (speedPxS * dtMs) / 1000,
          y: 100 + ampPx * Math.sin((2 * Math.PI * freqHz * dtMs) / 1000),
          pressure: 0.5,
          timeStamp: 1000 + dtMs
        };
        const r = f.filterSample(s, { scale: 1.0, out });
        if (i >= 10) {
          rawErr += Math.abs(s.y - 100);
          outErr += Math.abs(r.y - 100);
          maxOffset = Math.max(maxOffset, Math.hypot(r.x - s.x, r.y - s.y));
        }
      }
      return { att: 1 - outErr / rawErr, maxOffset };
    };

    // Verify positive attenuation of 180 px/s @ 12 Hz wobble (no amplification)
    const w12FastMid = measureAttenuation(180, 12, 1.0, 50);
    const w12FastHigh = measureAttenuation(180, 12, 1.0, 100);
    const w20Mid = measureAttenuation(180, 20, 0.75, 50);
    const w20High = measureAttenuation(180, 20, 0.75, 100);
    assert.ok(w12FastMid.att > 0.10, `must positively damp 180px/s 12Hz tremor at 50% (got ${w12FastMid.att})`);
    assert.ok(w12FastHigh.att > w12FastMid.att, `100% must damp more than 50% at 12Hz`);
    assert.ok(w20Mid.att > 0.25, `must strongly damp 20Hz tremor at 50% (got ${w20Mid.att})`);
    assert.ok(w20High.att > 0.45, `must strongly damp 20Hz tremor at 100% (got ${w20High.att})`);
    assert.ok(w12FastMid.maxOffset <= 1.00 + 1e-6);
    assert.ok(w12FastHigh.maxOffset <= 1.80 + 1e-6);
  });

  it('caps cutoffHz below the real stylus Nyquist limit at 60Hz while keeping 120/240Hz unchanged', () => {
    const p60Zero = resolveBaseJitterParams(0, 16.67);
    assert.equal(p60Zero.active, false);
    assert.equal(p60Zero.cutoffHz, Infinity);
    assert.equal(p60Zero.maxShiftPx, 0);

    const p60Low = resolveBaseJitterParams(1, 16.67);
    const p60Mid = resolveBaseJitterParams(50, 16.67);
    const p60High = resolveBaseJitterParams(100, 16.67);
    assert.ok(p60Low.cutoffHz <= 27.05 && p60Low.cutoffHz < 30.0, `60Hz cutoff at 1% must stay below Nyquist 30Hz (got ${p60Low.cutoffHz})`);
    assert.ok(p60High.cutoffHz < p60Mid.cutoffHz && p60Mid.cutoffHz < p60Low.cutoffHz, '60Hz cutoff must decrease monotonically');
    assert.ok(Math.abs(p60High.cutoffHz - 14.0) < 1e-9);

    const p120Low = resolveBaseJitterParams(1, 8.33);
    const p240Low = resolveBaseJitterParams(1, 4.17);
    const pDefaultLow = resolveBaseJitterParams(1);
    assert.ok(Math.abs(p120Low.cutoffHz - pDefaultLow.cutoffHz) < 1e-9, '120Hz must preserve 50->14Hz ceiling');
    assert.ok(Math.abs(p240Low.cutoffHz - pDefaultLow.cutoffHz) < 1e-9, '240Hz must preserve 50->14Hz ceiling');
    assert.ok(p60Mid.cutoffHz < resolveBaseJitterParams(50, 8.33).cutoffHz, '60Hz mid slider must be smoother than 120Hz uncapped');

    // Low slider (strength=10) at 60Hz meaningfully damps 20Hz sub-Nyquist tremor and stays within maxShiftPx
    const f60 = createBaseJitterFilter({ x: 0, y: 100, pressure: 0.5, timeStamp: 1000 }, {
      platform: 'desktop',
      dtMsHint: 16.67,
      physicalDensityRatio: 1.0,
      strength: 10
    });
    const out = {};
    let rawErr = 0;
    let outErr = 0;
    let maxOffset = 0;
    const cap10 = resolveBaseJitterParams(10, 16.67).maxShiftPx;
    for (let i = 1; i <= 36; i++) {
      const dt = i * 16.67;
      const s = {
        x: i * 1.4,
        y: 100 + 0.65 * Math.sin((2 * Math.PI * 20 * dt) / 1000),
        pressure: 0.5,
        timeStamp: 1000 + dt
      };
      const r = f60.filterSample(s, { scale: 1.0, out });
      if (i >= 8) {
        rawErr += Math.abs(s.y - 100);
        outErr += Math.abs(r.y - 100);
        maxOffset = Math.max(maxOffset, Math.hypot(r.x - s.x, r.y - s.y));
      }
    }
    assert.ok(outErr < rawErr * 0.85, `strength=10 at 60Hz must clearly damp 20Hz tremor (${outErr} vs ${rawErr})`);
    assert.ok(maxOffset <= cap10 + 1e-6, `offset must respect soft cap (${maxOffset} vs ${cap10})`);
  });

  it('clears stale twist property from reused scratch output object when twist returns to 0 or is omitted', () => {
    const f = createBaseJitterFilter({ x: 0, y: 0, pressure: 0.5, twist: 45, timeStamp: 1000 }, {
      platform: 'desktop',
      strength: 50
    });
    const scratch = {};

    const r1 = f.filterSample({ x: 2, y: 0, pressure: 0.5, twist: 45, timeStamp: 1008 }, { scale: 1.0, out: scratch });
    assert.equal(r1, scratch);
    assert.equal(r1.twist, 45);

    const r2 = f.filterSample({ x: 4, y: 0, pressure: 0.5, twist: 0, timeStamp: 1016 }, { scale: 1.0, out: scratch });
    assert.equal(r2, scratch);
    assert.equal('twist' in r2, false);

    f.filterSample({ x: 6, y: 0, pressure: 0.5, twist: 120, timeStamp: 1024 }, { scale: 1.0, out: scratch });
    assert.equal(scratch.twist, 120);

    const r4 = f.filterSample({ x: 8, y: 0, pressure: 0.5, timeStamp: 1032 }, { scale: 1.0, out: scratch });
    assert.equal(r4, scratch);
    assert.equal('twist' in r4, false);
  });
});

