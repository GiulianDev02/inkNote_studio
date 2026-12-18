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
});
