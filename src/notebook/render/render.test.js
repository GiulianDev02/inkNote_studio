import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { state } from '../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from './canvas-helpers.js';
import {
  getTileRevisionTokens,
  installCachedTile,
  clearTileCache
} from '../ink-engine/tile-cache.js';
import {
  redrawPageCanvas,
  redrawPageRegion,
  redrawSingleStrokeDirtyRect,
  paintHdRegionProgressivePreview,
  blitInstalledTilesOntoPage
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

describe('tile-cache & skipCacheBuild', () => {
  it('reuses cached tiles and falls back to transient vector rendering without legacy _cacheCanvas when skipCacheBuild=true', () => {
    const prevShowRuled = state.paperType;
    clearTileCache();
    try {
      const uncachedStroke = { tool: 'pen', size: 3, color: '#000000', opacity: 1, smoothing: 0, points: makePoints(16, 300, 80) };

      // Install a cached tile (0,0) covering cachedStroke, while uncachedStroke sits in uncached tile (1,0)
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

  it('reuses cached HD tiles in redrawPageRegion and respects skipCacheBuild/skipHdCacheBuild', () => {
    clearTileCache();
    try {
      const hdStroke = { tool: 'pen', size: 3, color: '#000000', opacity: 1, smoothing: 0, points: makePoints(10, 120, 140) };
      const uncachedHdStroke = { tool: 'pen', size: 3, color: '#000000', opacity: 1, smoothing: 0, points: makePoints(10, 300, 180) };
      const hdCtx = createMockMainCtx();
      const region = { x: 100, y: 100, w: 300, h: 200, dpr: 4, pxW: 1200, pxH: 800 };
      const pageData = {
        pageId: 'render-test-hd-page',
        canvas: { width: PAGE_WIDTH, height: PAGE_HEIGHT },
        ctx: createMockMainCtx(),
        dpr: 1,
        _hdCtx: hdCtx,
        _hdRegion: region,
        strokes: [hdStroke, uncachedHdStroke],
        textBoxes: []
      };

      const { pageRev, tileRev } = getTileRevisionTokens(pageData, 0, 0);
      const fakeHdTileBitmap = { width: 1024, height: 1024, close() {} };
      installCachedTile(pageData, {
        tx: 0,
        ty: 0,
        x: 0,
        y: 0,
        w: 256,
        h: 256,
        dpr: 4,
        inkDark: false,
        pageRev,
        tileRev,
        inkBitmap: fakeHdTileBitmap
      });

      redrawPageRegion(hdCtx, pageData, region, 4, false, { skipCacheBuild: true });
      assert.ok(hdCtx.ops.includes('drawImage'), 'HD region blits already-cached HD tile bitmap');
      assert.ok(hdCtx.ops.includes('fill') || hdCtx.ops.includes('stroke'), 'uncached HD tile draws transiently');
      assert.equal(uncachedHdStroke._cacheCanvas ?? null, null, 'skipCacheBuild skips per-stroke bitmap build in HD region');

      hdCtx.ops.length = 0;
      redrawPageCanvas(pageData, false, { skipBackground: true, skipTextBoxes: true, skipCacheBuild: true, skipHdCacheBuild: true });
      assert.ok(hdCtx.ops.includes('drawImage'));
      assert.equal(uncachedHdStroke._cacheCanvas ?? null, null);

      // A 1.0x fallback tile must NOT be blitted into a 4x HD region even when skipCacheBuild=true
      clearTileCache();
      const lod1PageData = {
        pageId: 'render-test-hd-fallback-guard',
        canvas: { width: PAGE_WIDTH, height: PAGE_HEIGHT },
        ctx: createMockMainCtx(),
        dpr: 1,
        _hdCtx: createMockMainCtx(),
        _hdRegion: region,
        strokes: [hdStroke],
        textBoxes: []
      };
      const tokens = getTileRevisionTokens(lod1PageData, 0, 0);
      installCachedTile(lod1PageData, {
        tx: 0,
        ty: 0,
        x: 0,
        y: 0,
        w: 256,
        h: 256,
        dpr: 1,
        inkDark: false,
        pageRev: tokens.pageRev,
        tileRev: tokens.tileRev,
        inkBitmap: { width: 256, height: 256, close() {} }
      });
      redrawPageRegion(lod1PageData._hdCtx, lod1PageData, region, 4, false, { skipCacheBuild: true });
      assert.equal(lod1PageData._hdCtx.ops.includes('drawImage'), false, 'low-res 1x fallback tile must not upscale into 4x HD canvas');
      assert.ok(lod1PageData._hdCtx.ops.includes('fill'), 'must render crisp vectors into HD canvas instead');
    } finally {
      clearTileCache();
    }
  });

  it('redraws an isolated stroke dirtyRect on main and HD canvases via redrawSingleStrokeDirtyRect', () => {
    clearTileCache();
    const stroke = { tool: 'pen', size: 3, color: '#000000', opacity: 1, smoothing: 0, points: makePoints(12, 120, 120) };
    const mainCtx = createMockMainCtx();
    const hdCtx = createMockMainCtx();
    const prevPattern = state.bgPattern;
    state.bgPattern = 'blank';
    try {
      const pageData = {
        pageId: 'render-test-dirty-rect',
        canvas: { width: PAGE_WIDTH, height: PAGE_HEIGHT },
        ctx: mainCtx,
        dpr: 1,
        _hdCtx: hdCtx,
        _hdRegion: { x: 100, y: 100, w: 200, h: 200, dpr: 3, pxW: 600, pxH: 600 },
        strokes: [stroke],
        textBoxes: []
      };
      const ok = redrawSingleStrokeDirtyRect(pageData, stroke, { minX: 100, maxX: 220, minY: 100, maxY: 160 }, false);
      assert.equal(ok, true);
      assert.ok(mainCtx.ops.includes('clearRect'));
      assert.ok(mainCtx.ops.includes('fill') || mainCtx.ops.includes('stroke'));
      assert.ok(hdCtx.ops.includes('clearRect'));
      assert.ok(hdCtx.ops.includes('fill') || hdCtx.ops.includes('stroke'));
    } finally {
      clearTileCache();
      state.bgPattern = prevPattern;
    }
  });

  it('draws a spanning uncached stroke once across multiple tiles and renders progressive HD preview + surgical tile blit cleanly', () => {
    clearTileCache();
    const prevPattern = state.bgPattern;
    state.bgPattern = 'blank';
    try {
      // Single stroke spanning tile (0,0) and tile (1,0) across x=256
      const spanningStroke = {
        tool: 'pen',
        size: 4,
        color: '#000000',
        opacity: 1,
        smoothing: 0,
        points: makePoints(18, 210, 80)
      };
      const mainCtx = createMockMainCtx();
      const pageData = {
        pageId: 'render-test-multi-tile-once',
        canvas: { width: PAGE_WIDTH, height: PAGE_HEIGHT },
        ctx: mainCtx,
        dpr: 1,
        strokes: [spanningStroke],
        textBoxes: []
      };

      redrawPageCanvas(pageData, false, {
        skipBackground: true,
        skipTextBoxes: true,
        skipCacheBuild: true
      });
      const fillCount = mainCtx.ops.filter((op) => op === 'fill').length;
      assert.equal(fillCount, 1, 'spanning uncached stroke must be rendered once across uncovered tile union, not once per tile');

      // Progressive preview blits cached lower-res lod1 tile without re-tessellating vectors
      const tokens = getTileRevisionTokens(pageData, 0, 0);
      const lod1Bmp = { width: 256, height: 256, close() {} };
      installCachedTile(pageData, {
        tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256,
        dpr: 1, inkDark: false,
        pageRev: tokens.pageRev, tileRev: tokens.tileRev,
        inkBitmap: lod1Bmp
      });

      const hdCtx = createMockMainCtx();
      const hdRegion = { x: 0, y: 0, w: 320, h: 200, dpr: 3, pxW: 960, pxH: 600 };
      pageData._hdCtx = hdCtx;
      pageData._hdRegion = hdRegion;
      paintHdRegionProgressivePreview(hdCtx, pageData, hdRegion, false);

      assert.equal(hdCtx.ops.includes('drawImage'), true, 'progressive preview must composite cached tile or base canvas');
      assert.equal(hdCtx.ops.includes('fill'), false, 'progressive preview must not execute vector fill on main thread');

      // Surgical blit updates only the newly installed HD tile
      const clipRects = [];
      const hdSurgicalCtx = {
        ...createMockMainCtx(),
        rect(x, y, w, h) { clipRects.push({ x, y, w, h }); }
      };
      pageData._hdCtx = hdSurgicalCtx;
      const sharpHdBmp = { width: 768, height: 768, close() {} };
      const installed = installCachedTile(pageData, {
        tx: 0, ty: 0, x: 0, y: 0, w: 256, h: 256,
        dpr: 3, inkDark: false,
        pageRev: tokens.pageRev, tileRev: tokens.tileRev,
        inkBitmap: sharpHdBmp
      });
      blitInstalledTilesOntoPage(pageData, [installed], false);
      assert.equal(hdSurgicalCtx.ops.includes('drawImage'), true);
      assert.equal(clipRects.length, 1, 'surgical blit must clip once per installed tile');
      assert.deepEqual(clipRects[0], { x: 0, y: 0, w: 768, h: 600 });
    } finally {
      clearTileCache();
      state.bgPattern = prevPattern;
    }
  });

  it('covers full cleared pixel box with bleed margin on fractional HD DPR to prevent faint tile-border seams', () => {
    const prevPattern = state.bgPattern;
    clearTileCache();
    try {
      state.bgPattern = 'blank';
      const fillRects = [];
      const clearRects = [];
      const hdRegion = { x: 12.3, y: 18.7, w: 600, h: 600, dpr: 2.73, pxW: 1638, pxH: 1638 };
      const hdCtx = {
        ...createMockMainCtx(),
        clearRect(x, y, w, h) { clearRects.push({ x, y, w, h }); },
        fillRect(x, y, w, h) { fillRects.push({ x, y, w, h }); }
      };

      const pageData = {
        pageId: 'render-test-fractional-seam',
        canvas: { width: PAGE_WIDTH, height: PAGE_HEIGHT },
        ctx: createMockMainCtx(),
        dpr: 1,
        _hdCtx: hdCtx,
        _hdRegion: hdRegion,
        strokes: [{ tool: 'pen', size: 3, color: '#000', opacity: 1, points: makePoints(10, 260, 260) }],
        textBoxes: []
      };

      const tokens = getTileRevisionTokens(pageData, 1, 1);
      const installed = installCachedTile(pageData, {
        tx: 1, ty: 1, x: 256, y: 256, w: 256, h: 256,
        dpr: 2.73, inkDark: false,
        pageRev: tokens.pageRev, tileRev: tokens.tileRev,
        inkBitmap: { width: 700, height: 700, close() {} }
      });

      blitInstalledTilesOntoPage(pageData, [installed], false);
      assert.equal(clearRects.length, 1);
      assert.equal(fillRects.length, 1);

      // Physical pixel start of clearRect in page coordinates is strictly < 256
      const clearedPageMinX = clearRects[0].x / hdRegion.dpr + hdRegion.x;
      const clearedPageMinY = clearRects[0].y / hdRegion.dpr + hdRegion.y;
      const clearedPageMaxX = (clearRects[0].x + clearRects[0].w) / hdRegion.dpr + hdRegion.x;
      const clearedPageMaxY = (clearRects[0].y + clearRects[0].h) / hdRegion.dpr + hdRegion.y;

      assert.ok(fillRects[0].x <= clearedPageMinX, `fillRect x=${fillRects[0].x} must cover cleared minX=${clearedPageMinX}`);
      assert.ok(fillRects[0].y <= clearedPageMinY, `fillRect y=${fillRects[0].y} must cover cleared minY=${clearedPageMinY}`);
      assert.ok(fillRects[0].x + fillRects[0].w >= clearedPageMaxX, 'fillRect right edge must cover cleared maxX');
      assert.ok(fillRects[0].y + fillRects[0].h >= clearedPageMaxY, 'fillRect bottom edge must cover cleared maxY');

      // dirtyRect on redrawPageRegion also covers the cleared pixel box completely
      clearRects.length = 0;
      fillRects.length = 0;
      redrawPageRegion(hdCtx, pageData, hdRegion, hdRegion.dpr, false, {
        skipCacheBuild: true,
        dirtyRect: { minX: 100.4, minY: 120.7, maxX: 250.3, maxY: 280.8 }
      });
      assert.equal(clearRects.length, 1);
      assert.ok(fillRects[0].x <= clearRects[0].x / hdRegion.dpr + hdRegion.x);
      assert.ok(fillRects[0].y <= clearRects[0].y / hdRegion.dpr + hdRegion.y);

      // Progressive preview uses exact un-rounded source dimensions for uncached base-canvas fallback
      const drawCalls = [];
      const progCtx = {
        ...createMockMainCtx(),
        drawImage(...args) { drawCalls.push(args); }
      };
      const progPage = {
        pageId: 'render-test-prog-bounds',
        canvas: { width: Math.round(PAGE_WIDTH * 1.5), height: Math.round(PAGE_HEIGHT * 1.5) },
        dpr: 1.5,
        strokes: [{ tool: 'pen', size: 3, color: '#000', opacity: 1, points: makePoints(6, 50, 1030) }],
        textBoxes: []
      };
      // Bottom row tile (0, 4): y=1024, h=99 -> 99 * 1.5 = 148.5 (previously ceiled to 149)
      paintHdRegionProgressivePreview(progCtx, progPage, { x: 0, y: 1030, w: 200, h: 93, dpr: 2.5, pxW: 500, pxH: 233 }, false);
      assert.equal(drawCalls.length, 1);
      const [, sx, sy, sw, sh, dx, dy, dw, dh] = drawCalls[0];
      assert.equal(sx, 0);
      assert.equal(sy, 1024 * 1.5);
      assert.equal(sw, 256 * 1.5);
      assert.equal(sh, 99 * 1.5);
      assert.equal(dx, 0);
      assert.equal(dy, 1024);
      assert.equal(dw, 256);
      assert.equal(dh, 99);
    } finally {
      clearTileCache();
      state.bgPattern = prevPattern;
    }
  });
});

