import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  renderPencilDot,
  renderPencilGraphiteStroke,
  releasePencilGrainCaches,
  resolvePencilGrainTier,
  GRAPHITE_TILE_SIZE
} from './pencil-grain.js';

function installMockOffscreenCanvas() {
  const prevOffscreen = globalThis.OffscreenCanvas;
  const created = [];

  class MockOffscreenCanvas {
    constructor(w, h) {
      this.width = w;
      this.height = h;
      this.lastImageData = null;
      created.push(this);
    }

    getContext() {
      const self = this;
      const width = this.width;
      const height = this.height;
      return {
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData(img) {
          self.lastImageData = img;
        },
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
  const filledPatterns = [];
  return {
    filledPatterns,
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    fillStyle: '#000000',
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    rect() {},
    closePath() {},
    fill() {
      filledPatterns.push({ fillStyle: this.fillStyle, alpha: this.globalAlpha });
    },
    createPattern(tile) {
      return { tile, setTransform() {} };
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

  it('bounds graphite tile cache at 24 entries and releases evicted + cleared surfaces', () => {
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
      assert.equal(env.created[i].width, GRAPHITE_TILE_SIZE);
      assert.equal(env.created[i].height, GRAPHITE_TILE_SIZE);
    }

    releasePencilGrainCaches();
    for (let i = 4; i < 28; i++) {
      assert.equal(env.created[i].width, 0);
      assert.equal(env.created[i].height, 0);
    }
  });

  it('increases graphite grain density monotonically with pressure on the same paper tooth', () => {
    const env = installMockOffscreenCanvas();
    restoreOffscreen = env.restore;

    assert.equal(resolvePencilGrainTier(0.15), 0);
    assert.equal(resolvePencilGrainTier(0.45), 1);
    assert.equal(resolvePencilGrainTier(0.65), 2);
    assert.equal(resolvePencilGrainTier(0.92), 3);

    const ctx = createMockDrawCtx();
    const pressures = [0.15, 0.45, 0.65, 0.92];
    const tiles = [];
    for (const p of pressures) {
      renderPencilDot(ctx, { x: 50, y: 50, pressure: p }, 5, '#1e293b', 1, 0);
      tiles.push(env.created[env.created.length - 1].lastImageData.data);
    }

    assert.equal(env.created.length, 4);

    const stats = tiles.map((data) => {
      let covered = 0;
      let sumAlpha = 0;
      const total = GRAPHITE_TILE_SIZE * GRAPHITE_TILE_SIZE;
      for (let i = 3; i < data.length; i += 4) {
        const a = data[i];
        if (a > 0) covered++;
        sumAlpha += a;
      }
      return { ratio: covered / total, meanAlpha: sumAlpha / (total * 255) };
    });

    // Light pressure leaves noticeable open paper valleys (~25%+ empty), heavy fills them (~95%+)
    assert.ok(stats[0].ratio < 0.72, `expected airy light-pressure coverage < 0.72, got ${stats[0].ratio}`);
    assert.ok(stats[3].ratio > 0.95, `expected dense heavy-pressure coverage > 0.95, got ${stats[3].ratio}`);
    for (let t = 1; t < stats.length; t++) {
      assert.ok(stats[t].ratio > stats[t - 1].ratio, `tier ${t} coverage must exceed tier ${t - 1}`);
      assert.ok(stats[t].meanAlpha > stats[t - 1].meanAlpha, `tier ${t} meanAlpha must exceed tier ${t - 1}`);
    }

    // Pixel-wise monotonic alignment across tiers on identical paper coordinates
    const totalBytes = GRAPHITE_TILE_SIZE * GRAPHITE_TILE_SIZE * 4;
    for (let i = 3; i < totalBytes; i += 4) {
      assert.ok(
        tiles[0][i] <= tiles[1][i] && tiles[1][i] <= tiles[2][i] && tiles[2][i] <= tiles[3][i],
        `pixel alpha must rise monotonically with pressure tier at byte ${i}`
      );
    }

    // Heavy stroke uses denser grain for body/core while keeping skirt edge sparser
    const heavyStroke = {
      tool: 'pencil',
      color: '#1e293b',
      size: 6,
      opacity: 1,
      smoothing: 0,
      points: [
        { x: 10, y: 20, pressure: 0.92, tiltX: 0, tiltY: 0 },
        { x: 40, y: 20, pressure: 0.92, tiltX: 0, tiltY: 0 },
        { x: 70, y: 20, pressure: 0.92, tiltX: 0, tiltY: 0 }
      ]
    };
    const drawCtx = createMockDrawCtx();
    renderPencilGraphiteStroke(drawCtx, heavyStroke, heavyStroke.points, [6, 6, 6], 0, '#1e293b', 1);
    assert.ok(drawCtx.filledPatterns.length >= 3);
    const skirtTile = drawCtx.filledPatterns[0].fillStyle.tile;
    const bodyTile = drawCtx.filledPatterns[1].fillStyle.tile;
    assert.notEqual(skirtTile, bodyTile, 'heavy stroke skirt edge should use sparser grain tile than body');
  });
});

