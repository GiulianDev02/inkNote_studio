import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  resolvePreprocessDedupThreshold,
  resolvePreprocessReboundThreshold,
  preprocessInputBatch,
  applyLandingHookFix,
  copyRawAnchorPoint
} from './preprocess.js';
import { desktopProfile } from '../../platform/profiles/desktop.js';
import { iosProfile } from '../../platform/profiles/ios.js';
import { androidProfile } from '../../platform/profiles/android.js';

describe('tools/filters/preprocess: Stage 2 dedup, zoom decoupling, centroid merge & landing fix', () => {
  it('keeps dedup threshold screen-uniform across zoom by default (decoupleZoom=true) while supporting sheet-locked mode', () => {
    const baseAt1 = resolvePreprocessDedupThreshold(desktopProfile, null, { scale: 1.0, decoupleZoom: true, enableDedup: true });
    const uniformZoomIn = resolvePreprocessDedupThreshold(desktopProfile, null, { scale: 3.0, decoupleZoom: true, enableDedup: true });
    const uniformZoomOut = resolvePreprocessDedupThreshold(desktopProfile, null, { scale: 0.4, decoupleZoom: true, enableDedup: true });

    assert.ok(uniformZoomIn < baseAt1, 'screen-uniform zoom-in scales document dedup threshold down as 1/scale');
    assert.ok(uniformZoomOut > baseAt1, 'screen-uniform zoom-out scales document dedup threshold up as 1/scale');
    assert.ok(Math.abs(uniformZoomIn * 3.0 - baseAt1) < 0.005, 'screen-space dedup at 3x matches 1x');
    assert.ok(Math.abs(uniformZoomOut * 0.4 - baseAt1) < 0.005, 'screen-space dedup at 0.4x matches 1x');

    const sheetLockedAt1 = resolvePreprocessDedupThreshold(desktopProfile, null, { scale: 1.0, decoupleZoom: false, enableDedup: true });
    const sheetLockedZoomIn = resolvePreprocessDedupThreshold(desktopProfile, null, { scale: 3.0, decoupleZoom: false, enableDedup: true });
    const sheetLockedZoomOut = resolvePreprocessDedupThreshold(desktopProfile, null, { scale: 0.4, decoupleZoom: false, enableDedup: true });
    assert.equal(sheetLockedZoomIn, sheetLockedAt1, 'sheet-locked mode keeps doc dedup threshold constant across zoom-in');
    assert.equal(sheetLockedZoomOut, sheetLockedAt1, 'sheet-locked mode keeps doc dedup threshold constant across zoom-out');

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

  it('applies landing hook fix with zoom-scaled physical radius when enableLandingFix is true', () => {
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

    // Same 1.2 screen px lateral hook at 400% zoom = 0.3 doc px -> should fix identically at 400% screen scale
    const zoom4xHookPts = [
      { x: 100, y: 100, pressure: 0.2 },
      { x: 100.3, y: 100, pressure: 0.45 },
      { x: 100.2, y: 102, pressure: 0.5 }
    ];
    assert.equal(applyLandingHookFix(zoom4xHookPts, iosProfile, 0.30, { enableLandingFix: true, scale: 4.0, decoupleZoom: true }), true);
    assert.notEqual(zoom4xHookPts[0].x, 100);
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

  it('does not pull committed batch anchor backward via centroid merge on sub-threshold micro-reversals', () => {
    const anchor = { x: 100, y: 100, pressure: 0.5, tiltX: 0, tiltY: 0, timeStamp: 100 };
    const forwardPt = { x: 104, y: 100, pressure: 0.5, tiltX: 0, tiltY: 0, timeStamp: 104 };
    const microBacktrack = { x: 103.3, y: 100.1, pressure: 0.5, tiltX: 0, tiltY: 0, timeStamp: 108 };
    const nextForward = { x: 108, y: 100, pressure: 0.5, tiltX: 0, tiltY: 0, timeStamp: 112 };

    const out = preprocessInputBatch(
      [{ ...forwardPt }, { ...microBacktrack }, { ...nextForward }],
      {
        lastRawAnchor: anchor,
        minDist: 1.15,
        enableDedup: true,
        enableCentroidMerge: true
      }
    );

    assert.equal(out.length, 2, 'sub-threshold backtrack must be dropped instead of pulling forward point backwards');
    assert.equal(out[0].x, 104, 'forward point must not shift backward toward microBacktrack');
    assert.equal(out[1].x, 108);
  });

  it('resolves rebound hysteresis from high-Hz capabilities across platforms while keeping 60Hz desktop at 0 and preserving V corners', () => {
    const iosNullRebound = resolvePreprocessReboundThreshold(iosProfile, null, { scale: 1.0, decoupleZoom: true, enableDedup: true });
    assert.equal(iosNullRebound, 0);
    const iosRebound = resolvePreprocessReboundThreshold(iosProfile, { refreshTier: 'promotion', pointerMedianDtMs: 4.17 }, { scale: 1.0, decoupleZoom: true, enableDedup: true });
    assert.ok(iosRebound > 1.5);
    assert.equal(resolvePreprocessReboundThreshold(iosProfile, { refreshTier: 'promotion' }, { scale: 1.0, enableDedup: false }), 0);
    assert.equal(resolvePreprocessReboundThreshold(desktopProfile, null, { scale: 1.0, enableDedup: true }), 0);
    assert.equal(resolvePreprocessReboundThreshold(desktopProfile, { refreshTier: 'standard', pointerMedianDtMs: 16.67 }, { scale: 1.0, enableDedup: true }), 0);
    assert.equal(resolvePreprocessReboundThreshold(desktopProfile, { refreshTier: 'standard', pointerMedianDtMs: 4.17 }, { scale: 1.0, enableDedup: true }), 0, 'confirmed 60Hz desktop must not enable rebound hysteresis on coalesced bursts');

    // High-Hz digitizers (120/240/360Hz S Pen on Android or Windows ProMotion/Slim Pen 2) activate rebound hysteresis automatically
    const promoDesktopRebound = resolvePreprocessReboundThreshold(desktopProfile, { refreshTier: 'promotion' }, { scale: 1.0, enableDedup: true });
    const highHzAndroidRebound = resolvePreprocessReboundThreshold(androidProfile, { refreshTier: 'standard', pointerMedianDtMs: 4.17 }, { scale: 1.0, enableDedup: true });
    assert.ok(promoDesktopRebound >= 1.8 && promoDesktopRebound <= 2.4);
    assert.ok(highHzAndroidRebound >= 1.8 && highHzAndroidRebound <= 2.4);

    // 240Hz micro-spike back-and-forth along forward pen stroke must be popped cleanly
    const spikeBatch = [
      { x: 100, y: 100, pressure: 0.45, tiltX: 0, tiltY: 0, timeStamp: 100 },
      { x: 101.6, y: 100, pressure: 0.46, tiltX: 0, tiltY: 0, timeStamp: 104 },
      { x: 100.3, y: 100.2, pressure: 0.48, tiltX: 0, tiltY: 0, timeStamp: 108 },
      { x: 102.5, y: 100.1, pressure: 0.50, tiltX: 0, tiltY: 0, timeStamp: 112 },
      { x: 104.5, y: 100.1, pressure: 0.51, tiltX: 0, tiltY: 0, timeStamp: 116 }
    ];
    const cleanSpike = preprocessInputBatch(spikeBatch, {
      minDist: 0.85,
      reboundDist: iosRebound,
      enableDedup: true,
      enableCentroidMerge: true
    });
    assert.equal(cleanSpike.length, 4);
    assert.ok(cleanSpike.every((p) => p.x !== 100.3));

    // Genuine larger V corner (>= reboundDist) must remain intact
    const realCornerBatch = [
      { x: 100, y: 100, pressure: 0.5, timeStamp: 100 },
      { x: 108, y: 120, pressure: 0.5, timeStamp: 112 },
      { x: 116, y: 100, pressure: 0.5, timeStamp: 124 }
    ];
    const cornerOut = preprocessInputBatch(realCornerBatch, {
      minDist: 0.85,
      reboundDist: iosRebound,
      enableDedup: true
    });
    assert.equal(cornerOut.length, 3);
  });

  it('suppresses cross-frame 1-pt rebounds and frame-boundary double-spikes on iOS 240Hz without mutating lastRawAnchor', () => {
    const caps = { refreshTier: 'promotion', pointerMedianDtMs: 4.17 };
    const minDist = resolvePreprocessDedupThreshold(iosProfile, caps, { scale: 1.0, decoupleZoom: true, enableDedup: true, physicalDensityRatio: 1.38 });
    const reboundDist = resolvePreprocessReboundThreshold(iosProfile, caps, { scale: 1.0, decoupleZoom: true, enableDedup: true, physicalDensityRatio: 1.38 });

    // Seed cross-frame incoming segment (100,100) -> (103,100) without exposing previous frame in current batch
    const anchor = copyRawAnchorPoint({}, { x: 100, y: 100, pressure: 0.5, timeStamp: 100 });
    copyRawAnchorPoint(anchor, { x: 103.0, y: 100.0, pressure: 0.5, timeStamp: 104.17 });
    const snapX = anchor.x;

    // 1-point batch arriving right after (103,100) reversing ~1.7px toward (100,100) must be dropped cleanly
    const singleReboundOut = preprocessInputBatch(
      [{ x: 101.3, y: 100.1, pressure: 0.52, timeStamp: 108.34 }],
      { lastRawAnchor: anchor, minDist, reboundDist, enableDedup: true, enableCentroidMerge: true }
    );
    assert.equal(singleReboundOut.length, 0, 'cross-frame 240Hz 1-pt backtrack within reboundDist must be dropped');
    assert.equal(anchor.x, snapX, 'cross-frame rebound check must never mutate lastRawAnchor');

    // Frame-boundary double-spike: [target=(101.4, 100.1)] reversals across frame anchor, then next pt resumes forward
    const boundaryBatch = preprocessInputBatch(
      [
        { x: 101.4, y: 100.1, pressure: 0.51, timeStamp: 108.34 },
        { x: 105.2, y: 100.0, pressure: 0.53, timeStamp: 112.51 }
      ],
      { lastRawAnchor: anchor, minDist, reboundDist, enableDedup: true, enableCentroidMerge: true }
    );
    assert.equal(boundaryBatch.length, 1, 'boundary double-spike tooth must be popped when stroke resumes forward');
    assert.equal(boundaryBatch[0].x, 105.2);
    assert.equal(anchor.x, snapX);
  });

  it('pops semi-acute ~115-degree high-Hz tooth reversals along cursive bends while keeping genuine wide corners intact', () => {
    const iosRebound = resolvePreprocessReboundThreshold(iosProfile, { refreshTier: 'promotion', pointerMedianDtMs: 4.17 }, {
      scale: 1.0,
      decoupleZoom: true,
      enableDedup: true,
      physicalDensityRatio: 1.38
    });

    // Forward -> ~115 deg backward/up tooth (~1.1px) -> resumes forward (~2.6px, within 2.0*1.45px default high-Hz rebound window)
    const toothBatch = [
      { x: 100.0, y: 100.0, pressure: 0.5, timeStamp: 100 },
      { x: 103.0, y: 100.0, pressure: 0.5, timeStamp: 104.17 },
      { x: 102.3, y: 101.0, pressure: 0.5, timeStamp: 108.34 },
      { x: 104.9, y: 100.4, pressure: 0.5, timeStamp: 112.51 },
      { x: 108.0, y: 100.6, pressure: 0.5, timeStamp: 116.68 }
    ];
    const clean = preprocessInputBatch(toothBatch, {
      minDist: 0.85,
      reboundDist: iosRebound,
      enableDedup: true,
      enableCentroidMerge: true
    });
    assert.equal(clean.length, 4, 'semi-acute high-Hz tooth spike should be popped');
    assert.equal(clean.some((p) => p.x === 102.3), false);
  });
});

