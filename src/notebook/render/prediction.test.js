import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { state } from '../../shared/core/state.js';
import {
  PREDICTION_ALPHA,
  PREDICTION_SUBPIXEL_SKIP_PX,
  PREDICTION_MAX_ADVANCE_PX,
  acquirePredictionContext,
  createPredictionRawRing,
  recordPredictionRawPoint,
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

      // 1. Consistent forward motion -> draws lookahead beyond tip (117, 104), clamped <= PREDICTION_MAX_ADVANCE_PX (44px)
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
      assert.ok(tip.x > 117 && Math.hypot(tip.x - 117, tip.y - 104) <= PREDICTION_MAX_ADVANCE_PX + 0.01);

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

    assert.ok(h60 >= 16 && h60 <= 18.5, `expected ~17.3ms at 60Hz, got ${h60}`);
    assert.ok(h120 >= 8.5 && h120 <= 11, `expected ~9.4ms at 120Hz, got ${h120}`);
    assert.ok(h240 >= 6.5 && h240 <= h120, '240Hz stays bounded without overshoot');
    assert.ok(h60Calligraphic > h60 + 2.0, 'high calligraphic stabilizer compensates slightly with extended lookahead');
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

      // 2. Sub-pixel tip delta (< 0.25 px) on same stroke without native predicted -> skipped completely
      assert.equal(PREDICTION_SUBPIXEL_SKIP_PX, 0.25);
      const beforeSkip = ops.length;
      assert.equal(
        shouldSkipSubpixelPredictionRedraw(pageData, state.currentStroke, [{ x: 124.2, y: 104.1, timeStamp: 1020 }], false, 1),
        true
      );
      drawPredictions(pageData, [], rect, [{ x: 124.2, y: 104.1, timeStamp: 1020 }], { scale: 1 });
      assert.equal(ops.length, beforeSkip);

      // 3. Moving >= 0.25 px triggers single save/restore with merged clearRect + stroke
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

      // 5. Reuses _lastPredBBox object across consecutive redraws (zero GC churn)
      const firstBBoxRef = pageData._lastPredBBox;
      drawPredictions(pageData, [], rect, [{ x: 86, y: 60, timeStamp: 2024 }], { scale: 1 });
      assert.equal(pageData._lastPredBBox, firstBBoxRef);

      // 6. Thin marker (taper delta < 0.35 px) collapses into a single quadratic stroke()
      clearPredictions(pageData);
      ops.length = 0;
      state.currentStroke = {
        tool: 'marker',
        size: 1,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.30,
        points: [
          { x: 50, y: 50, pressure: 0.4, timeStamp: 3000 },
          { x: 64, y: 52, pressure: 0.4, timeStamp: 3008 }
        ]
      };
      drawPredictions(pageData, [], rect, [{ x: 78, y: 56, timeStamp: 3016 }], { scale: 1 });
      assert.equal(ops.filter((o) => o.op === 'stroke').length, 1);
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
      const quadOps = ops.filter((o) => o.op === 'quad');
      assert.equal(moveOps[0].x, 120, 'prediction starts strictly at touchdown point, never backward in hover');
      assert.ok(quadOps.length >= 2);
      const tip = quadOps[quadOps.length - 1];
      assert.ok(tip.x > 120 && tip.x <= 140.01, `expected forward clamped advance from x=120, got x=${tip.x}`);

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
      const quadOps = ops.filter((o) => o.op === 'quad');
      assert.ok(quadOps.length >= 2);
      assert.equal(quadOps[0].cx, 108);
      assert.equal(quadOps[0].cy, 125);
      // Caller screen bridge coordinates remain untouched
      assert.equal(screenBridge[0].x, 216);
      assert.equal(screenBridge[0].y, 250);
      assert.equal(
        shouldSkipSubpixelPredictionRedraw(pageData, state.currentStroke, [{ x: 216.15, y: 250.15 }], false, 2, 'screen'),
        true
      );
      assert.equal(
        shouldSkipSubpixelPredictionRedraw(pageData, state.currentStroke, [{ x: 216.3, y: 250 }], false, 2, 'screen'),
        false
      );

      // Explicit linear interpolation falls back to lineTo segments
      clearPredictions(pageData);
      ops.length = 0;
      state.currentStroke.curveInterpolation = 'linear';
      drawPredictions(pageData, [], rect, screenBridge, { scale: 2, bridgeCoordSpace: 'screen' });
      const linearOps = ops.filter((o) => o.op === 'lineTo');
      assert.equal(ops.filter((o) => o.op === 'quad').length, 0);
      assert.equal(linearOps[0].x, 108);
      assert.equal(linearOps[0].y, 125);
    } finally {
      state.currentStroke = prevStroke;
    }
  });

  it('keeps kinematic prediction active at 0% stabilization, bridges post-rAF raw tip, brakes on tight turns, and tops up short native events', () => {
    const prevStroke = state.currentStroke;
    try {
      const { ops, pageData } = createMockPredPage();
      const rect = { left: 0, top: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT };

      // 1. 0% stabilization without native getPredictedEvents still projects forward from filtered -> raw tip -> lookahead
      const rawRing = createPredictionRawRing(4);
      recordPredictionRawPoint(rawRing, { x: 100, y: 100, timeStamp: 1000 });
      recordPredictionRawPoint(rawRing, { x: 112, y: 100, timeStamp: 1005 });
      recordPredictionRawPoint(rawRing, { x: 126, y: 100, timeStamp: 1010 });
      recordPredictionRawPoint(rawRing, { x: 140, y: 100, timeStamp: 1015 });

      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0,
        points: [
          { x: 100, y: 100, pressure: 0.5, timeStamp: 1000 },
          { x: 132, y: 100, pressure: 0.5, timeStamp: 1012 } // 8px behind raw tip 140
        ]
      };
      drawPredictions(pageData, [], rect, [], { scale: 1, rawRing });
      const zeroStabQuads = ops.filter((o) => o.op === 'quad');
      assert.ok(zeroStabQuads.length >= 2, '0% stabilization projects through raw tip smoothly even with empty bridgePoints');
      assert.equal(zeroStabQuads[0].cx, 140, 'first post-rAF bridge control point passes through unfiltered raw tip 140');
      assert.equal(PREDICTION_MAX_ADVANCE_PX, 24);
      const fastEndX = zeroStabQuads[zeroStabQuads.length - 1].x;
      assert.ok(fastEndX > 158 && fastEndX <= 140 + PREDICTION_MAX_ADVANCE_PX + 0.01, `expected clamped fast advance within 24px (got ${fastEndX - 140})`);

      // 2. Tight corner brakes advance sharply vs straight run at same speed
      clearPredictions(pageData);
      ops.length = 0;
      const cornerRing = createPredictionRawRing(6);
      recordPredictionRawPoint(cornerRing, { x: 100, y: 100, timeStamp: 2000 });
      recordPredictionRawPoint(cornerRing, { x: 120, y: 100, timeStamp: 2005 });
      recordPredictionRawPoint(cornerRing, { x: 122, y: 118, timeStamp: 2010 });
      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.30,
        points: [{ x: 122, y: 118, pressure: 0.5, timeStamp: 2010 }]
      };
      drawPredictions(pageData, [], rect, [], { scale: 1, rawRing: cornerRing });
      const cornerQuads = ops.filter((o) => o.op === 'quad');
      const cornerTip = cornerQuads.length ? cornerQuads[cornerQuads.length - 1] : { x: 122, y: 118 };
      const cornerAdvance = Math.hypot(cornerTip.x - 122, cornerTip.y - 118);
      assert.ok(cornerAdvance < 8, `tight 84-deg turn should brake lookahead strongly (got ${cornerAdvance})`);

      // 3. Short native predicted event (+4ms) is completed smoothly toward target horizon (~17.3ms)
      clearPredictions(pageData);
      ops.length = 0;
      const shortRing = createPredictionRawRing(6);
      recordPredictionRawPoint(shortRing, { x: 100, y: 100, timeStamp: 3000 });
      recordPredictionRawPoint(shortRing, { x: 112, y: 100, timeStamp: 3005 });
      recordPredictionRawPoint(shortRing, { x: 124, y: 100, timeStamp: 3010 });
      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.30,
        points: [{ x: 124, y: 100, pressure: 0.5, timeStamp: 3010 }]
      };
      const shortPredicted = [{ clientX: 132, clientY: 100, timeStamp: 3014 }];
      drawPredictions(pageData, shortPredicted, rect, [], { scale: 1, rawRing: shortRing });
      const topUpQuads = ops.filter((o) => o.op === 'quad');
      const topUpTip = topUpQuads[topUpQuads.length - 1];
      assert.ok(topUpTip.x > 138 && topUpTip.x <= 124 + PREDICTION_MAX_ADVANCE_PX + 0.01, `expected short +4ms native prediction (x=132) to be topped up along tangent (got x=${topUpTip.x})`);
    } finally {
      state.currentStroke = prevStroke;
    }
  });

  it('prevents rawRing+bridgePoints duplicate zigzag, caps/truncates wild native predictions, and damps directional flicker', () => {
    const prevStroke = state.currentStroke;
    try {
      const { ops, pageData } = createMockPredPage();
      const rect = { left: 0, top: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT };

      // 1. Overlapping rawRing and bridgePoints (exact runtime scenario in moveInkStroke) must NOT fold back [A,B,A,B]
      const overlapRing = createPredictionRawRing(6);
      const overlapBridge = [
        { x: 110, y: 100, timeStamp: 1008 },
        { x: 120, y: 100, timeStamp: 1016 }
      ];
      recordPredictionRawPoint(overlapRing, { x: 100, y: 100, timeStamp: 1000 });
      recordPredictionRawPoint(overlapRing, overlapBridge[0]);
      recordPredictionRawPoint(overlapRing, overlapBridge[1]);

      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.30,
        points: [{ x: 100, y: 100, pressure: 0.5, timeStamp: 1000 }]
      };
      drawPredictions(pageData, [], rect, overlapBridge, { scale: 1, rawRing: overlapRing });
      const overlapQuads = ops.filter((o) => o.op === 'quad');
      assert.ok(overlapQuads.length >= 1, 'overlapping rawRing + bridgePoints must still predict cleanly');
      const overlapTip = overlapQuads[overlapQuads.length - 1];
      assert.ok(overlapTip.x > 122, `expected forward advance past bridge tip x=120, got x=${overlapTip.x}`);

      // 2. Native getPredictedEvents() with >2 points or sharp bend are capped and truncated without overshoot
      clearPredictions(pageData);
      ops.length = 0;
      const nativeRing = createPredictionRawRing(6);
      recordPredictionRawPoint(nativeRing, { x: 100, y: 100, timeStamp: 2000 });
      recordPredictionRawPoint(nativeRing, { x: 110, y: 100, timeStamp: 2008 });
      recordPredictionRawPoint(nativeRing, { x: 120, y: 100, timeStamp: 2016 });
      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.30,
        points: [{ x: 120, y: 100, pressure: 0.5, timeStamp: 2016 }]
      };
      const noisyNative = [
        { clientX: 128, clientY: 100, timeStamp: 2020 },
        { clientX: 126, clientY: 114, timeStamp: 2026 }, // sharp ~98-deg bend relative to rightward run
        { clientX: 155, clientY: 130, timeStamp: 2034 }  // excess 3rd/4th points
      ];
      drawPredictions(pageData, noisyNative, rect, [], { scale: 1, rawRing: nativeRing });
      const nativeQuads = ops.filter((o) => o.op === 'quad');
      const nativeTip = nativeQuads[nativeQuads.length - 1];
      assert.equal(nativeTip.x, 128, 'stops at valid first native event before sharp bend');
      assert.equal(nativeTip.y, 100, 'does not draw wildly bent or extra 3rd+ native points');

      // 3. Single-point lookahead for moderate curve/short advance + chord stability over 240Hz micro-jitter
      clearPredictions(pageData);
      ops.length = 0;
      const jitterRing = createPredictionRawRing(6);
      recordPredictionRawPoint(jitterRing, { x: 200, y: 200, timeStamp: 3000 });
      recordPredictionRawPoint(jitterRing, { x: 201.4, y: 200.6, timeStamp: 3004 });
      recordPredictionRawPoint(jitterRing, { x: 202.8, y: 199.7, timeStamp: 3008 });
      recordPredictionRawPoint(jitterRing, { x: 204.2, y: 200.4, timeStamp: 3012 });
      recordPredictionRawPoint(jitterRing, { x: 205.6, y: 199.9, timeStamp: 3016 });
      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.30,
        points: [{ x: 205.6, y: 199.9, pressure: 0.5, timeStamp: 3016 }]
      };
      drawPredictions(pageData, [], rect, [], { scale: 1, rawRing: jitterRing });
      const jitterQuads = ops.filter((o) => o.op === 'quad');
      if (jitterQuads.length > 0) {
        const jTip = jitterQuads[jitterQuads.length - 1];
        // Chord (200,200) -> (205.6,199.9) is nearly horizontal even though last 1.4px sample dipped downward
        assert.ok(Math.abs(jTip.y - 200) < 2.0, `chord-stabilized tangent suppresses 240Hz vertical jitter swing (got y=${jTip.y})`);
      }
      // 4. Micro-timestamp dt=2ms quantization spikes must remain damped without runaway overshoot
      clearPredictions(pageData);
      ops.length = 0;
      const quantRing = createPredictionRawRing(6);
      recordPredictionRawPoint(quantRing, { x: 100, y: 100, timeStamp: 4000 });
      recordPredictionRawPoint(quantRing, { x: 105, y: 100, timeStamp: 4010 }); // 0.5 px/ms
      recordPredictionRawPoint(quantRing, { x: 109, y: 100, timeStamp: 4012 }); // quantized dt=2ms -> 2.0 px/ms!
      state.currentStroke = {
        tool: 'marker',
        size: 4,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.25,
        points: [{ x: 109, y: 100, pressure: 0.5, timeStamp: 4012 }]
      };
      drawPredictions(pageData, [], rect, [], { scale: 1, rawRing: quantRing });
      const quantQuads = ops.filter((o) => o.op === 'quad');
      assert.ok(quantQuads.length >= 1, 'predicts smoothly even with dt=2ms quantization');
      const quantTip = quantQuads[quantQuads.length - 1];
      const quantAdv = quantTip.x - 109;
      assert.ok(quantAdv > 6 && quantAdv < 20, `expected damped micro-dt advance without 24px overshoot (got ${quantAdv})`);
    } finally {
      state.currentStroke = prevStroke;
    }
  });

  it('uses lightweight 2D Kalman prediction to damp jittery 60Hz strokes and decelerate smoothly without snapping backward', () => {
    const prevStroke = state.currentStroke;
    try {
      const { ops, pageData } = createMockPredPage();
      const rect = { left: 0, top: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT };

      // Jittery 60Hz rightward stroke
      const jitter60 = createPredictionRawRing(8);
      for (let i = 0; i < 6; i++) {
        recordPredictionRawPoint(jitter60, {
          x: 100 + i * 10,
          y: 150 + (i % 2 === 0 ? 1.4 : -1.4),
          timeStamp: 5000 + i * 16
        });
      }
      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.25,
        points: [{ x: 150, y: 148.6, pressure: 0.5, timeStamp: 5080 }]
      };
      drawPredictions(pageData, [], rect, [], { scale: 1, rawRing: jitter60 });
      const moveOps = ops.filter((o) => o.op === 'moveTo');
      const quadOps = ops.filter((o) => o.op === 'quad');
      assert.equal(moveOps[0].x, 150, 'anchors strictly at raw tip without backward snap');
      assert.equal(moveOps[0].y, 148.6, 'anchors strictly at raw tip Y without backward snap');
      assert.ok(quadOps.length >= 1, 'emits lookahead on steady jittery 60Hz run');
      const jTip = quadOps[quadOps.length - 1];
      assert.ok(jTip.x > 156 && jTip.x <= 150 + PREDICTION_MAX_ADVANCE_PX + 0.01, `expected forward 60Hz Kalman advance, got x=${jTip.x}`);
      assert.ok(Math.abs(jTip.y - 148.6) < 2.2, `Kalman should damp vertical 60Hz jitter oscillation (got dy=${jTip.y - 148.6})`);

      // Decelerating stroke shortens lookahead instead of overshooting
      clearPredictions(pageData);
      ops.length = 0;
      const decelRing = createPredictionRawRing(6);
      recordPredictionRawPoint(decelRing, { x: 100, y: 100, timeStamp: 6000 });
      recordPredictionRawPoint(decelRing, { x: 118, y: 100, timeStamp: 6016 }); // 18px
      recordPredictionRawPoint(decelRing, { x: 132, y: 100, timeStamp: 6032 }); // 14px
      recordPredictionRawPoint(decelRing, { x: 140, y: 100, timeStamp: 6048 }); // 8px (braking)
      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.25,
        points: [{ x: 140, y: 100, pressure: 0.5, timeStamp: 6048 }]
      };
      drawPredictions(pageData, [], rect, [], { scale: 1, rawRing: decelRing });
      const decelQuads = ops.filter((o) => o.op === 'quad');
      const decelTip = decelQuads.length ? decelQuads[decelQuads.length - 1] : { x: 140, y: 100 };
      const decelAdv = decelTip.x - 140;
      assert.ok(decelAdv >= 0 && decelAdv < 11, `decelerating stroke must contract lookahead safely (got ${decelAdv})`);
    } finally {
      state.currentStroke = prevStroke;
    }
  });

  it('anchors prediction horizon to VSync event age and repositions compact floating prediction canvas in local coordinates', () => {
    const hFresh = computeDynamicPredictionHorizonMs({
      frameMedianDtMs: 16.67,
      stabilization: 0.30,
      eventTimeStamp: 1000,
      nowTs: 1001
    });
    const hDelayed = computeDynamicPredictionHorizonMs({
      frameMedianDtMs: 16.67,
      stabilization: 0.30,
      eventTimeStamp: 1000,
      nowTs: 1009
    });
    const hStaleIgnored = computeDynamicPredictionHorizonMs({
      frameMedianDtMs: 16.67,
      stabilization: 0.30,
      eventTimeStamp: 1000,
      nowTs: 5000
    });
    assert.ok(hDelayed > hFresh + 3.5, `delayed sample should widen horizon (${hFresh} -> ${hDelayed})`);
    assert.equal(hStaleIgnored, computeDynamicPredictionHorizonMs({ frameMedianDtMs: 16.67, stabilization: 0.30 }));

    const prevStroke = state.currentStroke;
    try {
      const { ops, pageData } = createMockPredPage();
      pageData._predCompact = true;
      pageData._predOriginX = 0;
      pageData._predOriginY = 0;
      pageData._predCssW = 192;
      pageData._predCssH = 192;
      pageData._predCanvas.width = 192;
      pageData._predCanvas.height = 192;
      pageData._predCanvas.style = { width: '192px', height: '192px', transform: 'translate3d(0px, 0px, 0)' };

      const rect = { left: 0, top: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT };
      state.currentStroke = {
        tool: 'pen',
        size: 3,
        color: '#000000',
        opacity: 1.0,
        stabilization: 0.30,
        points: [
          { x: 500, y: 700, pressure: 0.5, timeStamp: 1000 },
          { x: 512, y: 704, pressure: 0.5, timeStamp: 1016 }
        ]
      };
      drawPredictions(pageData, [], rect, [{ x: 524, y: 708, timeStamp: 1024 }], { scale: 1 });
      assert.ok(pageData._predOriginX > 300, 'floating canvas shifts near active tip X');
      assert.ok(pageData._predOriginY > 500, 'floating canvas shifts near active tip Y');
      assert.equal(pageData._predCanvas.style.transform, `translate3d(${pageData._predOriginX}px, ${pageData._predOriginY}px, 0)`);
      assert.ok(pageData._predCssW <= 256 && pageData._predCssH <= 256);

      const drawTx = ops.filter((o) => o.op === 'setTransform');
      const lastTx = drawTx[drawTx.length - 1].args;
      assert.equal(lastTx[4], -pageData._predOriginX);
      assert.equal(lastTx[5], -pageData._predOriginY);

      // Clearing uses local coordinates relative to _predOriginX/_predOriginY
      ops.length = 0;
      clearPredictions(pageData);
      const clr = ops.find((o) => o.op === 'clearRect');
      assert.ok(clr && clr.x >= 0 && clr.y >= 0 && clr.x < pageData._predCanvas.width && clr.y < pageData._predCanvas.height);

      // Expanded compact backing shrinks back down on forceFull clear
      pageData._predCssW = 512;
      pageData._predCssH = 512;
      pageData._predCanvas.width = 512;
      pageData._predCanvas.height = 512;
      clearPredictions(pageData, true);
      assert.equal(pageData._predCssW, 192);
      assert.equal(pageData._predCssH, 192);
      assert.equal(pageData._predOriginX, 0);
      assert.equal(pageData._predOriginY, 0);
    } finally {
      state.currentStroke = prevStroke;
    }
  });
});
