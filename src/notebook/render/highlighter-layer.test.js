import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeHighlighterLayerParams,
  acquireClearedHighlighterLayer,
  releaseHighlighterLayerSurface
} from './highlighter-layer.js';

describe('highlighter-layer uniform compositing', () => {
  it('merges same-opacity overlapping highlighter strokes at relative alpha 1.0', () => {
    const params = computeHighlighterLayerParams([
      { tool: 'highlighter', opacity: 0.35 },
      { tool: 'highlighter', opacity: 0.35 },
      { tool: 'highlighter', opacity: 0.35 }
    ]);
    assert.equal(params.layerAlpha, 0.35);
    assert.deepEqual(params.relativeAlphas, [1, 1, 1]);
  });

  it('normalizes mixed highlighter opacities against peak layer alpha', () => {
    const params = computeHighlighterLayerParams([
      { tool: 'highlighter', opacity: 0.20 },
      { tool: 'highlighter', opacity: 0.50 }
    ]);
    assert.equal(params.layerAlpha, 0.50);
    assert.equal(params.relativeAlphas[0], 0.4);
    assert.equal(params.relativeAlphas[1], 1);
  });

  it('handles empty list safely', () => {
    assert.deepEqual(computeHighlighterLayerParams([]), { layerAlpha: 0, relativeAlphas: [] });
  });

  it('shrinks oversized pooled highlighter scratch canvas when reused for much smaller area', () => {
    const prevOffscreen = globalThis.OffscreenCanvas;
    class MockOffscreenCanvas {
      constructor(w, h) {
        this.width = w;
        this.height = h;
      }
      getContext() {
        return {
          save() {},
          restore() {},
          setTransform() {},
          clearRect() {}
        };
      }
    }
    globalThis.OffscreenCanvas = MockOffscreenCanvas;
    releaseHighlighterLayerSurface();
    try {
      const large = acquireClearedHighlighterLayer(2000, 1500);
      assert.ok(large);
      assert.equal(large.canvas.width, 2000);
      assert.equal(large.canvas.height, 1500);

      const small = acquireClearedHighlighterLayer(300, 300);
      assert.ok(small);
      assert.equal(small.canvas.width, 300);
      assert.equal(small.canvas.height, 300);
    } finally {
      releaseHighlighterLayerSurface();
      globalThis.OffscreenCanvas = prevOffscreen;
    }
  });
});
