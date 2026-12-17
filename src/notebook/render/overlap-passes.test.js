import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { computeCumulativeOverlapPasses } from './overlap-passes.js';

describe('computeCumulativeOverlapPasses', () => {
  it('handles empty, single-point, and two-point spines cleanly', () => {
    assert.deepEqual(computeCumulativeOverlapPasses(0, () => 0, () => 0, () => 4), []);
    assert.deepEqual(
      computeCumulativeOverlapPasses(1, () => 10, () => 20, () => 4),
      [{ start: 0, end: 0, roundStart: true, roundEnd: true }]
    );
    assert.deepEqual(
      computeCumulativeOverlapPasses(2, i => i * 10, () => 0, () => 4),
      [{ start: 0, end: 1, roundStart: true, roundEnd: true }]
    );
  });

  it('keeps straight and gently curved single strokes as one unbroken pass', () => {
    const pts = [];
    for (let i = 0; i <= 24; i++) {
      pts.push({ x: 20 + i * 8, y: 80 + Math.sin(i * 0.2) * 14 });
    }
    const passes = computeCumulativeOverlapPasses(
      pts.length,
      i => pts[i].x,
      i => pts[i].y,
      () => 3
    );
    assert.equal(passes.length, 1);
    assert.deepEqual(passes[0], { start: 0, end: pts.length - 1, roundStart: true, roundEnd: true });
  });

  it('ignores tiny sub-threshold jitter along a forward stroke without false splits', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 9.6, y: 0.4 }, // tiny < 1.8px tremor
      { x: 22, y: 0 },
      { x: 36, y: 0 }
    ];
    const passes = computeCumulativeOverlapPasses(
      pts.length,
      i => pts[i].x,
      i => pts[i].y,
      () => 3
    );
    assert.equal(passes.length, 1);
  });

  it('splits back-and-forth shading strokes at each reversal tip with round caps', () => {
    // Pass 1: 0 -> 80, Pass 2: 80 -> 0, Pass 3: 0 -> 80
    const pts = [
      { x: 0, y: 20 }, { x: 20, y: 20 }, { x: 40, y: 20 }, { x: 60, y: 20 }, { x: 80, y: 20 },
      { x: 60, y: 21 }, { x: 40, y: 21 }, { x: 20, y: 21 }, { x: 0, y: 21 },
      { x: 20, y: 22 }, { x: 40, y: 22 }, { x: 60, y: 22 }, { x: 80, y: 22 }
    ];
    const passes = computeCumulativeOverlapPasses(
      pts.length,
      i => pts[i].x,
      i => pts[i].y,
      () => 3
    );
    assert.equal(passes.length, 3);
    assert.deepEqual(passes[0], { start: 0, end: 4, roundStart: true, roundEnd: true });
    assert.deepEqual(passes[1], { start: 4, end: 8, roundStart: true, roundEnd: true });
    assert.deepEqual(passes[2], { start: 8, end: 12, roundStart: true, roundEnd: true });
  });

  it('splits self-crossing loop strokes with flat internal join cuts (roundEnd/roundStart = false)', () => {
    // Walk right (0..80), loop smoothly up/right/down and cross back across (40, 100)
    const pts = [];
    for (let x = 0; x <= 90; x += 6) pts.push({ x, y: 100 });
    // smooth U-turn upward on the right without sudden reversal angle > 98deg on single step
    for (let a = -Math.PI / 2; a <= Math.PI / 2; a += Math.PI / 8) {
      pts.push({ x: 90 + Math.cos(a) * 32, y: 68 - Math.sin(a) * 32 });
    }
    // angle back down-left across the earlier horizontal segment around x=40, y=100
    for (let k = 1; k <= 14; k++) {
      pts.push({ x: 90 - k * 4.5, y: 36 + k * 7 });
    }
    const passes = computeCumulativeOverlapPasses(
      pts.length,
      i => pts[i].x,
      i => pts[i].y,
      () => 6
    );
    assert.ok(passes.length >= 2, `expected >= 2 passes on self-crossing loop, got ${passes.length}`);
    assert.equal(passes[0].roundStart, true);
    assert.equal(passes[passes.length - 1].roundEnd, true);
    const hasFlatSplit = passes.some((p, idx) => idx < passes.length - 1 && !p.roundEnd && !passes[idx + 1].roundStart);
    assert.equal(hasFlatSplit, true, 'crossing split should use flat internal endpoints so no round-cap blob appears');
  });

  it('keeps curved 105-degree writing hooks single-pass without premature round-cap splits', () => {
    // Move right (0..36), bend down-left at ~105 deg (dot ~ -0.26) along cursive hook without 180-deg shading reversal
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
      { x: 30, y: 0 },
      { x: 28, y: 8 },
      { x: 26, y: 18 },
      { x: 24, y: 30 }
    ];
    const passes = computeCumulativeOverlapPasses(
      pts.length,
      i => pts[i].x,
      i => pts[i].y,
      () => 3
    );
    assert.equal(passes.length, 1, '105-degree writing hook must stay single-pass without premature cap blob');
  });
});
