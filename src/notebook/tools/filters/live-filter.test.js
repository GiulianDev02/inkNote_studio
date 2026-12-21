import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createLiveFilter } from './live-filter.js';
import {
  shouldOffloadPostSmoothing,
  shouldRunSyncFastCommit,
  bakePostSmoothedPoints
} from './post-filter.js';
import { normalizeInkPipelineConfig } from './pipeline-config.js';
import { screenPointToPage, pagePointToScreen } from '../pointer-utils.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from '../../render/canvas-helpers.js';

describe('tools/filters: Stage 3 pure live filter (zero lookahead) & Stage 4 post-filter gate', () => {
  it('commits every accepted point immediately with zero lookahead and zero decimation', () => {
    const p0 = { x: 20, y: 20, pressure: 0.45, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 };

    // 0% stabilization with base jitter filter off: pure 1:1 immediate commit
    const rawBypassCfg = normalizeInkPipelineConfig({ enableBaseMicroJitterFilter: false });
    const bypassPts = [{ ...p0 }];
    const bypassFilter = createLiveFilter({ initialPoint: p0, platform: 'desktop', committedPoints: bypassPts });
    for (let i = 1; i <= 10; i++) {
      const c = bypassFilter.ingestSample(
        { x: 20 + i * 4, y: 20 + i * 2, pressure: 0.45, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 + i * 8.33 },
        { stabilization: 0, scale: 1.0, pipelineConfig: rawBypassCfg }
      );
      assert.ok(c && !Array.isArray(c));
      assert.equal(c.x, 20 + i * 4);
      assert.equal(c.y, 20 + i * 2);
      bypassPts.push(c);
    }
    assert.equal(bypassPts.length, 11);
    assert.equal(bypassFilter.getStats().committedCount, 11);

    // 30% stabilized straight stroke: NO lookahead delay and NO collinear deletion in Stage 3
    const committedPts = [{ ...p0 }];
    const filter30 = createLiveFilter({
      initialPoint: p0,
      platform: 'desktop',
      committedPoints: committedPts
    });
    for (let i = 1; i <= 25; i++) {
      const c = filter30.ingestSample(
        { x: 20 + i * 3, y: 20 + i * 1.5, pressure: 0.45, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 + i * 8.33 },
        { stabilization: 0.30, scale: 1.0 }
      );
      assert.ok(c, `sample ${i} above deadzone must commit immediately without 1-point lookahead`);
      committedPts.push(c);
    }
    assert.equal(committedPts.length, 26);
    assert.equal(filter30.getStats().committedCount, 26);
  });

  it('independently toggles pressureSmoothing, enableTiltSmoothing, enableBaseMicroJitterFilter, and decoupleZoom', () => {
    const p0 = { x: 100, y: 100, pressure: 0.2, tiltX: 10, tiltY: 0, pointerType: 'pen', timeStamp: 1000 };

    // 0% spatial stabilization + base jitter off leaves XY 1:1 while keeping pressure smoothing active
    const spatialOffFilter = createLiveFilter({ initialPoint: p0, platform: 'desktop' });
    const cfgNoBaseNoTilt = normalizeInkPipelineConfig({
      enableBaseMicroJitterFilter: false,
      enableTiltSmoothing: false
    });
    const out1 = spatialOffFilter.ingestSample(
      { x: 112, y: 104, pressure: 0.85, tiltX: 35, tiltY: 12, pointerType: 'pen', timeStamp: 1016 },
      { stabilization: 0, pressureSmoothing: 0.80, scale: 1.0, pipelineConfig: cfgNoBaseNoTilt }
    );
    assert.equal(out1.x, 112, '0% stabilization must leave X 1:1');
    assert.equal(out1.y, 104, '0% stabilization must leave Y 1:1');
    assert.ok(out1.pressure < 0.85 && out1.pressure > 0.2, 'enabled pressure smoothing still damps pressure jump');
    assert.equal(out1.tiltX, 35, 'disabled tilt smoothing must pass raw tiltX 1:1');
    assert.equal(out1.tiltY, 12, 'disabled tilt smoothing must pass raw tiltY 1:1');

    // 0% pressureSmoothing passes pressure 1:1 while tilt smoothing stays enabled
    const pressureOffFilter = createLiveFilter({ initialPoint: p0, platform: 'desktop' });
    const cfgTiltOn = normalizeInkPipelineConfig({
      enableTiltSmoothing: true
    });
    const out2 = pressureOffFilter.ingestSample(
      { x: 120, y: 105, pressure: 0.85, tiltX: 40, tiltY: 0, pointerType: 'pen', timeStamp: 1016 },
      { stabilization: 0.40, pressureSmoothing: 0, scale: 1.0, pipelineConfig: cfgTiltOn }
    );
    assert.equal(out2.pressure, 0.85, '0% pressureSmoothing must pass raw pressure 1:1');
    assert.ok(out2.tiltX < 40 && out2.tiltX > 10, 'enabled tilt smoothing EMA must smooth tilt jump');

    // decoupleZoom=true (Screen-Uniform) produces virtually identical physical screen error at 0.5x, 1.2x, and 4.0x
    const measureJitterAtZoom = (scale, enableBase = false) => {
      const f = createLiveFilter({ initialPoint: p0, platform: 'desktop' });
      let err = 0;
      let count = 0;
      for (let i = 1; i <= 16; i++) {
        const sample = {
          x: 100 + i * (4.5 / scale),
          y: 100 + (i % 2 === 0 ? 1.5 / scale : -1.5 / scale),
          pressure: 0.5,
          tiltX: 0,
          tiltY: 0,
          pointerType: 'pen',
          timeStamp: 1000 + i * 16.67
        };
        const out = f.ingestSample(sample, {
          stabilization: 0.65,
          scale,
          pipelineConfig: normalizeInkPipelineConfig({ decoupleZoom: true, enableBaseMicroJitterFilter: enableBase })
        });
        if (out) {
          err += Math.abs(out.y - 100) * scale;
          count++;
        }
      }
      return err / Math.max(1, count);
    };
    const errZoomOut = measureJitterAtZoom(0.5, true);
    const errZoom12 = measureJitterAtZoom(1.2, true);
    const errZoom40 = measureJitterAtZoom(4.0, true);
    assert.ok(Math.abs(errZoomOut - errZoom12) < 0.05, `0.5x vs 1.2x physical screen error matches (${errZoomOut} vs ${errZoom12})`);
    assert.ok(Math.abs(errZoom12 - errZoom40) < 0.05, `1.2x vs 4.0x physical screen error matches (${errZoom12} vs ${errZoom40})`);

    // Stage 2.5 base filter reduces micro-jitter even at 0% spatial stabilization
    const fBaseOn = createLiveFilter({ initialPoint: p0, platform: 'desktop' });
    const fBaseOff = createLiveFilter({ initialPoint: p0, platform: 'desktop' });
    let jitterBaseOn = 0;
    let jitterBaseOff = 0;
    for (let i = 1; i <= 14; i++) {
      const s = {
        x: 100 + i * (2.2 / 1.2),
        y: 100 + (i % 2 === 0 ? 0.5 / 1.2 : -0.5 / 1.2),
        pressure: 0.5,
        tiltX: 0,
        tiltY: 0,
        pointerType: 'pen',
        timeStamp: 1000 + i * 8.33
      };
      const a = fBaseOn.ingestSample(s, {
        stabilization: 0,
        scale: 1.2,
        pipelineConfig: normalizeInkPipelineConfig({ enableBaseMicroJitterFilter: true })
      });
      const b = fBaseOff.ingestSample(s, {
        stabilization: 0,
        scale: 1.2,
        pipelineConfig: normalizeInkPipelineConfig({ enableBaseMicroJitterFilter: false })
      });
      jitterBaseOn += Math.abs(a.y - 100) * 1.2;
      jitterBaseOff += Math.abs(b.y - 100) * 1.2;
    }
    assert.ok(jitterBaseOn < jitterBaseOff * 0.85, `Stage 2.5 base jitter filter damps raw tremor (${jitterBaseOn} vs ${jitterBaseOff})`);
  });

  it('supports seedInitialPressure and lazyString flushPending directly via createLiveFilter', () => {
    const p0 = { x: 10, y: 10, pressure: 0.1, _pressureFallback: true, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 };
    const pipe = createLiveFilter({ initialPoint: p0, platform: 'desktop' });
    pipe.seedInitialPressure(0.42);

    const fbPt = pipe.ingestSample(
      { x: 22, y: 14, pressure: 0.05, _pressureFallback: true, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1008 },
      { stabilization: 0.30, pressureSmoothing: 0 }
    );
    assert.equal(fbPt.pressure, 0.42, 'fallback point uses seeded pressure even when smoothing is bypassed');

    let count = pipe.getStats().committedCount;
    for (let i = 2; i <= 12; i++) {
      const c = pipe.ingestSample(
        { x: 10 + i * 12, y: 10 + i * 4, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 + i * 8 },
        { stabilization: 0.50, lazyString: true, scale: 1.0 }
      );
      if (c) count++;
    }
    const flushed = pipe.flushPending({ lazyString: true, stabilization: 0.50, scale: 1.0 });
    count += flushed.length;
    assert.equal(pipe.getStats().committedCount, count);
    assert.ok(count >= 4);
  });

  it('evaluates Stage 4 shouldOffloadPostSmoothing gate accurately', () => {
    const stroke = {
      tool: 'pen',
      style: 'solid',
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 20, y: 0 },
        { x: 30, y: 0 }
      ]
    };

    assert.equal(shouldOffloadPostSmoothing(stroke, { snapped: false, smoothness: 0.35, isWorkerAvailable: true, enablePostSmoothing: true }), true);
    // Disabling legacy rendering optimization (enablePostSmoothing: false) must NOT block Stage 4 baking on new strokes
    assert.equal(shouldOffloadPostSmoothing(stroke, { snapped: false, smoothness: 0.35, isWorkerAvailable: true, enablePostSmoothing: false }), true);
    assert.equal(shouldOffloadPostSmoothing(stroke, { snapped: false, smoothness: 0, isWorkerAvailable: true, enablePostSmoothing: true }), false);
    assert.equal(shouldOffloadPostSmoothing(stroke, { snapped: true, smoothness: 0.50, isWorkerAvailable: true, enablePostSmoothing: true }), false);
    assert.equal(shouldOffloadPostSmoothing({ ...stroke, tool: 'highlighter' }, { snapped: false, smoothness: 0.50, isWorkerAvailable: true, enablePostSmoothing: true }), false);
    assert.equal(shouldOffloadPostSmoothing({ ...stroke, style: 'dashed' }, { snapped: false, smoothness: 0.50, isWorkerAvailable: true, enablePostSmoothing: true }), false);
    assert.equal(shouldOffloadPostSmoothing(stroke, { snapped: false, smoothness: 0.50, isWorkerAvailable: false, enablePostSmoothing: true }), false);

    // Zoom-out captureScale < 0.90 triggers Stage 4 fairing only when enableZoomOutPostSmoothing is true
    assert.equal(shouldOffloadPostSmoothing({ ...stroke, captureScale: 0.45 }, { snapped: false, smoothness: 0, isWorkerAvailable: true, enableZoomOutPostSmoothing: true }), true);
    assert.equal(shouldOffloadPostSmoothing({ ...stroke, captureScale: 0.45 }, { snapped: false, smoothness: 0, isWorkerAvailable: true, enableZoomOutPostSmoothing: false }), false);
    assert.equal(shouldOffloadPostSmoothing({ ...stroke, captureScale: 0.45, isShape: true }, { snapped: false, smoothness: 0, isWorkerAvailable: true, enableZoomOutPostSmoothing: true }), false);

    // Slow diagonal desktop pen triggers Stage 4 zero-slider diagonal pass when enabled and strength > 0
    const diagPenStroke = {
      tool: 'pen',
      style: 'solid',
      points: [0, 1, 2, 3, 4, 5, 6].map((i) => ({
        x: 50 + i * 1.1,
        y: 50 + i * 1.1 + (i % 2 === 0 ? 0.5 : -0.5),
        pointerType: 'pen',
        timeStamp: 1000 + i * 16.67
      }))
    };
    assert.equal(shouldOffloadPostSmoothing(diagPenStroke, { snapped: false, smoothness: 0, isWorkerAvailable: true, enableDiagonalWobbleFilter: true, diagonalWobbleStrength: 65, platformFamily: 'desktop' }), true);
    assert.equal(shouldOffloadPostSmoothing(diagPenStroke, { snapped: false, smoothness: 0, isWorkerAvailable: true, enableDiagonalWobbleFilter: true, diagonalWobbleStrength: 0, platformFamily: 'desktop' }), false);
    assert.equal(shouldOffloadPostSmoothing(diagPenStroke, { snapped: false, smoothness: 0, isWorkerAvailable: true, enableDiagonalWobbleFilter: false, diagonalWobbleStrength: 65, platformFamily: 'desktop' }), false);
    assert.equal(shouldOffloadPostSmoothing({ ...stroke, postBaked: true }, { snapped: false, smoothness: 0.75, isWorkerAvailable: true }), false);
    assert.equal(shouldOffloadPostSmoothing({ ...diagPenStroke, postBaked: true }, { snapped: false, smoothness: 0, isWorkerAvailable: true, enableDiagonalWobbleFilter: true, platformFamily: 'desktop' }), false);

    assert.equal(shouldRunSyncFastCommit({ pointCount: 45, candidateCount: 12, candidatePointCount: 420 }), true);
    assert.equal(shouldRunSyncFastCommit({ pointCount: 120, candidateCount: 32, candidatePointCount: 1200 }), true);
    assert.equal(shouldRunSyncFastCommit({ pointCount: 121, candidateCount: 0, candidatePointCount: 0 }), false);
    assert.equal(shouldRunSyncFastCommit({ pointCount: 40, candidateCount: 33, candidatePointCount: 300 }), false);
    assert.equal(shouldRunSyncFastCommit({ pointCount: 40, candidateCount: 10, candidatePointCount: 1201 }), false);
  });

  it('bakes Stage 4 smoothed points permanently into stroke.points with collinear post-compaction and marks postBaked=true', () => {
    const rawPts = [];
    const denseCollinearSmoothed = [];
    for (let i = 0; i <= 10; i++) {
      rawPts.push({ x: 10 + i * 10, y: 50, pressure: 0.5, tiltX: 0, tiltY: 0, speed: 1, pointerType: 'pen', timeStamp: 1000 + i * 10 });
    }
    for (let i = 0; i <= 40; i++) {
      denseCollinearSmoothed.push({ x: 10 + i * 2.5, y: 50, pressure: 0.5, tiltX: 0, tiltY: 0, speed: 1, pointerType: 'pen', timeStamp: 1000 + i * 2.5 });
    }
    const stroke = {
      tool: 'pen',
      style: 'solid',
      smoothing: 0.5,
      captureScale: 1.0,
      points: rawPts
    };
    const res = bakePostSmoothedPoints(stroke, denseCollinearSmoothed, { enablePostCompaction: true });
    assert.equal(res.changed, true);
    assert.equal(stroke.postBaked, true);
    assert.equal(stroke.points, res.points);
    assert.ok(stroke.points.length < denseCollinearSmoothed.length, 'collinear resampled points should be compacted after baking');
    assert.equal(stroke.points[0].x, 10);
    assert.equal(stroke.points[stroke.points.length - 1].x, 110);
    assert.equal(shouldOffloadPostSmoothing(stroke, { snapped: false, smoothness: 0.5, isWorkerAvailable: true, enablePostSmoothing: true }), false);
  });

  it('forwards enableDiagonalWobbleFilter and diagonalWobbleStrength cleanly in Stage 3 createLiveFilter independent of stabilization', () => {
    const p0 = { x: 100, y: 100, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 };
    const fOn = createLiveFilter({ initialPoint: p0, platform: 'desktop', physicalDensityRatio: 1.16 });
    const fOff = createLiveFilter({ initialPoint: p0, platform: 'desktop', physicalDensityRatio: 1.16 });
    const cfgOn = normalizeInkPipelineConfig({ enableDiagonalWobbleFilter: true, enableBaseMicroJitterFilter: false });
    const cfgOff = normalizeInkPipelineConfig({ enableDiagonalWobbleFilter: false, enableBaseMicroJitterFilter: false });

    let errOn = 0;
    let errOff = 0;
    let countOn = 0;
    let countOff = 0;
    for (let i = 1; i <= 26; i++) {
      const s = i * 1.15;
      const wobble = Math.sin(i * 1.65) * 1.05;
      const sample = {
        x: 100 + s - wobble * 0.7071,
        y: 100 + s + wobble * 0.7071,
        pressure: 0.5,
        tiltX: 0,
        tiltY: 0,
        pointerType: 'pen',
        timeStamp: 1000 + i * 16.67
      };
      const outOn = fOn.ingestSample(sample, { stabilization: 0, scale: 1.0, diagonalWobbleStrength: 75, pipelineConfig: cfgOn });
      const outOff = fOff.ingestSample(sample, { stabilization: 0, scale: 1.0, diagonalWobbleStrength: 75, pipelineConfig: cfgOff });
      if (outOn) { errOn += Math.abs(outOn.y - outOn.x) * Math.SQRT1_2; countOn++; }
      if (outOff) { errOff += Math.abs(outOff.y - outOff.x) * Math.SQRT1_2; countOff++; }
    }
    assert.ok(countOn > 5 && countOff > 5);
    assert.ok((errOn / countOn) < (errOff / countOff) * 0.90);
  });

  it('runs Stages 1-3 in raw screen CSS pixels with coordSpace="screen" identically across 120% and 400% zoom', () => {
    const runAtZoom = (zoom) => {
      const rect = {
        left: 0,
        top: 0,
        width: PAGE_WIDTH * zoom,
        height: PAGE_HEIGHT * zoom,
        scaleX: 1 / zoom,
        scaleY: 1 / zoom
      };
      const screenP0 = { x: 120, y: 180, pressure: 0.45, tiltX: 0, tiltY: 0, speed: 0, pointerType: 'pen', timeStamp: 1000 };
      const pipe = createLiveFilter({
        initialPoint: screenP0,
        platform: 'desktop',
        coordSpace: 'screen'
      });
      const screenOut = [screenP0];
      const pageOut = [screenPointToPage(screenP0, rect)];

      for (let i = 1; i <= 15; i++) {
        const sample = {
          x: 120 + i * 5.2,
          y: 180 + Math.sin(i * 0.5) * 2.4,
          pressure: 0.45 + i * 0.01,
          tiltX: 15,
          tiltY: -5,
          speed: 0,
          pointerType: 'pen',
          timeStamp: 1000 + i * 8.33
        };
        const c = pipe.ingestSample(sample, {
          stabilization: 0.45,
          pressureSmoothing: 0.25,
          scale: zoom,
          pipelineConfig: normalizeInkPipelineConfig({ decoupleZoom: true, enableBaseMicroJitterFilter: true })
        });
        if (c) {
          screenOut.push(c);
          pageOut.push(screenPointToPage(c, rect));
        }
      }
      const flushed = pipe.flushPending({ stabilization: 0.45, scale: zoom });
      for (const fp of flushed) {
        screenOut.push(fp);
        pageOut.push(screenPointToPage(fp, rect));
      }
      return { rect, screenOut, pageOut };
    };

    const res120 = runAtZoom(1.2);
    const res400 = runAtZoom(4.0);
    assert.equal(res120.screenOut.length, res400.screenOut.length);
    for (let i = 0; i < res120.screenOut.length; i++) {
      assert.equal(res120.screenOut[i].x, res400.screenOut[i].x);
      assert.equal(res120.screenOut[i].y, res400.screenOut[i].y);
      assert.equal(res120.screenOut[i].speed, res400.screenOut[i].speed);
      // Speed converted to page space satisfies speedPage * captureScale === speedScreen
      assert.ok(Math.abs(res400.pageOut[i].speed * 4.0 - res400.screenOut[i].speed) < 1e-9);
      const roundTripped = pagePointToScreen(res400.pageOut[i], res400.rect);
      assert.ok(Math.abs(roundTripped.x - res400.screenOut[i].x) < 1e-9);
      assert.ok(Math.abs(roundTripped.y - res400.screenOut[i].y) < 1e-9);
    }
  });

  it('suppresses Stage 3 high-Hz acute micro-foldbacks on iOS independently of dedup while respecting spatial filter off and 60Hz desktop', () => {
    const p0 = { x: 100, y: 100, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 };
    const iosCaps = { refreshTier: 'promotion', pointerMedianDtMs: 4.17 };

    const iosCommitted = [{ ...p0 }];
    const iosPipe = createLiveFilter({
      initialPoint: p0,
      platform: 'ios',
      caps: iosCaps,
      physicalDensityRatio: 1.38,
      committedPoints: iosCommitted
    });
    const cfgOnlySpatial = normalizeInkPipelineConfig({
      enableDedup: false,
      enableBaseMicroJitterFilter: false
    });

    const p1 = iosPipe.ingestSample(
      { x: 106.0, y: 100.0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1004.17 },
      { stabilization: 0.30, scale: 1.0, physicalDensityRatio: 1.38, pipelineConfig: cfgOnlySpatial }
    );
    assert.ok(p1);
    iosCommitted.push(p1);
    const prevCommittedX = p1.x;

    // Acute reverse foldback back toward p0 within ~2px after progressing along X
    const foldSample = { x: prevCommittedX - 1.9, y: p1.y + 0.05, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1008.34 };
    const foldOut = iosPipe.ingestSample(
      foldSample,
      { stabilization: 0.30, scale: 1.0, physicalDensityRatio: 1.38, pipelineConfig: cfgOnlySpatial }
    );
    assert.equal(foldOut, null, 'iOS Stage 3 must drop sub-2.4px acute foldback independently of enableDedup');

    // Disabling enableLiveFoldbackGuard keeps strict flag independence and lets raw fold sample pass 1:1
    const rawPts = [{ ...p0 }];
    const rawPipe = createLiveFilter({
      initialPoint: p0,
      platform: 'ios',
      caps: iosCaps,
      physicalDensityRatio: 1.38,
      committedPoints: rawPts
    });
    const cfgFoldGuardOff = normalizeInkPipelineConfig({
      enableBaseMicroJitterFilter: false,
      enableLiveFoldbackGuard: false
    });
    const rp1 = rawPipe.ingestSample(
      { x: 106.0, y: 100.0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1004.17 },
      { stabilization: 0, scale: 1.0, physicalDensityRatio: 1.38, pipelineConfig: cfgFoldGuardOff }
    );
    rawPts.push(rp1);
    const rawFold = rawPipe.ingestSample(
      { x: 104.1, y: 100.05, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1008.34 },
      { stabilization: 0, scale: 1.0, physicalDensityRatio: 1.38, pipelineConfig: cfgFoldGuardOff }
    );
    assert.ok(rawFold && rawFold.x === 104.1, 'enableLiveFoldbackGuard=false must leave fold sample 1:1');

    // Also blocks ~125-deg obtuse-diagonal micro-foldback (dot ~ -0.57) <= 1.55 * effUnit on iOS,
    // while keeping 60Hz standard desktop untouched.
    const angledPts = [{ ...p0 }];
    const angledPipe = createLiveFilter({
      initialPoint: p0,
      platform: 'ios',
      caps: iosCaps,
      physicalDensityRatio: 1.38,
      committedPoints: angledPts
    });
    const ap1 = angledPipe.ingestSample(
      { x: 106.0, y: 100.0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1004.17 },
      { stabilization: 0.30, scale: 1.0, physicalDensityRatio: 1.38, pipelineConfig: cfgOnlySpatial }
    );
    angledPts.push(ap1);
    const angledFoldOut = angledPipe.ingestSample(
      { x: ap1.x - 1.15, y: ap1.y + 1.55, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1008.34 },
      { stabilization: 0.30, scale: 1.0, physicalDensityRatio: 1.38, pipelineConfig: cfgOnlySpatial }
    );
    assert.equal(angledFoldOut, null, 'iOS Stage 3 must drop ~125-deg micro-rebound within 1.55*effUnit');

    const deskPts = [{ ...p0 }];
    const deskPipe = createLiveFilter({
      initialPoint: p0,
      platform: 'desktop',
      caps: { refreshTier: 'standard', pointerMedianDtMs: 16.67 },
      physicalDensityRatio: 1.0,
      committedPoints: deskPts
    });
    const dp1 = deskPipe.ingestSample(
      { x: 106.0, y: 100.0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1016.67 },
      { stabilization: 0.30, scale: 1.0, physicalDensityRatio: 1.0, pipelineConfig: cfgOnlySpatial }
    );
    deskPts.push(dp1);
    const deskTurn = deskPipe.ingestSample(
      { x: dp1.x - 1.15, y: dp1.y + 1.55, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1033.34 },
      { stabilization: 0.30, scale: 1.0, physicalDensityRatio: 1.0, pipelineConfig: cfgOnlySpatial }
    );
    assert.ok(deskTurn, '60Hz desktop corner must remain intact');

    // Even if intra-frame Chromium coalesced sub-events arrive 2ms apart on confirmed 60Hz desktop, keep turn intact
    const coalDeskPts = [{ ...p0 }];
    const coalDeskPipe = createLiveFilter({
      initialPoint: p0,
      platform: 'desktop',
      caps: { refreshTier: 'standard', pointerMedianDtMs: 16.67, frameMedianDtMs: 16.67 },
      physicalDensityRatio: 1.0,
      committedPoints: coalDeskPts
    });
    const cp1 = coalDeskPipe.ingestSample(
      { x: 106.0, y: 100.0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1002 },
      { stabilization: 0.30, scale: 1.0, physicalDensityRatio: 1.0, pipelineConfig: cfgOnlySpatial }
    );
    coalDeskPts.push(cp1);
    const coalTurn = coalDeskPipe.ingestSample(
      { x: cp1.x - 1.15, y: cp1.y + 1.55, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1004 },
      { stabilization: 0.30, scale: 1.0, physicalDensityRatio: 1.0, pipelineConfig: cfgOnlySpatial }
    );
    assert.ok(coalTurn, 'confirmed 60Hz desktop must not drop tight turns on intra-frame 2ms coalesced samples');

    // Even if pointerMedianDtMs <= 9.5 from bursts, confirmed 60Hz desktop must keep sharp turns intact
    const burstDeskPts = [{ ...p0 }];
    const burstDeskPipe = createLiveFilter({
      initialPoint: p0,
      platform: 'desktop',
      caps: { refreshTier: 'standard', pointerMedianDtMs: 4.17, frameMedianDtMs: 16.67 },
      physicalDensityRatio: 1.16,
      committedPoints: burstDeskPts
    });
    const bp1 = burstDeskPipe.ingestSample(
      { x: 106.0, y: 100.0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1004 },
      { stabilization: 0.30, scale: 1.0, physicalDensityRatio: 1.16, pipelineConfig: cfgOnlySpatial }
    );
    burstDeskPts.push(bp1);
    const burstTurn = burstDeskPipe.ingestSample(
      { x: bp1.x - 1.15, y: bp1.y + 1.55, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1008 },
      { stabilization: 0.30, scale: 1.0, physicalDensityRatio: 1.16, pipelineConfig: cfgOnlySpatial }
    );
    assert.ok(burstTurn, 'confirmed 60Hz desktop with burst pointerMedianDtMs must keep tight turn intact');
  });

  it('closes residual lag on pointerup via flushPending even for non-lazy One Euro strokes', () => {
    const p0 = { x: 40, y: 100, pressure: 0.4, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 };
    const committed = [{ ...p0 }];
    const pipe = createLiveFilter({
      initialPoint: p0,
      platform: 'desktop',
      caps: { refreshTier: 'standard', pointerMedianDtMs: 16.67, frameMedianDtMs: 16.67 },
      physicalDensityRatio: 1.16,
      committedPoints: committed
    });
    const cfg = normalizeInkPipelineConfig({ enableBaseMicroJitterFilter: false, enableDiagonalWobbleFilter: false });
    const trace = [
      { x: 48, y: 100, pressure: 0.42, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1016.67 },
      { x: 56, y: 100, pressure: 0.44, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1033.34 },
      { x: 55.2, y: 101.1, pressure: 0.35, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1050.01 }
    ];
    for (const s of trace) {
      const out = pipe.ingestSample(s, { stabilization: 0.85, lazyString: false, scale: 1.0, pipelineConfig: cfg });
      if (out) committed.push(out);
    }
    const lastRaw = trace[trace.length - 1];
    const beforeFlush = committed[committed.length - 1];
    assert.ok(Math.hypot(lastRaw.x - beforeFlush.x, lastRaw.y - beforeFlush.y) > 0.75, 'slow final turn leaves residual gap before flush');
    const tail = pipe.flushPending({ lazyString: false, stabilization: 0.85, scale: 1.0 });
    assert.equal(tail.length, 1, 'non-lazy One Euro flushPending must emit final catch-up point');
    assert.equal(tail[0].x, lastRaw.x);
    assert.equal(tail[0].y, lastRaw.y);
  });

  it('preserves fast 60Hz stroke extremities across Stage 2.5 2-pole FOH + Stage 3 live filter on raw samples', () => {
    const rawFast60Hz = [
      { x: 40, y: 100, pressure: 0.35, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 },
      { x: 75, y: 102, pressure: 0.65, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1016.67 },
      { x: 112, y: 106, pressure: 0.60, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1033.34 },
      { x: 148, y: 114, pressure: 0.25, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1050.0 }
    ];
    const committed = [{ ...rawFast60Hz[0] }];
    const pipe = createLiveFilter({
      initialPoint: rawFast60Hz[0],
      platform: 'desktop',
      caps: { refreshTier: 'standard', pointerMedianDtMs: 16.67 },
      physicalDensityRatio: 1.16,
      committedPoints: committed
    });
    const defaultCfg = normalizeInkPipelineConfig({});
    for (let i = 1; i < rawFast60Hz.length; i++) {
      const out = pipe.ingestSample(rawFast60Hz[i], { stabilization: 0.25, scale: 1.0, pipelineConfig: defaultCfg });
      if (out) committed.push(out);
    }
    const endRaw = rawFast60Hz[rawFast60Hz.length - 1];
    const endOut = committed[committed.length - 1];
    const endDist = Math.hypot(endOut.x - endRaw.x, endOut.y - endRaw.y);
    assert.ok(endDist < 4.5, `fast 60Hz stroke endpoint must arrive faithfully without tip shrinkage (dist=${endDist})`);
  });

  it('routes Stage 3a exclusively to standalone spring or one-euro with zero cross-instantiation and spring flushTail catch-up', () => {
    const p0 = { x: 100, y: 100, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 };
    const cfgStage3aOnly = normalizeInkPipelineConfig({
      enableBaseMicroJitterFilter: false,
      enableDiagonalWobbleFilter: false,
      enableLiveFoldbackGuard: false
    });

    // 1. 0% stabilization bypasses spring 1:1 and never instantiates One Euro
    const springBypass = createLiveFilter({ initialPoint: p0, platform: 'desktop', stabilizerAlgorithm: 'spring' });
    assert.equal(springBypass.stabilizer, null, 'spring mode must never instantiate One Euro');
    assert.ok(springBypass.positionModeler, 'spring mode must instantiate positionModeler');
    const outBypass = springBypass.ingestSample(
      { x: 118, y: 106, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1016 },
      { stabilization: 0, stabilizerAlgorithm: 'spring', scale: 1.0, pipelineConfig: cfgStage3aOnly }
    );
    assert.equal(outBypass.x, 118);
    assert.equal(outBypass.y, 106);

    // 2. When stabilizerAlgorithm='spring', One Euro is NEVER called and spring output feeds diagWobble
    const callOrder = [];
    const trackingStab = {
      filterPoint() {
        callOrder.push({ name: 'stab' });
        throw new Error('One Euro stabilizer must never be called when spring is active');
      },
      flushTail() {
        callOrder.push({ name: 'euroFlushTail' });
        throw new Error('One Euro flushTail must never be called when spring is active');
      }
    };
    const trackingDiag = {
      filterPoint(pt) {
        callOrder.push({ name: 'diag', x: pt.x, y: pt.y });
        return { x: pt.x, y: pt.y, shiftX: 0, shiftY: 0, applied: false };
      }
    };
    const springFilter = createLiveFilter({
      initialPoint: p0,
      platform: 'desktop',
      stabilizerAlgorithm: 'spring',
      stabilizer: trackingStab,
      diagonalWobbleFilter: trackingDiag
    });
    const outSpring = springFilter.ingestSample(
      { x: 130, y: 100, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1016 },
      { stabilization: 0.90, lazyString: true, scale: 1.0, pipelineConfig: cfgStage3aOnly }
    );
    assert.ok(outSpring && outSpring.x > 100 && outSpring.x < 130, `spring must damp step independently (${outSpring?.x})`);
    assert.equal(callOrder.length, 1, 'only diagWobble should run after spring Stage 3a');
    assert.equal(callOrder[0].name, 'diag');
    assert.equal(callOrder[0].x, outSpring.x, 'spring output must feed directly into Stage 3b diagWobble');

    // flushPending catches up spring lag smoothly without calling One Euro flushTail
    const flushed = springFilter.flushPending({ lazyString: true, stabilization: 0.90, scale: 1.0 });
    assert.ok(flushed.length >= 1, 'spring flushPending must emit catch-up points when lag remains');
    assert.ok(flushed[flushed.length - 1].x > outSpring.x && flushed[flushed.length - 1].x <= 130.001);
    assert.ok(!callOrder.some((c) => c.name === 'stab' || c.name === 'euroFlushTail'));

    // 3. One Euro mode never instantiates Spring modeler and produces distinct Stage 3a response
    const euroFilter = createLiveFilter({ initialPoint: p0, platform: 'desktop', stabilizerAlgorithm: 'one-euro' });
    assert.equal(euroFilter.positionModeler, null, 'one-euro mode must never instantiate Spring modeler');
    assert.ok(euroFilter.stabilizer, 'one-euro mode must instantiate One Euro stabilizer');
    const outEuro = euroFilter.ingestSample(
      { x: 130, y: 100, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1016 },
      { stabilization: 0.90, scale: 1.0, pipelineConfig: cfgStage3aOnly }
    );
    assert.ok(outEuro && outEuro.x > 100 && outEuro.x < 130);
    assert.notEqual(outEuro.x, outSpring.x, 'one-euro and spring must produce distinct Stage 3a responses');

    // 4. Global pipeline config no longer carries enableSpringModeler or the 3 removed orphan flags
    assert.equal('enableSpringModeler' in cfgStage3aOnly, false);
    assert.equal('enableLiveSpatialFilter' in cfgStage3aOnly, false);
    assert.equal('enablePressureSmoothing' in cfgStage3aOnly, false);
    assert.equal('enableSplineCurves' in cfgStage3aOnly, false);
  });

  it('uses Hz-invariant time-based speed EMA and supports opt-in extended foldback guard on iOS', () => {
    const baseCfg = normalizeInkPipelineConfig({
      enableBaseMicroJitterFilter: false,
      enableDiagonalWobbleFilter: false,
      enableExtendedFoldbackGuard: false
    });
    const extCfg = normalizeInkPipelineConfig({
      enableBaseMicroJitterFilter: false,
      enableDiagonalWobbleFilter: false,
      enableExtendedFoldbackGuard: true
    });

    // 1. Speed EMA reacts more gently per 4ms (240Hz) step than per 16.67ms (60Hz) step
    const p0 = { x: 0, y: 0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 };
    const fFast = createLiveFilter({ initialPoint: p0, platform: 'ios', dtMsHint: 4.17 });
    const fStd = createLiveFilter({ initialPoint: p0, platform: 'ios', dtMsHint: 16.67 });
    const a1 = fFast.ingestSample({ x: 4, y: 0, pressure: 0.5, pointerType: 'pen', timeStamp: 1004.17 }, { stabilization: 0, pipelineConfig: baseCfg });
    const a2 = fFast.ingestSample({ x: 20, y: 0, pressure: 0.5, pointerType: 'pen', timeStamp: 1008.34 }, { stabilization: 0, pipelineConfig: baseCfg });
    const b1 = fStd.ingestSample({ x: 16, y: 0, pressure: 0.5, pointerType: 'pen', timeStamp: 1016.67 }, { stabilization: 0, pipelineConfig: baseCfg });
    const b2 = fStd.ingestSample({ x: 80, y: 0, pressure: 0.5, pointerType: 'pen', timeStamp: 1033.34 }, { stabilization: 0, pipelineConfig: baseCfg });
    assert.ok(a1 && a2 && b1 && b2);
    // Both see 4x jump in instant speed, but 240Hz blends ~10% vs 60Hz ~35%
    assert.ok((a2.speed / a1.speed) < (b2.speed / b1.speed), `expected 240Hz ratio ${a2.speed / a1.speed} < 60Hz ratio ${b2.speed / b1.speed}`);

    // 2. A ~3.0px matte-film micro-rebound passes default iOS guard (2.4px) but is dropped with enableExtendedFoldbackGuard
    const r0 = { x: 100, y: 100, pressure: 0.5, pointerType: 'pen', timeStamp: 2000 };
    const gStd = createLiveFilter({ initialPoint: r0, platform: 'ios', dtMsHint: 8.33 });
    const gExt = createLiveFilter({ initialPoint: r0, platform: 'ios', dtMsHint: 8.33 });
    const step1 = { x: 108, y: 100, pressure: 0.5, pointerType: 'pen', timeStamp: 2008.33 };
    const rebound = { x: 105, y: 100.2, pressure: 0.5, pointerType: 'pen', timeStamp: 2016.66 };
    assert.ok(gStd.ingestSample(step1, { stabilization: 0, pipelineConfig: baseCfg }));
    assert.ok(gExt.ingestSample(step1, { stabilization: 0, pipelineConfig: extCfg }));
    assert.ok(gStd.ingestSample(rebound, { stabilization: 0, pipelineConfig: baseCfg }), 'default 2.4px guard passes 3.0px rebound');
    assert.equal(gExt.ingestSample(rebound, { stabilization: 0, pipelineConfig: extCfg }), null, 'extended 4.2px guard drops 3.0px rebound');
  });
});
