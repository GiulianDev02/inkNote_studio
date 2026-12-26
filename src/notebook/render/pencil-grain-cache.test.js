import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  beginPencilRenderDiag,
  endPencilRenderDiag,
  renderPencilDot,
  renderPencilGraphiteStroke,
  renderPencilIncrementalSegment,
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

  it('uses display-only smoothedPressures without mutating stroke points and keeps live dab phase continuous across rollingTailRedraw', () => {
    const env = installMockOffscreenCanvas();
    restoreOffscreen = env.restore;

    const pts = Array.from({ length: 8 }, (_, i) => ({
      x: 10 + i * 16,
      y: 25,
      pressure: i % 2 === 0 ? 0.15 : 0.95,
      tiltX: 0,
      tiltY: 0
    }));
    const stroke = {
      tool: 'pencil',
      color: '#1e293b',
      size: 6,
      opacity: 1,
      smoothing: 0,
      points: pts
    };
    const widths = new Float32Array(8).fill(6);
    const smoothedPressures = new Float32Array(8).fill(0.55);

    const rawCtx = createMockDrawCtx({ withDrawImage: true });
    renderPencilGraphiteStroke(rawCtx, stroke, pts, widths, 0, '#1e293b', 1);
    const smoothCtx = createMockDrawCtx({ withDrawImage: true });
    renderPencilGraphiteStroke(smoothCtx, stroke, pts, widths, 0, '#1e293b', 1, { smoothedPressures });

    const spread = (dabs) => {
      let minA = Infinity, maxA = -Infinity;
      for (const d of dabs) {
        if (d.alpha < minA) minA = d.alpha;
        if (d.alpha > maxA) maxA = d.alpha;
      }
      return maxA - minA;
    };
    assert.ok(smoothCtx.dabs.length > 0 && rawCtx.dabs.length > 0);
    assert.ok(spread(smoothCtx.dabs) < spread(rawCtx.dabs), 'smoothedPressures must reduce dab alpha pulsing');
    assert.equal(pts[0].pressure, 0.15, 'raw stroke point pressure must stay untouched');
    assert.equal(pts[1].pressure, 0.95, 'raw stroke point pressure must stay untouched');

    // Live checkpoint continuity: rollingTailRedraw at a previously reached vertex reproduces exact dab phase
    const liveStroke = {
      tool: 'pencil',
      color: '#1e293b',
      size: 6,
      opacity: 1,
      smoothing: 0,
      points: pts
    };
    const seg1Ctx = createMockDrawCtx({ withDrawImage: true });
    renderPencilIncrementalSegment(seg1Ctx, liveStroke, pts, widths, 1, 5, 0, '#1e293b');
    const seg2Ctx = createMockDrawCtx({ withDrawImage: true });
    renderPencilIncrementalSegment(seg2Ctx, liveStroke, pts, widths, 5, 8, 0, '#1e293b');
    const seg2ReplayCtx = createMockDrawCtx({ withDrawImage: true });
    renderPencilIncrementalSegment(seg2ReplayCtx, liveStroke, pts, widths, 5, 8, 0, '#1e293b', {
      rollingTailRedraw: true
    });

    assert.equal(seg2ReplayCtx.dabs.length, seg2Ctx.dabs.length);
    for (let i = 0; i < seg2Ctx.dabs.length; i++) {
      assert.equal(seg2ReplayCtx.dabs[i].sx, seg2Ctx.dabs[i].sx);
      assert.equal(seg2ReplayCtx.dabs[i].sy, seg2Ctx.dabs[i].sy);
      assert.ok(Math.abs(seg2ReplayCtx.dabs[i].dx - seg2Ctx.dabs[i].dx) < 1e-6);
      assert.ok(Math.abs(seg2ReplayCtx.dabs[i].alpha - seg2Ctx.dabs[i].alpha) < 1e-6);
    }

    // Intermediate vertex rewind: batch [1..8] vs rewinding to vertex 3 (never a batch boundary!)
    const refStroke = {
      tool: 'pencil',
      color: '#1e293b',
      size: 6,
      opacity: 1,
      smoothing: 0,
      points: pts
    };
    const refPart1 = createMockDrawCtx({ withDrawImage: true });
    renderPencilIncrementalSegment(refPart1, refStroke, pts, widths, 1, 3, 0, '#1e293b');
    const refPart2 = createMockDrawCtx({ withDrawImage: true });
    renderPencilIncrementalSegment(refPart2, refStroke, pts, widths, 3, 8, 0, '#1e293b');

    const singleBatchStroke = {
      tool: 'pencil',
      color: '#1e293b',
      size: 6,
      opacity: 1,
      smoothing: 0,
      points: pts
    };
    const fullCtx = createMockDrawCtx({ withDrawImage: true });
    renderPencilIncrementalSegment(fullCtx, singleBatchStroke, pts, widths, 1, 8, 0, '#1e293b');
    const rewindMidCtx = createMockDrawCtx({ withDrawImage: true });
    renderPencilIncrementalSegment(rewindMidCtx, singleBatchStroke, pts, widths, 3, 8, 0, '#1e293b', {
      rollingTailRedraw: true
    });

    assert.equal(rewindMidCtx.dabs.length, refPart2.dabs.length, 'intermediate vertex rewind must keep exact dab count');
    for (let i = 0; i < refPart2.dabs.length; i++) {
      assert.equal(rewindMidCtx.dabs[i].sx, refPart2.dabs[i].sx);
      assert.equal(rewindMidCtx.dabs[i].sy, refPart2.dabs[i].sy);
      assert.ok(Math.abs(rewindMidCtx.dabs[i].dx - refPart2.dabs[i].dx) < 1e-6);
      assert.ok(Math.abs(rewindMidCtx.dabs[i].alpha - refPart2.dabs[i].alpha) < 1e-6);
    }
  });

  it('produces identical dab transforms via direct setTransform without per-dab save/restore and restores base transform', () => {
    const env = installMockOffscreenCanvas();
    restoreOffscreen = env.restore;

    const stroke = {
      tool: 'pencil',
      color: '#1e293b',
      size: 6,
      opacity: 1,
      smoothing: 0,
      points: [
        { x: 10, y: 20, pressure: 0.5, tiltX: 0, tiltY: 0 },
        { x: 40, y: 35, pressure: 0.7, tiltX: 45, tiltY: -18 },
        { x: 75, y: 25, pressure: 0.4, tiltX: 0, tiltY: 0 }
      ]
    };
    const widths = [6, 7, 5];

    const fallbackSaves = { count: 0 };
    const fallbackTransforms = [];
    const fallbackCtx = createMockDrawCtx({ withDrawImage: true });
    let curF = { a: 2, b: 0, c: 0, d: 2, e: -10, f: -20 };
    const stackF = [];
    fallbackCtx.save = () => { fallbackSaves.count++; stackF.push({ ...curF }); };
    fallbackCtx.restore = () => { curF = stackF.pop() || curF; };
    fallbackCtx.translate = (tx, ty) => {
      curF = {
        ...curF,
        e: curF.a * tx + curF.c * ty + curF.e,
        f: curF.b * tx + curF.d * ty + curF.f
      };
    };
    fallbackCtx.rotate = (ang) => {
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      curF = {
        a: curF.a * cos + curF.c * sin,
        b: curF.b * cos + curF.d * sin,
        c: -curF.a * sin + curF.c * cos,
        d: -curF.b * sin + curF.d * cos,
        e: curF.e,
        f: curF.f
      };
    };
    fallbackCtx.drawImage = (img, sx, sy, sw, sh, dx, dy, dw, dh) => {
      fallbackTransforms.push({ ...curF, sx, sy, dx, dy, dw, dh, alpha: fallbackCtx.globalAlpha });
    };

    const directSaves = { count: 0 };
    const directTransforms = [];
    const directCtx = createMockDrawCtx({ withDrawImage: true });
    let curD = { a: 2, b: 0, c: 0, d: 2, e: -10, f: -20 };
    const stackD = [];
    directCtx.save = () => { directSaves.count++; stackD.push({ ...curD }); };
    directCtx.restore = () => { curD = stackD.pop() || curD; };
    directCtx.getTransform = () => ({ ...curD });
    directCtx.setTransform = (a, b, c, d, e, f) => { curD = { a, b, c, d, e, f }; };
    directCtx.drawImage = (img, sx, sy, sw, sh, dx, dy, dw, dh) => {
      directTransforms.push({ ...curD, sx, sy, dx, dy, dw, dh, alpha: directCtx.globalAlpha });
    };

    renderPencilGraphiteStroke(fallbackCtx, stroke, stroke.points, widths, 0, '#1e293b', 1);
    renderPencilGraphiteStroke(directCtx, stroke, stroke.points, widths, 0, '#1e293b', 1);

    assert.ok(directTransforms.length > 10);
    assert.equal(directTransforms.length, fallbackTransforms.length);
    // Only the outer save() wrapping the spine should execute in direct mode
    assert.equal(directSaves.count, 1);
    assert.ok(fallbackSaves.count > 10);

    for (let i = 0; i < directTransforms.length; i++) {
      const a = directTransforms[i];
      const b = fallbackTransforms[i];
      assert.equal(a.sx, b.sx);
      assert.equal(a.sy, b.sy);
      assert.ok(Math.abs(a.a - b.a) < 1e-12);
      assert.ok(Math.abs(a.b - b.b) < 1e-12);
      assert.ok(Math.abs(a.c - b.c) < 1e-12);
      assert.ok(Math.abs(a.d - b.d) < 1e-12);
      assert.ok(Math.abs(a.e - b.e) < 1e-12);
      assert.ok(Math.abs(a.f - b.f) < 1e-12);
      assert.ok(Math.abs(a.dx - b.dx) < 1e-12);
      assert.ok(Math.abs(a.dy - b.dy) < 1e-12);
      assert.ok(Math.abs(a.alpha - b.alpha) < 1e-12);
    }
    assert.deepEqual(curD, { a: 2, b: 0, c: 0, d: 2, e: -10, f: -20 });
  });

  it('applies opacity-only pressure boost and differentiates pencil hardness grades (3H < HB < 4B) without extra atlases', () => {
    const env = installMockOffscreenCanvas();
    restoreOffscreen = env.restore;

    const pts = [
      { x: 20, y: 40, pressure: 0.45, tiltX: 0, tiltY: 0 },
      { x: 80, y: 40, pressure: 0.45, tiltX: 0, tiltY: 0 },
      { x: 140, y: 40, pressure: 0.45, tiltX: 0, tiltY: 0 }
    ];
    const widths = [4, 4, 4];

    const renderWithHardness = (pencilHardness) => {
      const ctx = createMockDrawCtx({ withDrawImage: true });
      const stroke = {
        tool: 'pencil',
        color: '#1e293b',
        size: 4,
        opacity: 1,
        smoothing: 0,
        ...(pencilHardness !== undefined ? { pencilHardness } : {}),
        points: pts
      };
      renderPencilGraphiteStroke(ctx, stroke, pts, widths, 0, '#1e293b', 1);
      const meanAlpha = ctx.dabs.reduce((sum, d) => sum + d.alpha, 0) / ctx.dabs.length;
      const atlasImgs = new Set(ctx.dabs.map(d => d.img));
      return { dabs: ctx.dabs, meanAlpha, atlasImgs };
    };

    const h3 = renderWithHardness('3H');
    const hb = renderWithHardness('HB');
    const b4 = renderWithHardness('4B');
    const missing = renderWithHardness(undefined);
    const unknown = renderWithHardness('INVALID');

    assert.ok(h3.meanAlpha < hb.meanAlpha, `expected 3H meanAlpha (${h3.meanAlpha}) < HB (${hb.meanAlpha})`);
    assert.ok(b4.meanAlpha > hb.meanAlpha, `expected 4B meanAlpha (${b4.meanAlpha}) > HB (${hb.meanAlpha})`);

    // Missing and unknown hardness values must render identically to HB
    assert.equal(missing.dabs.length, hb.dabs.length);
    assert.equal(unknown.dabs.length, hb.dabs.length);
    for (let i = 0; i < hb.dabs.length; i++) {
      assert.ok(Math.abs(missing.dabs[i].alpha - hb.dabs[i].alpha) < 1e-12);
      assert.ok(Math.abs(unknown.dabs[i].alpha - hb.dabs[i].alpha) < 1e-12);
    }

    // Reuses the 4 prewarmed density tiers only (no extra canvases allocated for hardness grades)
    assert.ok(env.created.length <= 4, `expected <= 4 stamp atlases across all hardness grades, got ${env.created.length}`);

    // Opacity-only boost: at light pressure (0.25) boosted pFactor exceeds legacy (0.66 + 0.34*0.25 = 0.745),
    // while at full pressure (1.0) pFactor stays 1.0 (ratio matches exact curve).
    const renderAtPressure = (p) => {
      const ctx = createMockDrawCtx({ withDrawImage: true });
      const pPts = [{ x: 30, y: 30, pressure: p, tiltX: 0, tiltY: 0 }, { x: 60, y: 30, pressure: p, tiltX: 0, tiltY: 0 }];
      const st = { tool: 'pencil', color: '#1e293b', size: 12, opacity: 1, smoothing: 0, points: pPts };
      renderPencilGraphiteStroke(ctx, st, pPts, [12, 12], 0, '#1e293b', 1);
      return ctx.dabs[0].alpha;
    };
    const alphaLow = renderAtPressure(0.25);
    const alphaFull = renderAtPressure(1.0);
    assert.ok(alphaLow > 0.58 && alphaLow < alphaFull, `expected boosted light-pressure alpha (${alphaLow}) below full (${alphaFull})`);
    // Ratio alphaLow/alphaFull reflects 0.66 + 0.34 * 0.25^0.72 (~0.785) vs 1.0 (modulated by paper tooth)
    assert.ok(alphaLow / alphaFull > 0.68, `expected stronger light-pressure opacity ratio, got ${alphaLow / alphaFull}`);
  });

  it('tracks pencil dab counts and stroke duration only when render diag is active', () => {
    const env = installMockOffscreenCanvas();
    const ctx = createMockDrawCtx({ withDrawImage: true });
    const pts = [
      { x: 10, y: 10, pressure: 0.5, tiltX: 0, tiltY: 0 },
      { x: 40, y: 10, pressure: 0.5, tiltX: 0, tiltY: 0 }
    ];
    const stroke = { tool: 'pencil', color: '#000000', size: 8, opacity: 1, smoothing: 0, points: pts };

    assert.equal(endPencilRenderDiag(), null);
    renderPencilGraphiteStroke(ctx, stroke, pts, [8, 8], 0, '#000000', 1);
    assert.equal(endPencilRenderDiag(), null);

    beginPencilRenderDiag();
    renderPencilGraphiteStroke(ctx, stroke, pts, [8, 8], 0, '#000000', 1, { clipRect: { x: 20, y: 0, w: 30, h: 30 } });
    const stats = endPencilRenderDiag();
    assert.equal(endPencilRenderDiag(), null);
    assert.equal(stats.strokes, 1);
    assert.ok(stats.dabs > 0);
    assert.equal(stats.rotatedDabs, 0);
    assert.ok(stats.skippedDabs > 0);
    assert.ok(stats.ms >= 0);
    assert.ok(env.created.length >= 1);

    const tiltedPts = pts.map((pt) => ({ ...pt, tiltX: 45, tiltY: 0 }));
    const tiltedStroke = { ...stroke, points: tiltedPts };
    beginPencilRenderDiag();
    renderPencilGraphiteStroke(ctx, tiltedStroke, tiltedPts, [8, 8], 0, '#000000', 1);
    const tiltedStats = endPencilRenderDiag();
    assert.equal(tiltedStats.strokes, 1);
    assert.ok(tiltedStats.dabs > 0);
    assert.equal(tiltedStats.rotatedDabs, tiltedStats.dabs);
  });
});
