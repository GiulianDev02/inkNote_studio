/**
 * @module features/tools/lasso-overlay
 *
 * Geometria bounding box / maniglie della selezione lazo e rendering
 * dell'overlay selezione (percorso lazo, cornici, 4 angoli di scala,
 * maniglia di rotazione dedicata, vertici forme geometriche, badge e preview).
 */

import { state, viewport } from '../../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT, getStrokeBaseSize, isPaperDark, roundRect } from '../../render/canvas-helpers.js';
import { getSelectionBBoxFromItems } from '../../render/stroke-geometry.js';
import {
  clearOverlay,
  markOverlayDirty,
  beginViewportLivePageTransform,
  endViewportLivePageTransform
} from '../../render/canvas-overlay.js';
import { drawTextBoxOnCanvas } from '../../render/text-box-render.js';
import { renderFullStroke } from '../../render/stroke-renderer.js';
import { drawSelectedCadDimensions } from '../cad/cad-dimension-renderer.js';
import { pageCadScale, formatCadLength, pxToCadUnits } from '../cad/cad-scale.js';
import { angleBadge } from '../cad/cad-angle.js';
import { computeLineAngleRadians } from '../shapes/line-snap.js';
import {
  OSNAP_COLORS,
  drawSegmentSnapMarker,
  formatSnapBadgeSuffix
} from '../shapes/segment-snap.js';
import {
  CORNER_HANDLES,
  EDGE_HANDLES,
  MOVE_ANCHOR_HANDLES,
  isEllipseShapeGeo,
  detectEditableShapeGeometry,
  detectEditableEllipseGeometry,
  getShapeSelectionFrameBox,
  getSelectionControlsLayout,
  hitTestSelectionControlAtScale,
  isPointInSelectionDragArea,
  getBBoxCenter
} from './selection-shape-edit.js';

export function getSelectionBoundingBox(includePad = true) {
  const pad = includePad ? 12 / viewport.scale : 0;
  return getSelectionBBoxFromItems(state.selectedStrokes, state.selectedTextBoxes, pad);
}

export function getSelectionDirtyRect(strokes, textBoxes) {
  let maxBase = getStrokeBaseSize(4);
  if (Array.isArray(strokes)) {
    for (let i = 0; i < strokes.length; i++) {
      const s = strokes[i];
      if (s) {
        const b = getStrokeBaseSize(s);
        if (b > maxBase) maxBase = b;
      }
    }
  }
  const pad = Math.max(28, Math.ceil(maxBase * 4.5 + 16));
  const box = getSelectionBBoxFromItems(strokes, textBoxes, pad);
  if (!box) return null;
  return { minX: box.minX, maxX: box.maxX, minY: box.minY, maxY: box.maxY };
}

export function hasLassoSelectionItems() {
  return (state.selectedStrokes.length > 0) ||
    (Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0);
}

export function getActiveEditableShapeGeometry() {
  if (state.isResizingSelection &&
      state.resizeMode === 'vertex' &&
      state.vertexEditKind &&
      Array.isArray(state.vertexEditCurrentVertices)) {
    return {
      kind: state.vertexEditKind,
      closed: state.vertexEditKind !== 'line',
      vertices: state.vertexEditCurrentVertices
    };
  }
  return detectEditableShapeGeometry(state.selectedStrokes, state.selectedTextBoxes) ||
    detectEditableEllipseGeometry(state.selectedStrokes, state.selectedTextBoxes);
}

export function getVisualBoundingBoxFromReal(real, scale = 1) {
  if (!real) return null;
  const safeScale = Math.max(0.05, scale || 1);
  const minSize = 40 / safeScale;
  const cx = (real.minX + real.maxX) / 2;
  const cy = (real.minY + real.maxY) / 2;
  let { minX, maxX, minY, maxY } = real;
  if (real.width < minSize)  { minX = cx - minSize / 2; maxX = cx + minSize / 2; }
  if (real.height < minSize) { minY = cy - minSize / 2; maxY = cy + minSize / 2; }
  return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
}

export function getVisualBoundingBox(realBBox = null, shapeGeo = null) {
  const real = realBBox || getSelectionBoundingBox(false);
  if (!real) return null;
  const geo = shapeGeo !== undefined ? shapeGeo : getActiveEditableShapeGeometry();
  if (geo && geo.closed) {
    return getShapeSelectionFrameBox(real, viewport.scale, geo);
  }
  return getVisualBoundingBoxFromReal(real, viewport.scale);
}

export function getHandlePositions(bbox) {
  if (!bbox) return {};
  return {
    nw: { x: bbox.minX, y: bbox.minY },
    ne: { x: bbox.maxX, y: bbox.minY },
    sw: { x: bbox.minX, y: bbox.maxY },
    se: { x: bbox.maxX, y: bbox.maxY }
  };
}

export function getEdgeHandlePositions(bbox) {
  if (!bbox) return {};
  const cx = (bbox.minX + bbox.maxX) * 0.5;
  const cy = (bbox.minY + bbox.maxY) * 0.5;
  return {
    n: { x: cx, y: bbox.minY },
    s: { x: cx, y: bbox.maxY },
    w: { x: bbox.minX, y: cy },
    e: { x: bbox.maxX, y: cy }
  };
}

export function hitTestHandleAtScale(point, visualBBox, scale = 1, shapeGeo = null) {
  if (!point || (!visualBBox && !shapeGeo)) return null;
  const controls = getSelectionControlsLayout({
    frameBox: visualBBox,
    scale,
    shapeGeo
  });
  return hitTestSelectionControlAtScale(point, controls, scale);
}

export function hitTestHandle(point, visualBBox, shapeGeo = undefined) {
  const geo = shapeGeo !== undefined ? shapeGeo : getActiveEditableShapeGeometry();
  return hitTestHandleAtScale(point, visualBBox, viewport.scale, geo);
}

export function isPointInActiveSelectionBody(point, visualBBox = null, shapeGeo = undefined) {
  const geo = shapeGeo !== undefined ? shapeGeo : getActiveEditableShapeGeometry();
  const frameBox = visualBBox || getVisualBoundingBox(null, geo);
  return isPointInSelectionDragArea(point, {
    frameBox,
    visualBBox: frameBox,
    shapeGeo: geo,
    scale: viewport.scale
  });
}

function _drawCornerGrip(ctx, p, scale, accent, isActive) {
  const half = 4.2 / scale;
  const r = 1.8 / scale;
  ctx.save();
  ctx.fillStyle = isActive ? accent : '#ffffff';
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.6 / scale;
  roundRect(ctx, p.x - half, p.y - half, half * 2, half * 2, r);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function _drawEdgeGrip(ctx, p, name, scale, accent, isActive) {
  const horizontal = name === 'n' || name === 's';
  const halfW = (horizontal ? 6.2 : 2.3) / scale;
  const halfH = (horizontal ? 2.3 : 6.2) / scale;
  const r = 2.3 / scale;
  ctx.save();
  ctx.fillStyle = isActive ? accent : '#ffffff';
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.5 / scale;
  roundRect(ctx, p.x - halfW, p.y - halfH, halfW * 2, halfH * 2, r);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function _drawVertexGrip(ctx, p, scale, accent, isActive, snapColor = null) {
  const r = (isActive ? 6.2 : 5.4) / scale;
  const fillCol = snapColor || (isActive ? '#1d4ed8' : accent);
  ctx.save();
  ctx.fillStyle = fillCol;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2 / scale;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function _drawRotationGrip(ctx, anchor, pos, scale, accent, isActive) {
  const r = 9.5 / scale;
  ctx.save();
  if (anchor && pos) {
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.25 / scale;
    ctx.setLineDash([3 / scale, 2.5 / scale]);
    ctx.beginPath();
    ctx.moveTo(anchor.x, anchor.y);
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.fillStyle = isActive ? accent : (state.isDarkMode ? '#1e293b' : '#ffffff');
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.6 / scale;
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Curved arrow icon inside rotation knob
  const iconR = 4.6 / scale;
  const startA = -Math.PI * 0.72;
  const endA = Math.PI * 0.55;
  ctx.strokeStyle = isActive ? '#ffffff' : accent;
  ctx.fillStyle = isActive ? '#ffffff' : accent;
  ctx.lineWidth = 1.4 / scale;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, iconR, startA, endA);
  ctx.stroke();

  const ax = pos.x + Math.cos(endA) * iconR;
  const ay = pos.y + Math.sin(endA) * iconR;
  const tx = -Math.sin(endA);
  const ty = Math.cos(endA);
  const nx = Math.cos(endA);
  const ny = Math.sin(endA);
  const tipLen = 2.6 / scale;
  ctx.beginPath();
  ctx.moveTo(ax + tx * tipLen * 0.7, ay + ty * tipLen * 0.7);
  ctx.lineTo(ax - tx * tipLen * 0.6 + nx * tipLen * 0.9, ay - ty * tipLen * 0.6 + ny * tipLen * 0.9);
  ctx.lineTo(ax - tx * tipLen * 0.6 - nx * tipLen * 0.9, ay - ty * tipLen * 0.6 - ny * tipLen * 0.9);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function cadLength(px) {
  return formatCadLength(pxToCadUnits(px, pageCadScale(state), state.cadUnit), state.cadUnit);
}

function _getOsnapColor(type) {
  if (type === 'midpoint') return OSNAP_COLORS.midpoint;
  if (type === 'center') return OSNAP_COLORS.center;
  return OSNAP_COLORS.endpoint;
}

function _drawEllipseEdgeBars(ctx, edgeSegments, scale, accent, activeHandle) {
  if (!Array.isArray(edgeSegments) || edgeSegments.length === 0) return;
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = 0; i < edgeSegments.length; i++) {
    const seg = edgeSegments[i];
    const isActive = activeHandle === seg.name;
    const isHoriz = Math.abs(seg.x2 - seg.x1) >= Math.abs(seg.y2 - seg.y1);
    const len = isHoriz ? Math.abs(seg.x2 - seg.x1) : Math.abs(seg.y2 - seg.y1);
    if (len < 6 / scale) continue;
    const drawLen = isActive ? len : Math.min(len * 0.62, 16 / scale);
    const mx = (seg.x1 + seg.x2) * 0.5;
    const my = (seg.y1 + seg.y2) * 0.5;
    const x1 = isHoriz ? mx - drawLen * 0.5 : mx;
    const x2 = isHoriz ? mx + drawLen * 0.5 : mx;
    const y1 = isHoriz ? my : my - drawLen * 0.5;
    const y2 = isHoriz ? my : my + drawLen * 0.5;

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = (isActive ? 4.4 : 3.6) / scale;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    ctx.strokeStyle = isActive
      ? accent
      : (state.isDarkMode ? 'rgba(129, 140, 248, 0.85)' : 'rgba(37, 99, 235, 0.72)');
    ctx.lineWidth = (isActive ? 2.4 : 1.9) / scale;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawSelectionHandles(ctx, visualBBox, shapeGeo = null) {
  const scale = viewport.scale;
  const accent = state.isDarkMode ? '#818cf8' : '#2563eb';
  const controls = getSelectionControlsLayout({
    frameBox: visualBBox,
    scale,
    shapeGeo
  });
  if (!controls) return;

  ctx.save();
  if (Array.isArray(controls.edgeSegments) && controls.edgeSegments.length > 0) {
    const activeEdge = (state.isResizingSelection && state.resizeMode === 'edge')
      ? state.resizeHandle
      : null;
    _drawEllipseEdgeBars(ctx, controls.edgeSegments, scale, accent, activeEdge);
  } else if (controls.edges) {
    for (const name of EDGE_HANDLES) {
      const p = controls.edges[name];
      if (!p) continue;
      _drawEdgeGrip(ctx, p, name, scale, accent, state.isResizingSelection && state.resizeHandle === name);
    }
  }
  for (const name of CORNER_HANDLES) {
    const p = controls.corners[name];
    if (!p) continue;
    _drawCornerGrip(ctx, p, scale, accent, state.isResizingSelection && state.resizeHandle === name);
  }

  if (controls.rotate) {
    const isRotating = state.isResizingSelection && state.resizeMode === 'rotate';
    if (isRotating && state.resizePivot) {
      const center = state.resizePivot;
      ctx.save();
      ctx.strokeStyle = state.isDarkMode ? 'rgba(129, 140, 248, 0.55)' : 'rgba(37, 99, 235, 0.45)';
      ctx.lineWidth = 1.1 / scale;
      ctx.setLineDash([3 / scale, 3 / scale]);
      ctx.beginPath();
      ctx.moveTo(center.x, center.y);
      ctx.lineTo(controls.rotate.x, controls.rotate.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(center.x, center.y, 3.2 / scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    _drawRotationGrip(ctx, controls.rotateAnchor, controls.rotate, scale, accent, isRotating);
  }

  const activeVertexOsnap = (state.isResizingSelection && state.resizeMode === 'vertex')
    ? (state.vertexEditSnapPoint || null)
    : null;
  const activeDragOsnap = state.isDraggingSelection
    ? (state.dragSnapPoint || null)
    : null;
  const activeOsnap = activeVertexOsnap || activeDragOsnap;

  if (controls.moveAnchors) {
    for (const name of MOVE_ANCHOR_HANDLES) {
      const a = controls.moveAnchors[name];
      if (!a) continue;
      // Quando un'ancora è in snap sul target di un'altra forma, il marcatore attivo la sovrasta nitidamente
      if (state.isDraggingSelection && state.dragSnapAnchor === name && activeDragOsnap) continue;
      drawSegmentSnapMarker(ctx, a, scale);
    }
  }

  if (activeOsnap) {
    drawSegmentSnapMarker(ctx, activeOsnap, scale);
  }

  if (Array.isArray(controls.vertices) && controls.vertices.length > 0) {
    for (let i = 0; i < controls.vertices.length; i++) {
      const v = controls.vertices[i];
      const isActive = state.isResizingSelection && state.resizeMode === 'vertex' && state.vertexEditIndex === i;
      const snapColor = isActive
        ? (activeVertexOsnap
            ? _getOsnapColor(activeVertexOsnap.type)
            : (shapeGeo?.kind === 'line' && state.vertexEditSnapAxis != null ? '#10b981' : null))
        : null;
      _drawVertexGrip(ctx, v, scale, accent, isActive, snapColor);
    }
  }

  if (activeDragOsnap && visualBBox) {
    const dotColor = _getOsnapColor(activeDragOsnap.type);
    const label = `Aggancio${formatSnapBadgeSuffix(activeDragOsnap)}`;
    drawSelectionBadge(ctx, visualBBox, label, null, dotColor);
  } else if (state.isResizingSelection) {
    const realBBox = getSelectionBoundingBox(false);
    const badgeBox = visualBBox || realBBox;
    const showCad = state.cadEnabled && state.cadShowDimensions;
    const line = shapeGeo?.kind === 'line' && shapeGeo.vertices.length === 2;
    const length = line ? Math.hypot(shapeGeo.vertices[1].x - shapeGeo.vertices[0].x,
      shapeGeo.vertices[1].y - shapeGeo.vertices[0].y) : 0;
    if (state.resizeMode === 'rotate') {
      const formatted = angleBadge(state.resizeCurrentAngle, state.cadEnabled ? state.cadAngleUnit : 'deg', true);
      const label = showCad && line ? `${cadLength(length)} · ${formatted}` : formatted;
      if (badgeBox) drawSelectionBadge(ctx, badgeBox, label);
    } else if (state.resizeMode === 'vertex' && line) {
      const [a, b] = shapeGeo.vertices;
      const len = showCad ? cadLength(length) : `${Math.round(length)}px`;
      const angleRad = computeLineAngleRadians(a, b, state.lineAngleOrigin);
      const dotColor = activeVertexOsnap
        ? _getOsnapColor(activeVertexOsnap.type)
        : (state.vertexEditSnapAxis != null ? OSNAP_COLORS.endpoint : null);
      const label = `${len} · ${angleBadge(angleRad, state.cadEnabled ? state.cadAngleUnit : 'deg')}${formatSnapBadgeSuffix(activeVertexOsnap)}`;
      if (badgeBox) {
        drawSelectionBadge(ctx, badgeBox, label, null, dotColor);
      }
    } else if (realBBox && badgeBox) {
      const dotColor = activeVertexOsnap ? _getOsnapColor(activeVertexOsnap.type) : null;
      const size = showCad
        ? `${cadLength(realBBox.width)} × ${cadLength(realBBox.height)}`
        : `${Math.round(realBBox.width)} × ${Math.round(realBBox.height)} px`;
      const label = size + formatSnapBadgeSuffix(activeVertexOsnap);
      drawSelectionBadge(ctx, badgeBox, label, null, dotColor);
    }
  }
  ctx.restore();
}

export function drawSelectionBadge(ctx, bbox, label, fillOverride = null, accentDotColor = null) {
  if (!label || !bbox) return;
  const scale = viewport.scale;
  const midX = bbox.minX + bbox.width / 2;
  const by = Math.max(6 / scale, bbox.minY - 32 / scale);
  ctx.save();
  ctx.font = `600 ${12 / scale}px Inter, system-ui, sans-serif`;
  const textW = ctx.measureText(label).width;
  const padX = 9 / scale;
  const dotSpace = accentDotColor ? 11 / scale : 0;
  const badgeW = textW + padX * 2 + dotSpace;
  const badgeH = 22 / scale;
  const bx = midX - badgeW / 2;
  ctx.fillStyle = fillOverride || 'rgba(15, 23, 42, 0.9)';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1 / scale;
  roundRect(ctx, bx, by, badgeW, badgeH, 8 / scale);
  ctx.fill(); ctx.stroke();
  if (accentDotColor) {
    const dotSize = 5.5 / scale;
    ctx.fillStyle = accentDotColor;
    roundRect(ctx, bx + padX, by + (badgeH - dotSize) / 2, dotSize, dotSize, 1.5 / scale);
    ctx.fill();
  }
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(label, bx + padX + dotSpace, by + badgeH / 2 + 0.5 / scale);
  ctx.restore();
}

export function drawLassoIncrementalOnOverlay(pageData) {
  if (!pageData || state.activeTool !== 'lasso') return;
  const n = state.lassoPath.length;
  if (n < 2) return;

  if (state.lassoMode === 'rect') {
    const p0 = state.lassoPath[0];
    const p1 = state.lassoPath[n - 1];
    const minX = Math.min(p0.x, p1.x);
    const minY = Math.min(p0.y, p1.y);
    const w = Math.abs(p1.x - p0.x);
    const h = Math.abs(p1.y - p0.y);
    clearOverlay(pageData);
    const tx = beginViewportLivePageTransform(pageData);
    if (!tx || !tx.ctx) return;
    markOverlayDirty(pageData);
    const octx = tx.ctx;
    try {
      octx.fillStyle = state.isDarkMode ? 'rgba(129, 140, 248, 0.08)' : 'rgba(79, 70, 229, 0.06)';
      octx.strokeStyle = state.isDarkMode ? 'rgba(129, 140, 248, 0.9)' : 'rgba(79, 70, 229, 0.85)';
      octx.lineWidth = 1.35;
      octx.setLineDash([5, 4]);
      octx.fillRect(minX, minY, w, h);
      octx.strokeRect(minX, minY, w, h);
    } finally {
      endViewportLivePageTransform(tx);
    }
    return;
  }

  const p1 = state.lassoPath[n - 2];
  const p2 = state.lassoPath[n - 1];
  const tx = beginViewportLivePageTransform(pageData);
  if (!tx || !tx.ctx) return;
  markOverlayDirty(pageData);
  const octx = tx.ctx;
  try {
    octx.strokeStyle = state.isDarkMode ? 'rgba(129, 140, 248, 0.85)' : 'rgba(79, 70, 229, 0.78)';
    octx.lineWidth = 1.25;
    octx.lineCap = 'round';
    octx.setLineDash([4, 4]);
    octx.beginPath(); octx.moveTo(p1.x, p1.y); octx.lineTo(p2.x, p2.y); octx.stroke();
  } finally {
    endViewportLivePageTransform(tx);
  }
}

function _shiftShapeGeo(shapeGeo, dx, dy) {
  if (!shapeGeo || (!dx && !dy)) return shapeGeo;
  if (isEllipseShapeGeo(shapeGeo)) {
    return {
      ...shapeGeo,
      center: { x: shapeGeo.center.x + dx, y: shapeGeo.center.y + dy },
      cardinals: {
        n: { x: shapeGeo.cardinals.n.x + dx, y: shapeGeo.cardinals.n.y + dy },
        e: { x: shapeGeo.cardinals.e.x + dx, y: shapeGeo.cardinals.e.y + dy },
        s: { x: shapeGeo.cardinals.s.x + dx, y: shapeGeo.cardinals.s.y + dy },
        w: { x: shapeGeo.cardinals.w.x + dx, y: shapeGeo.cardinals.w.y + dy }
      },
      bbox: {
        ...shapeGeo.bbox,
        minX: shapeGeo.bbox.minX + dx,
        maxX: shapeGeo.bbox.maxX + dx,
        minY: shapeGeo.bbox.minY + dy,
        maxY: shapeGeo.bbox.maxY + dy
      }
    };
  }
  return {
    ...shapeGeo,
    vertices: Array.isArray(shapeGeo.vertices)
      ? shapeGeo.vertices.map(v => ({ x: v.x + dx, y: v.y + dy }))
      : []
  };
}

export function drawSelectionBBoxOnOverlay(pageData, overrideVisualBBox = null, dragOffset = null) {
  if (!pageData) return;
  let shapeGeo = getActiveEditableShapeGeometry();
  if (dragOffset && shapeGeo) {
    shapeGeo = _shiftShapeGeo(shapeGeo, dragOffset.dx || 0, dragOffset.dy || 0);
  }
  let visualBBox = overrideVisualBBox;
  if (!visualBBox) {
    const hasStrokes = state.selectedStrokes.length > 0;
    const hasText = Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0;
    if (!hasStrokes && !hasText) return;
    visualBBox = getVisualBoundingBox(null, shapeGeo);
  }
  if (!visualBBox && !shapeGeo) return;

  const tx = beginViewportLivePageTransform(pageData);
  if (!tx || !tx.ctx) return;
  markOverlayDirty(pageData);

  const octx = tx.ctx;
  const scale = viewport.scale;
  const strokeCol = state.isDarkMode ? 'rgba(129, 140, 248, 0.78)' : 'rgba(37, 99, 235, 0.65)';
  const fillCol = state.isDarkMode ? 'rgba(129, 140, 248, 0.045)' : 'rgba(37, 99, 235, 0.03)';

  try {
    if (shapeGeo && shapeGeo.kind === 'line' && shapeGeo.vertices.length === 2) {
      const [a, b] = shapeGeo.vertices;
      octx.strokeStyle = state.isDarkMode ? 'rgba(129, 140, 248, 0.35)' : 'rgba(37, 99, 235, 0.25)';
      octx.lineWidth = Math.max(6 / scale, 4);
      octx.lineCap = 'round';
      octx.beginPath();
      octx.moveTo(a.x, a.y);
      octx.lineTo(b.x, b.y);
      octx.stroke();
    } else if (visualBBox) {
      octx.fillStyle = isEllipseShapeGeo(shapeGeo) ? 'transparent' : fillCol;
      octx.strokeStyle = strokeCol;
      octx.lineWidth = 1 / scale;
      if (isEllipseShapeGeo(shapeGeo)) {
        octx.setLineDash([4 / scale, 3 / scale]);
        octx.strokeRect(visualBBox.minX, visualBBox.minY, visualBBox.width, visualBBox.height);
        octx.setLineDash([]);
      } else {
        roundRect(octx, visualBBox.minX, visualBBox.minY, visualBBox.width, visualBBox.height, 4 / scale);
        octx.fill();
        octx.stroke();
      }
    }

    const realBBox = visualBBox || {
      minX: Math.min(...shapeGeo.vertices.map(v => v.x)),
      maxX: Math.max(...shapeGeo.vertices.map(v => v.x)),
      minY: Math.min(...shapeGeo.vertices.map(v => v.y)),
      maxY: Math.max(...shapeGeo.vertices.map(v => v.y)),
      width: 0,
      height: 0
    };
    if (realBBox && realBBox.width === 0 && shapeGeo?.kind === 'line') {
      realBBox.width = realBBox.maxX - realBBox.minX;
      realBBox.height = realBBox.maxY - realBBox.minY;
    }

    if (state.cadEnabled && state.cadShowDimensions) {
      drawSelectedCadDimensions(octx, pageData.strokes, state.selectedStrokes, {
        inkDark: isPaperDark(state.isDarkMode, state.paperColor),
        denominator: pageCadScale(state, pageData),
        unit: state.cadUnit
      }, dragOffset);
    }
    drawSelectionHandles(octx, visualBBox || realBBox, shapeGeo);
  } finally {
    endViewportLivePageTransform(tx);
  }
}

export function redrawSelectionOverlay(pageData, opts = null) {
  clearOverlay(pageData);
  const hasStrokes = state.selectedStrokes.length > 0;
  const hasText = Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0;
  if (!hasStrokes && !hasText) return;

  const tx = beginViewportLivePageTransform(pageData);
  if (tx && tx.ctx) {
    markOverlayDirty(pageData);
    const octx = tx.ctx;
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    try {
      if (hasStrokes) {
        for (let i = 0; i < state.selectedStrokes.length; i++) {
          renderFullStroke(octx, state.selectedStrokes[i], inkDark);
        }
      }
      if (hasText) {
        for (let i = 0; i < state.selectedTextBoxes.length; i++) {
          const tb = state.selectedTextBoxes[i];
          if (tb) drawTextBoxOnCanvas(octx, tb, inkDark);
        }
      }
    } finally {
      endViewportLivePageTransform(tx);
    }
  }
  if (!opts || !opts.skipBBox) {
    drawSelectionBBoxOnOverlay(pageData);
  }
}

export { getBBoxCenter, PAGE_WIDTH, PAGE_HEIGHT };
