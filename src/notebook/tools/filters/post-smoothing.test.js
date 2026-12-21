import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  SMOOTHING_ALGORITHMS,
  DEFAULT_SMOOTHING_ALGORITHM,
  normalizeSmoothingAlgorithm,
  buildGaussianSmoothedPoints,
  classifyStrokeIntent,
  fitHybridGoodNotesStroke,
  fitPolynomialStroke,
  computePostSmoothedPoints,
  getPostSmoothedStrokePoints
} from './post-smoothing.js';
import {
  serializeStrokeForRenderWorker,
  renderTileLayersToSurfaces
} from '../../render/tiles/tile-renderer.js';

function makeZigzagCurve(count = 24, amp = 2.0) {
  const pts = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const x = 40 + t * 180;
    const baseY = 120 + Math.sin(t * Math.PI) * 35;
    const jitter = (i > 0 && i < count) ? ((i % 2 === 0 ? 1 : -1) * amp) : 0;
    pts.push({
      x,
      y: baseY + jitter,
      pressure: 0.25 + 0.5 * t,
      tiltX: 10 * t,
      tiltY: 5,
      speed: 2.0 + t * 3.0,
      pointerType: 'pen',
      timeStamp: 1000 + i * 16.67
    });
  }
  return pts;
}

describe('filters/post-smoothing: Automatico (Ibrido), Scrittura, e Disegno (Fluido)', () => {
  it('validates smoothing algorithm normalization and performs true 1:1 raw bypass at smoothness=0', () => {
    assert.deepEqual(SMOOTHING_ALGORITHMS, ['auto', 'hybrid', 'polynomial']);
    assert.equal(DEFAULT_SMOOTHING_ALGORITHM, 'auto');
    assert.equal(normalizeSmoothingAlgorithm('auto'), 'auto');
    assert.equal(normalizeSmoothingAlgorithm('hybrid'), 'hybrid');
    assert.equal(normalizeSmoothingAlgorithm('gaussian'), 'hybrid');
    assert.equal(normalizeSmoothingAlgorithm('polynomial'), 'polynomial');
    assert.equal(normalizeSmoothingAlgorithm('unknown'), 'auto');

    const raw = makeZigzagCurve();
    for (const algorithm of SMOOTHING_ALGORITHMS) {
      const out = computePostSmoothedPoints(raw, { smoothness: 0, algorithm, platform: 'desktop' });
      assert.equal(out, raw, `smoothness=0 must return exact original array reference for ${algorithm}`);
    }
  });

  it('produces frequency-invariant post-stroke Gaussian smoothing across 60Hz/240Hz, eases iOS pressure spikes, and protects corners', () => {
    const buildArc = (stepPx, dtMs, includeTs) => {
      const pts = [];
      const count = Math.round(120 / stepPx);
      for (let i = 0; i <= count; i++) {
        const x = i * stepPx;
        const y = 100 + Math.sin(x * 0.075) * 14;
        const pt = { x, y, pressure: 0.5 };
        if (includeTs) pt.timeStamp = 1000 + i * dtMs;
        pts.push(pt);
      }
      return pts;
    };

    const evalYAtX = (pts, targetX) => {
      for (let i = 1; i < pts.length; i++) {
        if (pts[i].x >= targetX) {
          const span = Math.max(1e-6, pts[i].x - pts[i - 1].x);
          const u = (targetX - pts[i - 1].x) / span;
          return pts[i - 1].y + (pts[i].y - pts[i - 1].y) * u;
        }
      }
      return pts[pts.length - 1].y;
    };

    const sparseSaved = buildGaussianSmoothedPoints(buildArc(8, 16.67, false), 0.50, 'desktop');
    const denseSaved = buildGaussianSmoothedPoints(buildArc(2, 4.17, false), 0.50, 'desktop');
    for (const xCheck of [24, 40, 56, 72, 88]) {
      const diff = Math.abs(evalYAtX(sparseSaved, xCheck) - evalYAtX(denseSaved, xCheck));
      assert.ok(diff < 0.70, `saved 60Hz vs 240Hz arc Gaussian diverged at x=${xCheck}: ${diff}px`);
    }

    const sparseTimed = buildGaussianSmoothedPoints(buildArc(8, 16.67, true), 0.50, 'desktop');
    const denseTimed = buildGaussianSmoothedPoints(buildArc(2, 4.17, true), 0.50, 'desktop');
    for (const xCheck of [24, 40, 56, 72, 88]) {
      const diff = Math.abs(evalYAtX(sparseTimed, xCheck) - evalYAtX(denseTimed, xCheck));
      assert.ok(diff < 0.70, `timed 60Hz vs 240Hz space-time Gaussian diverged at x=${xCheck}: ${diff}px`);
    }

    const denseL = [];
    for (let i = 0; i <= 10; i++) {
      denseL.push({ x: 0, y: i * 2.5, pressure: 0.5, timeStamp: 2000 + i * 4.17 });
    }
    for (let i = 1; i <= 10; i++) {
      denseL.push({ x: i * 2.5, y: 25, pressure: 0.5, timeStamp: 2041.7 + i * 4.17 });
    }
    const smoothedL = buildGaussianSmoothedPoints(denseL, 0.25, 'desktop');
    const cornerDrift = Math.hypot(smoothedL[10].x - 0, smoothedL[10].y - 25);
    assert.ok(cornerDrift < 0.65, `dense 240Hz L-corner must remain sharp (drift=${cornerDrift}px)`);

    const spiked = [
      { x: 100, y: 100, pressure: 0.25, pointerType: 'pen' },
      { x: 110, y: 100, pressure: 0.25, pointerType: 'pen' },
      { x: 120, y: 100, pressure: 0.90, pointerType: 'pen' },
      { x: 130, y: 100, pressure: 0.25, pointerType: 'pen' },
      { x: 140, y: 100, pressure: 0.25, pointerType: 'pen' }
    ];
    const deskOut = buildGaussianSmoothedPoints(spiked, 0.45, 'desktop');
    const iosOut = buildGaussianSmoothedPoints(spiked, 0.45, 'ios');
    assert.ok(iosOut[2].pressure < deskOut[2].pressure, `iOS Gaussian pressure smoothing should attenuate spikes more (${iosOut[2].pressure} vs ${deskOut[2].pressure})`);
  });

  it('Hybrid (Scrittura) fits smooth Cubic Beziers on noisy waves while keeping sharp L corners intact', () => {
    const wavy = makeZigzagCurve(24, 2.2);
    const smoothed = fitHybridGoodNotesStroke(wavy, 0.55, 'desktop', 1.0);
    assert.ok(smoothed.length >= wavy.length);
    assert.equal(smoothed[0].x, wavy[0].x);
    assert.equal(smoothed[0].y, wavy[0].y);
    assert.equal(smoothed[smoothed.length - 1].x, wavy[wavy.length - 1].x);
    assert.equal(smoothed[smoothed.length - 1].y, wavy[wavy.length - 1].y);

    const curvatureEnergy = (arr) => {
      let e = 0;
      for (let i = 1; i < arr.length - 1; i++) {
        const dx = arr[i + 1].x - 2 * arr[i].x + arr[i - 1].x;
        const dy = arr[i + 1].y - 2 * arr[i].y + arr[i - 1].y;
        e += dx * dx + dy * dy;
      }
      return e / Math.max(1, arr.length - 2);
    };
    assert.ok(
      curvatureEnergy(smoothed) < curvatureEnergy(wavy) * 0.25,
      'Hybrid Cubic Bezier fitting must strongly eliminate zig-zag second-difference energy'
    );

    const letterL = [];
    for (let i = 0; i <= 8; i++) {
      letterL.push({ x: 100, y: 100 + i * 10, pressure: 0.5, pointerType: 'pen' });
    }
    for (let i = 1; i <= 6; i++) {
      letterL.push({ x: 100 + i * 10, y: 180, pressure: 0.5, pointerType: 'pen' });
    }
    const fittedL = fitHybridGoodNotesStroke(letterL, 0.50, 'desktop', 1.0);
    const minDistToCorner = fittedL.reduce(
      (best, p) => Math.min(best, Math.hypot(p.x - 100, p.y - 180)),
      Infinity
    );
    assert.ok(minDistToCorner < 1.6, `Hybrid corner cusp must remain crisp near (100, 180), got minDist=${minDistToCorner}`);

    const mid = fittedL[Math.floor(fittedL.length / 2)];
    assert.ok(Number.isFinite(mid.pressure) && mid.pressure >= 0.4 && mid.pressure <= 0.6);
  });

  it('compensates zoom-in/out effective speed in Hybrid post-smoothing', () => {
    // Normalizing speed by captureScale enables fast-speed densification under zoom-in
    const slowPageSpeed = [
      { x: 0, y: 110, pressure: 0.5, speed: 1.5, pointerType: 'pen' },
      { x: 10, y: 102, pressure: 0.5, speed: 1.5, pointerType: 'pen' },
      { x: 20, y: 102, pressure: 0.5, speed: 1.5, pointerType: 'pen' },
      { x: 30, y: 110, pressure: 0.5, speed: 1.5, pointerType: 'pen' }
    ];
    const hybScale1 = fitHybridGoodNotesStroke(slowPageSpeed, 0.02, 'desktop', 1.0);
    const hybScaleZoomIn = fitHybridGoodNotesStroke(slowPageSpeed, 0.02, 'desktop', 1.8);
    assert.ok(hybScaleZoomIn.length >= hybScale1.length);
  });

  it('Fluid Polynomial fits smooth sweeping arch into continuous Chebyshev curve and splits complex letters cleanly', () => {
    const arch = [];
    for (let i = 0; i <= 30; i++) {
      const t = i / 30;
      const tremor = (i > 0 && i < 30) ? Math.sin(i * 1.9) * 2.5 : 0;
      arch.push({
        x: 50 + t * 240,
        y: 200 - Math.sin(t * Math.PI) * 40 + tremor,
        pressure: 0.2 + 0.6 * t,
        pointerType: 'pen'
      });
    }
    const polyArch = fitPolynomialStroke(arch, 0.65, 1.0);
    assert.equal(polyArch[0].x, arch[0].x);
    assert.equal(polyArch[polyArch.length - 1].x, arch[arch.length - 1].x);

    const maxArchErr = polyArch.reduce((mx, p) => {
      const t = (p.x - 50) / 240;
      const idealY = 200 - Math.sin(Math.max(0, Math.min(1, t)) * Math.PI) * 40;
      return Math.max(mx, Math.abs(p.y - idealY));
    }, 0);
    assert.ok(maxArchErr < 2.2, `Chebyshev polynomial must follow ideal sweeping arch without tremor (maxErr=${maxArchErr})`);

    const loops = [];
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      loops.push({
        x: 50 + t * 80,
        y: 120 + Math.sin(t * Math.PI * 8) * 18,
        pressure: 0.5,
        pointerType: 'pen'
      });
    }
    const polyLoops = fitPolynomialStroke(loops, 0.45, 1.0);
    const maxPeak = polyLoops.reduce((mx, p) => Math.max(mx, Math.abs(p.y - 120)), 0);
    assert.ok(maxPeak > 14, `Recursive Chebyshev split guard must preserve multi-loop letter peaks (got peak=${maxPeak})`);
  });

  it('caches non-enumerable _postSmoothCache and invalidates when algorithm, smoothness, or length changes', () => {
    const stroke = {
      tool: 'pen',
      size: 3,
      smoothing: 0.55,
      smoothingAlgorithm: 'hybrid',
      captureScale: 1.0,
      points: makeZigzagCurve(16, 1.8)
    };

    const p1 = getPostSmoothedStrokePoints(stroke, 0.55, 'desktop', 'hybrid');
    const p1Again = getPostSmoothedStrokePoints(stroke, 0.55, 'desktop', 'hybrid');
    assert.equal(p1, p1Again, 'identical stroke/params must hit _postSmoothCache');
    assert.equal(Object.keys(stroke).includes('_postSmoothCache'), false, '_postSmoothCache must stay non-enumerable');

    stroke.smoothingAlgorithm = 'polynomial';
    const p2 = getPostSmoothedStrokePoints(stroke, 0.55, 'desktop', 'hybrid');
    assert.notEqual(p2, p1, 'changing smoothingAlgorithm must invalidate cache');
  });

  it('serializes and restores non-enumerable _postSmoothCache across worker boundary via tile-renderer', () => {
    const stroke = {
      tool: 'pen',
      color: '#111111',
      size: 4,
      opacity: 1.0,
      style: 'solid',
      smoothing: 0.55,
      smoothingAlgorithm: 'hybrid',
      captureScale: 1.2,
      points: makeZigzagCurve(14, 1.8)
    };
    const cachedPts = getPostSmoothedStrokePoints(stroke, 0.55, 'desktop', 'hybrid', {
      enableDiagonalWobbleFilter: false
    });
    assert.ok(stroke._postSmoothCache && stroke._postSmoothCache.points === cachedPts);

    const payload = serializeStrokeForRenderWorker(stroke);
    assert.ok(payload.postSmoothCache, 'worker serialization must include precomputed postSmoothCache');
    assert.equal(payload.postSmoothCache.key, stroke._postSmoothCache.key);
    assert.equal(payload.postSmoothCache.points.length, cachedPts.length);

    // renderTileLayersToSurfaces restores non-enumerable _postSmoothCache on deserialized worker payload
    const mockCtx = {
      save() {}, restore() {}, setTransform() {}, clearRect() {}, scale() {}, translate() {},
      beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, closePath() {}, fill() {}, stroke() {},
      setLineDash() {}
    };
    const mockCanvas = { width: 256, height: 256, getContext: () => mockCtx };
    renderTileLayersToSurfaces({
      inkSurface: mockCanvas,
      tile: { tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256 },
      dpr: 1,
      inkDark: false,
      inkStrokes: [payload],
      renderContext: {
        platformFamily: 'desktop',
        defaultSmoothing: 0.55,
        defaultSmoothingAlgorithm: 'hybrid'
      }
    });
    assert.ok(payload._postSmoothCache && payload._postSmoothCache.key === payload.postSmoothCache.key);
    assert.equal(Object.keys(payload).includes('_postSmoothCache'), false);
  });

  it('classifies writing vs drawing (with 11.0px chord resisting 240Hz jitter) and dispatches in auto mode', () => {
    const cursive = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      cursive.push({
        x: 40 + t * 55 + Math.sin(t * Math.PI * 4) * 8,
        y: 120 - Math.sin(t * Math.PI * 4) * 14,
        pressure: 0.5,
        speed: 0.8,
        pointerType: 'pen'
      });
    }
    assert.equal(classifyStrokeIntent(cursive), 'writing');

    const wideArc = [];
    for (let i = 0; i <= 28; i++) {
      const t = i / 28;
      wideArc.push({
        x: 30 + t * 280,
        y: 220 - Math.sin(t * Math.PI) * 55,
        pressure: 0.5,
        speed: 2.2,
        pointerType: 'pen'
      });
    }
    assert.equal(classifyStrokeIntent(wideArc), 'drawing');

    // Dense 240Hz smooth drawing arc with 1.8px perpendicular micro-jitter must still classify as 'drawing' thanks to 11.0px chord
    const dense240Arc = [];
    for (let i = 0; i <= 140; i++) {
      const t = i / 140;
      const jit = (i > 2 && i < 138) ? ((i % 2 === 0 ? 1 : -1) * 1.6) : 0;
      dense240Arc.push({
        x: 30 + t * 280,
        y: 220 - Math.sin(t * Math.PI) * 60 + jit,
        pressure: 0.5,
        speed: 2.0,
        pointerType: 'pen'
      });
    }
    assert.equal(classifyStrokeIntent(dense240Arc), 'drawing');

    const noisyWideArc = wideArc.map((p, i) => ({
      ...p,
      y: p.y + (i > 0 && i < wideArc.length - 1 ? Math.sin(i * 2.1) * 2.4 : 0)
    }));
    const autoDrawing = computePostSmoothedPoints(noisyWideArc, { smoothness: 0.65, algorithm: 'auto', platform: 'desktop', enableDiagonalWobbleFilter: false });
    const polyDrawing = fitPolynomialStroke(noisyWideArc, 0.65, 1.0, 'desktop', { enableDiagonalWobbleFilter: false });
    assert.equal(autoDrawing.length, polyDrawing.length);
    assert.equal(autoDrawing[Math.floor(autoDrawing.length / 2)].y, polyDrawing[Math.floor(polyDrawing.length / 2)].y);
  });

  it('preserves tight handwriting loops at high smoothness (hybrid) and curves sparse fast 60Hz segments', () => {
    const tightLoops = [];
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      tightLoops.push({
        x: 40 + t * 52 + Math.cos(t * Math.PI * 6) * 4,
        y: 110 + Math.sin(t * Math.PI * 6) * 11,
        pressure: 0.5,
        speed: 0.7,
        pointerType: 'pen'
      });
    }
    const writingOut = fitHybridGoodNotesStroke(tightLoops, 0.85, 'desktop', 1.0);
    const maxLoopAmplitude = writingOut.reduce((mx, p) => Math.max(mx, Math.abs(p.y - 110)), 0);
    assert.ok(maxLoopAmplitude > 8.5, `Writing filter must preserve tight letter loops even at smoothness=0.85 (got ${maxLoopAmplitude})`);

    const fastSparseArc = [
      { x: 0, y: 120, pressure: 0.5, speed: 3.2, pointerType: 'pen', timeStamp: 0 },
      { x: 24, y: 102, pressure: 0.5, speed: 3.2, pointerType: 'pen', timeStamp: 16 },
      { x: 48, y: 102, pressure: 0.5, speed: 3.2, pointerType: 'pen', timeStamp: 32 },
      { x: 72, y: 120, pressure: 0.5, speed: 3.2, pointerType: 'pen', timeStamp: 48 }
    ];
    const polyFast = fitPolynomialStroke(fastSparseArc, 0.5, 1.0, 'desktop');
    const midY = polyFast[Math.floor(polyFast.length / 2)].y;
    assert.ok(midY < 101.2, `Centripetal Catmull-Rom densification should curve above flat chord y=102 (got ${midY})`);
  });

  it('scales gently at low slider values (post=5%) without warping drawn curves or letters', () => {
    const smoothArc = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      smoothArc.push({
        x: 30 + t * 180,
        y: 160 - Math.sin(t * Math.PI) * 36 + (i % 2 === 0 ? 0.15 : -0.15),
        pressure: 0.5,
        speed: 1.6,
        pointerType: 'pen',
        timeStamp: 1000 + i * 16.67
      });
    }

    const distToPolyline = (q, poly) => {
      let best = Infinity;
      for (let i = 1; i < poly.length; i++) {
        const a = poly[i - 1];
        const b = poly[i];
        const abx = b.x - a.x;
        const aby = b.y - a.y;
        const lenSq = abx * abx + aby * aby;
        const u = lenSq > 1e-8 ? Math.max(0, Math.min(1, ((q.x - a.x) * abx + (q.y - a.y) * aby) / lenSq)) : 0;
        const px = a.x + abx * u;
        const py = a.y + aby * u;
        const d = Math.hypot(q.x - px, q.y - py);
        if (d < best) best = d;
      }
      return best;
    };

    for (const algorithm of SMOOTHING_ALGORITHMS) {
      const out5 = computePostSmoothedPoints(smoothArc, { smoothness: 0.05, algorithm, platform: 'desktop' });
      let maxDrift = 0;
      for (const q of out5) {
        const d = distToPolyline(q, smoothArc);
        if (d > maxDrift) maxDrift = d;
      }
      assert.ok(maxDrift < 0.25, `algorithm=${algorithm} at post=5% must stay almost 1:1 (maxDrift=${maxDrift}px)`);
    }
  });

  it('preserves small handwritten letter geometry cleanly even at high post=50..100% in hybrid and Gaussian passes', () => {
    const letterE = [];
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      const a = -0.3 + t * Math.PI * 1.8;
      letterE.push({
        x: 50 + t * 14 + Math.cos(a) * 5,
        y: 100 - Math.sin(a) * 7 + (i % 2 === 0 ? 0.35 : -0.35),
        pressure: 0.45,
        speed: 0.9,
        pointerType: 'pen',
        timeStamp: 1000 + i * 16.67
      });
    }
    const ySpan = (arr) => Math.max(...arr.map((p) => p.y)) - Math.min(...arr.map((p) => p.y));
    const rawSpan = ySpan(letterE);

    for (const s of [0.50, 1.00]) {
      const hyb = fitHybridGoodNotesStroke(letterE, s, 'desktop', 1.0);
      const gau = buildGaussianSmoothedPoints(letterE, s, 'desktop');
      assert.ok(ySpan(hyb) >= rawSpan * 0.92, `hybrid at post=${s} must preserve small letter span`);
      assert.ok(ySpan(gau) >= rawSpan * 0.88, `gaussian at post=${s} must avoid warping small characters`);
    }
  });

  it('keeps 0% computePostSmoothedPoints strictly 1:1 without mutating stroke points', () => {
    const rawPts = makeZigzagCurve(16, 1.5);
    const snapshot = rawPts.map((p) => ({ ...p }));
    const out0 = computePostSmoothedPoints(rawPts, 0, 'auto', 'desktop', 1.0);
    assert.equal(out0, rawPts);
    assert.deepEqual(rawPts, snapshot);
  });

  it('eliminates zoom-out (captureScale=0.45) zig-zag tremor at smoothness=0 and 0.30 while preserving 1x=0% bypass and corners', () => {
    const zoomOutWave = makeZigzagCurve(28, 2.6);
    const curvatureEnergy = (arr) => {
      let e = 0;
      for (let i = 1; i < arr.length - 1; i++) {
        const dx = arr[i + 1].x - 2 * arr[i].x + arr[i - 1].x;
        const dy = arr[i + 1].y - 2 * arr[i].y + arr[i - 1].y;
        e += dx * dx + dy * dy;
      }
      return e / Math.max(1, arr.length - 2);
    };
    const rawEnergy = curvatureEnergy(zoomOutWave);

    for (const algo of ['auto', 'hybrid', 'polynomial']) {
      const out0 = computePostSmoothedPoints(zoomOutWave, {
        smoothness: 0,
        algorithm: algo,
        platform: 'desktop',
        captureScale: 0.45
      });
      assert.notEqual(out0, zoomOutWave, `zoom-out captureScale=0.45 should engage fairing even at 0% (${algo})`);
      assert.ok(
        curvatureEnergy(out0) < rawEnergy * 0.45,
        `zoom-out 0% fairing (${algo}) must cleanly suppress zig-zag energy (${curvatureEnergy(out0)} vs ${rawEnergy})`
      );

      const out30 = computePostSmoothedPoints(zoomOutWave, {
        smoothness: 0.30,
        algorithm: algo,
        platform: 'desktop',
        captureScale: 0.45
      });
      assert.ok(
        curvatureEnergy(out30) < rawEnergy * 0.25,
        `zoom-out 30% fairing (${algo}) must eliminate zig-zag tremor (${curvatureEnergy(out30)} vs ${rawEnergy})`
      );
    }

    // Sharp L corner under zoom-out must still stay crisp while preserving small letter span
    const letterL = [];
    for (let i = 0; i <= 8; i++) letterL.push({ x: 100, y: 100 + i * 10, pressure: 0.5, pointerType: 'pen' });
    for (let i = 1; i <= 6; i++) letterL.push({ x: 100 + i * 10, y: 180, pressure: 0.5, pointerType: 'pen' });
    const fittedZoomOutL = fitHybridGoodNotesStroke(letterL, 0.30, 'desktop', 0.45);
    const cornerDist = fittedZoomOutL.reduce(
      (best, p) => Math.min(best, Math.hypot(p.x - 100, p.y - 180)),
      Infinity
    );
    assert.ok(cornerDist < 2.5, `zoom-out L corner should stay accurate (got ${cornerDist}px)`);

    // 1x zoom at 0% still stays exact 1:1 bypass via getPostSmoothedStrokePoints
    const stroke1x = { tool: 'pen', style: 'solid', captureScale: 1.0, points: zoomOutWave };
    assert.equal(getPostSmoothedStrokePoints(stroke1x, 0, 'desktop', 'auto'), zoomOutWave);

    // Shape stroke at zoom-out captureScale=0.45 and smoothness=0 does not run post-smoothing
    const shapeStroke = { tool: 'pen', style: 'solid', isShape: true, captureScale: 0.45, points: zoomOutWave };
    assert.equal(getPostSmoothedStrokePoints(shapeStroke, 0, 'desktop', 'auto'), zoomOutWave);
  });

  it('applies optional Stage 4 diagonal wobble fairing on slow desktop pen strokes and invalidates cache when toggled', () => {
    const diagPts = [];
    for (let i = 0; i <= 32; i++) {
      const s = i * 1.25;
      const wobble = i > 0 && i < 32 ? Math.sin(i * 1.7) * 0.95 : 0;
      diagPts.push({
        x: 50 + s - wobble * 0.7071,
        y: 50 + s + wobble * 0.7071,
        pressure: 0.5,
        speed: 0.9,
        pointerType: 'pen',
        timeStamp: 1000 + i * 16.67
      });
    }

    const outOn = computePostSmoothedPoints(diagPts, {
      smoothness: 0.30,
      algorithm: 'hybrid',
      platform: 'desktop',
      captureScale: 1.0,
      enableDiagonalWobbleFilter: true
    });
    const outOff = computePostSmoothedPoints(diagPts, {
      smoothness: 0.30,
      algorithm: 'hybrid',
      platform: 'desktop',
      captureScale: 1.0,
      enableDiagonalWobbleFilter: false
    });

    const meanDiagErr = (arr) => arr.reduce((acc, p) => acc + Math.abs(p.y - p.x) * Math.SQRT1_2, 0) / arr.length;
    assert.ok(
      meanDiagErr(outOn) < meanDiagErr(outOff) * 0.85,
      `Stage 4 diagonal wobble filter must reduce slow 45° oscillation (${meanDiagErr(outOn)} vs ${meanDiagErr(outOff)})`
    );

    const outZeroOn = computePostSmoothedPoints(diagPts, {
      smoothness: 0,
      algorithm: 'auto',
      platform: 'desktop',
      captureScale: 1.0,
      enableDiagonalWobbleFilter: true
    });
    const outZeroOff = computePostSmoothedPoints(diagPts, {
      smoothness: 0,
      algorithm: 'auto',
      platform: 'desktop',
      captureScale: 1.0,
      enableDiagonalWobbleFilter: false
    });
    assert.equal(outZeroOff, diagPts, 'smoothness=0 with diagonalWobbleFilter=false stays exact 1:1 bypass');
    assert.ok(
      meanDiagErr(outZeroOn) < meanDiagErr(outZeroOff) * 0.85,
      `smoothness=0 with diagonalWobbleFilter=true must clean slow diagonal MPP wobble (${meanDiagErr(outZeroOn)} vs ${meanDiagErr(outZeroOff)})`
    );

    // Cache invalidation when toggling enableDiagonalWobbleFilter or changing physicalDensityRatio
    const stroke = {
      tool: 'pen',
      size: 3,
      smoothing: 0.30,
      smoothingAlgorithm: 'hybrid',
      captureScale: 1.0,
      points: diagPts
    };
    const pOn = getPostSmoothedStrokePoints(stroke, 0.30, 'desktop', 'hybrid', { enableDiagonalWobbleFilter: true });
    const pOff = getPostSmoothedStrokePoints(stroke, 0.30, 'desktop', 'hybrid', { enableDiagonalWobbleFilter: false });
    assert.notEqual(pOff, pOn, 'toggling enableDiagonalWobbleFilter must invalidate _postSmoothCache');
    assert.ok(stroke._postSmoothCache.key.endsWith('|dw0'));

    const pSurf = getPostSmoothedStrokePoints(stroke, 0.30, 'desktop', 'hybrid', {
      enableDiagonalWobbleFilter: true,
      physicalDensityRatio: 1.16
    });
    assert.notEqual(pSurf, pOn, 'changing physicalDensityRatio must invalidate _postSmoothCache');
    assert.ok(stroke._postSmoothCache.key.includes('|pr116'));
  });

  it('bypasses Stage 4 recomputation and _postSmoothCache when stroke.postBaked === true', () => {
    const bakedPts = makeZigzagCurve(20, 1.4);
    const snapshot = bakedPts.map((p) => ({ ...p }));
    const bakedStroke = {
      tool: 'pen',
      color: '#111111',
      size: 3,
      opacity: 1,
      style: 'solid',
      smoothing: 0.75,
      smoothingAlgorithm: 'polynomial',
      captureScale: 0.45,
      postBaked: true,
      points: bakedPts
    };

    const out = getPostSmoothedStrokePoints(bakedStroke, 0.75, 'desktop', 'polynomial', {
      enableDiagonalWobbleFilter: true
    });
    assert.equal(out, bakedPts, 'postBaked stroke must return stroke.points reference directly');
    assert.deepEqual(bakedStroke.points, snapshot);
    assert.equal(bakedStroke._postSmoothCache, undefined, 'postBaked stroke must never allocate _postSmoothCache');

    const payload = serializeStrokeForRenderWorker(bakedStroke);
    assert.equal(payload.postBaked, true);
    assert.equal(payload.postSmoothCache, null);
  });

  it('keeps buildGaussianSmoothedPoints and classifyStrokeIntent invariant in screen coordinates across captureScale', () => {
    const buildScreenWave = (scale) => {
      const pts = [];
      for (let i = 0; i <= 30; i++) {
        const t = i / 30;
        const sx = 40 + t * 180;
        const sy = 140 + Math.sin(t * Math.PI * 2) * 28 + (i > 0 && i < 30 ? ((i % 2 === 0 ? 1 : -1) * 2.2) : 0);
        pts.push({
          x: sx / scale,
          y: sy / scale,
          pressure: 0.5,
          speed: 1.8 / scale,
          pointerType: 'pen',
          timeStamp: 1000 + i * 16.67
        });
      }
      return pts;
    };

    const ref = buildGaussianSmoothedPoints(buildScreenWave(1.0), 0.55, 'desktop', { captureScale: 1.0 });
    for (const scale of [0.5, 2.5]) {
      const out = buildGaussianSmoothedPoints(buildScreenWave(scale), 0.55, 'desktop', { captureScale: scale });
      assert.equal(out.length, ref.length);
      let maxScreenDiff = 0;
      for (let i = 0; i < ref.length; i++) {
        const d = Math.hypot(out[i].x * scale - ref[i].x, out[i].y * scale - ref[i].y);
        if (d > maxScreenDiff) maxScreenDiff = d;
      }
      assert.ok(maxScreenDiff < 0.05, `Gaussian smoothing at captureScale=${scale} diverged in screen space by ${maxScreenDiff}px`);
    }

    const buildScaledCursive = (scale) => {
      const pts = [];
      for (let i = 0; i <= 24; i++) {
        const t = i / 24;
        const sx = 40 + t * 55 + Math.sin(t * Math.PI * 4) * 8;
        const sy = 120 - Math.sin(t * Math.PI * 4) * 14;
        pts.push({ x: sx / scale, y: sy / scale, pressure: 0.5, speed: 0.8 / scale, pointerType: 'pen' });
      }
      return pts;
    };
    const buildScaledArc = (scale) => {
      const pts = [];
      for (let i = 0; i <= 28; i++) {
        const t = i / 28;
        const sx = 30 + t * 280;
        const sy = 220 - Math.sin(t * Math.PI) * 55;
        pts.push({ x: sx / scale, y: sy / scale, pressure: 0.5, speed: 2.2 / scale, pointerType: 'pen' });
      }
      return pts;
    };

    for (const scale of [0.5, 1.0, 2.5]) {
      assert.equal(classifyStrokeIntent(buildScaledCursive(scale), { captureScale: scale }), 'writing');
      assert.equal(classifyStrokeIntent(buildScaledArc(scale), { captureScale: scale }), 'drawing');
    }
  });

  it('produces OneNote-smooth curves when writing zoomed-out (0.35x..0.65x) and later zooming in while keeping corners and micro-letters crisp', () => {
    const distToPoly = (p, poly) => {
      let best = Infinity;
      for (let i = 1; i < poly.length; i++) {
        const a = poly[i - 1];
        const b = poly[i];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const l2 = dx * dx + dy * dy;
        const t = l2 > 1e-8 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
        const d = Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
        if (d < best) best = d;
      }
      return best;
    };
    const unitCurvatureEnergy = (arr) => {
      let sum = 0;
      let count = 0;
      for (let i = 1; i < arr.length - 1; i++) {
        const l1 = Math.hypot(arr[i].x - arr[i - 1].x, arr[i].y - arr[i - 1].y);
        const l2 = Math.hypot(arr[i + 1].x - arr[i].x, arr[i + 1].y - arr[i].y);
        if (l1 < 0.05 || l2 < 0.05) continue;
        const dx = (arr[i + 1].x - arr[i].x) / l2 - (arr[i].x - arr[i - 1].x) / l1;
        const dy = (arr[i + 1].y - arr[i].y) / l2 - (arr[i].y - arr[i - 1].y) / l1;
        sum += dx * dx + dy * dy;
        count++;
      }
      return sum / Math.max(1, count);
    };
    const ySpan = (arr) => Math.max(...arr.map((p) => p.y)) - Math.min(...arr.map((p) => p.y));

    for (const cs of [0.35, 0.45, 0.65]) {
      const cleanCursive = [];
      const noisyCursive = [];
      for (let i = 0; i <= 60; i++) {
        const t = i / 60;
        const sx = 20 + t * 65 + Math.sin(t * Math.PI * 6) * 4.5;
        const sy = 50 - Math.sin(t * Math.PI * 6) * 7.5;
        const jitter = (i > 0 && i < 60) ? ((i % 2 === 0 ? 1 : -1) * 0.9) : 0;
        cleanCursive.push({
          x: sx / cs,
          y: sy / cs,
          pressure: 0.5,
          speed: 1.1 / cs,
          pointerType: 'pen',
          timeStamp: 1000 + i * 8.3
        });
        noisyCursive.push({
          x: (sx + jitter * 0.4) / cs,
          y: (sy + jitter * 0.9) / cs,
          pressure: 0.5,
          speed: 1.1 / cs,
          pointerType: 'pen',
          timeStamp: 1000 + i * 8.3
        });
      }

      for (const algo of ['auto', 'hybrid', 'polynomial']) {
        const out = computePostSmoothedPoints(noisyCursive, {
          smoothness: 0,
          algorithm: algo,
          platform: 'desktop',
          captureScale: cs
        });
        const rmsScreenPx = Math.sqrt(
          out.reduce((acc, p) => acc + Math.pow(distToPoly(p, cleanCursive) * cs, 2), 0) / out.length
        );
        assert.ok(
          rmsScreenPx < 0.48,
          `cs=${cs} (${algo}) must stay faithful to clean curve while crushing tremor (rmsScreen=${rmsScreenPx}px)`
        );
        assert.ok(
          unitCurvatureEnergy(out) < unitCurvatureEnergy(noisyCursive) * 0.25,
          `cs=${cs} (${algo}) must strongly suppress direction wobble for crisp zoom-in`
        );
        assert.ok(
          ySpan(out) >= ySpan(cleanCursive) * 0.92,
          `cs=${cs} (${algo}) must preserve handwritten letter vertical amplitude`
        );
      }

      // Resampled curved zoom-out output must have dense enough chords so zooming to 300% never looks faceted
      const outAuto = computePostSmoothedPoints(noisyCursive, {
        smoothness: 0,
        algorithm: 'auto',
        platform: 'desktop',
        captureScale: cs
      });
      let maxChordA4 = 0;
      for (let i = 1; i < outAuto.length; i++) {
        const d = Math.hypot(outAuto[i].x - outAuto[i - 1].x, outAuto[i].y - outAuto[i - 1].y);
        if (d > maxChordA4) maxChordA4 = d;
      }
      assert.ok(maxChordA4 <= 4.2, `cs=${cs} resampled chord spacing should stay <= 4.2 A4 px (got ${maxChordA4})`);

      // Sharp V corner under deep zoom-out must remain crisp
      const sharpV = [];
      for (let i = 0; i <= 8; i++) sharpV.push({ x: 80 + i * 4, y: 80 + i * 10, pressure: 0.5, pointerType: 'pen' });
      for (let i = 1; i <= 8; i++) sharpV.push({ x: 112 + i * 4, y: 160 - i * 10, pressure: 0.5, pointerType: 'pen' });
      const outV = fitHybridGoodNotesStroke(sharpV, 0, 'desktop', cs);
      const vDist = outV.reduce((b, p) => Math.min(b, Math.hypot(p.x - 112, p.y - 160)), Infinity);
      assert.ok(vDist < 2.2, `cs=${cs} sharp V corner must stay crisp (got ${vDist}px)`);
    }

    // Tight 16 A4 px micro-letter in zoom-out preserves >= 82% of noisy vertical span without collapsing
    const tinyE = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      const a = -0.3 + t * Math.PI * 1.85;
      tinyE.push({
        x: 50 + t * 16 + Math.cos(a) * 5.8,
        y: 100 - Math.sin(a) * 8 + (i > 0 && i < 24 ? (i % 2 === 0 ? 0.4 : -0.4) : 0),
        pressure: 0.5,
        speed: 0.9 / 0.45,
        pointerType: 'pen',
        timeStamp: 1000 + i * 16.67
      });
    }
    const outTinyE = computePostSmoothedPoints(tinyE, {
      smoothness: 0,
      algorithm: 'hybrid',
      platform: 'desktop',
      captureScale: 0.45
    });
    assert.ok(ySpan(outTinyE) >= ySpan(tinyE) * 0.82, 'zoom-out tiny 16px letter must preserve loop span');
  });

  it('disables automatic zoom-out fairing at 0% when enableZoomOutPostSmoothing is false and keys diagonalWobbleStrength in cache', () => {
    const zoomWave = makeZigzagCurve(18, 2.0);
    const outDisabled = computePostSmoothedPoints(zoomWave, {
      smoothness: 0,
      algorithm: 'auto',
      platform: 'desktop',
      captureScale: 0.45,
      enableZoomOutPostSmoothing: false
    });
    assert.equal(outDisabled, zoomWave, 'enableZoomOutPostSmoothing=false at 0% must stay 1:1 bypass even in zoom-out');

    const stroke = {
      tool: 'pen',
      size: 3,
      smoothing: 0,
      captureScale: 0.45,
      points: zoomWave
    };
    assert.equal(
      getPostSmoothedStrokePoints(stroke, 0, 'desktop', 'auto', { enableZoomOutPostSmoothing: false }),
      zoomWave
    );

    const diagPts = Array.from({ length: 24 }, (_, i) => {
      const s = i * 1.2;
      const w = i > 0 && i < 23 ? Math.sin(i * 1.65) * 0.9 : 0;
      return {
        x: 60 + s - w * 0.7071,
        y: 60 + s + w * 0.7071,
        pressure: 0.5,
        speed: 0.9,
        pointerType: 'pen',
        timeStamp: 1000 + i * 16.67
      };
    });
    const diagStroke = { tool: 'pen', size: 3, smoothing: 0, captureScale: 1.0, points: diagPts };
    const c65 = getPostSmoothedStrokePoints(diagStroke, 0, 'desktop', 'auto', { diagonalWobbleStrength: 65 });
    const k65 = diagStroke._postSmoothCache.key;
    const c90 = getPostSmoothedStrokePoints(diagStroke, 0, 'desktop', 'auto', { diagonalWobbleStrength: 90 });
    assert.notEqual(c90, c65);
    assert.ok(diagStroke._postSmoothCache.key.includes('|dws90') && diagStroke._postSmoothCache.key !== k65);
  });

  it('avoids Bezier handle overshoot and micro-kinks on noisy dense 240Hz cursive handwriting uniformly across platforms', () => {
    const dense240Letter = [];
    for (let i = 0; i <= 140; i++) {
      const t = i / 140;
      const a = -0.4 + t * Math.PI * 2.4;
      const jitX = i % 5 === 0 ? -0.45 : (i % 3 === 0 ? 0.35 : 0);
      const jitY = i % 4 === 0 ? 0.40 : (i % 2 === 0 ? -0.25 : 0.08);
      dense240Letter.push({
        x: 50 + t * 38 + Math.cos(a) * 11 + jitX,
        y: 120 - Math.sin(a) * 18 + jitY,
        pressure: 0.45,
        speed: 0.9,
        pointerType: 'pen',
        timeStamp: 1000 + i * 4.17
      });
    }

    for (const plat of ['ios', 'android', 'desktop']) {
      const fitted = fitHybridGoodNotesStroke(dense240Letter, 0.35, plat, 1.0);
      assert.ok(fitted.length >= 16);

      // Count local hairline reversals (< 180-deg spike flip inside <= 4px adjacent steps)
      let hairlineFlips = 0;
      for (let i = 1; i < fitted.length - 1; i++) {
        const ax = fitted[i].x - fitted[i - 1].x;
        const ay = fitted[i].y - fitted[i - 1].y;
        const bx = fitted[i + 1].x - fitted[i].x;
        const by = fitted[i + 1].y - fitted[i].y;
        const la = Math.hypot(ax, ay);
        const lb = Math.hypot(bx, by);
        if (la > 1e-3 && lb > 1e-3 && la < 4 && lb < 4) {
          const dot = (ax * bx + ay * by) / (la * lb);
          if (dot < -0.5) hairlineFlips++;
        }
      }
      assert.equal(hairlineFlips, 0, `expected 0 short Bezier hairline reversals on 240Hz ${plat} cursive, got ${hairlineFlips}`);
    }
  });

  it('cleans 1.6-2.1px high-Hz iPad tangential reversals cleanly in fitHybridGoodNotesStroke without distorting 60Hz desktop strokes', () => {
    const noisyIosCursive = [];
    for (let i = 0; i <= 140; i++) {
      const t = i / 140;
      const bounceX = i % 4 === 1 ? -1.45 : (i % 4 === 3 ? 0.95 : 0);
      const bounceY = i % 3 === 1 ? 1.15 : (i % 3 === 2 ? -0.95 : 0);
      noisyIosCursive.push({
        x: 100 + t * 95 + bounceX,
        y: 120 + Math.sin(t * Math.PI * 3.0) * 18 + bounceY,
        pressure: 0.45 + 0.1 * Math.sin(t * 6),
        speed: 0.9,
        pointerType: 'pen',
        timeStamp: 1000 + i * 4.17
      });
    }

    const iosOut = fitHybridGoodNotesStroke(noisyIosCursive, 0.35, 'ios', 1.0, { physicalDensityRatio: 1.38 });
    let reversals = 0;
    for (let i = 1; i < iosOut.length - 1; i++) {
      const ax = iosOut[i].x - iosOut[i - 1].x;
      const ay = iosOut[i].y - iosOut[i - 1].y;
      const bx = iosOut[i + 1].x - iosOut[i].x;
      const by = iosOut[i + 1].y - iosOut[i].y;
      const la = Math.hypot(ax, ay);
      const lb = Math.hypot(bx, by);
      if (la > 1e-5 && lb > 1e-5 && (ax * bx + ay * by) / (la * lb) < -0.3) {
        reversals++;
      }
    }
    assert.equal(reversals, 0, `expected 0 spine reversals on noisy 240Hz iOS cursive stroke, got ${reversals}`);
  });

  it('preserves barrel-roll twist across Gaussian, hybrid, and polynomial post-smoothing with shortest-arc interpolation', () => {
    const pts = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;
      pts.push({
        x: 30 + t * 160,
        y: 100 + Math.sin(t * Math.PI) * 24,
        pressure: 0.5,
        tiltX: 12,
        tiltY: 4,
        speed: 2.0,
        twist: (350 + t * 20) % 360,
        pointerType: 'pen',
        timeStamp: 1000 + i * 16.67
      });
    }

    const gOut = buildGaussianSmoothedPoints(pts, 0.55, 'ios');
    assert.equal(gOut[0].twist, 350);
    assert.equal(gOut[gOut.length - 1].twist, 10);
    assert.equal('twist' in gOut[8], false, 'exact 0° twist is omitted per convention');
    assert.equal(gOut[6].twist, 357.5);
    assert.equal(gOut[10].twist, 2.5);

    for (const out of [
      fitHybridGoodNotesStroke(pts, 0.55, 'ios', 1.0),
      fitPolynomialStroke(pts, 0.55, 'ios', 1.0)
    ]) {
      assert.equal(out[0].twist, 350);
      assert.equal(out[out.length - 1].twist, 10);
      const beforeWrap = out[Math.floor(out.length * 0.35)];
      const afterWrap = out[Math.floor(out.length * 0.65)];
      assert.ok(
        Number.isFinite(beforeWrap.twist) && beforeWrap.twist >= 349 && beforeWrap.twist < 360,
        `expected shortest-arc twist just below 360° (got ${beforeWrap.twist})`
      );
      assert.ok(
        Number.isFinite(afterWrap.twist) && afterWrap.twist > 0 && afterWrap.twist <= 11,
        `expected shortest-arc twist just above 0° (got ${afterWrap.twist})`
      );
    }
  });
});


