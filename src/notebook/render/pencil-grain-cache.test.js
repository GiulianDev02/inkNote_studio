import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { renderPencilDot, releasePencilGrainCaches } from './pencil-grain.js';

function installMockOffscreenCanvas() {
  const prevOffscreen = globalThis.OffscreenCanvas;
  const created = [];

  class MockOffscreenCanvas {
    constructor(w, h) {
      this.width = w;
      this.height = h;
      created.push(this);
    }

    getContext() {
      const width = this.width;
      const height = this.height;
      return {
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData() {},
        clearRect() {},
        save() {},
        restore() {},
        canvas: { width, height }
      };
    }
  }

  globalThis.OffscreenCanvas = MockOffscreenCanvas;
  return {
    created,
    restore() {
      globalThis.OffscreenCanvas = prevOffscreen;
    }
  };
}

function createMockDrawCtx() {
  return {
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    fillStyle: '#000000',
    save() {},
    restore() {},
    beginPath() {},
    arc() {},
    rect() {},
    fill() {},
    createPattern(tile) {
      return { tile };
    }
  };
}

describe('pencil-grain bounded LRU cache & explicit cache release', () => {
  let restoreOffscreen = null;

  afterEach(() => {
    releasePencilGrainCaches();
    if (restoreOffscreen) {
      restoreOffscreen();
      restoreOffscreen = null;
    }
  });

  it('bounds graphite tile cache at 24 colors and releases evicted + cleared surfaces', () => {
    const env = installMockOffscreenCanvas();
    restoreOffscreen = env.restore;

    const ctx = createMockDrawCtx();
    const pt = { x: 100, y: 120, pressure: 0.5 };

    for (let i = 0; i < 28; i++) {
      const hex = `#${i.toString(16).padStart(2, '0')}1122`;
      renderPencilDot(ctx, pt, 4, hex, 1, 123);
    }

    assert.equal(env.created.length, 28);
    // First 4 evicted once cache size exceeded 24
    for (let i = 0; i < 4; i++) {
      assert.equal(env.created[i].width, 0);
      assert.equal(env.created[i].height, 0);
    }
    // Recent 24 remain active until explicit release
    for (let i = 4; i < 28; i++) {
      assert.equal(env.created[i].width, 96);
      assert.equal(env.created[i].height, 96);
    }

    releasePencilGrainCaches();
    for (let i = 4; i < 28; i++) {
      assert.equal(env.created[i].width, 0);
      assert.equal(env.created[i].height, 0);
    }
  });
});
