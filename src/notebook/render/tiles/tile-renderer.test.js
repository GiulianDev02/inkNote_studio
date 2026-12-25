import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  WORKER_PACKED_STRIDE,
  buildStrokeRenderOptsFromContext,
  serializeStrokeForRenderWorker,
  encodeTileBatchStrokes,
  decodeTileBatchStrokes,
  renderTileTransientOntoContext
} from './tile-renderer.js';
import { releaseHighlighterLayerSurface } from '../highlighter-layer.js';
import { packStroke } from '../../../shared/persistence/serialization.js';
import { setNonEnumerable } from '../stroke-geometry.js';

describe('tile-renderer transferable Float32Array batch encoding', () => {
  it('round-trips strokes, pointer types, epoch timestamps, metadata, and _postSmoothCache identically to serializeStrokeForRenderWorker', () => {
    const strokeA = {
      tool: 'pen',
      color: '#1e3a8a',
      size: 3.5,
      opacity: 0.9,
      style: 'solid',
      smoothing: 0.45,
      smoothingAlgorithm: 'hybrid',
      curveInterpolation: 'cardinal',
      curveTension: 0.35,
      captureScale: 1.5,
      widthScale: 0.6667,
      postBaked: true,
      isShape: false,
      inkParams: { lightMul: 0.4, heavyMul: 1.4, curve: 1.1, speedWeight: 0.3 },
      points: [
        { x: 100.25, y: 200.5, pressure: 0.42, tiltX: -12, tiltY: 18, twist: 45, speed: 145.5, pointerType: 'pen', timeStamp: 1734000000100 },
        { x: 112.75, y: 215.125, pressure: 0.68, tiltX: -10, tiltY: 16, twist: 120, speed: 210.25, pointerType: 'touch', timeStamp: 1734000000116 },
        { x: 124.5, y: 228.0, pressure: 0.5, tiltX: 0, tiltY: 0, speed: 0, pointerType: 'mouse', timeStamp: 0 }
      ]
    };

    const legacyStroke = {
      tool: 'pencil',
      color: '#333333',
      size: 2.0,
      opacity: 1.0,
      style: 'solid',
      smoothing: 0.2,
      smoothingAlgorithm: 'auto',
      captureScale: 0.5,
      cumulativeOverlap: true,
      points: [
        { x: 40, y: 50, pointerType: 'eraser', timeStamp: 1000 },
        { x: 52, y: 64, pressure: 0.8, timeStamp: 1020 }
      ]
    };
    setNonEnumerable(legacyStroke, '_postSmoothCache', {
      key: 'legacy-key-1',
      points: [
        { x: 40.1, y: 50.2, pressure: 0.5, timeStamp: 1000 },
        { x: 51.9, y: 63.8, pressure: 0.8, timeStamp: 1020 }
      ]
    });

    const encoded = encodeTileBatchStrokes([strokeA, null, legacyStroke]);
    assert.ok(encoded.packedPoints instanceof Float32Array);
    // 3 + 2 + 2 = 7 points -> 7 * 8 floats
    assert.equal(encoded.packedPoints.length, 7 * WORKER_PACKED_STRIDE);
    assert.equal(encoded.strokeMetas.length, 3);
    assert.equal(encoded.strokeMetas[1], null);

    // Simulate zero-copy Transferable move across worker boundary
    const transferred = structuredClone(encoded, { transfer: [encoded.packedPoints.buffer] });
    // Original batch buffer is detached without affecting caller strokes
    assert.equal(encoded.packedPoints.byteLength, 0);

    const decoded = decodeTileBatchStrokes(transferred);
    assert.equal(decoded.length, 3);
    assert.equal(decoded[1], null);

    const expectedA = serializeStrokeForRenderWorker(strokeA);
    const actualA = decoded[0];
    assert.equal(actualA.tool, expectedA.tool);
    assert.equal(actualA.color, expectedA.color);
    assert.equal(actualA.size, expectedA.size);
    assert.equal(actualA.opacity, expectedA.opacity);
    assert.equal(actualA.curveInterpolation, expectedA.curveInterpolation);
    assert.equal(actualA.curveTension, expectedA.curveTension);
    assert.equal(actualA.captureScale, expectedA.captureScale);
    assert.equal(actualA.widthScale, expectedA.widthScale);
    assert.equal(actualA.postBaked, true);
    assert.deepEqual(actualA.inkParams, expectedA.inkParams);
    assert.equal(actualA.points.length, expectedA.points.length);
    for (let i = 0; i < expectedA.points.length; i++) {
      assert.ok(Math.abs(actualA.points[i].x - expectedA.points[i].x) < 1e-3);
      assert.ok(Math.abs(actualA.points[i].y - expectedA.points[i].y) < 1e-3);
      assert.ok(Math.abs(actualA.points[i].pressure - expectedA.points[i].pressure) < 1e-4);
      assert.ok(Math.abs(actualA.points[i].twist - expectedA.points[i].twist) < 1e-3);
      assert.equal(actualA.points[i].pointerType, expectedA.points[i].pointerType);
      assert.ok(Math.abs(actualA.points[i].timeStamp - expectedA.points[i].timeStamp) < 1e-3);
    }
    assert.equal(actualA.points[0].twist, 45);
    assert.equal(actualA.points[1].twist, 120);
    assert.equal(actualA.points[2].twist, 0);

    const expectedLegacy = serializeStrokeForRenderWorker(legacyStroke);
    const actualLegacy = decoded[2];
    assert.equal(actualLegacy.cumulativeOverlap, true);
    assert.equal(actualLegacy.points[0].pointerType, 'eraser');
    assert.equal(actualLegacy.points[0].pressure, 0.5);
    assert.equal(actualLegacy.postSmoothCache.key, expectedLegacy.postSmoothCache.key);
    assert.equal(actualLegacy.postSmoothCache.points.length, 2);
    assert.ok(Math.abs(actualLegacy.postSmoothCache.points[1].x - 51.9) < 1e-3);
    assert.equal(actualLegacy.postSmoothCache.points[1].timeStamp, 1020);
  });

  it('never detaches or mutates caller stroke._packedCache when transferring batch buffer', () => {
    const stroke = {
      tool: 'pen',
      color: '#000000',
      size: 2,
      opacity: 1.0,
      style: 'solid',
      postBaked: true,
      points: [
        { x: 10, y: 20, pressure: 0.6, pointerType: 'pen' },
        { x: 30, y: 40, pressure: 0.7, pointerType: 'pen' }
      ]
    };
    const packed = packStroke(stroke);
    assert.ok(stroke._packedCache);
    const cachedLenBefore = stroke._packedCache.packed.length;

    const encoded = encodeTileBatchStrokes([stroke]);
    structuredClone(encoded, { transfer: [encoded.packedPoints.buffer] });

    assert.equal(encoded.packedPoints.byteLength, 0);
    assert.equal(stroke._packedCache.packed.length, cachedLenBefore);
    assert.equal(stroke._packedCache.packed[0], 10);
    assert.equal(packed.packed[1], 20);
  });

  it('handles empty arrays and zero-point strokes cleanly', () => {
    const emptyBatch = encodeTileBatchStrokes([]);
    assert.deepEqual(emptyBatch.strokeMetas, []);
    assert.equal(emptyBatch.packedPoints.length, 0);
    assert.deepEqual(decodeTileBatchStrokes(emptyBatch), []);

    const zeroPtBatch = encodeTileBatchStrokes([{ tool: 'pen', color: '#000', size: 2, points: [] }]);
    assert.equal(zeroPtBatch.packedPoints.length, 0);
    const decoded = decodeTileBatchStrokes(zeroPtBatch);
    assert.equal(decoded.length, 1);
    assert.deepEqual(decoded[0].points, []);
  });

  it('forwards enableSpeedWidthModulation, enableDirectionalNib, and disableVisualFilters via buildStrokeRenderOptsFromContext', () => {
    const opts = buildStrokeRenderOptsFromContext({
      platformFamily: 'ios',
      defaultSmoothing: 0.25,
      defaultSmoothingAlgorithm: 'hybrid',
      inkPipeline: {
        enablePostSmoothing: true,
        enableZoomOutPostSmoothing: false,
        enableDiagonalWobbleFilter: true,
        enableWidthSmoothing: false,
        enableSpeedWidthModulation: false,
        enableDirectionalNib: false,
        useQuadCircleFill: true,
        enableDynamicEntryTaper: true,
        disableVisualFilters: true
      }
    }, { renderDpr: 2 });

    assert.equal(opts.platformFamily, 'ios');
    assert.equal(opts.renderDpr, 2);
    assert.equal(opts.enableSpeedWidthModulation, false);
    assert.equal(opts.enableDirectionalNib, false);
    assert.equal(opts.disableVisualFilters, true);
    assert.equal(opts.enableDiagonalWobbleFilter, true);
    assert.equal(opts.enableWidthSmoothing, false);
    assert.equal(opts.inkFillMode, 'quadCircle');
    assert.equal(opts.useQuadCircleFill, true);
    assert.equal(opts.enableDynamicEntryTaper, true);
  });
});

describe('tile-renderer transient pooled highlighter compositing', () => {
  it('reuses pooled highlighter layer surface across calls instead of allocating per-call canvases', () => {
    const prevOffscreen = globalThis.OffscreenCanvas;
    let offscreenCount = 0;

    class MockOffscreenCanvas {
      constructor(w, h) {
        this.width = w;
        this.height = h;
        offscreenCount++;
      }
      getContext() {
        return {
          save() {},
          restore() {},
          setTransform() {},
          clearRect() {},
          beginPath() {},
          rect() {},
          clip() {},
          moveTo() {},
          lineTo() {},
          arc() {},
          closePath() {},
          fill() {},
          stroke() {}
        };
      }
    }

    globalThis.OffscreenCanvas = MockOffscreenCanvas;
    releaseHighlighterLayerSurface();
    try {
      const drawCalls = [];
      const ctx = {
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        clip() {},
        drawImage(...args) { drawCalls.push(args); }
      };
      const tile = { x: 0, y: 0, w: 256, h: 256 };
      const hlStrokes = [
        {
          tool: 'highlighter',
          color: '#fde047',
          size: 10,
          opacity: 0.35,
          points: [{ x: 10, y: 20, pressure: 0.5 }, { x: 120, y: 20, pressure: 0.5 }]
        },
        {
          tool: 'highlighter',
          color: '#fde047',
          size: 10,
          opacity: 0.35,
          points: [{ x: 40, y: 10, pressure: 0.5 }, { x: 40, y: 120, pressure: 0.5 }]
        }
      ];

      renderTileTransientOntoContext(ctx, tile, 1.5, false, { hlStrokes });
      renderTileTransientOntoContext(ctx, tile, 1.5, false, { hlStrokes });

      assert.equal(offscreenCount, 1, 'must allocate pooled highlighter layer at most once across calls');
      assert.equal(drawCalls.length, 2);
      assert.equal(drawCalls[0][1], 0);
      assert.equal(drawCalls[0][2], 0);
      assert.equal(drawCalls[0][3], Math.round(256 * 1.5));
      assert.equal(drawCalls[0][4], Math.round(256 * 1.5));
      assert.equal(drawCalls[0][5], 0);
      assert.equal(drawCalls[0][6], 0);
      assert.equal(drawCalls[0][7], 256);
      assert.equal(drawCalls[0][8], 256);
    } finally {
      releaseHighlighterLayerSurface();
      globalThis.OffscreenCanvas = prevOffscreen;
    }
  });
});
