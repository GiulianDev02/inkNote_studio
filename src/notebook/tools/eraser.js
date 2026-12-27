import {
  interpolatedTwist,
  DEFAULT_PENCIL_HARDNESS,
  normalizePencilHardness
} from '../../shared/core/stylus-data.js';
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
import { PAGE_WIDTH } from '../render/canvas-helpers.js';
import { querySpatialIndicesForRect } from '../ink-engine/spatial-index.js';
import { getRawStrokeBBox, mergeDirtyBBox } from '../render/stroke-geometry.js';
import { applyEraseEdit, erasePadding, includeErasedStroke } from './erase-edit.js';
import { doesEraserBatchHitTextBox, includeErasedTextBox } from './text-erase-hit.js';
import { pointStride } from '../../shared/persistence/point-format.js';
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
let _eraserCursorQueuedAt = 0;
let _eraserCursorQueuedReason = '';

function _readEraserCursorDiagState() {
  const el = _eraserCursorEl || (typeof document !== 'undefined' ? document.getElementById('eraserCursor') : null);
  if (!el) return { cursorExists: false, cursorVisible: false, cursorOpacity: null, cursorRafPending: _eraserCursorRaf !== null };
  let cursorOpacity = null;
  if (typeof getComputedStyle === 'function') {
    const parsed = Number.parseFloat(getComputedStyle(el).opacity);
    if (Number.isFinite(parsed)) cursorOpacity = Math.round(parsed * 1000) / 1000;
  }
  return {
    cursorExists: true,
    cursorVisible: el.classList.contains('visible'),
    cursorOpacity,
    cursorRafPending: _eraserCursorRaf !== null
  };
}

export function getEraserCursorDiagState() {
  return _readEraserCursorDiagState();
}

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

function _applyEraserCursorFrame(rafTs) {
  _eraserCursorRaf = null;
  const entryNow = activeInkTiming() ? performance.now() : 0;
  const queuedAt = _eraserCursorQueuedAt;
  const reason = _eraserCursorQueuedReason;
  _eraserCursorQueuedAt = 0;
  _eraserCursorQueuedReason = '';
  const el = _eraserCursorEl;
  const pageData = _eraserCursorPageData;
  const surfaceEl = getPageSurfaceElement(pageData);
  if (!el || !surfaceEl) return;

  const diag = activeInkTiming()?.timeline;
  const before = diag ? _readEraserCursorDiagState() : null;

  const rect = getCanvasRect(surfaceEl);

  const radiusCanvas = getEraserRadius();
  const radiusScreen = radiusCanvas * (rect.width / PAGE_WIDTH);
  const diameter = Math.max(3, radiusScreen * 2);

  el.style.width = `${diameter}px`;
  el.style.height = `${diameter}px`;
  el.style.left = `${_eraserCursorLastX}px`;
  el.style.top = `${_eraserCursorLastY}px`;
  el.classList.add('visible');

  if (diag && queuedAt > 0) {
    const rafWaitMs = Math.round((entryNow - queuedAt) * 1000) / 1000;
    if (reason === 'down' || !before?.cursorVisible || rafWaitMs >= 20) {
      diag.eraseCursorFrame(entryNow, {
        reason: reason || 'move',
        rafTs: Number.isFinite(rafTs) ? Math.round(rafTs * 1000) / 1000 : null,
        rafWaitMs,
        rafClockLagMs: Number.isFinite(rafTs) ? Math.round((entryNow - rafTs) * 1000) / 1000 : null,
        wasVisible: Boolean(before?.cursorVisible),
        opacityBefore: before?.cursorOpacity ?? null,
        diameterPx: Math.round(diameter * 10) / 10
      });
    }
  }
}

export function updateEraserCursor(e, pageData, reason = '') {
  const el = ensureEraserCursor();
  _eraserCursorLastX = e.clientX;
  _eraserCursorLastY = e.clientY;
  _eraserCursorPageData = pageData;
  const effReason = reason || (e?.type === 'pointerdown' ? 'down' : (e?.type === 'pointerenter' ? 'enter' : 'move'));
  const needsImmediate = effReason === 'down' || effReason === 'enter' || !el.classList.contains('visible');
  if (activeInkTiming() && (_eraserCursorRaf === null || needsImmediate)) {
    if (_eraserCursorQueuedAt === 0 || needsImmediate) {
      _eraserCursorQueuedAt = performance.now();
      _eraserCursorQueuedReason = effReason;
    }
  }
  if (needsImmediate) {
    if (_eraserCursorRaf !== null) {
      cancelAnimationFrame(_eraserCursorRaf);
      _eraserCursorRaf = null;
    }
    _applyEraserCursorFrame(Number.NaN);
    return;
  }
  if (_eraserCursorRaf === null) {
    _eraserCursorRaf = requestAnimationFrame(_applyEraserCursorFrame);
  }
}

export function hideEraserCursor() {
  if (_eraserCursorRaf !== null) {
    cancelAnimationFrame(_eraserCursorRaf);
    _eraserCursorRaf = null;
  }
  _eraserCursorQueuedAt = 0;
  _eraserCursorQueuedReason = '';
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
let _eraserDiagState = null;

function _r1(v) { return Number.isFinite(v) ? Math.round(v * 10) / 10 : null; }
function _r3(v) { return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null; }

function _flushEraserFrame(rafTs) {
  _eraserRaf = null;
  const page = _eraserRafPage;
  _eraserRafPage = null;
  if (!page || _pendingEraserPoints.length === 0) return;
  const pts = _pendingEraserPoints;
  _pendingEraserPoints = [];
  let diagMeta = null;
  const ds = _eraserDiagState;
  if (ds && activeInkTiming()) {
    const entryNow = performance.now();
    const rafWaitMs = ds.batchQueuedAt > 0 ? _r3(entryNow - ds.batchQueuedAt) : 0;
    const eventDtMs = (ds.batchLastEventTs > 0 && ds.prevBatchEventTs > 0)
      ? _r3(ds.batchLastEventTs - ds.prevBatchEventTs)
      : null;
    diagMeta = {
      rafWaitMs,
      rafClockLagMs: Number.isFinite(rafTs) ? _r3(entryNow - rafTs) : null,
      eventDtMs,
      distPx: _r1(ds.batchDistPx),
      fromDownMs: _r3(entryNow - ds.downAtMs),
      cursorVisible: _readEraserCursorDiagState().cursorVisible
    };
    if (ds.batchLastEventTs > 0) ds.prevBatchEventTs = ds.batchLastEventTs;
    ds.batchQueuedAt = 0;
    ds.batchDistPx = 0;
    ds.batchLastEventTs = 0;
  }
  performEraserBatch(page, pts, diagMeta);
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
  _eraserDiagState = null;
}

export function consumeEraserModified(extra = null) {
  const modified = _eraserGestureModified;
  activeInkTiming()?.timeline.endErase(modified, extra);
  _eraserGestureModified = false;
  _eraserDiagState = null;
  return modified;
}

export function beginEraserStroke(point, pageData, diagInfo = null) {
  cancelEraserFrame();
  _eraserGestureModified = false;
  const diag = activeInkTiming()?.timeline;
  if (diag) {
    const downAtMs = performance.now();
    const eventTs = Number.isFinite(diagInfo?.eventTs) && diagInfo.eventTs > 0 ? diagInfo.eventTs : null;
    _eraserDiagState = {
      downAtMs,
      downEventTs: eventTs,
      prevBatchEventTs: eventTs || 0,
      lastClientX: Number.isFinite(diagInfo?.clientX) ? diagInfo.clientX : null,
      lastClientY: Number.isFinite(diagInfo?.clientY) ? diagInfo.clientY : null,
      downClientX: Number.isFinite(diagInfo?.clientX) ? diagInfo.clientX : null,
      downClientY: Number.isFinite(diagInfo?.clientY) ? diagInfo.clientY : null,
      sawFirstMove: false,
      batchQueuedAt: 0,
      batchDistPx: 0,
      batchLastEventTs: 0
    };
    diag.beginErase({
      mode: state.eraserMode,
      radius: getEraserRadius(),
      hardware: !!state._penEraserActive,
      scale: viewport.scale,
      page: getDiagnosticPageStats(pageData),
      ...(diagInfo ? {
        pointerType: diagInfo.pointerType || '',
        button: diagInfo.button ?? null,
        buttons: diagInfo.buttons ?? null,
        pressure: _r3(diagInfo.pressure),
        eventTs: _r3(eventTs),
        eventLagMs: (eventTs !== null && Number.isFinite(diagInfo.receivedAtMs)) ? _r3(diagInfo.receivedAtMs - eventTs) : null,
        recovered: Boolean(diagInfo.recovered),
        cursorWasVisible: Boolean(diagInfo.cursorWasVisible),
        cursorOpacity: diagInfo.cursorOpacity ?? null,
        cursorRafPending: Boolean(diagInfo.cursorRafPending),
        workerActive: diagInfo.workerActive || null
      } : {})
    });
  }
  const b0Meta = _eraserDiagState ? {
    rafWaitMs: 0,
    rafClockLagMs: 0,
    eventDtMs: 0,
    distPx: 0,
    fromDownMs: 0,
    cursorVisible: _readEraserCursorDiagState().cursorVisible
  } : null;
  performEraserBatch(pageData, [{ x: point.x, y: point.y }], b0Meta);
}

export function moveEraserStroke(pageData, e, receivedAtMs = 0) {
  const evs = extractPointerEventsBatch(e);
  if (evs.length === 0) return;
  resetPointPool();
  const surfaceEl = getPageSurfaceElement(pageData);
  if (!surfaceEl) return;
  const ds = _eraserDiagState;
  const diag = ds ? activeInkTiming()?.timeline : null;
  const now = diag ? (receivedAtMs > 0 ? receivedAtMs : performance.now()) : 0;
  for (let i = 0; i < evs.length; i++) {
    const ev = evs[i];
    const p = getCanvasCoords(ev, surfaceEl);
    _pendingEraserPoints.push({ x: p.x, y: p.y });
    if (diag && ds && Number.isFinite(ev?.clientX) && Number.isFinite(ev?.clientY)) {
      if (ds.lastClientX !== null && ds.lastClientY !== null) {
        ds.batchDistPx += Math.hypot(ev.clientX - ds.lastClientX, ev.clientY - ds.lastClientY);
      }
      ds.lastClientX = ev.clientX;
      ds.lastClientY = ev.clientY;
    }
    if (diag && ds && Number.isFinite(ev?.timeStamp) && ev.timeStamp > 0) {
      ds.batchLastEventTs = ev.timeStamp;
    }
  }
  if (_pendingEraserPoints.length > 96) {
    _pendingEraserPoints.splice(0, _pendingEraserPoints.length - 96);
  }
  if (diag && ds) {
    if (ds.batchQueuedAt === 0) ds.batchQueuedAt = now;
    if (!ds.sawFirstMove) {
      ds.sawFirstMove = true;
      const evTs = Number.isFinite(e?.timeStamp) && e.timeStamp > 0 ? e.timeStamp : null;
      const cursorState = _readEraserCursorDiagState();
      diag.eraseFirstMove(now, {
        eventTs: _r3(evTs),
        eventDtMs: (evTs !== null && ds.downEventTs !== null) ? _r3(evTs - ds.downEventTs) : null,
        eventLagMs: evTs !== null ? _r3(now - evTs) : null,
        pointerType: e?.pointerType || '',
        button: e?.button ?? null,
        buttons: e?.buttons ?? null,
        pressure: _r3(e?.pressure),
        coalescedCount: evs.length,
        distPx: (ds.downClientX !== null && ds.downClientY !== null && Number.isFinite(e?.clientX) && Number.isFinite(e?.clientY))
          ? _r1(Math.hypot(e.clientX - ds.downClientX, e.clientY - ds.downClientY))
          : null,
        cursorVisible: cursorState.cursorVisible,
        cursorOpacity: cursorState.cursorOpacity
      });
    }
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
    ...(stroke.tool === 'pencil' && stroke.pencilHardness && normalizePencilHardness(stroke.pencilHardness) !== DEFAULT_PENCIL_HARDNESS
      ? { pencilHardness: normalizePencilHardness(stroke.pencilHardness) }
      : {}),
    ...(stroke.cumulativeOverlap ? { cumulativeOverlap: true } : {}),
    ...(stroke.inkParams ? { inkParams: cloneInkParams(stroke.inkParams) } : {}),
    points
  };
}

function performEraserBatch(pageData, points, diagExtra = null) {
  if (!points || points.length === 0) return;
  const diag = activeInkTiming()?.timeline;
  const start = diag ? performance.now() : 0;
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

  const candidateIndices = querySpatialIndicesForRect(
    pageData,
    { minX: batchMinX, maxX: batchMaxX, minY: batchMinY, maxY: batchMaxY },
    48
  );

  if (mode === 'stroke') {
    for (let k = 0; k < candidateIndices.length; k++) {
      const sIdx = candidateIndices[k];
      const stroke = pageData.strokes[sIdx];
      if (!stroke || !strokeBBoxOverlaps(stroke)) continue;

      // Probe packed coordinates directly, including temporary Float64 points.
      const source = stroke._deferredPoints;
      let hit = false;
      if (source) {
        const buf = source.packed;
        const stride = pointStride(source);
        if (source.count === 1) hit = isPointErased(buf[0], buf[1], points, radiusSq);
        for (let j = stride; j < buf.length && !hit; j += stride) {
          hit = segmentHitsEraser(buf[j-stride], buf[j-stride+1], buf[j], buf[j+1]);
        }
      } else if (stroke.points.length === 1) {
        hit = isPointErased(stroke.points[0].x, stroke.points[0].y, points, radiusSq);
      } else {
        for (let i = 1; i < stroke.points.length && !hit; i++) {
          const a = stroke.points[i-1], b = stroke.points[i];
          hit = segmentHitsEraser(a.x, a.y, b.x, b.y);
        }
      }
      if (hit) {
        replacements.set(sIdx, []);
        dirtyRect = includeErasedStroke(dirtyRect, stroke);
      }
    }
  } else {
    const subStep = Math.max(3, radius * 0.35);
    for (const sIdx of candidateIndices) {
      const stroke = pageData.strokes[sIdx];
      if (!stroke || !strokeBBoxOverlaps(stroke)) continue;
      const pts = stroke.points;
      if (!pts?.length) continue;

      const sPad = erasePadding(stroke);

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

  const removedTextBoxIds = new Set();
  if (Array.isArray(pageData.textBoxes) && pageData.textBoxes.length > 0) {
    for (let i = 0; i < pageData.textBoxes.length; i++) {
      const tb = pageData.textBoxes[i];
      if (!tb || !tb.id) continue;
      if (doesEraserBatchHitTextBox(tb, points, radius)) {
        removedTextBoxIds.add(tb.id);
        dirtyRect = includeErasedTextBox(dirtyRect, tb, 12);
        if (state.selectedTextBoxId === tb.id) state.selectedTextBoxId = null;
        if (state.editingTextBoxId === tb.id) state.editingTextBoxId = null;
      }
    }
  }

  const totalHits = replacements.size + removedTextBoxIds.size;
  if (totalHits > 0) _eraserGestureModified = true;
  const stats = applyEraseEdit(pageData, replacements, dirtyRect, diag, {
    invalidateOverview: false,
    removedTextBoxIds,
    tip: points[points.length - 1]
  });
  diag?.eraseBatch(start, stats?.started ?? null, candidateIndices.length, totalHits, points.length, stats, diagExtra);
}
