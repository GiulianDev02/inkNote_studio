import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { state } from '../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from './canvas-helpers.js';
import {
  getTileRevisionTokens,
  installCachedTile,
  getCachedTile,
  clearTileCache
} from '../ink-engine/tile-cache.js';
import { getTileBounds } from '../ink-engine/tile-math.js';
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
