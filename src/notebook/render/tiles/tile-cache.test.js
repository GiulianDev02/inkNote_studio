import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { attachLazyStrokes, recompactLazyStrokes, peekPackedStrokes } from '../../../shared/persistence/lazy-strokes.js';
import { invalidatePageOverview } from './page-overview-cache.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from '../canvas-helpers.js';
import {
  TILE_SIZE,
  TILE_LOD_OVERVIEW_DPR,
  resolveTileLodBand,
  quantizeTileDpr,
  computeAdaptiveTileDpr,
  isTileDprCompatible,
  getTileGridDimensions,
  getTileBounds,
  getTilesIntersectingRect,
  planVisibleTiles
} from './tile-math.js';
import {
  getTileCacheBudget,
  hasTilePreview,
  ensurePageTileMeta,
  syncPageTileMetaStrokesRef,
  syncPageTileMetaStrokesLength,
  setProtectedTilePageKey,
  getTileRevisionTokens,
  invalidatePageTiles,
  flushDeferredWorkerEpochGC,
  WORKER_DIRTY_OPS_GC_THRESHOLD,
  invalidateTilesForStroke,
  getCachedTile,
  buildLod0EntryFromSource,
  shouldRenderTileInWorker,
  installCachedTile,
  arePageTilesSharpCached,
  trimTileCacheToPage,
  clearTileCache,
  getTileCacheStats
} from './tile-cache.js';
import {
  collectTileStrokes,
  blitCachedTileOntoContext,
  buildTileCacheEntrySync,
  stampStrokeOntoCachedTiles
} from './tile-renderer.js';

function makeBitmap(w = 256, h = 256) {
  let closed = false;
  return {
    get width() { return closed ? 0 : w; },
    get height() { return closed ? 0 : h; },
    get closed() { return closed; },
    close() { closed = true; }
  };
}

function makeStroke(x0, y0, x1, y1, tool = 'pen') {
  return {
    tool,
    color: tool === 'highlighter' ? '#fde047' : '#000000',
    size: 4,
    opacity: tool === 'highlighter' ? 0.35 : 1,
    smoothing: 0,
    points: [
      { x: x0, y: y0, pressure: 0.5 },
      { x: x1, y: y1, pressure: 0.5 }
    ]
  };
}

describe('tile-math', () => {
  it('partitions A4 794x1123 into a 4x5 grid with exact clamped edge tiles', () => {
    const grid = getTileGridDimensions(PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
    assert.deepEqual(grid, { cols: 4, rows: 5, tileSize: TILE_SIZE });

    const rightEdge = getTileBounds(3, 0, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
    assert.equal(rightEdge.x, 768);
    assert.equal(rightEdge.y, 0);
    assert.equal(rightEdge.w, PAGE_WIDTH - 768);
    assert.equal(rightEdge.h, 256);

    const bottomCorner = getTileBounds(3, 4, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
    assert.equal(bottomCorner.x, 768);
    assert.equal(bottomCorner.y, 1024);
    assert.equal(bottomCorner.w, PAGE_WIDTH - 768);
    assert.equal(bottomCorner.h, PAGE_HEIGHT - 1024);

    const all = getTilesIntersectingRect(null, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
    assert.equal(all.length, 20);
  });

  it('quantizes tile DPR to exact integer internal seam pixels and caps by perfTier', () => {
    const samples = [0.4, 0.72, 1.0, 1.15, 1.85, 2.33, 3.12, 4.7, 8.0];
    for (const s of samples) {
      const q = quantizeTileDpr(s, 5.0);
      assert.equal((TILE_SIZE * q) % 1, 0, `256 * ${q} must be integer at seams`);
    }

    const lowZoomIn = computeAdaptiveTileDpr({ scale: 6.0, deviceDpr: 2.0, perfTier: 'low' });
    const balZoomIn = computeAdaptiveTileDpr({ scale: 6.0, deviceDpr: 2.0, perfTier: 'balanced' });
    const highZoomIn = computeAdaptiveTileDpr({ scale: 6.0, deviceDpr: 2.0, perfTier: 'high' });
    assert.equal(lowZoomIn, 3.0);
    assert.equal(balZoomIn, 3.5);
    assert.equal(highZoomIn, 4.5);

    const zoomOut = computeAdaptiveTileDpr({ scale: 0.5, deviceDpr: 1.0, perfTier: 'balanced' });
    assert.equal(zoomOut, 0.75);

    const surfaceGoFitWidth = computeAdaptiveTileDpr({ scale: 0.5, deviceDpr: 1.5, perfTier: 'low' });
    assert.equal(surfaceGoFitWidth, 1.0);

    const s24FitWidth = computeAdaptiveTileDpr({ scale: 0.48, deviceDpr: 3.0, perfTier: 'high' });
    assert.equal(s24FitWidth, 1.5);
    const s24MidZoom = computeAdaptiveTileDpr({ scale: 0.75, deviceDpr: 3.0, perfTier: 'high' });
    assert.equal(s24MidZoom, 2.5);

    assert.equal(isTileDprCompatible(1.5, 1.5), true);
    assert.equal(isTileDprCompatible(2.0, 1.5, { allowHigher: true }), true);
    assert.equal(isTileDprCompatible(1.0, 1.5, { allowHigher: true }), false);
    assert.equal(isTileDprCompatible(3.0, 1.0, { allowHigher: false }), false);
  });

  it('orders visible tiles center-outward and optionally appends a 1-tile prefetch ring', () => {
    const plan = planVisibleTiles({
      visibleRect: { minX: 280, minY: 280, maxX: 500, maxY: 500 },
      scale: 2.0,
      deviceDpr: 1.5,
      perfTier: 'balanced',
      includePrefetchRing: true
    });
    assert.equal(plan.targetDpr, 3.0);
    assert.equal(plan.visibleTiles.length, 1);
    assert.equal(plan.visibleTiles[0].tx, 1);
    assert.equal(plan.visibleTiles[0].ty, 1);
    assert.equal(plan.prefetchTiles.length, 8);
    assert.equal(plan.allTiles.length, 9);
  });
});

describe('tile-cache & tile-renderer', () => {
  beforeEach(() => clearTileCache());

  it('checks available previews across LODs without evicting other themes', () => {
    const page = { pageId: 'preview', strokes: [] };
    const meta = ensurePageTileMeta(page);
    const bmp = makeBitmap(512, 512);
    assert.ok(installCachedTile(page, {
      ...getTileBounds(0, 0), ...getTileRevisionTokens(page, 0, 0),
      inkDark: false, dpr: 2, inkBitmap: bmp
    }));
    assert.equal(hasTilePreview(meta, 0, 0, true), false);
    assert.equal(bmp.closed, false);
    assert.equal(hasTilePreview(meta, 0, 0, false), true);
    bmp.close();
    assert.equal(hasTilePreview(meta, 0, 0, false), false);
  });
  afterEach(() => clearTileCache());

  it('installs, retrieves with DPR fallback, and rejects stale revision bitmaps safely', () => {
    const pageData = {
      pageId: 'tile-cache-test-p1',
      strokes: [makeStroke(20, 20, 80, 80)]
    };
    const tok0 = getTileRevisionTokens(pageData, 0, 0);
    const bmp1 = makeBitmap(512, 512);
    const installed = installCachedTile(pageData, {
      tx: 0,
      ty: 0,
      x: 0,
      y: 0,
      w: 256,
      h: 256,
      dpr: 2.0,
      inkDark: false,
      pageRev: tok0.pageRev,
      tileRev: tok0.tileRev,
      inkBitmap: bmp1
    });
    assert.ok(installed);
    assert.equal(shouldRenderTileInWorker(pageData, 0, 0, 2.0, false), false);
    assert.equal(shouldRenderTileInWorker(pageData, 0, 0, 3.0, false), true);

    const bmpHigh = makeBitmap(768, 768);
    installCachedTile(pageData, {
      tx: 1,
      ty: 0,
      x: 256,
      y: 0,
      w: 256,
      h: 256,
      dpr: 3.0,
      inkDark: false,
      pageRev: tok0.pageRev,
      tileRev: 0,
      inkBitmap: bmpHigh
    });
    assert.equal(shouldRenderTileInWorker(pageData, 1, 0, 2.0, false), false, 'higher-DPR tile in same lod2 band must not be downgraded');

    const exact = getCachedTile(pageData, 0, 0, 2.0, false);
    assert.equal(exact.inkBitmap, bmp1);
    assert.equal(exact.isFallbackDpr, undefined);

    const fallback = getCachedTile(pageData, 0, 0, 3.0, false, { allowFallbackDpr: true });
    assert.equal(fallback.inkBitmap, bmp1);
    assert.equal(fallback.isFallbackDpr, true);

    // Surgical invalidation on tile (1, 1) does not evict tile (0, 0)
    invalidatePageTiles(pageData, { minX: 300, minY: 300, maxX: 350, maxY: 350 });
    assert.ok(getCachedTile(pageData, 0, 0, 2.0, false));

    // Invalidation touching stroke in tile (0, 0) closes bmp1 and bumps tileRev
    invalidateTilesForStroke(pageData, pageData.strokes[0]);
    assert.equal(bmp1.closed, true);
    assert.equal(getCachedTile(pageData, 0, 0, 2.0, false), null);

    // Stale worker result with old tok0 must be rejected and disposed immediately
    const staleBmp = makeBitmap(512, 512);
    const rejected = installCachedTile(pageData, {
      tx: 0,
      ty: 0,
      x: 0,
      y: 0,
      w: 256,
      h: 256,
      dpr: 2.0,
      inkDark: false,
      pageRev: tok0.pageRev,
      tileRev: tok0.tileRev,
      inkBitmap: staleBmp
    });
    assert.equal(rejected, null);
    assert.equal(staleBmp.closed, true);
  });

  it('auto-invalidates when pageData.strokes array reference or length changes', () => {
    const s1 = makeStroke(20, 20, 50, 50);
    const pageData = { pageId: 'tile-cache-mut-p1', strokes: [s1] };
    const tok = getTileRevisionTokens(pageData, 0, 0);
    const bmp = makeBitmap(256, 256);
    installCachedTile(pageData, {
      tx: 0,
      ty: 0,
      x: 0,
      y: 0,
      w: 256,
      h: 256,
      dpr: 1.0,
      inkDark: false,
      pageRev: tok.pageRev,
      tileRev: tok.tileRev,
      inkBitmap: bmp
    });
    assert.ok(getCachedTile(pageData, 0, 0, 1.0, false));

    // Simulate undo/restore swapping pageData.strokes without explicit invalidate call
    pageData.strokes = [makeStroke(30, 30, 60, 60)];
    assert.equal(getCachedTile(pageData, 0, 0, 1.0, false), null);
    assert.equal(bmp.closed, true);
  });

  it('evicts oldest LRU tiles cleanly when budget maxEntries is reached', () => {
    const { maxEntries } = getTileCacheBudget('low');
    const bitmaps = [];
    for (let i = 0; i <= maxEntries; i++) {
      const pageData = { pageId: `lru-page-${i}`, strokes: [makeStroke(10, 10, 40, 40)] };
      const tok = getTileRevisionTokens(pageData, 0, 0);
      const bmp = makeBitmap(256, 256);
      bitmaps.push(bmp);
      installCachedTile(pageData, {
        tx: 0,
        ty: 0,
        x: 0,
        y: 0,
        w: 256,
        h: 256,
        dpr: 1.0,
        inkDark: false,
        pageRev: tok.pageRev,
        tileRev: tok.tileRev,
        inkBitmap: bmp
      }, 'low');
    }
    const stats = getTileCacheStats();
    assert.equal(stats.entries, maxEntries);
    assert.equal(bitmaps[0].closed, true, 'oldest LRU bitmap must be closed on eviction');
    assert.equal(bitmaps[bitmaps.length - 1].closed, false);
  });

  it('caches empty tiles as zero-pixel sentinels and separates hl/ink strokes cleanly', () => {
    const hl = makeStroke(30, 30, 90, 90, 'highlighter');
    const pen = makeStroke(35, 35, 110, 45, 'pen');
    const selectedPen = makeStroke(40, 40, 80, 80, 'pen');
    const targetPen = makeStroke(50, 50, 90, 90, 'pen');

    const tile = getTileBounds(0, 0, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
    const collected = collectTileStrokes([hl, pen, selectedPen, targetPen], tile, {
      selectedSet: new Set([selectedPen]),
      targetSet: new Set([targetPen])
    });
    assert.deepEqual(collected.hlStrokes, [hl]);
    assert.deepEqual(collected.inkStrokes, [pen, targetPen]);
    assert.equal(collected.hasExcludedOverlap, true);

    const emptyPage = { pageId: 'empty-tile-page', strokes: [] };
    const emptyTile = getTileBounds(2, 2, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
    const emptyEntry = buildTileCacheEntrySync(emptyPage, emptyTile, 1.0, false);
    assert.ok(emptyEntry);
    assert.equal(emptyEntry.empty, true);
    assert.equal(emptyEntry.pixels, 0);

    // Verify blit composite modes for hlBitmap + inkBitmap
    const ops = [];
    const stack = [];
    const mockCtx = {
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      save() {
        stack.push({ comp: this.globalCompositeOperation, alpha: this.globalAlpha });
        ops.push({ op: 'save' });
      },
      restore() {
        const prev = stack.pop();
        if (prev) {
          this.globalCompositeOperation = prev.comp;
          this.globalAlpha = prev.alpha;
        }
        ops.push({ op: 'restore' });
      },
      drawImage(img) {
        ops.push({
          op: 'drawImage',
          img,
          comp: this.globalCompositeOperation,
          alpha: this.globalAlpha
        });
      }
    };
    const hlBmp = makeBitmap(256, 256);
    const inkBmp = makeBitmap(256, 256);
    blitCachedTileOntoContext(mockCtx, {
      x: 0,
      y: 0,
      w: 256,
      h: 256,
      empty: false,
      hlBitmap: hlBmp,
      hlLayerAlpha: 0.35,
      inkBitmap: inkBmp
    }, false);
    assert.equal(ops.filter((o) => o.op === 'drawImage').length, 2);
    assert.equal(ops.find((o) => o.img === hlBmp).comp, 'multiply');
    assert.equal(ops.find((o) => o.img === hlBmp).alpha, 0.35);
    assert.equal(ops.find((o) => o.img === inkBmp).comp, 'source-over');
  });

  it('maintains separate lod0/lod1/lod2 pyramid bands, cross-LOD fallback, lod0 LRU retention, and multi-band invalidation', () => {
    assert.equal(resolveTileLodBand(0.5), 'lod0');
    assert.equal(resolveTileLodBand(1.25), 'lod1');
    assert.equal(resolveTileLodBand(2.5), 'lod2');

    const pageData = { pageId: 'lod-test-p1', strokes: [makeStroke(20, 20, 80, 80)] };
    const tok = getTileRevisionTokens(pageData, 0, 0);
    const lod0Bmp = makeBitmap(128, 128);
    const lod2Bmp = makeBitmap(640, 640);

    installCachedTile(pageData, {
      tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256,
      dpr: TILE_LOD_OVERVIEW_DPR, inkDark: false,
      pageRev: tok.pageRev, tileRev: tok.tileRev,
      inkBitmap: lod0Bmp
    }, 'low');

    installCachedTile(pageData, {
      tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256,
      dpr: 2.5, inkDark: false,
      pageRev: tok.pageRev, tileRev: tok.tileRev,
      inkBitmap: lod2Bmp
    }, 'low');

    assert.equal(getCachedTile(pageData, 0, 0, 0.5, false).inkBitmap, lod0Bmp);
    assert.equal(getCachedTile(pageData, 0, 0, 2.5, false).inkBitmap, lod2Bmp);

    // Cross-LOD fallback for uncached lod1 (1.0x) returns cached lod2 with allowFallbackDpr
    const fallbackMid = getCachedTile(pageData, 0, 0, 1.0, false, { allowFallbackDpr: true });
    assert.equal(fallbackMid.inkBitmap, lod2Bmp);
    assert.equal(getCachedTile(pageData, 0, 0, 1.0, false, { allowFallbackDpr: false }), null);

    // Fill cache to force eviction under 'low' budget: untouched old lod0 evicts normally via LRU;
    // touching a lod0 tile moves it to MRU so it survives churn until it ages out.
    const touchedLod0Bmp = makeBitmap(128, 128);
    const touchedPage = { pageId: 'lod-touched-p', strokes: [makeStroke(20, 20, 80, 80)] };
    const touchedTok = getTileRevisionTokens(touchedPage, 0, 0);
    installCachedTile(touchedPage, {
      tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256,
      dpr: TILE_LOD_OVERVIEW_DPR, inkDark: false,
      pageRev: touchedTok.pageRev, tileRev: touchedTok.tileRev,
      inkBitmap: touchedLod0Bmp
    }, 'low');

    const { maxEntries } = getTileCacheBudget('low');
    for (let i = 0; i < maxEntries; i++) {
      if (i === 5) {
        // Touch touchedLod0Bmp mid-churn so it moves to MRU
        assert.equal(getCachedTile(touchedPage, 0, 0, 0.5, false).inkBitmap, touchedLod0Bmp);
      }
      const p = { pageId: `lod-filler-${i}`, strokes: [makeStroke(10, 10, 40, 40)] };
      const t = getTileRevisionTokens(p, 0, 0);
      installCachedTile(p, {
        tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256,
        dpr: 1.0, inkDark: false,
        pageRev: t.pageRev, tileRev: t.tileRev,
        inkBitmap: makeBitmap(256, 256)
      }, 'low');
    }
    // Untouched lod0Bmp and lod2Bmp were oldest in LRU and evicted cleanly
    assert.equal(lod0Bmp.closed, true, 'untouched old lod0 tile rotates out normally via LRU');
    assert.equal(lod2Bmp.closed, true, 'old lod2 tile evicts normally via LRU');
    assert.equal(touchedLod0Bmp.closed, false, 'recently touched lod0 tile stays warm in MRU');

    // Empty source entry builds empty lod0 without allocating surfaces
    const emptyEntry = buildLod0EntryFromSource(pageData, {
      tx: 1, ty: 1, x: 256, y: 256, w: 256, h: 256,
      dpr: 1.5, lodBand: 'lod1', inkDark: false,
      pageRev: tok.pageRev, tileRev: 0, empty: true
    });
    assert.ok(emptyEntry && emptyEntry.empty && emptyEntry.lodBand === 'lod0');

    // Surgical invalidation clears all LOD bands for touched tiles
    invalidatePageTiles(pageData, { minX: 10, minY: 10, maxX: 60, maxY: 60 });
    assert.equal(lod0Bmp.closed, true);
    assert.equal(getCachedTile(pageData, 0, 0, 0.5, false), null);
  });

  it('preserves untouched cached tiles when pushing a new stroke and explicitly invalidating or stamping', () => {
    const s1 = makeStroke(20, 20, 60, 60);
    const pageData = { pageId: 'surgical-push-p1', strokes: [s1] };
    const tokFar = getTileRevisionTokens(pageData, 3, 4);
    const farBmp = makeBitmap(256, 256);
    installCachedTile(pageData, {
      tx: 3, ty: 4, x: 768, y: 1024, w: PAGE_WIDTH - 768, h: PAGE_HEIGHT - 1024,
      dpr: 1.0, inkDark: false,
      pageRev: tokFar.pageRev, tileRev: tokFar.tileRev,
      inkBitmap: farBmp
    });

    const tokOrigin = getTileRevisionTokens(pageData, 0, 0);
    const originBmp = makeBitmap(256, 256);
    installCachedTile(pageData, {
      tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256,
      dpr: 1.0, inkDark: false,
      pageRev: tokOrigin.pageRev, tileRev: tokOrigin.tileRev,
      inkBitmap: originBmp
    });

    // Simulate endInkStroke: push stroke first, then explicitly invalidate only touched tile (0,0)
    const s2 = makeStroke(30, 30, 80, 80);
    pageData.strokes.push(s2);
    invalidateTilesForStroke(pageData, s2);

    assert.equal(originBmp.closed, true, 'touched tile must be invalidated');
    assert.equal(farBmp.closed, false, 'untouched tile on same page must remain warm in cache');
    const farEntry = getCachedTile(pageData, 3, 4, 1.0, false);
    assert.ok(farEntry && farEntry.inkBitmap === farBmp);
    assert.equal(getTileRevisionTokens(pageData, 3, 4).pageRev, tokFar.pageRev);
  });

  it('stamps a single stroke in-place across LOD bands, preserves hlBitmap, updates pixel stats, and checks sharpness', () => {
    const pageData = { pageId: 'stamp-in-place-p1', strokes: [makeStroke(20, 20, 70, 70)] };
    const tok00 = getTileRevisionTokens(pageData, 0, 0);
    const tok34 = getTileRevisionTokens(pageData, 3, 4);

    const oldInk1 = makeBitmap(256, 256);
    const hl1 = makeBitmap(256, 256);
    const oldInk2 = makeBitmap(512, 512);
    const untouchedBmp = makeBitmap(256, 256);

    installCachedTile(pageData, {
      tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256,
      dpr: 1.0, inkDark: false,
      pageRev: tok00.pageRev, tileRev: tok00.tileRev,
      inkBitmap: oldInk1,
      hlBitmap: hl1,
      hlLayerAlpha: 0.35
    });
    installCachedTile(pageData, {
      tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256,
      dpr: 2.0, inkDark: false,
      pageRev: tok00.pageRev, tileRev: tok00.tileRev,
      inkBitmap: oldInk2
    });
    // Tile (1,0) starts empty sentinel and converts to non-empty when stamped across seam
    installCachedTile(pageData, {
      tx: 1, ty: 0, x: 256, y: 0, w: 256, h: 256,
      dpr: 1.0, inkDark: false,
      pageRev: tok00.pageRev, tileRev: 0,
      empty: true
    });
    installCachedTile(pageData, {
      tx: 3, ty: 4, x: 768, y: 1024, w: PAGE_WIDTH - 768, h: PAGE_HEIGHT - 1024,
      dpr: 1.0, inkDark: false,
      pageRev: tok34.pageRev, tileRev: tok34.tileRev,
      inkBitmap: untouchedBmp
    });

    assert.equal(arePageTilesSharpCached(pageData, { minX: 10, minY: 10, maxX: 100, maxY: 100 }, 2.0, false), true);
    assert.equal(arePageTilesSharpCached(pageData, { minX: 10, minY: 10, maxX: 100, maxY: 100 }, 3.0, false), false);

    const createdSurfaces = [];
    const makeMockSurface = (w, h) => {
      let closed = false;
      const drawOps = [];
      const s = {
        width: w,
        height: h,
        drawOps,
        get closed() { return closed; },
        close() { closed = true; },
        getContext() {
          return {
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
            clearRect() {},
            beginPath() {},
            moveTo() {},
            lineTo() {},
            arc() {},
            rect() {},
            closePath() {},
            fill() { drawOps.push('fill'); },
            stroke() { drawOps.push('stroke'); },
            drawImage(img) { drawOps.push(['drawImage', img]); },
            getTransform() { return { a: w / 256, b: 0 }; }
          };
        }
      };
      createdSurfaces.push(s);
      return s;
    };

    const newStroke = makeStroke(220, 40, 290, 60, 'pen');
    pageData.strokes.push(newStroke);
    const res = stampStrokeOntoCachedTiles(pageData, newStroke, {
      inkDark: false,
      perfTier: 'balanced',
      createSurface: makeMockSurface
    });

    assert.equal(res.patched, 3, 'lod1 + lod2 on tile(0,0) and empty tile(1,0) must be patched in place');
    assert.equal(oldInk1.closed, true, 'superseded inkBitmap must be closed');
    assert.equal(oldInk2.closed, true, 'superseded lod2 inkBitmap must be closed');
    assert.equal(hl1.closed, false, 'existing hlBitmap must be preserved across ink stamp');
    assert.equal(untouchedBmp.closed, false, 'far tile must remain intact');

    const stampedLod1 = getCachedTile(pageData, 0, 0, 1.0, false);
    assert.equal(stampedLod1.hlBitmap, hl1);
    assert.equal(stampedLod1.tileRev, tok00.tileRev + 1);
    assert.ok(createdSurfaces[0].drawOps.some((o) => Array.isArray(o) && o[0] === 'drawImage' && o[1] === oldInk1));
    assert.ok(createdSurfaces[0].drawOps.includes('fill'));

    const convertedEmpty = getCachedTile(pageData, 1, 0, 1.0, false);
    assert.equal(convertedEmpty.empty, false);
    assert.ok(convertedEmpty.inkBitmap);

    // Exact pixel accounting: (256*256 ink + 256*256 hl) + (512*512 ink) + (256*256 ink) + ((794-768)*(1123-1024) ink)
    const edgePixels = (PAGE_WIDTH - 768) * (PAGE_HEIGHT - 1024);
    const expectedPixels = (256 * 256 * 2) + (512 * 512) + (256 * 256) + edgePixels;
    assert.equal(getTileCacheStats().totalPixels, expectedPixels);

    // Stale worker result built before stamp (old tileRev) must be rejected cleanly
    const staleWorkerBmp = makeBitmap(256, 256);
    const rejected = installCachedTile(pageData, {
      tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256,
      dpr: 1.0, inkDark: false,
      pageRev: tok00.pageRev, tileRev: tok00.tileRev,
      inkBitmap: staleWorkerBmp
    });
    assert.equal(rejected, null);
    assert.equal(staleWorkerBmp.closed, true);
  });

  it('enforces tighter iOS/Android/low-desktop tile budgets, bumps workerEpoch on invalidation, and preserves meta via syncPageTileMetaStrokesRef', () => {
    assert.deepEqual(getTileCacheBudget('low', false, false), { maxEntries: 200, maxPixels: 24_000_000 });
    assert.deepEqual(getTileCacheBudget('balanced', false, false), { maxEntries: 320, maxPixels: 48_000_000 });
    assert.deepEqual(getTileCacheBudget('low', true), { maxEntries: 100, maxPixels: 12_000_000 });
    assert.deepEqual(getTileCacheBudget('balanced', true), { maxEntries: 160, maxPixels: 18_000_000 });
    assert.deepEqual(getTileCacheBudget('high', true), { maxEntries: 200, maxPixels: 22_000_000 });
    assert.deepEqual(getTileCacheBudget('low', false, true), { maxEntries: 100, maxPixels: 12_000_000 });
    assert.deepEqual(getTileCacheBudget('balanced', false, true), { maxEntries: 170, maxPixels: 18_000_000 });
    assert.deepEqual(getTileCacheBudget('high', false, true), { maxEntries: 220, maxPixels: 24_000_000 });

    const pageData = { pageId: 'ios-budget-page', strokes: [makeStroke(10, 10, 40, 40)] };
    const metaBefore = ensurePageTileMeta(pageData);
    assert.equal(metaBefore.pageRev, 1);

    const installed = [];
    for (let i = 0; i < 105; i++) {
      const bmp = makeBitmap(128, 128);
      installed.push(bmp);
      installCachedTile({ pageId: `ios-p-${i}`, strokes: [makeStroke(10, 10, 20, 20)] }, {
        tx: 0, ty: 0, x: 0, y: 0, w: 128, h: 128,
        dpr: 1, inkDark: false,
        pageRev: 1, tileRev: 0,
        inkBitmap: bmp
      }, 'low', true);
    }

    assert.equal(getTileCacheStats().entries, 100);
    for (let i = 0; i < 5; i++) {
      assert.equal(installed[i].closed, true);
    }
    assert.equal(installed[104].closed, false);

    // Simulates lazy re-unpack producing a fresh array with identical stroke count
    const reUnpacked = [makeStroke(10, 10, 40, 40)];
    pageData.strokes = reUnpacked;
    syncPageTileMetaStrokesRef(pageData, reUnpacked);
    const metaAfter = ensurePageTileMeta(pageData);
    assert.equal(metaAfter.pageRev, 1);
  });

  it('protects active page tiles during LRU eviction and preserves warm tiles via syncPageTileMetaStrokesLength', () => {
    const protectedPage = { pageId: 'protected-active-p', strokes: [makeStroke(20, 20, 60, 60)] };
    const tokP = getTileRevisionTokens(protectedPage, 0, 0);
    const protectedBmp = makeBitmap(256, 256);
    installCachedTile(protectedPage, {
      tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256,
      dpr: 1.0, inkDark: false,
      pageRev: tokP.pageRev, tileRev: tokP.tileRev,
      inkBitmap: protectedBmp
    }, 'low');

    setProtectedTilePageKey(protectedPage);
    try {
      const { maxEntries } = getTileCacheBudget('low');
      const fillerBitmaps = [];
      for (let i = 0; i < maxEntries + 2; i++) {
        const p = { pageId: `evict-other-${i}`, strokes: [makeStroke(10, 10, 30, 30)] };
        const t = getTileRevisionTokens(p, 0, 0);
        const b = makeBitmap(256, 256);
        fillerBitmaps.push(b);
        installCachedTile(p, {
          tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256,
          dpr: 1.0, inkDark: false,
          pageRev: t.pageRev, tileRev: t.tileRev,
          inkBitmap: b
        }, 'low');
      }
      assert.equal(protectedBmp.closed, false, 'protected active page tile must survive LRU pressure from other pages');
      assert.equal(fillerBitmaps[0].closed, true, 'unprotected pages must be evicted before protected page');
    } finally {
      setProtectedTilePageKey(null);
    }

    // Pending-overlay non-destructive stroke push keeps pageRev, workerEpoch, and overviewVersion intact
    const metaBeforePush = ensurePageTileMeta(protectedPage);
    const ovBefore = metaBeforePush.overviewVersion;
    const epochBefore = metaBeforePush.workerEpoch;
    protectedPage.strokes.push(makeStroke(80, 80, 140, 140));
    syncPageTileMetaStrokesLength(protectedPage);
    const metaSynced = ensurePageTileMeta(protectedPage);
    assert.equal(metaSynced.pageRev, tokP.pageRev);
    assert.equal(metaSynced.workerEpoch, epochBefore);
    assert.equal(metaSynced.overviewVersion, ovBefore);
    assert.ok(getCachedTile(protectedPage, 0, 0, 1.0, false));

    // Surgical rect invalidation bumps workerEpoch without forcing full pageRev increment
    invalidatePageTiles(protectedPage, { minX: 10, minY: 10, maxX: 50, maxY: 50 });
    assert.equal(metaSynced.pageRev, tokP.pageRev);
    assert.equal(metaSynced.workerEpoch, epochBefore + 1);
  });

  it('patches only the active LOD band when skipInactiveBands is enabled and drops stale pencil fallback bands cleanly', () => {
    const pageData = {
      pageId: 'active-band-page',
      strokes: [makeStroke(20, 20, 90, 90, 'pencil')]
    };
    const tok = getTileRevisionTokens(pageData, 0, 0);
    const lod1Ink = makeBitmap(256, 256);
    const lod2Ink = makeBitmap(512, 512);

    installCachedTile(pageData, {
      tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256,
      dpr: 1.0, inkDark: false,
      pageRev: tok.pageRev, tileRev: tok.tileRev,
      inkBitmap: lod1Ink
    }, 'balanced');
    installCachedTile(pageData, {
      tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256,
      dpr: 2.0, inkDark: false,
      pageRev: tok.pageRev, tileRev: tok.tileRev,
      inkBitmap: lod2Ink
    }, 'balanced');

    const makeMockSurface = (w, h) => ({
      width: w,
      height: h,
      closed: false,
      close() { this.closed = true; },
      getContext() {
        return {
          globalCompositeOperation: 'source-over',
          globalAlpha: 1,
          fillStyle: '#000',
          strokeStyle: '#000',
          save() {},
          restore() {},
          setTransform() {},
          clearRect() {},
          beginPath() {},
          moveTo() {},
          lineTo() {},
          arc() {},
          rect() {},
          closePath() {},
          fill() {},
          stroke() {},
          drawImage() {},
          getTransform() { return { a: w / 256, b: 0 }; }
        };
      }
    });

    // Stamp second pencil stroke targeting only lod1 (dpr=1.0)
    const pencil2 = makeStroke(30, 30, 120, 120, 'pencil');
    pageData.strokes.push(pencil2);
    const activeOnlyRes = stampStrokeOntoCachedTiles(pageData, pencil2, {
      inkDark: false,
      perfTier: 'balanced',
      targetDpr: 1.0,
      skipInactiveBands: true,
      createSurface: makeMockSurface
    });
    assert.equal(activeOnlyRes.patched, 1, 'must patch only active lod1 band');
    assert.equal(activeOnlyRes.invalidated, 0, 'evicting inactive lod2 band must not count as invalidation');
    assert.equal(lod2Ink.closed, true, 'inactive lod2 bitmap should be closed/evicted without re-rendering');
    assert.ok(getCachedTile(pageData, 0, 0, 1.0, false, { allowFallbackDpr: false }));
    assert.equal(getCachedTile(pageData, 0, 0, 2.0, false, { allowFallbackDpr: false }), null);

    // Now target missing lod2 while only lod1 exists: fallback band lod1 is patched non-destructively instead of being dropped
    const pencil3 = makeStroke(40, 40, 130, 130, 'pencil');
    pageData.strokes.push(pencil3);
    const missTargetRes = stampStrokeOntoCachedTiles(pageData, pencil3, {
      inkDark: false,
      perfTier: 'balanced',
      targetDpr: 2.0,
      skipInactiveBands: true,
      createSurface: makeMockSurface
    });
    assert.equal(missTargetRes.patched, 1, 'fallback lod1 band must be patched cleanly instead of invalidated');
    assert.equal(missTargetRes.invalidated, 0);
    assert.ok(getCachedTile(pageData, 0, 0, 1.0, false, { allowFallbackDpr: false }), 'patched fallback lod1 tile must stay warm in cache');
  });

  it('preserves workerEpoch on surgical invalidations with preserveWorkerEpoch and defers GC until gesture end at threshold', () => {
    const pageData = { pageId: 'eraser-epoch-page', strokes: [makeStroke(10, 10, 40, 40)] };
    const meta = ensurePageTileMeta(pageData);
    const startEpoch = meta.workerEpoch;

    for (let i = 0; i < WORKER_DIRTY_OPS_GC_THRESHOLD; i++) {
      invalidatePageTiles(pageData, { minX: 0, minY: 0, maxX: 40, maxY: 40 }, { preserveWorkerEpoch: true });
      assert.equal(meta.workerEpoch, startEpoch);
    }
    assert.equal(meta.workerDirtyOps, WORKER_DIRTY_OPS_GC_THRESHOLD);

    assert.equal(flushDeferredWorkerEpochGC(pageData), true);
    assert.equal(meta.workerEpoch, startEpoch + 1);
    assert.equal(meta.workerDirtyOps, 0);
    assert.equal(flushDeferredWorkerEpochGC(pageData), false);
  });

  it('evicts mismatched inkDark tile immediately and trims cache to active page on background cleanup', () => {
    const p1 = { pageId: 'bg-p1', strokes: [makeStroke(10, 10, 40, 40)] };
    const p2 = { pageId: 'bg-p2', strokes: [makeStroke(10, 10, 40, 40)] };
    const t1 = getTileRevisionTokens(p1, 0, 0);
    const t2 = getTileRevisionTokens(p2, 0, 0);
    const bmp1 = makeBitmap(256, 256);
    const bmp2 = makeBitmap(256, 256);

    installCachedTile(p1, { tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256, dpr: 1.0, inkDark: false, pageRev: t1.pageRev, tileRev: t1.tileRev, inkBitmap: bmp1 });
    installCachedTile(p2, { tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256, dpr: 1.0, inkDark: false, pageRev: t2.pageRev, tileRev: t2.tileRev, inkBitmap: bmp2 });
    assert.equal(getTileCacheStats().entries, 2);

    // Trimming to p1 keeps p1 open and closes/evicts p2 immediately
    const dropped = trimTileCacheToPage(p1);
    assert.equal(dropped, 1);
    assert.equal(bmp1.closed, false);
    assert.equal(bmp2.closed, true);
    assert.equal(getTileCacheStats().entries, 1);

    // Querying p1 with flipped inkDark must evict and close bmp1 immediately instead of leaving zombie VRAM
    assert.equal(getCachedTile(p1, 0, 0, 1.0, true), null);
    assert.equal(bmp1.closed, true);
    assert.equal(getTileCacheStats().entries, 0);
    assert.equal(getTileCacheStats().totalPixels, 0);
  });
});



it('invalidates settings-dependent tiles and previews without expanding offscreen pages', () => {
  let reads = 0;
  const page = attachLazyStrokes({ pageId: 'packed-settings' }, [{ id: 1 }], packed => {
    reads++;
    return packed.slice();
  }, { onReunpack: syncPageTileMetaStrokesRef });
  for (let i = 0; i < 2; i++) {
    invalidatePageTiles(page);
    invalidatePageOverview(page);
    assert.equal(reads, i);
    assert.equal(page._tileMeta.strokesRef, null);
    assert.equal(page._tileMeta.strokesLen, 1);
    assert.equal(peekPackedStrokes(page).length, 1);
    const rev = page._tileMeta.pageRev;
    const strokes = page.strokes;
    assert.equal(ensurePageTileMeta(page).strokesRef, strokes);
    assert.equal(page._tileMeta.pageRev, rev);
    assert.equal(recompactLazyStrokes(page, items => items.slice()), 1);
    page._tileMeta.strokesRef = null;
  }
});
