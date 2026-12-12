// ============================================================
// TOOLS COMMON — helper condivisi fra tutti i tool:
// orchestrazione Stage 2 (pre-process) + Stage 3 (live-filter) sul tick rAF,
// prediction clear, hold-to-snap forme e scribble.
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
import { resolveStrokeCurveOpts } from '../render/stroke-geometry.js';
import {
  markOverlayDirty,
  shouldRebaseAfterInitialDot,
  trackOverlayDirtyPoints,
  clearActiveOverlayDirtyRect
} from '../render/canvas-overlay.js';
import { releaseHdLiveSurface } from '../render/hd-zoom.js';
import { isPointInsideHdRegion } from '../render/hd-zoom-helpers.js';
import { state, viewport } from '../../shared/core/state.js';
import { on } from '../../shared/core/events.js';
import {
  SHAPE_CAPABLE_TOOLS, isPaperDark
} from '../render/canvas-helpers.js';
import {
  shouldUseDelegatedInk,
  isDelegatedInkReady,
  updateDelegatedInkTrail,
  clearDelegatedInkPresenter
} from '../render/delegated-ink.js';
import { fastHypot, setNonEnumerable } from '../../shared/core/helpers.js';
import {
  getDeviceProfile,
  getPenCapabilities
} from '../platform/profiles/index.js';
import { checkForScribble, drawScribbleSegment } from './scribble.js';
import { trySnapLineDuringDraw, trySnapGeometricShapeDuringDraw } from './shapes/shapes.js';
import { getInkPipelineConfig } from '../ink-engine/pipeline-config.js';
import {
  pushPointsToBatch,
  getPendingBatchPoints,
  scheduleInputFlush,
  cancelInputFlush,
  forceInputFlushNow
} from '../ink-engine/input-buffer.js';
import {
  copyRawAnchorPoint,
  resolvePreprocessDedupThreshold,
  preprocessInputBatch,
  applyLandingHookFix
} from '../ink-engine/preprocess.js';
import { createLiveFilter } from '../ink-engine/live-filter.js';
import { getHoldMoveTolerancePx } from './shapes/line-snap.js';
import {
  getCanvasRect,
  screenPointToPage,
  pagePointToScreen,
  seedLastValidPenPressure
} from './pointer-utils.js';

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

const _preprocessedBatchScratch = [];

function _ensureStrokeLivePipeline(stroke, rawPoint, preloadedProfile = null, preloadedCaps = null, rect = null) {
  const coordSpace = stroke._coordSpace === 'screen' ? 'screen' : 'page';
  if (!stroke._lastRawAcceptedPt) {
    const seedSrc = coordSpace === 'screen'
      ? (stroke._screenPoints?.[0] || rawPoint || (stroke.points?.[0] ? pagePointToScreen(stroke.points[0], rect, {}) : null))
      : (stroke.points?.[0] || rawPoint);
    if (seedSrc) {
      setNonEnumerable(stroke, '_lastRawAcceptedPt', copyRawAnchorPoint({}, seedSrc));
    }
  }
  if (stroke._pipeline) return stroke._pipeline;
  const firstPt = coordSpace === 'screen'
    ? (stroke._screenPoints?.[0] || rawPoint || (stroke.points?.[0] ? pagePointToScreen(stroke.points[0], rect, {}) : null))
    : (stroke.points[0] || rawPoint);
  const committedTarget = coordSpace === 'screen'
    ? (Array.isArray(stroke._screenPoints) ? stroke._screenPoints : null)
    : stroke.points;
  const profile = preloadedProfile || stroke._deviceProfile || getDeviceProfile(state.platform?.family);
  if (!stroke._deviceProfile) {
    setNonEnumerable(stroke, '_deviceProfile', profile);
  }
  const caps = preloadedCaps || getPenCapabilities();
  const filter = createLiveFilter({
    initialPoint: firstPt,
    platform: profile,
    caps,
    pointerType: firstPt.pointerType || 'pen',
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
    coordSpace,
    baseJitterStrength: state.settings?.baseJitterStrength,
    committedPoints: committedTarget
  });
  setNonEnumerable(stroke, '_pipeline', filter);
  return filter;
}

function _appendCommittedPoint(stroke, committedPt, pageData, profile, pipelineCfg, rect = null) {
  const isScreenSpace = stroke._coordSpace === 'screen';
  const stabLevel = stroke.stabilization != null ? stroke.stabilization : (state.stabilization ?? 0);
  const effStab = pipelineCfg?.enableLiveSpatialFilter !== false ? stabLevel : 0;

  let pagePt;
  let holdAnchorX;
  let holdAnchorY;
  let holdTol;

  const physDensity = state.platform?.physicalDensityRatio ?? null;
  if (isScreenSpace) {
    if (!Array.isArray(stroke._screenPoints)) {
      setNonEnumerable(stroke, '_screenPoints', []);
    }
    stroke._screenPoints.push(committedPt);
    pagePt = screenPointToPage(committedPt, rect, {});
    stroke.points.push(pagePt);

    if (applyLandingHookFix(stroke._screenPoints, profile, effStab, {
      enableLandingFix: pipelineCfg ? pipelineCfg.enableLandingFix : true,
      coordSpace: 'screen'
    })) {
      screenPointToPage(stroke._screenPoints[0], rect, stroke.points[0]);
      const p0 = stroke.points[0];
      const p1 = stroke.points[1];
      const p2 = stroke.points[2];
      stroke._pathLen = fastHypot(p1.x - p0.x, p1.y - p0.y) + fastHypot(p2.x - p1.x, p2.y - p1.y);
      stroke._needsOverlayRebase = true;
      invalidateStrokeLiveWidths(stroke);
    }

    holdAnchorX = committedPt.x;
    holdAnchorY = committedPt.y;
    holdTol = getHoldMoveTolerancePx(1.0, profile, physDensity);
  } else {
    pagePt = committedPt;
    stroke.points.push(pagePt);
    if (applyLandingHookFix(stroke.points, profile, effStab, {
      enableLandingFix: pipelineCfg ? pipelineCfg.enableLandingFix : true,
      scale: viewport.scale,
      decoupleZoom: pipelineCfg ? pipelineCfg.decoupleZoom : true
    })) {
      const p0 = stroke.points[0];
      const p1 = stroke.points[1];
      const p2 = stroke.points[2];
      stroke._pathLen = fastHypot(p1.x - p0.x, p1.y - p0.y) + fastHypot(p2.x - p1.x, p2.y - p1.y);
      stroke._needsOverlayRebase = true;
      invalidateStrokeLiveWidths(stroke);
    }

    holdAnchorX = pagePt.x;
    holdAnchorY = pagePt.y;
    holdTol = getHoldMoveTolerancePx(viewport.scale, profile, physDensity);
  }

  if (stroke._pathLen === undefined) stroke._pathLen = 0;
  if (stroke.points.length >= 2) {
    if (stroke._hoverPredSeed) {
      setNonEnumerable(stroke, '_hoverPredSeed', null);
    }
    const prev = stroke.points[stroke.points.length - 2];
    stroke._pathLen += fastHypot(pagePt.x - prev.x, pagePt.y - prev.y);
  }

  // Aggiorna ancora "hold" direttamente in coordinate native dello spazio di filtraggio
  if (stroke._holdAnchorX === undefined) {
    stroke._holdAnchorX = holdAnchorX;
    stroke._holdAnchorY = holdAnchorY;
    stroke._lastMoveTime = performance.now();
  } else {
    const hdx = holdAnchorX - stroke._holdAnchorX;
    const hdy = holdAnchorY - stroke._holdAnchorY;
    if (fastHypot(hdx, hdy) > holdTol) {
      stroke._holdAnchorX = holdAnchorX;
      stroke._holdAnchorY = holdAnchorY;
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

function _processPointerPoint(rawPoint, pageData, preloadedProfile = null, preloadedCaps = null, pipelineCfg = null, rect = null) {
  if (state.pendingShape) return;
  if (!state.currentStroke || !state.isDrawing) return;
  const stroke = state.currentStroke;

  let profile = preloadedProfile || stroke._deviceProfile;
  if (!profile) {
    profile = getDeviceProfile(state.platform?.family);
    setNonEnumerable(stroke, '_deviceProfile', profile);
  }
  const caps = preloadedCaps || getPenCapabilities();
  const filter = _ensureStrokeLivePipeline(stroke, rawPoint, profile, caps, rect);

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
      if (Array.isArray(stroke._screenPoints) && i < stroke._screenPoints.length) {
        stroke._screenPoints[i].pressure = rawPoint.pressure;
      }
    }
    stroke._pendingInitialPressure = false;
    stroke._syntheticPointCount = 0;
    filter.seedInitialPressure(rawPoint.pressure, synCount);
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

  copyRawAnchorPoint(stroke._lastRawAcceptedPt, rawPoint);

  const cfg = pipelineCfg || getInkPipelineConfig();
  const committed = filter.ingestSample(rawPoint, {
    stabilization: stroke.stabilization != null ? stroke.stabilization : state.stabilization,
    pressureSmoothing: stroke.pressureSmoothing != null
      ? stroke.pressureSmoothing
      : (state.pressureSmoothing ?? 0),
    scale: viewport.scale,
    lazyString: stroke.lazyString !== undefined ? !!stroke.lazyString : !!state.lazyString,
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
    baseJitterStrength: state.settings?.baseJitterStrength,
    pipelineConfig: cfg
  });
  if (!committed) return;

  if (Array.isArray(committed)) {
    for (let i = 0; i < committed.length; i++) {
      _appendCommittedPoint(stroke, committed[i], pageData, profile, cfg, rect);
    }
  } else {
    _appendCommittedPoint(stroke, committed, pageData, profile, cfg, rect);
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
    const isCumulHl = stroke.tool === 'highlighter' && !!stroke.cumulativeOverlap;
    oc.style.opacity = (!isCumulHl && opacity < 1.0) ? String(opacity) : '';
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

function _flushOverlayForActiveStroke(pageData, drawnIdx) {
  const stroke = state.currentStroke;
  if (!stroke || !state.isDrawing || state.pendingShape || state.scribbleMode) return;
  const isCumulHl = stroke.tool === 'highlighter' && !!stroke.cumulativeOverlap;
  if (stroke.points.length >= 2) {
    const curveCfg = resolveStrokeCurveOpts(stroke, getInkPipelineConfig());
    const maxRebasePts = (stroke.tool === 'pencil' || isCumulHl) ? 400 : 180;
    const canLiveSplineRebase = drawnIdx > 0 &&
      stroke.points.length <= maxRebasePts &&
      (stroke.tool !== 'highlighter' || isCumulHl) &&
      (!stroke.style || stroke.style === 'solid') &&
      !stroke.isShape &&
      (curveCfg.enableSplineCurves || stroke.tool === 'pencil' || isCumulHl);
    if (stroke._needsOverlayRebase || stroke._initialDotDirty || canLiveSplineRebase) {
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
        applyHighlighterComposite: isCumulHl,
        applyOpacity: isCumulHl,
        offsetX: pageData._hdRegion.x,
        offsetY: pageData._hdRegion.y
      });
      trackOverlayDirtyPoints(stroke, stroke.points, { target: 'hd' });
    } else {
      clearActiveOverlayDirtyRect(pageData, stroke, { target: 'overlay', resetStyles: false });
      const overlayDpr = pageData.overlayDpr || pageData.dpr || 1;
      renderStrokeDot(pageData.overlayCtx, overlayDpr, stroke, inkDark, {
        applyHighlighterComposite: isCumulHl,
        applyOpacity: isCumulHl
      });
      markOverlayDirty(pageData);
      trackOverlayDirtyPoints(stroke, stroke.points, { target: 'overlay' });
    }
    stroke._needsOverlayRebase = shouldRebaseAfterInitialDot(stroke);
  }
}

function _processFlushedBatch(pageData, batch) {
  const stroke = state.currentStroke;
  const drawnIdx = stroke._drawnIdx || 0;
  const batchProfile = stroke._deviceProfile || getDeviceProfile(state.platform?.family);
  const batchCaps = getPenCapabilities();
  const pipelineCfg = getInkPipelineConfig();
  const coordSpace = stroke._coordSpace === 'screen' ? 'screen' : 'page';
  const rect = coordSpace === 'screen'
    ? (pageData?.canvas ? getCanvasRect(pageData.canvas) : (stroke._coordRect || null))
    : null;

  if (!stroke._lastRawAcceptedPt && stroke.points?.length > 0) {
    const seedSrc = coordSpace === 'screen'
      ? (stroke._screenPoints?.length ? stroke._screenPoints[stroke._screenPoints.length - 1] : pagePointToScreen(stroke.points[stroke.points.length - 1], rect, {}))
      : stroke.points[stroke.points.length - 1];
    setNonEnumerable(stroke, '_lastRawAcceptedPt', copyRawAnchorPoint({}, seedSrc));
  }

  const minDist = resolvePreprocessDedupThreshold(batchProfile, batchCaps, {
    scale: viewport.scale,
    decoupleZoom: pipelineCfg.decoupleZoom,
    enableDedup: pipelineCfg.enableDedup,
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
    coordSpace
  });

  const preprocessed = preprocessInputBatch(batch, {
    lastRawAnchor: stroke._lastRawAcceptedPt || null,
    pendingInitialPressure: Boolean(stroke._pendingInitialPressure),
    minDist,
    enableDedup: pipelineCfg.enableDedup,
    enableCentroidMerge: pipelineCfg.enableCentroidMerge,
    out: _preprocessedBatchScratch
  });

  for (let i = 0; i < preprocessed.length; i++) {
    if (state.pendingShape) break;
    if (!state.currentStroke || !state.isDrawing) break;
    _processPointerPoint(preprocessed[i], pageData, batchProfile, batchCaps, pipelineCfg, rect);
  }
  _preprocessedBatchScratch.length = 0;

  _flushOverlayForActiveStroke(pageData, drawnIdx);
}

function _onRafFlushBatch(pageData, batch) {
  if (!pageData || batch.length === 0) return;
  if (!state.currentStroke || !state.isDrawing) return;
  if (state.pendingShape) return;
  clearPredictions(pageData);
  _processFlushedBatch(pageData, batch);

  const stroke = state.currentStroke;
  const presentationArea = pageData.canvas || pageData.wrapper;
  if (stroke &&
      stroke._lastRawPointerEvent &&
      state.settings?.delegatedInk === true &&
      isDelegatedInkReady(presentationArea) &&
      shouldUseDelegatedInk({
        enabled: true,
        tool: stroke.tool,
        scribbleMode: !!state.scribbleMode,
        hasPendingShape: !!state.pendingShape
      })) {
    updateDelegatedInkTrail(stroke._lastRawPointerEvent, {
      enabled: true,
      tool: stroke.tool,
      color: stroke.color,
      strokeWidth: stroke.size,
      widthScale: stroke.widthScale,
      isDarkMode: state.isDarkMode,
      paperColor: state.paperColor,
      scale: viewport.scale || 1.0,
      scribbleMode: !!state.scribbleMode,
      hasPendingShape: !!state.pendingShape,
      presentationArea
    });
  }

  _runPostBatchChecks(pageData);
}

function _onForceFlushBatch(pageData, batch) {
  if (!pageData || batch.length === 0) return;
  if (!state.currentStroke || !state.isDrawing) return;
  if (state.pendingShape) return;
  _processFlushedBatch(pageData, batch);
  if (!state.currentStroke || !state.isDrawing) return;
  checkForScribble(pageData);
}

export function scheduleFlush(pageData) {
  scheduleInputFlush(pageData, _onRafFlushBatch);
}

export function cancelFlush() {
  clearLineHoldTimer();
  cancelInputFlush();
}

export function forceFlushNow(pageData) {
  forceInputFlushNow(pageData, _onForceFlushBatch);
}

on('settings:changed', ({ settings }) => {
  if (settings && !settings.delegatedInk) {
    clearDelegatedInkPresenter();
  }
});

export {
  pushPointsToBatch,
  getPendingBatchPoints,
  isPredictionSupported,
  drawPredictions
};