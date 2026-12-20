import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  renderPencilDot,
  renderPencilGraphiteStroke,
  releasePencilGrainCaches,
  resolvePencilGrainTier,
  computePencilLayerAlphas,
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

function createMockDrawCtx({ withDrawImage = true } = {}) {
  const filledPatterns = [];
  const dabs = [];
  const rotations = [];
  const ctx = {
    filledPatterns,
    dabs,
    rotations,
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    fillStyle: '#000000',
    save() {},
    restore() {},
    translate() {},
    rotate(a) {
      rotations.push(a);
    },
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
  if (withDrawImage) {
    ctx.drawImage = (img, sx, sy, sw, sh, dx, dy, dw, dh) => {
      dabs.push({ img, sx, sy, sw, sh, dx, dy, dw, dh, alpha: ctx.globalAlpha });
    };
  }
  return ctx;
}

describe('pencil-grain realistic graphite stamp engine & bounded LRU caches', () => {
  let restoreOffscreen = null;

  afterEach(() => {
    releasePencilGrainCaches();
    if (restoreOffscreen) {
      restoreOffscreen();
      restoreOffscreen = null;
    }
  });

  it('bounds fallback tile cache at 24 entries and stamp atlas cache at 16 entries, releasing all surfaces', () => {
    const env = installMockOffscreenCanvas();
    restoreOffscreen = env.restore;

    const fallbackCtx = createMockDrawCtx({ withDrawImage: false });
    const pt = { x: 100, y: 120, pressure: 0.5 };
    for (let i = 0; i < 28; i++) {
      const hex = `#${i.toString(16).padStart(2, '0')}1122`;
      renderPencilDot(fallbackCtx, pt, 4, hex, 1, 123);
    }

    assert.equal(env.created.length, 28);
    for (let i = 0; i < 4; i++) {
      assert.equal(env.created[i].width, 0);
      assert.equal(env.created[i].height, 0);
    }
    for (let i = 4; i < 28; i++) {
      assert.equal(env.created[i].width, GRAPHITE_TILE_SIZE);
      assert.equal(env.created[i].height, GRAPHITE_TILE_SIZE);
    }

    const stampStart = env.created.length;
    const stampCtx = createMockDrawCtx({ withDrawImage: true });
    for (let i = 0; i < 20; i++) {
      const hex = `#${i.toString(16).padStart(2, '0')}3344`;
      renderPencilDot(stampCtx, pt, 4, hex, 1, 456);
    }

    assert.equal(env.created.length - stampStart, 20);
    // First 4 stamp atlases evicted once LRU exceeded 16
    for (let i = stampStart; i < stampStart + 4; i++) {
      assert.equal(env.created[i].width, 0);
      assert.equal(env.created[i].height, 0);
    }
    for (let i = stampStart + 4; i < env.created.length; i++) {
      assert.equal(env.created[i].width, 128);
      assert.equal(env.created[i].height, 128);
    }

    releasePencilGrainCaches();
    for (let i = 4; i < env.created.length; i++) {
      assert.equal(env.created[i].width, 0);
      assert.equal(env.created[i].height, 0);
    }
  });

  it('produces true dry-media paper tooth (pure white valleys at light pressure) rising monotonically with pressure', () => {
    const env = installMockOffscreenCanvas();
    restoreOffscreen = env.restore;

    assert.equal(resolvePencilGrainTier(0.15), 0);
    assert.equal(resolvePencilGrainTier(0.45), 1);
    assert.equal(resolvePencilGrainTier(0.65), 2);
    assert.equal(resolvePencilGrainTier(0.92), 3);

    const fallbackCtx = createMockDrawCtx({ withDrawImage: false });
    const pressures = [0.15, 0.45, 0.65, 0.92];
    const tiles = [];
    for (const p of pressures) {
      renderPencilDot(fallbackCtx, { x: 50, y: 50, pressure: p }, 5, '#1e293b', 1, 0);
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

    // Authentic dry graphite: light pressure leaves pure paper valleys uncovered!
    assert.ok(stats[0].ratio > 0.12 && stats[0].ratio < 0.72, `expected dry light-pressure tooth ratio in (0.12, 0.72), got ${stats[0].ratio}`);
    // Heavy pressure fills richly while still letting subtle paper pores breathe
    assert.ok(stats[3].ratio > 0.78 && stats[3].ratio < 0.999, `expected dense heavy-pressure tooth ratio in (0.78, 0.999), got ${stats[3].ratio}`);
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

    const lightAlphas = computePencilLayerAlphas(0.15, 0, true);
    const heavyAlphas = computePencilLayerAlphas(0.95, 0, true);
    assert.ok(heavyAlphas.outer > lightAlphas.outer && heavyAlphas.core > lightAlphas.core);
  });

  it('renders pencil strokes via fast GPU-friendly drawImage dabs with tilt shading and lighter fastTransient spacing', () => {
    const env = installMockOffscreenCanvas();
    restoreOffscreen = env.restore;

    const stroke = {
      tool: 'pencil',
      color: '#1e293b',
      size: 8,
      opacity: 1,
      smoothing: 0,
      points: [
        { x: 10, y: 20, pressure: 0.65, tiltX: 0, tiltY: 0 },
        { x: 50, y: 20, pressure: 0.65, tiltX: 0, tiltY: 0 },
        { x: 90, y: 20, pressure: 0.65, tiltX: 0, tiltY: 0 }
      ]
    };

    const normalCtx = createMockDrawCtx({ withDrawImage: true });
    renderPencilGraphiteStroke(normalCtx, stroke, stroke.points, [8, 8, 8], 0, '#1e293b', 1);
    assert.equal(normalCtx.filledPatterns.length, 0, 'stamp engine must avoid CanvasPattern fill() passes');
    assert.ok(normalCtx.dabs.length >= 25, `expected rich dab coverage, got ${normalCtx.dabs.length}`);
    // Uses multiple atlas variants so no visible stamp repetition occurs
    const variants = new Set(normalCtx.dabs.map(d => `${d.sx},${d.sy}`));
    assert.ok(variants.size >= 3, `expected >= 3 distinct atlas variants, got ${variants.size}`);

    // fastTransient reduces dab count substantially for responsive eraser drag / pan
    const fastCtx = createMockDrawCtx({ withDrawImage: true });
    renderPencilGraphiteStroke(fastCtx, stroke, stroke.points, [8, 8, 8], 0, '#1e293b', 1, { fastTransient: true });
    assert.ok(fastCtx.dabs.length < normalCtx.dabs.length, 'fastTransient should emit fewer dabs than full quality');

    // Tilted stylus elongates dab footprint into a broad side-of-lead shading ellipse
    const tiltedStroke = {
      ...stroke,
      points: stroke.points.map(pt => ({ ...pt, tiltX: 45, tiltY: 0 }))
    };
    const tiltCtx = createMockDrawCtx({ withDrawImage: true });
    renderPencilGraphiteStroke(tiltCtx, tiltedStroke, tiltedStroke.points, [8, 8, 8], 0, '#1e293b', 1);
    assert.ok(tiltCtx.dabs.length > 0);
    assert.ok(tiltCtx.dabs[0].dw > tiltCtx.dabs[0].dh * 1.25, 'tilted pencil dab should elongate along azimuth');
  });
});
