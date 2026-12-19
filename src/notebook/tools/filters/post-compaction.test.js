import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { compactStrokePointsPostWrite } from './post-compaction.js';
import { shouldCompactPostStroke } from './post-filter.js';

describe('tools/filters/post-compaction: collinear & attribute-aware reduction', () => {
  it('compacts long high-frequency collinear straight segments while bounding max chord span', () => {
    const pts = [];
    for (let i = 0; i <= 60; i++) {
      pts.push({
        x: 10 + i * 1.5, // total length 90 px
        y: 50 + i * 0.75,
        pressure: 0.5,
        tiltX: 10,
        tiltY: -4,
        timeStamp: 1000 + i * 4
      });
    }

    const compacted = compactStrokePointsPostWrite(pts);
    assert.ok(compacted.length < 12, `expected heavy compaction on straight line, got ${compacted.length}`);
    assert.equal(compacted[0], pts[0]);
    assert.equal(compacted[compacted.length - 1], pts[pts.length - 1]);

    for (let i = 1; i < compacted.length; i++) {
      const chord = Math.hypot(compacted[i].x - compacted[i - 1].x, compacted[i].y - compacted[i - 1].y);
      assert.ok(chord <= 22.01, `expected chord <= maxSpanPx (22px), got ${chord}`);
    }
  });

  it('preserves corners, reversals, curved arcs, pressure peaks, and tilt transitions', () => {
    // 1. Sharp 90-degree corner
    const cornerPts = [
      { x: 0, y: 0, pressure: 0.5, tiltX: 0, tiltY: 0 },
      { x: 5, y: 0, pressure: 0.5, tiltX: 0, tiltY: 0 },
      { x: 10, y: 0, pressure: 0.5, tiltX: 0, tiltY: 0 },
      { x: 10, y: 5, pressure: 0.5, tiltX: 0, tiltY: 0 },
      { x: 10, y: 10, pressure: 0.5, tiltX: 0, tiltY: 0 },
      { x: 10, y: 15, pressure: 0.5, tiltX: 0, tiltY: 0 }
    ];
    const cornerOut = compactStrokePointsPostWrite(cornerPts);
    assert.ok(cornerOut.some((p) => p.x === 10 && p.y === 0), 'exact corner vertex must be preserved');

    // 2. Hairline U-turn reversal along the same line
    const uturnPts = [
      { x: 0, y: 0, pressure: 0.5 },
      { x: 4, y: 0, pressure: 0.5 },
      { x: 8, y: 0, pressure: 0.5 },
      { x: 12, y: 0, pressure: 0.5 },
      { x: 8, y: 0, pressure: 0.5 },
      { x: 4, y: 0, pressure: 0.5 },
      { x: 0, y: 0, pressure: 0.5 }
    ];
    const uturnOut = compactStrokePointsPostWrite(uturnPts);
    assert.ok(uturnOut.some((p) => p.x === 12), 'U-turn turnaround apex must not collapse');

    // 3. Pressure peak on straight line
    const peakPts = [];
    for (let i = 0; i <= 10; i++) {
      peakPts.push({
        x: i * 2,
        y: 20,
        pressure: i === 5 ? 0.88 : 0.35,
        tiltX: 0,
        tiltY: 0
      });
    }
    const peakOut = compactStrokePointsPostWrite(peakPts);
    assert.ok(peakOut.some((p) => p.x === 10 && p.pressure === 0.88), 'pressure spike must remain intact');

    // 4. Tilt transition on straight line
    const tiltPts = [];
    for (let i = 0; i <= 10; i++) {
      tiltPts.push({
        x: i * 2,
        y: 30,
        pressure: 0.5,
        tiltX: i >= 5 ? 24 : 2,
        tiltY: 0
      });
    }
    const tiltOut = compactStrokePointsPostWrite(tiltPts);
    assert.ok(tiltOut.length >= 4, 'tilt transition knee must be preserved');

    // 5. Small curved arc (radius 18 px) preserves curvature fidelity
    const arcPts = [];
    for (let i = 0; i <= 16; i++) {
      const a = (i / 16) * (Math.PI * 0.75);
      arcPts.push({
        x: 50 + Math.cos(a) * 18,
        y: 50 + Math.sin(a) * 18,
        pressure: 0.5
      });
    }
    const arcOut = compactStrokePointsPostWrite(arcPts);
    assert.ok(arcOut.length >= 10, `expected tight arc to retain dense points, got ${arcOut.length}`);
  });

  it('respects shouldCompactPostStroke guards (snapped, shapes, min length, config flag)', () => {
    const stroke = { points: new Array(10).fill({ x: 0, y: 0, pressure: 0.5 }) };
    assert.equal(shouldCompactPostStroke(stroke, { snapped: false, enablePostCompaction: true }), true);
    assert.equal(shouldCompactPostStroke(stroke, { snapped: false, enablePostCompaction: false }), false);
    assert.equal(shouldCompactPostStroke(stroke, { snapped: true, enablePostCompaction: true }), false);
    assert.equal(shouldCompactPostStroke({ ...stroke, isShape: true }, { snapped: false, enablePostCompaction: true }), false);
    assert.equal(shouldCompactPostStroke({ points: stroke.points.slice(0, 5) }, { snapped: false, enablePostCompaction: true }), false);
  });

  it('scales collinear tolerance and maxSpan inversely with captureScale during zoom-in', () => {
    const gentleArch = [];
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      gentleArch.push({
        x: 100 + i * 0.8,
        y: 100 + Math.sin(t * Math.PI) * 0.28,
        pressure: 0.5,
        tiltX: 0,
        tiltY: 0
      });
    }
    const compactAt1x = compactStrokePointsPostWrite(gentleArch, { captureScale: 1.0 });
    const compactAt4x = compactStrokePointsPostWrite(gentleArch, { captureScale: 4.0 });
    assert.ok(
      compactAt4x.length > compactAt1x.length,
      `zoom-in captureScale=4.0 retains finer arc points (${compactAt4x.length} vs ${compactAt1x.length})`
    );
  });

  it('scales sub-pixel collinear tolerance gently for thick strokes without sacrificing thin nib precision', () => {
    const subtleWobble = [];
    for (let i = 0; i <= 24; i++) {
      subtleWobble.push({
        x: 20 + i * 2.0,
        y: 40 + (i % 2 === 0 ? 0.11 : -0.11),
        pressure: 0.5,
        tiltX: 0,
        tiltY: 0
      });
    }
    const hairlineOut = compactStrokePointsPostWrite(subtleWobble, { strokeSize: 1.5 });
    const thickOut = compactStrokePointsPostWrite(subtleWobble, { strokeSize: 10 });
    assert.equal(hairlineOut.length, subtleWobble.length, 'thin nib keeps ±0.22px peak-to-peak detail');
    assert.ok(thickOut.length < 10, `thick 10px stroke compacts sub-pixel wobble cleanly (got ${thickOut.length})`);
    assert.equal(thickOut[0], subtleWobble[0]);
    assert.equal(thickOut[thickOut.length - 1], subtleWobble[subtleWobble.length - 1]);
  });

  it('preserves barrel rotation (twist) changes and shortest-arc wrap-around on straight strokes', () => {
    // 1. Intermediate twist spike on a perfectly collinear stroke
    const twistSpike = [];
    for (let i = 0; i <= 10; i++) {
      twistSpike.push({
        x: i * 2,
        y: 10,
        pressure: 0.5,
        tiltX: 0,
        tiltY: 0,
        twist: i === 5 ? 60 : 10
      });
    }
    const spikeOut = compactStrokePointsPostWrite(twistSpike);
    assert.ok(spikeOut.some((p) => p.x === 10 && p.twist === 60), 'twist peak must be preserved');

    // 2. Smooth 350° -> 10° wrap-around (20° shortest arc) compacts cleanly
    const wrapSmooth = [];
    for (let i = 0; i <= 10; i++) {
      const ang = (350 + i * 2) % 360;
      wrapSmooth.push({
        x: i * 2,
        y: 20,
        pressure: 0.5,
        tiltX: 0,
        tiltY: 0,
        twist: ang
      });
    }
    const wrapOut = compactStrokePointsPostWrite(wrapSmooth);
    assert.ok(wrapOut.length < wrapSmooth.length, `smooth 350°->10° twist wrap should compact (got ${wrapOut.length})`);
    assert.equal(wrapOut[0], wrapSmooth[0]);
    assert.equal(wrapOut[wrapOut.length - 1], wrapSmooth[wrapSmooth.length - 1]);
  });
});

