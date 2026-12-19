import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createPositionModeler, resolveSpringNaturalFreqHz } from './position-modeler.js';

describe('tools/filters/position-modeler: critically damped spring-damper', () => {
  it('bypasses 1:1 when disabled and keeps monotonic approach without overshoot when enabled', () => {
    const p0 = { x: 0, y: 0, timeStamp: 1000 };
    const offModeler = createPositionModeler(p0);
    const bypass = offModeler.update({ x: 42, y: -15, timeStamp: 1016 }, { enabled: false });
    assert.equal(bypass.x, 42);
    assert.equal(bypass.y, -15);

    const modeler = createPositionModeler(p0);
    let prevX = 0;
    for (let i = 1; i <= 18; i++) {
      const out = modeler.update({ x: 100, y: 0, timeStamp: 1000 + i * 8.33 }, { enabled: true, stabilization: 0.45 });
      assert.ok(out.x >= prevX - 1e-9, `spring must not move backwards during step (i=${i})`);
      assert.ok(out.x <= 100 + 1e-6, `critically damped spring must never overshoot (x=${out.x})`);
      prevX = out.x;
    }
    assert.ok(prevX > 99.5, `spring must converge tightly to target (${prevX})`);
  });

  it('produces consistent step response across 60Hz and 120Hz and dampens high-frequency tremor', () => {
    const runAt = (dtMs, steps) => {
      const m = createPositionModeler({ x: 0, y: 0, timeStamp: 0 });
      let last = null;
      for (let i = 1; i <= steps; i++) {
        last = m.update({ x: 50, y: 0, timeStamp: i * dtMs }, { enabled: true, stabilization: 0.50, dtMs });
      }
      return last.x;
    };
    const x60 = runAt(16.6667, 6);
    const x120 = runAt(8.3333, 12);
    assert.ok(Math.abs(x60 - x120) < 0.05, `60Hz vs 120Hz analytical spring response must match (${x60} vs ${x120})`);

    const noisy = createPositionModeler({ x: 0, y: 0, timeStamp: 0 });
    let rawErr = 0;
    let filtErr = 0;
    for (let i = 1; i <= 24; i++) {
      const ny = (i % 2 === 0 ? 1.2 : -1.2);
      rawErr += Math.abs(ny);
      const out = noisy.update({ x: i * 2.5, y: ny, timeStamp: i * 16.67 }, { enabled: true, stabilization: 0.65 });
      filtErr += Math.abs(out.y);
    }
    assert.ok(filtErr < rawErr * 0.65, `spring modeler should strongly attenuate tremor (${filtErr} vs ${rawErr})`);
    assert.ok(resolveSpringNaturalFreqHz(0) > resolveSpringNaturalFreqHz(1));
  });

  it('acts as a standalone Stage 3a filter with 0% bypass and converges smoothly on pointerup via flushTail', () => {
    const p0 = { x: 10, y: 10, pressure: 0.6, tiltX: 5, tiltY: -2, pointerType: 'pen', timeStamp: 1000 };
    const bypass = createPositionModeler(p0, { platform: 'desktop' });
    const b1 = bypass.filterPoint(
      { x: 28, y: 16, pressure: 0.7, tiltX: 6, tiltY: -1, pointerType: 'pen', timeStamp: 1016 },
      { stabilization: 0, scale: 1.0 }
    );
    assert.equal(b1.accepted, true);
    assert.equal(b1.x, 28);
    assert.equal(b1.y, 16);
    assert.deepEqual(bypass.flushTail({ stabilization: 0, scale: 1.0 }), []);

    // Fast stroke lifted at high stabilization leaves residual lag that flushTail closes cleanly
    const fast = createPositionModeler({ x: 0, y: 50, pressure: 0.5, pointerType: 'pen', timeStamp: 1000 }, { platform: 'desktop' });
    let last = { x: 0, y: 50 };
    let prev = { x: 0, y: 50 };
    for (let i = 1; i <= 8; i++) {
      const r = fast.filterPoint(
        { x: i * 15, y: 50, pressure: 0.5, pointerType: 'pen', timeStamp: 1000 + i * 12 },
        { stabilization: 1.0, scale: 1.0 }
      );
      if (r.accepted) {
        prev = { ...last };
        last = { x: r.x, y: r.y };
      }
    }
    const rawEndX = 120;
    const gapBefore = rawEndX - last.x;
    assert.ok(gapBefore > 5, `high-stabilization fast stroke must have lag before lift (gap=${gapBefore})`);

    const tail = fast.flushTail({
      stabilization: 1.0,
      scale: 1.0,
      speedPx: 18,
      prevPoint: prev,
      lastPressure: 0.5
    });
    assert.ok(tail.length >= 1, 'flushTail must emit catch-up points to reach lift endpoint');
    let prevTx = last.x;
    for (const pt of tail) {
      assert.ok(pt.x >= prevTx - 1e-6, 'flushTail must progress monotonically without overshoot');
      assert.ok(pt.x <= rawEndX + 1e-6, 'flushTail must never overshoot raw lift target');
      prevTx = pt.x;
    }
    assert.ok(Math.abs(rawEndX - tail[tail.length - 1].x) < 1.0, `flushTail must settle onto lift endpoint (${tail[tail.length - 1].x})`);

    // Reverse-direction guard blocks micro-rebounds (<= 2.2px) opposing the previous segment
    const rev = createPositionModeler({ x: 0, y: 0, pressure: 0.5, pointerType: 'pen', timeStamp: 1000 });
    rev.filterPoint({ x: 40, y: 0, pressure: 0.5, pointerType: 'pen', timeStamp: 1016 }, { stabilization: 0.9 });
    const revMid = rev.filterPoint({ x: 25, y: 0, pressure: 0.5, pointerType: 'pen', timeStamp: 1032 }, { stabilization: 0.9 });
    rev.filterPoint({ x: revMid.x - 1.5, y: 0, pressure: 0.5, pointerType: 'pen', timeStamp: 1048 }, { stabilization: 0.9 });
    const revTail = rev.flushTail({
      stabilization: 0.9,
      prevPoint: { x: 0, y: 0 }
    });
    assert.deepEqual(revTail, []);
  });

  it('preserves pen twist and completes sharp ~120-degree V-turns in flushTail', () => {
    // 1. Sharp ~120° V-turn with non-zero twist
    const vTurn = createPositionModeler(
      { x: 0, y: 0, pressure: 0.5, tiltX: 10, tiltY: -5, twist: 42, pointerType: 'pen', timeStamp: 1000 },
      { platform: 'desktop' }
    );
    let last = { x: 0, y: 0 };
    let prev = { x: 0, y: 0 };
    // First leg going down-right
    for (let i = 1; i <= 5; i++) {
      const r = vTurn.filterPoint(
        { x: i * 10, y: i * 12, pressure: 0.55, tiltX: 10, tiltY: -5, twist: 42, pointerType: 'pen', timeStamp: 1000 + i * 12 },
        { stabilization: 0.85, scale: 1.0 }
      );
      if (r.accepted) {
        prev = { ...last };
        last = { x: r.x, y: r.y };
      }
    }
    // Second leg sharply reversing ~120° upward-right / back
    const rTurn = vTurn.filterPoint(
      { x: 18, y: 40, pressure: 0.55, tiltX: 10, tiltY: -5, twist: 42, pointerType: 'pen', timeStamp: 1072 },
      { stabilization: 0.85, scale: 1.0 }
    );
    if (rTurn.accepted) {
      prev = { ...last };
      last = { x: rTurn.x, y: rTurn.y };
    }
    const tail = vTurn.flushTail({
      stabilization: 0.85,
      scale: 1.0,
      prevPoint: prev,
      lastPressure: 0.55
    });
    assert.ok(tail.length >= 1, 'flushTail must complete sharp ~120-degree V-turn rather than dropping tail');
    for (const pt of tail) {
      assert.equal(pt.twist, 42, 'flushTail must preserve pen twist');
    }
  });
});


