import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { setNonEnumerable, getRawStrokeBBox } from '../render/stroke-geometry.js';
import { ensureSpatialIndex } from '../ink-engine/spatial-index.js';
import {
  ensurePageTileMeta,
  getTileRevisionTokens,
  installCachedTile,
  getCachedTile,
  syncPageTileMetaStrokesRef,
  clearTileCache
} from '../render/tiles/tile-cache.js';
import {
  attachLazyStrokes,
  isPageStrokesUnpacked,
  peekUnpackedStrokes
} from '../../shared/persistence/lazy-strokes.js';
import { packStrokes, unpackStrokes } from '../../shared/persistence/serialization.js';
import {
  pruneOffscreenPagesMemory,
  collectProtectedEditorPages
} from './page-memory.js';

function makeStroke(x = 40, y = 60, pending = false, postBaked = false) {
  const stroke = {
    tool: 'pen',
    color: '#0f172a',
    size: 3,
    opacity: 1,
    smoothing: 0,
    postBaked,
    points: [
      { x, y, pressure: 0.5, tiltX: 0, tiltY: 0, speed: 0, pointerType: 'pen', timeStamp: 100 },
      { x: x + 20, y: y + 12, pressure: 0.6, tiltX: 0, tiltY: 0, speed: 5, pointerType: 'pen', timeStamp: 116 }
    ]
  };
  getRawStrokeBBox(stroke);
  setNonEnumerable(stroke, '_renderVectorsCache', { key: 'v' });
  setNonEnumerable(stroke, '_liveWidths', { len: 2 });
  setNonEnumerable(stroke, '_styleCache', { inkDark: false });
  setNonEnumerable(stroke, '_hlPts', [{ x, y }]);
  setNonEnumerable(stroke, '_hlPtsLen', 1);
  setNonEnumerable(stroke, '_jitterOffsets', new Float32Array([1, 2]));
  setNonEnumerable(stroke, '_postSmoothCache', { key: 'ps', points: stroke.points });
  setNonEnumerable(stroke, '_liveDisplayPts', [{ x, y }]);
  setNonEnumerable(stroke, '_liveDisplaySyncedCount', 1);
  setNonEnumerable(stroke, '_liveDisplayKey', 'k');
  setNonEnumerable(stroke, '_rawPredRing', [{ x, y }]);
  setNonEnumerable(stroke, '_screenPoints', [{ x, y }]);
  setNonEnumerable(stroke, '_coordRect', { left: 0, top: 0, width: 100, height: 100 });
  setNonEnumerable(stroke, '_pressureNormCtx', { min: 0.1, max: 0.9 });
  if (pending) {
    setNonEnumerable(stroke, '_postSmoothPending', true);
  }
  return stroke;
}

function makeLazyPage(index, { packedOnly = false, pendingSmooth = false } = {}) {
  const stroke = makeStroke(40 + index, 60, pendingSmooth);
  const page = {
    pageId: `pg-${index}`,
    index,
    textBoxes: []
  };
  if (packedOnly) {
    attachLazyStrokes(page, packStrokes([stroke]), unpackStrokes, {
      onReunpack: (p, strokes) => syncPageTileMetaStrokesRef(p, strokes)
    });
  } else {
    attachLazyStrokes(page, [stroke], unpackStrokes, {
      alreadyUnpacked: true,
      onReunpack: (p, strokes) => syncPageTileMetaStrokesRef(p, strokes)
    });
    ensureSpatialIndex(page);
  }
  return page;
}

describe('page-memory offscreen pruning & lossless re-compaction', () => {
  beforeEach(() => clearTileCache());
  afterEach(() => clearTileCache());

  it('resumes at the next page and respects a viewport change between slices', () => {
    const pages = Array.from({ length: 40 }, (_, i) => makeLazyPage(i));
    const opts = { pages, packFn: packStrokes, perfTier: 'low' };
    const first = pruneOffscreenPagesMemory({
      ...opts, visibleIndices: [39], shouldYield: () => true
    });
    assert.equal(first.nextIndex, 1);
    assert.equal(isPageStrokesUnpacked(pages[0]), false);
    assert.equal(isPageStrokesUnpacked(pages[1]), true);
    const rest = pruneOffscreenPagesMemory({
      ...opts, startIndex: first.nextIndex, visibleIndices: [1],
      protectedPages: new Set([pages[38]])
    });
    assert.equal(rest.nextIndex, undefined);
    assert.equal(isPageStrokesUnpacked(pages[1]), true);
    assert.equal(isPageStrokesUnpacked(pages[38]), true);
    assert.equal(isPageStrokesUnpacked(pages[39]), false);
  });

  it('evicts mid-distance JS caches and recompacts clean distant pages while preserving cached tile revisions', () => {
    const pages = [];
    for (let i = 0; i < 16; i++) {
      pages.push(makeLazyPage(i));
    }
    pages[6].strokes.push(makeStroke(60, 80, false, true));
    // Page 15 stays lazy-unpacked so we verify pruning never triggers lazy getter
    const lazyTail = makeLazyPage(16, { packedOnly: true });
    pages.push(lazyTail);

    // Dirty distant page 0 and worker-busy distant page 1 must not be recompacted
    const dirtyIds = new Set(['pg-0']);
    const busyPage = pages[1];

    // Distant clean page 2 has an existing cached tile in TileCache
    const farClean = pages[2];
    const tok = getTileRevisionTokens(farClean, 0, 0);
    const bmp = { width: 256, height: 256, close() {} };
    installCachedTile(farClean, {
      tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256,
      dpr: 1, inkDark: false,
      pageRev: tok.pageRev, tileRev: tok.tileRev,
      inkBitmap: bmp
    });

    // Window centered at page 10 with balanced tier: keep<=4 (6..14), compact>8 (0..1 -> wait 10-8=2, so 0..1 are dist 9..10)
    // Make visible index 11 so page 2 has dist = 9 > compactRadius(8)
    const stats = pruneOffscreenPagesMemory({
      pages,
      visibleIndices: [11],
      activePageIndex: 11,
      perfTier: 'balanced',
      packFn: packStrokes,
      canRecompactPage: (p) => !dirtyIds.has(p.pageId) && p !== busyPage
    });

    assert.ok(stats.evictedPages >= 4);
    assert.equal(stats.compactedPages, 1, 'only far clean page 2 must be recompacted');
    assert.equal(stats.compactedStrokes, 1);

    // Lazy page 16 stayed unexpanded
    assert.equal(isPageStrokesUnpacked(lazyTail), false);

    // Nearby page 10 kept all caches intact
    const near = pages[10];
    assert.ok(near._spatialIndex);
    assert.ok(near.strokes[0]._renderVectorsCache);
    assert.ok(near.strokes[0]._postSmoothCache);

    // Mid-distance page 5 (dist = 6, between keep=4 and compact=8) evicted JS caches while keeping unbaked _postSmoothCache
    const mid = pages[5];
    assert.equal(isPageStrokesUnpacked(mid), true);
    assert.equal(mid._spatialIndex, null);
    assert.equal(mid.strokes[0]._renderVectorsCache, null);
    assert.equal(mid.strokes[0]._liveWidths, null);
    assert.equal(mid.strokes[0]._styleCache, null);
    assert.equal(mid.strokes[0]._hlPts, null);
    assert.equal(mid.strokes[0]._jitterOffsets, null);
    assert.equal(mid.strokes[0]._liveDisplayPts, null);
    assert.equal(mid.strokes[0]._liveDisplaySyncedCount, 0);
    assert.equal(mid.strokes[0]._liveDisplayKey, null);
    assert.equal(mid.strokes[0]._rawPredRing, null);
    assert.equal(mid.strokes[0]._screenPoints, null);
    assert.equal(mid.strokes[0]._coordRect, null);
    assert.equal(mid.strokes[0]._pressureNormCtx, null);
    assert.ok(mid.strokes[0]._postSmoothCache, 'unbaked stroke retains _postSmoothCache to avoid Stage 4 recompute on scroll back');
    assert.equal(pages[6].strokes[1]._postSmoothCache, null, 'postBaked stroke evicts redundant _postSmoothCache');
    assert.ok(mid.strokes[0]._bbox, '_bbox remains available');

    // Dirty / worker-busy distant pages evicted render caches but stayed unpacked
    assert.equal(isPageStrokesUnpacked(pages[0]), true);
    assert.equal(isPageStrokesUnpacked(pages[1]), true);

    // Clean distant page 2 was compacted without invalidating its cached tile!
    assert.equal(isPageStrokesUnpacked(farClean), false);
    assert.equal(peekUnpackedStrokes(farClean), null);

    // Scrolling back to page 2 unpacks seamlessly and preserves pageRev + cached tile
    const restoredStrokes = farClean.strokes;
    assert.equal(restoredStrokes.length, 1);
    assert.equal(restoredStrokes[0].points.length, 2);
    assert.equal(ensurePageTileMeta(farClean).pageRev, tok.pageRev);
    const cachedHit = getCachedTile(farClean, 0, 0, 1, false);
    assert.equal(cachedHit.inkBitmap, bmp);
  });

  it('drops the tile reference only after successful compaction and rebinds it on each lazy read', () => {
    const pages = Array.from({ length: 7 }, (_, i) => makeLazyPage(i));
    const page = pages[0];
    const meta = ensurePageTileMeta(page);
    const { pageRev, workerEpoch, overviewVersion, tileRevs } = meta;
    const prune = packFn => pruneOffscreenPagesMemory({
      pages, visibleIndices: [6], perfTier: 'low', packFn
    });

    assert.equal(prune(() => null).compactedPages, 0);
    assert.equal(meta.strokesRef, peekUnpackedStrokes(page));
    for (let i = 0; i < 2; i++) {
      assert.equal(prune(packStrokes).compactedPages, 1);
      assert.equal(meta.strokesRef, null);
      assert.equal(meta.strokesLen, 1);
      assert.equal(isPageStrokesUnpacked(page), false);
      assert.equal(ensurePageTileMeta(page), meta);
      assert.equal(meta.strokesRef, page.strokes);
      assert.equal(meta.pageRev, pageRev);
      assert.equal(meta.workerEpoch, workerEpoch);
      assert.equal(meta.overviewVersion, overviewVersion);
      assert.equal(meta.tileRevs, tileRevs);
    }

    // Replacing a compacted page's data is a real edit, even at the same length.
    assert.equal(prune(packStrokes).compactedPages, 1);
    page.strokes = [makeStroke(25, 30)];
    assert.equal(ensurePageTileMeta(page).pageRev, pageRev + 1);
  });

  it('protects pages with pending smooth worker jobs or active selection/text editing', () => {
    const pages = Array.from({ length: 12 }, (_, i) => makeLazyPage(i));
    const pendingPage = makeLazyPage(0, { pendingSmooth: true });
    pages[0] = pendingPage;

    const selStroke = pages[1].strokes[0];
    const tb = { id: 'tb-edit' };
    pages[2].textBoxes.push(tb);

    const protectedPages = collectProtectedEditorPages(pages, {
      activePageIndex: 10,
      selectedStrokes: [selStroke],
      editingTextBoxId: 'tb-edit'
    });
    assert.equal(protectedPages.has(pages[10]), true);
    assert.equal(protectedPages.has(pages[1]), true);
    assert.equal(protectedPages.has(pages[2]), true);

    pruneOffscreenPagesMemory({
      pages,
      visibleIndices: [10],
      activePageIndex: 10,
      protectedPages,
      perfTier: 'low',
      packFn: packStrokes,
      canRecompactPage: () => true
    });

    // Pages 0, 1, 2 remained unpacked and preserved render caches
    assert.equal(isPageStrokesUnpacked(pendingPage), true);
    assert.ok(pendingPage.strokes[0]._renderVectorsCache);
    assert.equal(isPageStrokesUnpacked(pages[1]), true);
    assert.ok(pages[1].strokes[0]._renderVectorsCache);
    assert.equal(isPageStrokesUnpacked(pages[2]), true);
    assert.ok(pages[2].strokes[0]._renderVectorsCache);
  });
});
