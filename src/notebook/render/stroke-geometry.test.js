import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  setNonEnumerable,
  getRawStrokeBBox,
  getStrokeBBox,
  invalidateStrokeBBox,
  invalidateStrokePacked,
  translateStrokeInPlace,
  mergeDirtyBBox,
  clampDirtyRect,
  bboxesOverlap,
  computePolygonBBox,
  isPointInPolygon,
  getSelectionBBoxFromItems,
  computeSegmentSteps,
  computePlatformSegmentSteps,
  computeCurveWeight,
  prepareSegmentCurve,
  evalSegmentCurveInto,
  normalizeCurveInterpolation,
  normalizeCurveTension,
  resolveStrokeCurveOpts
} from './stroke-geometry.js';
import {
  buildContinuousInkRibbonGeometry,
  fillContinuousInkRibbon,
  buildQuadCircleInkRibbonGeometry,
  fillQuadCircleInkRibbon,
  fillQuadCircleBatchRibbon
} from './ink-ribbon.js';

describe('stroke-geometry: bbox cache & non-enumerability', () => {
  it('computes and caches non-enumerable _bbox, recomputes when points grow', () => {
    const stroke = {
      tool: 'pen',
      color: '#000000',
      size: 3,
      points: [
        { x: 10, y: 20 },
        { x: 50, y: 40 },
        { x: 30, y: 80 }
      ]
    };

    const b1 = getRawStrokeBBox(stroke);
    assert.deepEqual(b1, { minX: 10, maxX: 50, minY: 20, maxY: 80, len: 3 });
    // Cached object identity reused when length is unchanged
    assert.equal(getRawStrokeBBox(stroke), b1);
    // Non-enumerable: must not pollute Object.keys or JSON serialization
    assert.equal(Object.prototype.hasOwnProperty.call(stroke, '_bbox'), true);
    assert.equal(Object.keys(stroke).includes('_bbox'), false);
    assert.equal(JSON.parse(JSON.stringify(stroke))._bbox, undefined);

    // Growing points automatically invalidates via len mismatch
    stroke.points.push({ x: 120, y: 5 });
    const b2 = getRawStrokeBBox(stroke);
    assert.notEqual(b2, b1);
    assert.deepEqual(b2, { minX: 10, maxX: 120, minY: 5, maxY: 80, len: 4 });
  });

  it('returns padded bbox', () => {
    const stroke = {
      tool: 'pen',
      points: [{ x: 4.2, y: 8.7 }, { x: 20.1, y: 30.3 }]
    };
    const padded = getStrokeBBox(stroke, 10);
    assert.deepEqual(padded, {
      minX: 4.2 - 10,
      maxX: 20.1 + 10,
      minY: 8.7 - 10,
      maxY: 30.3 + 10
    });
  });

  it('handles empty or null strokes safely', () => {
    assert.equal(getRawStrokeBBox(null), null);
    assert.equal(getRawStrokeBBox({ points: [] }), null);
    assert.equal(getStrokeBBox({ points: [] }, 10), null);
  });
});

describe('stroke-geometry: translateStrokeInPlace & invalidation', () => {
  it('shifts points, _bbox, _hlPts, and _postSmoothCache without retaining dead offscreen refs', () => {
    const stroke = {
      tool: 'highlighter',
      points: [{ x: 10, y: 15 }, { x: 40, y: 55 }]
    };
    getRawStrokeBBox(stroke);
    setNonEnumerable(stroke, '_hlPts', [{ x: 11, y: 14 }, { x: 39, y: 56 }]);
    setNonEnumerable(stroke, '_hlPtsLen', 2);
    setNonEnumerable(stroke, '_postSmoothCache', {
      key: '2|50|hybrid|desktop|100',
      points: [{ x: 10, y: 15 }, { x: 40, y: 55 }]
    });
    setNonEnumerable(stroke, '_liveWidths', { len: 2, baseWidths: [3, 4] });
    setNonEnumerable(stroke, '_renderVectorsCache', { key: 'k', widths: [3, 4] });

    translateStrokeInPlace(stroke, 25, -10);

    assert.deepEqual(stroke.points, [{ x: 35, y: 5 }, { x: 65, y: 45 }]);
    assert.deepEqual(stroke._bbox, { minX: 35, maxX: 65, minY: 5, maxY: 45, len: 2 });
    assert.deepEqual(stroke._hlPts, [{ x: 36, y: 4 }, { x: 64, y: 46 }]);
    assert.deepEqual(stroke._postSmoothCache.points, [{ x: 35, y: 5 }, { x: 65, y: 45 }]);

    invalidateStrokeBBox(stroke);
    assert.equal(stroke._bbox, null);
    assert.equal(stroke._hlPts, null);
    assert.equal(stroke._hlPtsLen, 0);
    assert.equal(stroke._postSmoothCache, null);
    assert.equal(stroke._liveWidths, null);
    assert.equal(stroke._renderVectorsCache, null);
  });
});

describe('stroke-geometry: broad-phase polygon & selection bbox', () => {
  it('detects bbox overlap and polygon inclusion accurately', () => {
    const square = [
      { x: 100, y: 100 },
      { x: 200, y: 100 },
      { x: 200, y: 200 },
      { x: 100, y: 200 }
    ];
    const polyBox = computePolygonBBox(square);
    assert.deepEqual(polyBox, { minX: 100, maxX: 200, minY: 100, maxY: 200 });

    assert.equal(bboxesOverlap(polyBox, { minX: 210, maxX: 260, minY: 110, maxY: 180 }), false);
    assert.equal(bboxesOverlap(polyBox, { minX: 210, maxX: 260, minY: 110, maxY: 180 }, 12), true);
    assert.equal(bboxesOverlap(polyBox, { minX: 150, maxX: 260, minY: 150, maxY: 260 }), true);

    assert.equal(isPointInPolygon({ x: 150, y: 150 }, square), true);
    assert.equal(isPointInPolygon({ x: 99, y: 150 }, square), false);
  });

  it('combines strokes and textBoxes in getSelectionBBoxFromItems', () => {
    const strokes = [
      { points: [{ x: 20, y: 30 }, { x: 80, y: 90 }] }
    ];
    const textBoxes = [
      { x: 100, y: 10, width: 150, height: 40 }
    ];
    const box = getSelectionBBoxFromItems(strokes, textBoxes, 5);
    assert.deepEqual(box, {
      minX: 15,
      maxX: 255,
      minY: 5,
      maxY: 95,
      width: 240,
      height: 90
    });
    assert.equal(getSelectionBBoxFromItems([], []), null);
  });

  it('computes segment interpolation steps within expected bounds', () => {
    assert.equal(computeSegmentSteps(0.4, 0), 1);
    assert.ok(computeSegmentSteps(0.4, 0.5) >= 2);
    assert.equal(computeSegmentSteps(1.0, 0), 2);
    assert.equal(computeSegmentSteps(3, 0), 2);
    assert.equal(computeSegmentSteps(5, 0), 3);
    assert.equal(computeSegmentSteps(6, 0), 3);
    assert.equal(computeSegmentSteps(18, 0), 4);
    assert.equal(computeSegmentSteps(6, 0, { disableZeroSparseCurve: true }), 1);
    assert.equal(computeSegmentSteps(6, 0.8, { enableSplineCurves: false }), 1);
    assert.ok(computeSegmentSteps(12, 1) >= 4);
    assert.ok(computeSegmentSteps(6, 0.5) >= 3);
  });

  it('invalidates _packedCache on translateStrokeInPlace, invalidateStrokeBBox, and invalidateStrokePacked', () => {
    const stroke = {
      tool: 'pen',
      color: '#000000',
      size: 3,
      points: [{ x: 10, y: 20 }]
    };
    setNonEnumerable(stroke, '_packedCache', { count: 1 });
    assert.ok(stroke._packedCache);
    assert.equal(Object.keys(stroke).includes('_packedCache'), false);

    translateStrokeInPlace(stroke, 5, -5);
    assert.equal(stroke._packedCache, null);

    setNonEnumerable(stroke, '_packedCache', { count: 1 });
    invalidateStrokeBBox(stroke);
    assert.equal(stroke._packedCache, null);

    setNonEnumerable(stroke, '_packedCache', { count: 1 });
    invalidateStrokePacked(stroke);
    assert.equal(stroke._packedCache, null);
  });

  it('merges and clamps dirtyRect bounds safely', () => {
    let dirty = mergeDirtyBBox(null, 20, 60, 30, 90);
    dirty = mergeDirtyBBox(dirty, -15, 50, 40, 1200);
    assert.deepEqual(dirty, { minX: -15, maxX: 60, minY: 30, maxY: 1200 });

    const clamped = clampDirtyRect(dirty, 794, 1123);
    assert.deepEqual(clamped, { minX: 0, maxX: 60, minY: 30, maxY: 1123 });

    assert.equal(clampDirtyRect({ minX: 800, maxX: 900, minY: 10, maxY: 50 }, 794, 1123), null);
    assert.equal(clampDirtyRect(null, 794, 1123), null);
  });

  it('recomputes selection bbox after in-place coordinate shift when invalidateStrokeBBox is called', () => {
    const stroke = {
      tool: 'pen',
      color: '#000000',
      size: 3,
      points: [
        { x: 100, y: 120 },
        { x: 180, y: 200 }
      ]
    };

    // Populate _bbox at original position (e.g. offset clamping before shift)
    const originalBox = getSelectionBBoxFromItems([stroke], [], 0);
    assert.deepEqual(originalBox, {
      minX: 100,
      maxX: 180,
      minY: 120,
      maxY: 200,
      width: 80,
      height: 80
    });

    // Mutate points in-place keeping length identical (as _pasteItemsIntoPage does)
    for (const pt of stroke.points) {
      pt.x += 20;
      pt.y += 20;
    }
    invalidateStrokeBBox(stroke);

    const shiftedBox = getSelectionBBoxFromItems([stroke], [], 0);
    assert.deepEqual(shiftedBox, {
      minX: 120,
      maxX: 200,
      minY: 140,
      maxY: 220,
      width: 80,
      height: 80
    });
  });

  it('keeps fillContinuousInkRibbon Canvas2D output identical to buildContinuousInkRibbonGeometry across buffer growth', () => {
    // 1. Force Float64Array buffer growth beyond initial 1024 spine capacity
    const hugePts = [];
    const hugeWidths = [];
    for (let i = 0; i < 650; i++) {
      hugePts.push({ x: 10 + i * 8, y: 100 + Math.sin(i * 0.25) * 18 });
      hugeWidths.push(3.5 + (i % 5) * 0.4);
    }
    const noopCtx = {
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      closePath() {},
      fill() {}
    };
    fillContinuousInkRibbon(noopCtx, hugePts, hugeWidths, 0.8, 'desktop', 0.22);

    // 2. Smooth curve after large buffer growth: zero stale buffer leakage
    const smallPts = [
      { x: 20, y: 20 },
      { x: 60, y: 24 },
      { x: 95, y: 45 },
      { x: 70, y: 95 },
      { x: 35, y: 115 }
    ];
    const smallWidths = [4.0, 4.4, 5.0, 4.2, 3.8];

    const recordedPaths = [];
    let activePath = null;
    const mockCtx = {
      beginPath() {
        activePath = [];
      },
      moveTo(x, y) {
        activePath.push({ op: 'M', x, y });
      },
      lineTo(x, y) {
        activePath.push({ op: 'L', x, y });
      },
      arc(x, y, r) {
        activePath.push({ op: 'A', x, y, r });
      },
      closePath() {
        activePath.push({ op: 'Z' });
      },
      fill() {
        recordedPaths.push(activePath);
      }
    };

    fillContinuousInkRibbon(mockCtx, smallPts, smallWidths, 0.85, 'desktop', 0.22);
    const geom = buildContinuousInkRibbonGeometry(smallPts, smallWidths, 0.85, 'desktop', 0.22);

    assert.equal(geom.dot, null);
    assert.ok(geom.outline && geom.outline.length > 10);
    assert.equal(recordedPaths.length, 1);

    const outlineOps = recordedPaths[0];
    assert.equal(outlineOps[outlineOps.length - 1].op, 'Z');
    const tracedOutlinePts = outlineOps.slice(0, -1).map((o) => ({ x: o.x, y: o.y }));
    assert.deepEqual(tracedOutlinePts, geom.outline);

    // 3. Sharp hairpin reversal emits matching sharpCaps circles + outline
    recordedPaths.length = 0;
    const hairpinPts = [
      { x: 20, y: 40 },
      { x: 85, y: 40 },
      { x: 25, y: 44 }
    ];
    const hairpinWidths = [5.0, 5.0, 5.0];
    fillContinuousInkRibbon(mockCtx, hairpinPts, hairpinWidths, 0.2, 'desktop', 0.22);
    const hairpinGeom = buildContinuousInkRibbonGeometry(hairpinPts, hairpinWidths, 0.2, 'desktop', 0.22);
    assert.ok(hairpinGeom.sharpCaps.length >= 1, 'expected sharp corner cap on hairpin turn');
    assert.equal(recordedPaths.length, 2, 'expected outline fill + sharpCaps fill');
    assert.deepEqual(
      recordedPaths[0].slice(0, -1).map((o) => ({ x: o.x, y: o.y })),
      hairpinGeom.outline
    );
    assert.deepEqual(
      recordedPaths[1].filter((o) => o.op === 'A').map((o) => ({ x: o.x, y: o.y, r: o.r })),
      hairpinGeom.sharpCaps
    );

    // 4. Collapsed dot case
    recordedPaths.length = 0;
    const dotPts = [{ x: 42, y: 84 }, { x: 42.1, y: 84.1 }];
    const dotWidths = [2.4, 2.4];
    fillContinuousInkRibbon(mockCtx, dotPts, dotWidths, 0.85, 'desktop', 0.22);
    const dotGeom = buildContinuousInkRibbonGeometry(dotPts, dotWidths, 0.85, 'desktop', 0.22);
    assert.ok(dotGeom.dot);
    assert.equal(recordedPaths.length, 1);
    assert.deepEqual(recordedPaths[0], [{ op: 'A', x: dotGeom.dot.x, y: dotGeom.dot.y, r: dotGeom.dot.r }]);
  });

  it('keeps <=0.45px linear at smoothing=0, applies smooth Catmull-Rom on >0.45px freehand, and honors enableSplineCurves/shapes/corners', () => {
    assert.equal(computeSegmentSteps(0.4, 0), 1, 'micro-segments <=0.45px stay 1:1');
    assert.equal(computeSegmentSteps(1.2, 0), 2, 'fine handwriting (0.45..3.5px) gets 2 Catmull-Rom steps at smoothing=0');
    assert.equal(computeSegmentSteps(3.5, 0), 2);
    assert.equal(computeSegmentSteps(8.0, 0), 3, 'medium gap (3.5..9px) gets 3 Catmull-Rom steps at smoothing=0');
    assert.equal(computeSegmentSteps(18.0, 0), 4, 'wide gap (9..18px) gets 4 Catmull-Rom steps at smoothing=0');
    assert.equal(computeSegmentSteps(20.0, 0, { disableZeroSparseCurve: true }), 1, 'snapped shapes bypass spline curve at 0%');
    assert.equal(computeSegmentSteps(20.0, 0.75, { enableSplineCurves: false }), 1, 'enableSplineCurves=false forces pure linear polygon');

    for (const plat of ['desktop', 'ios', 'android']) {
      assert.equal(computePlatformSegmentSteps(0.4, 0, plat), 1, `${plat}: <=0.45px stays 1:1 at 0%`);
      assert.equal(computePlatformSegmentSteps(3.2, 0, plat), 2, `${plat}: 3.2px handwriting gets 2 steps at 0%`);
      assert.equal(computePlatformSegmentSteps(8.0, 0, plat), 3, `${plat}: 8px gap gets 3 steps at 0%`);
      assert.equal(computePlatformSegmentSteps(18.0, 0, plat), 4, `${plat}: 18px gap gets 4 steps at 0%`);
      assert.equal(computePlatformSegmentSteps(20.0, 0, plat, null, { disableZeroSparseCurve: true }), 1, `${plat}: shape flag keeps 1 step`);
      assert.equal(computePlatformSegmentSteps(20.0, 0.5, plat, null, { enableSplineCurves: false }), 1, `${plat}: spline toggle off keeps 1 step`);
    }

    assert.equal(computeCurveWeight(0), 0);
    assert.equal(computeCurveWeight(0, 0.4), 0);
    assert.ok(computeCurveWeight(0, 1.8) > 0.45 && computeCurveWeight(0, 1.8) < 0.60);
    assert.equal(computeCurveWeight(0, 12.0), 0.90);
    assert.equal(computeCurveWeight(0, 12.0, { disableZeroSparseCurve: true }), 0);
    assert.equal(computeCurveWeight(0.8, 12.0, { enableSplineCurves: false }), 0);

    assert.ok(computeSegmentSteps(2.0, 0.85) >= 2);
    assert.ok(computeSegmentSteps(6.0, 0.20) >= 3);
    assert.ok(computeSegmentSteps(18, 0.25) >= 5);
    assert.ok(computeSegmentSteps(25, 0.80) >= 7);
    assert.equal(computePlatformSegmentSteps(34, 0.9, 'desktop'), 7);
    assert.equal(computePlatformSegmentSteps(40, 0.85, 'ios'), 5);

    assert.ok(computeCurveWeight(0.01) > 0 && computeCurveWeight(0.01) < 0.20, 'low smoothing=1% Catmull-Rom weight must start gently near 0');
    assert.ok(computeCurveWeight(0.01) < computeCurveWeight(0.25) && computeCurveWeight(0.25) < computeCurveWeight(0.50));
    assert.ok(computeCurveWeight(0.50) > 0.60 && computeCurveWeight(1.0) === 1.0);
    assert.ok(computeCurveWeight(0.01, 12.0) >= computeCurveWeight(0, 12.0), 'spline curve weight must remain monotonic from 0% to 1%');

    const cCurve = {};
    const cOut = {};
    const cp0 = { x: 0, y: 20 };
    const cp1 = { x: 20, y: 0 };
    const cp2 = { x: 40, y: 0 };
    const cp3 = { x: 60, y: 20 };

    // Micro-segment <=0.45px stays strictly linear chord midpoint at 0%
    prepareSegmentCurve(cCurve, { x: 0, y: 0.4 }, { x: 0.4, y: 0 }, { x: 0.8, y: 0 }, { x: 1.2, y: 0.4 }, 0.4, 0);
    assert.equal(cCurve.linear, true);
    evalSegmentCurveInto(cOut, { x: 0.4, y: 0 }, { x: 0.8, y: 0 }, cCurve, 0.5);
    assert.ok(Math.abs(cOut.y) < 1e-6, `micro <=0.45px at smoothing=0 must keep exact chord midpoint (got y=${cOut.y})`);

    // Normal 4px handwriting curves gently at 0% to avoid polygonal zoom facets
    prepareSegmentCurve(cCurve, { x: 0, y: 4 }, { x: 4, y: 0 }, { x: 8, y: 0 }, { x: 12, y: 4 }, 4, 0);
    assert.equal(cCurve.linear, false);
    evalSegmentCurveInto(cOut, { x: 4, y: 0 }, { x: 8, y: 0 }, cCurve, 0.5);
    assert.ok(cOut.y < -0.1, `4px handwriting curve at 0% must arch gently (got y=${cOut.y})`);

    // enableSplineCurves=false forces pure linear midpoint even at 50% smoothing
    prepareSegmentCurve(cCurve, cp0, cp1, cp2, cp3, 20, 0.5, { enableSplineCurves: false });
    assert.equal(cCurve.linear, true);
    evalSegmentCurveInto(cOut, cp1, cp2, cCurve, 0.5);
    assert.ok(Math.abs(cOut.y) < 1e-6, 'enableSplineCurves=false must keep exact chord midpoint');

    // Snapped shape bypass (disableZeroSparseCurve) stays strictly linear even at 20px
    prepareSegmentCurve(cCurve, cp0, cp1, cp2, cp3, 20, 0, { disableZeroSparseCurve: true });
    assert.equal(cCurve.linear, true);
    evalSegmentCurveInto(cOut, cp1, cp2, cCurve, 0.5);
    assert.ok(Math.abs(cOut.y) < 1e-6, `shape bypass at smoothing=0 must keep exact chord midpoint (got y=${cOut.y})`);

    // Fast sparse curve (>5px) arches smoothly at smoothing=0
    prepareSegmentCurve(cCurve, cp0, cp1, cp2, cp3, 20, 0);
    assert.equal(cCurve.linear, false);
    evalSegmentCurveInto(cOut, cp1, cp2, cCurve, 0.5);
    assert.ok(cOut.y < -0.5, `sparse >5px curve at smoothing=0 must arch smoothly (got y=${cOut.y})`);

    // Sharp corner guard at smoothing=0 keeps right/acute vertices straight (e.g. legacy triangle/arrowhead without isShape)
    const sharp0 = { x: 0, y: 0 };
    const sharp1 = { x: 20, y: 0 };
    const sharp2 = { x: 20, y: 20 };
    const sharp3 = { x: 0, y: 20 };
    prepareSegmentCurve(cCurve, sharp0, sharp1, sharp2, sharp3, 20, 0);
    assert.equal(cCurve.linear, true, '90-degree sharp corners at smoothing=0 must remain straight');
    evalSegmentCurveInto(cOut, sharp1, sharp2, cCurve, 0.5);
    assert.ok(Math.abs(cOut.x - 20) < 1e-6 && Math.abs(cOut.y - 10) < 1e-6);

    prepareSegmentCurve(cCurve, cp0, cp1, cp2, cp3, 20, 0.5);
    assert.equal(cCurve.linear, false);
    evalSegmentCurveInto(cOut, cp1, cp2, cCurve, 0.5);
    assert.ok(cOut.y < -0.5, `smoothing > 0 spline midpoint must arch smoothly (got y=${cOut.y})`);

    // Extreme uneven segment ratio: 35px -> 3px -> 38px must never create cusps or loops
    const p0 = { x: 0, y: 0 };
    const p1 = { x: 35, y: 0 };
    const p2 = { x: 38, y: 2 };
    const p3 = { x: 76, y: 38 };
    const curve = {};
    const out = {};
    prepareSegmentCurve(curve, p0, p1, p2, p3, Math.hypot(3, 2), 0.95);
    let prevX = p1.x;
    for (let i = 1; i <= 8; i++) {
      evalSegmentCurveInto(out, p1, p2, curve, i / 8);
      assert.ok(out.x >= prevX - 0.05 && out.x <= p2.x + 0.3, `monotonic non-looping x (got ${out.x} vs prev ${prevX})`);
      assert.ok(out.y >= -0.4 && out.y <= 2.4, `bounded centripetal y (got ${out.y})`);
      prevX = out.x;
    }

    // Zoom-in captureScale=4.0: 0.4px doc segment (=1.6 screen px) activates spline smoothing just like 1.6px at 1.0x
    assert.equal(computeSegmentSteps(0.4, 0, { captureScale: 4.0 }), 2);
    assert.ok(computeCurveWeight(0, 0.4, { captureScale: 4.0 }) > 0.40);
    prepareSegmentCurve(cCurve, { x: 0, y: 1.0 }, { x: 0.4, y: 0 }, { x: 0.8, y: 0 }, { x: 1.2, y: 1.0 }, 0.4, 0, { captureScale: 4.0 });
    assert.equal(cCurve.linear, false);
  });

  it('supports catmull-rom, cardinal (with configurable tension), quadratic midpoint, and linear modes independently', () => {
    assert.equal(normalizeCurveInterpolation('cardinal'), 'cardinal');
    assert.equal(normalizeCurveInterpolation('quadratic'), 'quadratic');
    assert.equal(normalizeCurveInterpolation('linear'), 'linear');
    assert.equal(normalizeCurveInterpolation('unknown'), 'catmull-rom');
    assert.equal(normalizeCurveTension(-0.4), 0);
    assert.equal(normalizeCurveTension(1.8), 1);
    assert.equal(normalizeCurveTension('bad'), 0.5);

    const legacyStroke = { tool: 'pen', points: [] };
    assert.equal(resolveStrokeCurveOpts(legacyStroke).curveInterpolation, 'catmull-rom');
    assert.equal(resolveStrokeCurveOpts({ ...legacyStroke, curveInterpolation: 'cardinal', curveTension: 0.2 }).curveTension, 0.2);
    assert.equal(resolveStrokeCurveOpts({ ...legacyStroke, curveInterpolation: 'linear' }).enableSplineCurves, false);

    // Linear mode: 1 step and weight 0 even with smoothing=1
    assert.equal(computeSegmentSteps(24, 1.0, { curveInterpolation: 'linear' }), 1);
    assert.equal(computeCurveWeight(1.0, 24, { curveInterpolation: 'linear' }), 0);

    // Cardinal spline: tension=0 -> wider arch, tension=0.5 -> moderate arch, tension=1 -> pure linear
    const cp0 = { x: 0, y: 20 };
    const cp1 = { x: 20, y: 0 };
    const cp2 = { x: 40, y: 0 };
    const cp3 = { x: 60, y: 20 };
    const curve = {};
    const out = {};

    prepareSegmentCurve(curve, cp0, cp1, cp2, cp3, 20, 0.5, { curveInterpolation: 'cardinal', curveTension: 0 });
    assert.equal(curve.linear, false);
    evalSegmentCurveInto(out, cp1, cp2, curve, 0.5);
    const wideArchY = out.y;

    prepareSegmentCurve(curve, cp0, cp1, cp2, cp3, 20, 0.5, { curveInterpolation: 'cardinal', curveTension: 0.65 });
    evalSegmentCurveInto(out, cp1, cp2, curve, 0.5);
    const tightArchY = out.y;
    assert.ok(wideArchY < tightArchY && tightArchY < 0, `cardinal tension controls arch depth (wide=${wideArchY}, tight=${tightArchY})`);

    assert.equal(computeSegmentSteps(20, 0.5, { curveInterpolation: 'cardinal', curveTension: 1 }), 1);
    prepareSegmentCurve(curve, cp0, cp1, cp2, cp3, 20, 0.5, { curveInterpolation: 'cardinal', curveTension: 1 });
    assert.equal(curve.linear, true);

    // Quadratic midpoint spline: segment 1..2 starts at p1 (when p0===p1) and ends at mid(p1,p2); segment 2..3 joins C1 at mid(p1,p2) -> mid(p2,p3)
    const qCurve1 = {};
    const qCurve2 = {};
    const qPts = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 40 }
    ];
    prepareSegmentCurve(qCurve1, qPts[0], qPts[0], qPts[1], qPts[2], 40, 0, { curveInterpolation: 'quadratic' });
    prepareSegmentCurve(qCurve2, qPts[0], qPts[1], qPts[2], qPts[2], 40, 0, { curveInterpolation: 'quadratic' });
    const qEnd1 = {};
    const qStart2 = {};
    const qMid2 = {};
    const qEnd2 = {};
    evalSegmentCurveInto(qEnd1, qPts[0], qPts[1], qCurve1, 1);
    evalSegmentCurveInto(qStart2, qPts[1], qPts[2], qCurve2, 0);
    evalSegmentCurveInto(qMid2, qPts[1], qPts[2], qCurve2, 0.5);
    evalSegmentCurveInto(qEnd2, qPts[1], qPts[2], qCurve2, 1);
    assert.deepEqual(qEnd1, { x: 20, y: 0 });
    assert.deepEqual(qStart2, { x: 20, y: 0 });
    assert.equal(qMid2.x, 35);
    assert.equal(qMid2.y, 5);
    assert.deepEqual(qEnd2, { x: 40, y: 20 });

    // Uniform cubic B-spline (PencilKit style): exact anchored endpoints, C0/C1/C2 interior join, convex-hull jitter smoothing
    assert.equal(normalizeCurveInterpolation('bspline'), 'bspline');
    assert.equal(resolveStrokeCurveOpts({ ...legacyStroke, curveInterpolation: 'bspline' }).curveInterpolation, 'bspline');
    assert.equal(computeCurveWeight(0, 20, { curveInterpolation: 'bspline' }), 1);
    assert.equal(computeCurveWeight(0, 20, { curveInterpolation: 'bspline', disableZeroSparseCurve: true }), 0);

    // 2-point stroke collapses to exact straight line from p1 to p2
    const b2 = {};
    const b2Out = {};
    const b2a = { x: 10, y: 20 };
    const b2b = { x: 50, y: 60 };
    prepareSegmentCurve(b2, b2a, b2a, b2b, b2b, Math.hypot(40, 40), 0.5, { curveInterpolation: 'bspline' });
    assert.equal(b2.isBSpline, true);
    assert.equal(b2.isQuad, false);
    evalSegmentCurveInto(b2Out, b2a, b2b, b2, 0);
    assert.ok(Math.abs(b2Out.x - 10) < 1e-9 && Math.abs(b2Out.y - 20) < 1e-9);
    evalSegmentCurveInto(b2Out, b2a, b2b, b2, 0.5);
    assert.ok(Math.abs(b2Out.x - 30) < 1e-9 && Math.abs(b2Out.y - 40) < 1e-9);
    evalSegmentCurveInto(b2Out, b2a, b2b, b2, 1);
    assert.ok(Math.abs(b2Out.x - 50) < 1e-9 && Math.abs(b2Out.y - 60) < 1e-9);

    // 4-point stroke with lateral jitter spike at index 1: exact anchored endpoints + C0/C1/C2 join + damped peak
    const bp = [
      { x: 0, y: 0 },
      { x: 20, y: 12 },
      { x: 40, y: 0 },
      { x: 60, y: 0 }
    ];
    const bc1 = {};
    const bc2 = {};
    const bc3 = {};
    prepareSegmentCurve(bc1, bp[0], bp[0], bp[1], bp[2], Math.hypot(20, 12), 0.5, { curveInterpolation: 'bspline' });
    prepareSegmentCurve(bc2, bp[0], bp[1], bp[2], bp[3], Math.hypot(20, 12), 0.5, { curveInterpolation: 'bspline' });
    prepareSegmentCurve(bc3, bp[1], bp[2], bp[3], bp[3], 20, 0.5, { curveInterpolation: 'bspline' });

    const eps = 1e-4;
    const pA = {};
    const pB = {};
    const pC = {};
    evalSegmentCurveInto(pA, bp[0], bp[1], bc1, 0);
    assert.ok(Math.abs(pA.x - bp[0].x) < 1e-9 && Math.abs(pA.y - bp[0].y) < 1e-9, 'bspline must anchor start');
    evalSegmentCurveInto(pA, bp[2], bp[3], bc3, 1);
    assert.ok(Math.abs(pA.x - bp[3].x) < 1e-9 && Math.abs(pA.y - bp[3].y) < 1e-9, 'bspline must anchor end');

    // C0 continuity at join between segment 1 and segment 2
    evalSegmentCurveInto(pA, bp[0], bp[1], bc1, 1);
    evalSegmentCurveInto(pB, bp[1], bp[2], bc2, 0);
    assert.ok(Math.abs(pA.x - pB.x) < 1e-9 && Math.abs(pA.y - pB.y) < 1e-9, 'bspline C0 join');
    // Peak at bp[1] is smoothly damped strictly below raw spike y=12 (approximating property)
    assert.ok(pA.y > 0 && pA.y < 10, `expected damped jitter peak (0 < y < 10), got ${pA.y}`);

    // C1 derivative continuity at join
    evalSegmentCurveInto(pC, bp[0], bp[1], bc1, 1 - eps);
    const d1xLeft = (pA.x - pC.x) / eps;
    const d1yLeft = (pA.y - pC.y) / eps;
    evalSegmentCurveInto(pC, bp[1], bp[2], bc2, eps);
    const d1xRight = (pC.x - pB.x) / eps;
    const d1yRight = (pC.y - pB.y) / eps;
    assert.ok(Math.abs(d1xLeft - d1xRight) < 0.05 && Math.abs(d1yLeft - d1yRight) < 0.05, 'bspline C1 tangent join');

    // C2 second derivative continuity at join
    const pLeft2 = {};
    const pRight2 = {};
    evalSegmentCurveInto(pLeft2, bp[0], bp[1], bc1, 1 - 2 * eps);
    evalSegmentCurveInto(pC, bp[0], bp[1], bc1, 1 - eps);
    const d2yLeft = (pA.y - 2 * pC.y + pLeft2.y) / (eps * eps);
    evalSegmentCurveInto(pC, bp[1], bp[2], bc2, eps);
    evalSegmentCurveInto(pRight2, bp[1], bp[2], bc2, 2 * eps);
    const d2yRight = (pRight2.y - 2 * pC.y + pB.y) / (eps * eps);
    assert.ok(Math.abs(d2yLeft - d2yRight) < 1.0, `bspline C2 curvature join (${d2yLeft} vs ${d2yRight})`);

    // Reusing scratch object for linear resets isBSpline cleanly
    prepareSegmentCurve(bc1, bp[0], bp[1], bp[2], bp[3], 20, 0.5, { curveInterpolation: 'linear' });
    assert.equal(bc1.isBSpline, false);
    assert.equal(bc1.linear, true);
  });

  it('places corner arcs on the outer side and eliminates self-intersecting knots on corners and dense 240Hz jittery lines', () => {
    const countOutlineSelfIntersections = (poly) => {
      if (!poly || poly.length < 4) return 0;
      const n = poly.length;
      let hits = 0;
      for (let i = 0; i < n; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % n];
        const abx = b.x - a.x;
        const aby = b.y - a.y;
        if (abx * abx + aby * aby < 1e-8) continue;
        for (let j = i + 2; j < n; j++) {
          if (i === 0 && j === n - 1) continue;
          const c = poly[j];
          const d = poly[(j + 1) % n];
          const cdx = d.x - c.x;
          const cdy = d.y - c.y;
          if (cdx * cdx + cdy * cdy < 1e-8) continue;
          const denom = abx * cdy - aby * cdx;
          if (Math.abs(denom) <= 1e-9) continue;
          const acx = c.x - a.x;
          const acy = c.y - a.y;
          const u = (acx * cdy - acy * cdx) / denom;
          const v = (acx * aby - acy * abx) / denom;
          if (u > 1e-4 && u < 1 - 1e-4 && v > 1e-4 && v < 1 - 1e-4) {
            hits++;
          }
        }
      }
      return hits;
    };

    // 1. Right/CW 90-deg corner (cross > 0 in Y-down): outer arc must sit in (+x, -y) quadrant around (60, 40)
    const cwPts = [{ x: 20, y: 40 }, { x: 60, y: 40 }, { x: 60, y: 80 }];
    const cwGeom = buildContinuousInkRibbonGeometry(cwPts, [8, 8, 8], 0, 'ios', 0.22, null, { enableSplineCurves: false });
    assert.equal(countOutlineSelfIntersections(cwGeom.outline), 0, 'CW 90-deg corner must have 0 self-intersections');
    const cwOuterArcPts = cwGeom.outline.filter((p) => p.x > 60.5 && p.y < 39.5);
    assert.ok(cwOuterArcPts.length >= 3, `expected outer arc points in (+x, -y) quadrant, got ${cwOuterArcPts.length}`);

    // 2. Left/CCW 90-deg corner (cross < 0 in Y-down): outer arc must sit in (+x, +y) quadrant around (60, 80)
    const ccwPts = [{ x: 20, y: 80 }, { x: 60, y: 80 }, { x: 60, y: 40 }];
    const ccwGeom = buildContinuousInkRibbonGeometry(ccwPts, [8, 8, 8], 0, 'ios', 0.22, null, { enableSplineCurves: false });
    assert.equal(countOutlineSelfIntersections(ccwGeom.outline), 0, 'CCW 90-deg corner must have 0 self-intersections');
    const ccwOuterArcPts = ccwGeom.outline.filter((p) => p.x > 60.5 && p.y > 80.5);
    assert.ok(ccwOuterArcPts.length >= 3, `expected outer arc points in (+x, +y) quadrant, got ${ccwOuterArcPts.length}`);

    // 3. Simulated dense 240Hz Apple Pencil raw straight line with sub-pixel jitter and zero filters
    const denseStraight = [];
    const denseWidths = [];
    for (let i = 0; i <= 140; i++) {
      const jitter = (i % 3 === 0 ? 0.34 : (i % 2 === 0 ? -0.32 : 0.08));
      denseStraight.push({ x: 20 + i * 0.65, y: 100 + i * 0.22 + jitter });
      denseWidths.push(4.6);
    }
    for (const mode of ['linear', 'catmull-rom', 'cardinal']) {
      const geom = buildContinuousInkRibbonGeometry(denseStraight, denseWidths, 0, 'ios', 0.22, null, {
        curveInterpolation: mode,
        enableSplineCurves: mode !== 'linear'
      });
      assert.equal(
        countOutlineSelfIntersections(geom.outline),
        0,
        `dense 240Hz jittery straight line (${mode}) must produce 0 ribbon knots`
      );
    }

    // 4. Short <=4.5px sharp 90-deg micro-kink at smoothing=0 must be guarded from spline overshoot
    const microCurve = {};
    prepareSegmentCurve(microCurve, { x: 0, y: 0 }, { x: 2.2, y: 0 }, { x: 2.2, y: 2.2 }, { x: 0, y: 2.2 }, 2.2, 0);
    assert.equal(microCurve.linear, true, 'sharp 90-deg micro-kink >2px at smoothing=0 must stay linear');

    // 5. Thick stroke (width=16) uses coarser spine sampling cleanly with 0 knots and exact tip alignment
    const thickWidths = denseWidths.map(() => 16);
    const thickGeom = buildContinuousInkRibbonGeometry(denseStraight, thickWidths, 0, 'ios', 0.22, null, {
      curveInterpolation: 'catmull-rom',
      enableSplineCurves: true
    });
    assert.equal(countOutlineSelfIntersections(thickGeom.outline), 0, 'thick dense ribbon must produce 0 knots');
    const thinGeom = buildContinuousInkRibbonGeometry(denseStraight, denseWidths, 0, 'ios', 0.22, null, {
      curveInterpolation: 'catmull-rom',
      enableSplineCurves: true
    });
    assert.ok(
      thickGeom.outline.length <= thinGeom.outline.length,
      `thickness-aware ribbon spine avoids excess vertices (${thickGeom.outline.length} vs ${thinGeom.outline.length})`
    );
  });

  it('guarantees loop-free prepareSegmentCurve tangents and zero ribbon knots on tight iOS cursive loops, sub-pixel steps & micro-backtracks at smoothing=0.35', () => {
    const countOutlineSelfIntersections = (poly, maxLocalIdxSpan = Infinity) => {
      if (!poly || poly.length < 4) return 0;
      const n = poly.length;
      let hits = 0;
      for (let i = 0; i < n; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % n];
        const abx = b.x - a.x;
        const aby = b.y - a.y;
        if (abx * abx + aby * aby < 1e-8) continue;
        for (let j = i + 2; j < n; j++) {
          if (i === 0 && j === n - 1) continue;
          const circSpan = Math.min(j - i, n - (j - i));
          if (circSpan > maxLocalIdxSpan) continue;
          const c = poly[j];
          const d = poly[(j + 1) % n];
          const cdx = d.x - c.x;
          const cdy = d.y - c.y;
          if (cdx * cdx + cdy * cdy < 1e-8) continue;
          const denom = abx * cdy - aby * cdx;
          if (Math.abs(denom) <= 1e-9) continue;
          const acx = c.x - a.x;
          const acy = c.y - a.y;
          const u = (acx * cdy - acy * cdx) / denom;
          const v = (acx * aby - acy * abx) / denom;
          if (u > 1e-4 && u < 1 - 1e-4 && v > 1e-4 && v < 1 - 1e-4) {
            hits++;
          }
        }
      }
      return hits;
    };

    // 1. Sub-pixel segment sandwiched between long chords must stay monotone forward along chord
    const subCurve = {};
    const subOut = {};
    const sp0 = { x: 0, y: 0 };
    const sp1 = { x: 24, y: 0 };
    const sp2 = { x: 24.3, y: 0.05 };
    const sp3 = { x: 24, y: 22 };
    for (const mode of ['catmull-rom', 'cardinal']) {
      for (const sm of [0, 0.35, 0.95]) {
        prepareSegmentCurve(subCurve, sp0, sp1, sp2, sp3, Math.hypot(sp2.x - sp1.x, sp2.y - sp1.y), sm, { curveInterpolation: mode });
        const dx = sp2.x - sp1.x;
        const dy = sp2.y - sp1.y;
        const segSq = dx * dx + dy * dy;
        let prevProj = 0;
        for (let k = 1; k <= 12; k++) {
          evalSegmentCurveInto(subOut, sp1, sp2, subCurve, k / 12);
          const proj = ((subOut.x - sp1.x) * dx + (subOut.y - sp1.y) * dy) / segSq;
          assert.ok(proj >= prevProj - 1e-6, `${mode} sm=${sm} sub-pixel curve backtracked along chord (proj=${proj} < ${prevProj})`);
          prevProj = proj;
        }
      }
    }

    // 2. Non-self-crossing tight S-curve at 240Hz with noise + thick nib: strictly 0 total self-intersections
    const sCurvePts = [];
    const sCurveWidths = [];
    for (let i = 0; i <= 140; i++) {
      const t = i / 140;
      const jitX = i % 5 === 0 ? -0.40 : (i % 3 === 0 ? 0.32 : 0);
      const jitY = i % 4 === 0 ? 0.36 : -0.22;
      sCurvePts.push({
        x: 30 + t * 140 + jitX,
        y: 80 + Math.sin(t * Math.PI * 2.5) * 26 + jitY
      });
      sCurveWidths.push(8.5);
    }
    for (const mode of ['catmull-rom', 'cardinal', 'quadratic']) {
      for (const sm of [0, 0.35]) {
        const sGeom = buildContinuousInkRibbonGeometry(sCurvePts, sCurveWidths, sm, 'ios', 0.30, null, {
          curveInterpolation: mode,
          enableSplineCurves: true
        });
        assert.equal(
          countOutlineSelfIntersections(sGeom.outline),
          0,
          `iOS tight S-curve (${mode}, smoothing=${sm}) must produce 0 total ribbon self-intersections`
        );
      }
    }

    // 3. Dense 240Hz noisy self-crossing cursive "elle" loops with thick nib: 0 local knots & counter hole preserved
    const cursivePts = [];
    const cursiveWidths = [];
    for (let i = 0; i <= 180; i++) {
      const t = i / 180;
      const a = t * Math.PI * 4.5;
      const jitterX = (i % 5 === 0 ? -0.42 : (i % 3 === 0 ? 0.36 : 0));
      const jitterY = (i % 4 === 0 ? 0.38 : (i % 2 === 0 ? -0.25 : 0.1));
      cursivePts.push({
        x: 40 + t * 90 + Math.cos(a) * 14 + jitterX,
        y: 90 - Math.sin(a) * 26 + jitterY
      });
      cursiveWidths.push(8.5);
    }

    for (const mode of ['catmull-rom', 'cardinal', 'quadratic']) {
      for (const sm of [0, 0.35]) {
        const geom = buildContinuousInkRibbonGeometry(cursivePts, cursiveWidths, sm, 'ios', 0.30, null, {
          curveInterpolation: mode,
          enableSplineCurves: true
        });
        assert.equal(
          countOutlineSelfIntersections(geom.outline, 28),
          0,
          `iOS tight cursive loops (${mode}, smoothing=${sm}) must produce 0 local ribbon knots`
        );
      }
    }
  });

  it('preserves open inner counters on small handwritten e/o letters, distinguishes spline modes on desktop perfTier=low, and supports disableVisualFilters', () => {
    const pointInPoly = (pt, poly) => {
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i].x, yi = poly[i].y;
        const xj = poly[j].x, yj = poly[j].y;
        const intersect = ((yi > pt.y) !== (yj > pt.y)) &&
          (pt.x < (xj - xi) * (pt.y - yi) / ((yj - yi) || 1e-9) + xi);
        if (intersect) inside = !inside;
      }
      return inside;
    };

    // 1. Small handwritten 'o' loop (radius ~5.5px = ~11px counter, long spine arc ~35px) with width=3.2px (r=1.6px)
    const oPts = [];
    const oWidths = [];
    const cx = 60, cy = 60;
    for (let i = 0; i <= 28; i++) {
      const a = (i / 28) * Math.PI * 2.08;
      oPts.push({ x: cx + Math.cos(a) * 5.2, y: cy + Math.sin(a) * 6.4 });
      oWidths.push(3.2);
    }
    for (const mode of ['catmull-rom', 'linear']) {
      const geom = buildContinuousInkRibbonGeometry(oPts, oWidths, 0.35, 'desktop', 0.22, { perfTier: 'low' }, {
        curveInterpolation: mode,
        enableSplineCurves: mode !== 'linear'
      });
      assert.ok(geom.outline && geom.outline.length >= 24, `expected open contour on 'o' (${mode})`);
      assert.equal(
        pointInPoly({ x: cx, y: cy }, geom.outline),
        false,
        `hollow center of small 'o' (${mode}) must NOT be collapsed/filled solid`
      );
    }

    // 2. Desktop perfTier='low' (Surface Go 1 60Hz): Catmull-Rom, Cardinal, Quadratic, Linear produce distinct silhouettes
    const wavePts = [
      { x: 10, y: 40 },
      { x: 24, y: 24 },
      { x: 42, y: 24 },
      { x: 56, y: 40 }
    ];
    const waveW = [3, 3, 3, 3];
    const lowCaps = { perfTier: 'low', refreshTier: 'standard' };
    const topMidY = (mode) => {
      const g = buildContinuousInkRibbonGeometry(wavePts, waveW, 0.35, 'desktop', 0.22, lowCaps, {
        curveInterpolation: mode,
        curveTension: 0.2,
        enableSplineCurves: mode !== 'linear'
      });
      let minY = Infinity;
      const targetX = 33;
      for (let i = 0; i < g.outline.length; i++) {
        const a = g.outline[i];
        const b = g.outline[(i + 1) % g.outline.length];
        if ((a.x <= targetX && b.x >= targetX) || (b.x <= targetX && a.x >= targetX)) {
          const dx = b.x - a.x;
          const t = Math.abs(dx) < 1e-6 ? 0.5 : (targetX - a.x) / dx;
          const yAt = a.y + (b.y - a.y) * t;
          if (yAt < minY) minY = yAt;
        }
      }
      return minY;
    };
    const yLin = topMidY('linear');
    const yCat = topMidY('catmull-rom');
    const yCard = topMidY('cardinal');
    // Cardinal and Catmull-Rom overshoot the flat plateau upward (smaller Y) differently; linear sits at 22.5 while quadratic corners stay rounded lower or equal at 22.5
    assert.ok(yCard < yCat && yCat < yLin - 0.5,
      `expected cardinal(${yCard}) < catmull(${yCat}) < linear(${yLin}) on desktop perfTier=low`);
    // Also check at corner x=24 where quadratic rounds inside linear while linear stays sharp at 22.5
    const cornerTopY = (mode) => {
      const g = buildContinuousInkRibbonGeometry(wavePts, waveW, 0.35, 'desktop', 0.22, lowCaps, {
        curveInterpolation: mode,
        curveTension: 0.2,
        enableSplineCurves: mode !== 'linear'
      });
      let minY = Infinity;
      const targetX = 24;
      for (let i = 0; i < g.outline.length; i++) {
        const a = g.outline[i];
        const b = g.outline[(i + 1) % g.outline.length];
        if ((a.x <= targetX && b.x >= targetX) || (b.x <= targetX && a.x >= targetX)) {
          const dx = b.x - a.x;
          const t = Math.abs(dx) < 1e-6 ? 0.5 : (targetX - a.x) / dx;
          const yAt = a.y + (b.y - a.y) * t;
          if (yAt < minY) minY = yAt;
        }
      }
      return minY;
    };
    const yCornerLin = cornerTopY('linear');
    const yCornerQuad = cornerTopY('quadratic');
    assert.ok(yCornerQuad > yCornerLin + 0.5,
      `expected quadratic(${yCornerQuad}) to round corner inward vs linear(${yCornerLin})`);

    // 3. resolveStrokeCurveOpts with disableVisualFilters forces raw linear
    const rawOpts = resolveStrokeCurveOpts(
      { tool: 'pen', curveInterpolation: 'catmull-rom', curveTension: 0.2 },
      { disableVisualFilters: true, enableSplineCurves: true },
      { physicalDensityRatio: 1.4 }
    );
    assert.equal(rawOpts.disableVisualFilters, true);
    assert.equal(rawOpts.enableSplineCurves, false);
    assert.equal(rawOpts.curveInterpolation, 'linear');
    assert.equal(rawOpts.physicalDensityRatio, 1.4);
  });

  it('emits single-fill same-winding quads and joint circles in both full and live batch modes', () => {
    const pts = [
      { x: 10, y: 10 },
      { x: 30, y: 10 },
      { x: 24, y: 10 }, // straight-line backtrack simulating noisy iPadOS coalesced sample
      { x: 55, y: 10 },
      { x: 80, y: 26 }
    ];
    const widths = [3, 6, 4.5, 8, 2.5];
    const geom = buildQuadCircleInkRibbonGeometry(pts, widths, 0, 'ios', 0.22, null, { enableSplineCurves: false });
    assert.equal(geom.circles.length, pts.length);
    assert.ok(geom.quads.length >= 1);

    // Every quad must share positive signed area in Y-down coordinates to match arc(..., false)
    for (const q of geom.quads) {
      let signedArea2 = 0;
      for (let i = 0; i < q.length; i++) {
        const a = q[i];
        const b = q[(i + 1) % q.length];
        signedArea2 += a.x * b.y - b.x * a.y;
      }
      assert.ok(signedArea2 > 0, `expected positive Y-down winding matching arc(..., false), got ${signedArea2}`);
    }

    // Enclosed smaller circle skips redundant quad
    const enclosed = buildQuadCircleInkRibbonGeometry(
      [{ x: 10, y: 10 }, { x: 11, y: 10 }],
      [20, 2],
      0,
      'desktop',
      0.22,
      null,
      { enableSplineCurves: false }
    );
    assert.equal(enclosed.circles.length, 2);
    assert.equal(enclosed.quads.length, 0);

    // Both full and batch render emit exactly one beginPath() and one fill() with clockwise arcs
    const makeCtx = () => {
      const log = { begins: 0, fills: 0, arcs: 0, ccwArcs: 0, closes: 0 };
      return {
        log,
        beginPath() { log.begins++; },
        moveTo() {},
        lineTo() {},
        arc(_x, _y, _r, _s, _e, ccw) { log.arcs++; if (ccw) log.ccwArcs++; },
        closePath() { log.closes++; },
        fill() { log.fills++; }
      };
    };

    const fullCtx = makeCtx();
    fillQuadCircleInkRibbon(fullCtx, pts, widths, 0.35, 'ios', 0.22, null, { enableSplineCurves: true });
    assert.equal(fullCtx.log.begins, 1);
    assert.equal(fullCtx.log.fills, 1);
    assert.ok(fullCtx.log.arcs >= pts.length);
    assert.equal(fullCtx.log.ccwArcs, 0);
    assert.ok(fullCtx.log.closes >= 1);

    const batchCtx = makeCtx();
    fillQuadCircleBatchRibbon(batchCtx, pts, 2, pts.length, widths, 0.22, { platform: 'ios', enableSplineCurves: true });
    assert.equal(batchCtx.log.begins, 1);
    assert.equal(batchCtx.log.fills, 1);
    assert.ok(batchCtx.log.arcs >= 2);
    assert.equal(batchCtx.log.ccwArcs, 0);
    assert.ok(batchCtx.log.closes >= 1);
  });
});
