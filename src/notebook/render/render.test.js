import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { state } from '../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from './canvas-helpers.js';
import {
  getTileRevisionTokens,
  installCachedTile,
  getCachedTile,
  clearTileCache,
  invalidatePageTiles,
  flushDeferredWorkerEpochGC,
  WORKER_DIRTY_OPS_GC_THRESHOLD
} from './tiles/tile-cache.js';
import { getTileBounds } from './tiles/tile-math.js';
import {
  redrawPageCanvas,
  renderTilesTransientOntoContext,
  redrawSingleStrokeDirtyRect,
  tileIntersectsOverlaySet
} from './render.js';

function makePoints(count, xOffset = 20, yOffset = 30) {
  const pts = [];
  for (let i = 0; i < count; i++) {
    pts.push({
      x: xOffset + i * 6,
      y: yOffset + Math.sin(i * 0.4) * 5,
      pressure: 0.45,
      tiltX: 0,
      tiltY: 0,
      speed: 2,
      timeStamp: 1000 + i * 8
    });
  }
  return pts;
}

function createMockMainCtx() {
  const ops = [];
  return {
    ops,
    lineCap: 'butt',
    lineJoin: 'miter',
    lineWidth: 1,
    strokeStyle: '#000',
    fillStyle: '#000',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save() { ops.push('save'); },
    restore() { ops.push('restore'); },
    setTransform() {},
    scale() {},
    translate() {},
    clearRect() { ops.push('clearRect'); },
    beginPath() {},
    closePath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    setLineDash() {},
    fillRect() {},
    stroke() { ops.push('stroke'); },
    fill() { ops.push('fill'); },
    drawImage() { ops.push('drawImage'); },
    getTransform() { return { a: 1, b: 0 }; }
  };
}

describe('render.js & unified tile compositor primitives', () => {
  it('reuses cached tiles and falls back to transient vector rendering without _cacheCanvas when skipCacheBuild=true', () => {
    const prevShowRuled = state.paperType;
    clearTileCache();
    try {
      const uncachedStroke = { tool: 'pen', size: 3, color: '#000000', opacity: 1, smoothing: 0, points: makePoints(16, 300, 80) };
      const cachedStroke = { tool: 'pen', size: 3, color: '#000000', opacity: 1, smoothing: 0, points: makePoints(16, 20, 80) };
      const pageCtx = createMockMainCtx();
      const pageData = {
        pageId: 'render-test-main-page',
        canvas: { width: PAGE_WIDTH, height: PAGE_HEIGHT },
        ctx: pageCtx,
        dpr: 1,
        strokes: [cachedStroke, uncachedStroke],
        textBoxes: []
      };
      const { pageRev, tileRev } = getTileRevisionTokens(pageData, 0, 0);
      const fakeTileBitmap = { width: 256, height: 256, close() {} };
      installCachedTile(pageData, {
        tx: 0,
        ty: 0,
        x: 0,
        y: 0,
        w: 256,
        h: 256,
        dpr: 1,
        inkDark: false,
        pageRev,
        tileRev,
        inkBitmap: fakeTileBitmap
      });

      redrawPageCanvas(pageData, false, {
        skipBackground: true,
        skipTextBoxes: true,
        skipCacheBuild: true
      });
      assert.ok(pageCtx.ops.includes('drawImage'), 'already-cached tile is blitted via drawImage');
      assert.ok(pageCtx.ops.includes('fill') || pageCtx.ops.includes('stroke'), 'uncached tile falls back to transient vector render');
      assert.equal(uncachedStroke._cacheCanvas ?? null, null, 'uncached stroke stays free of _cacheCanvas');
    } finally {
      clearTileCache();
      state.paperType = prevShowRuled;
    }
  });

  it('draws a spanning uncached stroke once across multiple tiles and skips selected strokes cleanly', () => {
    clearTileCache();
    const prevPattern = state.bgPattern;
    state.bgPattern = 'blank';
    try {
      const spanningStroke = {
        tool: 'pen',
        size: 4,
        color: '#000000',
        opacity: 1,
        smoothing: 0,
        points: makePoints(18, 210, 80)
      };
      const selectedStroke = {
        tool: 'pen',
        size: 4,
        color: '#ff0000',
        opacity: 1,
        smoothing: 0,
        points: makePoints(8, 30, 80)
      };

      const t0 = getTileBounds(0, 0, PAGE_WIDTH, PAGE_HEIGHT, 256);
      const t1 = getTileBounds(1, 0, PAGE_WIDTH, PAGE_HEIGHT, 256);
      assert.equal(tileIntersectsOverlaySet(t0, [selectedStroke]), true);
      assert.equal(tileIntersectsOverlaySet(t1, [selectedStroke]), false);

      const mainCtx = createMockMainCtx();
      const pageData = {
        pageId: 'render-test-multi-tile-once',
        strokes: [spanningStroke, selectedStroke],
        textBoxes: []
      };

      renderTilesTransientOntoContext(mainCtx, pageData, [t0, t1], 1, false, {
        selectedSet: new Set([selectedStroke])
      });

      const fillCount = mainCtx.ops.filter((op) => op === 'fill').length;
      assert.equal(fillCount, 1, 'spanning uncached stroke renders once across tile union and selected stroke is excluded');
    } finally {
      clearTileCache();
      state.bgPattern = prevPattern;
    }
  });

  it('invalidates touched tiles and redraws dirtyRect cleanly via redrawSingleStrokeDirtyRect', () => {
    clearTileCache();
    const stroke = { tool: 'pen', size: 3, color: '#000000', opacity: 1, smoothing: 0, points: makePoints(12, 120, 120) };
    const mainCtx = createMockMainCtx();
    const prevPattern = state.bgPattern;
    state.bgPattern = 'blank';
    try {
      const pageData = {
        pageId: 'render-test-dirty-rect',
        canvas: { width: PAGE_WIDTH, height: PAGE_HEIGHT },
        ctx: mainCtx,
        dpr: 1,
        strokes: [stroke],
        textBoxes: []
      };
      const tok = getTileRevisionTokens(pageData, 0, 0);
      const bmp = { width: 256, height: 256, close() {} };
      installCachedTile(pageData, {
        tx: 0,
        ty: 0,
        x: 0,
        y: 0,
        w: 256,
        h: 256,
        dpr: 1,
        inkDark: false,
        pageRev: tok.pageRev,
        tileRev: tok.tileRev,
        inkBitmap: bmp
      });
      assert.ok(getCachedTile(pageData, 0, 0, 1, false));

      const ok = redrawSingleStrokeDirtyRect(pageData, stroke, { minX: 100, maxX: 220, minY: 100, maxY: 160 }, false);
      assert.equal(ok, true);
      assert.equal(getCachedTile(pageData, 0, 0, 1, false), null, 'dirty tile invalidated');
      assert.ok(mainCtx.ops.includes('clearRect'));
      assert.ok(mainCtx.ops.includes('fill') || mainCtx.ops.includes('stroke'));
    } finally {
      clearTileCache();
      state.bgPattern = prevPattern;
    }
  });
});

it('skips highlighter geometry outside the eraser clip even on the same tile', () => {
  const strokes = [30, 190].map((y, i) => ({
    tool: 'highlighter', size: 3, color: '#ffaa00', opacity: i ? 0.7 : 0.3,
    points: makePoints(8, 24, y)
  }));
  const page = { pageId: 'highlighter-clip', strokes, textBoxes: [] };
  const tile = getTileBounds(0, 0, PAGE_WIDTH, PAGE_HEIGHT, 256);
  const ctx = createMockMainCtx();
  ctx.getTransform = () => ({ a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 });
  renderTilesTransientOntoContext(ctx, page, [tile], 2, false, {
    visibleClip: { minX: 24, minY: 20, maxX: 50, maxY: 46 }
  });
  assert.ok(strokes[0]._hlPts);
  assert.equal(strokes[1]._hlPts, undefined);
});

it('culls distant graphite within a long stroke without moving the visible samples', () => {
  const stroke = {
    tool: 'pencil', size: 5, opacity: 1, color: '#222222', captureScale: 3,
    postBaked: true, curveInterpolation: 'bspline', points: makePoints(38, 12, 60)
  };
  const page = { pageId: 'graphite-clip', strokes: [stroke], textBoxes: [] };
  const tile = getTileBounds(0, 0, PAGE_WIDTH, PAGE_HEIGHT, 256);
  const clip = { minX: 85, minY: 40, maxX: 122, maxY: 80 };
  const trace = visibleClip => {
    const ctx = createMockMainCtx();
    const samples = [];
    // The headless pencil renderer exposes its spine as circular fills.
    delete ctx.drawImage;
    ctx.arc = (x, y, radius) => samples.push([x, y, radius]);
    renderTilesTransientOntoContext(ctx, page, [tile], 3, false, { visibleClip });
    return samples;
  };
  const full = trace(null);
  const partial = trace(clip);
  const inside = ([x]) => x >= clip.minX && x <= clip.maxX;
  assert.ok(partial.some(inside));
  assert.ok(partial.length < full.length);
  assert.deepEqual(partial.filter(inside), full.filter(inside));
});

it('defers worker epoch GC during erase batches until flushDeferredWorkerEpochGC runs at gesture end', () => {
  const page = { pageId: 'epoch-gc-test', strokes: [], textBoxes: [] };
  const rect = { minX: 10, minY: 10, maxX: 40, maxY: 40 };
  invalidatePageTiles(page, rect, { preserveWorkerEpoch: true });
  const initialEpoch = page._tileMeta.workerEpoch;

  for (let i = 1; i < WORKER_DIRTY_OPS_GC_THRESHOLD + 20; i++) {
    invalidatePageTiles(page, rect, { preserveWorkerEpoch: true });
    assert.equal(page._tileMeta.workerEpoch, initialEpoch, 'workerEpoch must stay stable mid-gesture');
  }

  assert.equal(flushDeferredWorkerEpochGC(page), true);
  assert.equal(page._tileMeta.workerEpoch, initialEpoch + 1);
  assert.equal(page._tileMeta.workerDirtyOps, 0);
  assert.equal(flushDeferredWorkerEpochGC(page), false);
});

