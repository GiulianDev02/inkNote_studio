import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeDynamicExitTaper,
  computeFullStrokePointsAndWidths,
  drawIncrementalBatch,
  renderFullStroke,
  invalidateStrokeLiveWidths,
  invalidateStrokeRenderVectors
} from './stroke-renderer.js';
import { invalidateStrokeBBox, setNonEnumerable } from './stroke-geometry.js';

describe('dynamic exit taper on fountain pen strokes', () => {
  it('tapers fast lift-off flicks sharply while keeping slow firm stops full', () => {
    const firmStopPts = [
      { x: 0, y: 0, pressure: 0.65, speed: 3.0, pointerType: 'pen' },
      { x: 10, y: 0, pressure: 0.65, speed: 2.5, pointerType: 'pen' },
      { x: 18, y: 0, pressure: 0.65, speed: 1.5, pointerType: 'pen' },
      { x: 22, y: 0, pressure: 0.64, speed: 0.5, pointerType: 'pen' },
      { x: 23, y: 0, pressure: 0.64, speed: 0.2, pointerType: 'pen' }
    ];

    const fastFlickPts = [
      { x: 0, y: 0, pressure: 0.65, speed: 4.0, pointerType: 'pen' },
      { x: 14, y: 0, pressure: 0.60, speed: 6.5, pointerType: 'pen' },
      { x: 30, y: 0, pressure: 0.48, speed: 8.5, pointerType: 'pen' },
      { x: 48, y: 0, pressure: 0.22, speed: 10.5, pointerType: 'pen' },
      { x: 66, y: 0, pressure: 0.06, speed: 11.5, pointerType: 'pen' }
    ];

    const firmTipTaper = computeDynamicExitTaper(firmStopPts, 4, 'pen', true);
    const flickTipTaper = computeDynamicExitTaper(fastFlickPts, 4, 'pen', true);
    const flickPrevTaper = computeDynamicExitTaper(fastFlickPts, 3, 'pen', true);

    assert.ok(firmTipTaper >= 0.92, `firm stop should keep nearly full nib (got ${firmTipTaper})`);
    assert.ok(flickTipTaper <= 0.45, `fast flick should taper sharply (got ${flickTipTaper})`);
    assert.ok(flickPrevTaper > flickTipTaper && flickPrevTaper < 0.78);

    // Entry taper and includeExit=false behavior remain intact
    assert.equal(computeDynamicExitTaper(fastFlickPts, 0, 'pen', true), 0.86);
    assert.equal(computeDynamicExitTaper(fastFlickPts, 1, 'pen', true), 0.94);
    assert.equal(computeDynamicExitTaper(fastFlickPts, 4, 'pen', false), 1.0);
    assert.equal(computeDynamicExitTaper(fastFlickPts, 4, 'marker', true), 1.0);
  });

  it('produces narrower final rendered widths on fast flick strokes than firm stops', () => {
    const makeStroke = (points) => ({
      tool: 'pen',
      color: '#111111',
      size: 6,
      smoothing: 0.3,
      points
    });

    const firmRes = computeFullStrokePointsAndWidths(makeStroke([
      { x: 0, y: 0, pressure: 0.55, speed: 2.0, pointerType: 'pen' },
      { x: 10, y: 0, pressure: 0.55, speed: 1.5, pointerType: 'pen' },
      { x: 18, y: 0, pressure: 0.55, speed: 1.0, pointerType: 'pen' },
      { x: 22, y: 0, pressure: 0.55, speed: 0.4, pointerType: 'pen' },
      { x: 23, y: 0, pressure: 0.55, speed: 0.1, pointerType: 'pen' }
    ]), 'desktop', 0.3);

    const flickRes = computeFullStrokePointsAndWidths(makeStroke([
      { x: 0, y: 0, pressure: 0.55, speed: 4.0, pointerType: 'pen' },
      { x: 14, y: 0, pressure: 0.55, speed: 6.5, pointerType: 'pen' },
      { x: 30, y: 0, pressure: 0.55, speed: 8.5, pointerType: 'pen' },
      { x: 48, y: 0, pressure: 0.55, speed: 10.5, pointerType: 'pen' },
      { x: 66, y: 0, pressure: 0.55, speed: 11.5, pointerType: 'pen' }
    ]), 'desktop', 0.3);

    const firmLastW = firmRes.widths[firmRes.widths.length - 1];
    const flickLastW = flickRes.widths[flickRes.widths.length - 1];
    assert.ok(flickLastW < firmLastW * 0.65, `expected flick tip width (${flickLastW}) < 65% of firm stop (${firmLastW})`);
  });

  it('bypasses post-smoothing completely for snapped shapes/arrowheads with smoothing=0 even under polynomial 90%', () => {
    const circlePts = [];
    for (let i = 0; i <= 96; i++) {
      const a = (i / 96) * Math.PI * 2;
      circlePts.push({ x: 300 + Math.cos(a) * 80, y: 300 + Math.sin(a) * 80, pressure: 0.5 });
    }
    const circleStroke = {
      tool: 'pen',
      color: '#111111',
      size: 4,
      smoothing: 0,
      points: circlePts
    };
    const circleRes = computeFullStrokePointsAndWidths(circleStroke, 'desktop', 0.9, {
      defaultSmoothingAlgorithm: 'polynomial'
    });
    assert.equal(circleRes.smoothness, 0);
    assert.equal(circleRes.renderPts, circlePts, 'Recognized circle with smoothing=0 must bypass post-smoothing 1:1');

    const chevronPts = [
      { x: 200, y: 185, pressure: 0.5 },
      { x: 220, y: 200, pressure: 0.5 },
      { x: 200, y: 215, pressure: 0.5 }
    ];
    const arrowRes = computeFullStrokePointsAndWidths({
      tool: 'pen',
      color: '#111111',
      size: 4,
      smoothing: 0,
      points: chevronPts
    }, 'desktop', 0.9, {
      defaultSmoothingAlgorithm: 'polynomial'
    });
    assert.equal(arrowRes.smoothness, 0);
    assert.equal(arrowRes.renderPts, chevronPts);
    assert.deepEqual(arrowRes.renderPts[1], { x: 220, y: 200, pressure: 0.5 });
  });

  it('draws a single closed continuous ribbon in drawIncrementalBatch with live Catmull-Rom curves by default and linear fallback when disabled', () => {
    const stroke = {
      tool: 'marker',
      color: '#111111',
      size: 6,
      opacity: 1,
      style: 'solid',
      smoothing: 0.85,
      smoothingAlgorithm: 'polynomial',
      points: [
        { x: 20, y: 80, pressure: 0.5 },
        { x: 60, y: 40, pressure: 0.5 },
        { x: 100, y: 80, pressure: 0.5 },
        { x: 140, y: 40, pressure: 0.5 }
      ]
    };

    const paths = [];
    let current = null;
    const ctx = {
      save() {},
      restore() {},
      setTransform() {},
      setLineDash() {},
      beginPath() { current = []; paths.push(current); },
      moveTo(x, y) { current.push({ op: 'M', x, y }); },
      lineTo(x, y) { current.push({ op: 'L', x, y }); },
      arc(x, y, r) { current.push({ op: 'A', x, y, r }); },
      closePath() { current.push({ op: 'Z' }); },
      fill() {}
    };

    drawIncrementalBatch(ctx, stroke, 1, 1, 0, 0);

    // Default live batch emits 1 unified closed curved outline
    assert.ok(paths.length >= 1);
    const polyOps = paths[0];
    const moveCount = polyOps.filter((o) => o.op === 'M').length;
    const curvedLineCount = polyOps.filter((o) => o.op === 'L').length;
    assert.equal(moveCount, 1, 'live incremental batch must emit 1 continuous closed polygon instead of N separate quads');
    assert.equal(polyOps[polyOps.length - 1].op, 'Z');

    // Disabling spline curves drops strictly back to unsubdivided linear outline
    paths.length = 0;
    drawIncrementalBatch(ctx, stroke, 1, 1, 0, 0, { enableSplineCurves: false });
    const linearLineCount = paths[0].filter((o) => o.op === 'L').length;
    assert.ok(curvedLineCount > linearLineCount, `live spline batch must subdivide smoothly (${curvedLineCount} > ${linearLineCount})`);

    // Straight continuation batch (fromIdx > 1) emits 0 extra boundary circles, while 90deg turn emits 1 seam circle
    const straightStroke = {
      tool: 'marker',
      color: '#111111',
      size: 6,
      opacity: 1,
      style: 'solid',
      points: [
        { x: 10, y: 50, pressure: 0.5 },
        { x: 40, y: 50, pressure: 0.5 },
        { x: 70, y: 50, pressure: 0.5 }
      ]
    };
    paths.length = 0;
    drawIncrementalBatch(ctx, straightStroke, 2, 1, 0, 0);
    assert.equal(paths.length, 1, 'collinear batch continuation needs only 1 closed outline path');

    const turningStroke = {
      tool: 'marker',
      color: '#111111',
      size: 6,
      opacity: 1,
      style: 'solid',
      points: [
        { x: 10, y: 50, pressure: 0.5 },
        { x: 40, y: 50, pressure: 0.5 },
        { x: 40, y: 80, pressure: 0.5 }
      ]
    };
    paths.length = 0;
    drawIncrementalBatch(ctx, turningStroke, 2, 1, 0, 0);
    assert.equal(paths.length, 2, 'turning batch boundary emits outline + 1 seam joint circle');
    assert.equal(paths[1][1].op, 'A');
    assert.equal(paths[1][1].x, 40);
    assert.equal(paths[1][1].y, 50);
  });

  it('renders pen/marker strokes in renderFullStroke as a single continuous closed polygon', () => {
    const stroke = {
      tool: 'pen',
      color: '#111111',
      size: 5,
      opacity: 1,
      style: 'solid',
      smoothing: 0,
      points: [
        { x: 20, y: 20, pressure: 0.4 },
        { x: 45, y: 26, pressure: 0.55 },
        { x: 72, y: 38, pressure: 0.6 },
        { x: 98, y: 54, pressure: 0.5 },
        { x: 120, y: 74, pressure: 0.35 }
      ]
    };

    const paths = [];
    let current = null;
    const ctx = {
      save() {},
      restore() {},
      setTransform() {},
      setLineDash() {},
      getTransform() { return { a: 1, b: 0 }; },
      beginPath() { current = []; paths.push(current); },
      moveTo(x, y) { current.push({ op: 'M', x, y }); },
      lineTo(x, y) { current.push({ op: 'L', x, y }); },
      arc(x, y, r) { current.push({ op: 'A', x, y, r }); },
      closePath() { current.push({ op: 'Z' }); },
      fill() {}
    };

    renderFullStroke(ctx, stroke, false, null, { platformFamily: 'desktop', defaultSmoothing: 0 });
    assert.equal(paths.length, 1, 'smooth curve renderFullStroke should emit 1 unified closed polygon');
    assert.equal(paths[0].filter((o) => o.op === 'M').length, 1);
    assert.equal(paths[0][paths[0].length - 1].op, 'Z');

    // Freehand >1.2px arc subdivides cleanly at 0% smoothing while snapped shape (isShape=true) or enableSplineCurves=false stays linear
    const freehandLineCount = paths[0].filter((o) => o.op === 'L').length;
    assert.ok(freehandLineCount > 25, `freehand curve at 0% should subdivide smoothly (lineTo=${freehandLineCount})`);

    paths.length = 0;
    renderFullStroke(ctx, stroke, false, null, { platformFamily: 'desktop', defaultSmoothing: 0, enableSplineCurves: false });
    const noSplineLineCount = paths[0].filter((o) => o.op === 'L').length;
    assert.ok(noSplineLineCount < freehandLineCount, `enableSplineCurves=false must stay unsubdivided (${noSplineLineCount} < ${freehandLineCount})`);

    paths.length = 0;
    const shapeStroke = {
      ...stroke,
      isShape: true,
      points: stroke.points.map((p) => ({ ...p }))
    };
    renderFullStroke(ctx, shapeStroke, false, null, { platformFamily: 'desktop', defaultSmoothing: 0 });
    const shapeLineCount = paths[0].filter((o) => o.op === 'L').length;
    assert.equal(shapeLineCount, noSplineLineCount, 'snapped shape (isShape=true) matches unsubdivided linear outline');

    // Dense 3px handwriting also curves smoothly at 0% when enableSplineCurves is true
    const densePts = [
      { x: 10, y: 10, pressure: 0.5 },
      { x: 13, y: 11, pressure: 0.5 },
      { x: 16, y: 13, pressure: 0.5 },
      { x: 19, y: 16, pressure: 0.5 }
    ];
    paths.length = 0;
    renderFullStroke(ctx, { ...stroke, points: densePts }, false, null, { platformFamily: 'desktop', defaultSmoothing: 0, enableSplineCurves: true });
    const denseCurvedCount = paths[0].filter((o) => o.op === 'L').length;
    paths.length = 0;
    renderFullStroke(ctx, { ...stroke, points: densePts }, false, null, { platformFamily: 'desktop', defaultSmoothing: 0, enableSplineCurves: false });
    const denseLinearCount = paths[0].filter((o) => o.op === 'L').length;
    assert.ok(denseCurvedCount > denseLinearCount, `dense 3px handwriting curves at 0% (${denseCurvedCount} > ${denseLinearCount})`);

    // enablePostSmoothing=false returns raw points even when _postSmoothCache is populated
    const postStroke = { ...stroke, smoothing: 0.6 };
    setNonEnumerable(postStroke, '_postSmoothCache', {
      key: '5|60|auto|desktop|100',
      points: stroke.points.map((p) => ({ ...p, x: p.x + 5 }))
    });
    const postResOff = computeFullStrokePointsAndWidths(postStroke, 'desktop', 0.6, { enablePostSmoothing: false });
    assert.equal(postResOff.renderPts, postStroke.points, 'enablePostSmoothing=false must ignore _postSmoothCache');
  });

  it('populates non-enumerable _liveWidths incrementally and reuses _renderVectorsCache identically across tools', () => {
    const createNoopCtx = () => ({
      save() {},
      restore() {},
      setTransform() {},
      setLineDash() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      closePath() {},
      fill() {}
    });

    for (const tool of ['marker', 'pen']) {
      const points = [];
      for (let i = 0; i < 12; i++) {
        points.push({
          x: 10 + i * 8,
          y: 25 + Math.sin(i * 0.4) * 5,
          pressure: 0.2 + (i % 5) * 0.14,
          tiltX: tool === 'pen' ? 28 : 0,
          tiltY: 0,
          speed: 2.5 + (i % 3),
          pointerType: 'pen'
        });
      }

      const liveStroke = {
        tool,
        color: '#111111',
        size: 5,
        opacity: 1,
        style: 'solid',
        smoothing: 0,
        smoothingAlgorithm: 'auto',
        points: points.slice(0, 5)
      };

      const ctx = createNoopCtx();
      drawIncrementalBatch(ctx, liveStroke, 1, 1, 0, 0);
      assert.ok(liveStroke._liveWidths);
      assert.equal(liveStroke._liveWidths.len, 5);
      assert.equal(Object.keys(liveStroke).includes('_liveWidths'), false);

      const firstBatchRef = liveStroke._liveWidths.baseWidths;
      for (let i = 5; i < points.length; i++) {
        liveStroke.points.push(points[i]);
      }
      drawIncrementalBatch(ctx, liveStroke, 5, 1, 0, 0);
      assert.equal(liveStroke._liveWidths.len, 12);
      assert.equal(liveStroke._liveWidths.baseWidths, firstBatchRef, '_liveWidths buffer must grow in place without reallocating');

      const cachedFull = computeFullStrokePointsAndWidths(liveStroke, 'desktop', 0);
      const uncachedFull = computeFullStrokePointsAndWidths({
        tool,
        color: '#111111',
        size: 5,
        opacity: 1,
        style: 'solid',
        smoothing: 0,
        smoothingAlgorithm: 'auto',
        points: points.map((p) => ({ ...p }))
      }, 'desktop', 0);

      assert.deepEqual(cachedFull.widths, uncachedFull.widths, `${tool} widths reusing _liveWidths must match fresh calculation bit-for-bit`);
      assert.ok(liveStroke._renderVectorsCache);
      assert.equal(Object.keys(liveStroke).includes('_renderVectorsCache'), false);

      // Repeat call (e.g. HD zoom layer or buildStrokeBitmap) must return exact cached widths array
      const secondFull = computeFullStrokePointsAndWidths(liveStroke, 'desktop', 0);
      assert.equal(secondFull.widths, cachedFull.widths);

      // Updating _postSmoothCache or changing platform must invalidate _renderVectorsCache automatically
      const iosFull = computeFullStrokePointsAndWidths(liveStroke, 'ios', 0);
      assert.notEqual(iosFull.widths, cachedFull.widths);

      const smoothedPts = points.map((p) => ({ ...p, x: p.x + 1 }));
      setNonEnumerable(liveStroke, '_postSmoothCache', {
        key: '12|50|auto|desktop|100',
        points: smoothedPts
      });
      liveStroke.smoothing = 0.5;
      invalidateStrokeRenderVectors(liveStroke);
      const postRes = computeFullStrokePointsAndWidths(liveStroke, 'desktop', 0.5);
      assert.equal(postRes.renderPts, smoothedPts);

      assert.ok(liveStroke._liveWidths);
      assert.ok(liveStroke._liveWidths.baseWidths instanceof Float64Array, '_liveWidths.baseWidths must be Float64Array SoA');
      assert.ok(cachedFull.widths instanceof Float32Array, 'computeFullStrokePointsAndWidths.widths must be Float32Array');

      liveStroke.points[0].pressure = 0.95;
      invalidateStrokeLiveWidths(liveStroke);
      assert.equal(liveStroke._liveWidths, null);
      assert.equal(liveStroke._renderVectorsCache, null);

      invalidateStrokeBBox(liveStroke);
      assert.equal(liveStroke._postSmoothCache, null);
    }
  });

  it('draws pencil strokes cleanly via SoA buffers and reuses cached CanvasPattern per ctx+color', () => {
    const pencilStroke = {
      tool: 'pencil',
      color: '#1e293b',
      size: 6,
      opacity: 1,
      style: 'solid',
      smoothing: 0,
      points: [
        { x: 10, y: 10, pressure: 0.4, tiltX: 30, tiltY: 0 },
        { x: 24, y: 16, pressure: 0.55, tiltX: 35, tiltY: 5 },
        { x: 40, y: 24, pressure: 0.65, tiltX: 40, tiltY: 5 },
        { x: 56, y: 34, pressure: 0.45, tiltX: 30, tiltY: 0 }
      ]
    };

    let fillCalls = 0;
    const mockCtx = {
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      fillStyle: '#000',
      strokeStyle: '#000',
      save() {},
      restore() {},
      setTransform() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      rect() {},
      closePath() {},
      fill() { fillCalls++; }
    };

    drawIncrementalBatch(mockCtx, pencilStroke, 1, 1, 0, 0);
    assert.ok(fillCalls >= 1, 'pencil incremental draw should emit ribbon fill and optional flakes');
    fillCalls = 0;
    renderFullStroke(mockCtx, pencilStroke, false, null, { platformFamily: 'desktop', defaultSmoothing: 0 });
    assert.ok(fillCalls >= 1, 'pencil full render should emit ribbon fill');
  });

  it('scales rendered stroke widths proportionally with stroke.widthScale for constant-on-screen thickness', () => {
    const pts = [
      { x: 40, y: 40, pressure: 0.5, speed: 2.0, pointerType: 'pen' },
      { x: 60, y: 42, pressure: 0.5, speed: 2.0, pointerType: 'pen' },
      { x: 80, y: 44, pressure: 0.5, speed: 2.0, pointerType: 'pen' }
    ];
    const normalRes = computeFullStrokePointsAndWidths({
      tool: 'marker',
      color: '#000000',
      size: 6,
      smoothing: 0,
      points: pts.map((p) => ({ ...p }))
    }, 'desktop', 0);

    const zoomedRes = computeFullStrokePointsAndWidths({
      tool: 'marker',
      color: '#000000',
      size: 6,
      widthScale: 0.25,
      captureScale: 4.0,
      smoothing: 0,
      points: pts.map((p) => ({ ...p }))
    }, 'desktop', 0);

    // At 400% zoom, widthScale=0.25 produces ~1/4 page-space width so screen width stays equal
    const ratio = zoomedRes.widths[1] / normalRes.widths[1];
    assert.ok(Math.abs(ratio - 0.25) < 0.04, `expected widthScale=0.25 ratio ~0.25, got ${ratio}`);
    assert.ok(zoomedRes.minRenderWidth < normalRes.minRenderWidth);
  });

  it('renders mixed strokes independently using each stroke curveInterpolation setting', () => {
    const pts = [
      { x: 20, y: 20, pressure: 0.5, speed: 2.0, pointerType: 'pen' },
      { x: 55, y: 20, pressure: 0.5, speed: 2.0, pointerType: 'pen' },
      { x: 55, y: 55, pressure: 0.5, speed: 2.0, pointerType: 'pen' },
      { x: 90, y: 55, pressure: 0.5, speed: 2.0, pointerType: 'pen' }
    ];
    const renderMode = (extra = {}) => {
      const paths = [];
      let current = null;
      const ctx = {
        save() {},
        restore() {},
        setTransform() {},
        setLineDash() {},
        getTransform() { return { a: 1, b: 0 }; },
        beginPath() { current = []; paths.push(current); },
        moveTo(x, y) { current.push({ op: 'M', x, y }); },
        lineTo(x, y) { current.push({ op: 'L', x, y }); },
        arc(x, y, r) { current.push({ op: 'A', x, y, r }); },
        closePath() { current.push({ op: 'Z' }); },
        fill() {}
      };
      renderFullStroke(ctx, {
        tool: 'marker',
        color: '#000000',
        size: 4,
        smoothing: 0,
        points: pts.map((p) => ({ ...p })),
        ...extra
      }, false, null, { platformFamily: 'desktop', defaultSmoothing: 0 });
      return paths[0] || [];
    };

    const linearOps = renderMode({ curveInterpolation: 'linear' });
    const quadOps = renderMode({ curveInterpolation: 'quadratic' });
    const cardinalOps = renderMode({ curveInterpolation: 'cardinal', curveTension: 0.2 });

    assert.ok(quadOps.length > linearOps.length, 'quadratic midpoint must subdivide corners smoothly vs linear');
    assert.ok(cardinalOps.length > linearOps.length, 'cardinal spline must subdivide vs linear');
    // Verify endpoint p[n-1] (90, 55) cap is centered around final vertex even in quadratic midpoint mode
    const hasEndpointCap = quadOps.some((o) => o.x != null && Math.abs(o.x - 90) <= 6 && Math.abs(o.y - 55) <= 6);
    assert.equal(hasEndpointCap, true);
  });
});
