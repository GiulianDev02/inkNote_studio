import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  KALMAN_TAU_ACC_MS,
  createKalmanAxisState,
  resetKalmanAxisState,
  stepKalmanAxis,
  projectDampedDisplacement,
  predictKalman2DFromTrail
} from './kalman-predictor.js';

describe('kalman-predictor', () => {
  it('tracks constant velocity straight motion accurately', () => {
    const xs = [100, 116, 132, 148, 164];
    const ys = [50, 58, 66, 74, 82];
    const ts = [1000, 1016, 1032, 1048, 1064];

    const res = predictKalman2DFromTrail(xs, ys, ts, xs.length, 16, { invScale: 1.0 });
    assert.equal(res.valid, true);
    assert.equal(res.hasTs, true);
    assert.ok(Math.abs(res.vx - 1.0) < 0.05, `expected vx ≈ 1.0, got ${res.vx}`);
    assert.ok(Math.abs(res.vy - 0.5) < 0.05, `expected vy ≈ 0.5, got ${res.vy}`);
    assert.ok(Math.abs(res.ax) < 0.01, `expected near-zero ax on constant velocity, got ${res.ax}`);
    assert.ok(Math.abs(res.advX - 16.0) < 1.2, `expected advX ≈ 16, got ${res.advX}`);
    assert.ok(Math.abs(res.advY - 8.0) < 0.8, `expected advY ≈ 8, got ${res.advY}`);
  });

  it('strongly damps vertical jitter on noisy 60Hz and 240Hz streams compared to finite difference', () => {
    // 60 Hz rightward line with alternating ±1.2px vertical noise
    const xs60 = [];
    const ys60 = [];
    const ts60 = [];
    for (let i = 0; i < 8; i++) {
      xs60.push(100 + i * 10);
      ys60.push(200 + (i % 2 === 0 ? 1.2 : -1.2));
      ts60.push(1000 + i * 16);
    }
    const rawVy60 = Math.abs((ys60[7] - ys60[6]) / 16);
    const res60 = predictKalman2DFromTrail(xs60, ys60, ts60, xs60.length, 16, { invScale: 1.0 });
    assert.equal(res60.valid, true);
    assert.ok(Math.abs(res60.vy) < rawVy60 * 0.65, `60Hz Kalman should damp vy jitter (${Math.abs(res60.vy)} vs raw ${rawVy60})`);
    assert.ok(Math.abs(res60.advY) < 1.6, `expected tiny lateral swing on 60Hz jitter, got ${res60.advY}`);

    // 240 Hz rightward line with alternating ±0.6px vertical noise
    const xs240 = [200, 202, 204, 206, 208, 210, 212];
    const ys240 = [200, 200.6, 199.4, 200.6, 199.4, 200.6, 199.4];
    const ts240 = [3000, 3004, 3008, 3012, 3016, 3020, 3024];
    const rawVy240 = Math.abs((ys240[6] - ys240[5]) / 4);
    const res240 = predictKalman2DFromTrail(xs240, ys240, ts240, xs240.length, 7.5, { invScale: 1.0 });
    assert.ok(Math.abs(res240.vy) < rawVy240 * 0.5, `240Hz Kalman should strongly damp vy jitter (${Math.abs(res240.vy)} vs raw ${rawVy240})`);
  });

  it('tracks smooth acceleration without runaway quadratic overshoot', () => {
    // Accelerating rightward: x(t) = 100 + 0.3*t + 0.01*t^2
    const ts = [0, 16, 32, 48, 64, 80];
    const xs = ts.map((t) => 100 + 0.3 * t + 0.01 * t * t);
    const ys = ts.map(() => 100);
    const res = predictKalman2DFromTrail(xs, ys, ts, xs.length, 16, { invScale: 1.0 });

    assert.equal(res.valid, true);
    assert.ok(res.vx > 1.5, `expected high estimated vx at t=80, got ${res.vx}`);
    assert.ok(res.ax > 0.005, `expected positive estimated ax, got ${res.ax}`);

    // Compare damped projection vs undamped quadratic extrapolation for long horizon
    const damped = projectDampedDisplacement(res.vx, res.ax, 40, KALMAN_TAU_ACC_MS, 0.55);
    const undamped = res.vx * 40 + 0.5 * res.ax * 40 * 40;
    assert.ok(damped < undamped, 'exponentially damped acceleration projection must prevent runaway quadratic overshoot');
    assert.ok(damped > res.vx * 40, 'positive acceleration still extends slightly past pure linear velocity');
  });

  it('resists dt=2ms timestamp quantization velocity spikes', () => {
    const xs = [100, 105, 109];
    const ys = [100, 100, 100];
    const ts = [4000, 4010, 4012]; // raw last v = 2.0 px/ms vs prior 0.5 px/ms
    const res = predictKalman2DFromTrail(xs, ys, ts, 3, 17.3, { invScale: 1.0 });
    assert.equal(res.valid, true);
    assert.ok(res.vx > 0.45 && res.vx < 1.15, `expected damped vx after dt=2ms spike, got ${res.vx}`);
    assert.ok(res.advX > 6 && res.advX < 20, `expected damped advance without overshoot, got ${res.advX}`);
  });

  it('resets cleanly across large timestamp gaps and scales invariantly with zoom', () => {
    // Gap > 60ms between sample 1 and sample 2: must ignore old motion completely
    const xs = [0, 50, 200, 210, 220];
    const ys = [0, 50, 100, 100, 100];
    const ts = [1000, 1016, 1200, 1216, 1232];
    const resGap = predictKalman2DFromTrail(xs, ys, ts, xs.length, 16, { invScale: 1.0 });
    assert.equal(resGap.valid, true);
    assert.ok(Math.abs(resGap.vy) < 0.05, `gap reset should discard old diagonal velocity, got vy=${resGap.vy}`);
    assert.ok(Math.abs(resGap.vx - 10 / 16) < 0.08, `gap reset should track new horizontal velocity, got vx=${resGap.vx}`);

    // Zoom invariance: scaling coords by 0.5 with invScale=0.5 should scale output by 0.5
    const xsBase = [100, 112, 124, 136, 148];
    const ysBase = [80, 84, 88, 92, 96];
    const tsBase = [2000, 2016, 2032, 2048, 2064];
    const r1 = predictKalman2DFromTrail(xsBase, ysBase, tsBase, 5, 16, { invScale: 1.0 });
    const r2 = predictKalman2DFromTrail(
      xsBase.map((v) => v * 0.5),
      ysBase.map((v) => v * 0.5),
      tsBase,
      5,
      16,
      { invScale: 0.5 }
    );
    assert.ok(Math.abs(r2.advX - r1.advX * 0.5) < 0.05, `expected zoom-invariant advX (${r2.advX} vs ${r1.advX * 0.5})`);
    assert.ok(Math.abs(r2.advY - r1.advY * 0.5) < 0.05, `expected zoom-invariant advY (${r2.advY} vs ${r1.advY * 0.5})`);
  });

  it('keeps scalar covariance diagonals positive and supports zero-allocation out reuse', () => {
    const st = createKalmanAxisState();
    resetKalmanAxisState(st, 10, 1.0);
    for (let i = 1; i <= 50; i++) {
      stepKalmanAxis(st, 10 + i * 2, 8, 1.0, 0.2);
      assert.ok(st.p00 > 0 && st.p11 > 0 && st.p22 > 0, 'covariance diagonals must remain positive');
    }

    const out = { valid: false, hasTs: false, vx: 0, vy: 0, ax: 0, ay: 0, speed: 0, advX: 0, advY: 0 };
    const ret = predictKalman2DFromTrail([0, 10, 20], [0, 0, 0], [0, 16, 32], 3, 16, null, out);
    assert.equal(ret, out, 'must reuse caller scratch object without allocating');
    assert.equal(out.valid, true);
  });

  it('handles missing timestamps and degenerate short inputs safely', () => {
    const empty = predictKalman2DFromTrail([], [], [], 0, 16);
    assert.equal(empty.valid, false);
    const single = predictKalman2DFromTrail([10], [20], [100], 1, 16);
    assert.equal(single.valid, false);

    const noTs = predictKalman2DFromTrail([10, 20, 30], [10, 10, 10], [NaN, NaN, NaN], 3, 16.67);
    assert.equal(noTs.valid, true);
    assert.equal(noTs.hasTs, false);
    assert.ok(Math.abs(noTs.advX - 10) < 1.0, `missing timestamps should fall back cleanly to nominal 16.67ms, got ${noTs.advX}`);
  });
});
