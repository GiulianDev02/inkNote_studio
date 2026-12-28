/**
 * @module features/tools/shapes
 *
 * RICONOSCIMENTO FORME + snap angolare.
 *
 * @see core/types.js  — Stroke, Point
 * @see features/render/render.js
 * @see features/history/history.js
 */

import { state, viewport } from '../../../shared/core/state.js';
import { resolveRecognitionPhysScale } from './recognition-scale.js';
import { showToast } from '../../../shared/ui-components/toast.js';
import { getStrokeBaseSize, isPaperDark } from '../../render/canvas-helpers.js';
import {
  getDeviceProfile,
  getStartupDevicePerfTier,
  getTierPipelineConfig
} from '../../platform/profiles/index.js';
import {
  invalidateStrokeLiveWidths,
  invalidateStrokeRenderVectors
} from '../../render/stroke-renderer.js';
import { buildTileRenderContext } from '../../render/render.js';
import { isTileWorkerAvailable } from '../../render/render-worker-client.js';
import { viewportCompositor } from '../../editor/viewport-compositor.js';
import {
  isOverviewZoomMode,
  resolveDirectStampCommitPlan
} from '../../editor/viewport-compositor-helpers.js';
import { clearOverlay } from '../../render/canvas-overlay.js';
import { getPageSurfaceElement } from '../pointer-utils.js';
import { renderPendingShapeOnOverlay, syncShapePreviewLiveCallback } from './shape-preview.js';
import { computeAdaptiveTileDpr } from '../../render/tiles/tile-math.js';
import {
  ensurePageTileMeta,
  invalidateTilesForStroke,
  syncPageTileMetaStrokesLength
} from '../../render/tiles/tile-cache.js';
import { stampStrokeOntoCachedTiles } from '../../render/tiles/tile-renderer.js';
import {
  getCachedPageOverview,
  stampStrokeOntoCachedPageOverview
} from '../../render/tiles/page-overview-cache.js';
import { invalidateSpatialIndex } from '../../ink-engine/spatial-index.js';
import {
  getRawStrokeBBox,
  getStrokeBBox,
  getTextBoxAABB,
  invalidateStrokeBBox,
  invalidateStrokePacked,
  mergeDirtyBBox,
  setNonEnumerable
} from '../../render/stroke-geometry.js';
import { flushHistory, pushHistory } from '../../history/history.js';
import { scheduleSave } from '../../../shared/persistence/autosave.js';
import {
  detectGeometricShape,
  scaleShapePointsFromCenter
} from './geometric-shapes.js';
import {
  applyAngleSnap,
  evaluateLineHoldCandidate,
  evaluateUltraStraightLineCandidate,
  buildStraightLinePoints
} from './line-snap.js';
import {
  extractShapeSnapTargets,
  snapEndpointsToTargets,
  resolveSegmentSnapRadiusPage
} from './segment-snap.js';
import {
  buildReleaseCandidateSnapshots,
  runReleaseRecognitionCore
} from './release-recognition-core.js';
import {
  loadUserSymbolProfile,
  getDisabledBuiltInSymbolIds,
  getUserSymbolRenderPrefs,
  hasActiveCalibratedSymbols,
  hasActiveMultiStrokeCalibrated
} from './user-symbol-profile.js';
import {
  getRecognizedSymbolInfo,
  computeCombinedSymbolBBox,
  buildSymbolTextBox
} from './symbol-text-box.js';
import { clearNumericInk, recordNumericCandidate, takeNumericInk } from './recognition-ink.js';
import { setUserSymbolProfileInWorker } from './recognition-worker-client.js';
import { cloneInkParams } from '../ink/pen-style.js';

import { createNumberMemory } from './recent-number.js';
import { createEqualsMemory } from './recent-equals.js';
import { on } from '../../../shared/core/events.js';

const equalsMemory = createEqualsMemory();
const numberMemory = createNumberMemory();
for (const memory of [equalsMemory, numberMemory]) {
  on('history:restore', memory.clear);
  on('settings:profile-switch', memory.clear);
  // The dispatcher also emits this on pointerdown on the current page.
  on('editor:page-count-changed', () => memory.retainPage(state.pages[state.activePageIndex]));
}
on('toolbar-settings:changed', ({ changed }) => {
  if (changed?.some(k => ['cadEnabled', 'activeTool', 'snapMathSymbols', 'snapNumbers', 'snapShapes', 'reset', 'init'].includes(k))) {
    equalsMemory.clear();
    numberMemory.clear();
  }
});

let _activeUserProfile = null;

export function getActiveUserSymbolProfile() {
  if (_activeUserProfile === null) {
    _activeUserProfile = loadUserSymbolProfile();
    setUserSymbolProfileInWorker(_activeUserProfile);
  }
  return _activeUserProfile;
}

export function setActiveUserSymbolProfile(profile) {
  clearNumericInk();
  numberMemory.clear();
  equalsMemory.clear();
  _activeUserProfile = profile || null;
  setUserSymbolProfileInWorker(_activeUserProfile);
  return _activeUserProfile;
}

export function getActiveSymbolRenderPrefs() {
  return getUserSymbolRenderPrefs(getActiveUserSymbolProfile());
}

function _invalidateStrokeCaches(stroke, pageData = null) {
  if (!stroke) return;
  if (pageData) invalidateTilesForStroke(pageData, stroke);
  invalidateStrokeBBox(stroke);
  invalidateStrokePacked(stroke);
  invalidateStrokeLiveWidths(stroke);
  invalidateStrokeRenderVectors(stroke);
}

function _mergeStrokeIntoDirty(dirty, stroke) {
  if (!stroke) return dirty;
  const raw = getRawStrokeBBox(stroke);
  if (!raw) return dirty;
  const baseSize = getStrokeBaseSize(stroke);
  const pad = stroke.tool === 'highlighter'
    ? Math.max(24, baseSize * 2.5 + 12)
    : Math.max(20, baseSize * 2.5 + 14);
  return mergeDirtyBBox(dirty, raw.minX - pad, raw.maxX + pad, raw.minY - pad, raw.maxY + pad);
}

export { scaleShapePointsFromCenter, applyAngleSnap };

function _getRecognitionOpts(stroke = null) {
  const scale = (Number.isFinite(stroke?.captureScale) && stroke.captureScale > 0)
    ? stroke.captureScale
    : (viewport.scale || 1.0);
  return {
    platform: state.platform?.family || 'desktop',
    scale,
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null
  };
}

// ------------------------------------------------------------
// trySnapLineDuringDraw — hold-to-snap linea interattiva con
// maniglie e snap orizzontale / verticale
// ------------------------------------------------------------
export function trySnapLineDuringDraw(pageData, stroke) {
  if (!stroke || !Array.isArray(stroke.points) || stroke.points.length < 4) return false;
  if (state.snapLines === false) return false;

  const recogOpts = _getRecognitionOpts(stroke);
  const cand = evaluateLineHoldCandidate(stroke.points, recogOpts);
  if (!cand) return false;

  const snapEndpoints = state.snapEndpoints !== false;
  const snapMidpoints = state.snapMidpoints !== false;
  const snapTargets = extractShapeSnapTargets(pageData?.strokes, {
    excludeStroke: stroke,
    snapEndpoints: true,
    snapMidpoints: true
  });
  let startPt = { x: cand.start.x, y: cand.start.y };
  let endPt = { x: cand.end.x, y: cand.end.y };
  let snapAxis = null;
  let snapStartPoint = null;
  let snapEndPoint = null;

  if ((snapEndpoints || snapMidpoints) && snapTargets.length > 0) {
    const snapped = snapEndpointsToTargets(startPt, endPt, snapTargets, {
      radius: resolveSegmentSnapRadiusPage(viewport.scale || 1),
      snapEndpoints,
      snapMidpoints
    });
    startPt = snapped.start;
    endPt = snapped.end;
    snapStartPoint = snapped.startSnap;
    snapEndPoint = snapped.endSnap;
  }

  if (!snapEndPoint) {
    const snapRes = applyAngleSnap(startPt, endPt, null, false);
    endPt = { x: snapRes.x, y: snapRes.y };
    snapAxis = snapRes.axis;
  }

  state.pendingShape = {
    start: { x: startPt.x, y: startPt.y },
    end: { x: endPt.x, y: endPt.y },
    activeHandle: 'end',
    _snapAxis: snapAxis,
    _snapRejected: false,
    _snapStartPoint: snapStartPoint,
    _snapPoint: snapEndPoint,
    _snapTargets: snapTargets,
    tool: stroke.tool,
    color: stroke.color,
    size: stroke.size,
    ...(Number.isFinite(stroke.captureScale) && stroke.captureScale > 0
      ? { captureScale: stroke.captureScale }
      : {}),
    ...(Number.isFinite(stroke.widthScale) && stroke.widthScale > 0 && stroke.widthScale !== 1
      ? { widthScale: stroke.widthScale }
      : {}),
    opacity: stroke.opacity != null ? stroke.opacity : 1.0,
    style: stroke.style || 'solid',
    inkParams: stroke.inkParams ? cloneInkParams(stroke.inkParams) : null,
    pageId: pageData.pageId,
    pageIndex: pageData.index
  };
  state.currentStroke = null;
  clearOverlay(pageData);
  renderPendingShapeOnOverlay(pageData);
  return true;
}

// ------------------------------------------------------------
// trySnapGeometricShapeDuringDraw — hold-to-snap SOLO forme geometriche
// (cerchio, ellisse, rettangolo, triangolo)
// ------------------------------------------------------------
export function trySnapGeometricShapeDuringDraw(pageData, stroke) {
  if (!stroke || !Array.isArray(stroke.points) || stroke.points.length < 8) return false;
  if (!state.snapShapes) return false;

  const allowCircle   = state.snapCircles !== false;
  const allowRect     = state.snapRectangles !== false;
  const allowTriangle = state.snapTriangles !== false;
  if (!allowCircle && !allowRect && !allowTriangle) return false;

  const recogOpts = _getRecognitionOpts(stroke);
  const match = detectGeometricShape(stroke.points, {
    allowCircle,
    allowRect,
    allowTriangle,
    ...recogOpts
  });
  if (!match) return false;

  const lastPt = stroke.points[stroke.points.length - 1];
  state.pendingShape = {
    kind: match.kind,
    label: match.label,
    icon: match.icon,
    center: match.center,
    basePoints: match.points,
    points: match.points,
    holdAnchor: { x: lastPt.x, y: lastPt.y },
    tool: stroke.tool,
    color: stroke.color,
    size: stroke.size,
    ...(Number.isFinite(stroke.captureScale) && stroke.captureScale > 0
      ? { captureScale: stroke.captureScale }
      : {}),
    ...(Number.isFinite(stroke.widthScale) && stroke.widthScale > 0 && stroke.widthScale !== 1
      ? { widthScale: stroke.widthScale }
      : {}),
    opacity: stroke.opacity != null ? stroke.opacity : 1.0,
    style: stroke.style || 'solid',
    inkParams: stroke.inkParams ? cloneInkParams(stroke.inkParams) : null,
    pageId: pageData.pageId,
    pageIndex: pageData.index
  };
  state.currentStroke = null;
  clearOverlay(pageData);
  renderPendingShapeOnOverlay(pageData);
  showToast(match.label, match.icon);
  return true;
}

// ------------------------------------------------------------
// trySnapToLine — auto-snap al rilascio SOLO per linee già quasi
// perfettamente dritte e regolari (altrimenti usare hold-to-snap)
// ------------------------------------------------------------
export function trySnapToLine(stroke, cleanPts = null) {
  const recogOpts = _getRecognitionOpts(stroke);
  const cand = evaluateUltraStraightLineCandidate(cleanPts || stroke.points, recogOpts);
  if (!cand) return false;
  stroke.points = buildStraightLinePoints(cand.start, cand.end, recogOpts);
  stroke.smoothing = 0;
  stroke.isShape = true;
  stroke.cadGeometry = !!state.cadEnabled;
  _invalidateStrokeCaches(stroke);
  return true;
}

// ------------------------------------------------------------
// finalizePendingShape — committa la forma in pendingShape
// sulla pagina di appartenenza (pageIndex)
// ------------------------------------------------------------
export function finalizePendingShape() {
  if (!state.pendingShape) return;
  const ps = state.pendingShape;

  let curr = ps.pageId
    ? state.pages.find(p => p.pageId === ps.pageId)
    : null;
  if (!curr) {
    const targetIndex = typeof ps.pageIndex === 'number' ? ps.pageIndex : state.activePageIndex;
    curr = state.pages[targetIndex] || null;
  }

  if (curr) {
    let finalPts = null;
    if (Array.isArray(ps.points) && ps.points.length >= 2) {
      finalPts = ps.points.map(p => ({
        x: p.x,
        y: p.y,
        pressure: p.pressure != null ? p.pressure : 0.5
      }));
    } else if (ps.start && ps.end) {
      const startPt = { x: ps.start.x, y: ps.start.y, pressure: 0.5 };
      const endPt = { x: ps.end.x, y: ps.end.y, pressure: 0.5 };
      const physScale = resolveRecognitionPhysScale(_getRecognitionOpts(ps));
      const steps = Math.max(8, Math.floor((Math.hypot(endPt.x - startPt.x, endPt.y - startPt.y) * physScale) / 4));
      finalPts = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        finalPts.push({
          x: startPt.x + (endPt.x - startPt.x) * t,
          y: startPt.y + (endPt.y - startPt.y) * t,
          pressure: 0.5
        });
      }
    }

    if (finalPts) {
      const newStroke = {
        tool: ps.tool,
        color: ps.color,
        size: ps.size,
        ...(Number.isFinite(ps.captureScale) && ps.captureScale > 0
          ? { captureScale: ps.captureScale }
          : {}),
        ...(Number.isFinite(ps.widthScale) && ps.widthScale > 0 && ps.widthScale !== 1
          ? { widthScale: ps.widthScale }
          : {}),
        opacity: ps.opacity != null ? ps.opacity : 1.0,
        style: ps.style || 'solid',
        smoothing: 0,
        isShape: true,
        cadGeometry: !!state.cadEnabled,
        postBaked: true,
        points: finalPts
      };
      if (ps.inkParams) newStroke.inkParams = ps.inkParams;

      const preMeta = ensurePageTileMeta(curr);
      const prevOvVer = preMeta ? (preMeta.overviewVersion || 1) : 1;
      curr.strokes.push(newStroke);
      syncPageTileMetaStrokesLength(curr);
      invalidateSpatialIndex(curr);

      state.pendingShape = null;
      syncShapePreviewLiveCallback();

      const pad = Math.max(28, Math.ceil(getStrokeBaseSize(newStroke) * 4 + 14));
      const dirtyRect = getStrokeBBox(newStroke, pad);
      const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
      const perfTier = getStartupDevicePerfTier();
      const family = state.platform?.family || 'desktop';
      const isIOS = family === 'ios';
      const isAndroid = family === 'android';
      const isPhone = state.platform?.viewportClass === 'phone';
      const workerAvailTiles = isTileWorkerAvailable();
      const deviceDpr = state.platform?.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
      const tierCfg = getTierPipelineConfig({ perfTier, deviceDpr, isIOS, isAndroid, isPhone });
      const profileMaxRenderDpr = getDeviceProfile(family)?.rendering?.maxRenderDpr;
      const maxRenderDpr = profileMaxRenderDpr != null
        ? Math.min(profileMaxRenderDpr, tierCfg.maxTileDpr)
        : tierCfg.maxTileDpr;
      const scale = viewport?.scale || 1;
      const activeTileDpr = computeAdaptiveTileDpr({
        scale,
        deviceDpr,
        perfTier,
        maxRenderDpr,
        maxZoomDpr: tierCfg.maxTileDpr
      });
      const isOverviewZoom = isOverviewZoomMode({ scale, tileTargetDpr: activeTileDpr });

      if (newStroke.tool !== 'highlighter') {
        const rc = buildTileRenderContext();
        const stampRes = stampStrokeOntoCachedTiles(curr, newStroke, {
          inkDark,
          perfTier,
          isIOS,
          isAndroid,
          renderContext: rc,
          targetDpr: activeTileDpr,
          skipInactiveBands: workerAvailTiles
        });
        const ovStamped = stampStrokeOntoCachedPageOverview(curr, newStroke, {
          inkDark,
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
          hasAnyOverviewEntry: Boolean(getCachedPageOverview(curr, inkDark, { allowStale: true })),
          workerAvailable: workerAvailTiles,
          tool: newStroke.tool
        });
        if (plan.keepTileFill) {
          setNonEnumerable(newStroke, '_pendingTileFill', true);
          viewportCompositor.addPendingOverlayStroke(curr, newStroke);
        }
        clearOverlay(curr);
        viewportCompositor.renderNow({
          pageData: curr,
          dirtyPage: curr,
          dirtyRect: dirtyRect || null,
          allowSyncTransient: plan.allowSyncTransient,
          allowDuringDrawing: true,
          skipWorkerSchedule: true
        });
        if (workerAvailTiles && plan.needsWorkerRefresh) {
          viewportCompositor.scheduleDeferredWorkerRefresh(curr, 750);
        }
      } else {
        invalidateTilesForStroke(curr, newStroke);
        const hasStaleOverview = isOverviewZoom && Boolean(getCachedPageOverview(curr, inkDark, { allowStale: true }));
        if (workerAvailTiles && hasStaleOverview) {
          setNonEnumerable(newStroke, '_pendingTileFill', true);
          viewportCompositor.addPendingOverlayStroke(curr, newStroke);
        }
        clearOverlay(curr);
        viewportCompositor.renderNow({
          pageData: curr,
          dirtyPage: curr,
          dirtyRect: dirtyRect || null,
          allowSyncTransient: true,
          allowDuringDrawing: true,
          skipWorkerSchedule: true
        });
        if (workerAvailTiles) {
          viewportCompositor.scheduleDeferredWorkerRefresh(curr, 750);
        }
      }
      triggerSnapAnimation(curr);

      scheduleSave({ pageId: curr.pageId });
      if (curr.index === state.activePageIndex) {
        pushHistory();
      }
    }
  }
  state.pendingShape = null;
  syncShapePreviewLiveCallback();
}

function _getReleaseRecognitionFlags() {
  return {
    cadEnabled: Boolean(state.cadEnabled),
    allowLines: state.snapLines !== false,
    allowArrow: Boolean(state.snapShapes && state.snapArrows !== false),
    allowMath: Boolean(state.snapShapes && state.snapMathSymbols !== false),
    allowGreek: Boolean(state.snapShapes && state.snapGreekLetters === true),
    allowNumbers: Boolean(state.snapShapes && state.snapNumbers === true)
  };
}

function _cloneRawPointsForRecognition(points) {
  if (!Array.isArray(points)) return [];
  const out = new Array(points.length);
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    out[i] = {
      x: p.x,
      y: p.y,
      pressure: p.pressure != null ? p.pressure : 0.5,
      timeStamp: p.timeStamp || 0
    };
  }
  return out;
}

function _createHeadStrokeFromParent(stroke, points) {
  const headStroke = {
    tool: stroke.tool,
    color: stroke.color,
    size: stroke.size,
    ...(Number.isFinite(stroke.captureScale) && stroke.captureScale > 0
      ? { captureScale: stroke.captureScale }
      : {}),
    ...(Number.isFinite(stroke.widthScale) && stroke.widthScale > 0 && stroke.widthScale !== 1
      ? { widthScale: stroke.widthScale }
      : {}),
    opacity: stroke.opacity != null ? stroke.opacity : 1.0,
    style: stroke.style || 'solid',
    smoothing: 0,
    isShape: true,
    cadGeometry: !!state.cadEnabled,
    postBaked: true,
    points
  };
  if (stroke.inkParams) headStroke.inkParams = cloneInkParams(stroke.inkParams);
  return headStroke;
}

/**
 * Prepara il payload serializzabile da inviare al worker di riconoscimento al rilascio
 * (o `null` se tutti i riconoscimenti al rilascio risultano disabilitati).
 */
export function collectReleaseRecognitionPayload(stroke, pageData) {
  if (!stroke || !Array.isArray(stroke.points)) return null;
  const flags = _getReleaseRecognitionFlags();
  if (stroke.points.length < 3 && !flags.allowNumbers) return null;
  const userProfile = getActiveUserSymbolProfile();
  const hasCalibrated = hasActiveCalibratedSymbols(userProfile, {
    allowMath: flags.allowMath,
    allowGreek: flags.allowGreek,
    allowNumbers: flags.allowNumbers
  });
  const hasMultiStrokeCalibrated = hasCalibrated && hasActiveMultiStrokeCalibrated(userProfile, {
    allowMath: flags.allowMath,
    allowGreek: flags.allowGreek,
    allowNumbers: flags.allowNumbers
  });
  const skipSymbolIds = hasCalibrated
    ? Array.from(getDisabledBuiltInSymbolIds(userProfile, {
        allowMath: flags.allowMath,
        allowGreek: flags.allowGreek,
        allowNumbers: flags.allowNumbers
      }))
    : [];

  if (!flags.allowLines && !flags.allowArrow && !flags.allowMath && !flags.allowGreek && !flags.allowNumbers && !hasCalibrated) {
    return null;
  }

  const enrichedFlags = {
    ...flags,
    neuralNumbers: flags.allowNumbers,
    hasSymbolCalibration: hasCalibrated && hasActiveCalibratedSymbols(userProfile, {
      allowMath: flags.allowMath, allowGreek: flags.allowGreek, allowNumbers: false
    }),
    hasCalibrated,
    hasMultiStrokeCalibrated,
    skipSymbolIds
  };

  const recogOpts = _getRecognitionOpts(stroke);
  if (flags.allowMath && getUserSymbolRenderPrefs(userProfile).outputMode === 'text') {
    const completion = equalsMemory.take(pageData, stroke, recogOpts, userProfile);
    if (completion) {
      numberMemory.clear();
      return { payload: { flags }, completion };
    }
  } else {
    equalsMemory.clear();
  }
  const needCandidates = flags.allowArrow || flags.allowMath || flags.allowGreek || flags.allowNumbers || hasMultiStrokeCalibrated;
  const { candidates, targetRefs } = needCandidates && pageData && Array.isArray(pageData.strokes)
    ? buildReleaseCandidateSnapshots(stroke.points, pageData.strokes, {
        ...recogOpts, numericOnly: flags.allowNumbers && !flags.allowArrow && !flags.allowGreek && !flags.allowMath
      }, pageData)
    : { candidates: [], targetRefs: new Map() };

  const numericPoints = flags.allowNumbers ? takeNumericInk(stroke) : null;
  if (numericPoints?.length && getUserSymbolRenderPrefs(userProfile).outputMode === 'text') {
    numberMemory.record(pageData, stroke, numericPoints);
    // Keep a trailing mark as ordinary ink until a following digit confirms it.
    if (numberMemory.pending(pageData, stroke)) return null;
  } else numberMemory.clear();
  if (numericPoints?.length) {
    enrichedFlags.hasNumericPartner = recordNumericCandidate(stroke, numericPoints, candidates, targetRefs);
  }
  return {
    payload: {
      numericPoints,
      rawPoints: flags.allowNumbers && !flags.allowLines && !flags.allowArrow && !flags.allowGreek && !flags.allowMath
        ? numericPoints : _cloneRawPointsForRecognition(stroke.points),
      recogOpts,
      flags: enrichedFlags,
      candidates
    },
    targetRefs,
    userProfile: hasCalibrated ? userProfile : null
  };
}

/**
 * Applica sul thread principale il risultato prodotto dal worker (o dal core sincrono),
 * aggiornando in sicurezza lo stroke corrente, eventuali stroke target multi-tratto e dirtyRect.
 */
export function applyReleaseRecognitionResult(stroke, pageData, res, {
  targetRefs = null,
  extraStrokes = null,
  renderUpdates = false,
  invalidateSelfTiles = true
} = {}) {
  if (!res || !res.matched || !stroke || !Array.isArray(res.strokePoints)) {
    return { applied: false, dirtyRect: null, hasMultiStrokeUpdates: false, replacedWithTextBox: false };
  }

  let dirtyRect = null;
  let updatesDirty = null;
  const hasUpdates = Boolean(pageData && Array.isArray(pageData.strokes) && Array.isArray(res.updates) && res.updates.length > 0);
  const hasRemovals = Boolean(pageData && Array.isArray(pageData.strokes) && Array.isArray(res.removeTargets) && res.removeTargets.length > 0);
  const hasExtraHeads = Boolean(Array.isArray(res.extraHeads) && res.extraHeads.length > 0);

  // A preceding digit can finish recognition while this stroke is queued.
  if (!hasUpdates && !hasRemovals && numberMemory.pending(pageData, stroke)) return { applied: false };

  if (res.symbolCategory === 'number' && hasRemovals && res.removeTargets.some(rem => {
    const target = targetRefs?.get(rem.origIndex);
    return !target || target.isShape || !pageData.strokes.includes(target) ||
      target.points?.length !== rem.origLen;
  })) {
    return { applied: false };
  }

  // Modalità «Testo tipografico»: sostituisce il simbolo (e gli eventuali tratti
  // multi-tratto collegati) con una casella di testo compatta centrata.
  const symbolInfo = res.symbolText
    ? { symbol: res.symbolText, category: res.symbolCategory || 'greek' }
    : getRecognizedSymbolInfo(res.kind);
  const renderPrefs = getActiveSymbolRenderPrefs();
  if (symbolInfo && renderPrefs.outputMode === 'text' && pageData) {
    const originalCount = pageData.strokes?.length;
    const partnerStrokes = [];
    const seen = new Set();
    if (hasUpdates && Array.isArray(pageData.strokes)) {
      for (let i = 0; i < res.updates.length; i++) {
        const upd = res.updates[i];
        if (!upd) continue;
        const targetStroke = targetRefs?.get(upd.origIndex) || pageData.strokes[upd.origIndex];
        if (!targetStroke || targetStroke === stroke || seen.has(targetStroke)) continue;
        if (!pageData.strokes.includes(targetStroke)) continue;
        if (upd.origLen != null && targetStroke.points?.length !== upd.origLen) continue;
        seen.add(targetStroke);
        partnerStrokes.push(targetStroke);
      }
    }
    if (hasRemovals && Array.isArray(pageData.strokes)) {
      for (let i = 0; i < res.removeTargets.length; i++) {
        const rem = res.removeTargets[i];
        if (!rem) continue;
        const targetStroke = targetRefs?.get(rem.origIndex) || pageData.strokes[rem.origIndex];
        if (!targetStroke || targetStroke === stroke || seen.has(targetStroke)) continue;
        if (!pageData.strokes.includes(targetStroke)) continue;
        if (rem.origLen != null && targetStroke.points?.length !== rem.origLen) continue;
        seen.add(targetStroke);
        partnerStrokes.push(targetStroke);
      }
    }

    const number = symbolInfo.category === 'number'
      ? numberMemory.plan(pageData, stroke, partnerStrokes, symbolInfo.symbol, res.symbolBBox)
      : null;
    if (number?.separator) partnerStrokes.push(number.separator);
    const previous = res.previousEquals || number?.previous;
    if (previous && pageData.textBoxes?.at(-1) !== previous) return { applied: false };
    const combinedBBox = computeCombinedSymbolBBox(stroke, res.bars || partnerStrokes, res.symbolBBox || null);
    const textBox = buildSymbolTextBox({
      symbol: number?.text || symbolInfo.symbol,
      bbox: number?.area || combinedBBox,
      color: stroke.color || '#000000',
      id: previous?.id,
      fontFamily: renderPrefs.fontFamily
    });
    if (textBox) {
      if (previous) {
        // Preserve the single '=' as an undo boundary even for a rapid '=>'.
        if (res.previousEquals) flushHistory();
        const old = getTextBoxAABB(previous);
        if (old) dirtyRect = mergeDirtyBBox(dirtyRect, old.minX - 12, old.maxX + 12, old.minY - 12, old.maxY + 12);
      }
      for (const targetStroke of partnerStrokes) {
        const dBefore = _mergeStrokeIntoDirty(null, targetStroke);
        dirtyRect = dBefore ? mergeDirtyBBox(dirtyRect, dBefore.minX, dBefore.maxX, dBefore.minY, dBefore.maxY) : dirtyRect;
        invalidateTilesForStroke(pageData, targetStroke);
        const idx = pageData.strokes.indexOf(targetStroke);
        if (idx !== -1) pageData.strokes.splice(idx, 1);
      }
      if (Array.isArray(pageData.strokes)) {
        const selfIdx = pageData.strokes.indexOf(stroke);
        if (selfIdx !== -1) {
          const dSelf = _mergeStrokeIntoDirty(null, stroke);
          dirtyRect = dSelf ? mergeDirtyBBox(dirtyRect, dSelf.minX, dSelf.maxX, dSelf.minY, dSelf.maxY) : dirtyRect;
          invalidateTilesForStroke(pageData, stroke);
          pageData.strokes.splice(selfIdx, 1);
        } else {
          const dSelf = _mergeStrokeIntoDirty(null, stroke);
          dirtyRect = dSelf ? mergeDirtyBBox(dirtyRect, dSelf.minX, dSelf.maxX, dSelf.minY, dSelf.maxY) : dirtyRect;
        }
        syncPageTileMetaStrokesLength(pageData);
      }
      if (!Array.isArray(pageData.textBoxes)) pageData.textBoxes = [];
      if (previous) pageData.textBoxes[pageData.textBoxes.length - 1] = textBox;
      else pageData.textBoxes.push(textBox);
      if (number) numberMemory.remember(number, textBox);
      if (symbolInfo.symbol === '=') equalsMemory.remember(pageData, textBox, stroke, res);

      const tbBox = getTextBoxAABB(textBox);
      if (tbBox) {
        dirtyRect = mergeDirtyBBox(dirtyRect, tbBox.minX - 12, tbBox.maxX + 12, tbBox.minY - 12, tbBox.maxY + 12);
      }
      // A synchronous text-only replacement leaves the stroke grid intact.
      if (pageData.strokes?.length !== originalCount) invalidateSpatialIndex(pageData);
      triggerSnapAnimation(pageData);
      if (Array.isArray(res.toast) && res.toast.length >= 1) {
        if (!number?.previous) showToast(res.toast[0], res.toast[1] || 'sparkles');
      }
      return {
        applied: true,
        dirtyRect,
        hasMultiStrokeUpdates: true,
        replacedWithTextBox: true,
        textBox
      };
    }
  }

  if (hasUpdates) {
    for (let i = 0; i < res.updates.length; i++) {
      const upd = res.updates[i];
      if (!upd || !Array.isArray(upd.points)) continue;
      const targetStroke = targetRefs?.get(upd.origIndex) || pageData.strokes[upd.origIndex];
      if (!targetStroke || !pageData.strokes.includes(targetStroke)) continue;
      if (upd.origLen != null && targetStroke.points?.length !== upd.origLen) continue;

      const dBefore = _mergeStrokeIntoDirty(null, targetStroke);
      dirtyRect = dBefore ? mergeDirtyBBox(dirtyRect, dBefore.minX, dBefore.maxX, dBefore.minY, dBefore.maxY) : dirtyRect;
      updatesDirty = dBefore ? mergeDirtyBBox(updatesDirty, dBefore.minX, dBefore.maxX, dBefore.minY, dBefore.maxY) : updatesDirty;

      invalidateTilesForStroke(pageData, targetStroke);
      targetStroke.points = upd.points;
      targetStroke.smoothing = 0;
      targetStroke.isShape = true;
      targetStroke.cadGeometry = !!state.cadEnabled && !symbolInfo;
      targetStroke.postBaked = true;
      _invalidateStrokeCaches(targetStroke, pageData);

      const dAfter = _mergeStrokeIntoDirty(null, targetStroke);
      dirtyRect = dAfter ? mergeDirtyBBox(dirtyRect, dAfter.minX, dAfter.maxX, dAfter.minY, dAfter.maxY) : dirtyRect;
      updatesDirty = dAfter ? mergeDirtyBBox(updatesDirty, dAfter.minX, dAfter.maxX, dAfter.minY, dAfter.maxY) : updatesDirty;
    }
  }

  if (hasRemovals) {
    const toRemove = [];
    for (let i = 0; i < res.removeTargets.length; i++) {
      const rem = res.removeTargets[i];
      if (!rem) continue;
      const targetStroke = targetRefs?.get(rem.origIndex) || pageData.strokes[rem.origIndex];
      if (!targetStroke || targetStroke === stroke) continue;
      if (rem.origLen != null && targetStroke.points?.length !== rem.origLen) continue;
      toRemove.push(targetStroke);
    }
    if (toRemove.length > 0) {
      for (const targetStroke of toRemove) {
        const idx = pageData.strokes.indexOf(targetStroke);
        if (idx === -1) continue;
        const dBefore = _mergeStrokeIntoDirty(null, targetStroke);
        dirtyRect = dBefore ? mergeDirtyBBox(dirtyRect, dBefore.minX, dBefore.maxX, dBefore.minY, dBefore.maxY) : dirtyRect;
        updatesDirty = dBefore ? mergeDirtyBBox(updatesDirty, dBefore.minX, dBefore.maxX, dBefore.minY, dBefore.maxY) : updatesDirty;
        invalidateTilesForStroke(pageData, targetStroke);
        pageData.strokes.splice(idx, 1);
      }
      syncPageTileMetaStrokesLength(pageData);
    }
  }

  if ((hasUpdates || hasRemovals) && renderUpdates && updatesDirty && getPageSurfaceElement(pageData)) {
    viewportCompositor.invalidateAndRender(pageData, updatesDirty, {
      allowSyncTransient: true,
      allowDuringDrawing: true,
      scheduleWorkerRefetch: false
    });
  }

  let nextStrokePoints = res.strokePoints;
  if (res.kind === 'line' && nextStrokePoints.length >= 2 && pageData && Array.isArray(pageData.strokes)) {
    const snapEndpoints = state.snapEndpoints !== false;
    const snapMidpoints = state.snapMidpoints !== false;
    if (snapEndpoints || snapMidpoints) {
      const recogOpts = _getRecognitionOpts(stroke);
      const targets = extractShapeSnapTargets(pageData.strokes, {
        excludeStroke: stroke,
        snapEndpoints,
        snapMidpoints
      });
      if (targets.length > 0) {
        const first = nextStrokePoints[0];
        const last = nextStrokePoints[nextStrokePoints.length - 1];
        const snapped = snapEndpointsToTargets(first, last, targets, {
          radius: resolveSegmentSnapRadiusPage(recogOpts.scale),
          snapEndpoints,
          snapMidpoints
        });
        if (snapped.changed) {
          nextStrokePoints = buildStraightLinePoints(snapped.start, snapped.end, recogOpts);
        }
      }
    }
  }

  const onPage = pageData?.strokes?.includes(stroke);
  if (onPage) {
    dirtyRect = _mergeStrokeIntoDirty(dirtyRect, stroke);
    if (invalidateSelfTiles) invalidateTilesForStroke(pageData, stroke);
  }
  stroke.points = nextStrokePoints;
  stroke.smoothing = 0;
  stroke.isShape = true;
  stroke.cadGeometry = !!state.cadEnabled && !symbolInfo;
  stroke.postBaked = true;
  _invalidateStrokeCaches(stroke, invalidateSelfTiles ? pageData : null);
  if (onPage) dirtyRect = _mergeStrokeIntoDirty(dirtyRect, stroke);

  if (hasExtraHeads) {
    for (let i = 0; i < res.extraHeads.length; i++) {
      const head = res.extraHeads[i];
      if (!head || !Array.isArray(head.points) || head.points.length < 2) continue;
      const headStroke = _createHeadStrokeFromParent(stroke, head.points);
      if (Array.isArray(extraStrokes)) {
        extraStrokes.push(headStroke);
      } else if (pageData && Array.isArray(pageData.strokes)) {
        ensurePageTileMeta(pageData);
        pageData.strokes.push(headStroke);
        syncPageTileMetaStrokesLength(pageData);
        invalidateTilesForStroke(pageData, headStroke);
        dirtyRect = _mergeStrokeIntoDirty(dirtyRect, headStroke);
      }
    }
  }

  if (pageData) {
    // A fresh single path is indexed by the normal append in ink.js.
    if (onPage || hasUpdates || hasRemovals || hasExtraHeads) invalidateSpatialIndex(pageData);
    triggerSnapAnimation(pageData);
  }
  if (Array.isArray(res.toast) && res.toast.length >= 1) {
    showToast(res.toast[0], res.toast[1] || 'sparkles');
  }

  return {
    applied: true,
    dirtyRect,
    hasMultiStrokeUpdates: hasUpdates || hasRemovals || hasExtraHeads
  };
}

// ------------------------------------------------------------
// detectReleaseShapeOrSymbol — riconoscimento AL SOLO RILASCIO (fallback sincrono):
//   linee dritte, frecce, simboli matematici, lettere greche e profilo personale
//   (cerchi/ellissi/rettangoli/triangoli si attivano solo con hold)
// ------------------------------------------------------------
export function detectReleaseShapeOrSymbol(stroke, pageData, extraStrokes = []) {
  const prepared = collectReleaseRecognitionPayload(stroke, pageData);
  if (!prepared) return false;
  const res = prepared.completion || runReleaseRecognitionCore({
    ...prepared.payload,
    userProfile: prepared.userProfile || null
  });
  if (!res || !res.matched) return false;
  const applied = applyReleaseRecognitionResult(stroke, pageData, res, {
    targetRefs: prepared.targetRefs,
    extraStrokes,
    renderUpdates: true
  });
  return applied.applied;
}

function triggerSnapAnimation(pageData) {
  if (!pageData?.wrapper) return;
  pageData.wrapper.classList.add('shape-snapped');
  setTimeout(() => {
    if (pageData?.wrapper) pageData.wrapper.classList.remove('shape-snapped');
  }, 250);
}

// ------------------------------------------------------------
// trySnapHighlighter — raddrizza mantenendo l'angolo
// ------------------------------------------------------------
export function trySnapHighlighter(stroke) {
  const recogOpts = _getRecognitionOpts(stroke);
  const physScale = resolveRecognitionPhysScale(recogOpts);
  const cand = evaluateLineHoldCandidate(stroke.points, recogOpts);
  if (!cand || cand.chordLen * physScale < 80) return false;
  stroke.points = buildStraightLinePoints(cand.start, cand.end, recogOpts);
  stroke.smoothing = 0;
  stroke.isShape = true;
  _invalidateStrokeCaches(stroke);
  return true;
}