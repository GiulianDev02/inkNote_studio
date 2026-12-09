// ============================================================
// TOOLS COMMON — helper condivisi fra tutti i tool:
// coordinate, smoothing, batching rAF, prediction clear, hold snap.
// ============================================================

import {
  drawPredictions,
  clearPredictions,
  isPredictionSupported
} from '../render/prediction.js';
import {
  drawIncrementalBatch,
  renderStrokeDot,
  invalidateStrokeLiveWidths
} from '../render/stroke-renderer.js';
import {
  markOverlayDirty,
  shouldRebaseAfterInitialDot,
  trackOverlayDirtyPoints,
  clearActiveOverlayDirtyRect
} from '../render/canvas-overlay.js';
import { releaseHdLiveSurface } from '../render/hd-zoom.js';
import { isPointInsideHdRegion } from '../render/hd-zoom-helpers.js';
import { state, viewport } from '../../shared/core/state.js';
import {
  SHAPE_CAPABLE_TOOLS, isPaperDark
} from '../render/canvas-helpers.js';
import { fastHypot, setNonEnumerable } from '../../shared/core/helpers.js';
import {
  getDeviceProfile,
  getPenCapabilities,
  recordDisplayFrameInterval
} from '../platform/profiles/index.js';
import { checkForScribble, drawScribbleSegment } from './scribble.js';
import { trySnapLineDuringDraw, trySnapGeometricShapeDuringDraw } from './shapes/shapes.js';
import {
  createStrokeStabilizer,
  shouldSuspendPredictionForLazyString
} from './filters/live-stabilizer.js';
import { createPressureSmoother, createTiltSmoother } from './ink/pen-style.js';
import { createLiveInkPipeline } from '../ink-engine/live-pipeline.js';
import { getHoldMoveTolerancePx } from './shapes/line-snap.js';
import { resetPointPool, seedLastValidPenPressure } from './pointer-utils.js';

// Hold-to-snap stile GoodNotes SOLO per forme geometriche (cerchi, ellissi, rettangoli, triangoli)
const HOLD_SNAP_DELAY_MS = 320;

let _holdSnapTimer = null;
let _holdPageData = null;

export function clearLineHoldTimer() {
  if (_holdSnapTimer !== null) {
    clearTimeout(_holdSnapTimer);
    _holdSnapTimer = null;
  }
  _holdPageData = null;
}

function _hasGeometricHoldShapesEnabled() {
  if (!state.snapShapes) return false;
  return state.snapCircles !== false ||
         state.snapRectangles !== false ||
         state.snapTriangles !== false;
}

function _hasHoldSnapEnabled() {
  return state.snapLines !== false || _hasGeometricHoldShapesEnabled();
}

function _flushLookaheadForSnap(stroke) {
  if (!stroke || !stroke._pipeline || !stroke._pipeline.hasLookahead()) return;
  const flushed = stroke._pipeline.flushPending({
    lazyString: false,
    stabilization: stroke.stabilization != null ? stroke.stabilization : state.stabilization,
    scale: viewport.scale,
    lastCommittedPoint: stroke.points[stroke.points.length - 1]
  });
  for (let i = 0; i < flushed.length; i++) {
    stroke.points.push(flushed[i]);
  }
}

function _armShapeHoldTimer(pageData, stroke, delayMs) {
  clearLineHoldTimer();
  _holdPageData = pageData;
  _holdSnapTimer = setTimeout(() => {
    _holdSnapTimer = null;
    const targetPage = _holdPageData;
    _holdPageData = null;
    if (!targetPage || !state.isDrawing || state.pendingShape || state.scribbleMode) return;
    if (state.currentStroke !== stroke) return;
    if (!_hasHoldSnapEnabled() || !SHAPE_CAPABLE_TOOLS.includes(state.activeTool)) return;
    _flushLookaheadForSnap(stroke);
    const pts = stroke.points;
    if (!pts || pts.length < 4) return;
    if (state.snapLines !== false && trySnapLineDuringDraw(targetPage, stroke)) {
      if (navigator.vibrate) { try { navigator.vibrate(10); } catch {} }
      return;
    }
    if (_hasGeometricHoldShapesEnabled() && pts.length >= 8 && trySnapGeometricShapeDuringDraw(targetPage, stroke)) {
      if (navigator.vibrate) { try { navigator.vibrate(10); } catch {} }
    }
  }, delayMs);
}

// ------------------------------------------------------------
// Batching rAF con buffer swap preallocato
// ------------------------------------------------------------
const _bufferA = [];
const _bufferB = [];
let _activeBuffer = _bufferA;

const _flushState = { rafId: null, pageData: null };

function _takeBuffer() {
  const batch = _activeBuffer;
  _activeBuffer = (_activeBuffer === _bufferA) ? _bufferB : _bufferA;
  _activeBuffer.length = 0;
  return batch;
}

export function pushPointsToBatch(points) {
  for (let i = 0; i < points.length; i++) _activeBuffer.push(points[i]);
}

export function getPendingBatchPoints() {
  return _activeBuffer;
}

const _postFlushBridgeScratch = [];

function _ensureStrokeLivePipeline(stroke, rawPoint, preloadedProfile = null, preloadedCaps = null) {
  if (stroke._pipeline) return stroke._pipeline;
  const firstPt = stroke.points[0] || rawPoint;
  const profile = preloadedProfile || stroke._deviceProfile || getDeviceProfile(state.platform?.family);
  if (!stroke._deviceProfile) {
    setNonEnumerable(stroke, '_deviceProfile', profile);
  }
  const caps = preloadedCaps || getPenCapabilities();
  if (!stroke._pressureSmoother) {
    stroke._pressureSmoother = createPressureSmoother(firstPt.pressure, {
      initialTimeStamp: firstPt.timeStamp,
      dtMsHint: caps.pointerMedianDtMs || caps.frameMedianDtMs
    });
  }
  if (!stroke._stabilizer) {
    stroke._stabilizer = createStrokeStabilizer(firstPt, {
      platform: profile,
      dtMsHint: caps.pointerMedianDtMs || caps.frameMedianDtMs
    });
  }
  if (!stroke._tiltSmoother) {
    stroke._tiltSmoother = createTiltSmoother(firstPt.tiltX, firstPt.tiltY, {
      initialTimeStamp: firstPt.timeStamp,
      dtMsHint: caps.pointerMedianDtMs || caps.frameMedianDtMs
    });
  }
  const pipeline = createLiveInkPipeline({
    initialPoint: firstPt,
    platform: profile,
    caps,
    pointerType: firstPt.pointerType || 'pen',
    stabilizer: stroke._stabilizer,
    pressureSmoother: stroke._pressureSmoother,
    tiltSmoother: stroke._tiltSmoother,
    committedPoints: stroke.points
  });
  setNonEnumerable(stroke, '_pipeline', pipeline);
  return pipeline;
}

function _appendCommittedPoint(stroke, committedPt, pageData, profile) {
  stroke.points.push(committedPt);
  const stabLevel = stroke.stabilization != null ? stroke.stabilization : (state.stabilization ?? 0);
  const rawLandingRadius = profile.input.landingStabilizePx || 0;
  const landingRadius = stabLevel >= 0.005
    ? rawLandingRadius * Math.min(1, stabLevel / 0.25)
    : 0;
  if (landingRadius >= 0.05 && stroke.points.length === 3) {
    const p0 = stroke.points[0];
    const p1 = stroke.points[1];
    const p2 = stroke.points[2];
    const d01 = fastHypot(p1.x - p0.x, p1.y - p0.y);
    const d12 = fastHypot(p2.x - p1.x, p2.y - p1.y);
    if (d01 > 0.05 && d01 <= landingRadius * 1.4 && d12 >= 3.0) {
      const dot = ((p1.x - p0.x) * (p2.x - p1.x) + (p1.y - p0.y) * (p2.y - p1.y)) / (d01 * d12);
      if (dot < 0.35) {
        const ux = (p2.x - p1.x) / d12;
        const uy = (p2.y - p1.y) / d12;
        const back = Math.min(1.0, d01 * 0.4);
        p0.x = p1.x - ux * back;
        p0.y = p1.y - uy * back;
        p0.pressure = p1.pressure;
        stroke._pipeline?.syncCommittedAt?.(0, p0);
        stroke._pathLen = fastHypot(p1.x - p0.x, p1.y - p0.y) + d12;
        stroke._needsOverlayRebase = true;
        invalidateStrokeLiveWidths(stroke);
      }
    }
  }
  if (stroke._pathLen === undefined) stroke._pathLen = 0;
  if (stroke.points.length >= 2) {
    const prev = stroke.points[stroke.points.length - 2];
    stroke._pathLen += fastHypot(committedPt.x - prev.x, committedPt.y - prev.y);
  }

  // Aggiorna ancora "hold" solo se la punta filtrata si sposta oltre la tolleranza zoom-aware
  const holdTol = getHoldMoveTolerancePx(viewport.scale, profile);
  if (stroke._holdAnchorX === undefined) {
    stroke._holdAnchorX = committedPt.x;
    stroke._holdAnchorY = committedPt.y;
    stroke._lastMoveTime = performance.now();
  } else {
    const hdx = committedPt.x - stroke._holdAnchorX;
    const hdy = committedPt.y - stroke._holdAnchorY;
    if (fastHypot(hdx, hdy) > holdTol) {
      stroke._holdAnchorX = committedPt.x;
      stroke._holdAnchorY = committedPt.y;
      stroke._lastMoveTime = performance.now();
      clearLineHoldTimer();
    }
  }

  if (state.scribbleMode) {
    markOverlayDirty(pageData);
    drawScribbleSegment(pageData.overlayCtx, stroke,
                        pageData.overlayDpr || pageData.dpr);
  }
}

function _processPointerPoint(rawPoint, pageData, preloadedProfile = null, preloadedCaps = null) {
  if (state.pendingShape) return;
  if (!state.currentStroke || !state.isDrawing) return;
  const stroke = state.currentStroke;

  let profile = preloadedProfile || stroke._deviceProfile;
  if (!profile) {
    profile = getDeviceProfile(state.platform?.family);
    setNonEnumerable(stroke, '_deviceProfile', profile);
  }
  const caps = preloadedCaps || getPenCapabilities();
  const pipeline = _ensureStrokeLivePipeline(stroke, rawPoint, profile, caps);

  if (rawPoint.pointerType === 'pen' && !rawPoint._pressureFallback) {
    stroke._hasSeenRealPressure = true;
  }

  // iPadOS Apple Pencil a volte emette pressure=0 sul pointerdown iniziale prima
  // del primo valore reale su pointermove: sostituisce retroattivamente il fallback 0.28
  // per evitare il pallino spesso in testa ai tratti leggeri.
  if (stroke._pendingInitialPressure && rawPoint.pointerType === 'pen' && !rawPoint._pressureFallback) {
    const synCount = Math.min(stroke.points.length, stroke._syntheticPointCount || 1);
    for (let i = 0; i < synCount; i++) {
      stroke.points[i].pressure = rawPoint.pressure;
    }
    stroke._pendingInitialPressure = false;
    stroke._syntheticPointCount = 0;
    pipeline.seedInitialPressure(rawPoint.pressure, synCount);
    seedLastValidPenPressure(rawPoint.pressure);
    invalidateStrokeLiveWidths(stroke);
    if ((stroke._drawnIdx || 0) > 0) {
      stroke._needsOverlayRebase = true;
    } else if (stroke.points.length >= 1 && pageData && pageData.overlayCtx) {
      stroke._initialDotDirty = true;
    }
  }

  if (stroke._pendingInitialPressure && rawPoint.pointerType === 'pen' && rawPoint._pressureFallback) {
    stroke._syntheticPointCount = (stroke._syntheticPointCount || 1) + 1;
  }
  if (rawPoint.timeStamp > 0) stroke._lastPointTs = rawPoint.timeStamp;

  const committed = pipeline.ingestFilteredSample(rawPoint, {
    stabilization: stroke.stabilization != null ? stroke.stabilization : state.stabilization,
    pressureSmoothing: stroke.pressureSmoothing != null
      ? stroke.pressureSmoothing
      : (state.pressureSmoothing ?? 0),
    scale: viewport.scale,
    dpr: pageData?.dpr || state.platform?.dpr || 1,
    lazyString: stroke.lazyString !== undefined ? !!stroke.lazyString : !!state.lazyString,
    profile,
    caps
  });
  if (!committed) return;

  if (Array.isArray(committed)) {
    for (let i = 0; i < committed.length; i++) {
      _appendCommittedPoint(stroke, committed[i], pageData, profile);
    }
  } else {
    _appendCommittedPoint(stroke, committed, pageData, profile);
  }
}

function _runPostBatchChecks(pageData) {
  if (!state.currentStroke || !state.isDrawing) {
    clearLineHoldTimer();
    return;
  }
  if (state.pendingShape) {
    clearLineHoldTimer();
    return;
  }
  const pts = state.currentStroke.points;
  if (pts.length === 0) return;
  checkForScribble(pageData);
  if (!state.currentStroke || !state.isDrawing || state.pendingShape || state.scribbleMode) {
    clearLineHoldTimer();
    return;
  }

  // Snap live dopo breve pausa con punta ferma:
  //   - linee dritte (4+ punti) con maniglie e snap H/V
  //   - forme geometriche (8+ punti): cerchi, ellissi, rettangoli, triangoli
  const minHoldPts = (state.snapLines !== false) ? 4 : 8;
  if (_hasHoldSnapEnabled() &&
      SHAPE_CAPABLE_TOOLS.includes(state.activeTool) &&
      pts.length >= minHoldPts) {
    if (_holdSnapTimer === null || _holdPageData !== pageData) {
      const stroke = state.currentStroke;
      const elapsed = performance.now() - (stroke._lastMoveTime || stroke.startTime || performance.now());
      const remaining = Math.max(16, HOLD_SNAP_DELAY_MS - elapsed);
      _armShapeHoldTimer(pageData, stroke, remaining);
    }
  } else {
    clearLineHoldTimer();
  }
}

function _allStrokePointsInRegion(pts, region) {
  if (!pts || !region) return false;
  for (let i = 0; i < pts.length; i++) {
    if (!isPointInsideHdRegion(pts[i], region, 0)) return false;
  }
  return true;
}

function _renderBatchTarget(pageData, drawnIdx) {
  if (!state.currentStroke) return;

  const stroke = state.currentStroke;
  const opacity = stroke.opacity != null ? stroke.opacity : 1.0;

  let useHdLive = Boolean(
    stroke._useHdLive &&
    pageData._hdLiveCanvas &&
    pageData._hdLiveCtx &&
    pageData._hdRegion &&
    pageData._hdLiveActive
  );
  if (useHdLive && !_allStrokePointsInRegion(stroke.points, pageData._hdRegion)) {
    // Fallback pulito sull'overlay full-page se il tratto supera il buffer HD
    releaseHdLiveSurface(pageData);
    stroke._useHdLive = false;
    stroke._prevOverlayBBox = null;
    setNonEnumerable(stroke, '_hdDirtyBBox', null);
    useHdLive = false;
    drawnIdx = 0;
  }

  const oc = useHdLive ? pageData._hdLiveCanvas : pageData.overlayCanvas;
  const targetCtx = useHdLive ? pageData._hdLiveCtx : pageData.overlayCtx;
  const dpr = useHdLive ? pageData._hdRegion.dpr : (pageData.overlayDpr || pageData.dpr);
  const offsetX = useHdLive ? pageData._hdRegion.x : 0;
  const offsetY = useHdLive ? pageData._hdRegion.y : 0;

  if (oc) {
    oc.style.opacity = opacity < 1.0 ? String(opacity) : '';
    oc.style.mixBlendMode = stroke.tool === 'highlighter'
      ? (state.isDarkMode ? 'screen' : 'multiply')
      : '';
  }

  if (!useHdLive) {
    markOverlayDirty(pageData);
  }
  trackOverlayDirtyPoints(stroke, stroke.points, {
    target: useHdLive ? 'hd' : 'overlay',
    fromIdx: Math.max(0, drawnIdx - 1)
  });
  drawIncrementalBatch(targetCtx, stroke, drawnIdx, dpr, offsetX, offsetY);
  stroke._drawnIdx = stroke.points.length;
}

export function scheduleFlush(pageData) {
  _flushState.pageData = pageData;
  if (_flushState.rafId !== null) return;
  _flushState.rafId = requestAnimationFrame(_doFlush);
}

let _lastRafFrameTs = 0;

function _flushOverlayForActiveStroke(pageData, drawnIdx) {
  const stroke = state.currentStroke;
  if (!stroke || !state.isDrawing || state.pendingShape || state.scribbleMode) return;
  if (stroke.points.length >= 2) {
    if (stroke._needsOverlayRebase || stroke._initialDotDirty) {
      stroke._needsOverlayRebase = false;
      stroke._initialDotDirty = false;
      stroke._dashOffset = null;
      const keepHd = Boolean(stroke._useHdLive && pageData._hdLiveActive && pageData._hdLiveCtx);
      clearActiveOverlayDirtyRect(pageData, stroke, {
        target: keepHd ? 'hd' : 'overlay',
        resetStyles: false
      });
      drawnIdx = 0;
    }
    _renderBatchTarget(pageData, drawnIdx);
  } else if (stroke._initialDotDirty && pageData.overlayCtx) {
    stroke._initialDotDirty = false;
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    const keepHd = Boolean(stroke._useHdLive && pageData._hdLiveActive && pageData._hdLiveCtx && pageData._hdRegion);
    if (keepHd) {
      clearActiveOverlayDirtyRect(pageData, stroke, { target: 'hd', resetStyles: false });
      renderStrokeDot(pageData._hdLiveCtx, pageData._hdRegion.dpr, stroke, inkDark, {
        applyHighlighterComposite: false,
        applyOpacity: false,
        offsetX: pageData._hdRegion.x,
        offsetY: pageData._hdRegion.y
      });
      trackOverlayDirtyPoints(stroke, stroke.points, { target: 'hd' });
    } else {
      clearActiveOverlayDirtyRect(pageData, stroke, { target: 'overlay', resetStyles: false });
      const overlayDpr = pageData.overlayDpr || pageData.dpr || 1;
      renderStrokeDot(pageData.overlayCtx, overlayDpr, stroke, inkDark, {
        applyHighlighterComposite: false,
        applyOpacity: false
      });
      markOverlayDirty(pageData);
      trackOverlayDirtyPoints(stroke, stroke.points, { target: 'overlay' });
    }
    stroke._needsOverlayRebase = shouldRebaseAfterInitialDot(stroke);
  }
}

function _doFlush(rafTs = 0) {
  _flushState.rafId = null;
  if (Number.isFinite(rafTs) && rafTs > 0) {
    if (_lastRafFrameTs > 0) {
      recordDisplayFrameInterval(rafTs - _lastRafFrameTs);
    }
    _lastRafFrameTs = rafTs;
  }
  const pageData = _flushState.pageData;
  const batch = _takeBuffer();
  _flushState.pageData = null;
  try {
    if (!pageData || batch.length === 0) return;
    if (!state.currentStroke || !state.isDrawing) return;
    if (state.pendingShape) return;
    clearPredictions(pageData);

    const drawnIdx = state.currentStroke._drawnIdx || 0;
    const batchProfile = state.currentStroke._deviceProfile || getDeviceProfile(state.platform?.family);
    const batchCaps = getPenCapabilities();

    for (const rawPoint of batch) {
      if (state.pendingShape) break;
      if (!state.currentStroke || !state.isDrawing) break;
      _processPointerPoint(rawPoint, pageData, batchProfile, batchCaps);
    }

    _flushOverlayForActiveStroke(pageData, drawnIdx);

    const activeStroke = state.currentStroke;
    if (activeStroke &&
        state.isDrawing &&
        !state.pendingShape &&
        !state.scribbleMode &&
        activeStroke._pipeline?.hasLookahead?.() &&
        !(activeStroke.lazyString && shouldSuspendPredictionForLazyString(activeStroke.stabilization ?? state.stabilization, viewport.scale))) {
      activeStroke._pipeline.fillBridgePoints(_postFlushBridgeScratch);
      if (_postFlushBridgeScratch.length > 0) {
        drawPredictions(pageData, [], null, _postFlushBridgeScratch, {
          profile: batchProfile,
          caps: batchCaps,
          scale: viewport.scale,
          pressureCtx: activeStroke._pressureNormCtx || null
        });
      }
    }

    _runPostBatchChecks(pageData);
  } finally {
    batch.length = 0;
    resetPointPool();
  }
}

export function cancelFlush() {
  clearLineHoldTimer();
  if (_flushState.rafId !== null) { cancelAnimationFrame(_flushState.rafId); _flushState.rafId = null; }
  _activeBuffer.length = 0;
  _flushState.pageData = null;
  resetPointPool();
}

export function forceFlushNow(pageData) {
  if (_flushState.rafId !== null) { cancelAnimationFrame(_flushState.rafId); _flushState.rafId = null; }
  const batch = _takeBuffer();
  _flushState.pageData = null;
  try {
    if (!pageData || batch.length === 0) return;
    if (!state.currentStroke || !state.isDrawing) return;
    if (state.pendingShape) return;

    const drawnIdx = state.currentStroke._drawnIdx || 0;
    const batchProfile = state.currentStroke._deviceProfile || getDeviceProfile(state.platform?.family);
    const batchCaps = getPenCapabilities();

    for (const rawPoint of batch) {
      if (state.pendingShape) break;
      if (!state.currentStroke || !state.isDrawing) break;
      _processPointerPoint(rawPoint, pageData, batchProfile, batchCaps);
    }

    _flushOverlayForActiveStroke(pageData, drawnIdx);

    if (!state.currentStroke || !state.isDrawing) return;
    checkForScribble(pageData);
  } finally {
    batch.length = 0;
    resetPointPool();
  }
}

export {
  isPredictionSupported,
  drawPredictions
};