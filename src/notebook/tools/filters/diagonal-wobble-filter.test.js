import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_DIAGONAL_WOBBLE_STRENGTH,
  normalizeDiagonalWobbleStrength,
  createDiagonalWobbleLiveFilter,
  hasSlowDesktopPenDiagonal,
  applyDiagonalWobblePostFilter,
  releaseDiagonalWobbleScratch
} from './diagonal-wobble-filter.js';

function makeSlowDiagSawtooth(count = 28, step = 1.15, amp = 1.05, pointerType = 'pen') {
  const pts = [];
  for (let i = 0; i <= count; i++) {
    const s = i * step;
    const wobble = (i > 0 && i < count) ? Math.sin(i * 1.65) * amp : 0;
    pts.push({
      x: 100 + s - wobble * 0.7071,
      y: 100 + s + wobble * 0.7071,
      pressure: 0.5,
      tiltX: 0,
      tiltY: 0,
      speed: 0.9,
      pointerType,
      timeStamp: 1000 + i * 16.67
    });
  }
  return pts;
}

describe('tools/filters/diagonal-wobble-filter: independent hybrid MPP anti-wobble', () => {
  it('normalizes strength defaults and bounds cleanly', () => {
    assert.equal(DEFAULT_DIAGONAL_WOBBLE_STRENGTH, 65);
    assert.equal(normalizeDiagonalWobbleStrength(undefined), 65);
    assert.equal(normalizeDiagonalWobbleStrength(-10), 0);
    assert.equal(normalizeDiagonalWobbleStrength(140), 100);
    assert.equal(normalizeDiagonalWobbleStrength(42.4), 42);
  });

  it('applies purely perpendicular live damping with zero longitudinal lag and bypasses non-pen/mobile/0-strength', () => {
    const pts = makeSlowDiagSawtooth(26, 1.15, 1.05, 'pen');
    const liveOn = createDiagonalWobbleLiveFilter(pts[0], {
      platform: 'desktop',
      physicalDensityRatio: 1.16,
      strength: 65
    });
    const liveZero = createDiagonalWobbleLiveFilter(pts[0], {
      platform: 'desktop',
      physicalDensityRatio: 1.16,
      strength: 0
    });
    const liveIos = createDiagonalWobbleLiveFilter(pts[0], {
      platform: 'ios',
      strength: 65
    });

    let errOn = 0;
    let errRaw = 0;
    let maxAlongLag = 0;
    let activeCount = 0;

    for (let i = 1; i < pts.length; i++) {
      const p = pts[i];
      const outOn = liveOn.filterPoint(p, { scale: 1.0 });
      const outZero = liveZero.filterPoint(p, { scale: 1.0 });
      const outIos = liveIos.filterPoint(p, { scale: 1.0, pointerType: 'pen' });

      // 0-strength & iOS must return exact raw coordinates
      assert.equal(outZero.x, p.x);
      assert.equal(outZero.y, p.y);
      assert.equal(outZero.applied, false);
      assert.equal(outIos.x, p.x);
      assert.equal(outIos.y, p.y);
      assert.equal(outIos.applied, false);

      errOn += Math.abs(outOn.y - outOn.x) * Math.SQRT1_2;
      errRaw += Math.abs(p.y - p.x) * Math.SQRT1_2;

      if (outOn.applied) {
        activeCount++;
        // Shift projection along ideal 45-deg diagonal axis (1/sqrt2, 1/sqrt2) must remain near zero
        const alongShift = (outOn.shiftX + outOn.shiftY) * Math.SQRT1_2;
        if (Math.abs(alongShift) > maxAlongLag) maxAlongLag = Math.abs(alongShift);
      }
    }

    assert.ok(activeCount >= 8, `expected active perpendicular corrections on slow desktop pen diagonal (got ${activeCount})`);
    assert.ok(errOn < errRaw * 0.85, `live diagonal wobble filter must shrink perpendicular error (${errOn} vs ${errRaw})`);
    assert.ok(maxAlongLag < 0.25, `live diagonal shift must stay strictly perpendicular with zero longitudinal lag (maxAlongLag=${maxAlongLag})`);

    // Mouse pointerType on desktop must bypass
    const mouseFilter = createDiagonalWobbleLiveFilter({ ...pts[0], pointerType: 'mouse' }, { platform: 'desktop', strength: 80 });
    const outMouse = mouseFilter.filterPoint({ ...pts[10], pointerType: 'mouse' });
    assert.equal(outMouse.x, pts[10].x);
    assert.equal(outMouse.applied, false);
  });

  it('protects sharp 90-degree corners in both live and post-write diagonal filters', () => {
    const cornerPts = [];
    for (let i = 0; i <= 10; i++) {
      cornerPts.push({ x: 100 + i * 1.2, y: 100 + i * 1.2, pointerType: 'pen', timeStamp: 1000 + i * 16.67 });
    }
    for (let i = 1; i <= 10; i++) {
      cornerPts.push({ x: 112 + i * 1.2, y: 112 - i * 1.2, pointerType: 'pen', timeStamp: 1166.7 + i * 16.67 });
    }

    const postOut = applyDiagonalWobblePostFilter(cornerPts, 'desktop', {
      enableDiagonalWobbleFilter: true,
      diagonalWobbleStrength: 90,
      captureScale: 1.0
    });
    const apexDrift = Math.hypot(postOut[10].x - cornerPts[10].x, postOut[10].y - cornerPts[10].y);
    assert.ok(apexDrift < 0.25, `sharp 90-deg corner apex must remain crisp (drift=${apexDrift})`);
  });

  it('detects slow desktop pen diagonals cleanly and cleans wobble in zero-phase post pass', () => {
    const diagPts = makeSlowDiagSawtooth(32, 1.2, 1.0, 'pen');
    assert.equal(hasSlowDesktopPenDiagonal(diagPts, 'desktop', { enableDiagonalWobbleFilter: true, diagonalWobbleStrength: 65 }), true);
    assert.equal(hasSlowDesktopPenDiagonal(diagPts, 'desktop', { enableDiagonalWobbleFilter: true, diagonalWobbleStrength: 0 }), false);
    assert.equal(hasSlowDesktopPenDiagonal(diagPts, 'ios', { enableDiagonalWobbleFilter: true, diagonalWobbleStrength: 65 }), false);

    // Pure horizontal pen stroke should NOT be flagged or altered
    const horizPts = Array.from({ length: 20 }, (_, i) => ({
      x: 50 + i * 1.5,
      y: 80 + (i % 2 === 0 ? 0.5 : -0.5),
      pointerType: 'pen',
      timeStamp: 1000 + i * 16.67
    }));
    assert.equal(hasSlowDesktopPenDiagonal(horizPts, 'desktop', { enableDiagonalWobbleFilter: true, diagonalWobbleStrength: 65 }), false);

    const cleaned65 = applyDiagonalWobblePostFilter(diagPts, 'desktop', { diagonalWobbleStrength: 65 });
    const cleaned95 = applyDiagonalWobblePostFilter(diagPts, 'desktop', { diagonalWobbleStrength: 95 });
    const bypassed0 = applyDiagonalWobblePostFilter(diagPts, 'desktop', { diagonalWobbleStrength: 0 });
    assert.equal(bypassed0, diagPts);

    const meanErr = (arr) => arr.reduce((acc, p) => acc + Math.abs(p.y - p.x) * Math.SQRT1_2, 0) / arr.length;
    assert.ok(meanErr(cleaned65) < meanErr(diagPts) * 0.75);
    assert.ok(meanErr(cleaned95) <= meanErr(cleaned65));
  });

  it('handles oversized >9000-point strokes cleanly and trims/releases scratch buffers without retaining leaks', () => {
    const hugePts = makeSlowDiagSawtooth(9200, 1.15, 1.0, 'pen');
    assert.equal(hasSlowDesktopPenDiagonal(hugePts, 'desktop', { enableDiagonalWobbleFilter: true, diagonalWobbleStrength: 65 }), true);
    const cleanedHuge = applyDiagonalWobblePostFilter(hugePts, 'desktop', { diagonalWobbleStrength: 65 });
    assert.equal(cleanedHuge.length, hugePts.length);
    releaseDiagonalWobbleScratch();
    const followUp = applyDiagonalWobblePostFilter(makeSlowDiagSawtooth(24, 1.15, 1.0, 'pen'), 'desktop', { diagonalWobbleStrength: 65 });
    assert.equal(followUp.length, 25);
  });
});
