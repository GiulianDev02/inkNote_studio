/**
 * @module features/render/paper-background
 *
 * Cache offscreen e disegno dello sfondo carta, dei pattern
 * (blank, ruled, grid, dots) e dei margini interni con supporto
 * a tema scuro stile OneNote e colori custom.
 */

import { state } from '../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from './canvas-helpers.js';
import { buildPaperPatternPrimitives, resolvePaperColors } from './paper-pattern-spec.js';

export function drawPaperBackground(ctx, isDark, dirtyRect = null, opts = null) {
  drawPaperBackgroundVector(ctx, isDark, dirtyRect, opts);
}

/**
 * Disegna lo sfondo e il pattern direttamente in vettoriale (senza passare per
 * la bitmap cache 2x), opzionalmente ritagliato alla regione visibile `clipRect`
 * per mantenere righe, quadretti e punti nitidi anche a 300%–400% di zoom.
 */
export function drawPaperBackgroundVector(ctx, isDark, clipRect = null, opts = null) {
  const marginsFlag = state.showMargins !== false;
  const { bgFill, lineColor, dotColor, marginColor } = resolvePaperColors({
    isDark: !!isDark,
    paperColor: state.paperColor,
    patternColor: state.patternColor
  });

  const bleed = (clipRect && opts && Number.isFinite(opts.bleed) && opts.bleed > 0) ? opts.bleed : 0;
  const minX = clipRect ? Math.max(0, (clipRect.minX ?? clipRect.x ?? 0) - bleed) : 0;
  const minY = clipRect ? Math.max(0, (clipRect.minY ?? clipRect.y ?? 0) - bleed) : 0;
  const maxX = clipRect
    ? Math.min(PAGE_WIDTH, (clipRect.maxX ?? ((clipRect.x ?? 0) + (clipRect.w ?? PAGE_WIDTH))) + bleed)
    : PAGE_WIDTH;
  const maxY = clipRect
    ? Math.min(PAGE_HEIGHT, (clipRect.maxY ?? ((clipRect.y ?? 0) + (clipRect.h ?? PAGE_HEIGHT))) + bleed)
    : PAGE_HEIGHT;

  if (maxX <= minX || maxY <= minY) return;

  ctx.fillStyle = bgFill;
  ctx.fillRect(minX, minY, maxX - minX, maxY - minY);

  const spec = buildPaperPatternPrimitives(state.bgPattern, PAGE_WIDTH, PAGE_HEIGHT, {
    includePattern: true,
    showMargins: marginsFlag,
    spacing: state.patternSpacing || 'normal'
  });

  if (spec.lines.length > 0) {
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = spec.lineWidth || 1;
    ctx.beginPath();
    for (let i = 0; i < spec.lines.length; i++) {
      const ln = spec.lines[i];
      const lx0 = Math.min(ln.x1, ln.x2);
      const lx1 = Math.max(ln.x1, ln.x2);
      const ly0 = Math.min(ln.y1, ln.y2);
      const ly1 = Math.max(ln.y1, ln.y2);
      if (lx1 < minX - 2 || lx0 > maxX + 2 || ly1 < minY - 2 || ly0 > maxY + 2) continue;
      ctx.moveTo(ln.x1, ln.y1);
      ctx.lineTo(ln.x2, ln.y2);
    }
    ctx.stroke();
  }

  if (spec.accentLines && spec.accentLines.length > 0) {
    ctx.strokeStyle = state.bgPattern === 'cornell' ? marginColor : lineColor;
    ctx.lineWidth = spec.accentLineWidth || 1.3;
    ctx.beginPath();
    for (let i = 0; i < spec.accentLines.length; i++) {
      const ln = spec.accentLines[i];
      const lx0 = Math.min(ln.x1, ln.x2);
      const lx1 = Math.max(ln.x1, ln.x2);
      const ly0 = Math.min(ln.y1, ln.y2);
      const ly1 = Math.max(ln.y1, ln.y2);
      if (lx1 < minX - 2 || lx0 > maxX + 2 || ly1 < minY - 2 || ly0 > maxY + 2) continue;
      ctx.moveTo(ln.x1, ln.y1);
      ctx.lineTo(ln.x2, ln.y2);
    }
    ctx.stroke();
  }

  if (spec.dots.length > 0) {
    ctx.fillStyle = dotColor;
    ctx.beginPath();
    for (let i = 0; i < spec.dots.length; i++) {
      const dt = spec.dots[i];
      if (dt.x + dt.r < minX || dt.x - dt.r > maxX || dt.y + dt.r < minY || dt.y - dt.r > maxY) continue;
      ctx.moveTo(dt.x + dt.r, dt.y);
      ctx.arc(dt.x, dt.y, dt.r, 0, Math.PI * 2);
    }
    ctx.fill();
  }

  if (spec.marginLines.length > 0) {
    ctx.strokeStyle = marginColor;
    ctx.lineWidth = spec.marginLineWidth || 0.9;
    ctx.beginPath();
    for (let i = 0; i < spec.marginLines.length; i++) {
      const ln = spec.marginLines[i];
      const lx0 = Math.min(ln.x1, ln.x2);
      const lx1 = Math.max(ln.x1, ln.x2);
      const ly0 = Math.min(ln.y1, ln.y2);
      const ly1 = Math.max(ln.y1, ln.y2);
      if (lx1 < minX - 2 || lx0 > maxX + 2 || ly1 < minY - 2 || ly0 > maxY + 2) continue;
      ctx.moveTo(ln.x1, ln.y1);
      ctx.lineTo(ln.x2, ln.y2);
    }
    ctx.stroke();
  }
}
