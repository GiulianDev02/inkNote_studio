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
import {
  resolveRecognitionPhysScale,
  scalePointsToRecognitionSpace,
  unscalePointsFromRecognitionSpace
} from './recognition-scale.js';
import { showToast } from '../../../shared/ui-components/toast.js';
import { isPaperDark, getStrokeBaseSize } from '../../render/canvas-helpers.js';
import { renderFullStroke, invalidateStrokeLiveWidths } from '../../render/stroke-renderer.js';
import { redrawPageCanvas, renderStrokeOntoHdRegion } from '../../render/render.js';
import { clearOverlay } from '../../render/canvas-overlay.js';
import { renderPendingShapeOnOverlay } from './shape-preview.js';
import { invalidatePageTiles, invalidateTilesForStroke } from '../../ink-engine/tile-cache.js';
import { isTileWorkerAvailable } from '../../render/render-worker-client.js';
import { doesDirtyRectOverlapOtherStrokes, invalidateSpatialIndex } from '../../ink-engine/spatial-index.js';
import {
  getRawStrokeBBox,
  getStrokeBBox,
  bboxesOverlap,
  getTextBoxAABB,
  invalidateStrokeBBox,
  mergeDirtyBBox
} from '../../render/stroke-geometry.js';

function _doesShapeDirtyRectOverlapOtherContent(pageData, targetStroke, dirtyRect) {
  if (!pageData || !dirtyRect) return false;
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

function _invalidateStrokeCaches(stroke, pageData = null) {
  if (!stroke) return;
  if (pageData) invalidateTilesForStroke(pageData, stroke);
  invalidateStrokeBBox(stroke);
  invalidateStrokeLiveWidths(stroke);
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
import { pushHistory } from '../../history/history.js';
import { scheduleSave } from '../../../shared/persistence/autosave.js';
import {
  findArrowTipTarget,
  findThreeStrokeArrowTarget,
  findImplicationArrowTarget,
  buildImplicationArrowGeometry,
  analyzeSingleStrokeArrow
} from './arrow-recognition.js';
import {
  recognizeMathSymbolSingleStroke,
  matchSummationOrUpperSigma,
  recognizeGreekSingleStroke,
  recognizeGreekMultiStroke
} from './math-greek-recognition.js';
import {
  detectGeometricShape,
  scaleShapePointsFromCenter
} from './geometric-shapes.js';
import {
  applyAngleSnap,
  evaluateLineHoldCandidate,
  evaluateUltraStraightLineCandidate,
  buildStraightLinePoints,
  trimStationaryTail
} from './line-snap.js';
import { cloneInkParams } from '../ink/pen-style.js';
import { getDeviceProfile } from '../../platform/profiles/index.js';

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

  const snapRes = applyAngleSnap(cand.start, cand.end, null, false);
  state.pendingShape = {
    start: { x: cand.start.x, y: cand.start.y },
    end: { x: snapRes.x, y: snapRes.y },
    activeHandle: 'end',
    _snapAxis: snapRes.axis,
    _snapRejected: false,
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
        points: finalPts
      };
      if (ps.inkParams) newStroke.inkParams = ps.inkParams;
      curr.strokes.push(newStroke);
      invalidateSpatialIndex(curr);
      invalidateTilesForStroke(curr, newStroke);

      const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
      let handledUnified = false;
      if (newStroke.tool === 'highlighter' && curr.ctx && curr.canvas) {
        const pad = Math.max(28, Math.ceil(getStrokeBaseSize(newStroke) * 4 + 14));
        const dirtyRect = getStrokeBBox(newStroke, pad);
        if (dirtyRect && _doesShapeDirtyRectOverlapOtherContent(curr, newStroke, dirtyRect)) {
          redrawPageCanvas(curr, state.isDarkMode, { dirtyRect, skipCacheBuild: isTileWorkerAvailable() });
          handledUnified = true;
        }
      }
      if (!handledUnified) {
        if (curr.canvas && curr.ctx) {
          const pctx = curr.ctx, dpr = curr.dpr || 1;
          pctx.save(); pctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          renderFullStroke(pctx, newStroke, inkDark);
          pctx.restore();
        }
        if (curr._hdCtx && curr._hdRegion) {
          renderStrokeOntoHdRegion(curr, newStroke, state.isDarkMode);
        }
      }
      clearOverlay(curr);
      triggerSnapAnimation(curr);

      scheduleSave({ pageId: curr.pageId });
      if (curr.index === state.activePageIndex) {
        pushHistory();
      }
    }
  }
  state.pendingShape = null;
}

function buildOpenPolylineStrokePoints(vertices, step = 8, physScale = 1.0) {
  const safeScale = Math.max(0.25, physScale || 1.0);
  const inv = 1 / safeScale;
  const minLen = 6 * inv;
  const guardPx = 2 * inv;
  const stepPage = step * inv;
  const out = [];
  for (let i = 0; i < vertices.length - 1; i++) {
    const a = vertices[i];
    const b = vertices[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    out.push({ x: a.x, y: a.y, pressure: 0.5 });
    if (len > minLen) {
      const guardT = Math.min(0.15, guardPx / len);
      const midSteps = Math.max(1, Math.floor((len - 2 * guardPx) / stepPage));
      out.push({ x: a.x + dx * guardT, y: a.y + dy * guardT, pressure: 0.5 });
      for (let k = 1; k < midSteps; k++) {
        const t = guardT + (1 - 2 * guardT) * (k / midSteps);
        out.push({ x: a.x + dx * t, y: a.y + dy * t, pressure: 0.5 });
      }
      out.push({ x: a.x + dx * (1 - guardT), y: a.y + dy * (1 - guardT), pressure: 0.5 });
    }
  }
  const last = vertices[vertices.length - 1];
  out.push({ x: last.x, y: last.y, pressure: 0.5 });
  return out;
}

function _computeSymmetricArrowWingTips(tip, dirX, dirY, wingLen, halfAngleDeg = 28) {
  const halfAngle = halfAngleDeg * Math.PI / 180;
  const cosA = Math.cos(halfAngle);
  const sinA = Math.sin(halfAngle);
  const px = -dirY;
  const py = dirX;
  const w1 = {
    x: tip.x - dirX * wingLen * cosA + px * wingLen * sinA,
    y: tip.y - dirY * wingLen * cosA + py * wingLen * sinA
  };
  const w2 = {
    x: tip.x - dirX * wingLen * cosA - px * wingLen * sinA,
    y: tip.y - dirY * wingLen * cosA - py * wingLen * sinA
  };
  return { w1, w2 };
}

function buildSymmetricArrowHeadPoints(tip, dirX, dirY, wingLen, halfAngleDeg = 28, physScale = 1.0) {
  const { w1, w2 } = _computeSymmetricArrowWingTips(tip, dirX, dirY, wingLen, halfAngleDeg);
  return buildOpenPolylineStrokePoints([w1, tip, w2], 6, physScale);
}

function detectImplicationArrow(stroke, pageData, cleanPts, recogOpts = null) {
  if (!pageData || !Array.isArray(pageData.strokes) || pageData.strokes.length < 2) return false;
  const opts = recogOpts || _getRecognitionOpts(stroke);
  const physScale = resolveRecognitionPhysScale(opts);
  const match = findImplicationArrowTarget(cleanPts || stroke.points, pageData.strokes, opts);
  if (!match) return false;

  const geom = buildImplicationArrowGeometry(match, { snapAxis: !!state.snapLines, ...opts });
  const barAStroke = pageData.strokes[match.barAIndex];
  const barBStroke = pageData.strokes[match.barBIndex];
  let dirtyRect = null;
  if (barAStroke) {
    dirtyRect = _mergeStrokeIntoDirty(dirtyRect, barAStroke);
    invalidateTilesForStroke(pageData, barAStroke);
    barAStroke.points = buildOpenPolylineStrokePoints(geom.barAEndpoints, 4, physScale);
    barAStroke.smoothing = 0;
    barAStroke.isShape = true;
    _invalidateStrokeCaches(barAStroke, pageData);
    dirtyRect = _mergeStrokeIntoDirty(dirtyRect, barAStroke);
  }
  if (barBStroke) {
    dirtyRect = _mergeStrokeIntoDirty(dirtyRect, barBStroke);
    invalidateTilesForStroke(pageData, barBStroke);
    barBStroke.points = buildOpenPolylineStrokePoints(geom.barBEndpoints, 4, physScale);
    barBStroke.smoothing = 0;
    barBStroke.isShape = true;
    _invalidateStrokeCaches(barBStroke, pageData);
    dirtyRect = _mergeStrokeIntoDirty(dirtyRect, barBStroke);
  }
  if (pageData.canvas && pageData.ctx) {
    redrawPageCanvas(pageData, state.isDarkMode, dirtyRect ? { dirtyRect } : {});
  }

  stroke.points = buildSymmetricArrowHeadPoints(
    geom.tip,
    geom.dirX,
    geom.dirY,
    geom.wingLen,
    geom.halfAngleDeg,
    physScale
  );
  stroke.smoothing = 0;
  stroke.isShape = true;
  _invalidateStrokeCaches(stroke);
  showToast('Forma: Di conseguenza (⇒)', '⇒');
  triggerSnapAnimation(pageData);
  return true;
}

function detectArrowTipOnLine(stroke, pageData, cleanPts, recogOpts = null) {
  if (!pageData || !Array.isArray(pageData.strokes) || pageData.strokes.length === 0) return false;
  const opts = recogOpts || _getRecognitionOpts(stroke);
  const physScale = resolveRecognitionPhysScale(opts);
  const match = findArrowTipTarget(cleanPts || stroke.points, pageData.strokes, opts);
  if (!match) return false;

  const shaftStroke = pageData.strokes[match.shaftIndex];
  const tail = match.target.tail;
  let finalEnd = { x: match.target.end.x, y: match.target.end.y };
  let dirX = match.target.dirX;
  let dirY = match.target.dirY;

  if (shaftStroke) {
    if (match.isStraight) {
      if (state.snapLines) {
        const snapped = applyAngleSnap(tail, finalEnd, null, false);
        finalEnd = { x: snapped.x, y: snapped.y };
      }
      const dx = finalEnd.x - tail.x;
      const dy = finalEnd.y - tail.y;
      const len = Math.hypot(dx, dy);
      if (len > 1) {
        dirX = dx / len;
        dirY = dy / len;
      }
      let dirtyRect = _mergeStrokeIntoDirty(null, shaftStroke);
      invalidateTilesForStroke(pageData, shaftStroke);
      shaftStroke.points = buildOpenPolylineStrokePoints([{ x: tail.x, y: tail.y }, finalEnd], 4, physScale);
      shaftStroke.smoothing = 0;
      shaftStroke.isShape = true;
      _invalidateStrokeCaches(shaftStroke, pageData);
      dirtyRect = _mergeStrokeIntoDirty(dirtyRect, shaftStroke);
      if (pageData.canvas && pageData.ctx) {
        redrawPageCanvas(pageData, state.isDarkMode, dirtyRect ? { dirtyRect } : {});
      }
    } else if (Array.isArray(match.target.smoothedPoints) && match.target.smoothedPoints.length >= 2) {
      let dirtyRect = _mergeStrokeIntoDirty(null, shaftStroke);
      invalidateTilesForStroke(pageData, shaftStroke);
      shaftStroke.points = match.target.smoothedPoints;
      shaftStroke.smoothing = 0;
      shaftStroke.isShape = true;
      _invalidateStrokeCaches(shaftStroke, pageData);
      dirtyRect = _mergeStrokeIntoDirty(dirtyRect, shaftStroke);
      if (pageData.canvas && pageData.ctx) {
        redrawPageCanvas(pageData, state.isDarkMode, dirtyRect ? { dirtyRect } : {});
      }
    }
  }

  stroke.points = buildSymmetricArrowHeadPoints(
    finalEnd,
    dirX,
    dirY,
    match.wingLen,
    28,
    physScale
  );
  stroke.smoothing = 0;
  stroke.isShape = true;
  _invalidateStrokeCaches(stroke);
  showToast('Forma: Punta freccia', '➡️');
  triggerSnapAnimation(pageData);
  return true;
}

function detectThreeStrokeArrow(stroke, pageData, cleanPts, recogOpts = null) {
  if (!pageData || !Array.isArray(pageData.strokes) || pageData.strokes.length < 2) return false;
  const opts = recogOpts || _getRecognitionOpts(stroke);
  const physScale = resolveRecognitionPhysScale(opts);
  const match = findThreeStrokeArrowTarget(cleanPts || stroke.points, pageData.strokes, opts);
  if (!match) return false;

  const shaftStroke = pageData.strokes[match.shaftIndex];
  const wing1Stroke = pageData.strokes[match.wing1Index];
  const tail = match.target.tail;
  let finalEnd = { x: match.target.end.x, y: match.target.end.y };
  let dirX = match.target.dirX;
  let dirY = match.target.dirY;

  let dirtyRect = null;
  if (shaftStroke) {
    if (match.isStraight) {
      if (state.snapLines) {
        const snapped = applyAngleSnap(tail, finalEnd, null, false);
        finalEnd = { x: snapped.x, y: snapped.y };
      }
      const dx = finalEnd.x - tail.x;
      const dy = finalEnd.y - tail.y;
      const len = Math.hypot(dx, dy);
      if (len > 1) {
        dirX = dx / len;
        dirY = dy / len;
      }
      dirtyRect = _mergeStrokeIntoDirty(dirtyRect, shaftStroke);
      invalidateTilesForStroke(pageData, shaftStroke);
      shaftStroke.points = buildOpenPolylineStrokePoints([{ x: tail.x, y: tail.y }, finalEnd], 4, physScale);
      shaftStroke.smoothing = 0;
      shaftStroke.isShape = true;
      _invalidateStrokeCaches(shaftStroke, pageData);
      dirtyRect = _mergeStrokeIntoDirty(dirtyRect, shaftStroke);
    } else if (Array.isArray(match.target.smoothedPoints) && match.target.smoothedPoints.length >= 2) {
      dirtyRect = _mergeStrokeIntoDirty(dirtyRect, shaftStroke);
      invalidateTilesForStroke(pageData, shaftStroke);
      shaftStroke.points = match.target.smoothedPoints;
      shaftStroke.smoothing = 0;
      shaftStroke.isShape = true;
      _invalidateStrokeCaches(shaftStroke, pageData);
      dirtyRect = _mergeStrokeIntoDirty(dirtyRect, shaftStroke);
    }
  }

  const { w1, w2 } = _computeSymmetricArrowWingTips(finalEnd, dirX, dirY, match.wingLen);
  if (wing1Stroke) {
    dirtyRect = _mergeStrokeIntoDirty(dirtyRect, wing1Stroke);
    invalidateTilesForStroke(pageData, wing1Stroke);
    wing1Stroke.points = buildOpenPolylineStrokePoints([w1, finalEnd], 6, physScale);
    wing1Stroke.smoothing = 0;
    wing1Stroke.isShape = true;
    _invalidateStrokeCaches(wing1Stroke, pageData);
    dirtyRect = _mergeStrokeIntoDirty(dirtyRect, wing1Stroke);
  }
  stroke.points = buildOpenPolylineStrokePoints([finalEnd, w2], 6, physScale);
  stroke.smoothing = 0;
  stroke.isShape = true;
  _invalidateStrokeCaches(stroke, pageData);
  dirtyRect = _mergeStrokeIntoDirty(dirtyRect, stroke);

  if (pageData.canvas && pageData.ctx) {
    redrawPageCanvas(pageData, state.isDarkMode, dirtyRect ? { dirtyRect } : {});
  }
  showToast('Forma: Freccia', '➡️');
  triggerSnapAnimation(pageData);
  return true;
}

function detectSingleStrokeArrow(stroke, pageData, extraStrokes, cleanPts, recogOpts = null) {
  if (!Array.isArray(extraStrokes)) return false;
  const opts = recogOpts || _getRecognitionOpts(stroke);
  const physScale = resolveRecognitionPhysScale(opts);
  const match = analyzeSingleStrokeArrow(cleanPts || stroke.points, opts);
  if (!match) return false;

  const { tail, rawTip, isStraight, dirX, dirY, smoothedShaft, minAlong, avgSide } = match;
  const rawWingLen = Math.hypot(minAlong, avgSide);
  const minWing = 10 / physScale;
  const maxWing = 48 / physScale;

  if (isStraight) {
    let finalTip = { x: rawTip.x, y: rawTip.y };
    if (state.snapLines) {
      const snapped = applyAngleSnap(tail, rawTip, null, false);
      finalTip = { x: snapped.x, y: snapped.y };
    }
    const finalDx = finalTip.x - tail.x;
    const finalDy = finalTip.y - tail.y;
    const finalLen = Math.hypot(finalDx, finalDy);
    if (finalLen * physScale < 35) return false;
    const fux = finalDx / finalLen;
    const fuy = finalDy / finalLen;
    const wingLen = Math.max(minWing, Math.min(maxWing, finalLen * 0.42, rawWingLen * 0.95));

    stroke.points = buildOpenPolylineStrokePoints([{ x: tail.x, y: tail.y }, finalTip], 4, physScale);
    stroke.smoothing = 0;
    stroke.isShape = true;
    _invalidateStrokeCaches(stroke);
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
      points: buildSymmetricArrowHeadPoints(finalTip, fux, fuy, wingLen, 28, physScale)
    };
    if (stroke.inkParams) headStroke.inkParams = cloneInkParams(stroke.inkParams);
    extraStrokes.push(headStroke);
  } else if (Array.isArray(smoothedShaft) && smoothedShaft.length >= 2) {
    const finalTip = smoothedShaft[smoothedShaft.length - 1];
    const wingLen = Math.max(minWing, Math.min(maxWing, rawWingLen * 0.95));

    stroke.points = smoothedShaft;
    stroke.smoothing = 0;
    stroke.isShape = true;
    _invalidateStrokeCaches(stroke);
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
      points: buildSymmetricArrowHeadPoints(finalTip, dirX, dirY, wingLen, 28, physScale)
    };
    if (stroke.inkParams) headStroke.inkParams = cloneInkParams(stroke.inkParams);
    extraStrokes.push(headStroke);
  } else {
    return false;
  }

  showToast('Forma: Freccia', '➡️');
  triggerSnapAnimation(pageData);
  return true;
}

// ------------------------------------------------------------
// detectReleaseShapeOrSymbol — riconoscimento AL SOLO RILASCIO:
//   linee dritte, frecce, simboli matematici, lettere greche
//   (cerchi/ellissi/rettangoli/triangoli si attivano solo con hold)
// ------------------------------------------------------------
export function detectReleaseShapeOrSymbol(stroke, pageData, extraStrokes = []) {
  const allowLines  = state.snapLines !== false;
  const allowArrow  = state.snapShapes && state.snapArrows !== false;
  const allowMath   = state.snapShapes && state.snapMathSymbols !== false;
  const allowGreek  = state.snapShapes && state.snapGreekLetters !== false;
  if (!allowLines && !allowArrow && !allowMath && !allowGreek) {
    return false;
  }

  const recogOpts = _getRecognitionOpts(stroke);
  const physScale = resolveRecognitionPhysScale(recogOpts);
  const needScale = Math.abs(physScale - 1.0) >= 1e-4;
  const rec = getDeviceProfile(recogOpts.platform).recognition;
  const trimRadius = rec.releaseTailTrimRadius || 5.5;
  const pts = typeof rec.cleanReleasePoints === 'function'
    ? rec.cleanReleasePoints(stroke.points, trimRadius, recogOpts)
    : (needScale
        ? unscalePointsFromRecognitionSpace(
            trimStationaryTail(scalePointsToRecognitionSpace(stroke.points, physScale), trimRadius),
            physScale
          )
        : trimStationaryTail(stroke.points, trimRadius));
  if (pts.length < 3) return false;

  // 1. Simbolo "di conseguenza" (=> / ⇒): 2 linee parallele + punta >
  if ((allowArrow || allowMath) && pts.length >= 3 && detectImplicationArrow(stroke, pageData, pts, recogOpts)) {
    return true;
  }

  // 2. Freccia 2 tratti: punta a V disegnata sull'estremità di un'asta (dritta o curva)
  if (allowArrow && pts.length >= 3 && detectArrowTipOnLine(stroke, pageData, pts, recogOpts)) {
    return true;
  }

  // 2b. Freccia 3 tratti: asta + due alette disegnate separatamente
  if (allowArrow && pts.length >= 2 && detectThreeStrokeArrow(stroke, pageData, pts, recogOpts)) {
    return true;
  }

  // 3. Lettere greche multi-tratto (θ, φ, ψ, π, λ)
  if (allowGreek && pageData && Array.isArray(pageData.strokes) && pageData.strokes.length > 0) {
    const greekMulti = recognizeGreekMultiStroke(pts, pageData.strokes, recogOpts);
    if (greekMulti) {
      if (Array.isArray(greekMulti.updates) && greekMulti.updates.length > 0) {
        let dirtyRect = null;
        for (const upd of greekMulti.updates) {
          const targetStroke = pageData.strokes[upd.strokeIndex];
          if (targetStroke && Array.isArray(upd.points)) {
            dirtyRect = _mergeStrokeIntoDirty(dirtyRect, targetStroke);
            invalidateTilesForStroke(pageData, targetStroke);
            targetStroke.points = upd.points;
            targetStroke.smoothing = 0;
            targetStroke.isShape = true;
            _invalidateStrokeCaches(targetStroke, pageData);
            dirtyRect = _mergeStrokeIntoDirty(dirtyRect, targetStroke);
          }
        }
        invalidatePageTiles(pageData, dirtyRect || null);
        if (pageData.canvas && pageData.ctx) {
          redrawPageCanvas(pageData, state.isDarkMode, dirtyRect ? { dirtyRect } : {});
        }
      }
      stroke.points = greekMulti.points;
      stroke.smoothing = 0;
      stroke.isShape = true;
      _invalidateStrokeCaches(stroke);
      showToast(greekMulti.label, greekMulti.icon);
      triggerSnapAnimation(pageData);
      return true;
    }
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let pathLen = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    if (i > 0) pathLen += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
  }
  const bboxDiag = Math.hypot(maxX - minX, maxY - minY);
  const bboxDiagPhys = bboxDiag * physScale;

  // 4. Freccia 1 tratto continuo (asta dritta o curva + 2 alette alla fine)
  if (allowArrow && pts.length >= 7 && bboxDiagPhys >= 30 && detectSingleStrokeArrow(stroke, pageData, extraStrokes, pts, recogOpts)) {
    return true;
  }

  // 5. Linea dritta al rilascio
  const lineInputPts = typeof rec.cleanLinePoints === 'function' ? stroke.points : pts;
  if (allowLines && trySnapToLine(stroke, lineInputPts)) {
    showToast('Linea agganciata', '📏');
    triggerSnapAnimation(pageData);
    return true;
  }

  const isCompactLoopedGreek = allowGreek && bboxDiagPhys >= 14 && pathLen >= bboxDiag * 1.85;
  if (pts.length < 5 || (bboxDiagPhys < 18 && !isCompactLoopedGreek)) return false;

  // 6. Simboli matematici a 1 tratto: (), [], {}, ∑
  if (allowMath && bboxDiagPhys >= 18) {
    const mathMatch = recognizeMathSymbolSingleStroke(pts, recogOpts);
    if (mathMatch) {
      stroke.points = mathMatch.points;
      stroke.smoothing = 0;
      stroke.isShape = true;
      _invalidateStrokeCaches(stroke);
      showToast(`Simbolo: ${mathMatch.label}`, mathMatch.icon);
      triggerSnapAnimation(pageData);
      return true;
    }
  }

  // 7. Lettere greche a 1 tratto (inclusa Σ maiuscola se math disattivato)
  if (allowGreek) {
    const upperSigma = !allowMath ? matchSummationOrUpperSigma(pts, recogOpts) : null;
    if (upperSigma) {
      stroke.points = upperSigma.points;
      stroke.smoothing = 0;
      stroke.isShape = true;
      _invalidateStrokeCaches(stroke);
      showToast('Lettera greca: Σ', 'Σ');
      triggerSnapAnimation(pageData);
      return true;
    }
    const greekMatch = recognizeGreekSingleStroke(pts, recogOpts);
    if (greekMatch) {
      stroke.points = greekMatch.points;
      stroke.smoothing = 0;
      stroke.isShape = true;
      _invalidateStrokeCaches(stroke);
      showToast(greekMatch.label, greekMatch.icon);
      triggerSnapAnimation(pageData);
      return true;
    }
  }

  return false;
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