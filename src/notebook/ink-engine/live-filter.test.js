import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createLiveFilter } from './live-filter.js';
import { shouldOffloadPostSmoothing } from './post-filter.js';
import { normalizeInkPipelineConfig } from './pipeline-config.js';

describe('ink-engine: Stage 3 pure live filter (zero lookahead) & Stage 4 post-filter gate', () => {
  it('commits every accepted point immediately with zero lookahead and zero decimation', () => {
    const p0 = { x: 20, y: 20, pressure: 0.45, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 };

    // 0% stabilization: pure 1:1 immediate commit
    const bypassPts = [{ ...p0 }];
    const bypassFilter = createLiveFilter({ initialPoint: p0, platform: 'desktop', committedPoints: bypassPts });
    for (let i = 1; i <= 10; i++) {
      const c = bypassFilter.ingestSample(
        { x: 20 + i * 4, y: 20 + i * 2, pressure: 0.45, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 + i * 8.33 },
        { stabilization: 0, scale: 1.0 }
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

  it('independently toggles enableLiveSpatialFilter, enablePressureSmoothing, enableTiltSmoothing, and decoupleZoom', () => {
    const p0 = { x: 100, y: 100, pressure: 0.2, tiltX: 10, tiltY: 0, pointerType: 'pen', timeStamp: 1000 };

    // Disable spatial filter while keeping pressure smoothing active
    const spatialOffFilter = createLiveFilter({ initialPoint: p0, platform: 'desktop' });
    const cfgNoSpatial = normalizeInkPipelineConfig({
      enableLiveSpatialFilter: false,
      enablePressureSmoothing: true,
      enableTiltSmoothing: false
    });
    const out1 = spatialOffFilter.ingestSample(
      { x: 112, y: 104, pressure: 0.85, tiltX: 35, tiltY: 12, pointerType: 'pen', timeStamp: 1016 },
      { stabilization: 0.85, pressureSmoothing: 0.80, scale: 1.0, pipelineConfig: cfgNoSpatial }
    );
    assert.equal(out1.x, 112, 'disabled spatial filter must leave X 1:1 even at 85% slider');
    assert.equal(out1.y, 104, 'disabled spatial filter must leave Y 1:1 even at 85% slider');
    assert.ok(out1.pressure < 0.85 && out1.pressure > 0.2, 'enabled pressure smoothing still damps pressure jump');
    assert.equal(out1.tiltX, 35, 'disabled tilt smoothing must pass raw tiltX 1:1');
    assert.equal(out1.tiltY, 12, 'disabled tilt smoothing must pass raw tiltY 1:1');

    // Disable pressure smoothing while tilt smoothing stays enabled
    const pressureOffFilter = createLiveFilter({ initialPoint: p0, platform: 'desktop' });
    const cfgNoPressure = normalizeInkPipelineConfig({
      enableLiveSpatialFilter: true,
      enablePressureSmoothing: false,
      enableTiltSmoothing: true
    });
    const out2 = pressureOffFilter.ingestSample(
      { x: 120, y: 105, pressure: 0.85, tiltX: 40, tiltY: 0, pointerType: 'pen', timeStamp: 1016 },
      { stabilization: 0.40, pressureSmoothing: 0.90, scale: 1.0, pipelineConfig: cfgNoPressure }
    );
    assert.equal(out2.pressure, 0.85, 'disabled pressure smoothing must pass raw pressure 1:1');
    assert.ok(out2.tiltX < 40 && out2.tiltX > 10, 'enabled tilt smoothing EMA must smooth tilt jump');

    // decoupleZoom=true filters micro-tremors stronger at low zoom (0.5x -> 1x) and opens at high zoom (3x)
    const measureJitterAtZoom = (scale) => {
      const f = createLiveFilter({ initialPoint: p0, platform: 'desktop' });
      let err = 0;
      let count = 0;
      for (let i = 1; i <= 12; i++) {
        const sample = {
          x: 100 + i * (4.5 / scale),
          y: 100 + (i % 2 === 0 ? 1.5 / scale : -1.5 / scale),
          pressure: 0.5,
          tiltX: 0,
          tiltY: 0,
          pointerType: 'pen',
          timeStamp: 1000 + i * 16.67
        };
        const out = f.ingestSample(sample, { stabilization: 0.65, scale, pipelineConfig: normalizeInkPipelineConfig({ decoupleZoom: true }) });
        if (out) {
          err += Math.abs(out.y - 100) * scale;
          count++;
        }
      }
      return err / Math.max(1, count);
    };
    const errZoomOut = measureJitterAtZoom(0.5);
    const errZoom1x = measureJitterAtZoom(1.0);
    const errZoom3x = measureJitterAtZoom(3.0);
    assert.ok(errZoomOut < errZoom1x && errZoom1x < errZoom3x, `low zoom must damp physical tremor stronger than high zoom (${errZoomOut} < ${errZoom1x} < ${errZoom3x})`);
  });

  it('supports seedInitialPressure and lazyString flushPending directly via createLiveFilter', () => {
    const p0 = { x: 10, y: 10, pressure: 0.1, _pressureFallback: true, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 };
    const pipe = createLiveFilter({ initialPoint: p0, platform: 'desktop' });
    pipe.seedInitialPressure(0.42);

    const fbPt = pipe.ingestSample(
      { x: 22, y: 14, pressure: 0.05, _pressureFallback: true, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1008 },
      { stabilization: 0.30, pressureSmoothing: 0, pipelineConfig: normalizeInkPipelineConfig({ enablePressureSmoothing: false }) }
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
    assert.equal(shouldOffloadPostSmoothing(stroke, { snapped: false, smoothness: 0.35, isWorkerAvailable: true, enablePostSmoothing: false }), false);
    assert.equal(shouldOffloadPostSmoothing(stroke, { snapped: false, smoothness: 0, isWorkerAvailable: true, enablePostSmoothing: true }), false);
    assert.equal(shouldOffloadPostSmoothing(stroke, { snapped: true, smoothness: 0.50, isWorkerAvailable: true, enablePostSmoothing: true }), false);
    assert.equal(shouldOffloadPostSmoothing({ ...stroke, tool: 'highlighter' }, { snapped: false, smoothness: 0.50, isWorkerAvailable: true, enablePostSmoothing: true }), false);
    assert.equal(shouldOffloadPostSmoothing({ ...stroke, style: 'dashed' }, { snapped: false, smoothness: 0.50, isWorkerAvailable: true, enablePostSmoothing: true }), false);
    assert.equal(shouldOffloadPostSmoothing(stroke, { snapped: false, smoothness: 0.50, isWorkerAvailable: false, enablePostSmoothing: true }), false);

    // Zoom-out captureScale < 0.90 triggers Stage 4 fairing even when smoothness slider is 0 (unless shape)
    assert.equal(shouldOffloadPostSmoothing({ ...stroke, captureScale: 0.45 }, { snapped: false, smoothness: 0, isWorkerAvailable: true, enablePostSmoothing: true }), true);
    assert.equal(shouldOffloadPostSmoothing({ ...stroke, captureScale: 0.45, isShape: true }, { snapped: false, smoothness: 0, isWorkerAvailable: true, enablePostSmoothing: true }), false);

    // Slow diagonal desktop pen triggers Stage 4 zero-slider diagonal pass when enabled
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
    assert.equal(shouldOffloadPostSmoothing(diagPenStroke, { snapped: false, smoothness: 0, isWorkerAvailable: true, enablePostSmoothing: true, enableDiagonalWobbleFilter: true, platformFamily: 'desktop' }), true);
    assert.equal(shouldOffloadPostSmoothing(diagPenStroke, { snapped: false, smoothness: 0, isWorkerAvailable: true, enablePostSmoothing: true, enableDiagonalWobbleFilter: false, platformFamily: 'desktop' }), false);
  });

  it('forwards enableDiagonalWobbleFilter flag cleanly in Stage 3 createLiveFilter', () => {
    const p0 = { x: 100, y: 100, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', timeStamp: 1000 };
    const fOn = createLiveFilter({ initialPoint: p0, platform: 'desktop', physicalDensityRatio: 1.16 });
    const fOff = createLiveFilter({ initialPoint: p0, platform: 'desktop', physicalDensityRatio: 1.16 });
    const cfgOn = normalizeInkPipelineConfig({ enableDiagonalWobbleFilter: true });
    const cfgOff = normalizeInkPipelineConfig({ enableDiagonalWobbleFilter: false });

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
      const outOn = fOn.ingestSample(sample, { stabilization: 0.35, scale: 1.0, pipelineConfig: cfgOn });
      const outOff = fOff.ingestSample(sample, { stabilization: 0.35, scale: 1.0, pipelineConfig: cfgOff });
      if (outOn) { errOn += Math.abs(outOn.y - outOn.x) * Math.SQRT1_2; countOn++; }
      if (outOff) { errOff += Math.abs(outOff.y - outOff.x) * Math.SQRT1_2; countOff++; }
    }
    assert.ok(countOn > 5 && countOff > 5);
    assert.ok((errOn / countOn) < (errOff / countOff) * 0.92);
  });
});
