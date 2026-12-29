/**
 * @module features/tools/lasso-drag
 *
 * Gestione trascinamento della selezione lazo tramite offscreen snapshot
 * e coalescing su single requestAnimationFrame con clamping ai bordi pagina.
 */

import { beginCadPreview, endCadPreview } from '../cad/cad-dimension-renderer.js';
import { translateStrokeInPlace } from '../../render/stroke-geometry.js';
import { state, viewport } from '../../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT, getStrokeBaseSize, isPaperDark } from '../../render/canvas-helpers.js';
import {
  clearOverlay,
  markOverlayDirty,
  beginViewportLivePageTransform,
  endViewportLivePageTransform
} from '../../render/canvas-overlay.js';
import { renderFullStroke } from '../../render/stroke-renderer.js';
import { drawTextBoxOnCanvas } from '../../render/text-box-render.js';
import { getPageSurfaceElement } from '../pointer-utils.js';
import { invalidatePageTiles } from '../../render/tiles/tile-cache.js';
import { invalidatePageOverview } from '../../render/tiles/page-overview-cache.js';
import { invalidateSpatialIndex } from '../../ink-engine/spatial-index.js';
import { viewportCompositor } from '../../editor/viewport-compositor.js';
import {
  redrawSelectionOverlay,
  getSelectionBoundingBox,
  getSelectionDirtyRect,
  getVisualBoundingBox,
  drawSelectionBBoxOnOverlay
} from './lasso-overlay.js';
import { pushHistory } from '../../history/history.js';
import { scheduleSave } from '../../../shared/persistence/autosave.js';
import { getDefaultCanvasCursorForTool } from '../pen-cursor-helpers.js';
import {
  findBestSegmentSnapPoint,
  resolveSegmentSnapRadiusPage
} from '../shapes/segment-snap.js';

export function computeClampedDragDelta(rawPoint, startPoint, startBBox, pageWidth = PAGE_WIDTH, pageHeight = PAGE_HEIGHT) {
  if (!startPoint || !startBBox) return { dx: 0, dy: 0 };
  let desiredX = rawPoint.x - startPoint.x;
  let desiredY = rawPoint.y - startPoint.y;

  if (startBBox.maxX + desiredX > pageWidth)  desiredX = pageWidth  - startBBox.maxX;
  if (startBBox.minX + desiredX < 0)          desiredX = -startBBox.minX;
  if (startBBox.maxY + desiredY > pageHeight) desiredY = pageHeight - startBBox.maxY;
  if (startBBox.minY + desiredY < 0)          desiredY = -startBBox.minY;
  return { dx: desiredX, dy: desiredY };
}

export function createLassoDragController({
  setSelectionMenuInteracting,
  setCanvasCursor
}) {
  let _dragStartPoint = null;
  let _dragStartBBox = null;
  let _dragStartVisualBBox = null;
  let _dragInitialDirtyRect = null;
  let _dragBasePoint = null;
  let _dragSnapTargets = null;
  let _dragSnapAnchor = null;
  let _dragLastSnap = null;
  let _dragAccX = 0;
  let _dragAccY = 0;
  let _dragRaf = null;
  let _dragPendingPoint = null;
  let _dragPage = null;

  let _dragSnapshotCanvas = null;
  let _dragCropX = 0;
  let _dragCropY = 0;
  let _dragCropW = 0;
  let _dragCropH = 0;

  function _freeDragSnapshot() {
    if (_dragSnapshotCanvas) {
      _dragSnapshotCanvas.width = 0;
      _dragSnapshotCanvas.height = 0;
      _dragSnapshotCanvas = null;
    }
    _dragCropX = 0;
    _dragCropY = 0;
    _dragCropW = 0;
    _dragCropH = 0;
  }

  function _resolveDragDeltaWithSnap(rawPoint) {
    let desiredPt = rawPoint;
    let activeSnap = null;
    if (_dragBasePoint && Array.isArray(_dragSnapTargets) && _dragSnapTargets.length > 0) {
      const snapEndpoints = state.snapEndpoints !== false;
      const snapMidpoints = state.snapMidpoints !== false;
      const snapCenters = state.snapCenters !== false && (snapEndpoints || snapMidpoints);
      if (snapEndpoints || snapMidpoints || snapCenters) {
        const candBase = {
          x: _dragBasePoint.x + (rawPoint.x - _dragStartPoint.x),
          y: _dragBasePoint.y + (rawPoint.y - _dragStartPoint.y)
        };
        const osnap = findBestSegmentSnapPoint(candBase, _dragSnapTargets, {
          radius: resolveSegmentSnapRadiusPage(viewport.scale || 1),
          snapEndpoints,
          snapMidpoints,
          snapCenters
        });
        if (osnap) {
          desiredPt = {
            x: _dragStartPoint.x + (osnap.x - _dragBasePoint.x),
            y: _dragStartPoint.y + (osnap.y - _dragBasePoint.y)
          };
          activeSnap = osnap;
        }
      }
    }
    const { dx, dy } = computeClampedDragDelta(desiredPt, _dragStartPoint, _dragStartBBox);
    if (activeSnap) {
      const actualBaseX = _dragBasePoint.x + dx;
      const actualBaseY = _dragBasePoint.y + dy;
      if (Math.hypot(actualBaseX - activeSnap.x, actualBaseY - activeSnap.y) > 0.5) {
        activeSnap = null;
      }
    }
    return { dx, dy, snap: activeSnap };
  }

  function reset() {
    if (_dragPage) endCadPreview(state.selectedStrokes);
    if (_dragRaf !== null) {
      cancelAnimationFrame(_dragRaf);
      _dragRaf = null;
    }
    _dragPendingPoint = null;
    _dragPage = null;
    _dragStartPoint = null;
    _dragStartBBox = null;
    _dragStartVisualBBox = null;
    _dragInitialDirtyRect = null;
    _dragBasePoint = null;
    _dragSnapTargets = null;
    _dragSnapAnchor = null;
    _dragLastSnap = null;
    state.dragSnapPoint = null;
    state.dragSnapAnchor = null;
    _dragAccX = 0;
    _dragAccY = 0;
    _freeDragSnapshot();
  }

  function _buildDragSnapshot(pageData) {
    _freeDragSnapshot();
    if (!pageData || !getPageSurfaceElement(pageData) || !_dragStartBBox) return;

    let maxBaseSize = getStrokeBaseSize(4);
    for (let i = 0; i < state.selectedStrokes.length; i++) {
      const s = state.selectedStrokes[i];
      if (s) {
        const b = getStrokeBaseSize(s);
        if (b > maxBaseSize) maxBaseSize = b;
      }
    }
    const pad = Math.max(48, Math.ceil(maxBaseSize * 4 + 16));
    const minX = Math.max(0, Math.floor(_dragStartBBox.minX - pad));
    const minY = Math.max(0, Math.floor(_dragStartBBox.minY - pad));
    const maxX = Math.min(PAGE_WIDTH, Math.ceil(_dragStartBBox.maxX + pad));
    const maxY = Math.min(PAGE_HEIGHT, Math.ceil(_dragStartBBox.maxY + pad));
    const cropW = maxX - minX;
    const cropH = maxY - minY;

    const snapDpr = Math.min(2, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1);
    const sw = Math.ceil(cropW * snapDpr);
    const sh = Math.ceil(cropH * snapDpr);

    if (sw > 0 && sh > 0 && typeof document !== 'undefined') {
      const snap = document.createElement('canvas');
      snap.width = sw;
      snap.height = sh;
      const sctx = snap.getContext('2d');
      if (sctx) {
        const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
        sctx.save();
        sctx.setTransform(snapDpr, 0, 0, snapDpr, -minX * snapDpr, -minY * snapDpr);
        for (let i = 0; i < state.selectedStrokes.length; i++) {
          renderFullStroke(sctx, state.selectedStrokes[i], inkDark);
        }
        if (Array.isArray(state.selectedTextBoxes)) {
          for (let i = 0; i < state.selectedTextBoxes.length; i++) {
            const tb = state.selectedTextBoxes[i];
            if (tb) drawTextBoxOnCanvas(sctx, tb, inkDark);
          }
        }
        sctx.restore();
        _dragSnapshotCanvas = snap;
        _dragCropX = minX;
        _dragCropY = minY;
        _dragCropW = cropW;
        _dragCropH = cropH;
      }
    }

    _renderDragPreview(pageData, 0, 0);
  }

  function _renderDragPreview(pageData, dx, dy) {
    if (!pageData || !getPageSurfaceElement(pageData)) return;

    if (_dragSnapshotCanvas && _dragStartVisualBBox) {
      clearOverlay(pageData);
      const tx = beginViewportLivePageTransform(pageData);
      if (tx && tx.ctx) {
        try {
          markOverlayDirty(pageData);
          tx.ctx.drawImage(
            _dragSnapshotCanvas,
            _dragCropX + dx,
            _dragCropY + dy,
            _dragCropW,
            _dragCropH
          );
        } finally {
          endViewportLivePageTransform(tx);
        }
      }

      const v = _dragStartVisualBBox;
      drawSelectionBBoxOnOverlay(pageData, {
        minX: v.minX + dx,
        maxX: v.maxX + dx,
        minY: v.minY + dy,
        maxY: v.maxY + dy,
        width: v.width,
        height: v.height
      }, { dx, dy });
    } else {
      redrawSelectionOverlay(pageData);
    }
  }

  function _flushDragFrame() {
    _dragRaf = null;
    const pt = _dragPendingPoint;
    const page = _dragPage;
    if (!pt || !page || !state.isDraggingSelection) return;

    const { dx, dy, snap } = _resolveDragDeltaWithSnap(pt);
    const snapChanged = Boolean(snap) !== Boolean(_dragLastSnap) ||
      (snap && _dragLastSnap && (snap.x !== _dragLastSnap.x || snap.y !== _dragLastSnap.y || snap.type !== _dragLastSnap.type));
    if (dx === _dragAccX && dy === _dragAccY && !snapChanged) return;

    state.selectionMoved = dx !== 0 || dy !== 0 || state.selectionMoved;
    _dragLastSnap = snap;
    state.dragSnapPoint = snap;
    if (!_dragSnapshotCanvas) {
      const incX = dx - _dragAccX;
      const incY = dy - _dragAccY;
      for (let i = 0; i < state.selectedStrokes.length; i++) {
        translateStrokeInPlace(state.selectedStrokes[i], incX, incY);
      }
      if (Array.isArray(state.selectedTextBoxes)) {
        for (let i = 0; i < state.selectedTextBoxes.length; i++) {
          const tb = state.selectedTextBoxes[i];
          if (!tb) continue;
          tb.x += incX;
          tb.y += incY;
        }
      }
    }
    _dragAccX = dx;
    _dragAccY = dy;
    _renderDragPreview(page, dx, dy);
  }

  function begin(point, pageData, opts = null) {
    reset();
    state.isDraggingSelection = true;
    _dragStartPoint = { x: point.x, y: point.y };
    _dragStartBBox = getSelectionBoundingBox(false);
    _dragStartVisualBBox = getVisualBoundingBox(_dragStartBBox);
    _dragInitialDirtyRect = getSelectionDirtyRect(state.selectedStrokes, state.selectedTextBoxes);
    _dragBasePoint = opts?.basePoint ? { x: opts.basePoint.x, y: opts.basePoint.y } : null;
    _dragSnapTargets = Array.isArray(opts?.snapTargets) ? opts.snapTargets : null;
    _dragSnapAnchor = opts?.snapAnchor || null;
    _dragLastSnap = null;
    _dragAccX = 0;
    _dragAccY = 0;
    _dragPage = pageData;
    state.dragStartPoint = _dragStartPoint;
    state.dragSnapPoint = null;
    state.dragSnapAnchor = _dragSnapAnchor;
    state.isDrawing = true;
    state.selectionMoved = false;
    setSelectionMenuInteracting(true);
    setCanvasCursor(pageData, 'grabbing');
    if (state.cadEnabled && state.cadShowDimensions) beginCadPreview(pageData?.strokes, state.selectedStrokes);
    _buildDragSnapshot(pageData);
  }

  function move(pageData, rawPoint) {
    if (!_dragStartPoint || !_dragStartBBox) return;
    _dragPage = pageData;
    _dragPendingPoint = { x: rawPoint.x, y: rawPoint.y };
    if (_dragRaf === null) {
      _dragRaf = requestAnimationFrame(_flushDragFrame);
    }
  }

  function end(pageData, wasMoved, { skipMenuReveal = false } = {}) {
    const targetPage = pageData || _dragPage || state.pages[state.activePageIndex];
    const hadSnapshot = !!_dragSnapshotCanvas;
    const initialDirtyRect = _dragInitialDirtyRect;

    if (_dragRaf !== null) {
      cancelAnimationFrame(_dragRaf);
      _dragRaf = null;
    }

    let finalDx = _dragAccX;
    let finalDy = _dragAccY;
    if (_dragPendingPoint && _dragStartPoint && _dragStartBBox) {
      const clamped = _resolveDragDeltaWithSnap(_dragPendingPoint);
      finalDx = clamped.dx;
      finalDy = clamped.dy;
    }
    _dragPendingPoint = null;

    const commitDx = hadSnapshot ? finalDx : (finalDx - _dragAccX);
    const commitDy = hadSnapshot ? finalDy : (finalDy - _dragAccY);

    if (commitDx !== 0 || commitDy !== 0) {
      for (let i = 0; i < state.selectedStrokes.length; i++) {
        translateStrokeInPlace(state.selectedStrokes[i], commitDx, commitDy);
      }
      if (Array.isArray(state.selectedTextBoxes)) {
        for (let i = 0; i < state.selectedTextBoxes.length; i++) {
          const tb = state.selectedTextBoxes[i];
          if (!tb) continue;
          tb.x += commitDx;
          tb.y += commitDy;
        }
      }
      wasMoved = true;
    } else if (finalDx !== 0 || finalDy !== 0) {
      wasMoved = true;
    }

    state.isDraggingSelection = false;
    state.isDrawing = false;
    state.dragStartPoint = null;
    state.selectionMoved = false;

    reset();

    if (wasMoved && targetPage) {
      invalidateSpatialIndex(targetPage);
      const finalDirtyRect = getSelectionDirtyRect(state.selectedStrokes, state.selectedTextBoxes);
      if (initialDirtyRect) invalidatePageTiles(targetPage, initialDirtyRect);
      if (finalDirtyRect) invalidatePageTiles(targetPage, finalDirtyRect);
      if (!initialDirtyRect && !finalDirtyRect) invalidatePageTiles(targetPage, null);
      invalidatePageOverview(targetPage);
      if (getPageSurfaceElement(targetPage)) {
        viewportCompositor.renderNow({
          pageData: targetPage,
          allowSyncTransient: true,
          allowDuringDrawing: true
        });
      }
    }

    if (getPageSurfaceElement(targetPage)) {
      setCanvasCursor(targetPage, getDefaultCanvasCursorForTool(state.activeTool, {
        penEraserActive: !!state._penEraserActive,
        showPenCursor: state.settings?.showPenCursor !== false
      }));
      redrawSelectionOverlay(targetPage);
    }
    setSelectionMenuInteracting(false, { skipMenuReveal });

    if (wasMoved) {
      scheduleSave({ pageId: targetPage?.pageId });
      pushHistory();
    }
  }

  return { reset, begin, move, end };
}
