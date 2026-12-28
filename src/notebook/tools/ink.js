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
  getTierPipelineConfig,
  resolveRelativePhysicalDensity
} from '../platform/profiles/index.js';
import { SHAPE_CAPABLE_TOOLS, isPaperDark, getStrokeBaseSize } from '../render/canvas-helpers.js';
import { emit } from '../../shared/core/events.js';
import { showToast } from '../../shared/ui-components/toast.js';
import {
  renderStrokeDot,
  getStrokeSmoothness,
  remapCompactedWidths
} from '../render/stroke-renderer.js';
import {
  clearOverlay,
  markOverlayDirty,
  shouldRebaseAfterInitialDot,
  trackOverlayDirtyPoints,
  clearCommittedStrokeOverlay,
  scheduleDeferredCommittedStrokeOverlayClear,
  flushDeferredCommittedStrokeOverlayClear,
  beginViewportLivePageTransform,
  endViewportLivePageTransform,
  applyLiveOverlayStrokeStyles,
  resetLiveOverlayStrokeStyles
} from '../render/canvas-overlay.js';
import { viewportCompositor } from '../editor/viewport-compositor.js';
import {
  isOverviewZoomMode,
  resolveDirectStampCommitPlan
} from '../editor/viewport-compositor-helpers.js';
import {
  getStrokeBBox,
  mergeDirtyBBox,
  invalidateStrokeBBox,
  setNonEnumerable,
  DEFAULT_CURVE_INTERPOLATION,
  normalizeCurveInterpolation,
  normalizeCurveTension
} from '../render/stroke-geometry.js';
import {
  ensurePageTileMeta,
  invalidatePageTiles,
  invalidateTilesForStroke,
  syncPageTileMetaStrokesLength
} from '../render/tiles/tile-cache.js';
import { stampStrokeOntoCachedTiles } from '../render/tiles/tile-renderer.js';
import { computeAdaptiveTileDpr } from '../render/tiles/tile-math.js';
import {
  getCachedPageOverview,
  stampStrokeOntoCachedPageOverview,
  invalidatePageOverview
} from '../render/tiles/page-overview-cache.js';
import { buildTileRenderContext } from '../render/render.js';
import { invalidateSpatialIndex, indexAppendedStroke } from '../ink-engine/spatial-index.js';
import { isTileWorkerAvailable, noteWorkerTileEdit } from '../render/render-worker-client.js';
import {
  isSmoothWorkerAvailable,
  buildPostSmoothWorkerPayload,
  schedulePostSmoothStrokeInWorker
} from './filters/post-filter-worker.js';
import {
  isRecognitionWorkerAvailable,
  recognizeAndSmoothInWorker
} from './shapes/recognition-worker-client.js';
import { renderPendingShapeOnOverlay } from './shapes/shape-preview.js';
import {
  extractShapeSnapTargets,
  findBestSegmentSnapPoint,
  resolveSegmentSnapRadiusPage
} from './shapes/segment-snap.js';
import {
  clearPredictions,
  ensurePredictionCanvas,
  createPredictionRawRing,
  recordPredictionRawPoint,
  PREDICTION_SUBPIXEL_SKIP_PX
} from '../render/prediction.js';
import {
  shouldUseDelegatedInk,
  syncDelegatedInkPresenter,
  isDelegatedInkReady,
  needsDelegatedInkSync,
  updateDelegatedInkTrail
} from '../render/delegated-ink.js';
import {
  finalizePendingShape, applyAngleSnap,
  collectReleaseRecognitionPayload,
  applyReleaseRecognitionResult, trySnapHighlighter,
  scaleShapePointsFromCenter
} from './shapes/shapes.js';
import { runReleaseRecognitionCore } from './shapes/release-recognition-core.js';
import {
  prepareCadInput, commitCadInput
} from './cad/cad-dimension-controller.js';
import { beginNumericInk, captureNumericBatch, wantsNumericInk } from './shapes/recognition-ink.js';
import {
  getPressureParams,
  createStrokeInkParams,
  resolvePressureNormalizationContext
} from './ink/pen-style.js';
import {
  normalizeStabilizerAlgorithm,
  shouldSuspendPredictionForLazyString
} from './filters/live-stabilizer.js';
import { getInkPipelineConfig } from './filters/pipeline-config.js';
import { capturePointerEventBatchToBuffer } from '../ink-engine/input-buffer.js';
import {
  activeInkTiming,
  isInputDiagRecording,
  recordDiagStrokeStart,
  nextDiagBatchIndex,
  recordDiagSample,
  recordDiagStrokeEnd
} from '../ink-engine/input-diagnostics.js';
import { resolveSubEventContactState } from './raw-pointer-helpers.js';
import { copyRawAnchorPoint } from './filters/preprocess.js';
import { pencilSeed, DEFAULT_PENCIL_HARDNESS, normalizePencilHardness } from '../../shared/core/stylus-data.js';
import { createLiveFilter } from './filters/live-filter.js';
import { consumeHoverPreContactTrail, clearHoverBuffer } from '../ink-engine/hover-buffer.js';
import {
  shouldOffloadPostSmoothing,
  shouldRunSyncFastCommit,
  shouldCompactPostStroke,
  compactStrokePointsPostWrite,
  computePostSmoothedPoints,
  bakePostSmoothedPoints
} from './filters/post-filter.js';
import { finalizeScribble } from './scribble.js';
import { pushHistory, coalescePostBakeHistory, popLastHistorySnapshot } from '../history/history.js';
import { isQuickTapDotStroke } from '../viewport/gesture-state.js';
import { scheduleSave } from '../../shared/persistence/autosave.js';
import {
  getCanvasCoords,
  getCanvasRect,
  getPageSurfaceElement,
  screenPointToPage,
  pagePointToScreen,
  resetLastValidPenPressure,
  seedLastValidPenPressure
} from './pointer-utils.js';
import { fastHypot } from '../../shared/core/helpers.js';
import {
  getPendingBatchPoints, scheduleFlush, flushRawPointerBatchNow,
  isPredictionSupported, drawPredictions, clearLineHoldTimer,
  cancelPredictionIdleClear, noteRawPointerMoveForHold
} from './tool-shared.js';

let _lastQuickTapTouchCommit = null;

function _recordQuickTapTouchDotIfEligible(pageData, stroke, committedAt) {
  _lastQuickTapTouchCommit = null;
  if (!pageData || !stroke || stroke._pointerType !== 'touch') return;
  if (!Number.isFinite(stroke._startClientX) || !Number.isFinite(stroke._startClientY)) return;
  const durationMs = Number.isFinite(stroke.startTime) ? Math.max(0, committedAt - stroke.startTime) : null;
  if (!isQuickTapDotStroke(stroke, { durationMs })) return;
  _lastQuickTapTouchCommit = {
    pageData,
    stroke,
    committedAt,
    clientX: stroke._startClientX,
    clientY: stroke._startClientY
  };
}

/**
 * Rimuove il puntino lasciato dal 1° tap del doppio tap + trascinamento zoom
 * in modalità scrittura col dito, ripulendo tile, overview, cronologia e salvataggio.
 */
export function rollbackLastQuickTapDot({
  clientX,
  clientY,
  maxDistPx = 42,
  maxAgeMs = 1200,
  now = (typeof performance !== 'undefined' ? performance.now() : Date.now())
} = {}) {
  const entry = _lastQuickTapTouchCommit;
  _lastQuickTapTouchCommit = null;
  if (!entry) return false;
  const { pageData, stroke, committedAt } = entry;
  if (!pageData || !Array.isArray(pageData.strokes) || pageData.strokes.length === 0) return false;
  if ((now - committedAt) > maxAgeMs) return false;
  if (Number.isFinite(clientX) && Number.isFinite(clientY)) {
    if (Math.hypot(clientX - entry.clientX, clientY - entry.clientY) > maxDistPx) {
      return false;
    }
  }
  if (pageData.strokes[pageData.strokes.length - 1] !== stroke) return false;

  flushDeferredCommittedStrokeOverlayClear();
  const dirtyRect = _computeStrokeCommitDirtyRect(stroke);
  pageData.strokes.pop();
  syncPageTileMetaStrokesLength(pageData);
  invalidateTilesForStroke(pageData, stroke);
  invalidatePageOverview(pageData);
  invalidateSpatialIndex(pageData);
  viewportCompositor.removePendingOverlayStroke(pageData, stroke);
  if (getPageSurfaceElement(pageData)) {
    clearOverlay(pageData);
    clearPredictions(pageData, true);
  }
  viewportCompositor.renderNow({
    pageData,
    dirtyPage: pageData,
    dirtyRect,
    allowSyncTransient: true
  });
  popLastHistorySnapshot(pageData.pageId);
  scheduleSave({ pageId: pageData.pageId });
  return true;
}

function _applyCompactedPoints(stroke, retained) {
  const widths = remapCompactedWidths(stroke._liveWidths, stroke.points, retained);
  stroke.points = retained;
  // Also clears the packed data, width and render vector caches.
  invalidateStrokeBBox(stroke);
  if (widths) setNonEnumerable(stroke, '_liveWidths', widths);
}

function _buildStampContext() {
  const rc = buildTileRenderContext();
  rc.stampGeometry = {};
  return rc;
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

function _computeStrokeCommitDirtyRect(stroke, extraStrokes = null) {
  const basePad = stroke
    ? Math.max(20, Math.ceil(getStrokeBaseSize(stroke) * (stroke.tool === 'highlighter' ? 2.8 : 2.5) + 14))
    : 24;
  let dirty = stroke ? getStrokeBBox(stroke, basePad) : null;
  if (Array.isArray(extraStrokes) && extraStrokes.length > 0) {
    for (let i = 0; i < extraStrokes.length; i++) {
      const ex = extraStrokes[i];
      if (!ex) continue;
      const exPad = Math.max(20, Math.ceil(getStrokeBaseSize(ex) * 2.5 + 14));
      const exBox = getStrokeBBox(ex, exPad);
      if (exBox) {
        dirty = mergeDirtyBBox(dirty, exBox.minX, exBox.maxX, exBox.minY, exBox.maxY);
      }
    }
  }
  return dirty;
}

export function beginInkStroke(point, pageData = null, rawEvent = null, pointerDownAt = null) {
  clearLineHoldTimer();
  flushDeferredCommittedStrokeOverlayClear();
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
  const surfaceEl = getPageSurfaceElement(pageData);
  const rect = surfaceEl ? getCanvasRect(surfaceEl) : null;
  const captureScale = viewport.scale || 1.0;
  const rawWidthScale = state.settings?.screenConstantWidth
    ? Math.round((1 / Math.max(0.25, captureScale)) * 10000) / 10000
    : undefined;
  const widthScale = (rawWidthScale !== undefined && rawWidthScale !== 1) ? rawWidthScale : undefined;

  const initialPt = {
    x: point.x, y: point.y, pressure: point.pressure,
    tiltX: point.tiltX, tiltY: point.tiltY, speed: 0, pointerType: point.pointerType,
    timeStamp: point.timeStamp || 0,
    ...(point.twist ? { twist: point.twist } : {})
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
        timeStamp: point.timeStamp || 0,
        ...(point.twist ? { twist: point.twist } : {})
      };
    } else {
      initialScreenPt = pagePointToScreen(initialPt, rect, {});
    }
  }
  const points = [initialPt];
  const screenPoints = coordSpace === 'screen' ? [initialScreenPt] : null;
  const startStabilizerAlgorithm = normalizeStabilizerAlgorithm(state.stabilizerAlgorithm);
  const liveFilter = createLiveFilter({
    essential: !startPipelineCfg.useLegacyLiveFilters,
    initialPoint: initialScreenPt || point,
    platform: startProfile,
    caps: startCaps,
    pointerType: point.pointerType,
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
    coordSpace,
    baseJitterStrength: state.settings?.baseJitterStrength,
    diagonalWobbleStrength: state.settings?.diagonalWobbleStrength,
    stabilizerAlgorithm: startStabilizerAlgorithm,
    committedPoints: screenPoints || points
  });

  const curveInterpolation = normalizeCurveInterpolation(state.settings?.curveInterpolation);
  const curveTension = curveInterpolation === 'cardinal'
    ? normalizeCurveTension(state.settings?.curveTension)
    : undefined;

  const supportsOverlap = state.activeTool === 'highlighter';
  const cumulativeOverlap = supportsOverlap ? Boolean(state.cumulativeOverlap) : false;

  state.currentStroke = {
    tool: state.activeTool,
    // Preserve historical marker samples on resave. Only new ballpoint
    // strokes opt out of persisting tilt in the fixed-width record.
    ...(state.activeTool === 'marker' ? { _omitTilt: true } : {}),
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
    inkParams: createStrokeInkParams(state.activeTool, startInkParams),
    ...(state.activeTool === 'pencil'
      ? {
          grainSeed: pencilSeed(initialPt.x, initialPt.y, state.strokeWidth),
          ...(normalizePencilHardness(state.pencilHardness) !== DEFAULT_PENCIL_HARDNESS
            ? { pencilHardness: normalizePencilHardness(state.pencilHardness) }
            : {})
        }
      : {}),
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
  if (wantsNumericInk(state)) beginNumericInk(state.currentStroke);
  setNonEnumerable(state.currentStroke, '_pointerType', point.pointerType || null);
  setNonEnumerable(
    state.currentStroke,
    '_startClientX',
    rawEvent && Number.isFinite(rawEvent.clientX) ? rawEvent.clientX : null
  );
  setNonEnumerable(
    state.currentStroke,
    '_startClientY',
    rawEvent && Number.isFinite(rawEvent.clientY) ? rawEvent.clientY : null
  );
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
  setNonEnumerable(state.currentStroke, '_stabilizerAlgorithm', startStabilizerAlgorithm);
  setNonEnumerable(state.currentStroke, '_pipeline', liveFilter);
  setNonEnumerable(state.currentStroke, '_lastRawAcceptedPt', copyRawAnchorPoint({}, initialScreenPt || initialPt));
  setNonEnumerable(state.currentStroke, '_lastRawPointerEvent', rawEvent || null);
  setNonEnumerable(state.currentStroke, '_lastCapturedTs', point.timeStamp || 0);
  if (isInputDiagRecording()) {
    const diagId = recordDiagStrokeStart({
      pointerDownAt,
      page: pageData,
      tool: state.currentStroke.tool,
      pointerType: point.pointerType,
      platform: startProfile.family,
      scale: captureScale,
      smoothing: state.currentStroke.smoothing,
      pressureSmoothing: state.currentStroke.pressureSmoothing,
      coordSpace,
      timeStamp: point.timeStamp,
      pipeline: startPipelineCfg
    });
    setNonEnumerable(state.currentStroke, '_diagStrokeId', diagId);
    const diagPt = initialScreenPt || initialPt;
    recordDiagSample({
      strokeId: diagId,
      batchIdx: 0,
      coalescedCount: 1,
      rawX: diagPt.x,
      rawY: diagPt.y,
      pressure: diagPt.pressure,
      tiltX: diagPt.tiltX,
      tiltY: diagPt.tiltY,
      twist: diagPt.twist,
      timeStamp: diagPt.timeStamp,
      isFallback: diagPt._pressureFallback,
      pointerType: diagPt.pointerType
    });
  }
  setNonEnumerable(state.currentStroke, '_lastRawUpdateTs', 0);
  setNonEnumerable(state.currentStroke, '_overlayDirtyBBox', null);
  setNonEnumerable(state.currentStroke, '_liveDisplayPts', null);
  setNonEnumerable(state.currentStroke, '_liveDisplaySyncedCount', 0);
  setNonEnumerable(state.currentStroke, '_liveDisplayAlphaQ', -1);
  setNonEnumerable(state.currentStroke, '_liveDisplayMaxShiftQ', -1);
  setNonEnumerable(state.currentStroke, '_pencilPressureSum', 0);
  setNonEnumerable(state.currentStroke, '_pencilPressureSumCount', 0);
  setNonEnumerable(
    state.currentStroke,
    '_hoverPredSeed',
    Array.isArray(hoverTrail) && hoverTrail.length >= 2 ? hoverTrail : null
  );
  const rawPredRing = createPredictionRawRing(6);
  recordPredictionRawPoint(rawPredRing, initialPt, false, 1.0, 1.0);
  setNonEnumerable(state.currentStroke, '_rawPredRing', rawPredRing);
  const startPressureCtx = _ensureStrokePressureContext(state.currentStroke, startInkParams, startCaps);

  const presentationArea = surfaceEl;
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
  const delegatedActive = Boolean(delegatedWanted && isDelegatedInkReady(presentationArea));
  if (delegatedWanted && presentationArea) {
    if (needsDelegatedInkSync(presentationArea)) {
      syncDelegatedInkPresenter(presentationArea, { enabled: true });
    }
    if (rawEvent && delegatedActive) {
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

  // Con Inchiostro Delegato attivo e pronto sul compositore OS evitiamo la doppia scia
  // software su `.prediction-canvas`; in caso contrario resta fallback trasparente.
  if (pageData && !delegatedActive && point.pointerType === 'pen' && !state.scribbleMode && startPipelineCfg.enablePrediction) {
    ensurePredictionCanvas(pageData, { profile: startProfile, caps: startCaps });
    const seed = state.currentStroke._hoverPredSeed;
    if (seed && seed.length >= 2 &&
        !(state.lazyString && startStabilizerAlgorithm !== 'spring' && shouldSuspendPredictionForLazyString(state.stabilization, viewport.scale))) {
      const predRect = rect || (surfaceEl ? getCanvasRect(surfaceEl) : null);
      drawPredictions(pageData, [], predRect, [], {
        profile: startProfile,
        caps: startCaps,
        pressureCtx: startPressureCtx,
        scale: viewport.scale,
        hoverTrail: seed,
        rawRing: rawPredRing
      });
    }
  }

  if (pageData && surfaceEl) {
    const stroke = state.currentStroke;
    const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
    const isCumulHl = stroke.tool === 'highlighter' && !!stroke.cumulativeOverlap;
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    const tx = beginViewportLivePageTransform(pageData);
    if (tx && tx.ctx) {
      try {
        applyLiveOverlayStrokeStyles({
          opacity: (!isCumulHl && opacity < 1.0) ? opacity : 1,
          blendMode: stroke.tool === 'highlighter'
            ? (inkDark ? 'screen' : 'multiply')
            : ''
        });
        renderStrokeDot(tx.ctx, tx.effectiveDpr || 1, stroke, inkDark, {
          applyHighlighterComposite: isCumulHl,
          applyOpacity: isCumulHl,
          preserveTransform: true
        });
        markOverlayDirty(pageData);
        trackOverlayDirtyPoints(stroke, stroke.points);
      } finally {
        endViewportLivePageTransform(tx);
      }
    }
    stroke._needsOverlayRebase = shouldRebaseAfterInitialDot(stroke);
  }
}

const _emptyPredArr = [];
const _moveSubContactScratch = { pointerType: '', buttons: 0, pressure: 0, pointerId: null };
const _moveSubContactOpts = { fallbackPointerType: '', hasRealPressure: false, out: _moveSubContactScratch };
const _moveState = {
  parentEvent: null,
  stroke: null,
  fallbackType: '',
  shouldCheckSubEvent: null,
  keepDesktopIntraBatchDip: false,
  lastBatchTs: 0,
  rawRing: null,
  isScreenSpace: false,
  rectScaleX: 1,
  rectScaleY: 1,
  diagActive: false,
  diagStrokeId: 0,
  diagBatchIdx: 0,
  diagOldest: Infinity,
  diagSampleCount: 0
};
const _moveCaptureOpts = {
  fallbackPointerType: '',
  pressureCtx: null,
  coordSpace: 'page',
  prevTimeStamp: 0,
  stepDtMs: 8.33,
  filterEvent: null,
  onPoint: null
};
const _movePredOpts = {
  profile: null,
  caps: null,
  pressureCtx: null,
  scale: 1,
  hoverTrail: null,
  bridgeCoordSpace: 'page',
  rawRing: null,
  eventTimeStamp: 0,
  nowTs: null
};

function _moveFilterSubEvent(subEv) {
  const stroke = _moveState.stroke;
  _moveSubContactOpts.fallbackPointerType = _moveState.fallbackType;
  _moveSubContactOpts.hasRealPressure = Boolean(stroke?._hasSeenRealPressure);
  const contact = resolveSubEventContactState(subEv, _moveState.parentEvent, _moveSubContactOpts);
  if (contact.pointerType !== 'pen') return true;
  if (_moveState.keepDesktopIntraBatchDip && contact.buttons === 0 && !(contact.pressure > 0)) {
    return true;
  }
  return !_moveState.shouldCheckSubEvent(contact, state);
}

const diagPoint = {};
function _moveOnCapturedPoint(pt, source) {
  if (pt.timeStamp > 0) {
    _moveState.lastBatchTs = pt.timeStamp;
  }
  if (pt.pointerType === 'pen' && !pt._pressureFallback && _moveState.stroke) {
    _moveState.stroke._hasSeenRealPressure = true;
  }
  if (_moveState.rawRing && pt.pointerType === 'pen') {
    recordPredictionRawPoint(
      _moveState.rawRing,
      pt,
      _moveState.isScreenSpace,
      _moveState.rectScaleX,
      _moveState.rectScaleY
    );
  }
  if (_moveState.diagActive) {
    _moveState.diagSampleCount++;
    // Use the original coalesced timestamp, before interpolation by input-buffer.
    if (source.timeStamp > 0 && source.timeStamp < _moveState.diagOldest) {
      _moveState.diagOldest = source.timeStamp;
    }
    if (pt.pointerType === 'pen') activeInkTiming()?.penSample(source.timeStamp);
    diagPoint.strokeId = _moveState.diagStrokeId;
    diagPoint.batchIdx = _moveState.diagBatchIdx;
    diagPoint.coalescedCount = _moveState.diagSampleCount;
    diagPoint.rawX = pt.x;
    diagPoint.rawY = pt.y;
    diagPoint.pressure = pt.pressure;
    diagPoint.tiltX = pt.tiltX;
    diagPoint.tiltY = pt.tiltY;
    diagPoint.twist = pt.twist;
    diagPoint.timeStamp = pt.timeStamp;
    diagPoint.isFallback = pt._pressureFallback;
    diagPoint.pointerType = pt.pointerType;
    recordDiagSample(diagPoint);
  }
}

export function moveInkStroke(pageData, e, opts = null, received = null) {
  const surfaceEl = getPageSurfaceElement(pageData);
  if (!surfaceEl) return;
  const fromRawUpdate = opts?.fromRawUpdate === true;
  if (state.pendingShape) {
    const rawPoint = getCanvasCoords(e, surfaceEl);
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
      if (!Array.isArray(ps._snapTargets)) {
        ps._snapTargets = extractShapeSnapTargets(pageData?.strokes, {
          snapEndpoints: true,
          snapMidpoints: true
        });
      }
      const snapEndpoints = state.snapEndpoints !== false;
      const snapMidpoints = state.snapMidpoints !== false;
      const osnap = (snapEndpoints || snapMidpoints)
        ? findBestSegmentSnapPoint(rawPoint, ps._snapTargets, {
            radius: resolveSegmentSnapRadiusPage(viewport.scale || 1),
            snapEndpoints,
            snapMidpoints
          })
        : null;

      if (ps.activeHandle === 'end') {
        if (osnap) {
          ps.end = { x: osnap.x, y: osnap.y, pressure: 0.5 };
          ps._snapAxis = null;
          ps._snapRejected = false;
          ps._snapPoint = osnap;
        } else {
          ps._snapPoint = null;
          const snapRes = applyAngleSnap(ps.start, rawPoint, ps._snapAxis, ps._snapRejected);
          ps.end = { x: snapRes.x, y: snapRes.y, pressure: 0.5 };
          ps._snapAxis = snapRes.axis;
          ps._snapRejected = snapRes.rejected;
        }
      } else {
        if (osnap) {
          ps.start = { x: osnap.x, y: osnap.y, pressure: 0.5 };
          ps._snapAxis = null;
          ps._snapRejected = false;
          ps._snapStartPoint = osnap;
        } else {
          ps._snapStartPoint = null;
          const snapRes = applyAngleSnap(ps.end, rawPoint, ps._snapAxis, ps._snapRejected);
          ps.start = { x: snapRes.x, y: snapRes.y, pressure: 0.5 };
          ps._snapAxis = snapRes.axis;
          ps._snapRejected = snapRes.rejected;
        }
      }
      clearOverlay(pageData);
      renderPendingShapeOnOverlay(pageData);
    }
    return;
  }

  const stroke = state.currentStroke;
  if (!stroke) return;
  const useRawMode = state.settings?.useRawPointerUpdate === true;
  if (!useRawMode) {
    if (Object.prototype.hasOwnProperty.call(stroke, '_lastRawPointerEvent')) {
      stroke._lastRawPointerEvent = e;
    } else {
      setNonEnumerable(stroke, '_lastRawPointerEvent', e);
    }
  }

  let cachedProfile = stroke._deviceProfile || null;
  if (!cachedProfile) {
    cachedProfile = getDeviceProfile(state.platform?.family);
    setNonEnumerable(stroke, '_deviceProfile', cachedProfile);
  }
  const cachedCaps = getPenCapabilities();
  const cachedPressureCtx = _ensureStrokePressureContext(stroke, null, cachedCaps);

  const coordSpace = stroke._coordSpace === 'screen' ? 'screen' : 'page';
  const rect = getCanvasRect(surfaceEl);
  const rawRing = stroke._rawPredRing || null;
  const isScreenSpace = coordSpace === 'screen';

  // STAGE 1: cattura coalesced puramente sincrona nel buffer rAF (zero dedup o filtri su pointermove)
  const stepDtHint = cachedCaps?.pointerMedianDtMs || cachedCaps?.frameMedianDtMs || cachedProfile?.stabilizer?.defaultDtMs || 8.33;
  _moveState.parentEvent = e;
  _moveState.stroke = stroke;
  _moveState.fallbackType = e.pointerType || '';
  _moveState.shouldCheckSubEvent = cachedProfile?.input?.shouldIgnoreUnpressedPenMove || null;
  const parentIsPressed = (typeof e.buttons === 'number' && (e.buttons & 1) !== 0) ||
    (Number.isFinite(e.pressure) && e.pressure > 0);
  _moveState.keepDesktopIntraBatchDip = cachedProfile?.family === 'desktop' && parentIsPressed;
  _moveState.lastBatchTs = stroke._lastCapturedTs || 0;
  _moveState.rawRing = rawRing;
  _moveState.isScreenSpace = isScreenSpace;
  _moveState.rectScaleX = rect?.scaleX || 1;
  _moveState.rectScaleY = rect?.scaleY || 1;
  _moveState.diagActive = isInputDiagRecording();
  _moveState.diagStrokeId = _moveState.diagActive ? (stroke._diagStrokeId || 0) : 0;
  _moveState.diagBatchIdx = _moveState.diagActive ? nextDiagBatchIndex() : 0;
  _moveState.diagSampleCount = 0;
  _moveState.diagOldest = Infinity;

  const minExclusiveTs = useRawMode
    ? (fromRawUpdate
        ? (stroke._lastRawUpdateTs > 0
            ? Math.max(stroke._lastRawUpdateTs, stroke._lastCapturedTs || 0)
            : 0)
        : (stroke._lastRawUpdateTs > 0 ? stroke._lastRawUpdateTs : 0))
    : 0;

  _moveCaptureOpts.fallbackPointerType = _moveState.fallbackType;
  _moveCaptureOpts.pressureCtx = cachedPressureCtx;
  _moveCaptureOpts.coordSpace = coordSpace;
  _moveCaptureOpts.prevTimeStamp = _moveState.lastBatchTs;
  _moveCaptureOpts.stepDtMs = stepDtHint;
  _moveCaptureOpts.minExclusiveTs = minExclusiveTs;
  _moveCaptureOpts.filterEvent = _moveState.shouldCheckSubEvent ? _moveFilterSubEvent : null;
  _moveCaptureOpts.onPoint = _moveOnCapturedPoint;

  const queuedCount = capturePointerEventBatchToBuffer(e, surfaceEl, _moveCaptureOpts);
  if (_moveState.diagActive && queuedCount > 0 && received !== null) {
    activeInkTiming().queue(e.timeStamp, received, performance.now(),
      _moveState.diagStrokeId, _moveState.diagBatchIdx, fromRawUpdate, _moveState.diagOldest);
  }
  const lastBatchTs = _moveState.lastBatchTs;
  _moveState.parentEvent = null;
  _moveState.stroke = null;
  _moveState.rawRing = null;
  _moveState.diagActive = false;
  if (queuedCount === 0 && (fromRawUpdate || (useRawMode && stroke._lastRawUpdateTs > 0))) {
    return;
  }
  if (useRawMode && queuedCount > 0) {
    if (Object.prototype.hasOwnProperty.call(stroke, '_lastRawPointerEvent')) {
      stroke._lastRawPointerEvent = e;
    } else {
      setNonEnumerable(stroke, '_lastRawPointerEvent', e);
    }
  }
  if (lastBatchTs > (stroke._lastCapturedTs || 0)) {
    if (Object.prototype.hasOwnProperty.call(stroke, '_lastCapturedTs')) {
      stroke._lastCapturedTs = lastBatchTs;
    } else {
      setNonEnumerable(stroke, '_lastCapturedTs', lastBatchTs);
    }
  }
  if (fromRawUpdate) {
    if (lastBatchTs > (stroke._lastRawUpdateTs || 0)) {
      if (Object.prototype.hasOwnProperty.call(stroke, '_lastRawUpdateTs')) {
        stroke._lastRawUpdateTs = lastBatchTs;
      } else {
        setNonEnumerable(stroke, '_lastRawUpdateTs', lastBatchTs);
      }
    }
    if (queuedCount > 0) {
      flushRawPointerBatchNow(pageData);
    }
    return;
  }
  if (queuedCount > 0) {
    if (!state.pendingShape && !state.scribbleMode) {
      noteRawPointerMoveForHold(stroke, e.clientX, e.clientY, cachedProfile);
    }
    cancelPredictionIdleClear();
    scheduleFlush(pageData);
  }

  if (e.pointerType === 'pen' && !state.scribbleMode) {
    const pipelineCfg = getInkPipelineConfig();
    const presentationArea = surfaceEl;
    const delegatedWanted = state.settings?.delegatedInk === true && shouldUseDelegatedInk({
      enabled: true,
      tool: stroke.tool,
      scribbleMode: !!state.scribbleMode,
      hasPendingShape: !!state.pendingShape
    });
    if (delegatedWanted && needsDelegatedInkSync(presentationArea)) {
      syncDelegatedInkPresenter(presentationArea, { enabled: true });
    }
    const delegatedActive = delegatedWanted && isDelegatedInkReady(presentationArea);
    if (delegatedActive && isInputDiagRecording()) {
      const current = activeInkTiming()?.timeline.activeStroke;
      if (current) current.delegatedInkReady = true;
    }

    const activeStabAlgo = state.currentStroke._stabilizerAlgorithm || state.stabilizerAlgorithm;
    if (delegatedActive ||
        !pipelineCfg.enablePrediction ||
        (state.lazyString && activeStabAlgo !== 'spring' && shouldSuspendPredictionForLazyString(state.stabilization, viewport.scale))) {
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
        hasVisibleBridge = fastHypot(lastBridge.x - refX, lastBridge.y - refY) >= PREDICTION_SUBPIXEL_SKIP_PX;
      } else {
        hasVisibleBridge = fastHypot(
          bridgePoints[bridgePoints.length - 1].x - latestStrokePt.x,
          bridgePoints[bridgePoints.length - 1].y - latestStrokePt.y
        ) >= (PREDICTION_SUBPIXEL_SKIP_PX / Math.max(0.5, viewport.scale || 1.0));
      }
    }
    const activeHoverSeed = (stroke.points.length < 3 && pipelineCfg.enableHoverPrediction && stroke._hoverPredSeed)
      ? stroke._hoverPredSeed
      : null;
    const canKinematic = Boolean(
      (rawRing && rawRing.count >= 2) ||
      (stroke.points.length + bridgePoints.length) >= 2
    );
    if (hasPredicted || hasVisibleBridge || activeHoverSeed || canKinematic) {
      _movePredOpts.profile = cachedProfile;
      _movePredOpts.caps = cachedCaps;
      _movePredOpts.pressureCtx = cachedPressureCtx;
      _movePredOpts.scale = viewport.scale;
      _movePredOpts.hoverTrail = activeHoverSeed;
      _movePredOpts.bridgeCoordSpace = coordSpace;
      _movePredOpts.rawRing = rawRing;
      _movePredOpts.eventTimeStamp = Number.isFinite(e.timeStamp) ? e.timeStamp : 0;
      _movePredOpts.nowTs = (typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now()
        : null;
      drawPredictions(pageData, hasPredicted ? predicted : _emptyPredArr, rect, bridgePoints, _movePredOpts);
    } else if (pageData._lastPredBBox) {
      clearPredictions(pageData);
    }
  }
}

export function appendRecoveredDipPoints(pageData, dipEvents) {
  if (!pageData || !Array.isArray(dipEvents) || dipEvents.length === 0) return 0;
  const surfaceEl = getPageSurfaceElement(pageData);
  const stroke = state.currentStroke;
  if (!surfaceEl || !stroke) return 0;

  let cachedProfile = stroke._deviceProfile || null;
  if (!cachedProfile) {
    cachedProfile = getDeviceProfile(state.platform?.family);
    setNonEnumerable(stroke, '_deviceProfile', cachedProfile);
  }
  const cachedCaps = getPenCapabilities();
  const cachedPressureCtx = _ensureStrokePressureContext(stroke, null, cachedCaps);
  const coordSpace = stroke._coordSpace === 'screen' ? 'screen' : 'page';
  const rect = getCanvasRect(surfaceEl);
  const rawRing = stroke._rawPredRing || null;
  const isScreenSpace = coordSpace === 'screen';
  const stepDtHint = cachedCaps?.pointerMedianDtMs || cachedCaps?.frameMedianDtMs || cachedProfile?.stabilizer?.defaultDtMs || 16.67;
  let lastBatchTs = stroke._lastCapturedTs || 0;
  let queuedTotal = 0;

  for (let i = 0; i < dipEvents.length; i++) {
    const ev = dipEvents[i];
    if (!ev) continue;
    const queued = capturePointerEventBatchToBuffer(ev, surfaceEl, {
      fallbackPointerType: 'pen',
      pressureCtx: cachedPressureCtx,
      coordSpace,
      prevTimeStamp: lastBatchTs,
      stepDtMs: stepDtHint,
      filterEvent: null,
      onPoint: (pt) => {
        if (pt.timeStamp > 0) lastBatchTs = pt.timeStamp;
        if (rawRing && pt.pointerType === 'pen') {
          recordPredictionRawPoint(rawRing, pt, isScreenSpace, rect?.scaleX || 1, rect?.scaleY || 1);
        }
      }
    });
    queuedTotal += queued;
  }
  if (lastBatchTs > (stroke._lastCapturedTs || 0)) {
    setNonEnumerable(stroke, '_lastCapturedTs', lastBatchTs);
  }
  if (queuedTotal > 0) {
    scheduleFlush(pageData);
  }
  return queuedTotal;
}

export function endInkStroke(pageData, opts = null) {
  clearLineHoldTimer();

  const surfaceEl = getPageSurfaceElement(pageData);
  if (!surfaceEl) {
    const abortedStroke = state.currentStroke;
    if (isInputDiagRecording() && abortedStroke?._diagStrokeId) {
      const ptCount = abortedStroke.points?.length || 0;
      recordDiagStrokeEnd({ strokeId: abortedStroke._diagStrokeId, pointCount: ptCount, outcome: 'aborted' });
      activeInkTiming()?.timeline.event('strokeEnd', performance.now(), {
        strokeId: abortedStroke._diagStrokeId,
        outcome: 'aborted',
        points: ptCount
      });
    }
    state.currentStroke = null;
    return 'aborted';
  }

  if (state.pendingShape) {
    const shapeStroke = state.currentStroke;
    if (isInputDiagRecording() && shapeStroke?._diagStrokeId) {
      const ptCount = shapeStroke.points?.length || 0;
      recordDiagStrokeEnd({ strokeId: shapeStroke._diagStrokeId, pointCount: ptCount, outcome: 'pendingShape' });
      activeInkTiming()?.timeline.event('strokeEnd', performance.now(), {
        strokeId: shapeStroke._diagStrokeId,
        outcome: 'pendingShape',
        points: ptCount
      });
    }
    finalizePendingShape();
    return 'pendingShape';
  }

  if (state.scribbleMode) {
    finalizeScribble(pageData);
    state.currentStroke = null;
    return 'scribble';
  }

  if (!state.currentStroke || state.currentStroke.points.length < 1) {
    const emptyStroke = state.currentStroke;
    if (isInputDiagRecording() && emptyStroke?._diagStrokeId) {
      recordDiagStrokeEnd({ strokeId: emptyStroke._diagStrokeId, pointCount: 0, outcome: 'empty' });
      activeInkTiming()?.timeline.event('strokeEnd', performance.now(), {
        strokeId: emptyStroke._diagStrokeId,
        outcome: 'empty',
        points: 0
      });
    }
    state.currentStroke = null;
    return 'empty';
  }

  const stroke = state.currentStroke;
  setNonEnumerable(stroke, '_lastRawPointerEvent', null);
  setNonEnumerable(stroke, '_hoverPredSeed', null);
  setNonEnumerable(stroke, '_rawPredRing', null);
  cancelPredictionIdleClear();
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
      stabilizerAlgorithm: stroke._stabilizerAlgorithm || state.stabilizerAlgorithm,
      scale: viewport.scale,
      decoupleZoom: pipelineCfg.decoupleZoom,
      physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
      lastCommittedPoint: lastCommittedForFlush,
      pipelineConfig: pipelineCfg
    });
    if (flushedPts.length > 0) {
      const rect = isScreenSpace
        ? (surfaceEl ? getCanvasRect(surfaceEl) : (stroke._coordRect || null))
        : null;
      for (let i = 0; i < flushedPts.length; i++) {
        pts.push(isScreenSpace ? screenPointToPage(flushedPts[i], rect, {}) : flushedPts[i]);
      }
    }
    setNonEnumerable(stroke, '_pipeline', null);
  }
  const rawEndpoint = opts && opts.endpointPt ? opts.endpointPt : null;
  if (rawEndpoint && pts.length > 0) {
    const isScreenSpace = stroke._coordSpace === 'screen';
    const rect = isScreenSpace
      ? (surfaceEl ? getCanvasRect(surfaceEl) : (stroke._coordRect || null))
      : null;
    const epPagePt = isScreenSpace
      ? screenPointToPage(rawEndpoint, rect, {})
      : {
          x: rawEndpoint.x,
          y: rawEndpoint.y,
          pressure: rawEndpoint.pressure,
          tiltX: rawEndpoint.tiltX || 0,
          tiltY: rawEndpoint.tiltY || 0,
          speed: rawEndpoint.speed || 0,
          pointerType: rawEndpoint.pointerType || 'pen',
          timeStamp: rawEndpoint.timeStamp || 0,
          ...(rawEndpoint.twist ? { twist: rawEndpoint.twist } : {})
        };
    if (wantsNumericInk(state)) captureNumericBatch(stroke, [epPagePt], null);
    const lastPagePt = pts[pts.length - 1];
    const minDistPage = isScreenSpace
      ? Math.max(0.15, 0.35 * (rect?.scaleX || 1))
      : 0.35 / Math.max(0.25, stroke.captureScale || 1.0);
    if (!lastPagePt || fastHypot(epPagePt.x - lastPagePt.x, epPagePt.y - lastPagePt.y) >= minDistPage) {
      if (!Number.isFinite(epPagePt.pressure) || epPagePt.pressure <= 0) {
        epPagePt.pressure = lastPagePt?.pressure ?? 0.28;
      } else if (lastPagePt && Number.isFinite(lastPagePt.pressure) && lastPagePt.pressure > 0) {
        const pSmoothLevel = stroke.pressureSmoothing != null ? stroke.pressureSmoothing : (state.pressureSmoothing ?? 0);
        if (pSmoothLevel > 0.005) {
          const blend = Math.max(0.2, 1 - Math.min(0.8, pSmoothLevel * 0.8));
          epPagePt.pressure = lastPagePt.pressure + (epPagePt.pressure - lastPagePt.pressure) * blend;
        }
      }
      pts.push(epPagePt);
    }
  }
  setNonEnumerable(stroke, '_screenPoints', null);
  setNonEnumerable(stroke, '_coordRect', null);
  setNonEnumerable(stroke, '_pressureNormCtx', null);
  setNonEnumerable(stroke, '_liveDisplayPts', null);
  setNonEnumerable(stroke, '_liveDisplaySyncedCount', 0);
  setNonEnumerable(stroke, '_liveDisplayKey', null);
  setNonEnumerable(stroke, '_lastCapturedTs', 0);
  if (isInputDiagRecording() && stroke._diagStrokeId) {
    recordDiagStrokeEnd({ strokeId: stroke._diagStrokeId, pointCount: pts.length });
  }

  const extraStrokes = [];
  let snapped = false;
  const strokeTool = stroke.tool || state.activeTool;
  const isHighlighter = strokeTool === 'highlighter';
  const strokeSmoothness = getStrokeSmoothness(stroke);
  const diagWobbleStrength = state.settings?.diagonalWobbleStrength;
  const workerAvail = isSmoothWorkerAvailable();

  let recogPlan = null;
  let offloadRecognition = false;
  let recognitionDirtyRect = null;
  let recognitionHadUpdates = false;
  const cadInput = state.cadEnabled && prepareCadInput(stroke, pageData);
  if (!cadInput && (pts.length > 2 || (!isHighlighter && state.snapShapes && state.snapNumbers))) {
    if (isHighlighter) {
      if (state.snapShapes && trySnapHighlighter(stroke)) {
        showToast('Evidenziatore raddrizzato', '🖍️');
        snapped = true;
      }
    } else if (SHAPE_CAPABLE_TOOLS.includes(strokeTool)) {
      const prepared = collectReleaseRecognitionPayload(stroke, pageData);
      if (prepared) {
        const flags = prepared.payload?.flags || {};
        const needsHeavyStage = Boolean(flags.allowGreek || flags.allowNumbers || flags.hasCalibrated);
        const cands = prepared.payload?.candidates;
        const candCount = Array.isArray(cands) ? cands.length : 0;
        let candPts = 0;
        if (candCount > 0) {
          for (let c = 0; c < candCount; c++) {
            candPts += cands[c]?.points?.length || 0;
          }
        }
        const canRunFastSyncRecog = shouldRunSyncFastCommit({
          pointCount: pts.length,
          candidateCount: candCount,
          candidatePointCount: candPts
        });
        const commitTextSymbolSync = (dirtyRect) => {
          noteWorkerTileEdit(pageData, dirtyRect, pts[pts.length - 1]);
          clearOverlay(pageData);
          if (getPageSurfaceElement(pageData)) {
            viewportCompositor.invalidateAndRender(pageData, dirtyRect || null, {
              allowSyncTransient: true,
              allowDuringDrawing: true,
              scheduleWorkerRefetch: isTileWorkerAvailable()
            });
          } else if (isTileWorkerAvailable()) {
            viewportCompositor.scheduleDeferredWorkerRefresh(pageData, 750);
          }
          scheduleSave({ pageId: pageData.pageId });
          if (pageData.index === state.activePageIndex) {
            pushHistory();
          }
          return 'ink';
        };
        if (prepared.completion || canRunFastSyncRecog) {
          const fastRes = prepared.completion || runReleaseRecognitionCore({
            ...prepared.payload,
            stage: needsHeavyStage ? 'fast' : 'all'
          });
          if (fastRes && fastRes.matched) {
            const applied = applyReleaseRecognitionResult(stroke, pageData, fastRes, {
              targetRefs: prepared.targetRefs,
              extraStrokes,
              renderUpdates: true
            });
            if (applied.replacedWithTextBox) {
              return commitTextSymbolSync(applied.dirtyRect);
            }
            if (applied.applied) {
              snapped = true;
              recognitionDirtyRect = applied.dirtyRect || null;
              recognitionHadUpdates = Boolean(applied.hasMultiStrokeUpdates);
            }
          } else if (needsHeavyStage) {
            const heavyPayload = {
              ...prepared.payload,
              stage: 'heavy',
              flags: {
                ...flags,
                deferStraightToHeavy: Boolean(flags.allowLines && (flags.hasMultiStrokeCalibrated || flags.hasNumericPartner) && candCount > 0)
              }
            };
            if (isRecognitionWorkerAvailable()) {
              recogPlan = {
                payload: heavyPayload,
                targetRefs: prepared.targetRefs,
                userProfile: prepared.userProfile || null
              };
              offloadRecognition = true;
            } else {
              const heavyRes = runReleaseRecognitionCore({
                ...heavyPayload,
                userProfile: prepared.userProfile || null
              });
              if (heavyRes && heavyRes.matched) {
                const applied = applyReleaseRecognitionResult(stroke, pageData, heavyRes, {
                  targetRefs: prepared.targetRefs,
                  extraStrokes,
                  renderUpdates: true
                });
                if (applied.replacedWithTextBox) {
                  return commitTextSymbolSync(applied.dirtyRect);
                }
                if (applied.applied) {
                  snapped = true;
                  recognitionDirtyRect = applied.dirtyRect || null;
                  recognitionHadUpdates = Boolean(applied.hasMultiStrokeUpdates);
                }
              }
            }
          }
        } else if (isRecognitionWorkerAvailable()) {
          recogPlan = prepared;
          offloadRecognition = true;
        } else {
          const fallbackRes = runReleaseRecognitionCore({
            ...prepared.payload,
            userProfile: prepared.userProfile || null
          });
          if (fallbackRes && fallbackRes.matched) {
            const applied = applyReleaseRecognitionResult(stroke, pageData, fallbackRes, {
              targetRefs: prepared.targetRefs,
              extraStrokes,
              renderUpdates: true
            });
            if (applied.replacedWithTextBox) {
              return commitTextSymbolSync(applied.dirtyRect);
            }
            if (applied.applied) {
              snapped = true;
              recognitionDirtyRect = applied.dirtyRect || null;
              recognitionHadUpdates = Boolean(applied.hasMultiStrokeUpdates);
            }
          }
        }
      }
    }
  }

  const needsStage4 = !offloadRecognition && shouldOffloadPostSmoothing(stroke, {
    snapped,
    smoothness: strokeSmoothness,
    isWorkerAvailable: true,
    enableZoomOutPostSmoothing: pipelineCfg.enableZoomOutPostSmoothing,
    enableDiagonalWobbleFilter: pipelineCfg.enableDiagonalWobbleFilter,
    diagonalWobbleStrength: diagWobbleStrength,
    platformFamily: state.platform?.family,
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null
  });
  const runSyncStage4 = needsStage4 && (
    !workerAvail ||
    shouldRunSyncFastCommit({ pointCount: pts.length })
  );
  const shouldOffloadSmooth = needsStage4 && !runSyncStage4;

  if (!offloadRecognition && !shouldOffloadSmooth) {
    if (runSyncStage4) {
      const syncPts = computePostSmoothedPoints(pts, {
        smoothness: strokeSmoothness,
        algorithm: stroke.smoothingAlgorithm || state.smoothingAlgorithm || 'auto',
        platform: state.platform?.family || 'desktop',
        captureScale: stroke.captureScale || 1.0,
        enableDiagonalWobbleFilter: pipelineCfg.enableDiagonalWobbleFilter === true,
        diagonalWobbleStrength: diagWobbleStrength,
        enableZoomOutPostSmoothing: pipelineCfg.enableZoomOutPostSmoothing !== false,
        physicalDensityRatio: state.platform?.physicalDensityRatio ?? null
      });
      bakePostSmoothedPoints(stroke, syncPts, {
        enablePostCompaction: pipelineCfg.enablePostCompaction
      });
      pts = stroke.points;
      invalidateStrokeBBox(stroke);
    } else {
      if (shouldCompactPostStroke(stroke, {
        snapped,
        enablePostCompaction: pipelineCfg.enablePostCompaction
      })) {
        const compactedPts = compactStrokePointsPostWrite(pts, {
          captureScale: stroke.captureScale || 1.0,
          strokeSize: getStrokeBaseSize(stroke)
        });
        if (compactedPts !== pts) {
          _applyCompactedPoints(stroke, compactedPts);
          pts = compactedPts;
        }
      }
      stroke.postBaked = true;
    }
  }

  if (shouldOffloadSmooth || offloadRecognition) {
    setNonEnumerable(stroke, '_postSmoothPending', true);
  }

  const prewarmInkDark = isPaperDark(state.isDarkMode, state.paperColor);
  const perfTier = getStartupDevicePerfTier();
  const isIOS = state.platform?.family === 'ios';
  const workerAvailTiles = isTileWorkerAvailable();
  const activeTileDpr = _resolveActiveTileTargetDpr(perfTier, isIOS);
  const isOverviewZoom = isOverviewZoomMode({
    scale: viewport?.scale || 1,
    tileTargetDpr: activeTileDpr
  });
  const canStampDirectly =
    !offloadRecognition &&
    !shouldOffloadSmooth &&
    stroke.tool !== 'highlighter';
  const isAsyncPendingCommit =
    (offloadRecognition || shouldOffloadSmooth) &&
    !snapped &&
    extraStrokes.length === 0 &&
    stroke.tool !== 'highlighter';
  const preSmoothBuilt = (offloadRecognition && recogPlan)
    ? buildPostSmoothWorkerPayload(stroke)
    : null;

  // CRITICAL: sincronizzare i metadati PRIMA del push per preservare pageRev e tutte le tile in cache.
  const preMeta = ensurePageTileMeta(pageData);
  const prevOvVer = preMeta ? (preMeta.overviewVersion || 1) : 1;
  pageData.strokes.push(stroke);
  indexAppendedStroke(pageData);
  syncPageTileMetaStrokesLength(pageData);

  let stampRes = null;
  let commitNeedsWorker = !canStampDirectly;
  let commitNeedsSyncTransient = !canStampDirectly && stroke.tool !== 'pencil';

  if (canStampDirectly) {
    const rc = _buildStampContext();
    const isAndroid = state.platform?.family === 'android';
    stampRes = stampStrokeOntoCachedTiles(pageData, stroke, {
      inkDark: prewarmInkDark,
      perfTier,
      isIOS,
      isAndroid,
      renderContext: rc,
      targetDpr: activeTileDpr,
      skipInactiveBands: workerAvailTiles
    });
    const ovStamped = stampStrokeOntoCachedPageOverview(pageData, stroke, {
      inkDark: prewarmInkDark,
      perfTier,
      isIOS,
      isAndroid,
      renderContext: rc,
      expectedOverviewVersion: prevOvVer
    });
    const plan = resolveDirectStampCommitPlan({
      stampRes,
      ovStamped,
      isOverviewZoom,
      hasAnyOverviewEntry: Boolean(getCachedPageOverview(pageData, prewarmInkDark, { allowStale: true })),
      workerAvailable: workerAvailTiles,
      tool: stroke.tool,
      recognitionHadUpdates
    });
    commitNeedsWorker = plan.needsWorkerRefresh;
    commitNeedsSyncTransient = plan.allowSyncTransient;

    if (plan.keepTileFill) {
      setNonEnumerable(stroke, '_pendingTileFill', true);
      viewportCompositor.addPendingOverlayStroke(pageData, stroke);
    }

    for (let i = 0; i < extraStrokes.length; i++) {
      const ex = extraStrokes[i];
      const exMeta = ensurePageTileMeta(pageData);
      const exPrevOvVer = exMeta ? (exMeta.overviewVersion || 1) : 1;
      pageData.strokes.push(ex);
      indexAppendedStroke(pageData);
      syncPageTileMetaStrokesLength(pageData);
      const exStamp = stampStrokeOntoCachedTiles(pageData, ex, {
        inkDark: prewarmInkDark,
        perfTier,
        isIOS,
        isAndroid,
        renderContext: rc,
        targetDpr: activeTileDpr,
        skipInactiveBands: workerAvailTiles
      });
      const exOvStamped = stampStrokeOntoCachedPageOverview(pageData, ex, {
        inkDark: prewarmInkDark,
        perfTier,
        isIOS,
        isAndroid,
        renderContext: rc,
        expectedOverviewVersion: exPrevOvVer
      });
      const exPlan = resolveDirectStampCommitPlan({
        stampRes: exStamp,
        ovStamped: exOvStamped,
        isOverviewZoom,
        hasAnyOverviewEntry: Boolean(getCachedPageOverview(pageData, prewarmInkDark, { allowStale: true })),
        workerAvailable: workerAvailTiles,
        tool: ex.tool
      });
      if (exPlan.needsWorkerRefresh) {
        commitNeedsWorker = true;
      }
      if (exPlan.allowSyncTransient) {
        commitNeedsSyncTransient = true;
      }
      if (exPlan.keepTileFill) {
        setNonEnumerable(ex, '_pendingTileFill', true);
        viewportCompositor.addPendingOverlayStroke(pageData, ex);
      }
    }
  } else if (isAsyncPendingCommit) {
    viewportCompositor.addPendingOverlayStroke(pageData, stroke);
  } else {
    invalidateTilesForStroke(pageData, stroke);
    const hasStaleOv = isOverviewZoom && Boolean(getCachedPageOverview(pageData, prewarmInkDark, { allowStale: true }));
    if (workerAvailTiles && (stroke.tool === 'pencil' || hasStaleOv)) {
      setNonEnumerable(stroke, '_pendingTileFill', true);
      viewportCompositor.addPendingOverlayStroke(pageData, stroke);
    }
    if (stroke.tool === 'highlighter' || recognitionHadUpdates) {
      commitNeedsSyncTransient = true;
    }
    for (let i = 0; i < extraStrokes.length; i++) {
      const ex = extraStrokes[i];
      ensurePageTileMeta(pageData);
      pageData.strokes.push(ex);
      indexAppendedStroke(pageData);
      syncPageTileMetaStrokesLength(pageData);
      invalidateTilesForStroke(pageData, ex);
      if (workerAvailTiles && (ex.tool === 'pencil' || hasStaleOv)) {
        setNonEnumerable(ex, '_pendingTileFill', true);
        viewportCompositor.addPendingOverlayStroke(pageData, ex);
      }
    }
  }

  const commitDirtyRect = recognitionDirtyRect || _computeStrokeCommitDirtyRect(stroke, extraStrokes);
  noteWorkerTileEdit(pageData, commitDirtyRect, pts[pts.length - 1]);
  resetLiveOverlayStrokeStyles();
  const commitTimeline = activeInkTiming()?.timeline;
  const commitStart = commitTimeline ? performance.now() : 0;
  viewportCompositor.renderNow({
    reason: 'pointerUp',
    strokeId: stroke._diagStrokeId,
    pageData,
    dirtyPage: pageData,
    dirtyRect: commitDirtyRect,
    allowSyncTransient: !isAsyncPendingCommit && (!workerAvailTiles || commitNeedsSyncTransient),
    skipWorkerSchedule: true
  });
  commitTimeline?.work('commitRedraw', commitStart, stroke._diagStrokeId);

  if (!state.pendingShape && !(state.selectedStrokes && state.selectedStrokes.length > 0)) {
    const isOpaqueNonHl = (stroke.opacity == null || stroke.opacity >= 0.999) && stroke.tool !== 'highlighter';
    if (isOpaqueNonHl) {
      scheduleDeferredCommittedStrokeOverlayClear(pageData, stroke, extraStrokes);
    } else {
      clearCommittedStrokeOverlay(pageData, stroke, extraStrokes);
    }
  }
  clearPredictions(pageData, true);
  scheduleSave({ pageId: pageData.pageId });
  pushHistory({ immediate: true });
  if (cadInput) commitCadInput(stroke, cadInput);
  _recordQuickTapTouchDotIfEligible(pageData, stroke, performance.now());
  emit('ink:color-used', { color: stroke.color, tool: stroke.tool });
  state.currentStroke = null;

  _flushDeferredCommits(pageData);
  _flushDeferredSmoothRepaints(pageData);

  const origLen = pts.length;
  const origX0 = pts[0].x;
  const origY0 = pts[0].y;

  if (offloadRecognition && recogPlan) {
    const isStrokeIntact = () => Boolean(
      pageData &&
      Array.isArray(pageData.strokes) &&
      pageData.strokes.includes(stroke) &&
      stroke.points &&
      stroke.points.length === origLen &&
      stroke.points[0]?.x === origX0 &&
      stroke.points[0]?.y === origY0
    );

    const finishUnmatchedSyncOrFallback = () => {
      if (!isStrokeIntact()) {
        setNonEnumerable(stroke, '_postSmoothPending', false);
        viewportCompositor.removePendingOverlayStroke(pageData, stroke);
        return;
      }
      const curCfg = getInkPipelineConfig();
      const curSmoothness = getStrokeSmoothness(stroke);
      const curDiagStrength = state.settings?.diagonalWobbleStrength;
      const curWorkerAvail = isSmoothWorkerAvailable();
      const needOffloadSmooth = shouldOffloadPostSmoothing(stroke, {
        snapped: false,
        smoothness: curSmoothness,
        isWorkerAvailable: curWorkerAvail,
        enableZoomOutPostSmoothing: curCfg.enableZoomOutPostSmoothing,
        enableDiagonalWobbleFilter: curCfg.enableDiagonalWobbleFilter,
        diagonalWobbleStrength: curDiagStrength,
        platformFamily: state.platform?.family,
        physicalDensityRatio: state.platform?.physicalDensityRatio ?? null
      });
      if (needOffloadSmooth) {
        _dispatchPostSmoothStrokeInWorker(stroke, pageData, origLen, origX0, origY0);
        return;
      }
      const needSyncStage4 = !curWorkerAvail && shouldOffloadPostSmoothing(stroke, {
        snapped: false,
        smoothness: curSmoothness,
        isWorkerAvailable: true,
        enableZoomOutPostSmoothing: curCfg.enableZoomOutPostSmoothing,
        enableDiagonalWobbleFilter: curCfg.enableDiagonalWobbleFilter,
        diagonalWobbleStrength: curDiagStrength,
        platformFamily: state.platform?.family,
        physicalDensityRatio: state.platform?.physicalDensityRatio ?? null
      });
      let changed = false;
      let dirtyRect = null;
      if (needSyncStage4) {
        const origSnapshot = stroke.points;
        const pad = Math.max(28, Math.ceil(getStrokeBaseSize(stroke) * 4 + 14));
        const syncPts = computePostSmoothedPoints(origSnapshot, {
          smoothness: curSmoothness,
          algorithm: stroke.smoothingAlgorithm || state.smoothingAlgorithm || 'auto',
          platform: state.platform?.family || 'desktop',
          captureScale: stroke.captureScale || 1.0,
          enableDiagonalWobbleFilter: curCfg.enableDiagonalWobbleFilter === true,
          diagonalWobbleStrength: curDiagStrength,
          enableZoomOutPostSmoothing: curCfg.enableZoomOutPostSmoothing !== false,
          physicalDensityRatio: state.platform?.physicalDensityRatio ?? null
        });
        changed = _didPostSmoothChangePoints(origSnapshot, syncPts);
        if (changed) dirtyRect = _computeCombinedStrokeDirtyRect(stroke, syncPts, pad);
        bakePostSmoothedPoints(stroke, syncPts, { enablePostCompaction: curCfg.enablePostCompaction });
      } else {
        if (shouldCompactPostStroke(stroke, {
          snapped: false,
          enablePostCompaction: curCfg.enablePostCompaction
        })) {
          const compactedPts = compactStrokePointsPostWrite(stroke.points, {
            captureScale: stroke.captureScale || 1.0,
            strokeSize: getStrokeBaseSize(stroke)
          });
          if (compactedPts !== stroke.points) {
            _applyCompactedPoints(stroke, compactedPts);
            changed = true;
          }
        }
        stroke.postBaked = true;
      }
      setNonEnumerable(stroke, '_postSmoothPending', false);
      if (changed) {
        if (needSyncStage4) invalidateStrokeBBox(stroke);
        invalidateSpatialIndex(pageData);
        _commitFinishedStrokeToCache(pageData, stroke, { dirtyRect, hadGeomChange: true });
        scheduleSave({ pageId: pageData.pageId });
        coalescePostBakeHistory(pageData.pageId);
      } else {
        _commitFinishedStrokeToCache(pageData, stroke, { dirtyRect: null, hadGeomChange: false });
      }
    };

    recognizeAndSmoothInWorker(
      recogPlan.payload,
      preSmoothBuilt ? preSmoothBuilt.smoothPayload : null
    ).then((combined) => {
      if (!isStrokeIntact()) {
        setNonEnumerable(stroke, '_postSmoothPending', false);
        viewportCompositor.removePendingOverlayStroke(pageData, stroke);
        return;
      }
      const recogResult = combined && 'recogResult' in combined ? combined.recogResult : combined;
      const res = recogResult === null
        ? runReleaseRecognitionCore({ ...recogPlan.payload, userProfile: recogPlan.userProfile || null })
        : recogResult;
      if (res && res.matched) {
        const applied = applyReleaseRecognitionResult(stroke, pageData, res, {
          targetRefs: recogPlan.targetRefs,
          renderUpdates: false,
          invalidateSelfTiles: false
        });
        setNonEnumerable(stroke, '_postSmoothPending', false);
        if (applied.replacedWithTextBox) {
          viewportCompositor.removePendingOverlayStroke(pageData, stroke);
          if (applied.dirtyRect) invalidatePageTiles(pageData, applied.dirtyRect);
          if (getPageSurfaceElement(pageData)) {
            viewportCompositor.invalidateAndRender(pageData, applied.dirtyRect || null, {
              allowSyncTransient: true,
              allowDuringDrawing: true,
              scheduleWorkerRefetch: isTileWorkerAvailable()
            });
          } else if (isTileWorkerAvailable()) {
            viewportCompositor.scheduleDeferredWorkerRefresh(pageData, 750);
          }
          scheduleSave({ pageId: pageData.pageId });
          coalescePostBakeHistory(pageData.pageId);
          return;
        }
        if (applied.applied) {
          if (!applied.hasMultiStrokeUpdates) {
            _commitFinishedStrokeToCache(pageData, stroke, {
              dirtyRect: applied.dirtyRect,
              hadGeomChange: true
            });
          } else {
            if (applied.dirtyRect) invalidatePageTiles(pageData, applied.dirtyRect);
            else invalidateTilesForStroke(pageData, stroke);
            if (applied.dirtyRect && getPageSurfaceElement(pageData)) {
              _applyOrDeferSmoothRepaint(pageData, stroke, applied.dirtyRect, {
                removePendingOnFlush: true,
                immediate: true
              });
            } else {
              viewportCompositor.removePendingOverlayStroke(pageData, stroke);
              viewportCompositor.scheduleDeferredWorkerRefresh(pageData, 750);
              viewportCompositor.scheduleRender({
                pageData,
                allowSyncTransient: true,
                skipWorkerSchedule: Boolean(state.isDrawing || state.currentStroke)
              });
            }
          }
          scheduleSave({ pageId: pageData.pageId });
          coalescePostBakeHistory(pageData.pageId);
          return;
        }
      }
      if (combined && Array.isArray(combined.smoothedPoints)) {
        _applyWorkerSmoothedPoints(stroke, pageData, combined.smoothedPoints);
        return;
      }
      finishUnmatchedSyncOrFallback();
    }).catch(() => {
      finishUnmatchedSyncOrFallback();
    });
  } else if (shouldOffloadSmooth) {
    _dispatchPostSmoothStrokeInWorker(stroke, pageData, origLen, origX0, origY0);
  } else if (commitNeedsWorker) {
    viewportCompositor.scheduleDeferredWorkerRefresh(pageData, 750);
  }

  return 'ink';
}

function _resolveActiveTileTargetDpr(perfTier, isIOS) {
  const deviceDpr = state.platform?.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
  const family = state.platform?.family || 'desktop';
  const isAndroid = family === 'android';
  const isPhone = state.platform?.viewportClass === 'phone';
  const tierCfg = getTierPipelineConfig({ perfTier, deviceDpr, isIOS, isAndroid, isPhone });
  const profileMaxRenderDpr = getDeviceProfile(family)?.rendering?.maxRenderDpr;
  const maxRenderDpr = profileMaxRenderDpr != null
    ? Math.min(profileMaxRenderDpr, tierCfg.maxTileDpr)
    : tierCfg.maxTileDpr;
  return computeAdaptiveTileDpr({
    scale: viewport?.scale || 1,
    deviceDpr,
    perfTier,
    maxRenderDpr,
    maxZoomDpr: tierCfg.maxTileDpr
  });
}

function _scheduleDeferredCommitFlush(pageData) {
  if (!pageData || pageData._deferredCommitTimer) return;
  const timerId = setTimeout(() => {
    setNonEnumerable(pageData, '_deferredCommitTimer', null);
    _flushDeferredCommits(pageData);
  }, 180);
  setNonEnumerable(pageData, '_deferredCommitTimer', timerId);
}

function _flushDeferredCommits(pageData) {
  if (pageData?._deferredCommitTimer) {
    clearTimeout(pageData._deferredCommitTimer);
    setNonEnumerable(pageData, '_deferredCommitTimer', null);
  }
  const queue = pageData?._pendingCommitQueue;
  if (!Array.isArray(queue) || queue.length === 0) return;
  if (!Array.isArray(state.pages) || !state.pages.includes(pageData)) {
    queue.length = 0;
    return;
  }
  if (state.isDrawing || state.currentStroke) {
    _scheduleDeferredCommitFlush(pageData);
    return;
  }
  const batch = queue.splice(0, queue.length);
  const strokes = Array.isArray(pageData?.strokes) ? pageData.strokes : null;
  for (let i = 0; i < batch.length; i++) {
    const item = batch[i];
    if (!item || !item.stroke) continue;
    setNonEnumerable(item.stroke, '_awaitingCommit', false);
    if (!strokes || !strokes.includes(item.stroke)) {
      viewportCompositor.removePendingOverlayStroke(pageData, item.stroke);
      continue;
    }
    _commitFinishedStrokeToCache(pageData, item.stroke, {
      dirtyRect: item.dirtyRect || null,
      hadGeomChange: Boolean(item.hadGeomChange)
    });
  }
}

function _commitFinishedStrokeToCache(pageData, stroke, { dirtyRect = null, hadGeomChange = false } = {}) {
  if (!pageData || !stroke) return;
  if (state.isDrawing || state.currentStroke) {
    setNonEnumerable(stroke, '_awaitingCommit', true);
    viewportCompositor.addPendingOverlayStroke(pageData, stroke);
    let queue = pageData._pendingCommitQueue;
    if (!Array.isArray(queue)) {
      queue = [];
      setNonEnumerable(pageData, '_pendingCommitQueue', queue);
    }
    if (!queue.some((q) => q && q.stroke === stroke)) {
      queue.push({ stroke, dirtyRect, hadGeomChange });
    }
    _scheduleDeferredCommitFlush(pageData);
    return;
  }

  setNonEnumerable(stroke, '_awaitingCommit', false);
  const preMeta = ensurePageTileMeta(pageData);
  const prevOvVer = preMeta ? (preMeta.overviewVersion || 1) : 1;
  const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
  const perfTier = getStartupDevicePerfTier();
  const isIOS = state.platform?.family === 'ios';
  const isAndroid = state.platform?.family === 'android';
  const workerAvail = isTileWorkerAvailable();
  const activeTileDpr = _resolveActiveTileTargetDpr(perfTier, isIOS);
  const rc = _buildStampContext();

  const stamp = stroke.tool !== 'highlighter'
    ? stampStrokeOntoCachedTiles(pageData, stroke, {
        inkDark,
        perfTier,
        isIOS,
        isAndroid,
        renderContext: rc,
        targetDpr: activeTileDpr,
        skipInactiveBands: workerAvail
      })
    : null;

  const commitDirtyRect = dirtyRect || _computeStrokeCommitDirtyRect(stroke);
  const isOverviewZoom = isOverviewZoomMode({
    scale: viewport?.scale || 1,
    tileTargetDpr: activeTileDpr
  });

  if (stamp && stamp.patched > 0 && stamp.invalidated === 0) {
    const ovStamped = stampStrokeOntoCachedPageOverview(pageData, stroke, {
      inkDark,
      perfTier,
      isIOS,
      isAndroid,
      renderContext: rc,
      expectedOverviewVersion: prevOvVer
    });
    const plan = resolveDirectStampCommitPlan({
      stampRes: stamp,
      ovStamped,
      isOverviewZoom,
      hasAnyOverviewEntry: Boolean(getCachedPageOverview(pageData, inkDark, { allowStale: true })),
      workerAvailable: workerAvail,
      tool: stroke.tool
    });

    if (!plan.needsWorkerRefresh && !plan.keepTileFill) {
      setNonEnumerable(stroke, '_pendingTileFill', false);
      viewportCompositor.removePendingOverlayStroke(pageData, stroke);
      viewportCompositor.scheduleRender({
        dirtyPage: pageData,
        dirtyRect: commitDirtyRect,
        skipWorkerSchedule: Boolean(state.isDrawing || state.currentStroke)
      });
      return;
    }

    if (plan.keepTileFill) {
      setNonEnumerable(stroke, '_pendingTileFill', true);
      viewportCompositor.addPendingOverlayStroke(pageData, stroke);
    } else {
      setNonEnumerable(stroke, '_pendingTileFill', false);
      viewportCompositor.removePendingOverlayStroke(pageData, stroke);
    }

    if (plan.needsWorkerRefresh) {
      viewportCompositor.scheduleDeferredWorkerRefresh(pageData, 750);
    }
    viewportCompositor.scheduleRender({
      pageData,
      dirtyPage: pageData,
      dirtyRect: commitDirtyRect,
      allowSyncTransient: plan.allowSyncTransient,
      skipWorkerSchedule: Boolean(state.isDrawing || state.currentStroke)
    });
    return;
  }

  const keepFillUntilWorker = Boolean(
    workerAvail &&
    (!stamp || stamp.patched === 0 || stamp.invalidated > 0) &&
    stroke.tool !== 'highlighter'
  );
  if (keepFillUntilWorker) {
    setNonEnumerable(stroke, '_pendingTileFill', true);
    viewportCompositor.addPendingOverlayStroke(pageData, stroke);
  } else {
    setNonEnumerable(stroke, '_pendingTileFill', false);
    viewportCompositor.removePendingOverlayStroke(pageData, stroke);
  }

  const hadTileInvalidation = Boolean(stamp && stamp.invalidated > 0);
  if (hadGeomChange && (hadTileInvalidation || stroke.tool === 'highlighter' || !keepFillUntilWorker)) {
    if (dirtyRect) invalidatePageTiles(pageData, dirtyRect);
    else invalidateTilesForStroke(pageData, stroke);
    if (dirtyRect && getPageSurfaceElement(pageData)) {
      _applyOrDeferSmoothRepaint(pageData, stroke, dirtyRect, {
        allowSyncTransient: !keepFillUntilWorker || stroke.tool !== 'pencil'
      });
      return;
    }
  }
  viewportCompositor.scheduleDeferredWorkerRefresh(pageData, 750);
  viewportCompositor.scheduleRender({
    pageData,
    dirtyPage: pageData,
    dirtyRect: commitDirtyRect,
    allowSyncTransient: !workerAvail || stroke.tool !== 'pencil',
    skipWorkerSchedule: Boolean(state.isDrawing || state.currentStroke)
  });
}

function _applyWorkerSmoothedPoints(stroke, pageData, smoothedPoints) {
  setNonEnumerable(stroke, '_postSmoothPending', false);
  const origPts = stroke.points;
  const hasValidSmoothed = Boolean(Array.isArray(smoothedPoints) && smoothedPoints.length > 0);
  const smoothedCandidate = hasValidSmoothed ? smoothedPoints : origPts;
  const geomChanged = hasValidSmoothed && _didPostSmoothChangePoints(origPts, smoothedCandidate);
  const pad = Math.max(28, Math.ceil(getStrokeBaseSize(stroke) * 4 + 14));
  const dirtyRect = geomChanged ? _computeCombinedStrokeDirtyRect(stroke, smoothedCandidate, pad) : null;

  const compactCfg = getInkPipelineConfig();
  bakePostSmoothedPoints(stroke, smoothedCandidate, {
    enablePostCompaction: compactCfg.enablePostCompaction
  });
  invalidateStrokeBBox(stroke);
  invalidateSpatialIndex(pageData);

  _commitFinishedStrokeToCache(pageData, stroke, {
    dirtyRect,
    hadGeomChange: geomChanged
  });
  scheduleSave({ pageId: pageData.pageId });
  coalescePostBakeHistory(pageData.pageId);
}

function _dispatchPostSmoothStrokeInWorker(stroke, pageData, origLen, origX0, origY0) {
  schedulePostSmoothStrokeInWorker(stroke).then((res) => {
    if (!pageData || !Array.isArray(pageData.strokes) || !pageData.strokes.includes(stroke)) {
      setNonEnumerable(stroke, '_postSmoothPending', false);
      viewportCompositor.removePendingOverlayStroke(pageData, stroke);
      return;
    }
    if (!stroke.points || stroke.points.length !== origLen) {
      setNonEnumerable(stroke, '_postSmoothPending', false);
      viewportCompositor.removePendingOverlayStroke(pageData, stroke);
      return;
    }
    if (stroke.points[0]?.x !== origX0 || stroke.points[0]?.y !== origY0) {
      setNonEnumerable(stroke, '_postSmoothPending', false);
      viewportCompositor.removePendingOverlayStroke(pageData, stroke);
      return;
    }

    _applyWorkerSmoothedPoints(stroke, pageData, res?.points || null);
  }).catch(() => {
    setNonEnumerable(stroke, '_postSmoothPending', false);
    if (pageData && Array.isArray(pageData.strokes) && pageData.strokes.includes(stroke)) {
      if (!stroke.postBaked && shouldCompactPostStroke(stroke, {
        snapped: false,
        enablePostCompaction: getInkPipelineConfig().enablePostCompaction
      })) {
        const compacted = compactStrokePointsPostWrite(stroke.points, {
          captureScale: stroke.captureScale || 1.0,
          strokeSize: getStrokeBaseSize(stroke)
        });
        if (compacted !== stroke.points) {
          _applyCompactedPoints(stroke, compacted);
          invalidateSpatialIndex(pageData);
          scheduleSave({ pageId: pageData.pageId });
          coalescePostBakeHistory(pageData.pageId);
        }
      }
      stroke.postBaked = true;
      _commitFinishedStrokeToCache(pageData, stroke, { dirtyRect: null, hadGeomChange: false });
    } else {
      viewportCompositor.removePendingOverlayStroke(pageData, stroke);
    }
  });
}

function _runSmoothRepaint(pageData, _stroke, dirtyRect, {
  removePendingOnFlush = false,
  allowSyncTransient = true,
  immediate = false
} = {}) {
  if (removePendingOnFlush && _stroke) {
    viewportCompositor.removePendingOverlayStroke(pageData, _stroke);
  }
  if (!getPageSurfaceElement(pageData)) return;
  viewportCompositor.invalidateAndRender(pageData, dirtyRect || null, {
    allowSyncTransient,
    delayWorkerMs: 750,
    immediate
  });
}

function _scheduleDeferredSmoothFlush(pageData) {
  if (!pageData || pageData._deferredSmoothTimer) return;
  const timerId = setTimeout(() => {
    setNonEnumerable(pageData, '_deferredSmoothTimer', null);
    _flushDeferredSmoothRepaints(pageData);
  }, 220);
  setNonEnumerable(pageData, '_deferredSmoothTimer', timerId);
}

function _flushDeferredSmoothRepaints(pageData) {
  if (pageData?._deferredSmoothTimer) {
    clearTimeout(pageData._deferredSmoothTimer);
    setNonEnumerable(pageData, '_deferredSmoothTimer', null);
  }
  const pending = pageData?._pendingSmoothRepaints;
  if (!Array.isArray(pending) || pending.length === 0) return;
  if (!Array.isArray(state.pages) || !state.pages.includes(pageData)) {
    pending.length = 0;
    return;
  }
  if (state.isDrawing || state.currentStroke) {
    _scheduleDeferredSmoothFlush(pageData);
    return;
  }
  const batch = pending.splice(0, pending.length);
  const strokes = Array.isArray(pageData?.strokes) ? pageData.strokes : null;
  for (let i = 0; i < batch.length; i++) {
    const item = batch[i];
    if (!item || !item.stroke || !item.dirtyRect) continue;
    if (!strokes || !strokes.includes(item.stroke)) {
      viewportCompositor.removePendingOverlayStroke(pageData, item.stroke);
      continue;
    }
    _runSmoothRepaint(pageData, item.stroke, item.dirtyRect, {
      removePendingOnFlush: item.removePendingOnFlush,
      allowSyncTransient: item.allowSyncTransient,
      immediate: item.immediate
    });
  }
}

function _applyOrDeferSmoothRepaint(pageData, stroke, dirtyRect, {
  removePendingOnFlush = false,
  allowSyncTransient = true,
  immediate = false
} = {}) {
  if (state.isDrawing || state.currentStroke) {
    let pending = pageData._pendingSmoothRepaints;
    if (!Array.isArray(pending)) {
      pending = [];
      setNonEnumerable(pageData, '_pendingSmoothRepaints', pending);
    }
    const existingIdx = pending.findIndex((item) => item && item.stroke === stroke);
    const nextItem = {
      stroke,
      dirtyRect,
      removePendingOnFlush,
      allowSyncTransient,
      immediate
    };
    if (existingIdx >= 0) {
      pending[existingIdx] = nextItem;
    } else {
      pending.push(nextItem);
    }
    _scheduleDeferredSmoothFlush(pageData);
    return;
  }
  _runSmoothRepaint(pageData, stroke, dirtyRect, {
    removePendingOnFlush,
    allowSyncTransient,
    immediate
  });
}