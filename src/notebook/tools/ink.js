/**
 * @module features/tools/ink
 *
 * TOOL INK — pen / pencil / marker / highlighter unificati.
 */

import { state, viewport } from '../../shared/core/state.js';
import {
  getDeviceProfile,
  getPenCapabilities,
  getStartupDevicePerfTier,
  resolveRelativePhysicalDensity
} from '../platform/profiles/index.js';
import { SHAPE_CAPABLE_TOOLS, isPaperDark, getStrokeBaseSize } from '../render/canvas-helpers.js';
import { emit } from '../../shared/core/events.js';
import { showToast } from '../../shared/ui-components/toast.js';
import {
  drawDotOnly,
  renderFullStroke,
  renderStrokeDot,
  getStrokeSmoothness,
  invalidateStrokeLiveWidths,
  invalidateStrokeRenderVectors
} from '../render/stroke-renderer.js';
import {
  clearOverlay,
  markOverlayDirty,
  shouldRebaseAfterInitialDot,
  trackOverlayDirtyPoints,
  clearCommittedStrokeOverlay
} from '../render/canvas-overlay.js';
import {
  redrawPageCanvas,
  redrawSingleStrokeDirtyRect,
  renderStrokeOntoHdRegion
} from '../render/render.js';
import {
  getStrokeBBox,
  bboxesOverlap,
  mergeDirtyBBox,
  getTextBoxAABB,
  invalidateStrokePacked,
  invalidateStrokeBBox,
  setNonEnumerable,
  DEFAULT_CURVE_INTERPOLATION,
  normalizeCurveInterpolation,
  normalizeCurveTension
} from '../render/stroke-geometry.js';
import { invalidatePageTiles, invalidateTilesForStroke } from '../ink-engine/tile-cache.js';
import { stampStrokeOntoCachedTiles } from '../ink-engine/tile-renderer.js';
import { doesDirtyRectOverlapOtherStrokes, invalidateSpatialIndex } from '../ink-engine/spatial-index.js';
import {
  isSmoothWorkerAvailable,
  isTileWorkerAvailable,
  schedulePostSmoothStrokeInWorker,
  schedulePageTilesInWorker
} from '../render/render-worker-client.js';
import { acquireHdLiveSurface } from '../render/hd-zoom.js';
import { isPointInsideHdRegion } from '../render/hd-zoom-helpers.js';
import { renderPendingShapeOnOverlay } from './shapes/shape-preview.js';
import { clearPredictions, ensurePredictionCanvas } from '../render/prediction.js';
import {
  shouldUseDelegatedInk,
  syncDelegatedInkPresenter,
  isDelegatedInkReady,
  updateDelegatedInkTrail
} from '../render/delegated-ink.js';
import {
  finalizePendingShape, applyAngleSnap,
  detectReleaseShapeOrSymbol, trySnapHighlighter,
  scaleShapePointsFromCenter
} from './shapes/shapes.js';
import {
  getPressureParams,
  cloneInkParams,
  resolvePressureNormalizationContext
} from './ink/pen-style.js';
import {
  shouldSuspendPredictionForLazyString
} from './filters/live-stabilizer.js';
import { getInkPipelineConfig } from '../ink-engine/pipeline-config.js';
import { capturePointerEventBatchToBuffer } from '../ink-engine/input-buffer.js';
import { copyRawAnchorPoint } from '../ink-engine/preprocess.js';
import { createLiveFilter } from '../ink-engine/live-filter.js';
import { consumeHoverPreContactTrail, clearHoverBuffer } from '../ink-engine/hover-buffer.js';
import {
  shouldOffloadPostSmoothing,
  shouldCompactPostStroke,
  compactStrokePointsPostWrite,
  bakePostSmoothedPoints
} from '../ink-engine/post-filter.js';
import { finalizeScribble } from './scribble.js';
import { pushHistory, coalescePostBakeHistory } from '../history/history.js';
import { scheduleSave } from '../../shared/persistence/autosave.js';
import {
  getCanvasCoords,
  getCanvasRect,
  screenPointToPage,
  pagePointToScreen,
  resetLastValidPenPressure,
  seedLastValidPenPressure
} from './pointer-utils.js';
import { fastHypot } from '../../shared/core/helpers.js';
import {
  getPendingBatchPoints, scheduleFlush,
  isPredictionSupported, drawPredictions, clearLineHoldTimer
} from './tool-shared.js';

function _ensureStrokePressureContext(stroke, preloadedParams = null, preloadedCaps = null) {
  const params = preloadedParams || getPressureParams();
  const caps = preloadedCaps || getPenCapabilities();
  const adaptivePressure = state.settings?.adaptivePressure !== false;
  const plat = state.platform.family;
  const sens = params.sensitivity;
  const existing = stroke?._pressureNormCtx;
  if (existing &&
      existing._capsRef === caps &&
      existing.sensitivity === sens &&
      existing.platform === plat &&
      existing.adaptivePressure === adaptivePressure) {
    return existing;
  }
  const resolved = resolvePressureNormalizationContext({
    platform: plat,
    sensitivity: sens,
    hasDynamicPressure: caps.hasDynamicPressure,
    observedPressureMin: caps.pressureMin,
    observedPressureMax: caps.pressureMax,
    adaptivePressure,
    capsRef: caps,
    target: existing || {}
  });
  if (stroke && !existing) {
    setNonEnumerable(stroke, '_pressureNormCtx', resolved);
  }
  return resolved;
}

function _doesDirtyRectOverlapOtherContent(pageData, targetStroke, dirtyRect) {
  if (!pageData || !dirtyRect) return false;
  if (state.scribbleMode && Array.isArray(state.scribbleTargets) && state.scribbleTargets.length > 0) {
    return true;
  }
  if (Array.isArray(state.selectedStrokes) && state.selectedStrokes.length > 0) {
    return true;
  }
  if (doesDirtyRectOverlapOtherStrokes(pageData, targetStroke, dirtyRect)) {
    return true;
  }
  const textBoxes = pageData.textBoxes;
  if (Array.isArray(textBoxes) && textBoxes.length > 0) {
    for (let i = 0; i < textBoxes.length; i++) {
      const tb = textBoxes[i];
      if (!tb) continue;
      if (tb.id === state.editingTextBoxId || tb.id === state._draggingTextBoxId) continue;
      const w = Math.max(80, tb.width || 240);
      const hEst = Math.max(48, tb.height || (tb._layoutCache && tb._layoutCache.height) || 400);
      const aabb = getTextBoxAABB({ ...tb, width: w, height: hEst });
      const tbBox = aabb
        ? { minX: aabb.minX - 8, maxX: aabb.maxX + 8, minY: aabb.minY - 8, maxY: aabb.maxY + 12 }
        : { minX: tb.x - 8, maxX: tb.x + w + 8, minY: tb.y - 8, maxY: tb.y + hEst + 12 };
      if (bboxesOverlap(tbBox, dirtyRect, 0)) return true;
    }
  }
  return false;
}

function _didPostSmoothChangePoints(origPts, smoothedPts, eps = 0.02) {
  if (!Array.isArray(origPts) || !Array.isArray(smoothedPts)) return false;
  if (origPts.length !== smoothedPts.length) return true;
  for (let i = 0; i < origPts.length; i++) {
    const a = origPts[i];
    const b = smoothedPts[i];
    if (!a || !b) return true;
    if (Math.abs(a.x - b.x) > eps || Math.abs(a.y - b.y) > eps) return true;
  }
  return false;
}

function _computeCombinedStrokeDirtyRect(stroke, extraPoints, pad) {
  let dirty = getStrokeBBox(stroke, pad);
  if (Array.isArray(extraPoints) && extraPoints.length > 0) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < extraPoints.length; i++) {
      const p = extraPoints[i];
      if (!p) continue;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if (Number.isFinite(minX)) {
      dirty = mergeDirtyBBox(dirty, minX - pad, maxX + pad, minY - pad, maxY + pad);
    }
  }
  return dirty;
}

export function beginInkStroke(point, pageData = null, rawEvent = null) {
  clearLineHoldTimer();
  resetLastValidPenPressure();
  const hasSyntheticInitial = point.pointerType === 'pen' && !!point._pressureFallback;
  if (point.pointerType === 'pen' && !hasSyntheticInitial) {
    seedLastValidPenPressure(point.pressure);
  }
  const now = performance.now();
  const startProfile = getDeviceProfile(state.platform?.family);
  const startInkParams = getPressureParams();
  const startCaps = getPenCapabilities();
  const startPipelineCfg = getInkPipelineConfig();
  const coordSpace = startPipelineCfg.decoupleZoom !== false ? 'screen' : 'page';
  const rect = pageData?.canvas ? getCanvasRect(pageData.canvas) : null;
  const captureScale = viewport.scale || 1.0;
  const rawWidthScale = state.settings?.screenConstantWidth
    ? Math.round((1 / Math.max(0.25, captureScale)) * 10000) / 10000
    : undefined;
  const widthScale = (rawWidthScale !== undefined && rawWidthScale !== 1) ? rawWidthScale : undefined;

  const initialPt = {
    x: point.x, y: point.y, pressure: point.pressure,
    tiltX: point.tiltX, tiltY: point.tiltY, speed: 0, pointerType: point.pointerType,
    timeStamp: point.timeStamp || 0
  };
  let initialScreenPt = null;
  if (coordSpace === 'screen') {
    if (rawEvent && rect && Number.isFinite(rawEvent.clientX) && Number.isFinite(rawEvent.clientY)) {
      initialScreenPt = {
        x: rawEvent.clientX - rect.left,
        y: rawEvent.clientY - rect.top,
        pressure: point.pressure,
        tiltX: point.tiltX || 0,
        tiltY: point.tiltY || 0,
        speed: 0,
        pointerType: point.pointerType,
        timeStamp: point.timeStamp || 0
      };
    } else {
      initialScreenPt = pagePointToScreen(initialPt, rect, {});
    }
  }
  const points = [initialPt];
  const screenPoints = coordSpace === 'screen' ? [initialScreenPt] : null;
  const liveFilter = createLiveFilter({
    initialPoint: initialScreenPt || point,
    platform: startProfile,
    caps: startCaps,
    pointerType: point.pointerType,
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
    coordSpace,
    baseJitterStrength: state.settings?.baseJitterStrength,
    committedPoints: screenPoints || points
  });

  const curveInterpolation = normalizeCurveInterpolation(state.settings?.curveInterpolation);
  const curveTension = curveInterpolation === 'cardinal'
    ? normalizeCurveTension(state.settings?.curveTension)
    : undefined;

  const supportsOverlap = state.activeTool === 'pencil' || state.activeTool === 'highlighter';
  const cumulativeOverlap = supportsOverlap
    ? (state.cumulativeOverlap == null ? (state.activeTool === 'pencil') : Boolean(state.cumulativeOverlap))
    : false;

  state.currentStroke = {
    tool: state.activeTool,
    color: state.currentColor,
    size: state.strokeWidth,
    opacity: state.currentOpacity != null ? state.currentOpacity : 1.0,
    style: state.currentStyle || 'solid',
    ...(cumulativeOverlap ? { cumulativeOverlap: true } : {}),
    stabilization: state.stabilization,
    lazyString: !!state.lazyString,
    pressureSmoothing: state.pressureSmoothing ?? 0,
    smoothing: state.smoothing,
    smoothingAlgorithm: state.smoothingAlgorithm || 'auto',
    ...(curveInterpolation !== DEFAULT_CURVE_INTERPOLATION ? { curveInterpolation } : {}),
    ...(curveTension !== undefined ? { curveTension } : {}),
    captureScale,
    ...(widthScale !== undefined ? { widthScale } : {}),
    inkParams: cloneInkParams(startInkParams),
    startTime: now,
    _lastMoveTime: now,
    _holdAnchorX: initialScreenPt ? initialScreenPt.x : point.x,
    _holdAnchorY: initialScreenPt ? initialScreenPt.y : point.y,
    _pendingInitialPressure: hasSyntheticInitial,
    _hasSeenRealPressure: point.pointerType === 'pen' && !hasSyntheticInitial,
    _syntheticPointCount: hasSyntheticInitial ? 1 : 0,
    _needsOverlayRebase: false,
    _drawnIdx: 0,
    _lastSnapCheck: 0,
    points
  };
  const hoverPredEnabled = Boolean(
    pageData &&
    point.pointerType === 'pen' &&
    !state.scribbleMode &&
    startPipelineCfg.enablePrediction &&
    startPipelineCfg.enableHoverPrediction
  );
  const hoverTrail = hoverPredEnabled
    ? consumeHoverPreContactTrail(point, pageData.index, {
        scale: captureScale,
        relPhys: resolveRelativePhysicalDensity(
          startProfile.family,
          state.platform?.physicalDensityRatio ?? null
        )
      })
    : (clearHoverBuffer(), null);

  setNonEnumerable(state.currentStroke, '_deviceProfile', startProfile);
  setNonEnumerable(state.currentStroke, '_coordSpace', coordSpace);
  setNonEnumerable(state.currentStroke, '_coordRect', rect);
  setNonEnumerable(state.currentStroke, '_screenPoints', screenPoints);
  setNonEnumerable(state.currentStroke, '_pipeline', liveFilter);
  setNonEnumerable(state.currentStroke, '_lastRawAcceptedPt', copyRawAnchorPoint({}, initialScreenPt || initialPt));
  setNonEnumerable(state.currentStroke, '_lastRawPointerEvent', rawEvent || null);
  setNonEnumerable(
    state.currentStroke,
    '_hoverPredSeed',
    Array.isArray(hoverTrail) && hoverTrail.length >= 2 ? hoverTrail : null
  );
  const startPressureCtx = _ensureStrokePressureContext(state.currentStroke, startInkParams, startCaps);

  const presentationArea = pageData ? (pageData.canvas || pageData.wrapper) : null;
  const delegatedWanted = Boolean(
    pageData &&
    point.pointerType === 'pen' &&
    state.settings?.delegatedInk === true &&
    shouldUseDelegatedInk({
      enabled: true,
      tool: state.activeTool,
      scribbleMode: !!state.scribbleMode,
      hasPendingShape: !!state.pendingShape
    })
  );
  if (delegatedWanted && presentationArea) {
    syncDelegatedInkPresenter(presentationArea, { enabled: true });
    if (rawEvent && isDelegatedInkReady(presentationArea)) {
      updateDelegatedInkTrail(rawEvent, {
        enabled: true,
        tool: state.activeTool,
        color: state.currentColor,
        strokeWidth: state.strokeWidth,
        widthScale,
        isDarkMode: state.isDarkMode,
        paperColor: state.paperColor,
        scale: viewport.scale || 1.0,
        scribbleMode: !!state.scribbleMode,
        hasPendingShape: !!state.pendingShape,
        presentationArea
      });
    }
  }
  const delegatedReady = delegatedWanted && isDelegatedInkReady(presentationArea);

  if (!delegatedReady && pageData && point.pointerType === 'pen' && !state.scribbleMode && startPipelineCfg.enablePrediction) {
    ensurePredictionCanvas(pageData, { profile: startProfile, caps: startCaps });
    const seed = state.currentStroke._hoverPredSeed;
    if (seed && seed.length >= 2 &&
        !(state.lazyString && shouldSuspendPredictionForLazyString(state.stabilization, viewport.scale, state.platform?.family))) {
      const rect = getCanvasRect(pageData.canvas);
      drawPredictions(pageData, [], rect, [], {
        profile: startProfile,
        caps: startCaps,
        pressureCtx: startPressureCtx,
        scale: viewport.scale,
        hoverTrail: seed
      });
    }
  }

  if (pageData && pageData.overlayCtx) {
    const stroke = state.currentStroke;
    const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
    const isCumulHl = stroke.tool === 'highlighter' && !!stroke.cumulativeOverlap;
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    const hdLive = (pageData._hdCtx && pageData._hdRegion && isPointInsideHdRegion(point, pageData._hdRegion, -2))
      ? acquireHdLiveSurface(pageData)
      : null;

    if (hdLive && hdLive.ctx && hdLive.canvas) {
      stroke._useHdLive = true;
      hdLive.canvas.style.opacity = (!isCumulHl && opacity < 1.0) ? String(opacity) : '';
      hdLive.canvas.style.mixBlendMode = stroke.tool === 'highlighter'
        ? (state.isDarkMode ? 'screen' : 'multiply')
        : '';
      renderStrokeDot(hdLive.ctx, hdLive.region.dpr, stroke, inkDark, {
        applyHighlighterComposite: isCumulHl,
        applyOpacity: isCumulHl,
        offsetX: hdLive.region.x,
        offsetY: hdLive.region.y
      });
      trackOverlayDirtyPoints(stroke, stroke.points, { target: 'hd' });
    } else {
      stroke._useHdLive = false;
      const oc = pageData.overlayCanvas;
      if (oc) {
        oc.style.opacity = (!isCumulHl && opacity < 1.0) ? String(opacity) : '';
        oc.style.mixBlendMode = stroke.tool === 'highlighter'
          ? (state.isDarkMode ? 'screen' : 'multiply')
          : '';
      }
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

export function moveInkStroke(pageData, e) {
  if (state.pendingShape) {
    const rawPoint = getCanvasCoords(e, pageData.canvas);
    const ps = state.pendingShape;
    if (Array.isArray(ps.basePoints) && ps.center && ps.holdAnchor) {
      const dragDeadzone = 10 / Math.max(0.25, viewport.scale);
      const dragDist = Math.hypot(rawPoint.x - ps.holdAnchor.x, rawPoint.y - ps.holdAnchor.y);
      if (dragDist >= dragDeadzone) {
        const baseR = Math.max(12, Math.hypot(ps.holdAnchor.x - ps.center.x, ps.holdAnchor.y - ps.center.y));
        const currR = Math.hypot(rawPoint.x - ps.center.x, rawPoint.y - ps.center.y);
        const factor = Math.max(0.25, Math.min(4.0, currR / baseR));
        ps.points = scaleShapePointsFromCenter(ps.basePoints, ps.center, factor);
        clearOverlay(pageData);
        renderPendingShapeOnOverlay(pageData);
      }
      return;
    }
    if (ps.start && ps.end) {
      if (ps.activeHandle === 'end') {
        const snapRes = applyAngleSnap(ps.start, rawPoint, ps._snapAxis, ps._snapRejected);
        ps.end = { x: snapRes.x, y: snapRes.y, pressure: 0.5 };
        ps._snapAxis = snapRes.axis;
        ps._snapRejected = snapRes.rejected;
      } else {
        const snapRes = applyAngleSnap(ps.end, rawPoint, ps._snapAxis, ps._snapRejected);
        ps.start = { x: snapRes.x, y: snapRes.y, pressure: 0.5 };
        ps._snapAxis = snapRes.axis;
        ps._snapRejected = snapRes.rejected;
      }
      clearOverlay(pageData);
      renderPendingShapeOnOverlay(pageData);
    }
    return;
  }

  const stroke = state.currentStroke;
  if (!stroke) return;
  setNonEnumerable(stroke, '_lastRawPointerEvent', e);

  let cachedProfile = stroke._deviceProfile || null;
  if (!cachedProfile) {
    cachedProfile = getDeviceProfile(state.platform?.family);
    setNonEnumerable(stroke, '_deviceProfile', cachedProfile);
  }
  const cachedCaps = getPenCapabilities();
  const cachedPressureCtx = _ensureStrokePressureContext(stroke, null, cachedCaps);

  const coordSpace = stroke._coordSpace === 'screen' ? 'screen' : 'page';

  // STAGE 1: cattura coalesced puramente sincrona nel buffer rAF (zero dedup o filtri su pointermove)
  const queuedCount = capturePointerEventBatchToBuffer(e, pageData.canvas, {
    fallbackPointerType: e.pointerType,
    pressureCtx: cachedPressureCtx,
    coordSpace,
    onPoint: (pt) => {
      if (pt.pointerType === 'pen' && !pt._pressureFallback) {
        stroke._hasSeenRealPressure = true;
      }
    }
  });
  if (queuedCount > 0) {
    scheduleFlush(pageData);
  }

  if (e.pointerType === 'pen' && !state.scribbleMode) {
    const pipelineCfg = getInkPipelineConfig();
    const presentationArea = pageData.canvas || pageData.wrapper;
    const delegatedWanted = state.settings?.delegatedInk === true && shouldUseDelegatedInk({
      enabled: true,
      tool: stroke.tool,
      scribbleMode: !!state.scribbleMode,
      hasPendingShape: !!state.pendingShape
    });
    if (delegatedWanted && presentationArea) {
      syncDelegatedInkPresenter(presentationArea, { enabled: true });
      if (isDelegatedInkReady(presentationArea)) {
        if (pageData._lastPredBBox) {
          clearPredictions(pageData);
        }
        return;
      }
    }

    if (!pipelineCfg.enablePrediction ||
        (state.lazyString && shouldSuspendPredictionForLazyString(state.stabilization, viewport.scale, state.platform?.family))) {
      if (pageData._lastPredBBox) {
        clearPredictions(pageData);
      }
      return;
    }

    const predicted = isPredictionSupported(e) ? e.getPredictedEvents() : null;
    const bridgePoints = getPendingBatchPoints();
    const latestStrokePt = stroke.points?.length
      ? stroke.points[stroke.points.length - 1]
      : null;
    const rect = getCanvasRect(pageData.canvas);
    const hasPredicted = Array.isArray(predicted) && predicted.length > 0;
    let hasVisibleBridge = false;
    if (bridgePoints.length > 0 && latestStrokePt) {
      if (bridgePoints.length >= 2) {
        hasVisibleBridge = true;
      } else if (coordSpace === 'screen') {
        const lastBridge = bridgePoints[bridgePoints.length - 1];
        const refScreen = stroke._screenPoints?.length
          ? stroke._screenPoints[stroke._screenPoints.length - 1]
          : null;
        const refX = refScreen ? refScreen.x : (latestStrokePt.x / (rect?.scaleX || 1));
        const refY = refScreen ? refScreen.y : (latestStrokePt.y / (rect?.scaleY || 1));
        hasVisibleBridge = fastHypot(lastBridge.x - refX, lastBridge.y - refY) >= 0.75;
      } else {
        hasVisibleBridge = fastHypot(
          bridgePoints[bridgePoints.length - 1].x - latestStrokePt.x,
          bridgePoints[bridgePoints.length - 1].y - latestStrokePt.y
        ) >= (0.75 / Math.max(0.5, viewport.scale || 1.0));
      }
    }
    const activeHoverSeed = (stroke.points.length < 3 && pipelineCfg.enableHoverPrediction && stroke._hoverPredSeed)
      ? stroke._hoverPredSeed
      : null;
    if (hasPredicted || hasVisibleBridge || activeHoverSeed) {
      drawPredictions(pageData, hasPredicted ? predicted : [], rect, bridgePoints, {
        profile: cachedProfile,
        caps: cachedCaps,
        pressureCtx: cachedPressureCtx,
        scale: viewport.scale,
        hoverTrail: activeHoverSeed,
        bridgeCoordSpace: coordSpace
      });
    } else if (pageData._lastPredBBox) {
      clearPredictions(pageData);
    }
  }
}

export function endInkStroke(pageData) {
  clearLineHoldTimer();

  if (!pageData || !pageData.canvas) {
    state.currentStroke = null;
    return 'aborted';
  }

  if (state.pendingShape) {
    finalizePendingShape();
    return 'pendingShape';
  }

  if (state.scribbleMode) {
    finalizeScribble(pageData);
    state.currentStroke = null;
    return 'scribble';
  }

  if (!state.currentStroke || state.currentStroke.points.length < 1) {
    state.currentStroke = null;
    return 'empty';
  }

  const stroke = state.currentStroke;
  setNonEnumerable(stroke, '_lastRawPointerEvent', null);
  setNonEnumerable(stroke, '_hoverPredSeed', null);
  let pts = stroke.points;
  const pipelineCfg = getInkPipelineConfig();

  if (stroke._pipeline && typeof stroke._pipeline.flushPending === 'function') {
    const isScreenSpace = stroke._coordSpace === 'screen';
    const lastCommittedForFlush = isScreenSpace && stroke._screenPoints?.length
      ? stroke._screenPoints[stroke._screenPoints.length - 1]
      : pts[pts.length - 1];
    const flushedPts = stroke._pipeline.flushPending({
      lazyString: Boolean(stroke.lazyString),
      stabilization: stroke.stabilization != null ? stroke.stabilization : state.stabilization,
      scale: viewport.scale,
      decoupleZoom: pipelineCfg.decoupleZoom,
      physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
      lastCommittedPoint: lastCommittedForFlush,
      pipelineConfig: pipelineCfg
    });
    if (flushedPts.length > 0) {
      const rect = isScreenSpace
        ? (pageData?.canvas ? getCanvasRect(pageData.canvas) : (stroke._coordRect || null))
        : null;
      for (let i = 0; i < flushedPts.length; i++) {
        pts.push(isScreenSpace ? screenPointToPage(flushedPts[i], rect, {}) : flushedPts[i]);
      }
    }
    setNonEnumerable(stroke, '_pipeline', null);
  }
  setNonEnumerable(stroke, '_screenPoints', null);
  setNonEnumerable(stroke, '_coordRect', null);

  const extraStrokes = [];
  let snapped = false;
  if (pts.length > 2) {
    if (state.activeTool === 'highlighter') {
      if (state.snapShapes && trySnapHighlighter(stroke)) {
        showToast('Evidenziatore raddrizzato', '🖍️');
        snapped = true;
      }
    } else if (SHAPE_CAPABLE_TOOLS.includes(state.activeTool)) {
      if (detectReleaseShapeOrSymbol(stroke, pageData, extraStrokes)) {
        snapped = true;
      }
    }
  }

  const shouldOffloadSmooth = shouldOffloadPostSmoothing(stroke, {
    snapped,
    smoothness: getStrokeSmoothness(stroke),
    isWorkerAvailable: isSmoothWorkerAvailable(),
    enablePostSmoothing: pipelineCfg.enablePostSmoothing,
    enableDiagonalWobbleFilter: pipelineCfg.enableDiagonalWobbleFilter,
    platformFamily: state.platform?.family,
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null
  });

  if (!shouldOffloadSmooth && shouldCompactPostStroke(stroke, {
    snapped,
    enablePostCompaction: pipelineCfg.enablePostCompaction
  })) {
    const compactedPts = compactStrokePointsPostWrite(pts, {
      captureScale: stroke.captureScale || 1.0
    });
    if (compactedPts !== pts) {
      stroke.points = compactedPts;
      pts = compactedPts;
      invalidateStrokeBBox(stroke);
    }
  }

  if (shouldOffloadSmooth) {
    setNonEnumerable(stroke, '_postSmoothPending', true);
  }

  const prewarmInkDark = isPaperDark(state.isDarkMode, state.paperColor);
  const perfTier = getStartupDevicePerfTier();
  const canStampDirectly =
    !shouldOffloadSmooth &&
    !snapped &&
    extraStrokes.length === 0 &&
    stroke.tool !== 'highlighter';

  pageData.strokes.push(stroke);
  if (canStampDirectly) {
    stampStrokeOntoCachedTiles(pageData, stroke, {
      inkDark: prewarmInkDark,
      perfTier
    });
  } else {
    invalidateTilesForStroke(pageData, stroke);
  }
  for (let i = 0; i < extraStrokes.length; i++) {
    pageData.strokes.push(extraStrokes[i]);
    invalidateTilesForStroke(pageData, extraStrokes[i]);
  }
  _renderFinalStroke(pageData, stroke, snapped);
  for (let i = 0; i < extraStrokes.length; i++) {
    _renderFinalStroke(pageData, extraStrokes[i], true);
  }
  if (!state.pendingShape && !(state.selectedStrokes && state.selectedStrokes.length > 0)) {
    clearCommittedStrokeOverlay(pageData, stroke, extraStrokes);
  }
  clearPredictions(pageData, true);
  scheduleSave({ pageId: pageData.pageId });
  pushHistory();
  emit('ink:color-used', { color: stroke.color, tool: stroke.tool });
  state.currentStroke = null;

  _flushDeferredSmoothRepaints(pageData);

  const scheduleTileRebuild = (targetInkDark) => {
    const hd = pageData._hdRegion;
    schedulePageTilesInWorker(pageData, {
      visibleRect: hd || null,
      includePrefetchRing: true,
      inkDark: targetInkDark,
      delayMs: 550
    });
  };

  if (shouldOffloadSmooth) {
    const origLen = pts.length;
    const origX0 = pts[0].x;
    const origY0 = pts[0].y;
    schedulePostSmoothStrokeInWorker(stroke).then((res) => {
      setNonEnumerable(stroke, '_postSmoothPending', false);
      if (!pageData || !Array.isArray(pageData.strokes) || !pageData.strokes.includes(stroke)) return;
      if (!stroke.points || stroke.points.length !== origLen) return;
      if (stroke.points[0]?.x !== origX0 || stroke.points[0]?.y !== origY0) return;

      const origPts = stroke.points;
      const hasValidSmoothed = Boolean(res && Array.isArray(res.points) && res.points.length > 0);
      const smoothedCandidate = hasValidSmoothed ? res.points : origPts;
      const geomChanged = hasValidSmoothed && _didPostSmoothChangePoints(origPts, smoothedCandidate);
      const pad = Math.max(28, Math.ceil(getStrokeBaseSize(stroke) * 4 + 14));
      const dirtyRect = geomChanged ? _computeCombinedStrokeDirtyRect(stroke, smoothedCandidate, pad) : null;

      const compactCfg = getInkPipelineConfig();
      bakePostSmoothedPoints(stroke, smoothedCandidate, {
        enablePostCompaction: compactCfg.enablePostCompaction
      });
      invalidateStrokeBBox(stroke);
      invalidateStrokePacked(stroke);
      invalidateStrokeLiveWidths(stroke);
      invalidateStrokeRenderVectors(stroke);
      invalidateSpatialIndex(pageData);

      if (geomChanged) {
        if (dirtyRect) {
          invalidatePageTiles(pageData, dirtyRect);
        } else {
          invalidateTilesForStroke(pageData, stroke);
        }
        if (dirtyRect && pageData.ctx && pageData.canvas) {
          _applyOrDeferSmoothRepaint(pageData, stroke, dirtyRect);
        }
      }
      scheduleSave({ pageId: pageData.pageId });
      coalescePostBakeHistory(pageData.pageId);
      scheduleTileRebuild(isPaperDark(state.isDarkMode, state.paperColor));
    }).catch(() => {
      setNonEnumerable(stroke, '_postSmoothPending', false);
      if (pageData && Array.isArray(pageData.strokes) && pageData.strokes.includes(stroke)) {
        if (!stroke.postBaked && shouldCompactPostStroke(stroke, {
          snapped,
          enablePostCompaction: getInkPipelineConfig().enablePostCompaction
        })) {
          const compacted = compactStrokePointsPostWrite(stroke.points, {
            captureScale: stroke.captureScale || 1.0
          });
          if (compacted !== stroke.points) {
            stroke.points = compacted;
            invalidateStrokeBBox(stroke);
            invalidateStrokePacked(stroke);
            invalidateStrokeLiveWidths(stroke);
            invalidateStrokeRenderVectors(stroke);
            invalidateSpatialIndex(pageData);
            scheduleSave({ pageId: pageData.pageId });
            coalescePostBakeHistory(pageData.pageId);
          }
        }
        scheduleTileRebuild(isPaperDark(state.isDarkMode, state.paperColor));
      }
    });
  } else {
    scheduleTileRebuild(prewarmInkDark);
  }

  return 'ink';
}

function _runSmoothRepaint(pageData, stroke, dirtyRect) {
  if (!pageData || !pageData.ctx || !pageData.canvas) return;
  if (_doesDirtyRectOverlapOtherContent(pageData, stroke, dirtyRect)) {
    redrawPageCanvas(pageData, state.isDarkMode, { dirtyRect, skipCacheBuild: isTileWorkerAvailable() });
  } else {
    redrawSingleStrokeDirtyRect(pageData, stroke, dirtyRect, state.isDarkMode);
  }
}

function _flushDeferredSmoothRepaints(pageData) {
  const pending = pageData?._pendingSmoothRepaints;
  if (!Array.isArray(pending) || pending.length === 0) return;
  if (state.isDrawing || state.currentStroke) return;
  const batch = pending.splice(0, pending.length);
  for (let i = 0; i < batch.length; i++) {
    const item = batch[i];
    if (item && item.stroke && item.dirtyRect) {
      _runSmoothRepaint(pageData, item.stroke, item.dirtyRect);
    }
  }
}

function _applyOrDeferSmoothRepaint(pageData, stroke, dirtyRect) {
  if (state.isDrawing || state.currentStroke) {
    let pending = pageData._pendingSmoothRepaints;
    if (!Array.isArray(pending)) {
      pending = [];
      setNonEnumerable(pageData, '_pendingSmoothRepaints', pending);
    }
    pending.push({ stroke, dirtyRect });
    setTimeout(() => _flushDeferredSmoothRepaints(pageData), 250);
    return;
  }
  _runSmoothRepaint(pageData, stroke, dirtyRect);
}

function _renderFinalStroke(pageData, stroke, _snapped) {
  if (pageData.overlayCanvas) {
    pageData.overlayCanvas.style.opacity = '';
    pageData.overlayCanvas.style.mixBlendMode = '';
  }

  const inkDark = isPaperDark(state.isDarkMode, state.paperColor);

  if (stroke.tool === 'highlighter' && pageData.ctx && pageData.canvas) {
    const pad = Math.max(28, Math.ceil(getStrokeBaseSize(stroke) * 4 + 14));
    const dirtyRect = getStrokeBBox(stroke, pad);
    if (dirtyRect && _doesDirtyRectOverlapOtherContent(pageData, stroke, dirtyRect)) {
      redrawPageCanvas(pageData, state.isDarkMode, { dirtyRect, skipCacheBuild: isTileWorkerAvailable() });
      return;
    }
  }

  // Disegno diretto sul canvas principale in un'unica passata immediata
  // (popola anche _renderVectorsCache riusabile sul layer HD); la rasterizzazione
  // asincrona delle tile avviene in background su render.worker.js dopo pointerup.
  const pctx = pageData.ctx;
  const dpr = pageData.dpr || 1;
  if (pctx) {
    pctx.save();
    pctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (stroke.points.length === 1) {
      drawDotOnly(pageData, stroke);
    } else {
      renderFullStroke(pctx, stroke, inkDark);
    }
    pctx.restore();
  }
  if (pageData._hdCtx && pageData._hdRegion) {
    renderStrokeOntoHdRegion(pageData, stroke, state.isDarkMode);
  }
}