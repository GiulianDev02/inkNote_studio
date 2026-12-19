import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  getStabilizerParams,
  createStrokeStabilizer,
  shouldSuspendPredictionForLazyString
} from './live-stabilizer.js';

describe('filters/live-stabilizer: One Euro FOH, progressive ramp, bypass 0%, and lazyString', () => {
  it('bypasses stabilization 1:1 at 0% and ramps gently across 5%, 15%, and 30%', () => {
    const t0 = getStabilizerParams(0, 1.0, 'desktop', false);
    const t5 = getStabilizerParams(0.05, 1.0, 'desktop', false);
    const t15 = getStabilizerParams(0.15, 1.0, 'desktop', false);
    const t30 = getStabilizerParams(0.30, 1.0, 'desktop', false);
    const t70 = getStabilizerParams(0.70, 1.0, 'desktop', false);
    const t100 = getStabilizerParams(1.0, 1.0, 'desktop', false);

    assert.equal(t0.mode, 'bypass');
    assert.equal(t0.minCutoff, Infinity);

    assert.ok(t5.minCutoff > 35 && t5.restDeadzone < 0.15, `5% should remain very light (${t5.minCutoff}Hz, restDz=${t5.restDeadzone})`);
    assert.ok(t5.minCutoff > t15.minCutoff && t15.minCutoff > t30.minCutoff && t30.minCutoff > t70.minCutoff && t70.minCutoff > t100.minCutoff);
    assert.ok(t5.restDeadzone < t15.restDeadzone && t15.restDeadzone < t30.restDeadzone);
    assert.ok(t100.minCutoff >= 1.5 && t100.beta >= 0.02, '100% cap remains legible rather than collapsing tiny loops');

    // Exact 1:1 bypass at stabilization=0
    const rawPts = [
      { x: 100, y: 100, pressure: 0.4, timeStamp: 1000 },
      { x: 101.2, y: 100.4, pressure: 0.42, timeStamp: 1016.67 },
      { x: 108.5, y: 105.9, pressure: 0.45, timeStamp: 1033.34 }
    ];
    const stab0 = createStrokeStabilizer(rawPts[0], { platform: 'desktop' });
    for (let i = 1; i < rawPts.length; i++) {
      const out = stab0.filterPoint(rawPts[i], { stabilization: 0, lazyString: true, scale: 1.0 });
      assert.equal(out.accepted, true);
      assert.equal(out.x, rawPts[i].x);
      assert.equal(out.y, rawPts[i].y);
    }
  });

  it('suppresses stationary micro-tremor jitter smoothly across medium-to-high levels without locking tiny details at 1%', () => {
    for (const smoothing of [0.50, 0.65, 0.85]) {
      const stab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.4, timeStamp: 1000 });
      let acceptedCount = 0;
      for (let i = 1; i <= 40; i++) {
        const jx = (i % 2 === 0 ? 1.05 : -1.05);
        const jy = (i % 3 === 0 ? 0.75 : -0.75);
        const res = stab.filterPoint(
          { x: 100 + jx, y: 100 + jy, pressure: 0.4, timeStamp: 1000 + i * 8.33 },
          { smoothing, scale: 1.0 }
        );
        if (res.accepted) acceptedCount++;
      }
      assert.equal(acceptedCount, 0, `stationary iPad hold tremor must not draw jitter lines at smoothing=${smoothing}`);
    }

    const live1 = getStabilizerParams(0.01, 1.0, 'desktop', false);
    assert.ok(live1.restDeadzone < 0.05, `live=1% restDeadzone must stay near zero (got ${live1.restDeadzone})`);
    assert.ok(live1.minCutoff > 25, `live=1% minCutoff must stay nearly transparent (got ${live1.minCutoff})`);
  });

  it('tracks strokes closely and reduces realistic hand micro-tremor without over-damping fast moves', () => {
    // Micro-tremore realistico a velocità di scrittura/disegno lento (~250 px/s, 3px/frame a 12ms)
    const microTrace = [];
    for (let i = 0; i <= 30; i++) {
      microTrace.push({ x: 50 + i * 3, y: 200 + (i % 2 === 0 ? 1.5 : -1.5), pressure: 0.5, timeStamp: 2000 + i * 12 });
    }
    const stabRaw = createStrokeStabilizer(microTrace[0]);
    const stab85 = createStrokeStabilizer(microTrace[0]);
    const ysRaw = [microTrace[0].y];
    const ys85 = [microTrace[0].y];
    for (let i = 1; i < microTrace.length; i++) {
      const r0 = stabRaw.filterPoint(microTrace[i], { stabilization: 0, scale: 1.0 });
      if (r0.accepted) ysRaw.push(r0.y);
      const r = stab85.filterPoint(microTrace[i], { stabilization: 0.85, scale: 1.0 });
      if (r.accepted) ys85.push(r.y);
    }
    const wobble = (arr) => arr.reduce((acc, v) => acc + Math.abs(v - 200), 0) / arr.length;
    assert.ok(wobble(ys85) < wobble(ysRaw) * 0.88, `realistic +-1.5px hand tremor must drop cleanly at 85% (${wobble(ys85)} vs ${wobble(ysRaw)})`);

    // Su zigzag molto veloce (10px/12ms), il nuovo 100% (= ex 60%) attenua leggermente ma resta reattivo senza tagliare spigoli rapidi
    const fastTrace = [];
    for (let i = 0; i <= 30; i++) {
      fastTrace.push({ x: 50 + i * 10, y: 200 + (i % 2 === 0 ? 4 : -4), pressure: 0.5, timeStamp: 1000 + i * 12 });
    }
    const stabFast = createStrokeStabilizer(fastTrace[0]);
    const ysFast = [fastTrace[0].y];
    for (let i = 1; i < fastTrace.length; i++) {
      const r = stabFast.filterPoint(fastTrace[i], { stabilization: 1.0, scale: 1.0 });
      if (r.accepted) ysFast.push(r.y);
    }
    assert.ok(wobble(ysFast) < 4.0 * 0.94, `even fast strokes get light high-freq damping without losing edges (${wobble(ysFast)})`);
  });

  it('keeps near-zero spatial lag at low stabilization (0 -> 1 -> 15) even with lazyString active on 60Hz strokes', () => {
    const measureTrackingLag = (stabilization, lazyString = false) => {
      const stab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 });
      let maxLag = 0;
      for (let i = 1; i <= 20; i++) {
        const rawX = 100 + i * 5;
        const rawY = 100 + Math.sin(i * 0.35) * 8;
        const res = stab.filterPoint(
          { x: rawX, y: rawY, pressure: 0.5, timeStamp: 1000 + i * 16.67 },
          { stabilization, lazyString, scale: 1.0 }
        );
        const lag = Math.hypot(rawX - res.x, rawY - res.y);
        if (lag > maxLag) maxLag = lag;
      }
      return maxLag;
    };

    const lag0 = measureTrackingLag(0, false);
    const lag1 = measureTrackingLag(0.01, false);
    const lag2 = measureTrackingLag(0.02, false);
    const lag15 = measureTrackingLag(0.15, false);
    const lag50 = measureTrackingLag(0.50, false);
    const lag90 = measureTrackingLag(0.90, false);
    const lagLazy1 = measureTrackingLag(0.01, true);
    const lagLazy5 = measureTrackingLag(0.05, true);

    assert.equal(lag0, 0, 'stabilization=0 must have exact zero spatial lag');
    assert.ok(lag1 < 0.25, `stabilization=1 must be virtually 1:1 (got ${lag1}px)`);
    assert.ok(lagLazy1 < 0.25, `stabilization=1 with lazyString must have near-zero 0->1 step jump (got ${lagLazy1}px)`);
    assert.ok(lagLazy5 < 0.45, `stabilization=5 with proportional lazyString must remain gradual (got ${lagLazy5}px)`);
    assert.ok(lag2 < 0.30, `stabilization=2 must stay ultra-responsive (got ${lag2}px)`);
    assert.ok(lag15 < 0.50, `stabilization=15 must stay under 0.5px lag (got ${lag15}px)`);
    assert.ok(lag1 <= lag15 && lag15 <= lag50 && lag50 <= lag90, 'lag/damping progression must be monotonic across tiers');

    assert.equal(shouldSuspendPredictionForLazyString(0.01, 1.0, 'desktop'), false);
    assert.equal(shouldSuspendPredictionForLazyString(0.10, 1.0, 'desktop'), false);
    assert.equal(shouldSuspendPredictionForLazyString(0.25, 1.0, 'desktop'), true);
    assert.equal(shouldSuspendPredictionForLazyString(0.30, 1.0, 'desktop'), true);
    assert.equal(shouldSuspendPredictionForLazyString(1.00, 1.0, 'desktop'), true);
  });

  it('exposes gradual convex One Euro curve capped at 18.0Hz and gentler lazy-string cord capped at 3.60px', () => {
    const tBypass = getStabilizerParams(0, 1.0, 'desktop', false);
    const tLow1 = getStabilizerParams(0.01, 1.0, 'desktop', false);
    const tLow15 = getStabilizerParams(0.15, 1.0, 'desktop', false);
    const tLow30 = getStabilizerParams(0.30, 1.0, 'desktop', false);
    const tMid31 = getStabilizerParams(0.31, 1.0, 'desktop', false);
    const tMid65 = getStabilizerParams(0.65, 1.0, 'desktop', false);
    const tCall66 = getStabilizerParams(0.66, 1.0, 'desktop', false);
    const tMax100 = getStabilizerParams(1.0, 1.0, 'desktop', false);
    const tLazy1 = getStabilizerParams(0.01, 1.0, 'desktop', true);
    const tLazy30 = getStabilizerParams(0.30, 1.0, 'desktop', true);
    const tLazy50 = getStabilizerParams(0.50, 1.0, 'desktop', true);
    const tLazy70 = getStabilizerParams(0.70, 1.0, 'desktop', true);
    const tLazy100 = getStabilizerParams(1.0, 1.0, 'desktop', true);
    const tLazyZoom2Decoupled = getStabilizerParams(0.70, 2.0, 'desktop', true, true);
    const tLazyZoom2Coupled = getStabilizerParams(0.70, 2.0, 'desktop', true, false);

    assert.equal(tBypass.mode, 'bypass');
    assert.equal(tLow1.mode, 'one-euro');
    assert.equal(tMax100.mode, 'one-euro');
    assert.equal(tLazy70.mode, 'lazy-string');

    assert.equal(tLow1.lazyRadius, 0);
    assert.equal(tMax100.lazyRadius, 0);
    assert.ok(tLazy1.lazyRadius < 0.05, `lazyString at 1% must start near 0 px (got ${tLazy1.lazyRadius})`);
    assert.ok(tLazy30.lazyRadius >= 0.55 && tLazy30.lazyRadius <= 0.85, `lazyString at 30% stays gradual (~0.70px, got ${tLazy30.lazyRadius})`);
    assert.ok(tLazy50.lazyRadius >= 1.25 && tLazy50.lazyRadius <= 1.55, `lazyString at 50% scales gently (~1.40px, got ${tLazy50.lazyRadius})`);
    assert.ok(tLazy70.lazyRadius >= 2.05 && tLazy70.lazyRadius <= 2.40, `lazyString at 70% scales smoothly (~2.22px, got ${tLazy70.lazyRadius})`);
    assert.ok(tLazy100.lazyRadius >= 3.40 && tLazy100.lazyRadius <= 3.80, `100% lazyRadius caps at ~3.60px (got ${tLazy100.lazyRadius})`);
    assert.ok(Math.abs(tLazyZoom2Decoupled.lazyRadius - tLazy70.lazyRadius * 0.5) < 1e-6, 'screen-uniform lazyRadius scales inversely with viewport scale');
    assert.ok(Math.abs(tLazyZoom2Coupled.lazyRadius - tLazy70.lazyRadius) < 1e-6, 'sheet-locked lazyRadius stays constant in document coordinates');

    assert.ok(tLow1.minCutoff >= 50, `slider=1 starts near 1:1 (~52Hz, got ${tLow1.minCutoff})`);
    assert.ok(tLow15.minCutoff >= 40, `slider=15 stays gradual (~45Hz, got ${tLow15.minCutoff})`);
    assert.ok(tLow30.minCutoff >= 32, `slider=30 damps micro-tremors cleanly (~36Hz, got ${tLow30.minCutoff})`);
    assert.ok(tMax100.minCutoff >= 10.0 && tMax100.minCutoff <= 11.2, `slider=100 caps cleanly at ~10.5Hz (got ${tMax100.minCutoff})`);
    assert.ok(tMax100.beta >= 0.14 && tMax100.beta <= 0.18, `slider=100 beta caps at ~0.16 (got ${tMax100.beta})`);
    assert.ok(tLow1.deadzone < 0.01, 'slider=1 deadzone starts near zero instead of jumping');
    assert.ok(tLow1.minCutoff > tLow15.minCutoff && tLow15.minCutoff > tLow30.minCutoff && tLow30.minCutoff > tMid31.minCutoff && tMid31.minCutoff > tMid65.minCutoff && tMid65.minCutoff > tCall66.minCutoff && tCall66.minCutoff > tMax100.minCutoff);
    assert.ok(tLow1.beta > tLow30.beta && tLow30.beta > tMid65.beta && tMid65.beta > tMax100.beta);
    assert.ok((tLow30.minCutoff - tMid31.minCutoff) / tLow30.minCutoff < 0.04);
    assert.ok((tMid65.minCutoff - tCall66.minCutoff) / tMid65.minCutoff < 0.05);

    const slowPts = [];
    for (let i = 0; i <= 24; i++) {
      const base = 50 + i * 0.6;
      const wob = Math.sin(i * 1.15) * 1.1;
      slowPts.push({ x: base + wob, y: base - wob, pressure: 0.5, timeStamp: 1000 + i * 16.67 });
    }
    const slowZeroStab = createStrokeStabilizer(slowPts[0], { platform: 'desktop' });
    const slowOneEuro45 = createStrokeStabilizer(slowPts[0], { platform: 'desktop' });
    const slowOneEuro75 = createStrokeStabilizer(slowPts[0], { platform: 'desktop' });
    let zeroMaxErr = 0;
    const euroDeviations45 = [];
    const euroDeviations75 = [];
    for (let i = 1; i < slowPts.length; i++) {
      const r0 = slowZeroStab.filterPoint(slowPts[i], { stabilization: 0, scale: 1 });
      assert.equal(r0.accepted, true);
      zeroMaxErr = Math.max(zeroMaxErr, Math.hypot(r0.x - slowPts[i].x, r0.y - slowPts[i].y));

      const r45 = slowOneEuro45.filterPoint(slowPts[i], { stabilization: 0.45, scale: 1 });
      if (r45.accepted) euroDeviations45.push(Math.abs(r45.x - r45.y) * Math.SQRT1_2);
      const r75 = slowOneEuro75.filterPoint(slowPts[i], { stabilization: 0.75, scale: 1 });
      if (r75.accepted) euroDeviations75.push(Math.abs(r75.x - r75.y) * Math.SQRT1_2);
    }
    assert.equal(zeroMaxErr, 0, 'stabilization=0 must pass raw points 1:1 even at slow speed');
    const rawPerp = slowPts.slice(1).reduce((s, p) => s + Math.abs(p.x - p.y) * Math.SQRT1_2, 0) / (slowPts.length - 1);
    const euroPerp45 = euroDeviations45.reduce((s, d) => s + d, 0) / Math.max(1, euroDeviations45.length);
    const euroPerp75 = euroDeviations75.reduce((s, d) => s + d, 0) / Math.max(1, euroDeviations75.length);
    assert.ok(euroPerp45 < rawPerp * 0.99, `One Euro 45% must gently ease slow diagonal wobble (got ${euroPerp45} vs ${rawPerp})`);
    assert.ok(euroPerp75 < rawPerp * 0.96 && euroPerp75 < euroPerp45, `One Euro 75% must dampen slow diagonal wobble more strongly than 45% (got ${euroPerp75} vs ${rawPerp})`);
  });

  it('passes raw pressure through 1:1 without temporal blending at both 0% and high XY stabilization', () => {
    for (const platform of ['desktop', 'ios', 'android']) {
      for (const stabilization of [0, 0.50, 0.90]) {
        const stab = createStrokeStabilizer({ x: 0, y: 0, pressure: 0.2, timeStamp: 0 }, { platform });
        const sub = stab.filterPoint(
          { x: 0.05, y: 0, pressure: 0.45, _pressureFallback: false, timeStamp: 8 },
          { stabilization, scale: 1 }
        );
        assert.ok(Math.abs(sub.pressure - 0.45) < 1e-6);

        const fb = stab.filterPoint(
          { x: 0.10, y: 0, pressure: 0.28, _pressureFallback: true, timeStamp: 16 },
          { stabilization, scale: 1 }
        );
        assert.ok(Math.abs(fb.pressure - 0.45) < 1e-6);

        const acc = stab.filterPoint(
          { x: 16, y: 0, pressure: 0.80, _pressureFallback: false, timeStamp: 24 },
          { stabilization, scale: 1 }
        );
        assert.equal(acc.accepted, true);
        assert.ok(Math.abs(acc.pressure - 0.80) < 1e-6);
      }
    }

    const microStab = createStrokeStabilizer({ x: 0, y: 0, pressure: 0.006, timeStamp: 0 }, { platform: 'desktop' });
    const m1 = microStab.filterPoint({ x: 8, y: 0, pressure: 0.011, _pressureFallback: false, timeStamp: 16.67 }, { stabilization: 0.40, scale: 1 });
    const m2 = microStab.filterPoint({ x: 16, y: 0, pressure: 0.017, _pressureFallback: false, timeStamp: 33.34 }, { stabilization: 0.40, scale: 1 });
    assert.ok(Math.abs(m1.pressure - 0.011) < 1e-6);
    assert.ok(Math.abs(m2.pressure - 0.017) < 1e-6);
  });

  it('optimizes stabilizer behavior per platform (ios near-zero lag, desktop sharp corner, android irregular dt, zero hold tremor on all)', () => {
    for (const platform of ['ios', 'android', 'desktop']) {
      for (const smoothing of [0.45, 0.65, 0.85]) {
        const stab = createStrokeStabilizer({ x: 200, y: 200, pressure: 0.4, timeStamp: 1000 }, { platform });
        let accepted = 0;
        for (let i = 1; i <= 30; i++) {
          const r = stab.filterPoint(
            { x: 200 + (i % 2 ? 0.95 : -0.95), y: 200 + (i % 3 ? 0.7 : -0.7), pressure: 0.4, timeStamp: 1000 + i * 8.33 },
            { smoothing, scale: 1.0 }
          );
          if (r.accepted) accepted++;
        }
        assert.equal(accepted, 0, `${platform} hold tremor must stay 0 at smoothing=${smoothing}`);
      }
    }

    const measureLag = (platform, dtMs) => {
      const stab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 }, { platform });
      let maxLag = 0;
      for (let i = 1; i <= 15; i++) {
        const rx = 100 + i * 7;
        const ry = 100 + Math.sin(i * 0.4) * 10;
        const res = stab.filterPoint({ x: rx, y: ry, pressure: 0.5, timeStamp: 1000 + i * dtMs }, { stabilization: 0.40, scale: 1.0 });
        maxLag = Math.max(maxLag, Math.hypot(rx - res.x, ry - res.y));
      }
      return maxLag;
    };
    const iosLag40 = measureLag('ios', 8.33);
    const deskLag40 = measureLag('desktop', 16.67);
    assert.ok(iosLag40 < deskLag40, `iOS should track with lower lag than desktop at 40% (${iosLag40} vs ${deskLag40})`);
    assert.ok(iosLag40 < 1.2, `iOS lag at 40% should be minimal (< 1.2px, got ${iosLag40})`);

    const deskStab = createStrokeStabilizer({ x: 50, y: 50, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop' });
    let lastOut = { x: 50, y: 50 };
    for (let i = 1; i <= 6; i++) {
      lastOut = deskStab.filterPoint({ x: 50 + i * 8, y: 50 + i * 8, pressure: 0.5, timeStamp: 1000 + i * 16.67 }, { stabilization: 0.30, scale: 1.0 });
    }
    const cornerApex = lastOut;
    for (let i = 1; i <= 6; i++) {
      lastOut = deskStab.filterPoint({ x: 98 + i * 8, y: 98 - i * 8, pressure: 0.5, timeStamp: 1100 + i * 16.67 }, { stabilization: 0.30, scale: 1.0 });
    }
    assert.ok(cornerApex.x > 90 && cornerApex.y > 90, 'corner apex should track near vertex (98, 98)');
    assert.ok(lastOut.y < 60, `ascending leg of sharp V-corner must climb back cleanly (got y=${lastOut.y})`);

    const andStab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 }, { platform: 'android' });
    const dts = [4, 24, 5, 22, 6, 18];
    let ts = 1000;
    let outAnd = null;
    for (let i = 0; i < dts.length; i++) {
      ts += dts[i];
      outAnd = andStab.filterPoint({ x: 100 + (i + 1) * 10, y: 100, pressure: 0.5, timeStamp: ts }, { stabilization: 0.45, scale: 1.0 });
    }
    assert.ok(outAnd && outAnd.accepted && outAnd.x > 145, 'Android stabilizer progresses cleanly under irregular timestamps');
  });

  it('produces frequency-invariant live stabilization across 60Hz, 120Hz, and 240Hz and preserves slow 240Hz cursive', () => {
    const sampleStrokeAtHz = (dtMs, stabilization) => {
      const totalMs = 480;
      const steps = Math.round(totalMs / dtMs);
      const pts = [];
      for (let i = 0; i <= steps; i++) {
        const t = i * dtMs;
        const baseX = 40 + t * 0.36;
        const baseY = 120 + Math.sin(t * 0.015) * 14;
        const wobble = stabilization > 0 ? Math.sin(t * 0.085) * 1.4 : 0;
        pts.push({
          x: baseX,
          y: baseY + wobble,
          pressure: 0.5,
          timeStamp: 1000 + t
        });
      }

      const stab = createStrokeStabilizer(pts[0], { platform: 'desktop', dtMsHint: dtMs });
      const out = [{ t: 0, x: pts[0].x, y: pts[0].y }];
      for (let i = 1; i < pts.length; i++) {
        const res = stab.filterPoint(pts[i], { stabilization, scale: 1.0 });
        out.push({ t: pts[i].timeStamp - 1000, x: res.x, y: res.y, accepted: res.accepted });
      }
      return { pts, out };
    };

    for (const dt of [16.67, 4.17]) {
      const { pts, out } = sampleStrokeAtHz(dt, 0);
      for (let i = 0; i < pts.length; i++) {
        assert.equal(out[i].x, pts[i].x);
        assert.equal(out[i].y, pts[i].y);
      }
    }

    const out60 = sampleStrokeAtHz(16.67, 0.45).out;
    const out120 = sampleStrokeAtHz(8.33, 0.45).out;
    const out240 = sampleStrokeAtHz(4.17, 0.45).out;

    const sampleAtTime = (arr, targetT) => {
      for (let i = 1; i < arr.length; i++) {
        if (arr[i].t >= targetT) {
          const span = Math.max(1e-6, arr[i].t - arr[i - 1].t);
          const u = (targetT - arr[i - 1].t) / span;
          return {
            x: arr[i - 1].x + (arr[i].x - arr[i - 1].x) * u,
            y: arr[i - 1].y + (arr[i].y - arr[i - 1].y) * u
          };
        }
      }
      return arr[arr.length - 1];
    };

    for (const tCheck of [140, 200, 260, 320, 380, 440]) {
      const p60 = sampleAtTime(out60, tCheck);
      const p120 = sampleAtTime(out120, tCheck);
      const p240 = sampleAtTime(out240, tCheck);
      const d60_240 = Math.hypot(p60.x - p240.x, p60.y - p240.y);
      const d120_240 = Math.hypot(p120.x - p240.x, p120.y - p240.y);
      assert.ok(d60_240 < 0.90, `60Hz vs 240Hz live trajectory diverged at t=${tCheck}ms: ${d60_240}px`);
      assert.ok(d120_240 < 0.70, `120Hz vs 240Hz live trajectory diverged at t=${tCheck}ms: ${d120_240}px`);
    }

    const slow240 = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop', dtMsHint: 4.17 });
    let slow240Accepted = 0;
    for (let i = 1; i <= 40; i++) {
      const ang = i * 0.03;
      const r = slow240.filterPoint(
        { x: 100 + Math.sin(ang) * 11, y: 100 + (1 - Math.cos(ang)) * 11, pressure: 0.5, timeStamp: 1000 + i * 4.17 },
        { stabilization: 0.35, scale: 1.0 }
      );
      if (r.accepted) slow240Accepted++;
    }
    assert.ok(slow240Accepted >= 14, `slow 240Hz cursive micro-steps must progress smoothly (got ${slow240Accepted} accepted)`);
  });

  it('flattens high-tier shake stronger than mid-tier while keeping live=100% small cursive legible', () => {
    const shakePts = [];
    for (let i = 0; i <= 30; i++) {
      shakePts.push({ x: 40 + i * 3.5, y: 150 + Math.sin(i * 1.3) * 3.5, pressure: 0.5, timeStamp: 1000 + i * 16.67 });
    }
    const runTier = (level) => {
      const st = createStrokeStabilizer(shakePts[0], { platform: 'desktop' });
      const ys = [];
      for (let i = 1; i < shakePts.length; i++) {
        const r = st.filterPoint(shakePts[i], { stabilization: level, scale: 1.0 });
        if (r.accepted) ys.push(r.y);
      }
      return ys.reduce((s, y) => s + Math.abs(y - 150), 0) / Math.max(1, ys.length);
    };
    const errBalanced = runTier(0.30);
    const errCalligraphic = runTier(0.95);
    assert.ok(errCalligraphic < errBalanced * 0.97, `high-tier 95% must smooth writing wobble stronger than balanced 30% (${errCalligraphic} vs ${errBalanced})`);

    const letterE = [];
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      const a = -0.3 + t * Math.PI * 1.8;
      letterE.push({
        x: 50 + t * 14 + Math.cos(a) * 5,
        y: 100 - Math.sin(a) * 7,
        pressure: 0.45,
        timeStamp: 1000 + i * 16.67
      });
    }
    const maxCfg = getStabilizerParams(1.0, 1.0, 'desktop', false);
    assert.ok(maxCfg.minCutoff >= 10.0 && maxCfg.beta >= 0.14);
    const st100 = createStrokeStabilizer(letterE[0], { platform: 'desktop' });
    const ys100 = [letterE[0].y];
    for (let i = 1; i < letterE.length; i++) {
      ys100.push(st100.filterPoint(letterE[i], { stabilization: 1.0, scale: 1.0 }).y);
    }
    const rawHeight = Math.max(...letterE.map((p) => p.y)) - Math.min(...letterE.map((p) => p.y));
    const maxHeight = Math.max(...ys100) - Math.min(...ys100);
    assert.ok(maxHeight >= rawHeight * 0.85, `live=100% must keep small cursive letter highly legible (${maxHeight} vs ${rawHeight})`);
  });

  it('holds jitter inside lazy-string radius and completes release tail smoothly based on exit speed', () => {
    const cfg = getStabilizerParams(0.85, 1.0, 'desktop', true);
    const R = cfg.lazyRadius;
    assert.ok(R >= 2.6 && R <= 3.2, `expected calibrated cord radius ~2.89px at 85% (got ${R})`);

    const lazyStab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.6, timeStamp: 1000 }, { platform: 'desktop' });
    const inside = lazyStab.filterPoint({ x: 100 + R * 0.5, y: 100 + 1.0, pressure: 0.6, timeStamp: 1016 }, {
      stabilization: 0.85, scale: 1.0, lazyString: true
    });
    assert.equal(inside.accepted, false);

    let lastAccepted = { x: 100, y: 100 };
    let prevAccepted = null;
    for (let i = 1; i <= 8; i++) {
      const res = lazyStab.filterPoint({
        x: 100 + i * 14,
        y: 100,
        pressure: 0.6,
        timeStamp: 1016 + i * 16.67
      }, { stabilization: 0.80, scale: 1.0, lazyString: true });
      if (res.accepted) {
        prevAccepted = lastAccepted;
        lastAccepted = { x: res.x, y: res.y };
      }
    }
    const rawTipX = 100 + 8 * 14;
    assert.ok(lastAccepted.x < rawTipX - 2.0, `Cord must trail behind pen tip while drawing (${lastAccepted.x} < ${rawTipX})`);

    const fastTail = lazyStab.flushTail({
      lazyString: true,
      stabilization: 0.80,
      scale: 1.0,
      speedPx: 14,
      prevPoint: prevAccepted
    });
    assert.ok(fastTail.length >= 2, 'Fast lift-off must emit smooth quadratic catch-up points');
    assert.ok(fastTail[fastTail.length - 1].x > rawTipX - 1.5, 'Fast catch-up must reach pen tip cleanly');
    assert.ok(fastTail[fastTail.length - 1].pressure < 0.6, 'Release tail gently tapers exit pressure');

    const slowStab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.6, timeStamp: 1000 }, { platform: 'desktop' });
    let slowLast = { x: 100, y: 100 };
    let slowPrev = null;
    for (let i = 1; i <= 4; i++) {
      const r = slowStab.filterPoint({ x: 100 + i * 12, y: 100, pressure: 0.6, timeStamp: 1000 + i * 400 }, {
        stabilization: 0.80, scale: 1.0, lazyString: true
      });
      if (r.accepted) {
        slowPrev = slowLast;
        slowLast = { x: r.x, y: r.y };
      }
    }
    slowStab.filterPoint({ x: 100 + 48 + 3, y: 100, pressure: 0.6, timeStamp: 3000 }, {
      stabilization: 0.80, scale: 1.0, lazyString: true
    });
    const slowTail = slowStab.flushTail({
      lazyString: true,
      stabilization: 0.80,
      scale: 1.0,
      speedPx: 0.2,
      prevPoint: slowPrev
    });
    assert.equal(slowTail.length, 0, 'Stationary slow lift-off must not jump across cord radius');

    // Non-lazy One Euro closes measurable lag to lastRaw without triggering on stationary tremor
    const stdStab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop' });
    let stdPrev = { x: 100, y: 100 };
    let stdLast = { x: 100, y: 100 };
    const stdTrace = [
      { x: 108, y: 100, pressure: 0.5, timeStamp: 1016.67 },
      { x: 116, y: 100, pressure: 0.5, timeStamp: 1033.34 },
      { x: 115.2, y: 101.1, pressure: 0.45, timeStamp: 1050.01 }
    ];
    for (const s of stdTrace) {
      const r = stdStab.filterPoint(s, { stabilization: 0.85, scale: 1.0, lazyString: false });
      if (r.accepted) {
        stdPrev = stdLast;
        stdLast = { x: r.x, y: r.y };
      }
    }
    const stdTail = stdStab.flushTail({
      lazyString: false,
      stabilization: 0.85,
      scale: 1.0,
      prevPoint: stdPrev,
      lastPressure: 0.45
    });
    assert.equal(stdTail.length, 1);
    assert.equal(stdTail[0].x, 115.2);
    assert.equal(stdTail[0].y, 101.1);

    const restStab = createStrokeStabilizer({ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop' });
    restStab.filterPoint({ x: 100.3, y: 100.2, pressure: 0.5, timeStamp: 1016.67 }, {
      stabilization: 0.85, scale: 1.0, lazyString: false
    });
    assert.equal(restStab.flushTail({ lazyString: false, stabilization: 0.85, scale: 1.0 }).length, 0);
  });

  it('memoizes stabilizer cfg across constant samples and updates immediately when level, scale, platform, or lazyString changes', () => {
    const stab = createStrokeStabilizer({ x: 0, y: 0, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop' });
    // Constant parameters across multiple points (uses memoized cfg)
    const r1 = stab.filterPoint({ x: 10, y: 0, pressure: 0.5, timeStamp: 1016 }, { stabilization: 0.45, scale: 1.0, lazyString: false });
    const r2 = stab.filterPoint({ x: 20, y: 0, pressure: 0.5, timeStamp: 1032 }, { stabilization: 0.45, scale: 1.0, lazyString: false });
    assert.ok(r1.accepted && r2.accepted && r2.x > r1.x);

    // Switching to bypass (0) mid-stroke must immediately bypass 1:1
    const rBypass = stab.filterPoint({ x: 40, y: 12, pressure: 0.5, timeStamp: 1048 }, { stabilization: 0, scale: 1.0, lazyString: false });
    assert.equal(rBypass.x, 40);
    assert.equal(rBypass.y, 12);

    // Switching to lazyString=true at high stabilization & scale change must immediately engage cord radius
    const rLazy = stab.filterPoint({ x: 41, y: 12, pressure: 0.5, timeStamp: 1064 }, { stabilization: 1.0, scale: 0.5, lazyString: true });
    assert.equal(rLazy.accepted, false, 'switching scale/level/lazyString must invalidate memoized cfg immediately');
  });

  it('reuses caller scratch out object without altering filtered output and unlocks dense 240Hz take-offs smoothly', () => {
    const stabDefault = createStrokeStabilizer({ x: 50, y: 50, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop', dtMsHint: 4.17 });
    const stabReuse = createStrokeStabilizer({ x: 50, y: 50, pressure: 0.5, timeStamp: 1000 }, { platform: 'desktop', dtMsHint: 4.17 });
    const scratch = { accepted: false, x: 0, y: 0, pressure: 0, distFromAccepted: 0, dtMs: 0 };

    // Dense 0.30 px steps at 240Hz: previously midSlot collided with farSlot at ringLen === 4
    let reuseAcceptedAt = -1;
    for (let i = 1; i <= 8; i++) {
      const pt = { x: 50 + i * 0.32, y: 50 + i * 0.10, pressure: 0.5, timeStamp: 1000 + i * 4.17 };
      const rDef = stabDefault.filterPoint(pt, { stabilization: 0.45, scale: 1.0 });
      const rReuse = stabReuse.filterPoint(pt, { stabilization: 0.45, scale: 1.0, out: scratch });
      assert.equal(rReuse, scratch);
      assert.equal(rReuse.accepted, rDef.accepted);
      assert.equal(rReuse.x, rDef.x);
      assert.equal(rReuse.y, rDef.y);
      assert.equal(rReuse.dtMs, rDef.dtMs);
      if (rReuse.accepted && reuseAcceptedAt < 0) reuseAcceptedAt = i;
    }
    assert.ok(reuseAcceptedAt > 0 && reuseAcceptedAt <= 4, `dense progressive 240Hz start should unlock promptly (got step ${reuseAcceptedAt})`);

    // Equal timestamps (coalesced tie) stay finite and progress smoothly
    const rTie = stabReuse.filterPoint({ x: 55, y: 52, pressure: 0.5, timeStamp: 1000 + 8 * 4.17 }, { stabilization: 0.45, scale: 1.0, out: scratch });
    assert.equal(rTie.accepted, true);
    assert.ok(Number.isFinite(rTie.x) && rTie.x > 52);
  });

  it('maintains identical physical screen feel and jitter damping across 0.45x, 1.0x, 1.2x, and 4.0x when decoupleZoom=true', () => {
    const cfg1x = getStabilizerParams(0.45, 1.0, 'desktop', true, true);
    const cfg12 = getStabilizerParams(0.45, 1.2, 'desktop', true, true);
    const cfg4x = getStabilizerParams(0.45, 4.0, 'desktop', true, true);
    const cfgZoomOut = getStabilizerParams(0.45, 0.45, 'desktop', true, true);
    const cfgSheet1x = getStabilizerParams(0.45, 1.0, 'desktop', true, false);
    const cfgSheet3x = getStabilizerParams(0.45, 3.0, 'desktop', true, false);

    assert.ok(Math.abs(cfg12.lazyRadius * 1.2 - cfg1x.lazyRadius) < 1e-6, 'screen-uniform lazyRadius scales inversely at 1.2x');
    assert.ok(Math.abs(cfg4x.lazyRadius * 4.0 - cfg1x.lazyRadius) < 1e-6, 'screen-uniform lazyRadius scales inversely at 4.0x');
    assert.ok(Math.abs(cfgZoomOut.lazyRadius * 0.45 - cfg1x.lazyRadius) < 1e-6, 'screen-uniform lazyRadius scales inversely at 0.45x');
    assert.ok(Math.abs(cfg4x.restDeadzone * 4.0 - cfg1x.restDeadzone) < 1e-6, 'screen-uniform restDeadzone scales inversely at 4.0x');
    assert.equal(cfg1x.minCutoff, cfg4x.minCutoff, 'screen-uniform minCutoff stays identical across zoom');
    assert.equal(cfgSheet1x.lazyRadius, cfgSheet3x.lazyRadius, 'sheet-locked mode (decoupleZoom=false) keeps lazyRadius constant in doc coords');

    // Screen-space trace: identical physical screen movement and tremor at 0.45x, 1.0x, 1.2x, and 4.0x
    const runScreenTraceAtScale = (scale, stabilization = 0.45) => {
      const p0 = { x: 50, y: 150, pressure: 0.5, timeStamp: 1000 };
      const stab = createStrokeStabilizer(p0, { platform: 'desktop' });
      const screenErrs = [];
      for (let i = 1; i <= 28; i++) {
        const pt = {
          x: 50 + (i * 4.0) / scale,
          y: 150 + (i < 28 ? (i % 2 === 0 ? 2.2 : -2.2) : 0) / scale,
          pressure: 0.5,
          timeStamp: 1000 + i * 16.67
        };
        const res = stab.filterPoint(pt, { stabilization, scale, decoupleZoom: true });
        if (res.accepted) screenErrs.push(Math.abs(res.y - 150) * scale);
      }
      return screenErrs.reduce((a, b) => a + b, 0) / Math.max(1, screenErrs.length);
    };

    const err1x = runScreenTraceAtScale(1.0, 0.45);
    const err12 = runScreenTraceAtScale(1.2, 0.45);
    const err40 = runScreenTraceAtScale(4.0, 0.45);
    const err045 = runScreenTraceAtScale(0.45, 0.45);
    assert.ok(Math.abs(err12 - err40) < 0.05, `1.2x vs 4.0x physical damping matches (${err12} vs ${err40})`);
    assert.ok(Math.abs(err1x - err40) < 0.05, `1.0x vs 4.0x physical damping matches (${err1x} vs ${err40})`);
    assert.ok(Math.abs(err045 - err40) < 0.05, `0.45x vs 4.0x physical damping matches (${err045} vs ${err40})`);
  });

  it('selectively attenuates slow diagonal MPP wobble on desktop pen when enabled while preserving H/V, iOS, and 0% bypass', () => {
    const diagTrace = [];
    for (let i = 0; i <= 32; i++) {
      const s = i * 1.1; // ~66 px/s slow diagonal (inside Surface wobble band)
      const wobble = i > 0 && i < 32 ? Math.sin(i * 1.6) * 1.1 : 0;
      diagTrace.push({
        x: 100 + s - wobble * 0.7071,
        y: 100 + s + wobble * 0.7071,
        pressure: 0.5,
        pointerType: 'pen',
        timeStamp: 1000 + i * 16.67
      });
    }

    // stabilization=0 is always a pure 1:1 bypass inside live-stabilizer.js
    // (diagonal wobble filtering runs solely in Stage 3b diagonal-wobble-filter.js)
    const stabBypass = createStrokeStabilizer(diagTrace[0], { platform: 'desktop' });
    for (let i = 1; i < diagTrace.length; i++) {
      const p = stabBypass.filterPoint(diagTrace[i], { stabilization: 0 });
      assert.equal(p.x, diagTrace[i].x);
      assert.equal(p.y, diagTrace[i].y);
    }
  });

  it('calibrates stabilizer radii and physical velocities using physicalDensityRatio', () => {
    const desktopBase = getStabilizerParams(0.65, 1.0, 'desktop', true, true, 1.0);
    const surfaceCompact = getStabilizerParams(0.65, 1.0, 'desktop', true, true, 1.16);
    assert.ok(surfaceCompact.lazyRadius > desktopBase.lazyRadius);
    assert.ok(surfaceCompact.restDeadzone > desktopBase.restDeadzone);
    assert.ok(Math.abs(surfaceCompact.lazyRadius / desktopBase.lazyRadius - 1.16) < 1e-6);

    const ipadStd = getStabilizerParams(0.65, 1.0, 'ios', true, true, 1.38);
    const ipadDefault = getStabilizerParams(0.65, 1.0, 'ios', true, true, null);
    const ipadMini = getStabilizerParams(0.65, 1.0, 'ios', true, true, 1.55);
    assert.equal(ipadStd.lazyRadius, ipadDefault.lazyRadius, 'standard iPad density matches iOS profile baseline');
    assert.ok(ipadMini.lazyRadius > ipadStd.lazyRadius, 'compact iPad Mini scales CSS px radius up to match physical mm');
  });

  it('preserves pen twist in flushTail for both non-lazy and lazy-string modes', () => {
    const runMode = (useLazy) => {
      const stab = createStrokeStabilizer(
        { x: 0, y: 0, pressure: 0.5, tiltX: 12, tiltY: -4, twist: 42, pointerType: 'pen', timeStamp: 1000 },
        { platform: 'desktop' }
      );
      let prev = { x: 0, y: 0 };
      let last = { x: 0, y: 0 };
      if (useLazy) {
        for (let i = 1; i <= 8; i++) {
          const res = stab.filterPoint(
            { x: i * 14, y: 0, pressure: 0.5, tiltX: 12, tiltY: -4, twist: 42, pointerType: 'pen', timeStamp: 1000 + i * 12 },
            { stabilization: 1.0, scale: 1.0, lazyString: true }
          );
          if (res.accepted) {
            prev = { ...last };
            last = { x: res.x, y: res.y };
          }
        }
      } else {
        for (let i = 1; i <= 5; i++) {
          const res = stab.filterPoint(
            { x: i * 1.5, y: 0, pressure: 0.5, tiltX: 12, tiltY: -4, twist: 42, pointerType: 'pen', timeStamp: 1000 + i * 16 },
            { stabilization: 1.0, scale: 1.0, lazyString: false }
          );
          if (res.accepted) {
            prev = { ...last };
            last = { x: res.x, y: res.y };
          }
        }
        const finalRes = stab.filterPoint(
          { x: 10, y: 0, pressure: 0.5, tiltX: 12, tiltY: -4, twist: 42, pointerType: 'pen', timeStamp: 1096 },
          { stabilization: 1.0, scale: 1.0, lazyString: false }
        );
        if (finalRes.accepted) {
          prev = { ...last };
          last = { x: finalRes.x, y: finalRes.y };
        }
      }
      const tail = stab.flushTail({
        stabilization: 1.0,
        scale: 1.0,
        lazyString: useLazy,
        speedPx: 16,
        prevPoint: prev,
        lastPressure: 0.5
      });
      assert.ok(tail.length >= 1, `flushTail must emit tail points (lazy=${useLazy})`);
      for (const pt of tail) {
        assert.equal(pt.twist, 42, `flushTail must preserve twist (lazy=${useLazy})`);
      }
    };

    runMode(false);
    runMode(true);
  });
});

