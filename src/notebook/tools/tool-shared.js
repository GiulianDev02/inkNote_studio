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
  getStrokeSmoothness,
  invalidateStrokeLiveWidths
} from '../render/stroke-renderer.js';
import { resolveStrokeCurveOpts } from '../render/stroke-geometry.js';
import {
  markOverlayDirty,
  shouldRebaseAfterInitialDot,
  trackOverlayDirtyPoints,
  clearOverlayBBox,
  clearActiveOverlayDirtyRect,
  computeCompactOverlayStrokeDirtyPad,
  beginViewportLivePageTransform,
  endViewportLivePageTransform,
  applyLiveOverlayStrokeStyles
} from '../render/canvas-overlay.js';
import {
  syncLiveOverlayStrokeDisplayPoints,
  planRollingLiveTailRedraw
} from './filters/live-overlay-filter.js';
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
import { getInkPipelineConfig } from './filters/pipeline-config.js';
import {
  pushPointsToBatch,
  getPendingBatchPoints,
  scheduleInputFlush,
  cancelInputFlush,
  forceInputFlushNow
} from '../ink-engine/input-buffer.js';
import {
  activeInkTiming,
  isInputDiagRecording,
  recordDiagBatchSummary
} from '../ink-engine/input-diagnostics.js';
import {
  copyRawAnchorPoint,
  resolvePreprocessDedupThreshold,
  resolvePreprocessReboundThreshold,
  filterEssentialBatch,
  preprocessInputBatch,
  applyLandingHookFix
} from './filters/preprocess.js';
import { captureNumericBatch, wantsNumericInk } from './shapes/recognition-ink.js';
import { createLiveFilter } from './filters/live-filter.js';
import { getHoldMoveTolerancePx } from './shapes/line-snap.js';
import {
  shouldSuspendPredictionForLazyString,
  normalizeStabilizerAlgorithm
} from './filters/live-stabilizer.js';
import {
  getCanvasRect,
  getPageSurfaceElement,
  screenPointToPage,
  pagePointToScreen,
  seedLastValidPenPressure
} from './pointer-utils.js';

// Hold-to-snap stile GoodNotes SOLO per forme geometriche (cerchi, ellissi, rettangoli, triangoli)
const HOLD_SNAP_DELAY_MS = 320;

let _holdSnapTimer = null;
let _holdPageData = null;
let _predIdleClearTimer = null;
let _predIdlePageData = null;

export function cancelPredictionIdleClear() {
  if (_predIdleClearTimer !== null) {
    clearTimeout(_predIdleClearTimer);
    _predIdleClearTimer = null;
  }
  _predIdlePageData = null;
}

function _armPredictionIdleClear(pageData, delayMs = 48) {
  cancelPredictionIdleClear();
  _predIdlePageData = pageData;
  _predIdleClearTimer = setTimeout(() => {
    _predIdleClearTimer = null;
    const targetPage = _predIdlePageData;
    _predIdlePageData = null;
    if (targetPage && targetPage._lastPredBBox) {
      clearPredictions(targetPage);
    }
  }, delayMs);
}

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

export function noteRawPointerMoveForHold(stroke, clientX, clientY, profile = null) {
  if (!stroke || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
  const effProfile = profile || stroke._deviceProfile || getDeviceProfile(state.platform?.family);
  const holdTol = getHoldMoveTolerancePx(1.0, effProfile, state.platform?.physicalDensityRatio ?? null);
  if (stroke._rawHoldX === undefined) {
    setNonEnumerable(stroke, '_rawHoldX', clientX);
    setNonEnumerable(stroke, '_rawHoldY', clientY);
    stroke._lastMoveTime = performance.now();
    return;
  }
  const dx = clientX - stroke._rawHoldX;
  const dy = clientY - stroke._rawHoldY;
  if (fastHypot(dx, dy) > holdTol) {
    stroke._rawHoldX = clientX;
    stroke._rawHoldY = clientY;
    stroke._lastMoveTime = performance.now();
    clearLineHoldTimer();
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
    const now = performance.now();
    const lastMove = stroke._lastMoveTime || stroke.startTime || now;
    const remaining = HOLD_SNAP_DELAY_MS - (now - lastMove);
    if (remaining > 16) {
      _armShapeHoldTimer(targetPage, stroke, remaining);
      return;
    }
    const pts = stroke.points;
    if (!pts || pts.length < 4) return;
    if (state.snapLines !== false && trySnapLineDuringDraw(targetPage, stroke)) {
      activeInkTiming()?.timeline.event('holdSnap', now, {
        strokeId: stroke._diagStrokeId || 0,
        kind: 'line',
        points: pts.length,
        idleMs: Math.round(now - lastMove)
      });
      if (navigator.vibrate) { try { navigator.vibrate(10); } catch {} }
      return;
    }
    if (_hasGeometricHoldShapesEnabled() && pts.length >= 8 && trySnapGeometricShapeDuringDraw(targetPage, stroke)) {
      activeInkTiming()?.timeline.event('holdSnap', now, {
        strokeId: stroke._diagStrokeId || 0,
        kind: 'shape',
        points: pts.length,
        idleMs: Math.round(now - lastMove)
      });
      if (navigator.vibrate) { try { navigator.vibrate(10); } catch {} }
    }
  }, delayMs);
}

const _preprocessedBatchScratch = [];
const _ingestOptsScratch = {
  stabilization: 0,
  stabilizerAlgorithm: 'one-euro',
  pressureSmoothing: 0,
  scale: 1,
  lazyString: false,
  physicalDensityRatio: null,
  baseJitterStrength: 50,
  diagonalWobbleStrength: 65,
  pipelineConfig: null
};
const _overlayStyleScratch = { opacity: 1, blendMode: '' };
const _dirtyTrackOptsScratch = { fromIdx: 0 };
const _batchDrawOptsScratch = {
  preserveTransform: true,
  liveSegment: true,
  rollingTailRedraw: false,
  clipRect: null
};
const _txOptsScratch = { clipPixelRect: null };
const _liveSyncOptsScratch = {
  tool: 'pen',
  style: 'solid',
  isShape: false,
  smoothness: 0,
  captureScale: 1,
  platformFamily: 'desktop',
  physicalDensityRatio: null,
  enableZoomOutPostSmoothing: true,
  forceRebuild: false
};
const _rollingPlanScratch = { mode: 'incremental', fromIdx: 0, dirtyBBox: null, clipRanges: null };
const _rollingDirtyBBoxScratch = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
const _rollingClipRangesScratch = [];
const _rollingPlanOptsScratch = {
  displayPts: null,
  drawnIdx: 0,
  maxRebasePts: 12,
  maxLoopRedrawPoints: 220,
  pad: 24,
  prevRawTip: null,
  out: _rollingPlanScratch,
  dirtyBBoxOut: _rollingDirtyBBoxScratch,
  clipRangesOut: _rollingClipRangesScratch
};
const _rafPredOptsScratch = {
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
const _emptyArrScratch = [];
const _delegatedOptsScratch = {
  enabled: true,
  tool: 'pen',
  color: '#000000',
  strokeWidth: 3,
  widthScale: null,
  lastPointWidth: null,
  isDarkMode: false,
  paperColor: null,
  scale: 1.0,
  scribbleMode: false,
  hasPendingShape: false,
  presentationArea: null
};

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
    essential: !getInkPipelineConfig().useLegacyLiveFilters,
    initialPoint: firstPt,
    platform: profile,
    caps,
    pointerType: firstPt.pointerType || 'pen',
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
    coordSpace,
    baseJitterStrength: state.settings?.baseJitterStrength,
    diagonalWobbleStrength: state.settings?.diagonalWobbleStrength,
    stabilizerAlgorithm: normalizeStabilizerAlgorithm(stroke._stabilizerAlgorithm || state.stabilizerAlgorithm),
    committedPoints: committedTarget
  });
  setNonEnumerable(stroke, '_pipeline', filter);
  return filter;
}

function _appendCommittedPoint(stroke, committedPt, pageData, profile, pipelineCfg, rect = null) {
  const isScreenSpace = stroke._coordSpace === 'screen';
  const effStab = stroke.stabilization != null ? stroke.stabilization : (state.stabilization ?? 0);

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

    if (pipelineCfg?.enableLandingFix && applyLandingHookFix(stroke._screenPoints, profile, effStab, {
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
    if (pipelineCfg?.enableLandingFix && applyLandingHookFix(stroke.points, profile, effStab, {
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
    const tx = beginViewportLivePageTransform(pageData);
    if (tx && tx.ctx) {
      try {
        markOverlayDirty(pageData);
        drawScribbleSegment(tx.ctx, stroke, tx.effectiveDpr || 1, { preserveTransform: true });
      } finally {
        endViewportLivePageTransform(tx);
      }
    }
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
    seedLastValidPenPressure(rawPoint.pressure);
  }

  // iPadOS Apple Pencil a volte emette pressure=0 sul pointerdown iniziale prima
  // del primo valore reale su pointermove: sostituisce retroattivamente il fallback 0.28
  // con una rampa progressiva morbida (0.72 -> 1.0) se presenti più campioni sintetici.
  if (stroke._pendingInitialPressure && rawPoint.pointerType === 'pen' && !rawPoint._pressureFallback) {
    const synCount = Math.min(stroke.points.length, stroke._syntheticPointCount || 1);
    const targetP = rawPoint.pressure;
    for (let i = 0; i < synCount; i++) {
      const p = synCount > 1
        ? targetP * (0.72 + 0.28 * (i / synCount))
        : targetP;
      stroke.points[i].pressure = p;
      if (Array.isArray(stroke._screenPoints) && i < stroke._screenPoints.length) {
        stroke._screenPoints[i].pressure = p;
      }
    }
    stroke._pendingInitialPressure = false;
    stroke._syntheticPointCount = 0;
    filter.seedInitialPressure(targetP, synCount);
    seedLastValidPenPressure(targetP);
    invalidateStrokeLiveWidths(stroke);
    if ((stroke._drawnIdx || 0) > 0) {
      stroke._needsOverlayRebase = true;
    } else if (stroke.points.length >= 1 && getPageSurfaceElement(pageData)) {
      stroke._initialDotDirty = true;
    }
  }

  if (stroke._pendingInitialPressure && rawPoint.pointerType === 'pen' && rawPoint._pressureFallback) {
    stroke._syntheticPointCount = (stroke._syntheticPointCount || 1) + 1;
  }
  if (rawPoint.timeStamp > 0) stroke._lastPointTs = rawPoint.timeStamp;

  copyRawAnchorPoint(stroke._lastRawAcceptedPt, rawPoint);

  const cfg = pipelineCfg || getInkPipelineConfig();
  _ingestOptsScratch.stabilization = stroke.stabilization != null ? stroke.stabilization : state.stabilization;
  _ingestOptsScratch.stabilizerAlgorithm = stroke._stabilizerAlgorithm || state.stabilizerAlgorithm;
  _ingestOptsScratch.pressureSmoothing = stroke.pressureSmoothing != null
    ? stroke.pressureSmoothing
    : (state.pressureSmoothing ?? 0);
  _ingestOptsScratch.scale = viewport.scale;
  _ingestOptsScratch.lazyString = stroke.lazyString !== undefined ? !!stroke.lazyString : !!state.lazyString;
  _ingestOptsScratch.physicalDensityRatio = state.platform?.physicalDensityRatio ?? null;
  _ingestOptsScratch.baseJitterStrength = state.settings?.baseJitterStrength;
  _ingestOptsScratch.diagonalWobbleStrength = state.settings?.diagonalWobbleStrength;
  _ingestOptsScratch.pipelineConfig = cfg;
  const committed = filter.ingestSample(rawPoint, _ingestOptsScratch);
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

function _renderBatchTarget(pageData, drawnIdx, { clipPixelRect = null, dirtyFromIdx = null, clipRect = null, rollingTailRedraw = false, clipRanges = null, endIdx = null } = {}) {
  if (!state.currentStroke || !pageData) return;

  const stroke = state.currentStroke;
  const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
  const isCumulHl = stroke.tool === 'highlighter' && !!stroke.cumulativeOverlap;
  const inkDark = isPaperDark(state.isDarkMode, state.paperColor);

  _txOptsScratch.clipPixelRect = clipPixelRect;
  const tx = beginViewportLivePageTransform(pageData, _txOptsScratch);
  if (!tx || !tx.ctx) return;

  try {
    _overlayStyleScratch.opacity = (!isCumulHl && opacity < 1.0) ? opacity : 1;
    _overlayStyleScratch.blendMode = stroke.tool === 'highlighter'
      ? (inkDark ? 'screen' : 'multiply')
      : '';
    applyLiveOverlayStrokeStyles(_overlayStyleScratch);

    const commitEnd = (Number.isFinite(endIdx) && endIdx > drawnIdx && endIdx < stroke.points.length)
      ? (endIdx | 0)
      : stroke.points.length;

    markOverlayDirty(pageData);
    const dirtyStart = dirtyFromIdx != null ? dirtyFromIdx : drawnIdx;
    _dirtyTrackOptsScratch.fromIdx = Math.max(0, dirtyStart - 1);
    trackOverlayDirtyPoints(stroke, stroke.points, _dirtyTrackOptsScratch);
    _batchDrawOptsScratch.preserveTransform = true;
    _batchDrawOptsScratch.liveSegment = true;
    _batchDrawOptsScratch.rollingTailRedraw = rollingTailRedraw;
    _batchDrawOptsScratch.clipRect = clipRect;
    const effDpr = tx.effectiveDpr || 1;
    if (Array.isArray(clipRanges) && clipRanges.length > 0) {
      for (let i = 0; i < clipRanges.length; i++) {
        const range = clipRanges[i];
        _batchDrawOptsScratch.endIdx = range.toIdx;
        drawIncrementalBatch(tx.ctx, stroke, range.fromIdx, effDpr, 0, 0, _batchDrawOptsScratch);
      }
      _batchDrawOptsScratch.endIdx = null;
    } else {
      _batchDrawOptsScratch.endIdx = commitEnd < stroke.points.length ? commitEnd : null;
      drawIncrementalBatch(tx.ctx, stroke, drawnIdx, effDpr, 0, 0, _batchDrawOptsScratch);
      _batchDrawOptsScratch.endIdx = null;
    }
    stroke._drawnIdx = commitEnd;
    return true;
  } finally {
    endViewportLivePageTransform(tx);
  }
}

function _shouldHoldBackLiveTipForPrediction(stroke, pageData, pipeCfg) {
  if (!stroke || !pipeCfg?.enablePrediction || state.scribbleMode || state.pendingShape) return false;
  const isPenStroke = stroke._lastRawPointerEvent?.pointerType === 'pen' ||
    stroke.points?.[0]?.pointerType === 'pen';
  if (!isPenStroke) return false;
  const presentationArea = pageData ? getPageSurfaceElement(pageData) : null;
  if (state.settings?.delegatedInk === true &&
      presentationArea &&
      isDelegatedInkReady(presentationArea) &&
      shouldUseDelegatedInk({
        enabled: true,
        tool: stroke.tool,
        scribbleMode: !!state.scribbleMode,
        hasPendingShape: !!state.pendingShape
      })) {
    return false;
  }
  const activeStabAlgo = stroke._stabilizerAlgorithm || state.stabilizerAlgorithm;
  if (stroke.lazyString &&
      activeStabAlgo !== 'spring' &&
      shouldSuspendPredictionForLazyString(
        stroke.stabilization != null ? stroke.stabilization : state.stabilization,
        viewport.scale
      )) {
    return false;
  }
  return true;
}

function _flushOverlayForActiveStroke(pageData, drawnIdx) {
  const stroke = state.currentStroke;
  if (!stroke || !state.isDrawing || state.pendingShape || state.scribbleMode) return;
  const isCumulHl = stroke.tool === 'highlighter' && !!stroke.cumulativeOverlap;
  if (stroke.points.length >= 2) {
    const pipeCfg = getInkPipelineConfig();
    const curveCfg = resolveStrokeCurveOpts(stroke, pipeCfg);
    const isPencil = stroke.tool === 'pencil';
    const isSolidPenOrMarker = (stroke.tool === 'pen' || stroke.tool === 'marker') &&
      (!stroke.style || stroke.style === 'solid') &&
      !stroke.isShape;
    const enableLivePenTail = stroke.tool === 'pen' && pipeCfg.enableLivePenTailRedraw === true;
    const isSolidAppendOnly = isSolidPenOrMarker && !pipeCfg.disableVisualFilters && !enableLivePenTail;
    const maxRebasePts = isCumulHl ? 120 : (isPencil ? 8 : 12);
    const needsFullRebaseFlag = Boolean(stroke._needsOverlayRebase || stroke._initialDotDirty);
    const targetEnd = (isSolidAppendOnly && _shouldHoldBackLiveTipForPrediction(stroke, pageData, pipeCfg))
      ? Math.max(1, stroke.points.length - 1)
      : stroke.points.length;

    if (!needsFullRebaseFlag && drawnIdx >= targetEnd) {
      return;
    }

    const profile = stroke._deviceProfile || getDeviceProfile(state.platform?.family);
    let displayPts = stroke.points;
    if ((isSolidPenOrMarker || isPencil) && !pipeCfg.disableVisualFilters && (needsFullRebaseFlag || !isSolidAppendOnly)) {
      _liveSyncOptsScratch.tool = stroke.tool;
      _liveSyncOptsScratch.style = stroke.style || 'solid';
      _liveSyncOptsScratch.isShape = false;
      _liveSyncOptsScratch.smoothness = getStrokeSmoothness(stroke);
      _liveSyncOptsScratch.captureScale = (Number.isFinite(stroke.captureScale) && stroke.captureScale > 0) ? stroke.captureScale : 1.0;
      _liveSyncOptsScratch.platformFamily = profile.family;
      _liveSyncOptsScratch.physicalDensityRatio = state.platform?.physicalDensityRatio ?? null;
      _liveSyncOptsScratch.enableZoomOutPostSmoothing = pipeCfg.enableZoomOutPostSmoothing !== false;
      _liveSyncOptsScratch.forceRebuild = needsFullRebaseFlag;
      displayPts = syncLiveOverlayStrokeDisplayPoints(stroke, _liveSyncOptsScratch);
    }

    if (needsFullRebaseFlag) {
      stroke._needsOverlayRebase = false;
      stroke._initialDotDirty = false;
      stroke._dashOffset = null;
      clearActiveOverlayDirtyRect(pageData, stroke, { resetStyles: false });
      return _renderBatchTarget(pageData, 0, {
        rollingTailRedraw: true,
        endIdx: targetEnd < stroke.points.length ? targetEnd : null
      });
    }

    // Append immediately through the newest real sample. A predicted bridge
    // can cover one provisional endpoint only while prediction is active.
    if (isSolidAppendOnly) {
      if (targetEnd < stroke.points.length && drawnIdx === 0 && targetEnd === 1) {
        stroke._drawnIdx = 1;
        return;
      }
      return _renderBatchTarget(pageData, drawnIdx, {
        endIdx: targetEnd < stroke.points.length ? targetEnd : null
      });
    }

    const canLiveSplineRebase = drawnIdx > 0 &&
      stroke.points.length <= maxRebasePts &&
      (stroke.tool !== 'highlighter' || isCumulHl) &&
      (!stroke.style || stroke.style === 'solid') &&
      !stroke.isShape &&
      (curveCfg.enableSplineCurves || isPencil || isCumulHl);
    if (canLiveSplineRebase) {
      stroke._dashOffset = null;
      clearActiveOverlayDirtyRect(pageData, stroke, { resetStyles: false });
      return _renderBatchTarget(pageData, 0, { rollingTailRedraw: true });
    }

    if ((isPencil || enableLivePenTail) && !pipeCfg.disableVisualFilters && drawnIdx > 0 && drawnIdx < stroke.points.length) {
      const baseMaxLoopPts = profile.rendering?.redrawActiveMaxPoints || 220;
      const maxLoopRedrawPoints = Math.min(baseMaxLoopPts, 160);
      _rollingPlanOptsScratch.displayPts = displayPts;
      _rollingPlanOptsScratch.drawnIdx = drawnIdx;
      _rollingPlanOptsScratch.maxRebasePts = maxRebasePts;
      _rollingPlanOptsScratch.maxLoopRedrawPoints = maxLoopRedrawPoints;
      _rollingPlanOptsScratch.pad = computeCompactOverlayStrokeDirtyPad(stroke);
      _rollingPlanOptsScratch.prevRawTip = stroke.points[drawnIdx - 1] || null;
      const plan = planRollingLiveTailRedraw(_rollingPlanOptsScratch);
      if ((plan.mode === 'tail-clip-slice' || plan.mode === 'tail-clip-full') && plan.dirtyBBox) {
        const clipPixelRect = clearOverlayBBox(pageData, plan.dirtyBBox, { resetStyles: false });
        if (clipPixelRect) {
          return _renderBatchTarget(pageData, plan.fromIdx, {
            clipPixelRect,
            dirtyFromIdx: drawnIdx,
            clipRect: plan.dirtyBBox,
            rollingTailRedraw: true,
            clipRanges: null
          });
        }
      }
    }

    return _renderBatchTarget(pageData, drawnIdx);
  } else if (stroke._initialDotDirty && getPageSurfaceElement(pageData)) {
    stroke._initialDotDirty = false;
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    const opacity = stroke.opacity != null ? stroke.opacity : 1.0;
    clearActiveOverlayDirtyRect(pageData, stroke, { resetStyles: false });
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
    return Boolean(tx?.ctx);
  }
}

function _processFlushedBatch(pageData, batch) {
  const timing = activeInkTiming();
  const start = timing ? performance.now() : 0;
  const stroke = state.currentStroke;
  const drawnIdx = stroke._drawnIdx || 0;
  const batchProfile = stroke._deviceProfile || getDeviceProfile(state.platform?.family);
  const batchCaps = getPenCapabilities();
  const pipelineCfg = getInkPipelineConfig();
  const coordSpace = stroke._coordSpace === 'screen' ? 'screen' : 'page';
  const surfaceEl = getPageSurfaceElement(pageData);
  const rect = coordSpace === 'screen'
    ? (surfaceEl ? getCanvasRect(surfaceEl) : (stroke._coordRect || null))
    : null;

  if (wantsNumericInk(state)) captureNumericBatch(stroke, batch, rect);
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
  const reboundDist = !pipelineCfg.useLegacyLiveFilters ? 0 : resolvePreprocessReboundThreshold(batchProfile, batchCaps, {
    scale: viewport.scale,
    decoupleZoom: pipelineCfg.decoupleZoom,
    enableDedup: pipelineCfg.enableDedup,
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
    coordSpace
  });

  const preprocessed = !pipelineCfg.useLegacyLiveFilters
    ? filterEssentialBatch(batch, stroke._lastRawAcceptedPt, minDist,
        stroke._pendingInitialPressure, _preprocessedBatchScratch)
    : preprocessInputBatch(batch, {
      lastRawAnchor: stroke._lastRawAcceptedPt || null,
      pendingInitialPressure: Boolean(stroke._pendingInitialPressure),
      minDist,
      reboundDist,
      enableDedup: pipelineCfg.enableDedup,
      enableCentroidMerge: pipelineCfg.enableCentroidMerge,
      out: _preprocessedBatchScratch
    });

  if (isInputDiagRecording()) {
    recordDiagBatchSummary({
      strokeId: stroke._diagStrokeId || 0,
      rawCount: batch.length,
      afterPreprocessCount: preprocessed.length,
      minDist,
      reboundDist
    });
  }

  const filterStart = timing ? performance.now() : 0;
  for (let i = 0; i < preprocessed.length; i++) {
    if (state.pendingShape) break;
    if (!state.currentStroke || !state.isDrawing) break;
    _processPointerPoint(preprocessed[i], pageData, batchProfile, batchCaps, pipelineCfg, rect);
  }
  _preprocessedBatchScratch.length = 0;

  const renderStart = timing ? performance.now() : 0;
  const drawn = _flushOverlayForActiveStroke(pageData, drawnIdx);
  if (timing) timing.finish(start, filterStart, renderStart, performance.now(), batch.length, drawn);
}

function _onRafFlushBatch(pageData, batch) {
  if (!pageData || batch.length === 0) return;
  if (!state.currentStroke || !state.isDrawing) return;
  if (state.pendingShape) return;
  cancelPredictionIdleClear();
  _processFlushedBatch(pageData, batch);

  const stroke = state.currentStroke;
  const presentationArea = getPageSurfaceElement(pageData);
  const delegatedActive = Boolean(
    stroke &&
    state.settings?.delegatedInk === true &&
    isDelegatedInkReady(presentationArea) &&
    shouldUseDelegatedInk({
      enabled: true,
      tool: stroke.tool,
      scribbleMode: !!state.scribbleMode,
      hasPendingShape: !!state.pendingShape
    })
  );
  if (delegatedActive && stroke._lastRawPointerEvent) {
    const ptsLen = stroke.points?.length || 0;
    const liveWidths = stroke._liveWidths;
    const lastW = (ptsLen > 0 && liveWidths?.baseWidths && liveWidths.len >= ptsLen)
      ? liveWidths.baseWidths[ptsLen - 1]
      : null;
    _delegatedOptsScratch.tool = stroke.tool;
    _delegatedOptsScratch.color = stroke.color;
    _delegatedOptsScratch.strokeWidth = stroke.size;
    _delegatedOptsScratch.widthScale = stroke.widthScale;
    _delegatedOptsScratch.lastPointWidth = (Number.isFinite(lastW) && lastW > 0) ? lastW : null;
    _delegatedOptsScratch.isDarkMode = state.isDarkMode;
    _delegatedOptsScratch.paperColor = state.paperColor;
    _delegatedOptsScratch.scale = viewport.scale || 1.0;
    _delegatedOptsScratch.scribbleMode = !!state.scribbleMode;
    _delegatedOptsScratch.hasPendingShape = !!state.pendingShape;
    _delegatedOptsScratch.presentationArea = presentationArea;
    updateDelegatedInkTrail(stroke._lastRawPointerEvent, _delegatedOptsScratch);
  }

  // Con Delegated Ink attivo e pronto sul compositore OS, evitiamo la doppia scia
  // software su `.prediction-canvas` (che resta invece fallback trasparente in tutti
  // gli altri casi). `drawPredictions` pulisce atomicamente il precedente `_lastPredBBox`.
  let drewPrediction = false;
  if (!delegatedActive &&
      stroke &&
      state.isDrawing &&
      !state.pendingShape &&
      !state.scribbleMode &&
      stroke.points?.length >= 1) {
    const isPenStroke = stroke._lastRawPointerEvent?.pointerType === 'pen' ||
      stroke.points[0]?.pointerType === 'pen';
    const pipelineCfg = getInkPipelineConfig();
    const lazySuspended = Boolean(
      stroke.lazyString &&
      (stroke._stabilizerAlgorithm || state.stabilizerAlgorithm) !== 'spring' &&
      shouldSuspendPredictionForLazyString(
        stroke.stabilization != null ? stroke.stabilization : state.stabilization,
        viewport.scale
      )
    );
    if (isPenStroke && pipelineCfg.enablePrediction && !lazySuspended) {
      const surfaceEl = getPageSurfaceElement(pageData);
      const rect = surfaceEl ? getCanvasRect(surfaceEl) : (stroke._coordRect || null);
      const profile = stroke._deviceProfile || getDeviceProfile(state.platform?.family);
      const caps = getPenCapabilities();
      const hoverTrail = (stroke.points.length < 3 && pipelineCfg.enableHoverPrediction && stroke._hoverPredSeed)
        ? stroke._hoverPredSeed
        : null;
      _rafPredOptsScratch.profile = profile;
      _rafPredOptsScratch.caps = caps;
      _rafPredOptsScratch.pressureCtx = stroke._pressureNormCtx || null;
      _rafPredOptsScratch.scale = viewport.scale;
      _rafPredOptsScratch.hoverTrail = hoverTrail;
      _rafPredOptsScratch.bridgeCoordSpace = stroke._coordSpace === 'screen' ? 'screen' : 'page';
      _rafPredOptsScratch.rawRing = stroke._rawPredRing || null;
      _rafPredOptsScratch.eventTimeStamp = Number.isFinite(stroke._lastRawPointerEvent?.timeStamp)
        ? stroke._lastRawPointerEvent.timeStamp
        : 0;
      _rafPredOptsScratch.nowTs = (typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now()
        : null;
      drawPredictions(pageData, _emptyArrScratch, rect, _emptyArrScratch, _rafPredOptsScratch);
      drewPrediction = true;
      if (pageData._lastPredBBox) {
        const frameDt = Number.isFinite(caps.frameMedianDtMs) ? caps.frameMedianDtMs : 16.67;
        _armPredictionIdleClear(pageData, Math.max(36, Math.min(64, Math.round(frameDt * 2.8))));
      }
    }
  }
  if (!drewPrediction && pageData._lastPredBBox) {
    clearPredictions(pageData);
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
  activeInkTiming()?.resetPending();
  cancelPredictionIdleClear();
  clearLineHoldTimer();
  cancelInputFlush();
}

export function forceFlushNow(pageData) {
  cancelPredictionIdleClear();
  forceInputFlushNow(pageData, _onForceFlushBatch);
}

/**
 * Flush immediato per il test A/B `pointerrawupdate`: esegue il percorso live completo
 * (filtri + drawIncrementalBatch sul canvas desynchronized + Delegated Ink / predizione)
 * senza attendere il tick `requestAnimationFrame`.
 */
export function flushRawPointerBatchNow(pageData) {
  cancelPredictionIdleClear();
  forceInputFlushNow(pageData, _onRafFlushBatch);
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