/**
 * @module notebook/editor/pdf-text-layout
 *
 * Calcolo puro del posizionamento e della rotazione delle righe di una casella di testo
 * dallo spazio canvas (Y-down, angolo orario in radianti) allo spazio PDF (Y-up, gradi antiorari).
 */

import { normalizeTextBoxAngle } from '../render/stroke-geometry.js';
import {
  TEXT_PAD_X,
  TEXT_PAD_Y,
  normalizeTextLineHeight
} from '../render/text-box-render.js';

export function computePdfTextBoxPlacements(tb, {
  lines = [],
  sx = 1,
  sy = 1,
  pdfHeight = 841.89,
  measureLineWidth
} = {}) {
  const width = Math.max(tb?.isSymbol ? 24 : 80, tb?.width || 240);
  const fontSize = Math.max(10, Math.min(72, tb?.fontSize || 18));
  const pdfFontSize = fontSize * sy;
  const lineHeight = fontSize * normalizeTextLineHeight(tb?.lineHeight);
  const height = Math.max(
    tb?.height || 0,
    Math.ceil(Math.max(lineHeight + TEXT_PAD_Y * 2, lines.length * lineHeight + TEXT_PAD_Y * 2))
  );
  const topOffset = (lineHeight - fontSize) * 0.5;
  const align = tb?.align === 'center' || tb?.align === 'right' ? tb.align : 'left';
  const angle = normalizeTextBoxAngle(tb?.angle);
  const rotateDeg = angle === 0 ? 0 : -(angle * 180) / Math.PI;
  const cx = (tb?.x || 0) + width * 0.5;
  const cy = (tb?.y || 0) + height * 0.5;
  const cos = angle === 0 ? 1 : Math.cos(angle);
  const sin = angle === 0 ? 0 : Math.sin(angle);

  const rotatePt = (lx, ly) => {
    if (angle === 0) return { x: lx, y: ly };
    const ox = lx - cx;
    const oy = ly - cy;
    return {
      x: cx + ox * cos - oy * sin,
      y: cy + ox * sin + oy * cos
    };
  };

  const items = [];
  for (let l = 0; l < lines.length; l++) {
    const line = lines[l];
    if (!line) continue;

    const pdfLineW = typeof measureLineWidth === 'function'
      ? measureLineWidth(line, pdfFontSize)
      : 0;
    const canvasLineW = sx > 0 ? (pdfLineW / sx) : pdfLineW;

    let canvasX = (tb?.x || 0) + TEXT_PAD_X;
    if (align === 'center') {
      canvasX = (tb?.x || 0) + width * 0.5 - canvasLineW * 0.5;
    } else if (align === 'right') {
      canvasX = (tb?.x || 0) + width - TEXT_PAD_X - canvasLineW;
    }

    const canvasTopY = (tb?.y || 0) + TEXT_PAD_Y + topOffset + l * lineHeight;
    const canvasBaselineY = canvasTopY + fontSize * 0.82;
    const worldBase = rotatePt(canvasX, canvasBaselineY);
    const hlOrigin = rotatePt(canvasX - 2, canvasTopY + fontSize * 1.07);
    const ulStart = rotatePt(canvasX, canvasTopY + fontSize * 0.96);
    const ulEnd = rotatePt(canvasX + canvasLineW, canvasTopY + fontSize * 0.96);
    const stStart = rotatePt(canvasX, canvasTopY + fontSize * 0.50);
    const stEnd = rotatePt(canvasX + canvasLineW, canvasTopY + fontSize * 0.50);

    items.push({
      line,
      x: worldBase.x * sx,
      y: pdfHeight - worldBase.y * sy,
      size: pdfFontSize,
      rotateDeg,
      highlight: {
        x: hlOrigin.x * sx,
        y: pdfHeight - hlOrigin.y * sy,
        width: (canvasLineW + 4) * sx,
        height: fontSize * 1.08 * sy
      },
      underline: {
        start: { x: ulStart.x * sx, y: pdfHeight - ulStart.y * sy },
        end: { x: ulEnd.x * sx, y: pdfHeight - ulEnd.y * sy }
      },
      strikethrough: {
        start: { x: stStart.x * sx, y: pdfHeight - stStart.y * sy },
        end: { x: stEnd.x * sx, y: pdfHeight - stEnd.y * sy }
      }
    });
  }

  return items;
}
