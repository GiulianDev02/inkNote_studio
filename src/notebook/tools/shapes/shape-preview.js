/**
 * @module features/tools/shape-preview
 *
 * Anteprima interattiva su overlay per forme hold-to-snap (linee con maniglie
 * e badge lunghezza/angolo, oppure forme geometriche con dimensioni W×H).
 */

import { state } from '../../../shared/core/state.js';
import {
  getEffectiveColor, isPaperDark, roundRect, getStrokeBaseSize
} from '../../render/canvas-helpers.js';
import { fastHypot } from '../../../shared/core/helpers.js';
import { angleBadge } from '../cad/cad-angle.js';
import { computeLineAngleRadians } from './line-snap.js';
import { pageCadScale, formatCadLength, pxToCadUnits } from '../cad/cad-scale.js';
import {
  OSNAP_COLORS,
  drawSegmentSnapMarker,
  formatSnapBadgeSuffix
} from './segment-snap.js';
import { renderFullStroke, computeStrokeWidth, _buildLineDash } from '../../render/stroke-renderer.js';
import {
  clearOverlay,
  markOverlayDirty,
  beginViewportLivePageTransform,
  endViewportLivePageTransform,
  registerLiveSurfaceRedrawCallback,
  getLastLiveScaleHint
} from '../../render/canvas-overlay.js';

export function computePendingLineHandleMetrics(scale = 1) {
  const safeScale = Number.isFinite(scale) && scale > 0
    ? Math.max(0.5, Math.min(8, scale))
    : 1;
  return {
    radius: 4.0 / safeScale,
    strokeWidth: 1.5 / safeScale,
    haloWidth: 2.6 / safeScale,
    scale: safeScale
  };
}

export function drawPendingShape(ctx, forceTargetDark, options = null) {
  const ps = state.pendingShape;
  if (!ps) return;

  if (Array.isArray(ps.points) && ps.points.length >= 2) {
    renderFullStroke(ctx, {
      tool: ps.tool,
      color: ps.color,
      size: ps.size,
      ...(Number.isFinite(ps.widthScale) && ps.widthScale > 0 && ps.widthScale !== 1
        ? { widthScale: ps.widthScale }
        : {}),
      opacity: ps.opacity != null ? ps.opacity : 1.0,
      style: ps.style || 'solid',
      smoothing: 0,
      isShape: true,
      inkParams: ps.inkParams,
      points: ps.points
    }, forceTargetDark);

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < ps.points.length; i++) {
      const p = ps.points[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const w = Math.round(maxX - minX);
    const h = Math.round(maxY - minY);
    const midX = (minX + maxX) / 2;
    const label = `${(ps.label || 'Forma').replace(/^Forma:\s*/, '')} · ${w}×${h}px`;

    ctx.save();
    ctx.font = '600 12px Inter, sans-serif';
    const textW = ctx.measureText(label).width;
    const badgeW = textW + 16;
    const badgeH = 22;
    const bx = midX - badgeW / 2;
    const by = Math.max(8, minY - 30);
    ctx.fillStyle = 'rgba(79, 70, 229, 0.94)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 1.5;
    roundRect(ctx, bx, by, badgeW, badgeH, 11);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, midX, by + badgeH / 2 + 0.5);
    ctx.restore();
    return;
  }

  const startPt = ps.start, endPt = ps.end;
  if (!startPt || !endPt) return;
  const effectiveColor = getEffectiveColor(ps.color, forceTargetDark);

  const userOpacity = ps.opacity != null ? ps.opacity : 1.0;
  const pencilFactor = ps.tool === 'pencil' ? 0.65 : 1.0;
  const lineOpacity = userOpacity * pencilFactor;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalCompositeOperation = 'source-over';
  ctx.strokeStyle = effectiveColor;
  const previewBaseSize = getStrokeBaseSize(ps);
  ctx.lineWidth = computeStrokeWidth(ps.tool, ps.size, 0.5, 0, 0, 1.0, previewBaseSize, ps.inkParams);
  ctx.globalAlpha = lineOpacity;

  const pendingDash = _buildLineDash(ps.style || 'solid', previewBaseSize);
  if (pendingDash) {
    ctx.setLineDash(pendingDash);
    ctx.lineDashOffset = 0;
  }

  ctx.beginPath();
  ctx.moveTo(startPt.x, startPt.y);
  ctx.lineTo(endPt.x, endPt.y);
  ctx.stroke();
  ctx.globalAlpha = 1;

  ctx.setLineDash([]);
  ctx.lineDashOffset = 0;
  const viewScale = (options && Number.isFinite(options.scale) && options.scale > 0)
    ? options.scale
    : getLastLiveScaleHint();
  const handleMetrics = computePendingLineHandleMetrics(viewScale);
  const startSnap = ps._snapStartPoint || null;
  const endSnap = ps._snapPoint || null;
  const activeOsnap = ps.activeHandle === 'start'
    ? (startSnap || endSnap)
    : (endSnap || startSnap);
  const isAxisSnapped = ps._snapAxis != null;

  if (startSnap) drawSegmentSnapMarker(ctx, startSnap, viewScale);
  if (endSnap) drawSegmentSnapMarker(ctx, endSnap, viewScale);

  const handleEntries = [
    { pt: startPt, snap: startSnap },
    { pt: endPt, snap: endSnap }
  ];
  handleEntries.forEach(({ pt, snap }) => {
    const hColor = snap
      ? (snap.type === 'midpoint' ? OSNAP_COLORS.midpoint : OSNAP_COLORS.endpoint)
      : (isAxisSnapped ? '#10b981' : '#4f46e5');
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, handleMetrics.radius, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = handleMetrics.haloWidth;
    ctx.stroke();

    ctx.strokeStyle = hColor;
    ctx.lineWidth = handleMetrics.strokeWidth;
    ctx.stroke();
  });

  const midX = (startPt.x + endPt.x) / 2;
  const midY = (startPt.y + endPt.y) / 2;
  const len = fastHypot(endPt.x - startPt.x, endPt.y - startPt.y);
  const angleRad = computeLineAngleRadians(startPt, endPt, state.lineAngleOrigin);
  const lengthLabel = state.cadEnabled
    ? formatCadLength(pxToCadUnits(len, pageCadScale(state), state.cadUnit), state.cadUnit)
    : `${Math.round(len)}px`;
  const label = `${lengthLabel} · ${angleBadge(angleRad, state.cadEnabled ? state.cadAngleUnit : 'deg')}${formatSnapBadgeSuffix(activeOsnap)}`;
  ctx.font = '600 12px Inter, system-ui, sans-serif';
  const textW = ctx.measureText(label).width;
  const hasIndicator = Boolean(activeOsnap || isAxisSnapped);
  const indicatorGap = hasIndicator ? 12 : 0;
  const padX = 9, badgeW = textW + padX * 2 + indicatorGap, badgeH = 23;
  const bx = midX - badgeW / 2, by = midY - 36;

  const indicatorColor = activeOsnap
    ? (activeOsnap.type === 'midpoint' ? '#f59e0b' : '#10b981')
    : (isAxisSnapped ? '#10b981' : '#818cf8');

  ctx.save();
  ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1;
  roundRect(ctx, bx, by, badgeW, badgeH, 8);
  ctx.fill(); ctx.stroke();

  if (hasIndicator) {
    ctx.fillStyle = indicatorColor;
    const dotSize = 6;
    roundRect(ctx, bx + padX, by + (badgeH - dotSize) / 2, dotSize, dotSize, 1.5);
    ctx.fill();
  }

  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(label, bx + padX + indicatorGap, by + badgeH / 2 + 0.5);
  ctx.restore();

  ctx.restore();
}

export function syncShapePreviewLiveCallback() {
  registerLiveSurfaceRedrawCallback(
    'shape-preview',
    state.pendingShape
      ? () => {
          const ps = state.pendingShape;
          if (!ps) return;
          let curr = ps.pageId ? state.pages.find(p => p.pageId === ps.pageId) : null;
          if (!curr) {
            const idx = typeof ps.pageIndex === 'number' ? ps.pageIndex : state.activePageIndex;
            curr = state.pages[idx] || null;
          }
          if (!curr) return;
          clearOverlay(curr);
          renderPendingShapeOnOverlay(curr);
        }
      : null
  );
}

export function renderPendingShapeOnOverlay(pageData) {
  if (!pageData || !state.pendingShape) return;
  const tx = beginViewportLivePageTransform(pageData);
  if (!tx || !tx.ctx) return;
  markOverlayDirty(pageData);
  try {
    drawPendingShape(tx.ctx, isPaperDark(state.isDarkMode, state.paperColor), {
      scale: tx.sx
    });
  } finally {
    endViewportLivePageTransform(tx);
  }
  syncShapePreviewLiveCallback();
}
