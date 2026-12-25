import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { state } from '../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from './canvas-helpers.js';
import {
  setTestViewportLiveSurface,
  registerLiveSurfaceRedrawCallback,
  unregisterLiveSurfaceRedrawCallback,
  redrawActiveLiveOverlays,
  applyLiveOverlayStrokeStyles,
  resetLiveOverlayStrokeStyles,
  beginViewportLivePageTransform,
  endViewportLivePageTransform,
  markOverlayDirty,
  shouldRebaseAfterInitialDot,
  computeOverlayStrokeDirtyPad,
  trackOverlayDirtyPoints,
  clearOverlayBBox,
  clearActiveOverlayDirtyRect,
  clearCommittedStrokeOverlay,
  clearOverlay,
  acquireViewportLiveContext,
  prewarmViewportLiveCanvas,
  disposeViewportLiveCanvas,
  scheduleDeferredCommittedStrokeOverlayClear,
  flushDeferredCommittedStrokeOverlayClear
} from './canvas-overlay.js';

function createMockLiveSurface({
  vpRect = { left: 100, top: 50, right: 1100, bottom: 850, width: 1000, height: 800 },
  backingDpr = 1.5
} = {}) {
  const clearCalls = [];
  const transforms = [];
  const clips = [];
  const ctx = {
    clearCalls,
    transforms,
    clips,
    saveCount: 0,
    restoreCount: 0,
    save() { this.saveCount++; },
    restore() { this.restoreCount++; },
    setTransform(...args) { transforms.push(args); },
    beginPath() {},
    rect(...args) { clips.push(args); },
    clip() {},
    clearRect(x, y, w, h) {
      clearCalls.push({ x, y, w, h });
    }
  };
  const canvas = {
    width: Math.round(vpRect.width * backingDpr),
    height: Math.round(vpRect.height * backingDpr),
    style: { opacity: '', mixBlendMode: '' }
  };
  return {
    vpEl: {},
    canvas,
    ctx,
    vpRect,
    backingDpr,
    cssW: vpRect.width,
    cssH: vpRect.height
  };
}

describe('canvas-overlay unified #viewportLiveCanvas & dirty bbox clearing', () => {
  afterEach(() => {
    setTestViewportLiveSurface(null);
    unregisterLiveSurfaceRedrawCallback('test-cb');
    state.isDrawing = false;
    state.currentStroke = null;
  });

  it('skips frame-2 overlay rebase for solid marker/pen and highlighter, keeps it for pencil and dashed lines', () => {
    assert.equal(shouldRebaseAfterInitialDot({ tool: 'marker', style: 'solid' }), false);
    assert.equal(shouldRebaseAfterInitialDot({ tool: 'pen', style: 'solid' }), false);
    assert.equal(shouldRebaseAfterInitialDot({ tool: 'marker' }), false);
    assert.equal(shouldRebaseAfterInitialDot({ tool: 'highlighter', style: 'solid' }), false);
    assert.equal(shouldRebaseAfterInitialDot({ tool: 'highlighter', style: 'dashed' }), false);

    assert.equal(shouldRebaseAfterInitialDot({ tool: 'pencil', style: 'solid' }), true);
    assert.equal(shouldRebaseAfterInitialDot({ tool: 'marker', style: 'dashed' }), true);
    assert.equal(shouldRebaseAfterInitialDot({ tool: 'pen', style: 'dotted' }), true);
  });

  it('tracks dirty bounding boxes non-enumerably and incrementally without mutating stroke keys', () => {
    const stroke = {
      tool: 'marker',
      size: 4,
      inkParams: { heavyMul: 3.4 },
      points: [{ x: 120, y: 180, pressure: 0.5 }]
    };

    const bbox1 = trackOverlayDirtyPoints(stroke, stroke.points, { fromIdx: 0 });
    const pad = computeOverlayStrokeDirtyPad(stroke);
    assert.ok(pad >= 28);
    assert.deepEqual(bbox1, {
      minX: 120 - pad,
      maxX: 120 + pad,
      minY: 180 - pad,
      maxY: 180 + pad
    });
    assert.equal(Object.keys(stroke).includes('_overlayDirtyBBox'), false);

    stroke.points.push({ x: 240, y: 210, pressure: 0.7 });
    const bbox2 = trackOverlayDirtyPoints(stroke, stroke.points, { fromIdx: 0 });
    assert.equal(bbox2.minX, 120 - pad);
    assert.equal(bbox2.maxX, 240 + pad);
    assert.equal(bbox2.minY, 180 - pad);
    assert.equal(bbox2.maxY, 210 + pad);
  });

  it('maps page logical coordinates to viewport live surface transform and clips to A4 page', () => {
    const surface = createMockLiveSurface({
      vpRect: { left: 100, top: 50, right: 1100, bottom: 850, width: 1000, height: 800 },
      backingDpr: 2
    });
    setTestViewportLiveSurface(surface);

    const pageData = {
      _testPageRect: {
        left: 200,
        top: 90,
        width: PAGE_WIDTH * 1.5,
        height: PAGE_HEIGHT * 1.5
      }
    };

    const tx = beginViewportLivePageTransform(pageData);
    assert.ok(tx);
    assert.equal(tx.backingDpr, 2);
    assert.equal(tx.effectiveDpr, 3);
    assert.deepEqual(surface.ctx.transforms[0], [3, 0, 0, 3, 200, 80]);
    assert.deepEqual(surface.ctx.clips[0], [0, 0, PAGE_WIDTH, PAGE_HEIGHT]);
    endViewportLivePageTransform(tx);
    assert.equal(surface.ctx.saveCount, 1);
    assert.equal(surface.ctx.restoreCount, 1);

    // clipPixelRect strictly inside page bounds skips the redundant A4 page clip
    surface.ctx.clips.length = 0;
    const txInner = beginViewportLivePageTransform(pageData, {
      clipPixelRect: { x: 240, y: 120, w: 300, h: 200 }
    });
    assert.equal(surface.ctx.clips.length, 1);
    assert.deepEqual(surface.ctx.clips[0], [240, 120, 300, 200]);
    endViewportLivePageTransform(txInner);

    // clipPixelRect extending past page bounds retains the A4 page clip
    surface.ctx.clips.length = 0;
    const txEdge = beginViewportLivePageTransform(pageData, {
      clipPixelRect: { x: 100, y: 120, w: 300, h: 200 }
    });
    assert.equal(surface.ctx.clips.length, 2);
    assert.deepEqual(surface.ctx.clips[1], [0, 0, PAGE_WIDTH, PAGE_HEIGHT]);
    endViewportLivePageTransform(txEdge);
  });

  it('clears only the clamped dirty rect on #viewportLiveCanvas and preserves CSS styles during rebase', () => {
    const surface = createMockLiveSurface({
      vpRect: { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 },
      backingDpr: 2
    });
    surface.canvas.style.opacity = '0.5';
    surface.canvas.style.mixBlendMode = 'multiply';
    setTestViewportLiveSurface(surface);

    const pageData = {
      _testPageRect: {
        left: 100,
        top: 50,
        width: PAGE_WIDTH,
        height: PAGE_HEIGHT
      }
    };
    const stroke = {
      tool: 'pencil',
      size: 4,
      points: [{ x: 100, y: 120, pressure: 0.5 }]
    };
    trackOverlayDirtyPoints(stroke, stroke.points);

    clearActiveOverlayDirtyRect(pageData, stroke, { resetStyles: false });

    assert.equal(surface.ctx.clearCalls.length, 1);
    const c = surface.ctx.clearCalls[0];
    assert.ok(c.w < surface.canvas.width && c.h < surface.canvas.height);
    assert.equal(surface.canvas.style.opacity, '0.5');
    assert.equal(surface.canvas.style.mixBlendMode, 'multiply');
    assert.equal(stroke._overlayDirtyBBox, null);

    // Clamp against viewport canvas edges and reset CSS styles when requested
    surface.ctx.clearCalls.length = 0;
    clearOverlayBBox(pageData, { minX: -200, maxX: 50, minY: 700, maxY: 900 }, { resetStyles: true });
    assert.deepEqual(surface.ctx.clearCalls[0], {
      x: 0,
      y: 1498,
      w: 302,
      h: 102
    });
    assert.equal(surface.canvas.style.opacity, '');
    assert.equal(surface.canvas.style.mixBlendMode, '');
  });

  it('clears dirty bbox, resets styles, and resets _overlayDirty on clearCommittedStrokeOverlay & clearOverlay', () => {
    const surface = createMockLiveSurface({
      vpRect: { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 },
      backingDpr: 2
    });
    setTestViewportLiveSurface(surface);

    const pageData = {
      _testPageRect: {
        left: 50,
        top: 20,
        width: PAGE_WIDTH,
        height: PAGE_HEIGHT
      }
    };
    const stroke = {
      tool: 'marker',
      size: 3,
      points: [
        { x: 200, y: 200, pressure: 0.5 },
        { x: 260, y: 220, pressure: 0.6 }
      ]
    };

    applyLiveOverlayStrokeStyles({ opacity: 0.4, blendMode: 'multiply' });
    assert.equal(surface.canvas.style.opacity, '0.4');
    assert.equal(surface.canvas.style.mixBlendMode, 'multiply');

    markOverlayDirty(pageData);
    assert.equal(pageData._overlayDirty, true);
    trackOverlayDirtyPoints(stroke, stroke.points);

    clearCommittedStrokeOverlay(pageData, stroke);

    assert.equal(surface.ctx.clearCalls.length, 1);
    const call = surface.ctx.clearCalls[0];
    assert.ok(call.w < 400 && call.h < 300, `expected tight dirty clear, got ${call.w}x${call.h}`);
    assert.equal(surface.canvas.style.opacity, '');
    assert.equal(surface.canvas.style.mixBlendMode, '');
    assert.equal(stroke._overlayDirtyBBox, null);
    assert.equal(pageData._overlayDirty, false);

    applyLiveOverlayStrokeStyles({ opacity: 0.7, blendMode: 'screen' });
    resetLiveOverlayStrokeStyles();
    assert.equal(surface.canvas.style.opacity, '');
    assert.equal(surface.canvas.style.mixBlendMode, '');

    markOverlayDirty(pageData);
    clearOverlay(pageData);
    assert.equal(pageData._overlayDirty, false);
  });

  it('invokes live redraw callbacks only when not actively drawing', () => {
    let count = 0;
    registerLiveSurfaceRedrawCallback('test-cb', () => { count++; });

    state.isDrawing = true;
    assert.equal(redrawActiveLiveOverlays(), false);
    assert.equal(count, 0);

    state.isDrawing = false;
    assert.equal(redrawActiveLiveOverlays(), true);
    assert.equal(count, 1);
  });

  it('requests desynchronized 2D context only on non-Safari desktop and falls back cleanly', () => {
    const record = () => {
      const calls = [];
      const canvas = {
        getContext(type, opts) {
          calls.push({ type, opts });
          return { kind: opts?.desynchronized ? 'desync' : 'sync' };
        }
      };
      return { calls, canvas };
    };

    const win = record();
    assert.deepEqual(acquireViewportLiveContext(win.canvas, { family: 'desktop', isSafari: false }), { kind: 'desync' });
    assert.deepEqual(win.calls, [{ type: '2d', opts: { desynchronized: true } }]);

    const winSync = record();
    assert.deepEqual(acquireViewportLiveContext(winSync.canvas, { family: 'desktop', isSafari: false, desynchronized: false }), { kind: 'sync' });
    assert.deepEqual(winSync.calls, [{ type: '2d', opts: undefined }]);

    const safari = record();
    assert.deepEqual(acquireViewportLiveContext(safari.canvas, { family: 'desktop', isSafari: true }), { kind: 'sync' });
    assert.deepEqual(safari.calls, [{ type: '2d', opts: undefined }]);

    const ios = record();
    assert.deepEqual(acquireViewportLiveContext(ios.canvas, { family: 'ios', isSafari: true }), { kind: 'sync' });
    assert.deepEqual(ios.calls, [{ type: '2d', opts: undefined }]);

    const throwing = {
      getContext(type, opts) {
        if (opts?.desynchronized) throw new Error('unsupported');
        return { kind: 'fallback' };
      }
    };
    assert.deepEqual(acquireViewportLiveContext(throwing, { family: 'desktop', isSafari: false }), { kind: 'fallback' });
  });

  it('prewarms #viewportLiveCanvas once outside drawing and resets warm state on dispose', () => {
    const surface = createMockLiveSurface({
      vpRect: { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 },
      backingDpr: 1
    });
    setTestViewportLiveSurface(surface);

    state.isDrawing = true;
    assert.equal(prewarmViewportLiveCanvas(), false);
    assert.equal(surface.ctx.clearCalls.length, 0);

    state.isDrawing = false;
    assert.equal(prewarmViewportLiveCanvas(), true);
    assert.deepEqual(surface.ctx.clearCalls, [{ x: 0, y: 0, w: 1, h: 1 }]);

    assert.equal(prewarmViewportLiveCanvas(), true);
    assert.equal(surface.ctx.clearCalls.length, 1);

    disposeViewportLiveCanvas();
    assert.equal(prewarmViewportLiveCanvas(), true);
    assert.equal(surface.ctx.clearCalls.length, 2);
  });

  it('defers opaque stroke overlay clear to next rAF and flushes synchronously on demand', () => {
    const surface = createMockLiveSurface({
      vpRect: { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 },
      backingDpr: 2
    });
    setTestViewportLiveSurface(surface);

    const origRaf = globalThis.requestAnimationFrame;
    const origCancel = globalThis.cancelAnimationFrame;
    const queued = [];
    const cancelled = [];
    globalThis.requestAnimationFrame = (fn) => {
      queued.push(fn);
      return queued.length;
    };
    globalThis.cancelAnimationFrame = (id) => {
      cancelled.push(id);
    };

    try {
      const pageData = {
        _testPageRect: {
          left: 50,
          top: 20,
          width: PAGE_WIDTH,
          height: PAGE_HEIGHT
        }
      };
      const stroke = {
        tool: 'pen',
        size: 3,
        points: [
          { x: 200, y: 200, pressure: 0.5 },
          { x: 250, y: 220, pressure: 0.6 }
        ]
      };
      trackOverlayDirtyPoints(stroke, stroke.points);
      markOverlayDirty(pageData);

      assert.equal(scheduleDeferredCommittedStrokeOverlayClear(pageData, stroke), true);
      assert.equal(surface.ctx.clearCalls.length, 0);
      assert.equal(queued.length, 1);

      // Flush synchronously (e.g. next stroke touchdown before next rAF)
      assert.equal(flushDeferredCommittedStrokeOverlayClear(), true);
      assert.equal(surface.ctx.clearCalls.length, 1);
      assert.deepEqual(cancelled, [1]);
      assert.equal(pageData._overlayDirty, false);

      // Late rAF callback is safely ignored
      queued[0]();
      assert.equal(surface.ctx.clearCalls.length, 1);

      // Executing via rAF clears on next frame
      const stroke2 = {
        tool: 'pen',
        size: 3,
        points: [{ x: 300, y: 240, pressure: 0.5 }]
      };
      trackOverlayDirtyPoints(stroke2, stroke2.points);
      markOverlayDirty(pageData);
      scheduleDeferredCommittedStrokeOverlayClear(pageData, stroke2);
      queued[1]();
      assert.equal(surface.ctx.clearCalls.length, 2);
      assert.equal(pageData._overlayDirty, false);
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancel;
    }
  });
});
