import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { state } from '../../shared/core/state.js';
import {
  PREDICTION_ALPHA,
  acquirePredictionContext,
  computeDynamicPredictionHorizonMs,
  shouldSkipSubpixelPredictionRedraw,
  resolvePredictionDpr,
  ensurePredictionCanvas,
  releasePredictionCanvasForPage,
  drawPredictions,
  clearPredictions
} from './prediction.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from './canvas-helpers.js';

function createMockPredPage() {
  const ops = [];
  const ctx = {
    lineCap: 'butt',
    lineJoin: 'miter',
    lineWidth: 1,
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    strokeStyle: '#000',
    save() { ops.push({ op: 'save' }); },
    restore() { ops.push({ op: 'restore' }); },
    setTransform(...args) { ops.push({ op: 'setTransform', args }); },
    clearRect(x, y, w, h) { ops.push({ op: 'clearRect', x, y, w, h }); },
    beginPath() { ops.push({ op: 'beginPath', width: this.lineWidth }); },
    moveTo(x, y) { ops.push({ op: 'moveTo', x, y }); },
    lineTo(x, y) { ops.push({ op: 'lineTo', x, y }); },
    quadraticCurveTo(cx, cy, x, y) { ops.push({ op: 'quad', cx, cy, x, y }); },
    stroke() { ops.push({ op: 'stroke', width: this.lineWidth }); }
  };
  const canvas = {
    width: PAGE_WIDTH,
    height: PAGE_HEIGHT,
    getContext() { return ctx; }
  };
  return {
    ops,
    ctx,
    pageData: {
      wrapper: { appendChild() {} },
      canvas: { getBoundingClientRect: () => ({ left: 0, top: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT }) },
      _predCanvas: canvas,
      _predCtx: ctx,
      _predDpr: 1
    }
  };
}

describe('prediction context & polyline bridging', () => {
  it('requests desynchronized 2D context for low-latency presentation with safe fallback', () => {
    assert.ok(PREDICTION_ALPHA >= 0.75 && PREDICTION_ALPHA <= 0.9);

    const calls = [];
    const desyncCanvas = {
      getContext(type, opts) {
        calls.push({ type, opts });
        return { kind: 'desync-ctx' };
      }
    };
    const ctx = acquirePredictionContext(desyncCanvas);
    assert.deepEqual(ctx, { kind: 'desync-ctx' });
    assert.deepEqual(calls, [{ type: '2d', opts: { desynchronized: true } }]);

    const fallbackCalls = [];
    const fallbackCanvas = {
      getContext(type, opts) {
        fallbackCalls.push({ type, opts });
        if (opts && opts.desynchronized) throw new Error('unsupported');
        return { kind: 'fallback-ctx' };
      }
    };
    const fallbackCtx = acquirePredictionContext(fallbackCanvas);
    assert.deepEqual(fallbackCtx, { kind: 'fallback-ctx' });
    assert.equal(fallbackCalls.length, 2);
  });

  it('bridges last flushed point, pending coalesced points, and predicted client events onto canvas', () => {
    const prevStroke = state.currentStroke;
    try {
      const { ops, pageData } = createMockPredPage();
      const rect = { left: 100, top: 50, width: PAGE_WIDTH * 2, height: PAGE_HEIGHT * 2 };
      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.30,
        points: [{ x: 100, y: 120, pressure: 0.5, timeStamp: 1000 }]
      };
      const bridgePoints = [{ x: 108, y: 124 }, { x: 115, y: 130 }];
      // Rect is 2x screen size, so client delta maps to page (125, 138) and (134, 144)
      const predictedEvents = [
        { clientX: 100 + 125 * 2, clientY: 50 + 138 * 2 },
        { clientX: 100 + 134 * 2, clientY: 50 + 144 * 2 }
      ];

      drawPredictions(pageData, predictedEvents, rect, bridgePoints, { scale: 1 });
      const moveOps = ops.filter((o) => o.op === 'moveTo');
      const quadOps = ops.filter((o) => o.op === 'quad');
      assert.equal(moveOps[0].x, 100);
      assert.equal(moveOps[0].y, 120);
      assert.equal(quadOps[quadOps.length - 1].x, 134);
      assert.equal(quadOps[quadOps.length - 1].y, 144);
      assert.ok(pageData._lastPredBBox);

      ops.length = 0;
      clearPredictions(pageData);
      drawPredictions(pageData, [], rect, [], { scale: 1 });
      assert.equal(ops.filter((o) => o.op === 'stroke').length, 0);
    } finally {
      state.currentStroke = prevStroke;
    }
  });

  it('synthesizes clamped kinematic lookahead only when moving consistently without reversal', () => {
    const prevStroke = state.currentStroke;
    try {
      const { ops, pageData } = createMockPredPage();
      const rect = { left: 0, top: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT };

      // 1. Consistent forward motion -> draws lookahead beyond tip (117, 104), clamped <= 28px
      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.30,
        points: [
          { x: 100, y: 100, pressure: 0.5, timeStamp: 1000 },
          { x: 108, y: 102, pressure: 0.5, timeStamp: 1008 },
          { x: 117, y: 104, pressure: 0.5, timeStamp: 1016 }
        ]
      };
      drawPredictions(pageData, [], rect, [], { scale: 1 });
      const forwardQuads = ops.filter((o) => o.op === 'quad');
      assert.ok(forwardQuads.length >= 2);
      const tip = forwardQuads[forwardQuads.length - 1];
      assert.ok(tip.x > 117 && Math.hypot(tip.x - 117, tip.y - 104) <= 28.01);

      // 2. Stationary micro-jitter (< 1.2px) must not emit fake lookahead
      clearPredictions(pageData);
      ops.length = 0;
      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.30,
        points: [
          { x: 100, y: 100, pressure: 0.5, timeStamp: 1000 },
          { x: 100.3, y: 100.2, pressure: 0.5, timeStamp: 1008 }
        ]
      };
      drawPredictions(pageData, [], rect, [], { scale: 1 });
      assert.equal(ops.filter((o) => o.op === 'stroke').length, 0);

      // 3. Sharp reversal must suppress overshoot
      clearPredictions(pageData);
      ops.length = 0;
      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.30,
        points: [
          { x: 100, y: 100, pressure: 0.5, timeStamp: 1000 },
          { x: 120, y: 100, pressure: 0.5, timeStamp: 1008 },
          { x: 110, y: 100, pressure: 0.5, timeStamp: 1016 }
        ]
      };
      drawPredictions(pageData, [], rect, [], { scale: 1 });
      assert.equal(ops.filter((o) => o.op === 'stroke').length, 0);
    } finally {
      state.currentStroke = prevStroke;
    }
  });

  it('adapts kinematic prediction horizon dynamically to display refresh interval and stabilizer tier', () => {
    const h60 = computeDynamicPredictionHorizonMs({ frameMedianDtMs: 16.67, stabilization: 0.30 });
    const h120 = computeDynamicPredictionHorizonMs({ frameMedianDtMs: 8.33, stabilization: 0.30 });
    const h240 = computeDynamicPredictionHorizonMs({ frameMedianDtMs: 4.17, stabilization: 0.30 });
    const h60Calligraphic = computeDynamicPredictionHorizonMs({ frameMedianDtMs: 16.67, stabilization: 0.95 });

    assert.ok(h60 > 13 && h60 < 16, `expected ~14.7ms at 60Hz, got ${h60}`);
    assert.ok(h120 > 6.8 && h120 < 9.0, `expected ~7.3ms at 120Hz, got ${h120}`);
    assert.ok(h240 >= 6.5 && h240 <= h120, '240Hz stays bounded without overshoot');
    assert.ok(h60Calligraphic > h60 + 2.5, 'high calligraphic stabilizer compensates slightly with extended lookahead');
  });

  it('batches uniform-width strokes, merges clear+draw save/restore, and skips sub-pixel tip deltas', () => {
    const prevStroke = state.currentStroke;
    try {
      const { ops, pageData } = createMockPredPage();
      const rect = { left: 0, top: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT };

      // 1. Highlighter (uniform width, stabilization > 0) -> 1 save/restore, 1 beginPath/stroke
      state.currentStroke = {
        tool: 'highlighter',
        size: 3,
        color: '#facc15',
        opacity: 0.5,
        stabilization: 0.30,
        points: [
          { x: 100, y: 100, pressure: 0.5, timeStamp: 1000 },
          { x: 112, y: 102, pressure: 0.5, timeStamp: 1008 }
        ]
      };
      drawPredictions(pageData, [], rect, [{ x: 124, y: 104, timeStamp: 1016 }], { scale: 1 });
      assert.equal(ops.filter((o) => o.op === 'save').length, 1);
      assert.equal(ops.filter((o) => o.op === 'restore').length, 1);
      assert.equal(ops.filter((o) => o.op === 'stroke').length, 1);
      assert.ok(ops.some((o) => o.op === 'quad'));
      assert.ok(pageData._lastPredBBox);

      // 2. Sub-pixel tip delta (< 0.45 px) on same stroke without native predicted -> skipped completely
      const beforeSkip = ops.length;
      assert.equal(
        shouldSkipSubpixelPredictionRedraw(pageData, state.currentStroke, [{ x: 124.2, y: 104.1, timeStamp: 1020 }], false, 1),
        true
      );
      drawPredictions(pageData, [], rect, [{ x: 124.2, y: 104.1, timeStamp: 1020 }], { scale: 1 });
      assert.equal(ops.length, beforeSkip);

      // 3. Moving >= 0.45 px triggers single save/restore with merged clearRect + stroke
      drawPredictions(pageData, [], rect, [{ x: 127, y: 106, timeStamp: 1024 }], { scale: 1 });
      const afterMoveOps = ops.slice(beforeSkip);
      assert.equal(afterMoveOps.filter((o) => o.op === 'save').length, 1);
      assert.equal(afterMoveOps.filter((o) => o.op === 'clearRect').length, 1);
      assert.equal(afterMoveOps.filter((o) => o.op === 'stroke').length, 1);

      // 4. Tapered pen stroke (stabilization > 0) draws progressive tapered quadratic segments
      clearPredictions(pageData);
      assert.equal(pageData._lastPredBBox, null);
      ops.length = 0;
      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.30,
        points: [
          { x: 50, y: 50, pressure: 0.4, timeStamp: 2000 },
          { x: 64, y: 52, pressure: 0.4, timeStamp: 2008 }
        ]
      };
      drawPredictions(pageData, [], rect, [{ x: 78, y: 56, timeStamp: 2016 }], { scale: 1 });
      const strokeOps = ops.filter((o) => o.op === 'stroke');
      assert.ok(strokeOps.length >= 2, 'tapered pen draws progressive tapered quadratic segments');
      assert.ok(strokeOps[0].width > strokeOps[strokeOps.length - 1].width, 'pen tip tapers progressively');
      assert.equal(ops.filter((o) => o.op === 'save').length, 1);
      assert.equal(ops.filter((o) => o.op === 'restore').length, 1);
    } finally {
      state.currentStroke = prevStroke;
    }
  });

  it('resolves prediction DPR and reuses/resizes pre-allocated pooled prediction canvases without DOM creation', () => {
    const dpr = resolvePredictionDpr({ profile: { family: 'desktop', rendering: { predictionDpr: 1 } }, caps: { refreshTier: 'standard' } });
    assert.equal(dpr, 1);

    const ctxObj = { clearRect() {} };
    let appended = 0;
    const wrapper = {
      appendChild(el) {
        appended++;
        el.parentNode = wrapper;
      }
    };
    const pooledCanvas = {
      width: 0,
      height: 0,
      parentNode: wrapper,
      getContext() { return ctxObj; }
    };
    const pageData = {
      wrapper,
      _predCanvas: pooledCanvas,
      _predCtx: null,
      _predDpr: 0
    };
    const resolvedCtx = ensurePredictionCanvas(pageData, {
      profile: { family: 'desktop', rendering: { predictionDpr: 1 } },
      caps: { refreshTier: 'standard' }
    });
    assert.equal(resolvedCtx, ctxObj);
    assert.equal(appended, 0);
    assert.equal(pooledCanvas.width, PAGE_WIDTH);
    assert.equal(pooledCanvas.height, PAGE_HEIGHT);
    assert.equal(pageData._predDpr, 1);
  });

  it('lazily creates one shared prediction canvas singleton and detaches cleanly when switching pages or releasing', () => {
    const prevDoc = globalThis.document;
    let createdCount = 0;
    const sharedCtx = {
      save() {},
      setTransform() {},
      clearRect() {},
      restore() {}
    };
    const fakeCanvas = {
      className: '',
      width: 0,
      height: 0,
      parentNode: null,
      addEventListener() {},
      getContext() { return sharedCtx; }
    };
    globalThis.document = {
      createElement(tag) {
        assert.equal(tag, 'canvas');
        createdCount++;
        return fakeCanvas;
      }
    };
    const makeWrapper = () => {
      const children = new Set();
      return {
        children,
        appendChild(el) {
          if (el.parentNode && el.parentNode.children) el.parentNode.children.delete(el);
          el.parentNode = this;
          children.add(el);
        },
        removeChild(el) {
          children.delete(el);
          if (el.parentNode === this) el.parentNode = null;
        }
      };
    };

    const pageA = { wrapper: makeWrapper() };
    const pageB = { wrapper: makeWrapper() };
    const opts = { profile: { family: 'desktop', rendering: { predictionDpr: 1 } }, caps: { refreshTier: 'standard' } };

    try {
      const ctxA = ensurePredictionCanvas(pageA, opts);
      assert.equal(ctxA, sharedCtx);
      assert.equal(createdCount, 1);
      assert.equal(pageA._predCanvas, fakeCanvas);
      assert.equal(pageA.wrapper.children.has(fakeCanvas), true);

      const ctxB = ensurePredictionCanvas(pageB, opts);
      assert.equal(ctxB, sharedCtx);
      assert.equal(createdCount, 1, 'reuses the single shared prediction canvas without creating a second one');
      assert.equal(pageA._predCanvas, null);
      assert.equal(pageA.wrapper.children.has(fakeCanvas), false);
      assert.equal(pageB._predCanvas, fakeCanvas);
      assert.equal(pageB.wrapper.children.has(fakeCanvas), true);

      releasePredictionCanvasForPage(pageB);
      assert.equal(pageB._predCanvas, null);
      assert.equal(pageB._predCtx, null);
      assert.equal(pageB.wrapper.children.has(fakeCanvas), false);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('uses fresh pre-contact hoverTrail on pointerdown to project forward from touchdown without drawing in the air', () => {
    const prevStroke = state.currentStroke;
    try {
      const { ops, pageData } = createMockPredPage();
      const rect = { left: 0, top: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT };

      // Touchdown with only 1 contact point, seeded by rightward hover motion
      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0,
        points: [{ x: 120, y: 100, pressure: 0.5, timeStamp: 1024 }]
      };
      const hoverTrail = [
        { x: 104, y: 100, timeStamp: 1008 },
        { x: 112, y: 100, timeStamp: 1016 }
      ];
      drawPredictions(pageData, [], rect, [], { scale: 1, hoverTrail });

      const moveOps = ops.filter((o) => o.op === 'moveTo');
      const lineOps = ops.filter((o) => o.op === 'lineTo');
      assert.equal(moveOps[0].x, 120, 'prediction starts strictly at touchdown point, never backward in hover');
      assert.ok(lineOps.length >= 2);
      const tip = lineOps[lineOps.length - 1];
      assert.ok(tip.x > 120 && tip.x <= 138.01, `expected forward clamped advance from x=120, got x=${tip.x}`);

      // Sharp reversal between hover approach and touchdown must suppress prediction
      clearPredictions(pageData);
      ops.length = 0;
      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.3,
        points: [{ x: 96, y: 100, pressure: 0.5, timeStamp: 1024 }]
      };
      drawPredictions(pageData, [], rect, [], {
        scale: 1,
        hoverTrail: [
          { x: 104, y: 100, timeStamp: 1008 },
          { x: 112, y: 100, timeStamp: 1016 }
        ]
      });
      assert.equal(ops.filter((o) => o.op === 'stroke').length, 0);
    } finally {
      state.currentStroke = prevStroke;
    }
  });

  it('converts screen-space bridgePoints on the fly without mutating caller points and checks screen subpixel skip', () => {
    const prevStroke = state.currentStroke;
    try {
      const { ops, pageData } = createMockPredPage();
      const rect = { left: 50, top: 20, width: PAGE_WIDTH * 2, height: PAGE_HEIGHT * 2 };
      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0,
        points: [{ x: 100, y: 120, pressure: 0.5, timeStamp: 1000 }]
      };
      // 2x zoom => screen bridge (216, 250) maps to page (108, 125)
      const screenBridge = [{ x: 216, y: 250, timeStamp: 1008 }];
      drawPredictions(pageData, [], rect, screenBridge, { scale: 2, bridgeCoordSpace: 'screen' });
      const lineOps = ops.filter((o) => o.op === 'lineTo');
      assert.equal(lineOps[0].x, 108);
      assert.equal(lineOps[0].y, 125);
      // Caller screen bridge coordinates remain untouched
      assert.equal(screenBridge[0].x, 216);
      assert.equal(screenBridge[0].y, 250);
      assert.equal(
        shouldSkipSubpixelPredictionRedraw(pageData, state.currentStroke, [{ x: 216.2, y: 250.2 }], false, 2, 'screen'),
        true
      );
      assert.equal(
        shouldSkipSubpixelPredictionRedraw(pageData, state.currentStroke, [{ x: 217, y: 250 }], false, 2, 'screen'),
        false
      );
    } finally {
      state.currentStroke = prevStroke;
    }
  });
});
