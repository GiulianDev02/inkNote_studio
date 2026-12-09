/**
 * @module features/tools/ink
 *
 * TOOL INK — pen / pencil / marker / highlighter unificati.
 */

import { state, viewport } from '../../shared/core/state.js';
import {
  getDeviceProfile,
  getPenCapabilities,
  getAdaptiveSampleBudget
} from '../platform/profiles/index.js';
import { SHAPE_CAPABLE_TOOLS, isPaperDark, sliderToBaseSize } from '../render/canvas-helpers.js';
import { emit } from '../../shared/core/events.js';
import { showToast } from '../../shared/ui-components/toast.js';
import {
  drawDotOnly,
  renderFullStroke,
  renderStrokeDot,
  getStrokeSmoothness,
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
  getRawStrokeBBox,
  bboxesOverlap,
  mergeDirtyBBox,
  getTextBoxAABB,
  invalidateStrokeBBox,
  invalidateStrokePacked,
  setNonEnumerable
} from '../render/stroke-geometry.js';
import { invalidateStrokeBitmap } from '../render/stroke-cache.js';
import { invalidatePageTiles, invalidateTilesForStroke } from '../ink-engine/tile-cache.js';
import {
  isSmoothWorkerAvailable,
  schedulePostSmoothStrokeInWorker,
  schedulePageTilesInWorker
} from '../render/render-worker-client.js';
import { acquireHdLiveSurface } from '../render/hd-zoom.js';
import { isPointInsideHdRegion } from '../render/hd-zoom-helpers.js';
import { renderPendingShapeOnOverlay } from './shapes/shape-preview.js';
import { clearPredictions } from '../render/prediction.js';
import {
  finalizePendingShape, applyAngleSnap,
  detectReleaseShapeOrSymbol, trySnapHighlighter,
  scaleShapePointsFromCenter
} from './shapes/shapes.js';
import {
  getPressureParams,
  cloneInkParams,
  createPressureSmoother,
  createTiltSmoother,
  resolvePressureNormalizationContext
} from './ink/pen-style.js';
import {
  getZoomAwareDedupMinDistPx,
  getHardOverlapDistPx,
  dedupOrMergeSample
} from './filters/dedup.js';
import {
  createStrokeStabilizer,
  shouldSuspendPredictionForLazyString
} from './filters/live-stabilizer.js';
import { applyBaseGaussianFilterInPlace } from './filters/post-smoothing.js';
import { createLiveInkPipeline } from '../ink-engine/live-pipeline.js';
import { finalizeScribble } from './scribble.js';
import { pushHistory } from '../history/history.js';
import { scheduleSave } from '../../shared/persistence/autosave.js';
import {
  getCanvasCoords, getCanvasRect, resetLastValidPenPressure, seedLastValidPenPressure
} from './pointer-utils.js';
import { fastHypot } from '../../shared/core/helpers.js';
import {
  pushPointsToBatch, getPendingBatchPoints, scheduleFlush,
  isPredictionSupported, drawPredictions, clearLineHoldTimer
} from './tool-shared.js';
import { extractPointerEventsBatch } from './raw-pointer-helpers.js';

const _moveBridgeScratch = [];

let _cachedMoveBudget = null;
let _cachedMoveBudgetProfile = null;
let _cachedMoveBudgetCaps = null;
let _cachedMoveBudgetScale = NaN;
let _cachedMoveBudgetDpr = NaN;

function _getCachedMoveBudget(profile, caps, scale, dpr) {
  if (!_cachedMoveBudget ||
      _cachedMoveBudgetProfile !== profile ||
      _cachedMoveBudgetCaps !== caps ||
      _cachedMoveBudgetScale !== scale ||
      _cachedMoveBudgetDpr !== dpr) {
    _cachedMoveBudget = getAdaptiveSampleBudget({ profile, caps, scale, dpr });
    _cachedMoveBudgetProfile = profile;
    _cachedMoveBudgetCaps = caps;
    _cachedMoveBudgetScale = scale;
    _cachedMoveBudgetDpr = dpr;
  }
  return _cachedMoveBudget;
}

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
  const strokes = pageData.strokes;
  if (Array.isArray(strokes)) {
    for (let i = 0; i < strokes.length; i++) {
      const s = strokes[i];
      if (!s || s === targetStroke) continue;
      const raw = getRawStrokeBBox(s);
      if (!raw) continue;
      const baseSize = sliderToBaseSize(s.size);
      const pad = s.tool === 'highlighter'
        ? Math.max(24, baseSize * 2.5 + 10)
        : Math.max(20, baseSize * 2 + 12);
      if (bboxesOverlap(raw, dirtyRect, pad)) return true;
    }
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

export function beginInkStroke(point, pageData = null) {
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
  const initialPt = {
    x: point.x, y: point.y, pressure: point.pressure,
    tiltX: point.tiltX, tiltY: point.tiltY, speed: 0, pointerType: point.pointerType,
    timeStamp: point.timeStamp || 0
  };
  const points = [initialPt];
  const pressureSmoother = createPressureSmoother(initialPt.pressure, {
    initialTimeStamp: initialPt.timeStamp,
    dtMsHint: startCaps.pointerMedianDtMs || startCaps.frameMedianDtMs
  });
  const tiltSmoother = createTiltSmoother(initialPt.tiltX, initialPt.tiltY, {
    initialTimeStamp: initialPt.timeStamp,
    dtMsHint: startCaps.pointerMedianDtMs || startCaps.frameMedianDtMs
  });
  const stabilizer = createStrokeStabilizer(initialPt, {
    platform: startProfile,
    dtMsHint: startCaps.pointerMedianDtMs || startCaps.frameMedianDtMs
  });
  const pipeline = createLiveInkPipeline({
    initialPoint: point,
    platform: startProfile,
    caps: startCaps,
    pointerType: point.pointerType,
    stabilizer,
    pressureSmoother,
    tiltSmoother,
    committedPoints: points
  });

  state.currentStroke = {
    tool: state.activeTool,
    color: state.currentColor,
    size: state.strokeWidth,
    opacity: state.currentOpacity != null ? state.currentOpacity : 1.0,
    style: state.currentStyle || 'solid',
    stabilization: state.stabilization,
    lazyString: !!state.lazyString,
    pressureSmoothing: state.pressureSmoothing ?? 0,
    smoothing: state.smoothing,
    smoothingAlgorithm: state.smoothingAlgorithm || 'auto',
    captureScale: viewport.scale || 1.0,
    inkParams: cloneInkParams(startInkParams),
    startTime: now,
    _lastMoveTime: now,
    _holdAnchorX: point.x,
    _holdAnchorY: point.y,
    _pendingInitialPressure: hasSyntheticInitial,
    _hasSeenRealPressure: point.pointerType === 'pen' && !hasSyntheticInitial,
    _syntheticPointCount: hasSyntheticInitial ? 1 : 0,
    _needsOverlayRebase: false,
    _pressureSmoother: pressureSmoother,
    _tiltSmoother: tiltSmoother,
    _stabilizer: stabilizer,
    _drawnIdx: 0,
    _lastSnapCheck: 0,
    points
  };
  setNonEnumerable(state.currentStroke, '_deviceProfile', startProfile);
  setNonEnumerable(state.currentStroke, '_pipeline', pipeline);
  setNonEnumerable(state.currentStroke, '_liveMicroSmoothed', false);
  _ensureStrokePressureContext(state.currentStroke, startInkParams, startCaps);

  if (pageData && pageData.overlayCtx) {
    const stroke = state.currentStroke;
    const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    const hdLive = (pageData._hdCtx && pageData._hdRegion && isPointInsideHdRegion(point, pageData._hdRegion, -2))
      ? acquireHdLiveSurface(pageData)
      : null;

    if (hdLive && hdLive.ctx && hdLive.canvas) {
      stroke._useHdLive = true;
      hdLive.canvas.style.opacity = opacity < 1.0 ? String(opacity) : '';
      hdLive.canvas.style.mixBlendMode = stroke.tool === 'highlighter'
        ? (state.isDarkMode ? 'screen' : 'multiply')
        : '';
      renderStrokeDot(hdLive.ctx, hdLive.region.dpr, stroke, inkDark, {
        applyHighlighterComposite: false,
        applyOpacity: false,
        offsetX: hdLive.region.x,
        offsetY: hdLive.region.y
      });
      trackOverlayDirtyPoints(stroke, stroke.points, { target: 'hd' });
    } else {
      stroke._useHdLive = false;
      const oc = pageData.overlayCanvas;
      if (oc) {
        oc.style.opacity = opacity < 1.0 ? String(opacity) : '';
        oc.style.mixBlendMode = stroke.tool === 'highlighter'
          ? (state.isDarkMode ? 'screen' : 'multiply')
          : '';
      }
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

  if (!state.currentStroke) return;
  const events = extractPointerEventsBatch(e);

  let cachedProfile = state.currentStroke._deviceProfile || null;
  let cachedCaps = null;
  let cachedPressureCtx = null;

  if (events.length > 0) {
    if (!cachedProfile) {
      cachedProfile = getDeviceProfile(state.platform?.family);
      setNonEnumerable(state.currentStroke, '_deviceProfile', cachedProfile);
    }
    cachedCaps = getPenCapabilities();
    const zoomMinDist = getZoomAwareDedupMinDistPx(cachedProfile, {
      refreshTier: cachedCaps.refreshTier,
      scale: viewport.scale
    });
    const budget = _getCachedMoveBudget(
      cachedProfile,
      cachedCaps,
      viewport.scale,
      pageData?.dpr || state.platform?.dpr || 1
    );
    const stabLevel = state.currentStroke.stabilization != null
      ? state.currentStroke.stabilization
      : (state.stabilization ?? 0.30);
    const minDist = (stabLevel >= 0.005 || budget.perfTier === 'low')
      ? Math.max(zoomMinDist, Math.min(viewport.scale < 1.0 ? 1.65 : 0.95, budget.minStepPagePx * 0.78))
      : zoomMinDist;
    const hardMinDist = getHardOverlapDistPx(minDist);

    const strokePts = state.currentStroke.points;
    const lastStrokePt = strokePts && strokePts.length > 0 ? strokePts[strokePts.length - 1] : null;
    const pending = getPendingBatchPoints();
    cachedPressureCtx = _ensureStrokePressureContext(state.currentStroke, null, cachedCaps);
    const points = [];
    for (const ev of events) {
      const pt = getCanvasCoords(ev, pageData.canvas, e.pointerType, cachedPressureCtx);
      if (pt.pointerType === 'pen' && !pt._pressureFallback) {
        state.currentStroke._hasSeenRealPressure = true;
      }
      if (minDist > 0) {
        if (points.length > 0) {
          if (dedupOrMergeSample(points[points.length - 1], pt, minDist, { allowMerge: true, hardMinDist })) {
            continue;
          }
        } else if (pending.length > 0 && !(state.currentStroke._pendingInitialPressure && !pt._pressureFallback)) {
          if (dedupOrMergeSample(pending[pending.length - 1], pt, minDist, { allowMerge: true, hardMinDist })) {
            continue;
          }
        } else if (lastStrokePt && !(state.currentStroke._pendingInitialPressure && !pt._pressureFallback)) {
          if (dedupOrMergeSample(lastStrokePt, pt, minDist, { allowMerge: false, hardMinDist })) {
            continue;
          }
        }
      }
      points.push(pt);
    }
    if (points.length > 0) {
      pushPointsToBatch(points);
      scheduleFlush(pageData);
    }
  }

  if (e.pointerType === 'pen' && !state.scribbleMode) {
    if (state.lazyString && shouldSuspendPredictionForLazyString(state.stabilization, viewport.scale, state.platform?.family)) {
      if (pageData._lastPredBBox) {
        clearPredictions(pageData);
      }
      return;
    }

    const predicted = isPredictionSupported(e) ? e.getPredictedEvents() : null;
    const pending = getPendingBatchPoints();
    const pipeline = state.currentStroke._pipeline;
    let bridgePoints = pending;
    if (pipeline && typeof pipeline.fillBridgePoints === 'function' && pipeline.hasLookahead()) {
      pipeline.fillBridgePoints(_moveBridgeScratch);
      for (let i = 0; i < pending.length; i++) _moveBridgeScratch.push(pending[i]);
      bridgePoints = _moveBridgeScratch;
    }
    const latestStrokePt = state.currentStroke?.points?.length
      ? state.currentStroke.points[state.currentStroke.points.length - 1]
      : null;
    const hasPredicted = Array.isArray(predicted) && predicted.length > 0;
    const hasVisibleBridge = bridgePoints.length > 0 &&
      latestStrokePt &&
      (bridgePoints.length >= 2 ||
        fastHypot(bridgePoints[bridgePoints.length - 1].x - latestStrokePt.x, bridgePoints[bridgePoints.length - 1].y - latestStrokePt.y) >= 0.75);
    if (hasPredicted || hasVisibleBridge) {
      const rect = getCanvasRect(pageData.canvas);
      drawPredictions(pageData, hasPredicted ? predicted : [], rect, bridgePoints, {
        profile: cachedProfile,
        caps: cachedCaps,
        pressureCtx: cachedPressureCtx || state.currentStroke._pressureNormCtx || null,
        scale: viewport.scale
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
  const pts = stroke.points;

  if (stroke._pipeline && typeof stroke._pipeline.flushPending === 'function') {
    const flushedPts = stroke._pipeline.flushPending({
      lazyString: Boolean(stroke.lazyString),
      stabilization: stroke.stabilization != null ? stroke.stabilization : state.stabilization,
      scale: viewport.scale,
      lastCommittedPoint: pts[pts.length - 1]
    });
    for (let i = 0; i < flushedPts.length; i++) {
      pts.push(flushedPts[i]);
    }
    if (stroke._pipeline.hasLiveMicroSmoothed()) {
      setNonEnumerable(stroke, '_liveMicroSmoothed', true);
    }
    setNonEnumerable(stroke, '_pipeline', null);
  } else if (stroke.lazyString && pts.length >= 2 && stroke._stabilizer && typeof stroke._stabilizer.flushTail === 'function') {
    const tailPts = stroke._stabilizer.flushTail({
      lazyString: true,
      stabilization: stroke.stabilization != null ? stroke.stabilization : state.stabilization,
      scale: viewport.scale,
      speedPx: stroke._emaSpeed || pts[pts.length - 1].speed || 0,
      prevPoint: pts[pts.length - 2],
      lastPressure: pts[pts.length - 1].pressure
    });
    for (let i = 0; i < tailPts.length; i++) {
      pts.push(tailPts[i]);
    }
  }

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

  if (!snapped && stroke.tool !== 'highlighter' && pts.length >= 4 && !stroke._liveMicroSmoothed) {
    if (applyBaseGaussianFilterInPlace(pts, { captureScale: stroke.captureScale })) {
      invalidateStrokeBBox(stroke);
    }
  }

  const shouldOffloadSmooth = (
    !snapped &&
    stroke.tool !== 'highlighter' &&
    (!stroke.style || stroke.style === 'solid') &&
    pts.length >= 4 &&
    getStrokeSmoothness(stroke) > 0.005 &&
    isSmoothWorkerAvailable()
  );

  if (shouldOffloadSmooth) {
    setNonEnumerable(stroke, '_postSmoothPending', true);
  }

  pageData.strokes.push(stroke);
  invalidateTilesForStroke(pageData, stroke);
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

  const prewarmInkDark = isPaperDark(state.isDarkMode, state.paperColor);

  const scheduleTileRebuild = (targetInkDark) => {
    const hd = pageData._hdRegion;
    schedulePageTilesInWorker(pageData, {
      visibleRect: hd || null,
      includePrefetchRing: true,
      inkDark: targetInkDark,
      delayMs: 180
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

      const hasValidSmoothed = Boolean(res && Array.isArray(res.points) && res.points.length > 0);
      if (hasValidSmoothed) {
        setNonEnumerable(stroke, '_postSmoothCache', {
          key: res.cacheKey,
          points: res.points
        });
        if (_didPostSmoothChangePoints(stroke.points, res.points)) {
          invalidateStrokeBitmap(stroke);
          invalidateStrokePacked(stroke);
          invalidateStrokeRenderVectors(stroke);
          const pad = Math.max(28, Math.ceil(sliderToBaseSize(stroke.size) * 4 + 14));
          const dirtyRect = _computeCombinedStrokeDirtyRect(stroke, res.points, pad);
          if (dirtyRect) {
            invalidatePageTiles(pageData, dirtyRect);
          } else {
            invalidateTilesForStroke(pageData, stroke);
          }
          if (dirtyRect && pageData.ctx && pageData.canvas) {
            if (_doesDirtyRectOverlapOtherContent(pageData, stroke, dirtyRect)) {
              redrawPageCanvas(pageData, state.isDarkMode, { dirtyRect, skipCacheBuild: true });
            } else {
              redrawSingleStrokeDirtyRect(pageData, stroke, dirtyRect, state.isDarkMode);
            }
          }
        }
      }
      scheduleTileRebuild(isPaperDark(state.isDarkMode, state.paperColor));
    }).catch(() => {
      setNonEnumerable(stroke, '_postSmoothPending', false);
      if (pageData && Array.isArray(pageData.strokes) && pageData.strokes.includes(stroke)) {
        scheduleTileRebuild(isPaperDark(state.isDarkMode, state.paperColor));
      }
    });
  } else {
    scheduleTileRebuild(prewarmInkDark);
  }

  return 'ink';
}

function _renderFinalStroke(pageData, stroke, _snapped) {
  if (pageData.overlayCanvas) {
    pageData.overlayCanvas.style.opacity = '';
    pageData.overlayCanvas.style.mixBlendMode = '';
  }

  const inkDark = isPaperDark(state.isDarkMode, state.paperColor);

  if (stroke.tool === 'highlighter' && pageData.ctx && pageData.canvas) {
    const pad = Math.max(28, Math.ceil(sliderToBaseSize(stroke.size) * 4 + 14));
    const dirtyRect = getStrokeBBox(stroke, pad);
    if (dirtyRect && _doesDirtyRectOverlapOtherContent(pageData, stroke, dirtyRect)) {
      redrawPageCanvas(pageData, state.isDarkMode, { dirtyRect, skipCacheBuild: true });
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