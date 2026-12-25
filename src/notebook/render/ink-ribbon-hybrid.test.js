import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  HYBRID_CHUNK_STEP,
  fillHybridSpine,
  shouldEmitHybridJoinCircle,
  fillHybridInkRibbon,
  fillHybridBatchRibbon
} from './ink-ribbon-hybrid.js';

function createRecorderCtx() {
  const calls = [];
  let current = null;
  return {
    calls,
    beginPath() {
      current = { arcs: [], quads: 0 };
    },
    moveTo() {},
    lineTo() {},
    arc(x, y, r) {
      current.arcs.push({ x, y, r });
    },
    closePath() {
      current.quads++;
    },
    fill() {
      calls.push(current);
      current = null;
    }
  };
}

describe('render/ink-ribbon-hybrid: selective circles and sealed chunked fills', () => {
  it('skips redundant join circles on straight constant-width interior nodes while keeping endpoints and sharp turns', () => {
    const m = 10;
    const x = Float32Array.from({ length: m }, (_, i) => i * 4);
    const y = new Float32Array(m);
    const r = Float32Array.from({ length: m }, () => 2.0);

    assert.equal(shouldEmitHybridJoinCircle(0, m, x, y, r, false), true);
    assert.equal(shouldEmitHybridJoinCircle(m - 1, m, x, y, r, false), true);
    for (let i = 1; i < m - 1; i++) {
      assert.equal(shouldEmitHybridJoinCircle(i, m, x, y, r, false), false);
    }
    // Chunk boundary must always emit a disk to seal the seam
    assert.equal(shouldEmitHybridJoinCircle(4, m, x, y, r, true), true);

    // Sharp corner forces a circle
    const xTurn = Float32Array.from([0, 4, 8, 8, 8]);
    const yTurn = Float32Array.from([0, 0, 0, 4, 8]);
    const rTurn = Float32Array.from([2, 2, 2, 2, 2]);
    assert.equal(shouldEmitHybridJoinCircle(2, 5, xTurn, yTurn, rTurn, false), true);

    // Radius jump forces a circle even on a straight line
    const rJump = Float32Array.from([1, 1, 2.5, 2.5, 2.5]);
    assert.equal(shouldEmitHybridJoinCircle(2, 5, x.subarray(0, 5), y.subarray(0, 5), rJump, false), true);
  });

  it('splits long straight strokes into separate fills and seals every chunk boundary with matching disks', () => {
    const m = HYBRID_CHUNK_STEP * 2 + 20;
    const x = Float32Array.from({ length: m }, (_, i) => i * 3);
    const y = new Float32Array(m);
    const r = Float32Array.from({ length: m }, () => 2.0);

    const ctx = createRecorderCtx();
    fillHybridSpine(ctx, x, y, r, m, 0.22, { allowMultiFill: true });

    assert.equal(ctx.calls.length >= 2, true, 'long stroke should split into multiple fills');
    for (let k = 0; k < ctx.calls.length; k++) {
      assert.equal(ctx.calls[k].arcs.length, 2, `straight chunk ${k} should only emit start and end disks`);
      assert.ok(ctx.calls[k].quads > 0);
    }
    // Boundary disk coordinates of chunk k must exactly match start disk of chunk k+1
    for (let k = 0; k < ctx.calls.length - 1; k++) {
      const endArc = ctx.calls[k].arcs.at(-1);
      const nextStartArc = ctx.calls[k + 1].arcs[0];
      assert.deepEqual(endArc, nextStartArc);
    }

    // With allowMultiFill: false, keeps a single fill with deduplicated boundary disks
    const singleCtx = createRecorderCtx();
    fillHybridSpine(singleCtx, x, y, r, m, 0.22, { allowMultiFill: false });
    assert.equal(singleCtx.calls.length, 1);
    assert.equal(singleCtx.calls[0].arcs.length, ctx.calls.length + 1);
  });

  it('renders both full and incremental hybrid strokes cleanly', () => {
    const pts = Array.from({ length: 64 }, (_, i) => ({ x: i * 3, y: Math.sin(i * 0.05) * 4, pressure: 0.5 }));
    const widths = Float32Array.from({ length: 64 }, () => 4);

    const fullCtx = createRecorderCtx();
    fillHybridInkRibbon(fullCtx, pts, widths, 0.3, 'desktop', 0.22, null, { enableSplineCurves: false });
    assert.ok(fullCtx.calls.length >= 2);
    const totalFullArcs = fullCtx.calls.reduce((sum, c) => sum + c.arcs.length, 0);
    assert.ok(totalFullArcs < pts.length, `expected fewer arcs (${totalFullArcs}) than nodes (${pts.length})`);

    const batchCtx = createRecorderCtx();
    fillHybridBatchRibbon(batchCtx, pts, 1, pts.length, widths, 0.22, { platform: 'desktop', enableSplineCurves: false });
    assert.ok(batchCtx.calls.length >= 2);
  });
});
