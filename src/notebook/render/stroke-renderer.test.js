import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeDynamicExitTaper,
  remapCompactedWidths,
  computeFullStrokePointsAndWidths,
  drawIncrementalBatch,
  renderFullStroke,
  invalidateStrokeLiveWidths,
  invalidateStrokeRenderVectors
} from './stroke-renderer.js';
import { invalidateStrokeBBox, setNonEnumerable } from './stroke-geometry.js';
import {
  buildContinuousInkRibbonGeometry,
  buildContinuousBatchInkRibbonGeometry,
  fillContinuousInkRibbon,
  acquireClearedStrokeScratch,
  releaseStrokeScratchSurface,
  isClosedRibbonScratchAllocated
} from './ink-ribbon.js';
import { iosProfile } from '../platform/profiles/ios.js';
import {
  resolvePreprocessDedupThreshold,
  resolvePreprocessReboundThreshold,
  preprocessInputBatch,
  copyRawAnchorPoint
} from '../tools/filters/preprocess.js';
import { createLiveFilter } from '../tools/filters/live-filter.js';
import { normalizeInkPipelineConfig } from '../tools/filters/pipeline-config.js';
import { computePostSmoothedPoints } from '../tools/filters/post-smoothing.js';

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

    // Feather grazing strokes (pAnchor <= 0.05) soften exit taper depth so light rapid letters keep visible tips
    const featherPts = [
      { x: 0, y: 0, pressure: 0.03, speed: 3.5, pointerType: 'pen' },
      { x: 7, y: 0, pressure: 0.035, speed: 5.0, pointerType: 'pen' },
      { x: 15, y: 0, pressure: 0.035, speed: 6.5, pointerType: 'pen' },
      { x: 24, y: 0, pressure: 0.025, speed: 8.0, pointerType: 'pen' },
      { x: 33, y: 0, pressure: 0.015, speed: 9.0, pointerType: 'pen' }
    ];
    const featherTipTaper = computeDynamicExitTaper(featherPts, 4, 'pen', true);
    assert.ok(featherTipTaper >= 0.72, `feather grazing tip should keep legible width (got ${featherTipTaper})`);

    // Optional dynamic entry taper (enabled explicitly) widens slow firm starts and sharpens fast flick entries
    const slowEntryPts = [
      { x: 0, y: 0, pressure: 0.62, speed: 0.8, pointerType: 'pen' },
      { x: 2, y: 0, pressure: 0.62, speed: 0.9, pointerType: 'pen' },
      { x: 4, y: 0, pressure: 0.62, speed: 1.0, pointerType: 'pen' },
      { x: 7, y: 0, pressure: 0.62, speed: 1.1, pointerType: 'pen' },
      { x: 10, y: 0, pressure: 0.62, speed: 1.2, pointerType: 'pen' }
    ];
    const fastEntryPts = [
      { x: 0, y: 0, pressure: 0.08, speed: 10.5, pointerType: 'pen' },
      { x: 16, y: 0, pressure: 0.25, speed: 9.8, pointerType: 'pen' },
      { x: 32, y: 0, pressure: 0.58, speed: 7.5, pointerType: 'pen' },
      { x: 46, y: 0, pressure: 0.65, speed: 5.2, pointerType: 'pen' },
      { x: 58, y: 0, pressure: 0.65, speed: 4.0, pointerType: 'pen' }
    ];
    assert.equal(computeDynamicExitTaper(fastEntryPts, 0, 'pen', true, null, 1.0, false), 0.86);
    assert.equal(computeDynamicExitTaper(fastEntryPts, 1, 'pen', true, null, 1.0, false), 0.94);
    const slowEntry0 = computeDynamicExitTaper(slowEntryPts, 0, 'pen', true, null, 1.0, true);
    const fastEntry0 = computeDynamicExitTaper(fastEntryPts, 0, 'pen', true, null, 1.0, true);
    const fastEntry1 = computeDynamicExitTaper(fastEntryPts, 1, 'pen', true, null, 1.0, true);
    assert.ok(slowEntry0 > 0.88, `slow firm entry should be fuller than static 0.86 (got ${slowEntry0})`);
    assert.ok(fastEntry0 < 0.60, `fast flick entry should taper sharper than static 0.86 (got ${fastEntry0})`);
    assert.ok(fastEntry1 > fastEntry0 && fastEntry1 < 0.86);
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

    drawIncrementalBatch(ctx, stroke, 1, 1, 0, 0, { useQuadCircleFill: false });

    // Closed ribbon live batch emits 1 unified closed curved outline
    assert.ok(paths.length >= 1);
    const polyOps = paths[0];
    const moveCount = polyOps.filter((o) => o.op === 'M').length;
    const curvedLineCount = polyOps.filter((o) => o.op === 'L').length;
    assert.equal(moveCount, 1, 'live incremental batch must emit 1 continuous closed polygon instead of N separate quads');
    assert.equal(polyOps[polyOps.length - 1].op, 'Z');

    // Disabling spline curves drops strictly back to unsubdivided linear outline
    paths.length = 0;
    drawIncrementalBatch(ctx, stroke, 1, 1, 0, 0, { enableSplineCurves: false, useQuadCircleFill: false });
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
    drawIncrementalBatch(ctx, straightStroke, 2, 1, 0, 0, { useQuadCircleFill: false });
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
    drawIncrementalBatch(ctx, turningStroke, 2, 1, 0, 0, { useQuadCircleFill: false });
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

    renderFullStroke(ctx, stroke, false, null, { platformFamily: 'desktop', defaultSmoothing: 0, useQuadCircleFill: false });
    assert.equal(paths.length, 1, 'smooth curve renderFullStroke should emit 1 unified closed polygon');
    assert.equal(paths[0].filter((o) => o.op === 'M').length, 1);
    assert.equal(paths[0][paths[0].length - 1].op, 'Z');

    // Freehand >1.2px arc subdivides cleanly at 0% smoothing while snapped shape (isShape=true) or enableSplineCurves=false stays linear
    const freehandLineCount = paths[0].filter((o) => o.op === 'L').length;
    assert.ok(freehandLineCount > 25, `freehand curve at 0% should subdivide smoothly (lineTo=${freehandLineCount})`);

    paths.length = 0;
    renderFullStroke(ctx, stroke, false, null, { platformFamily: 'desktop', defaultSmoothing: 0, enableSplineCurves: false, useQuadCircleFill: false });
    const noSplineLineCount = paths[0].filter((o) => o.op === 'L').length;
    assert.ok(noSplineLineCount < freehandLineCount, `enableSplineCurves=false must stay unsubdivided (${noSplineLineCount} < ${freehandLineCount})`);

    paths.length = 0;
    const shapeStroke = {
      ...stroke,
      isShape: true,
      points: stroke.points.map((p) => ({ ...p }))
    };
    renderFullStroke(ctx, shapeStroke, false, null, { platformFamily: 'desktop', defaultSmoothing: 0, useQuadCircleFill: false });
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
    renderFullStroke(ctx, { ...stroke, points: densePts }, false, null, { platformFamily: 'desktop', defaultSmoothing: 0, enableSplineCurves: true, useQuadCircleFill: false });
    const denseCurvedCount = paths[0].filter((o) => o.op === 'L').length;
    paths.length = 0;
    renderFullStroke(ctx, { ...stroke, points: densePts }, false, null, { platformFamily: 'desktop', defaultSmoothing: 0, enableSplineCurves: false, useQuadCircleFill: false });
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
        key: '12|50|auto|desktop|100|dw0',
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

  it('modulates pencil color intensity by local pressure, raises 100% alpha, and keeps live batch 100% consistent with pointerup', () => {
    const prevOffscreen = globalThis.OffscreenCanvas;
    class MockOffscreenCanvas {
      constructor(w, h) {
        this.width = w;
        this.height = h;
      }
      getContext() {
        return {
          createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData() {},
          clearRect() {},
          save() {},
          restore() {}
        };
      }
    }

    const createFallbackCtx = () => {
      const fills = [];
      let current = null;
      return {
        fills,
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        fillStyle: '#000',
        strokeStyle: '#000',
        save() {},
        restore() {},
        setTransform() {},
        beginPath() { current = { ops: [], rects: 0 }; },
        moveTo(x, y) { current?.ops.push(['M', Math.round(x * 100), Math.round(y * 100)]); },
        lineTo(x, y) { current?.ops.push(['L', Math.round(x * 100), Math.round(y * 100)]); },
        arc(x, y, r) { current?.ops.push(['A', Math.round(x * 100), Math.round(y * 100), Math.round(r * 100)]); },
        rect() { if (current) current.rects++; },
        closePath() { current?.ops.push(['Z']); },
        fill() {
          fills.push({
            alpha: Number(this.globalAlpha.toFixed(4)),
            opsLen: current?.ops.length || 0,
            rects: current?.rects || 0,
            ops: current?.ops || []
          });
        }
      };
    };

    const createStampCtx = () => {
      const dabs = [];
      let tx = 0;
      let ty = 0;
      let rects = 0;
      const stack = [];
      return {
        dabs,
        get rects() { return rects; },
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        fillStyle: '#000',
        strokeStyle: '#000',
        save() { stack.push({ tx, ty }); },
        restore() {
          const prev = stack.pop();
          if (prev) { tx = prev.tx; ty = prev.ty; }
        },
        setTransform() {},
        translate(x, y) { tx = x; ty = y; },
        rotate() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        arc() {},
        rect() { rects++; },
        closePath() {},
        fill() {},
        drawImage(_img, sx, sy, _sw, _sh, dx, dy, dw, dh) {
          dabs.push({
            x: tx || (dx + dw * 0.5),
            y: ty || (dy + dh * 0.5),
            sx, sy, dw, dh,
            alpha: this.globalAlpha
          });
        }
      };
    };

    const variedPencilStroke = {
      tool: 'pencil',
      color: '#1e293b',
      size: 6,
      opacity: 1.0,
      style: 'solid',
      smoothing: 0,
      points: [
        { x: 10, y: 20, pressure: 0.12, tiltX: 0, tiltY: 0 },
        { x: 35, y: 24, pressure: 0.35, tiltX: 0, tiltY: 0 },
        { x: 60, y: 32, pressure: 0.72, tiltX: 0, tiltY: 0 },
        { x: 85, y: 40, pressure: 0.94, tiltX: 0, tiltY: 0 }
      ]
    };

    // 1. Headless fallback path stays 100% consistent between live and pointerup with zero glitter rects
    const liveCtx = createFallbackCtx();
    drawIncrementalBatch(liveCtx, variedPencilStroke, 1, 1, 0, 0);
    const finalCtx = createFallbackCtx();
    renderFullStroke(finalCtx, variedPencilStroke, false, null, {
      platformFamily: 'desktop',
      defaultSmoothing: 0,
      enablePostSmoothing: false
    });
    assert.deepEqual(liveCtx.fills, finalCtx.fills, 'live pencil fallback must match final renderFullStroke bit-for-bit');
    assert.equal(finalCtx.fills.every((f) => f.rects === 0), true, 'pencil must not emit scattered rect confetti');

    // 2. Stamp-atlas path modulates dab alpha continuously with pressure, keeps rich 100% density, and elongates on tilt
    globalThis.OffscreenCanvas = MockOffscreenCanvas;
    try {
      const stampCtx = createStampCtx();
      renderFullStroke(stampCtx, variedPencilStroke, false, null, {
        platformFamily: 'desktop',
        defaultSmoothing: 0,
        enablePostSmoothing: false
      });
      assert.equal(stampCtx.rects, 0, 'stamp pencil must not emit scattered rect confetti');
      assert.ok(stampCtx.dabs.length >= 12, `expected rich stamp dab coverage, got ${stampCtx.dabs.length}`);
      const firstMean = stampCtx.dabs.slice(0, 4).reduce((s, d) => s + d.alpha, 0) / 4;
      const lastMean = stampCtx.dabs.slice(-4).reduce((s, d) => s + d.alpha, 0) / 4;
      assert.ok(lastMean > firstMean * 1.35, `expected firm end dabs (${lastMean}) darker than light start (${firstMean})`);

      const firmCtx = createStampCtx();
      renderFullStroke(firmCtx, {
        ...variedPencilStroke,
        points: variedPencilStroke.points.map((p) => ({ ...p, pressure: 0.95 }))
      }, false, null, { platformFamily: 'desktop', defaultSmoothing: 0, enablePostSmoothing: false });
      const firmMean = firmCtx.dabs.reduce((s, d) => s + d.alpha, 0) / firmCtx.dabs.length;
      assert.ok(firmMean >= 0.45, `expected richer 100% firm pencil dab alpha >= 0.45, got ${firmMean.toFixed(3)}`);

      const tiltedCtx = createStampCtx();
      renderFullStroke(tiltedCtx, {
        ...variedPencilStroke,
        points: variedPencilStroke.points.map((p) => ({ ...p, pressure: 0.75, tiltX: 55, tiltY: 15 }))
      }, false, null, { platformFamily: 'desktop', defaultSmoothing: 0, enablePostSmoothing: false });
      assert.ok(tiltedCtx.dabs.length > 0 && tiltedCtx.dabs[0].dw > tiltedCtx.dabs[0].dh * 1.25, 'tilted pencil shading elongates dabs');
    } finally {
      globalThis.OffscreenCanvas = prevOffscreen;
    }
  });

  it('splits cumulativeOverlap strokes on back-and-forth passes for both pencil and highlighter', () => {
    const backAndForthPts = [
      { x: 10, y: 40, pressure: 0.6 },
      { x: 35, y: 40, pressure: 0.6 },
      { x: 60, y: 40, pressure: 0.6 },
      { x: 85, y: 40, pressure: 0.6 },
      { x: 60, y: 41, pressure: 0.6 },
      { x: 35, y: 41, pressure: 0.6 },
      { x: 10, y: 41, pressure: 0.6 }
    ];

    const createCtx = () => {
      const draws = [];
      let current = null;
      return {
        draws,
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        fillStyle: '#000',
        strokeStyle: '#000',
        lineCap: 'round',
        lineJoin: 'round',
        lineWidth: 1,
        save() {},
        restore() {},
        setTransform() {},
        setLineDash() {},
        getTransform() { return { a: 1, b: 0 }; },
        beginPath() { current = { ops: 0, rects: 0 }; },
        moveTo() { if (current) current.ops++; },
        lineTo() { if (current) current.ops++; },
        arc() { if (current) current.ops++; },
        rect() { if (current) current.rects++; },
        closePath() { if (current) current.ops++; },
        fill() {
          draws.push({ kind: 'fill', gco: this.globalCompositeOperation, alpha: Number(this.globalAlpha.toFixed(3)), rects: current?.rects || 0 });
        },
        stroke() {
          draws.push({ kind: 'stroke', gco: this.globalCompositeOperation, alpha: Number(this.globalAlpha.toFixed(3)) });
        }
      };
    };

    // Highlighter with cumulativeOverlap=false draws 1 stroke pass (both live and final)
    const uniformHl = { tool: 'highlighter', color: '#FFEB3B', size: 4, opacity: 0.35, style: 'solid', points: backAndForthPts };
    const uLive = createCtx();
    drawIncrementalBatch(uLive, uniformHl, 1, 1, 0, 0);
    assert.equal(uLive.draws.length, 1);

    const uFinal = createCtx();
    renderFullStroke(uFinal, uniformHl, false, null);
    assert.equal(uFinal.draws.length, 1);
    assert.equal(uFinal.draws[0].gco, 'multiply');

    // Highlighter with cumulativeOverlap=true draws 2 passes with multiply & user opacity in BOTH live and final
    const cumulHl = { ...uniformHl, cumulativeOverlap: true };
    const cLive = createCtx();
    drawIncrementalBatch(cLive, cumulHl, 1, 1, 0, 0);
    assert.equal(cLive.draws.length, 2);
    assert.equal(cLive.draws[0].gco, 'multiply');
    assert.equal(cLive.draws[0].alpha, 0.35);
    assert.equal(cLive.draws[1].alpha, 0.35);

    const cFinal = createCtx();
    renderFullStroke(cFinal, cumulHl, false, null);
    assert.equal(cFinal.draws.length, 2);
    assert.equal(cFinal.draws[0].gco, 'multiply');
    assert.equal(cFinal.draws[0].alpha, 0.35);

    // Pencil uses the natural stamp-atlas engine and no longer splits into extra passes for cumulativeOverlap
    const basePencil = { tool: 'pencil', color: '#1e293b', size: 5, opacity: 1.0, style: 'solid', smoothing: 0, points: backAndForthPts };
    const pUniformCtx = createCtx();
    renderFullStroke(pUniformCtx, basePencil, false, null, { platformFamily: 'desktop', defaultSmoothing: 0, enablePostSmoothing: false });
    const pUniformFills = pUniformCtx.draws.filter(d => d.kind === 'fill' && d.rects === 0);
    assert.equal(pUniformFills.length, 1);

    const pCumulCtx = createCtx();
    renderFullStroke(pCumulCtx, { ...basePencil, cumulativeOverlap: true }, false, null, { platformFamily: 'desktop', defaultSmoothing: 0, enablePostSmoothing: false });
    const pCumulFills = pCumulCtx.draws.filter(d => d.kind === 'fill' && d.rects === 0);
    assert.equal(pCumulFills.length, pUniformFills.length);
  });

  it('culls off-tile pencil ribbon segments cleanly when clipRect is passed and emits zero glitter rects', () => {
    const pts = [];
    for (let i = 0; i <= 20; i++) {
      pts.push({ x: 20 + i * 30, y: 80, pressure: 0.55, tiltX: 20, tiltY: 0 });
    }
    const longPencil = {
      tool: 'pencil',
      color: '#1e293b',
      size: 6,
      opacity: 1,
      style: 'solid',
      smoothing: 0,
      points: pts
    };

    const makeCountingCtx = () => {
      let pathOps = 0;
      let rectOps = 0;
      let fillCalls = 0;
      return {
        get pathOps() { return pathOps; },
        get rectOps() { return rectOps; },
        get fillCalls() { return fillCalls; },
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        fillStyle: '#000',
        strokeStyle: '#000',
        save() {},
        restore() {},
        setTransform() {},
        beginPath() {},
        moveTo() { pathOps++; },
        lineTo() { pathOps++; },
        arc() { pathOps++; },
        rect() { rectOps++; },
        closePath() {},
        fill() { fillCalls++; }
      };
    };

    const fullCtx = makeCountingCtx();
    renderFullStroke(fullCtx, longPencil, false, null, {
      platformFamily: 'desktop',
      defaultSmoothing: 0,
      enablePostSmoothing: false
    });

    const clippedCtx = makeCountingCtx();
    renderFullStroke(clippedCtx, longPencil, false, null, {
      platformFamily: 'desktop',
      defaultSmoothing: 0,
      enablePostSmoothing: false,
      clipRect: { x: 0, y: 0, w: 256, h: 256 }
    });

    const farEmptyCtx = makeCountingCtx();
    renderFullStroke(farEmptyCtx, longPencil, false, null, {
      platformFamily: 'desktop',
      defaultSmoothing: 0,
      enablePostSmoothing: false,
      clipRect: { x: 512, y: 512, w: 256, h: 256 }
    });

    assert.equal(fullCtx.rectOps, 0, 'pencil must not emit external flake/glitter rects');
    assert.ok(clippedCtx.pathOps > 0 && clippedCtx.pathOps < fullCtx.pathOps * 0.65, `expected clipped contour ops (${clippedCtx.pathOps}) << full (${fullCtx.pathOps})`);
    assert.equal(farEmptyCtx.fillCalls, 0, 'far disjoint tile clip must skip all pencil ribbon draws');
  });

  it('applies extra internal width smoothing pass on pen/marker strokes captured in zoom-out without altering 1x behavior', () => {
    const ripplePts = [];
    for (let i = 0; i < 16; i++) {
      ripplePts.push({
        x: 20 + i * 8,
        y: 60 + Math.sin(i * 0.3) * 4,
        pressure: 0.5 + (i % 2 === 0 ? 0.08 : -0.08),
        tiltX: 0,
        tiltY: 0,
        speed: 1.5,
        pointerType: 'pen'
      });
    }
    const widthRippleEnergy = (widths) => {
      let acc = 0;
      for (let i = 3; i < widths.length - 5; i++) {
        const d2 = widths[i + 1] - 2 * widths[i] + widths[i - 1];
        acc += d2 * d2;
      }
      return acc;
    };

    const res1x = computeFullStrokePointsAndWidths({
      tool: 'pen',
      size: 4,
      smoothing: 0,
      captureScale: 1.0,
      points: ripplePts.map((p) => ({ ...p }))
    }, 'desktop', 0, { enablePostSmoothing: false });

    const resZoomOut = computeFullStrokePointsAndWidths({
      tool: 'pen',
      size: 4,
      smoothing: 0,
      captureScale: 0.45,
      points: ripplePts.map((p) => ({ ...p }))
    }, 'desktop', 0, { enablePostSmoothing: false });

    assert.ok(
      widthRippleEnergy(resZoomOut.widths) < widthRippleEnergy(res1x.widths) * 0.55,
      `zoom-out widths should have less micro-ripple (${widthRippleEnergy(resZoomOut.widths)} vs ${widthRippleEnergy(res1x.widths)})`
    );
  });

  it('keeps postBaked strokes immune to legacy optimization while applying legacySmoothingStrength 1:1 on unbaked strokes', () => {
    const wavePts = [];
    for (let i = 0; i <= 16; i++) {
      wavePts.push({
        x: 20 + i * 10,
        y: 80 + Math.sin(i * 0.5) * 8 + (i > 0 && i < 16 ? (i % 2 === 0 ? 1.8 : -1.8) : 0),
        pressure: 0.5,
        tiltX: 0,
        tiltY: 0,
        speed: 1.5,
        pointerType: 'pen',
        timeStamp: 1000 + i * 16.67
      });
    }

    const bakedStroke = {
      tool: 'pen',
      size: 4,
      smoothing: 0,
      postBaked: true,
      points: wavePts.map((p) => ({ ...p }))
    };
    const bakedOn = computeFullStrokePointsAndWidths(bakedStroke, 'desktop', 0, {
      enablePostSmoothing: true,
      legacySmoothingStrength: 75
    });
    assert.equal(bakedOn.renderPts, bakedStroke.points, 'postBaked strokes must stay untouched by legacy optimization');

    const legacyStroke = {
      tool: 'pen',
      size: 4,
      smoothing: 0,
      points: wavePts.map((p) => ({ ...p }))
    };
    const legacyOff = computeFullStrokePointsAndWidths(legacyStroke, 'desktop', 0, {
      enablePostSmoothing: false,
      legacySmoothingStrength: 35
    });
    assert.equal(legacyOff.renderPts, legacyStroke.points);

    const legacyOn35 = computeFullStrokePointsAndWidths(legacyStroke, 'desktop', 0, {
      enablePostSmoothing: true,
      legacySmoothingStrength: 35
    });
    assert.equal(legacyOn35.smoothness, 0.35);
    assert.notEqual(legacyOn35.renderPts, legacyStroke.points);
    assert.equal(legacyStroke.postBaked, undefined);

    const explicit35 = computeFullStrokePointsAndWidths({
      tool: 'pen',
      size: 4,
      smoothing: 0.35,
      points: wavePts.map((p) => ({ ...p }))
    }, 'desktop', 0, {
      enablePostSmoothing: true,
      legacySmoothingStrength: 0
    });
    assert.deepEqual(
      legacyOn35.renderPts.map((p) => [p.x, p.y]),
      explicit35.renderPts.map((p) => [p.x, p.y]),
      'legacySmoothingStrength=35 must match exact 35% tool post-smoothing scale'
    );
  });

  it('governs unbaked legacy strokes without saved smoothing 100% via legacySmoothingStrength, ignoring defaultSmoothing', () => {
    const wavePts = [];
    for (let i = 0; i <= 16; i++) {
      wavePts.push({
        x: 20 + i * 10,
        y: 80 + Math.sin(i * 0.5) * 8 + (i > 0 && i < 16 ? (i % 2 === 0 ? 1.8 : -1.8) : 0),
        pressure: 0.5,
        tiltX: 0,
        tiltY: 0,
        speed: 1.5,
        pointerType: 'pen',
        timeStamp: 1000 + i * 16.67
      });
    }

    const noSmoothingStroke = {
      tool: 'pen',
      size: 4,
      points: wavePts.map((p) => ({ ...p }))
    };

    const resAt35 = computeFullStrokePointsAndWidths(noSmoothingStroke, 'desktop', 0.85, {
      enablePostSmoothing: true,
      legacySmoothingStrength: 35
    });
    assert.equal(resAt35.smoothness, 0.35);
    assert.notEqual(resAt35.renderPts, noSmoothingStroke.points);

    const resAt0 = computeFullStrokePointsAndWidths(noSmoothingStroke, 'desktop', 0.85, {
      enablePostSmoothing: true,
      legacySmoothingStrength: 0
    });
    assert.equal(resAt0.smoothness, 0);
    assert.equal(resAt0.renderPts, noSmoothingStroke.points, 'legacySmoothingStrength=0 must keep raw points even with high defaultSmoothing');

    const resDisabled = computeFullStrokePointsAndWidths(noSmoothingStroke, 'desktop', 0.85, {
      enablePostSmoothing: false,
      legacySmoothingStrength: 75
    });
    assert.equal(resDisabled.smoothness, 0);
    assert.equal(resDisabled.renderPts, noSmoothingStroke.points);

    const resDefaultFallback = computeFullStrokePointsAndWidths(noSmoothingStroke, 'desktop', 0.85, {
      enablePostSmoothing: true
    });
    assert.equal(resDefaultFallback.smoothness, 0.35);
    assert.deepEqual(
      resDefaultFallback.renderPts.map((p) => [p.x, p.y]),
      resAt35.renderPts.map((p) => [p.x, p.y])
    );
  });

  it('prevents self-intersecting ribbon knots on dense jittery iOS pencil strokes with smoothing=0', () => {
    const polys = [];
    let current = null;
    const ctx = {
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      fillStyle: '#000',
      strokeStyle: '#000',
      save() {},
      restore() {},
      setTransform() {},
      beginPath() { current = { pts: [], rects: 0 }; },
      moveTo(x, y) { current?.pts.push({ x, y }); },
      lineTo(x, y) { current?.pts.push({ x, y }); },
      arc() {},
      rect() { if (current) current.rects++; },
      closePath() {},
      fill() { if (current && current.rects === 0 && current.pts.length >= 4) polys.push(current.pts); }
    };

    const pts = [];
    for (let i = 0; i <= 80; i++) {
      const wobble = (i % 3 === 0 ? 0.35 : (i % 2 === 0 ? -0.35 : 0.05));
      pts.push({ x: 20 + i * 0.7, y: 60 + wobble, pressure: 0.65, tiltX: 0, tiltY: 0 });
    }
    pts.push({ x: 76, y: 95, pressure: 0.65, tiltX: 0, tiltY: 0 });

    renderFullStroke(ctx, {
      tool: 'pencil',
      color: '#1e293b',
      size: 10,
      opacity: 1,
      style: 'solid',
      smoothing: 0,
      points: pts
    }, false, null, { platformFamily: 'ios', defaultSmoothing: 0, enablePostSmoothing: false });

    assert.ok(polys.length >= 1, 'expected at least one pencil ribbon contour');
    const poly = polys[0];
    let selfIntersections = 0;
    for (let i = 0; i < poly.length - 1; i++) {
      const a = poly[i], b = poly[i + 1];
      const abx = b.x - a.x, aby = b.y - a.y;
      if (abx * abx + aby * aby < 1e-6) continue;
      for (let j = i + 2; j < poly.length - 1; j++) {
        const c = poly[j], d = poly[j + 1];
        const cdx = d.x - c.x, cdy = d.y - c.y;
        if (cdx * cdx + cdy * cdy < 1e-6) continue;
        const denom = abx * cdy - aby * cdx;
        if (Math.abs(denom) <= 1e-9) continue;
        const acx = c.x - a.x, acy = c.y - a.y;
        const u = (acx * cdy - acy * cdx) / denom;
        const v = (acx * aby - acy * abx) / denom;
        if (u > 1e-3 && u < 1 - 1e-3 && v > 1e-3 && v < 1 - 1e-3) {
          selfIntersections++;
        }
      }
    }
    assert.equal(selfIntersections, 0, `expected 0 self-intersections in pencil ribbon, got ${selfIntersections}`);
  });

  it('prevents self-intersecting ribbon knots on dense 240Hz noisy iOS cursive pencil loops at smoothing=0.35 with post-smoothing disabled', () => {
    const polys = [];
    let current = null;
    const ctx = {
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      fillStyle: '#000',
      strokeStyle: '#000',
      save() {},
      restore() {},
      setTransform() {},
      beginPath() { current = { pts: [], rects: 0 }; },
      moveTo(x, y) { current?.pts.push({ x, y }); },
      lineTo(x, y) { current?.pts.push({ x, y }); },
      arc() {},
      rect() { if (current) current.rects++; },
      closePath() {},
      fill() { if (current && current.rects === 0 && current.pts.length >= 4) polys.push(current.pts); }
    };

    const pts = [];
    for (let i = 0; i <= 150; i++) {
      const t = i / 150;
      const a = t * Math.PI * 3.8;
      const jitX = i % 5 === 0 ? -0.45 : (i % 3 === 0 ? 0.35 : 0);
      const jitY = i % 4 === 0 ? 0.42 : -0.22;
      pts.push({
        x: 30 + t * 85 + Math.cos(a) * 14 + jitX,
        y: 80 - Math.sin(a) * 24 + jitY,
        pressure: 0.65,
        tiltX: 15,
        tiltY: 5
      });
    }

    renderFullStroke(ctx, {
      tool: 'pencil',
      color: '#1e293b',
      size: 9,
      opacity: 1,
      style: 'solid',
      smoothing: 0.35,
      points: pts
    }, false, null, { platformFamily: 'ios', defaultSmoothing: 0.35, enablePostSmoothing: false });

    assert.ok(polys.length >= 1);
    const poly = polys[0];
    let localSelfIntersections = 0;
    for (let i = 0; i < poly.length - 1; i++) {
      const a = poly[i], b = poly[i + 1];
      const abx = b.x - a.x, aby = b.y - a.y;
      if (abx * abx + aby * aby < 1e-6) continue;
      for (let j = i + 2; j < poly.length - 1; j++) {
        if (Math.min(j - i, poly.length - (j - i)) > 28) continue;
        const c = poly[j], d = poly[j + 1];
        const cdx = d.x - c.x, cdy = d.y - c.y;
        if (cdx * cdx + cdy * cdy < 1e-6) continue;
        const denom = abx * cdy - aby * cdx;
        if (Math.abs(denom) <= 1e-9) continue;
        const acx = c.x - a.x, acy = c.y - a.y;
        const u = (acx * cdy - acy * cdx) / denom;
        const v = (acx * aby - acy * abx) / denom;
        if (u > 1e-3 && u < 1 - 1e-3 && v > 1e-3 && v < 1 - 1e-3) {
          localSelfIntersections++;
        }
      }
    }
    assert.equal(localSelfIntersections, 0, `expected 0 local self-intersections on noisy iOS cursive pencil loops, got ${localSelfIntersections}`);
  });

  it('prevents swallowtails on thick 240Hz iOS pen arcs and avoids spurious sharpCaps on smooth wavy curves while retaining true hairpins', () => {
    const arcPts = [];
    for (let i = 0; i <= 140; i++) {
      const t = (i / 140) * Math.PI * 1.4;
      arcPts.push({
        x: 120 + Math.cos(t) * 28 + (i % 5 === 0 ? -0.35 : 0.15),
        y: 120 + Math.sin(t) * 26 + (i % 4 === 0 ? 0.30 : -0.12),
        pressure: 0.55
      });
    }

    for (const size of [8, 12, 16]) {
      const widths = new Float32Array(arcPts.length).fill(size);
      const geom = buildContinuousInkRibbonGeometry(arcPts, widths, 0, 'ios', 0.30);
      assert.ok(geom && geom.outline && geom.outline.length >= 8);
      let hits = 0;
      const n = geom.outline.length;
      for (let i = 0; i < n; i++) {
        const ax = geom.outline[i].x, ay = geom.outline[i].y;
        const bx = geom.outline[(i + 1) % n].x, by = geom.outline[(i + 1) % n].y;
        if (Math.hypot(bx - ax, by - ay) < 1e-4) continue;
        for (let j = i + 2; j < n; j++) {
          if (i === 0 && j === n - 1) continue;
          const cx = geom.outline[j].x, cy = geom.outline[j].y;
          const dx = geom.outline[(j + 1) % n].x, dy = geom.outline[(j + 1) % n].y;
          if (Math.hypot(dx - cx, dy - cy) < 1e-4) continue;
          const abx = bx - ax, aby = by - ay, cdx = dx - cx, cdy = dy - cy;
          const den = abx * cdy - aby * cdx;
          if (Math.abs(den) <= 1e-9) continue;
          const acx = cx - ax, acy = cy - ay;
          const u = (acx * cdy - acy * cdx) / den;
          const v = (acx * aby - acy * abx) / den;
          if (u > 1e-4 && u < 1 - 1e-4 && v > 1e-4 && v < 1 - 1e-4) hits++;
        }
      }
      assert.equal(hits, 0, `expected 0 contour self-intersections for thick iOS pen size=${size}, got ${hits}`);
    }

    const wavyPts = [];
    for (let i = 0; i <= 120; i++) {
      const t = (i / 120) * Math.PI * 3.5;
      wavyPts.push({ x: 80 + t * 28, y: 200 + Math.sin(t) * 24, pressure: 0.65 });
    }
    const wavyWidths = new Float32Array(wavyPts.length).fill(18);
    const wavyGeom = buildContinuousInkRibbonGeometry(wavyPts, wavyWidths, 0, 'ios', 0.30);
    assert.equal(wavyGeom.sharpCaps.length, 0, 'smooth wavy curve must not emit spurious sharpCaps blobs');

    const hairpinPts = [
      { x: 40, y: 100, pressure: 0.7 },
      { x: 100, y: 100, pressure: 0.7 },
      { x: 42, y: 103, pressure: 0.7 }
    ];
    const hairpinWidths = new Float32Array(hairpinPts.length).fill(10);
    const hairpinGeom = buildContinuousInkRibbonGeometry(hairpinPts, hairpinWidths, 0, 'ios', 0.30, null, { enableSplineCurves: false });
    assert.ok(hairpinGeom.sharpCaps.length >= 1, 'genuine tight hairpin turn must retain round corner cap');
  });

  it('keeps inner counters hollow on small handwritten pencil "o" loops', () => {
    const prevOffscreen = globalThis.OffscreenCanvas;
    class MockOffscreenCanvas {
      constructor(w, h) {
        this.width = w;
        this.height = h;
      }
      getContext() {
        return {
          createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData() {},
          clearRect() {},
          save() {},
          restore() {}
        };
      }
    }

    const dabs = [];
    let tx = 0;
    let ty = 0;
    const stack = [];
    const ctx = {
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      fillStyle: '#000',
      strokeStyle: '#000',
      save() { stack.push({ tx, ty }); },
      restore() {
        const prev = stack.pop();
        if (prev) { tx = prev.tx; ty = prev.ty; }
      },
      setTransform() {},
      translate(x, y) { tx = x; ty = y; },
      rotate() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      rect() {},
      closePath() {},
      fill() {},
      drawImage(_img, _sx, _sy, _sw, _sh, dx, dy, dw, dh) {
        dabs.push({ x: tx || (dx + dw * 0.5), y: ty || (dy + dh * 0.5), r: Math.max(dw, dh) * 0.5 });
      }
    };

    const cx = 120;
    const cy = 120;
    const rx = 7.0;
    const ry = 8.5;
    const pts = [];
    for (let i = 0; i <= 26; i++) {
      const a = -Math.PI * 0.45 + (i / 26) * Math.PI * 2.02;
      pts.push({
        x: cx + Math.cos(a) * rx,
        y: cy + Math.sin(a) * ry,
        pressure: 0.65,
        tiltX: 12,
        tiltY: 4
      });
    }

    globalThis.OffscreenCanvas = MockOffscreenCanvas;
    try {
      renderFullStroke(ctx, {
        tool: 'pencil',
        color: '#1e293b',
        size: 3.2,
        opacity: 1,
        style: 'solid',
        smoothing: 0.35,
        points: pts
      }, false, null, { platformFamily: 'ios', defaultSmoothing: 0.35, enablePostSmoothing: false });
    } finally {
      globalThis.OffscreenCanvas = prevOffscreen;
    }

    assert.ok(dabs.length >= 12, `expected pencil stamp dabs around "o" perimeter, got ${dabs.length}`);
    const centerCovered = dabs.some(d => Math.hypot(d.x - cx, d.y - cy) < d.r * 0.85);
    assert.equal(centerCovered, false, 'small handwritten pencil "o" must keep an open hollow interior counter');
  });

  it('draws raw point-to-point polylines and vertex markers in renderFullStroke and drawIncrementalBatch when disableVisualFilters is true', () => {
    const rawPts = [
      { x: 20, y: 40, pressure: 0.3 },
      { x: 38, y: 22, pressure: 0.7 },
      { x: 58, y: 48, pressure: 0.5 },
      { x: 84, y: 25, pressure: 0.9 }
    ];

    const recordCtx = () => {
      const ops = { linePaths: [], arcs: [], fills: 0 };
      let activeLine = null;
      return {
        ops,
        ctx: {
          globalCompositeOperation: 'source-over',
          globalAlpha: 1,
          fillStyle: '#000',
          strokeStyle: '#000',
          lineWidth: 1,
          lineCap: 'butt',
          lineJoin: 'miter',
          save() {},
          restore() {},
          setTransform() {},
          setLineDash() {},
          beginPath() { activeLine = []; },
          moveTo(x, y) { activeLine?.push({ x, y }); },
          lineTo(x, y) { activeLine?.push({ x, y }); },
          arc(x, y, r) { ops.arcs.push({ x, y, r }); },
          closePath() {},
          stroke() { if (activeLine && activeLine.length >= 2) ops.linePaths.push(activeLine); },
          fill() { ops.fills++; }
        }
      };
    };

    const stroke = {
      tool: 'pen',
      color: '#0f172a',
      size: 6,
      opacity: 1,
      style: 'solid',
      smoothing: 0.75,
      points: rawPts
    };

    const fullRec = recordCtx();
    renderFullStroke(fullRec.ctx, stroke, false, null, { disableVisualFilters: true });
    assert.equal(fullRec.ops.linePaths.length, 1, 'raw mode should stroke a single 1:1 point-to-point polyline');
    assert.deepEqual(
      fullRec.ops.linePaths[0],
      rawPts.map(p => ({ x: p.x, y: p.y })),
      'raw polyline vertices must match stroke.points without spline or smoothing shifts'
    );
    assert.equal(fullRec.ops.arcs.length, rawPts.length * 2, 'each raw vertex should draw halo + inner marker arc');
    for (let i = 0; i < rawPts.length; i++) {
      assert.equal(fullRec.ops.arcs[i].x, rawPts[i].x);
      assert.equal(fullRec.ops.arcs[i].y, rawPts[i].y);
      assert.equal(fullRec.ops.arcs[rawPts.length + i].x, rawPts[i].x);
      assert.equal(fullRec.ops.arcs[rawPts.length + i].y, rawPts[i].y);
    }

    const incRec = recordCtx();
    drawIncrementalBatch(incRec.ctx, stroke, 1, 1, 0, 0, { disableVisualFilters: true });
    assert.equal(incRec.ops.linePaths.length, 1);
    assert.deepEqual(incRec.ops.linePaths[0], rawPts.map(p => ({ x: p.x, y: p.y })));
    assert.equal(incRec.ops.arcs.length, rawPts.length * 2);
    for (let i = 0; i < rawPts.length; i++) {
      assert.equal(incRec.ops.arcs[i].x, rawPts[i].x);
      assert.equal(incRec.ops.arcs[i].y, rawPts[i].y);
      assert.equal(incRec.ops.arcs[rawPts.length + i].x, rawPts[i].x);
      assert.equal(incRec.ops.arcs[rawPts.length + i].y, rawPts[i].y);
    }
  });

  it('produces zero local contour knots on noisy 240Hz iOS cursive strokes even with post-smoothing disabled, for both pen and pencil', () => {
    const caps = { refreshTier: 'promotion', pointerMedianDtMs: 4.17 };
    const minDist = resolvePreprocessDedupThreshold(iosProfile, caps, {
      scale: 1.0,
      decoupleZoom: true,
      enableDedup: true,
      physicalDensityRatio: 1.38
    });
    const reboundDist = resolvePreprocessReboundThreshold(iosProfile, caps, {
      scale: 1.0,
      decoupleZoom: true,
      enableDedup: true,
      physicalDensityRatio: 1.38
    });

    const rawNoisyWave = [];
    for (let i = 0; i <= 140; i++) {
      const t = i / 140;
      const bounceX = i % 4 === 1 ? -1.45 : (i % 4 === 3 ? 0.95 : 0);
      const bounceY = i % 3 === 1 ? 1.15 : (i % 3 === 2 ? -0.95 : 0);
      rawNoisyWave.push({
        x: 100 + t * 95 + bounceX,
        y: 120 + Math.sin(t * Math.PI * 3.0) * 18 + bounceY,
        pressure: 0.48 + 0.08 * Math.sin(t * 6),
        tiltX: 12,
        tiltY: 4,
        pointerType: 'pen',
        timeStamp: 1000 + i * 4.17
      });
    }

    const anchor = copyRawAnchorPoint({}, rawNoisyWave[0]);
    const committed = [{ ...rawNoisyWave[0] }];
    const pipe = createLiveFilter({
      initialPoint: rawNoisyWave[0],
      platform: 'ios',
      caps,
      physicalDensityRatio: 1.38,
      committedPoints: committed
    });
    const cfg = normalizeInkPipelineConfig();
    for (let i = 1; i < rawNoisyWave.length; i++) {
      const prep = preprocessInputBatch([{ ...rawNoisyWave[i] }], {
        lastRawAnchor: anchor,
        minDist,
        reboundDist,
        enableDedup: true,
        enableCentroidMerge: true
      });
      for (const p of prep) {
        copyRawAnchorPoint(anchor, p);
        const out = pipe.ingestSample(p, {
          stabilization: 0.30,
          scale: 1.0,
          physicalDensityRatio: 1.38,
          pipelineConfig: cfg
        });
        if (out) committed.push(out);
      }
    }

    const countHits = (poly) => {
      if (!poly || poly.length < 4) return 0;
      let hits = 0;
      const n = poly.length;
      for (let i = 0; i < n; i++) {
        const ax = poly[i].x, ay = poly[i].y;
        const bx = poly[(i + 1) % n].x, by = poly[(i + 1) % n].y;
        if (Math.hypot(bx - ax, by - ay) < 1e-4) continue;
        for (let j = i + 2; j < n; j++) {
          if (i === 0 && j === n - 1) continue;
          const cx = poly[j].x, cy = poly[j].y;
          const dx = poly[(j + 1) % n].x, dy = poly[(j + 1) % n].y;
          if (Math.hypot(dx - cx, dy - cy) < 1e-4) continue;
          const abx = bx - ax, aby = by - ay, cdx = dx - cx, cdy = dy - cy;
          const den = abx * cdy - aby * cdx;
          if (Math.abs(den) <= 1e-9) continue;
          const acx = cx - ax, acy = cy - ay;
          const u = (acx * cdy - acy * cdx) / den;
          const v = (acx * aby - acy * abx) / den;
          if (u > 1e-4 && u < 1 - 1e-4 && v > 1e-4 && v < 1 - 1e-4) hits++;
        }
      }
      return hits;
    };

    // 1) Post-smoothing OFF (`smoothing: 0`)
    const geom0 = buildContinuousInkRibbonGeometry(
      committed,
      new Float32Array(committed.length).fill(8),
      0,
      'ios',
      0.30,
      caps,
      { physicalDensityRatio: 1.38 }
    );
    assert.equal(countHits(geom0.outline), 0, 'expected 0 pen contour knots at post-smoothing=0 on 240Hz iOS wave');
    assert.ok(geom0.sharpCaps.length <= 2, `unsmoothed 240Hz synthetic bounce wave should emit at most minimal clean caps (got ${geom0.sharpCaps.length})`);

    // 2) Post-smoothing ON (`smoothing: 0.35`)
    const smPts = computePostSmoothedPoints(committed, {
      smoothness: 0.35,
      algorithm: 'auto',
      platform: 'ios',
      captureScale: 1.0,
      physicalDensityRatio: 1.38
    });
    const geomSm = buildContinuousInkRibbonGeometry(
      smPts,
      new Float32Array(smPts.length).fill(8),
      0.35,
      'ios',
      0.30,
      caps,
      { physicalDensityRatio: 1.38 }
    );
    assert.equal(countHits(geomSm.outline), 0, 'expected 0 pen contour knots at post-smoothing=0.35 on 240Hz iOS wave');
    assert.equal(geomSm.sharpCaps.length, 0);

    // 3) Pencil graphite output on the same committed iOS 240Hz trace
    let pArcs = 0;
    let pRects = 0;
    let pFills = 0;
    const pCtx = {
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      fillStyle: '#000',
      save() {},
      restore() {},
      setTransform() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() { pArcs++; },
      rect() { pRects++; },
      closePath() {},
      fill() { pFills++; }
    };
    renderFullStroke(pCtx, {
      tool: 'pencil',
      color: '#1e293b',
      size: 6,
      opacity: 1,
      style: 'solid',
      smoothing: 0,
      points: committed
    }, false, null, { platformFamily: 'ios', caps, physicalDensityRatio: 1.38, enablePostSmoothing: false });
    assert.equal(pFills, 1, 'pencil fallback draws a single clean fill without ribbon knots');
    assert.equal(pRects, 0, 'pencil must not emit glitter rects on 240Hz iOS wave');
    assert.ok(pArcs >= committed.length, 'pencil fallback covers every spine station cleanly');
  });

  it('reuses non-enumerable _liveDisplayPts in drawIncrementalBatch across rolling tail slices (fromIdx > 1)', () => {
    const pts = [];
    for (let i = 0; i < 20; i++) {
      pts.push({ x: 20 + i * 12, y: 100, pressure: 0.5, pointerType: 'pen' });
    }
    const displaced = pts.map((p, idx) => (idx >= 12 && idx <= 18 ? { ...p, y: 120 } : { ...p }));
    const stroke = {
      tool: 'pen',
      color: '#111111',
      size: 4,
      opacity: 1,
      style: 'solid',
      smoothing: 0.5,
      points: pts
    };
    setNonEnumerable(stroke, '_liveDisplayPts', displaced);

    const captureYs = (extraOpts = {}) => {
      const ys = [];
      const ctx = {
        save() {},
        restore() {},
        setTransform() {},
        setLineDash() {},
        beginPath() {},
        moveTo(_x, y) { ys.push(y); },
        lineTo(_x, y) { ys.push(y); },
        arc() {},
        closePath() {},
        fill() {}
      };
      drawIncrementalBatch(ctx, stroke, 12, 1, 0, 0, { enableSplineCurves: false, ...extraOpts });
      return ys;
    };

    const cachedYs = captureYs();
    assert.ok(cachedYs.some((y) => Math.abs(y - 120) < 4), 'drawIncrementalBatch must render using _liveDisplayPts even for fromIdx > 1');

    const rawYs = captureYs({ ignoreLiveDisplayCache: true });
    assert.ok(rawYs.every((y) => Math.abs(y - 100) < 4), 'ignoreLiveDisplayCache=true must fall back to raw points for fromIdx > 1');
  });

  it('builds continuous mitered continuation batch ribbons without self-intersections or spurious seam blobs', () => {
    const pts = [];
    const widths = new Float32Array(24);
    for (let i = 0; i < 24; i++) {
      const t = (i / 23) * Math.PI * 0.85;
      pts.push({
        x: 40 + i * 9,
        y: 120 + Math.sin(t) * 52 + (i === 12 ? 0.65 : 0),
        pressure: 0.6
      });
      widths[i] = 10;
    }

    const fullGeom = buildContinuousInkRibbonGeometry(pts, widths, 0.35, 'ios', 0.30);
    const batchGeom = buildContinuousBatchInkRibbonGeometry(pts, 12, pts.length, widths, 0.30, {
      smoothness: 0.35,
      platform: 'ios'
    });

    assert.ok(fullGeom.outline && fullGeom.outline.length >= 12);
    assert.ok(batchGeom.outline && batchGeom.outline.length >= 8);
    assert.equal(batchGeom.startMitered, true, 'smooth curve batch continuation must miter entry joint');
    assert.equal(batchGeom.sharpCaps.length, 0, 'mitered smooth batch continuation must not emit sharpCaps blob');

    // Verify 0 self-intersections in closed batch polygon
    const poly = batchGeom.outline;
    const m = poly.length;
    let hits = 0;
    for (let i = 0; i < m; i++) {
      const ax = poly[i].x, ay = poly[i].y;
      const bx = poly[(i + 1) % m].x, by = poly[(i + 1) % m].y;
      if (Math.hypot(bx - ax, by - ay) < 1e-4) continue;
      for (let j = i + 2; j < m; j++) {
        if (i === 0 && j === m - 1) continue;
        const cx = poly[j].x, cy = poly[j].y;
        const dx = poly[(j + 1) % m].x, dy = poly[(j + 1) % m].y;
        if (Math.hypot(dx - cx, dy - cy) < 1e-4) continue;
        const abx = bx - ax, aby = by - ay, cdx = dx - cx, cdy = dy - cy;
        const den = abx * cdy - aby * cdx;
        if (Math.abs(den) <= 1e-9) continue;
        const acx = cx - ax, acy = cy - ay;
        const u = (acx * cdy - acy * cdx) / den;
        const v = (acx * aby - acy * abx) / den;
        if (u > 1e-4 && u < 1 - 1e-4 && v > 1e-4 && v < 1 - 1e-4) hits++;
      }
    }
    assert.equal(hits, 0, `expected 0 self-intersections on continuation batch contour, got ${hits}`);

    // Entry left vertex matches nearest contour side of full ribbon within sub-pixel tolerance
    const entryLeft = poly[0];
    let minFullDist = Infinity;
    for (const fp of fullGeom.outline) {
      const d = Math.hypot(fp.x - entryLeft.x, fp.y - entryLeft.y);
      if (d < minFullDist) minFullDist = d;
    }
    assert.ok(minFullDist < 1.2, `mitered batch entry vertex should closely match full ribbon contour (dist=${minFullDist})`);
  });

  it('supports pencil rolling tail redraws with _liveDisplayPts, tip coverage, and clipRect culling', () => {
    const pts = [];
    for (let i = 0; i < 24; i++) {
      pts.push({
        x: 20 + i * 14,
        y: 100 + Math.sin(i * 0.25) * 6,
        pressure: 0.18 + (i / 23) * 0.72,
        tiltX: 4,
        tiltY: 2,
        pointerType: 'pen'
      });
    }
    const displaced = pts.map((p, idx) => (idx >= 15 && idx <= 22 ? { ...p, y: p.y + 18 } : { ...p }));
    const pencilStroke = {
      tool: 'pencil',
      color: '#1e293b',
      size: 6,
      opacity: 1,
      style: 'solid',
      smoothing: 0.5,
      points: pts
    };
    setNonEnumerable(pencilStroke, '_liveDisplayPts', displaced);

    const runPencilBatch = (extraOpts) => {
      const arcs = [];
      const moveYs = [];
      let fills = 0;
      const ctx = {
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        fillStyle: '#000',
        save() {},
        restore() {},
        setTransform() {},
        setLineDash() {},
        beginPath() {},
        moveTo(_x, y) { moveYs.push(y); },
        lineTo(_x, y) { moveYs.push(y); },
        arc(x, y, r, sa, ea) { arcs.push({ x, y, r, sa, ea }); },
        closePath() {},
        fill() { fills++; }
      };
      drawIncrementalBatch(ctx, pencilStroke, 15, 1, 0, 0, extraOpts);
      return { arcs, moveYs, fills };
    };

    const rollingRes = runPencilBatch({
      liveSegment: true,
      rollingTailRedraw: true,
      clipRect: { minX: 190, maxX: 400, minY: 60, maxY: 160 }
    });

    assert.ok(
      rollingRes.moveYs.some((y) => Math.abs(y - (pts[18].y + 18)) < 8),
      'pencil rolling tail redraw must consume _liveDisplayPts'
    );
    const tip = displaced[displaced.length - 1];
    assert.ok(
      rollingRes.arcs.some((a) => Math.hypot(a.x - tip.x, a.y - tip.y) < 1.5),
      'rollingTailRedraw=true must cover the moving pencil tip'
    );
    assert.equal(rollingRes.fills, 1, 'fallback emits a single clean fill for clipped tail');

    // Clipping entirely outside tail produces 0 fill draws
    const culledRes = runPencilBatch({
      liveSegment: true,
      rollingTailRedraw: true,
      clipRect: { minX: 0, maxX: 50, minY: 0, maxY: 50 }
    });
    assert.equal(culledRes.fills, 0, 'clipRect outside active tail should cull all pencil fallback fills');
  });

  it('splits long ribbons (>48 spine nodes) into compact overlapping subpaths inside a single fill()', () => {
    const pts = [];
    const widths = [];
    for (let i = 0; i <= 42; i++) {
      const t = i / 42;
      pts.push({
        x: 110 + t * 440,
        y: 720 + Math.sin(t * Math.PI * 2) * 55
      });
      widths.push(0.8 + Math.sin(t * Math.PI) * 2.4);
    }

    let beginCount = 0;
    let closeCount = 0;
    let fillCount = 0;
    let moveCount = 0;
    const ctx = {
      beginPath() { beginCount++; },
      moveTo() { moveCount++; },
      lineTo() {},
      arc() {},
      closePath() { closeCount++; },
      fill() { fillCount++; }
    };

    fillContinuousInkRibbon(ctx, pts, widths, 0.35, 'desktop', 0.22);
    assert.equal(beginCount, 1, 'long ribbons must still execute inside one beginPath()');
    assert.equal(fillCount, 1, 'long ribbons must fill once to avoid double-alpha seams');
    assert.ok(closeCount >= 3, `expected >= 3 compact subpaths for long spine, got ${closeCount}`);
    assert.equal(moveCount, closeCount, 'each subpath must have one moveTo and one closePath');
  });

  it('keeps chunked thick curved 240Hz ribbons (>60 nodes) and all pencil graphite layers free of internal knots while preserving cursive counters', () => {
    const countPolyHits = (poly) => {
      const m = poly.length;
      let hits = 0;
      for (let i = 0; i < m; i++) {
        const ax = poly[i].x, ay = poly[i].y;
        const bx = poly[(i + 1) % m].x, by = poly[(i + 1) % m].y;
        if (Math.hypot(bx - ax, by - ay) < 1e-3) continue;
        for (let j = i + 2; j < m; j++) {
          if (i === 0 && j === m - 1) continue;
          const cx = poly[j].x, cy = poly[j].y;
          const dx = poly[(j + 1) % m].x, dy = poly[(j + 1) % m].y;
          if (Math.hypot(dx - cx, dy - cy) < 1e-3) continue;
          const abx = bx - ax, aby = by - ay, cdx = dx - cx, cdy = dy - cy;
          const den = abx * cdy - aby * cdx;
          if (Math.abs(den) <= 1e-9) continue;
          const acx = cx - ax, acy = cy - ay;
          const u = (acx * cdy - acy * cdx) / den;
          const v = (acx * aby - acy * abx) / den;
          if (u > 1e-4 && u < 1 - 1e-4 && v > 1e-4 && v < 1 - 1e-4) hits++;
        }
      }
      return hits;
    };

    const recordPolys = () => {
      const polys = [];
      const arcs = [];
      let active = null;
      let rects = 0;
      let begins = 0;
      let fills = 0;
      const ctx = {
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        fillStyle: '#000',
        strokeStyle: '#000',
        save() {},
        restore() {},
        setTransform() {},
        beginPath() { begins++; active = null; rects = 0; },
        moveTo(x, y) {
          if (active && active.length >= 4) polys.push(active);
          active = [{ x, y }];
        },
        lineTo(x, y) { active?.push({ x, y }); },
        arc(x, y, r, sa, ea) { arcs.push({ x, y, r, sa, ea }); },
        rect() { rects++; },
        closePath() {
          if (active && active.length >= 4) polys.push(active);
          active = null;
        },
        fill() {
          fills++;
          if (rects === 0 && active && active.length >= 4) polys.push(active);
          active = null;
        }
      };
      return { ctx, polys, arcs, stats: () => ({ begins, fills }) };
    };

    // 1. Thick curved 240Hz S-curve (>60 nodes, tight bend R=3.5 < halfWidth=6.5) on ink-ribbon
    const sCurve = [];
    const sWidths = [];
    for (let i = 0; i <= 72; i++) {
      const t = i / 72;
      const ang = t * Math.PI * 2.2;
      sCurve.push({
        x: 100 + t * 44 + Math.sin(ang) * 4.5,
        y: 120 + Math.cos(ang * 1.4) * 5.0
      });
      sWidths.push(13);
    }
    const ribbonRec = recordPolys();
    fillContinuousInkRibbon(ribbonRec.ctx, sCurve, sWidths, 0.35, 'ios', 0.30, { refreshTier: 'promotion', pointerMedianDtMs: 4.17 });
    assert.equal(ribbonRec.stats().begins, 1);
    assert.equal(ribbonRec.stats().fills, 1);
    assert.ok(ribbonRec.polys.length >= 2, 'chunked long curve should emit multiple non-crossing chunks');
    // Smooth curve must not emit sharpCaps circles, and intermediate chunks do not emit outer endcaps
    assert.equal(ribbonRec.arcs.length, 0, `smooth chunked S-curve must not emit sharpCaps arcs (got ${ribbonRec.arcs.length})`);
    for (const poly of ribbonRec.polys) {
      assert.equal(countPolyHits(poly), 0, 'chunked thick S-curve ribbon must have 0 internal self-intersections');
    }

    // 2. Thick curved pencil stroke across skirt/body/core pressure layers
    const pencilPts = [];
    for (let i = 0; i <= 48; i++) {
      const t = i / 48;
      pencilPts.push({
        x: 80 + t * 38 + Math.sin(t * Math.PI * 2.5) * 4.2,
        y: 140 + Math.cos(t * Math.PI * 2.2) * 4.2,
        pressure: 0.25 + 0.65 * Math.sin(t * Math.PI),
        tiltX: 2,
        tiltY: 1,
        pointerType: 'pen'
      });
    }
    const pRec = recordPolys();
    renderFullStroke(pRec.ctx, {
      tool: 'pencil',
      color: '#1e293b',
      size: 10,
      opacity: 1,
      style: 'solid',
      smoothing: 0,
      points: pencilPts
    }, false, null, {
      platformFamily: 'ios',
      caps: { refreshTier: 'promotion', pointerMedianDtMs: 4.17 },
      physicalDensityRatio: 1.38,
      enablePostSmoothing: false
    });
    assert.equal(pRec.stats().fills, 1, 'pencil fallback emits a single clean knot-free fill');
    assert.ok(pRec.arcs.length >= pencilPts.length, 'pencil fallback covers the full curved spine');

    // 3. Cursive loop "o" (diameter 18px): open 330-deg C-arc has 0 self-intersections, and full 360-deg loop preserves an unbroken hollow inner counter
    const cArcPts = [];
    for (let i = 0; i <= 32; i++) {
      const a = (i / 32) * Math.PI * 1.82;
      cArcPts.push({
        x: 200 + Math.cos(a) * 9,
        y: 200 + Math.sin(a) * 9,
        pressure: 0.65,
        tiltX: 0,
        tiltY: 0,
        pointerType: 'pen'
      });
    }
    const cGeom = buildContinuousInkRibbonGeometry(cArcPts, new Float32Array(cArcPts.length).fill(5), 0.35, 'ios', 0.30);
    assert.equal(countPolyHits(cGeom.outline), 0, '330-degree tight loop must have 0 self-intersections');
    let minRadiusFromCenter = Infinity;
    for (const pt of cGeom.outline) {
      const d = Math.hypot(pt.x - 200, pt.y - 200);
      if (d < minRadiusFromCenter) minRadiusFromCenter = d;
    }
    assert.ok(minRadiusFromCenter >= 4.5, `cursive 'o' inner counter must stay open on ribbon (minR=${minRadiusFromCenter})`);

    const fullLoopPts = [];
    for (let i = 0; i <= 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      fullLoopPts.push({
        x: 200 + Math.cos(a) * 9,
        y: 200 + Math.sin(a) * 9,
        pressure: 0.65,
        tiltX: 0,
        tiltY: 0,
        pointerType: 'pen'
      });
    }
    const oPencilRec = recordPolys();
    renderFullStroke(oPencilRec.ctx, {
      tool: 'pencil',
      color: '#1e293b',
      size: 5,
      opacity: 1,
      style: 'solid',
      smoothing: 0,
      points: fullLoopPts
    }, false, null, {
      platformFamily: 'ios',
      caps: { refreshTier: 'promotion', pointerMedianDtMs: 4.17 },
      physicalDensityRatio: 1.38,
      enablePostSmoothing: false
    });
    let minPencilInnerR = Infinity;
    for (const poly of oPencilRec.polys) {
      for (const pt of poly) {
        const d = Math.hypot(pt.x - 200, pt.y - 200);
        if (d < minPencilInnerR) minPencilInnerR = d;
      }
    }
    assert.ok(minPencilInnerR >= 4.5, `cursive 'o' inner counter must stay open on pencil (minR=${minPencilInnerR})`);
  });

  it('stabilizes fountain pen nib width across dense 240Hz curved points via extended tangent span', () => {
    const denseCurve = [];
    for (let i = 0; i <= 40; i++) {
      const a = (i / 40) * Math.PI;
      // ~0.6px chord spacing + tiny perpendicular quantization wiggle
      denseCurve.push({
        x: 100 + Math.cos(a) * 9 + ((i % 2 === 0) ? 0.12 : -0.12),
        y: 120 + Math.sin(a) * 9 + ((i % 2 === 1) ? 0.12 : -0.12),
        pressure: 0.58,
        tiltX: 0,
        tiltY: 0,
        speed: 1.5,
        pointerType: 'pen'
      });
    }
    const res = computeFullStrokePointsAndWidths({
      tool: 'pen',
      size: 6,
      smoothing: 0,
      captureScale: 1.0,
      points: denseCurve
    }, 'ios', 0, { enablePostSmoothing: false, physicalDensityRatio: 1.38 });

    let maxStepDelta = 0;
    for (let i = 5; i < res.widths.length - 6; i++) {
      const d = Math.abs(res.widths[i] - res.widths[i - 1]);
      if (d > maxStepDelta) maxStepDelta = d;
    }
    assert.ok(maxStepDelta < 0.35, `fountain pen dense 240Hz width step delta should stay smooth (got ${maxStepDelta})`);
  });

  it('preserves start and end cap extremities cleanly on short fast 60Hz desktop ink-ribbon strokes', () => {
    const shortFastPts = [
      { x: 40, y: 120, pressure: 0.15 },
      { x: 78, y: 122, pressure: 0.80 },
      { x: 118, y: 127, pressure: 0.72 },
      { x: 152, y: 136, pressure: 0.18 }
    ];
    const widths = new Float32Array([1.2, 7.2, 6.8, 1.4]);
    const geom = buildContinuousInkRibbonGeometry(shortFastPts, widths, 0, 'desktop', 0);
    assert.ok(geom && geom.outline && geom.outline.length >= 12);

    // Outline must preserve full reach to both startCap (near x=40, y=120) and endCap (near x=152, y=136)
    let minDistStart = Infinity;
    let minDistEnd = Infinity;
    for (const pt of geom.outline) {
      minDistStart = Math.min(minDistStart, Math.hypot(pt.x - 40, pt.y - 120));
      minDistEnd = Math.min(minDistEnd, Math.hypot(pt.x - 152, pt.y - 136));
    }
    assert.ok(minDistStart <= 1.2, `startCap apex must stay near first point (minDist=${minDistStart})`);
    assert.ok(minDistEnd <= 1.2, `endCap apex must stay near last point (minDist=${minDistEnd})`);

    // Zero self-intersections
    let hits = 0;
    const n = geom.outline.length;
    for (let i = 0; i < n; i++) {
      const a = geom.outline[i], b = geom.outline[(i + 1) % n];
      const abx = b.x - a.x, aby = b.y - a.y;
      if (abx * abx + aby * aby < 1e-6) continue;
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        const c = geom.outline[j], d = geom.outline[(j + 1) % n];
        const cdx = d.x - c.x, cdy = d.y - c.y;
        if (cdx * cdx + cdy * cdy < 1e-6) continue;
        const den = abx * cdy - aby * cdx;
        if (Math.abs(den) <= 1e-9) continue;
        const acx = c.x - a.x, acy = c.y - a.y;
        const u = (acx * cdy - acy * cdx) / den;
        const v = (acx * aby - acy * abx) / den;
        if (u > 1e-4 && u < 1 - 1e-4 && v > 1e-4 && v < 1 - 1e-4) hits++;
      }
    }
    assert.equal(hits, 0, `short fast 60Hz stroke must stay free of contour knots (hits=${hits})`);
  });

  it('preserves full stem length on retraced P, narrow V, and end-rebound strokes in closed ink ribbon while removing isolated spikes', () => {
    const geomMaxY = (geom) => Math.max(
      ...(geom.outline || []).map((p) => p.y),
      ...(geom.sharpCaps || []).map((c) => c.y + c.r)
    );

    // 1) Retraced P stems across dense and coarse point spacings (desktop + Surface Go relPhys)
    for (const step of [0.5, 1, 1.5, 2, 3, 4, 5]) {
      const p = [];
      for (let y = 0; y <= 20; y += step) p.push({ x: 0, y });
      for (let y = 20 - step; y >= 0; y -= step) p.push({ x: 0.2, y });
      for (let a = -Math.PI / 2; a <= Math.PI / 2; a += 0.35) p.push({ x: Math.cos(a) * 8, y: 5 + Math.sin(a) * 5 });
      const expectedMaxY = Math.max(...p.map((pt) => pt.y)) + 1.2;
      const w = new Float32Array(p.length).fill(2.4);
      const geom = buildContinuousInkRibbonGeometry(p, w, 0.35, 'desktop', 0.22, null, { physicalDensityRatio: 1.16 });
      const maxY = geomMaxY(geom);
      assert.ok(maxY >= expectedMaxY - 0.15, `retraced P (step=${step}) must not shorten (got maxY=${maxY.toFixed(2)}, expected>=${expectedMaxY.toFixed(2)})`);
    }

    // 2) Long retraced P through chunked fillContinuousInkRibbon (m > 48)
    const pLong = [];
    for (let y = 0; y <= 40; y += 1.5) pLong.push({ x: 0, y });
    for (let y = 38.5; y >= 0; y -= 1.5) pLong.push({ x: 0.3, y });
    for (let a = -Math.PI / 2; a <= Math.PI / 2; a += 0.25) pLong.push({ x: Math.cos(a) * 14, y: 10 + Math.sin(a) * 10 });
    const expectedLongMaxY = Math.max(...pLong.map((pt) => pt.y)) + 1.2;
    let chunkMaxY = -Infinity;
    const chunkCtx = {
      beginPath() {},
      moveTo(_x, y) { if (y > chunkMaxY) chunkMaxY = y; },
      lineTo(_x, y) { if (y > chunkMaxY) chunkMaxY = y; },
      arc(_cx, cy, r) { if (cy + r > chunkMaxY) chunkMaxY = cy + r; },
      closePath() {},
      fill() {}
    };
    fillContinuousInkRibbon(chunkCtx, pLong, new Float32Array(pLong.length).fill(2.4), 0.35, 'desktop', 0.22);
    assert.ok(chunkMaxY >= expectedLongMaxY - 0.15, `chunked long P must preserve full bottom reach (got ${chunkMaxY.toFixed(2)}, expected>=${expectedLongMaxY.toFixed(2)})`);

    // 3) Narrow V hairpin tip
    const vPts = [];
    for (let y = 0; y <= 20; y += 1) vPts.push({ x: y * 0.1, y });
    for (let y = 19; y >= 0; y -= 1) vPts.push({ x: 4 - y * 0.1, y });
    const vGeom = buildContinuousInkRibbonGeometry(vPts, new Float32Array(vPts.length).fill(2.4), 0.35, 'desktop', 0.22);
    assert.ok(geomMaxY(vGeom) >= 21.05, `narrow V apex must remain intact (got ${geomMaxY(vGeom).toFixed(2)})`);

    // 4) Vertical stem with 1.2px rebound at end
    const rebPts = [
      { x: 0, y: 0 }, { x: 0, y: 4 }, { x: 0, y: 8 }, { x: 0, y: 12 },
      { x: 0, y: 15 }, { x: 0, y: 18 }, { x: 0, y: 20 }, { x: 0.1, y: 18.8 }
    ];
    const rebGeom = buildContinuousInkRibbonGeometry(rebPts, new Float32Array(rebPts.length).fill(2.4), 0.35, 'desktop', 0.22);
    assert.ok(geomMaxY(rebGeom) >= 21.05, `stem with short end rebound must keep full bottom reach (got ${geomMaxY(rebGeom).toFixed(2)})`);

    // 5) Isolated single-sample micro-jitter spike on a straight line is still removed
    const spikePts = [
      { x: 0, y: 10 }, { x: 3, y: 10 }, { x: 3.1, y: 11.1 }, { x: 3.2, y: 10 }, { x: 6.2, y: 10 }, { x: 9.2, y: 10 }
    ];
    const spikeGeom = buildContinuousInkRibbonGeometry(spikePts, new Float32Array(spikePts.length).fill(2.0), 0, 'desktop', 0.22, null, { enableSplineCurves: false });
    assert.ok(geomMaxY(spikeGeom) <= 11.2, `isolated micro-jitter spike along straight line must still be sanitized (got ${geomMaxY(spikeGeom).toFixed(2)})`);
  });

  it('refreshes stroke style cache when color/style/size changes and keeps closed-ribbon buffers lazy & releasable', () => {
    const stroke = {
      tool: 'pen',
      color: '#000000',
      size: 3,
      opacity: 1,
      style: 'solid',
      points: [
        { x: 10, y: 10, pressure: 0.5 },
        { x: 40, y: 10, pressure: 0.5 },
        { x: 70, y: 10, pressure: 0.5 }
      ]
    };
    const fillColors = [];
    const mockCtx = {
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineCap: 'round',
      lineJoin: 'round',
      lineWidth: 1,
      save() {},
      restore() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      closePath() {},
      setLineDash() {},
      fill() { fillColors.push(this.fillStyle); },
      stroke() { fillColors.push(this.strokeStyle); }
    };

    releaseStrokeScratchSurface();
    assert.equal(isClosedRibbonScratchAllocated(), false, 'closed-ribbon buffers must be unallocated after release');

    renderFullStroke(mockCtx, stroke, false, null, { useQuadCircleFill: true });
    assert.equal(isClosedRibbonScratchAllocated(), false, 'quad-circle rendering must not allocate closed-ribbon buffers');
    assert.equal(fillColors[fillColors.length - 1], '#000000');

    // Mutating color in-place without clearing _styleCache must immediately render with the new color
    stroke.color = '#ef4444';
    renderFullStroke(mockCtx, stroke, false, null, { useQuadCircleFill: true });
    assert.equal(fillColors[fillColors.length - 1], '#ef4444');

    // Enabling optional closed-ribbon allocates lazily and releaseStrokeScratchSurface frees them back
    renderFullStroke(mockCtx, stroke, false, null, { useQuadCircleFill: false });
    assert.equal(isClosedRibbonScratchAllocated(), true);
    releaseStrokeScratchSurface();
    assert.equal(isClosedRibbonScratchAllocated(), false);

    // Oversized stroke scratch canvas shrinks when reused for much smaller area
    const prevOffscreen = globalThis.OffscreenCanvas;
    class MockOffscreenCanvas {
      constructor(w, h) {
        this.width = w;
        this.height = h;
      }
      getContext() {
        return { save() {}, restore() {}, setTransform() {}, clearRect() {} };
      }
    }
    globalThis.OffscreenCanvas = MockOffscreenCanvas;
    try {
      const big = acquireClearedStrokeScratch(2000, 1500, 2048);
      assert.ok(big);
      assert.equal(big.canvas.width, 2000);
      const small = acquireClearedStrokeScratch(256, 256, 2048);
      assert.ok(small);
      assert.equal(small.canvas.width, 256);
      assert.equal(small.canvas.height, 256);
    } finally {
      releaseStrokeScratchSurface();
      globalThis.OffscreenCanvas = prevOffscreen;
    }
  });
});







describe('stroke commit reuse', () => {
  const makeStroke = (tool) => ({
    tool, color: '#222222', size: 5, opacity: 1, style: 'solid',
    smoothing: 0, captureScale: 3, postBaked: true, curveInterpolation: 'bspline',
    points: Array.from({ length: 16 }, (_, i) => ({
      x: 10 + i * 4, y: 20 + Math.sin(i / 3), pressure: 0.1 + i * 0.04,
      speed: i / 3, tiltX: 31, tiltY: 0, pointerType: 'pen'
    }))
  });
  const ctx = {
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {}, fill() {},
    save() {}, restore() {}, setLineDash() {}, setTransform() {}
  };
  it('reuses retained samples and extends missing pointer-up widths exactly', () => {
    for (const tool of ['marker', 'pen']) {
      const stroke = makeStroke(tool);
      const endpoint = stroke.points.pop();
      drawIncrementalBatch(ctx, stroke, 1);
      const live = stroke._liveWidths;
      const buffer = live.baseWidths;
      stroke.points.push(endpoint);
      const retained = stroke.points.filter((_, i) => i !== 4 && i !== 7);
      assert.equal(remapCompactedWidths(live, stroke.points, retained), live);
      assert.equal(live.len, retained.length - 1);
      stroke.points = retained;
      const reused = computeFullStrokePointsAndWidths(stroke, 'desktop', 0);
      assert.equal(live.len, retained.length);
      assert.equal(live.baseWidths, buffer);
      const cold = computeFullStrokePointsAndWidths({ ...stroke }, 'desktop', 0);
      assert.deepEqual(reused.widths, cold.widths);
      assert.equal(remapCompactedWidths(live, retained, retained.map(p => ({ ...p }))), null);
    }
  });

  it('replays the same page-space path for tiles and overview only within one commit', () => {
    const saved = globalThis.Path2D;
    try {
      globalThis.Path2D = class { moveTo() {} lineTo() {} arc() {} closePath() {} };
      for (const useQuadCircleFill of [false, true]) {
        const stroke = makeStroke('pen');
        const opts = { useQuadCircleFill, stampGeometry: {} };
        const fills = [];
        const surface = { ...ctx, fill(path) { fills.push(path); } };
        renderFullStroke(surface, stroke, false, null, opts);
        const first = fills.splice(0);
        assert.ok(first.length && first[0] instanceof Path2D);
        renderFullStroke(surface, stroke, false, null, { ...opts, renderDpr: 0.5 });
        assert.equal(fills.length, first.length);
        first.forEach((path, i) => assert.equal(fills[i], path));
        fills.length = 0;
        renderFullStroke(surface, stroke, false, null, { ...opts, stampGeometry: {} });
        assert.notEqual(fills[0], first[0]);
        fills.length = 0;
        invalidateStrokeBBox(stroke);
        renderFullStroke(surface, stroke, false, null, opts);
        assert.notEqual(fills[0], first[0]);
      }
    } finally {
      if (saved === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = saved;
    }
  });
});
