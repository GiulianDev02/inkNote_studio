import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  getZoomAwareDedupMinDistPx,
  getHardOverlapDistPx,
  shouldDiscardDedupPoint,
  dedupOrMergeSample
} from './dedup.js';
import { desktopProfile, iosProfile } from '../../platform/profiles/index.js';

describe('filters/dedup: zoom-aware distance across zoom-in/out + hard overlap & centroid merge', () => {
  it('scales dedup distance inversely across zoom so physical screen step remains constant', () => {
    const deskStd = getZoomAwareDedupMinDistPx(desktopProfile, { refreshTier: 'standard', scale: 1.0 });
    const deskPromo = getZoomAwareDedupMinDistPx(desktopProfile, { refreshTier: 'promotion', scale: 1.0 });
    const deskZoom2 = getZoomAwareDedupMinDistPx(desktopProfile, { refreshTier: 'standard', scale: 2.0 });
    const deskZoomOut05 = getZoomAwareDedupMinDistPx(desktopProfile, { refreshTier: 'standard', scale: 0.5 });
    const deskZoomOut025 = getZoomAwareDedupMinDistPx(desktopProfile, { refreshTier: 'standard', scale: 0.25 });

    assert.ok(deskStd >= 0.32 && deskStd <= 1.60, `deskStd=${deskStd}`);
    assert.ok(deskPromo < deskStd, 'promotion 120/240Hz tier lowers dedup threshold');
    assert.ok(Math.abs(deskZoom2 * 2.0 - deskStd) < 1e-6, 'zooming in 2x halves page minDist to preserve screen px');
    assert.ok(Math.abs(deskZoomOut05 * 0.5 - deskStd) < 1e-6, `zoom-out 0.5x doubles page minDist (got ${deskZoomOut05} vs ${deskStd})`);
    assert.ok(Math.abs(deskZoomOut025 * 0.25 - deskStd) < 1e-6, `zoom-out 0.25x scales page minDist 4x (got ${deskZoomOut025} vs ${deskStd})`);

    const iosPromo = getZoomAwareDedupMinDistPx(iosProfile, { refreshTier: 'promotion', scale: 1.0 });
    assert.ok(iosPromo >= 0.32 && iosPromo <= 1.60);
    assert.equal(getZoomAwareDedupMinDistPx({ input: { dedupCoalescedMinDistPx: 0 } }), 0);
  });

  it('enforces hard overlap floor against pressure jitter and merges micro-clusters into local centroid when mutable', () => {
    const minDist = 0.45;
    const hardMinDist = getHardOverlapDistPx(minDist);
    assert.ok(hardMinDist > 0.25 && hardMinDist < minDist);

    const prev = { x: 120.0, y: 90.0, pressure: 0.42, tiltX: 10, tiltY: 14, _clusterCount: 1, timeStamp: 100 };
    const overlapJitter = { x: 120.06, y: 90.04, pressure: 0.48, tiltX: 14, tiltY: 16, timeStamp: 108 }; // d = 0.072 < hardMinDist, dp = 0.06
    const softDup = { x: 120.36, y: 90.0, pressure: 0.421, tiltX: 10, tiltY: 14, timeStamp: 112 };     // hardMinDist < d < minDist, dp < 0.004
    const softPressureJump = { x: 120.36, y: 90.0, pressure: 0.55, tiltX: 10, tiltY: 14, timeStamp: 112 }; // d > hardMinDist, dp >= 0.004
    const moved = { x: 121.0, y: 90.5, pressure: 0.42, tiltX: 10, tiltY: 14, timeStamp: 116 };

    assert.equal(shouldDiscardDedupPoint(prev, overlapJitter, minDist, 0.004, hardMinDist), true, 'hard overlap must reject pressure jitter');
    assert.equal(shouldDiscardDedupPoint(prev, softDup, minDist, 0.004, hardMinDist), true);
    assert.equal(shouldDiscardDedupPoint(prev, softPressureJump, minDist, 0.004, hardMinDist), false);
    assert.equal(shouldDiscardDedupPoint(prev, moved, minDist, 0.004, hardMinDist), false);
    assert.equal(shouldDiscardDedupPoint(prev, overlapJitter, 0), false);

    // allowMerge: false (committed stroke point) discards without mutating target
    const committedSnapshot = { ...prev };
    assert.equal(dedupOrMergeSample(prev, overlapJitter, minDist, { allowMerge: false, hardMinDist }), true);
    assert.deepEqual(prev, committedSnapshot);

    // allowMerge: true (pending/batch point) merges into local centroid in-place
    assert.equal(dedupOrMergeSample(prev, overlapJitter, minDist, { allowMerge: true, hardMinDist }), true);
    assert.equal(prev._clusterCount, 2);
    assert.ok(Math.abs(prev.x - 120.03) < 1e-6);
    assert.ok(Math.abs(prev.y - 90.02) < 1e-6);
    assert.ok(Math.abs(prev.pressure - 0.45) < 1e-6);
    assert.ok(Math.abs(prev.tiltX - 12) < 1e-6);
    assert.equal(dedupOrMergeSample(prev, moved, minDist, { allowMerge: true, hardMinDist }), false);

    // Default maxPressureDelta=Infinity drops sub-threshold spatial jitter even with >0.004 pressure delta
    const jitterTarget = { x: 200.0, y: 120.0, pressure: 0.42, tiltX: 10, tiltY: 14, timeStamp: 200 };
    const jitterPressureSample = { x: 200.36, y: 120.0, pressure: 0.65, tiltX: 10, tiltY: 14, timeStamp: 204 };
    assert.equal(shouldDiscardDedupPoint(jitterTarget, jitterPressureSample, 0.45), true);
  });
});
