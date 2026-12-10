import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  resolvePreprocessDedupThreshold,
  preprocessInputBatch,
  applyLandingHookFix,
  copyRawAnchorPoint
} from './preprocess.js';
import { desktopProfile } from '../platform/profiles/desktop.js';
import { iosProfile } from '../platform/profiles/ios.js';

describe('ink-engine/preprocess: Stage 2 dedup, zoom decoupling, centroid merge & landing fix', () => {
  it('decouples dedup threshold from viewport zoom by default while supporting coupled A/B mode', () => {
    const baseAt1 = resolvePreprocessDedupThreshold(desktopProfile, null, { scale: 1.0, decoupleZoom: true, enableDedup: true });
    const decoupledZoomIn = resolvePreprocessDedupThreshold(desktopProfile, null, { scale: 3.0, decoupleZoom: true, enableDedup: true });
    const decoupledZoomOut = resolvePreprocessDedupThreshold(desktopProfile, null, { scale: 0.4, decoupleZoom: true, enableDedup: true });

    assert.equal(decoupledZoomIn, baseAt1, 'zoom-in must not shrink page dedup threshold when decoupleZoom=true');
    assert.equal(decoupledZoomOut, baseAt1, 'zoom-out must not lose page resolution when decoupleZoom=true');

    const coupledZoomIn = resolvePreprocessDedupThreshold(desktopProfile, null, { scale: 3.0, decoupleZoom: false, enableDedup: true });
    const coupledZoomOut = resolvePreprocessDedupThreshold(desktopProfile, null, { scale: 0.4, decoupleZoom: false, enableDedup: true });
    assert.ok(coupledZoomIn < baseAt1);
    assert.ok(coupledZoomOut > baseAt1);

    assert.equal(resolvePreprocessDedupThreshold(desktopProfile, null, { scale: 1.0, enableDedup: false }), 0);
  });

  it('bypasses dedup when disabled, and respects enableCentroidMerge flag when enabled', () => {
    const batch = [
      { x: 10.0, y: 10.0, pressure: 0.4, tiltX: 0, tiltY: 0, timeStamp: 100 },
      { x: 10.15, y: 10.10, pressure: 0.4, tiltX: 0, tiltY: 0, timeStamp: 104 },
      { x: 14.0, y: 10.0, pressure: 0.5, tiltX: 2, tiltY: 0, timeStamp: 112 }
    ];

    const rawOut = preprocessInputBatch(batch.map((p) => ({ ...p })), {
      minDist: 0.65,
      enableDedup: false
    });
    assert.equal(rawOut.length, 3, 'enableDedup=false passes all samples untouched');

    const mergeOut = preprocessInputBatch(batch.map((p) => ({ ...p })), {
      minDist: 0.65,
      enableDedup: true,
      enableCentroidMerge: true
    });
    assert.equal(mergeOut.length, 2);
    assert.ok(mergeOut[0].x > 10.0 && mergeOut[0].x < 10.15, 'centroid merge averages clustered coordinates');

    const noMergeOut = preprocessInputBatch(batch.map((p) => ({ ...p })), {
      minDist: 0.65,
      enableDedup: true,
      enableCentroidMerge: false
    });
    assert.equal(noMergeOut.length, 2);
    assert.equal(noMergeOut[0].x, 10.0, 'without centroid merge, first sample coordinates stay intact');
  });

  it('never mutates lastRawAnchor across frames and allows initial real-pressure recovery', () => {
    const anchor = copyRawAnchorPoint({}, { x: 50, y: 50, pressure: 0.25, _pressureFallback: true, timeStamp: 100 });
    const recovery = preprocessInputBatch([
      { x: 50.05, y: 50.02, pressure: 0.52, _pressureFallback: false, timeStamp: 108 }
    ], {
      lastRawAnchor: anchor,
      pendingInitialPressure: true,
      minDist: 0.85,
      enableDedup: true,
      enableCentroidMerge: true
    });
    assert.equal(recovery.length, 1, 'initial real pressure sample bypasses anchor dedup to update p0');
    assert.equal(anchor.x, 50, 'anchor must remain immutable');
  });

  it('applies landing hook fix only when enableLandingFix is true and stabilization >= 0.5%', () => {
    const makeHookPts = () => [
      { x: 100, y: 100, pressure: 0.2 },
      { x: 101.2, y: 100, pressure: 0.45 },
      { x: 100.8, y: 108, pressure: 0.5 }
    ];

    const disabledPts = makeHookPts();
    assert.equal(applyLandingHookFix(disabledPts, iosProfile, 0.30, { enableLandingFix: false }), false);
    assert.equal(disabledPts[0].x, 100);

    const zeroStabPts = makeHookPts();
    assert.equal(applyLandingHookFix(zeroStabPts, iosProfile, 0, { enableLandingFix: true }), false);

    const activePts = makeHookPts();
    assert.equal(applyLandingHookFix(activePts, iosProfile, 0.30, { enableLandingFix: true }), true);
    assert.notEqual(activePts[0].x, 100);
    assert.equal(activePts[0].pressure, 0.45);
  });

  it('scales dedup distance proportionally with physicalDensityRatio so sample spacing matches physical mm', () => {
    const deskBase = resolvePreprocessDedupThreshold(desktopProfile, null, {
      scale: 1.0,
      decoupleZoom: true,
      enableDedup: true,
      physicalDensityRatio: 1.0
    });
    const surfaceCompact = resolvePreprocessDedupThreshold(desktopProfile, null, {
      scale: 1.0,
      decoupleZoom: true,
      enableDedup: true,
      physicalDensityRatio: 1.16
    });
    const largeDesktop = resolvePreprocessDedupThreshold(desktopProfile, null, {
      scale: 1.0,
      decoupleZoom: true,
      enableDedup: true,
      physicalDensityRatio: 0.94
    });

    assert.ok(surfaceCompact > deskBase, 'higher CSS PPI compact Surface increases CSS px dedup to preserve physical mm step');
    assert.ok(largeDesktop < deskBase, 'lower CSS PPI desktop monitor decreases CSS px dedup to preserve physical mm step');
  });
});
