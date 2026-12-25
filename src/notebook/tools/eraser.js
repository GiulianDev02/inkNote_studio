import { interpolatedTwist } from '../../shared/core/stylus-data.js';
/**
 * @module features/tools/eraser
 *
 * TOOL ERASER + CURSORE GOMMA.
 *
 * @see core/types.js
 * @see tools/tool-shared.js
 * @see features/toolbar/toolbar-settings.js  — getEraserRadius
 */

import { activeInkTiming, getDiagnosticPageStats } from '../ink-engine/input-diagnostics.js';
import { state, viewport } from '../../shared/core/state.js';
import { PAGE_WIDTH, getStrokeBaseSize } from '../render/canvas-helpers.js';
import { querySpatialIndicesForRect, applyStrokeReplacements } from '../ink-engine/spatial-index.js';
import { getRawStrokeBBox, mergeDirtyBBox } from '../render/stroke-geometry.js';
import { viewportCompositor } from '../editor/viewport-compositor.js';
import { markPageDirty } from '../../shared/persistence/session.js';
import { getEraserRadius } from '../toolbar/toolbar-settings.js';
import {
  getCanvasCoords,
  getCanvasRect,
  getPageSurfaceElement,
  isPenEraser,
  resetPointPool
} from './pointer-utils.js';
import { extractPointerEventsBatch } from './raw-pointer-helpers.js';
import { cloneInkParams } from './ink/pen-style.js';
import { distSqPointToSegment } from './shapes/arrow-recognition.js';

// ============================================================
// CURSORE GOMMA
// ============================================================

let _eraserCursorEl = null;
let _eraserCursorRaf = null;
let _eraserCursorLastX = 0;
let _eraserCursorLastY = 0;
let _eraserCursorPageData = null;

function ensureEraserCursor() {
  if (_eraserCursorEl) return _eraserCursorEl;
  let el = document.getElementById('eraserCursor');
  if (!el) {
    el = document.createElement('div');
    el.id = 'eraserCursor';
    el.className = 'eraser-cursor';
    document.body.appendChild(el);
  }
  _eraserCursorEl = el;
  return el;
}

function _applyEraserCursorFrame() {
  _eraserCursorRaf = null;
  const el = _eraserCursorEl;
  const pageData = _eraserCursorPageData;
  const surfaceEl = getPageSurfaceElement(pageData);
  if (!el || !surfaceEl) return;

  const rect = getCanvasRect(surfaceEl);

  const radiusCanvas = getEraserRadius();
  const radiusScreen = radiusCanvas * (rect.width / PAGE_WIDTH);
  const diameter = Math.max(3, radiusScreen * 2);

  el.style.width = `${diameter}px`;
  el.style.height = `${diameter}px`;
  el.style.left = `${_eraserCursorLastX}px`;
  el.style.top = `${_eraserCursorLastY}px`;
  el.classList.add('visible');
}

export function updateEraserCursor(e, pageData) {
  ensureEraserCursor();
  _eraserCursorLastX = e.clientX;
  _eraserCursorLastY = e.clientY;
  _eraserCursorPageData = pageData;
  if (_eraserCursorRaf === null) {
    _eraserCursorRaf = requestAnimationFrame(_applyEraserCursorFrame);
  }
}

export function hideEraserCursor() {
  if (_eraserCursorRaf !== null) {
    cancelAnimationFrame(_eraserCursorRaf);
    _eraserCursorRaf = null;
  }
  _eraserCursorPageData = null;
  if (_eraserCursorEl) _eraserCursorEl.classList.remove('visible');
}

export function shouldShowEraserCursor(e) {
  if (state.scribbleMode) return false;
  if (state._penEraserActive) return true;
  if (state.activeTool === 'eraser') return true;
  if (isPenEraser(e)) return true;
  return false;
}

document.addEventListener('inknote:tool-changed', () => {
  if (state.activeTool !== 'eraser' && !state._penEraserActive) {
    hideEraserCursor();
  }
});

if (typeof window !== 'undefined') {
  window.addEventListener('inknote:notebook-closed', hideEraserCursor);
}

// ============================================================
// TOOL ERASER
// ============================================================

let _eraserRaf = null;
let _eraserRafPage = null;
let _pendingEraserPoints = [];
let _eraserGestureModified = false;

function _flushEraserFrame() {
  _eraserRaf = null;
  const page = _eraserRafPage;
  _eraserRafPage = null;
  if (!page || _pendingEraserPoints.length === 0) return;
  const pts = _pendingEraserPoints;
  _pendingEraserPoints = [];
  performEraserBatch(page, pts);
}

export function flushEraserFrame(pageData = null) {
  if (_eraserRaf !== null) {
    cancelAnimationFrame(_eraserRaf);
    _eraserRaf = null;
  }
  const page = pageData || _eraserRafPage;
  _eraserRafPage = null;
  if (_pendingEraserPoints.length === 0) return;
  const pts = _pendingEraserPoints;
  _pendingEraserPoints = [];
  if (getPageSurfaceElement(page)) {
    performEraserBatch(page, pts);
  }
}

export function cancelEraserFrame() {
  if (_eraserRaf !== null) {
    cancelAnimationFrame(_eraserRaf);
    _eraserRaf = null;
  }
  _eraserRafPage = null;
  _pendingEraserPoints.length = 0;
}

export function consumeEraserModified() {
  const modified = _eraserGestureModified;
  activeInkTiming()?.timeline.endErase(modified);
  _eraserGestureModified = false;
  return modified;
}

export function beginEraserStroke(point, pageData) {
  cancelEraserFrame();
  _eraserGestureModified = false;
  const diag = activeInkTiming()?.timeline;
  if (diag) diag.beginErase({
    mode: state.eraserMode, radius: getEraserRadius(), hardware: !!state._penEraserActive,
    scale: viewport.scale, page: getDiagnosticPageStats(pageData)
  });
  performEraserBatch(pageData, [{ x: point.x, y: point.y }]);
}

export function moveEraserStroke(pageData, e) {
  const evs = extractPointerEventsBatch(e);
  if (evs.length === 0) return;
  resetPointPool();
  const surfaceEl = getPageSurfaceElement(pageData);
  if (!surfaceEl) return;
  for (let i = 0; i < evs.length; i++) {
    const p = getCanvasCoords(evs[i], surfaceEl);
    _pendingEraserPoints.push({ x: p.x, y: p.y });
  }
  if (_pendingEraserPoints.length > 96) {
    _pendingEraserPoints.splice(0, _pendingEraserPoints.length - 96);
  }
  _eraserRafPage = pageData;
  if (_eraserRaf === null) {
    _eraserRaf = requestAnimationFrame(_flushEraserFrame);
  }
}

function isPointErased(px, py, eraserPoints, radiusSq) {
  for (let i = 0; i < eraserPoints.length; i++) {
    const bp = eraserPoints[i];
    const dx = px - bp.x;
    const dy = py - bp.y;
    if (dx * dx + dy * dy < radiusSq) return true;
  }
  return false;
}

function cloneStrokeSegment(stroke, points) {
  return {
    tool: stroke.tool,
    ...(stroke._omitTilt ? { _omitTilt: true } : {}),
    color: stroke.color,
    size: stroke.size,
    ...(stroke.opacity !== undefined ? { opacity: stroke.opacity } : {}),
    ...(stroke.style !== undefined ? { style: stroke.style } : {}),
    ...(Number.isFinite(stroke.smoothing) ? { smoothing: stroke.smoothing } : {}),
    ...(stroke.smoothingAlgorithm !== undefined ? { smoothingAlgorithm: stroke.smoothingAlgorithm } : {}),
    ...(stroke.curveInterpolation && stroke.curveInterpolation !== 'catmull-rom'
      ? { curveInterpolation: stroke.curveInterpolation }
      : {}),
    ...(stroke.curveInterpolation === 'cardinal' && Number.isFinite(stroke.curveTension)
      ? { curveTension: stroke.curveTension }
      : {}),
    ...(Number.isFinite(stroke.captureScale) ? { captureScale: stroke.captureScale } : {}),
    ...(Number.isFinite(stroke.widthScale) && stroke.widthScale > 0 && stroke.widthScale !== 1
      ? { widthScale: stroke.widthScale }
      : {}),
    ...(stroke.isShape !== undefined ? { isShape: stroke.isShape } : {}),
    ...(stroke.postBaked ? { postBaked: true } : {}),
    ...(Number.isInteger(stroke.grainSeed) ? { grainSeed: stroke.grainSeed } : {}),
    ...(stroke.cumulativeOverlap ? { cumulativeOverlap: true } : {}),
    ...(stroke.inkParams ? { inkParams: cloneInkParams(stroke.inkParams) } : {}),
    points
  };
}

function performEraserBatch(pageData, points) {
  if (!points || points.length === 0) return;
  const diag = activeInkTiming()?.timeline;
  const start = diag ? performance.now() : 0;
  let renderStart = null;
  const mode = state.eraserMode;
  const radius = getEraserRadius();
  const radiusSq = radius * radius;

  let batchMinX = Infinity, batchMaxX = -Infinity, batchMinY = Infinity, batchMaxY = -Infinity;
  for (const p of points) {
    if (p.x < batchMinX) batchMinX = p.x; if (p.x > batchMaxX) batchMaxX = p.x;
    if (p.y < batchMinY) batchMinY = p.y; if (p.y > batchMaxY) batchMaxY = p.y;
  }
  batchMinX -= radius; batchMaxX += radius;
  batchMinY -= radius; batchMaxY += radius;

  const segmentHitsEraser = (ax, ay, bx, by) => {
    if (Math.max(ax, bx) < batchMinX || Math.min(ax, bx) > batchMaxX ||
        Math.max(ay, by) < batchMinY || Math.min(ay, by) > batchMaxY) {
      return false;
    }
    for (let i = 0; i < points.length; i++) {
      const bp = points[i];
      if (distSqPointToSegment(bp.x, bp.y, ax, ay, bx, by) < radiusSq) return true;
    }
    return false;
  };

  const strokeBBoxOverlaps = (stroke) => {
    const raw = getRawStrokeBBox(stroke);
    if (!raw) return false;
    return !(raw.maxX < batchMinX || raw.minX > batchMaxX || raw.maxY < batchMinY || raw.minY > batchMaxY);
  };

  const replacements = new Map();
  let dirtyRect = null;

  const _strokePad = (stroke) => {
    const baseSize = getStrokeBaseSize(stroke);
    return stroke.tool === 'highlighter'
      ? Math.max(28, baseSize * 3 + 12)
      : Math.max(28, baseSize * 4.5 + 16);
  };

  const candidateIndices = querySpatialIndicesForRect(
    pageData,
    { minX: batchMinX, maxX: batchMaxX, minY: batchMinY, maxY: batchMaxY },
    48
  );

  if (mode === 'stroke') {
    for (let k = 0; k < candidateIndices.length; k++) {
      const sIdx = candidateIndices[k];
      const stroke = pageData.strokes[sIdx];
      if (!stroke) continue;
      if (!stroke.points?.length) continue;
      if (!strokeBBoxOverlaps(stroke)) continue;

      let hit = false;
      if (stroke.points.length === 1) {
        hit = isPointErased(stroke.points[0].x, stroke.points[0].y, points, radiusSq);
      } else {
        for (let i = 0; i < stroke.points.length - 1; i++) {
          const a = stroke.points[i];
          const b = stroke.points[i + 1];
          if (segmentHitsEraser(a.x, a.y, b.x, b.y)) {
            hit = true;
            break;
          }
        }
      }
      if (hit) {
        replacements.set(sIdx, []);
        const raw = getRawStrokeBBox(stroke);
        if (raw) {
          const pad = _strokePad(stroke);
          dirtyRect = mergeDirtyBBox(
            dirtyRect,
            raw.minX - pad,
            raw.maxX + pad,
            raw.minY - pad,
            raw.maxY + pad
          );
        }
      }
    }
  } else {
    const subStep = Math.max(3, radius * 0.35);
    for (const sIdx of candidateIndices) {
      const stroke = pageData.strokes[sIdx];
      const pts = stroke?.points;
      if (!pts?.length || !strokeBBoxOverlaps(stroke)) continue;

      const sPad = _strokePad(stroke);

      if (pts.length === 1) {
        if (isPointErased(pts[0].x, pts[0].y, points, radiusSq)) {
          replacements.set(sIdx, []);
          dirtyRect = mergeDirtyBBox(
            dirtyRect,
            pts[0].x - sPad,
            pts[0].x + sPad,
            pts[0].y - sPad,
            pts[0].y + sPad
          );
        }
        continue;
      }

      let strokeTouched = false;
      const segments = [];
      let currentSeg = [];

      if (!isPointErased(pts[0].x, pts[0].y, points, radiusSq)) {
        currentSeg.push(pts[0]);
      } else {
        strokeTouched = true;
        dirtyRect = mergeDirtyBBox(
          dirtyRect,
          pts[0].x - sPad,
          pts[0].x + sPad,
          pts[0].y - sPad,
          pts[0].y + sPad
        );
      }

      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        if (!segmentHitsEraser(a.x, a.y, b.x, b.y)) {
          currentSeg.push(b);
          continue;
        }

        strokeTouched = true;
        dirtyRect = mergeDirtyBBox(
          dirtyRect,
          Math.min(a.x, b.x) - sPad,
          Math.max(a.x, b.x) + sPad,
          Math.min(a.y, b.y) - sPad,
          Math.max(a.y, b.y) + sPad
        );
        const segDx = b.x - a.x;
        const segDy = b.y - a.y;
        const segLenSq = segDx * segDx + segDy * segDy;
        const steps = segLenSq > subStep * subStep ? Math.ceil(Math.sqrt(segLenSq) / subStep) : 1;
        const pA = a.pressure ?? 0.5;
        const pB = b.pressure ?? 0.5;
        const txA = a.tiltX || 0;
        const txB = b.tiltX || 0;
        const tyA = a.tiltY || 0;
        const tyB = b.tiltY || 0;
        const spdA = a.speed || 0;
        const spdB = b.speed || 0;
        const ptType = b.pointerType || a.pointerType;

        for (let k = 1; k <= steps; k++) {
          const t = k / steps;
          const sp = k === steps
            ? b
            : {
                x: a.x + (b.x - a.x) * t,
                y: a.y + (b.y - a.y) * t,
                pressure: pA + (pB - pA) * t,
                tiltX: txA + (txB - txA) * t,
                tiltY: tyA + (tyB - tyA) * t,
                speed: spdA + (spdB - spdA) * t,
                ...((a.twist || b.twist) ? { twist: interpolatedTwist(a.twist, b.twist, t) } : {}),
                ...(Number.isFinite(a.timeStamp) && Number.isFinite(b.timeStamp)
                  ? { timeStamp: a.timeStamp + (b.timeStamp - a.timeStamp) * t } : {}),
                ...(ptType ? { pointerType: ptType } : {})
              };

          if (isPointErased(sp.x, sp.y, points, radiusSq)) {
            if (currentSeg.length > 1) segments.push(currentSeg);
            currentSeg = [];
          } else {
            currentSeg.push(sp);
          }
        }
      }

      if (currentSeg.length > 1) segments.push(currentSeg);

      if (strokeTouched) {
        dirtyRect = mergeDirtyBBox(
          dirtyRect,
          batchMinX - sPad,
          batchMaxX + sPad,
          batchMinY - sPad,
          batchMaxY + sPad
        );
        replacements.set(sIdx, segments.map(seg => cloneStrokeSegment(stroke, seg)));
      }
    }
  }

  if (replacements.size) {
    _eraserGestureModified = true;
    applyStrokeReplacements(pageData, replacements);
    if (diag) {
      renderStart = performance.now();
      diag.eraseRedraw = { transientInkDraws: 0, pencilDraws: 0, pencilRedrawMs: 0 };
    }
    try {
      viewportCompositor.invalidateAndRender(pageData, dirtyRect || null, {
        allowSyncTransient: true,
        allowDuringDrawing: true,
        invalidateOverview: true,
        scheduleWorkerRefetch: false,
        preserveWorkerEpoch: true
      });
    } finally {
      if (diag) {
        diag.eraseBatch(start, renderStart, candidateIndices.length, replacements.size, points.length, diag.eraseRedraw);
        diag.eraseRedraw = null;
      }
    }
    if (pageData.pageId) markPageDirty(pageData.pageId);
  } else {
    diag?.eraseBatch(start, null, candidateIndices.length, 0, points.length);
  }
}