import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { PAGE_WIDTH, PAGE_HEIGHT } from '../canvas-helpers.js';
import {
  ensurePageTileMeta,
  invalidatePageTiles,
  clearTileCache
} from './tile-cache.js';
import {
  getPageOverviewBudget,
  getPageOverviewTargetDpr,
  getCachedPageOverview,
  shouldRenderPageOverviewInWorker,
  installCachedPageOverview,
  stampStrokeOntoCachedPageOverview,
  blitCachedPageOverviewOntoContext,
  invalidatePageOverview,
  trimPageOverviewCacheToPage,
  clearPageOverviewCache,
  getPageOverviewCacheStats
} from './page-overview-cache.js';

function makeBitmap(w = 333, h = 472) {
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

describe('page-overview-cache', () => {
  beforeEach(() => {
    clearTileCache();
    clearPageOverviewCache();
  });
  afterEach(() => {
    clearPageOverviewCache();
    clearTileCache();
  });

  it('exposes tier, iOS, and Android budgets with compact 1-bitmap-per-page target DPRs', () => {
    assert.deepEqual(getPageOverviewBudget('low', false), { maxEntries: 48, maxPixels: 10_000_000, dpr: 0.42 });
    assert.deepEqual(getPageOverviewBudget('balanced', false), { maxEntries: 96, maxPixels: 22_000_000, dpr: 0.48 });
    assert.deepEqual(getPageOverviewBudget('low', true), { maxEntries: 24, maxPixels: 4_000_000, dpr: 0.36 });
    assert.deepEqual(getPageOverviewBudget('high', true), { maxEntries: 48, maxPixels: 10_000_000, dpr: 0.48 });
    assert.deepEqual(getPageOverviewBudget('high', false, true), { maxEntries: 48, maxPixels: 10_000_000, dpr: 0.52 });
    assert.equal(getPageOverviewTargetDpr('balanced', false), 0.48);
    assert.equal(getPageOverviewTargetDpr('high', true), 0.48);
    assert.equal(getPageOverviewTargetDpr('high', false, true), 0.52);
  });

  it('installs, supports stale fallback, rejects stale worker bitmaps, and invalidates cleanly', () => {
    const pageData = { pageId: 'ov-p1', strokes: [makeStroke(10, 10, 100, 100)] };
    const meta0 = ensurePageTileMeta(pageData);
    const revBefore = meta0.pageRev;
    const ovBefore = meta0.overviewVersion;
    const dpr = 0.42;
    const pxW = Math.round(PAGE_WIDTH * dpr);
    const pxH = Math.round(PAGE_HEIGHT * dpr);
    const bmp1 = makeBitmap(pxW, pxH);

    assert.equal(shouldRenderPageOverviewInWorker(pageData, false), true);
    const entry = installCachedPageOverview(pageData, {
      dpr,
      inkDark: false,
      pageRev: revBefore,
      overviewVersion: ovBefore,
      inkBitmap: bmp1
    }, 'low');
    assert.ok(entry);
    assert.equal(shouldRenderPageOverviewInWorker(pageData, false), false);
    assert.equal(getCachedPageOverview(pageData, false, { allowStale: false }).inkBitmap, bmp1);

    // Tile invalidation bumps overviewVersion without dropping previous overview immediately:
    // allowStale: true still returns the old bitmap as stale fallback, while allowStale: false forces re-schedule.
    invalidatePageTiles(pageData, { minX: 10, minY: 10, maxX: 60, maxY: 60 });
    assert.equal(getCachedPageOverview(pageData, false, { allowStale: false }), null);
    const staleHit = getCachedPageOverview(pageData, false, { allowStale: true });
    assert.ok(staleHit && staleHit.isStale === true && staleHit.inkBitmap === bmp1);
    assert.equal(shouldRenderPageOverviewInWorker(pageData, false), true);

    // Worker response built for obsolete overviewVersion must be rejected and disposed immediately
    const outdatedBmp = makeBitmap(pxW, pxH);
    const rejected = installCachedPageOverview(pageData, {
      dpr,
      inkDark: false,
      pageRev: revBefore,
      overviewVersion: ovBefore,
      inkBitmap: outdatedBmp
    }, 'low');
    assert.equal(rejected, null);
    assert.equal(outdatedBmp.closed, true);

    assert.equal(invalidatePageOverview(pageData), true);
    assert.equal(bmp1.closed, true);
    assert.equal(getPageOverviewCacheStats().entries, 0);
  });

  it('stamps a newly finished stroke onto cached overview in O(1) and guards mismatched versions', () => {
    const pageData = { pageId: 'ov-stamp-p1', strokes: [makeStroke(20, 20, 90, 90)] };
    const meta0 = ensurePageTileMeta(pageData);
    const dpr = 0.48;
    const pxW = Math.round(PAGE_WIDTH * dpr);
    const pxH = Math.round(PAGE_HEIGHT * dpr);
    const bmp0 = makeBitmap(pxW, pxH);
    const hl0 = makeBitmap(pxW, pxH);

    installCachedPageOverview(pageData, {
      dpr,
      inkDark: false,
      pageRev: meta0.pageRev,
      overviewVersion: meta0.overviewVersion,
      inkBitmap: bmp0,
      hlBitmap: hl0,
      hlLayerAlpha: 0.35
    }, 'balanced');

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
            getTransform() { return { a: dpr, b: 0 }; }
          };
        }
      };
      createdSurfaces.push(s);
      return s;
    };

    const s2 = makeStroke(140, 140, 220, 220, 'pen');
    pageData.strokes.push(s2);
    // Simulate ink.js syncing strokesLen or invalidating tiles before stamp: pass expectedOverviewVersion explicitly
    const prevOv = meta0.overviewVersion;
    invalidatePageTiles(pageData, { minX: 130, minY: 130, maxX: 230, maxY: 230 });
    const stamped = stampStrokeOntoCachedPageOverview(pageData, s2, {
      inkDark: false,
      perfTier: 'balanced',
      expectedOverviewVersion: prevOv,
      createSurface: makeMockSurface
    });
    assert.equal(stamped, true);
    assert.equal(bmp0.closed, true, 'previous overview inkBitmap must be released on stamp');
    assert.equal(hl0.closed, false, 'hlBitmap must be preserved across ink stamp');
    assert.equal(createdSurfaces.length, 1);
    assert.ok(createdSurfaces[0].drawOps.some((o) => Array.isArray(o) && o[0] === 'drawImage' && o[1] === bmp0));
    assert.ok(createdSurfaces[0].drawOps.includes('fill'));

    // Exact match is now up to date at new overviewVersion
    const fresh = getCachedPageOverview(pageData, false, { allowStale: false });
    assert.ok(fresh && fresh.inkBitmap === createdSurfaces[0]);

    // Highlighter strokes must skip O(1) overview stamping and return false
    const hlStroke = makeStroke(40, 40, 100, 100, 'highlighter');
    assert.equal(stampStrokeOntoCachedPageOverview(pageData, hlStroke, { inkDark: false }), false);
  });

  it('evicts oldest overview entries on LRU overflow and blits highlighters + ink cleanly', () => {
    const { maxEntries } = getPageOverviewBudget('low', true);
    const bitmaps = [];
    for (let i = 0; i <= maxEntries; i++) {
      const p = { pageId: `ov-lru-${i}`, strokes: [makeStroke(10, 10, 30, 30)] };
      const m = ensurePageTileMeta(p);
      const b = makeBitmap(120, 170);
      bitmaps.push(b);
      installCachedPageOverview(p, {
        dpr: 0.36,
        inkDark: false,
        pageRev: m.pageRev,
        overviewVersion: m.overviewVersion,
        inkBitmap: b
      }, 'low', true);
    }
    assert.equal(getPageOverviewCacheStats().entries, maxEntries);
    assert.equal(bitmaps[0].closed, true);
    assert.equal(bitmaps[bitmaps.length - 1].closed, false);

    const ops = [];
    const stack = [];
    const mockCtx = {
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      save() { stack.push({ comp: this.globalCompositeOperation, alpha: this.globalAlpha }); },
      restore() {
        const prev = stack.pop();
        if (prev) {
          this.globalCompositeOperation = prev.comp;
          this.globalAlpha = prev.alpha;
        }
      },
      drawImage(img, x, y, w, h) {
        ops.push({ img, w, h, comp: this.globalCompositeOperation, alpha: this.globalAlpha });
      }
    };
    const hl = makeBitmap(120, 170);
    const ink = makeBitmap(120, 170);
    blitCachedPageOverviewOntoContext(mockCtx, { empty: false, hlBitmap: hl, hlLayerAlpha: 0.35, inkBitmap: ink }, true);
    assert.equal(ops.length, 2);
    assert.equal(ops[0].comp, 'screen');
    assert.equal(ops[0].w, PAGE_WIDTH);
    assert.equal(ops[1].comp, 'source-over');
  });

  it('mutates an existing mutable overview canvas in-place without reallocating or copying the full page', () => {
    const pageData = { pageId: 'ov-inplace-p1', strokes: [makeStroke(15, 15, 60, 60, 'pencil')] };
    const meta0 = ensurePageTileMeta(pageData);
    const dpr = 0.42;
    const pxW = Math.round(PAGE_WIDTH * dpr);
    const pxH = Math.round(PAGE_HEIGHT * dpr);
    const drawOps = [];
    let closed = false;
    const mutableCanvas = {
      width: pxW,
      height: pxH,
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
          clearRect() { drawOps.push('clearRect'); },
          beginPath() {},
          moveTo() {},
          lineTo() {},
          arc() {},
          rect() {},
          closePath() {},
          fill() { drawOps.push('fill'); },
          stroke() { drawOps.push('stroke'); },
          drawImage() { drawOps.push('drawImage'); },
          getTransform() { return { a: dpr, b: 0 }; }
        };
      }
    };

    installCachedPageOverview(pageData, {
      dpr,
      inkDark: false,
      pageRev: meta0.pageRev,
      overviewVersion: meta0.overviewVersion,
      inkBitmap: mutableCanvas
    }, 'low');

    const pencil2 = makeStroke(80, 80, 150, 150, 'pencil');
    pageData.strokes.push(pencil2);
    const prevOv = meta0.overviewVersion;
    invalidatePageTiles(pageData, { minX: 70, minY: 70, maxX: 160, maxY: 160 });

    const ok = stampStrokeOntoCachedPageOverview(pageData, pencil2, {
      inkDark: false,
      perfTier: 'low',
      expectedOverviewVersion: prevOv
    });
    assert.equal(ok, true);
    assert.equal(closed, false, 'in-place mutable overview canvas must remain open and reused');
    assert.equal(drawOps.includes('clearRect'), false, 'in-place stamp must not clear full overview canvas');
    assert.equal(drawOps.includes('drawImage'), false, 'in-place stamp must not re-blit full previous overview');
    assert.ok(drawOps.includes('fill') || drawOps.includes('stroke'));

    const hit = getCachedPageOverview(pageData, false, { allowStale: false });
    assert.ok(hit && hit.inkBitmap === mutableCanvas);
  });

  it('evicts mismatched inkDark overview immediately and trims overview cache to active page', () => {
    const p1 = { pageId: 'ov-trim-1', strokes: [makeStroke(10, 10, 40, 40)] };
    const p2 = { pageId: 'ov-trim-2', strokes: [makeStroke(10, 10, 40, 40)] };
    const m1 = ensurePageTileMeta(p1);
    const m2 = ensurePageTileMeta(p2);
    const b1 = makeBitmap(300, 420);
    const b2 = makeBitmap(300, 420);

    installCachedPageOverview(p1, { dpr: 0.42, inkDark: false, pageRev: m1.pageRev, overviewVersion: m1.overviewVersion, inkBitmap: b1 }, 'low');
    installCachedPageOverview(p2, { dpr: 0.42, inkDark: false, pageRev: m2.pageRev, overviewVersion: m2.overviewVersion, inkBitmap: b2 }, 'low');

    assert.equal(trimPageOverviewCacheToPage(p1), 1);
    assert.equal(b1.closed, false);
    assert.equal(b2.closed, true);
    assert.equal(getPageOverviewCacheStats().entries, 1);

    // Flipped inkDark must evict and close b1 immediately
    assert.equal(getCachedPageOverview(p1, true), null);
    assert.equal(b1.closed, true);
    assert.equal(getPageOverviewCacheStats().entries, 0);
    assert.equal(getPageOverviewCacheStats().totalPixels, 0);
  });
});
