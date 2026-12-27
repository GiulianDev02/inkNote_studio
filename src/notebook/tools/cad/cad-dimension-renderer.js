/**
 * @module notebook/tools/cad/cad-dimension-renderer
 *
 * Rendering vettoriale overlay delle linee di quota architettoniche sopra le
 * linee dritte quando `state.cadEnabled && state.cadShowDimensions` sono attivi.
 * Disegnato nel compositor o sul livello del lazo per le linee selezionate, così da essere
 * istantaneamente attivabile/disattivabile, reattivo ai cambi di scala/unità e
 * trascinabile in tempo reale con lo strumento Lazo.
 */

import { PAGE_WIDTH, PAGE_HEIGHT } from '../../render/canvas-helpers.js';
import { bboxesOverlap } from '../../render/stroke-geometry.js';
import { formatCadLength, pxToCadUnits } from './cad-scale.js';
import { cachedDimensionLayouts, computeDimensionLineGeometry } from './cad-dimensioning.js';

const LABEL_FONT = '600 10.5px Inter, system-ui, -apple-system, sans-serif';

export function getCadLayouts(strokes) {
  return cachedDimensionLayouts(strokes, PAGE_WIDTH, PAGE_HEIGHT);
}

// La selezione è stabile per tutto il gesto. Il layout della pagina resta
// immutato anche se il compositor riceve una tile mentre cambiano i punti.
const previews = new WeakMap();

function selectedLayouts(layouts, selection) {
  const selected = new Set(selection);
  return layouts.filter(({ stroke }) => selected.has(stroke));
}

export function beginCadPreview(strokes, selection) {
  if (!strokes || !selection.length) return;
  const layouts = getCadLayouts(strokes);
  const items = selectedLayouts(layouts, selection);
  previews.set(selection, { strokes, layouts, items });
}

function transformedGeometry({ stroke, geom }) {
  return computeDimensionLineGeometry(stroke, {
    offset: geom.offset, referenceFlipped: geom.flipped, isManual: geom.isManual
  });
}

export function endCadPreview(selection, commitManualOffset = null) {
  const preview = previews.get(selection);
  previews.delete(selection);
  if (!preview || !commitManualOffset) return;
  for (const item of preview.items) {
    if (!item.geom.isManual) continue;
    const final = transformedGeometry(item);
    if (final && final.offset !== item.geom.offset) commitManualOffset(item.stroke, final.offset);
  }
}

export function drawSelectedCadDimensions(ctx, strokes, selection, opts, dragOffset) {
  if (!strokes || !selection.length) return;
  const preview = previews.get(selection);
  const live = preview?.strokes === strokes;
  const items = live ? preview.items : selectedLayouts(getCadLayouts(strokes), selection);
  // Con lo snapshot basta traslare le quote di partenza, anche quando
  // sono esterne al ritaglio. Negli altri casi si usano i punti correnti.
  if (items.length) drawCadLayouts(ctx, items, opts, live && !dragOffset, dragOffset);
}

let _hoveredStroke = null;
let _draggingStroke = null;

/**
 * Aggiorna lo stato visivo di hover/drag della quota attiva (evidenziazione leggera).
 * @param {{ hoveredStroke?: object|null, draggingStroke?: object|null }} [next]
 * @returns {boolean} true se lo stato visivo è cambiato
 */
export function setActiveCadDimensionVisualState(next = {}) {
  const prevHover = _hoveredStroke;
  const prevDrag = _draggingStroke;
  if ('hoveredStroke' in next) _hoveredStroke = next.hoveredStroke || null;
  if ('draggingStroke' in next) _draggingStroke = next.draggingStroke || null;
  return prevHover !== _hoveredStroke || prevDrag !== _draggingStroke;
}

/**
 * Disegna le linee di quota per tutte le linee dritte visibili di una pagina,
 * posizionandole automaticamente verso l'esterno ed evitando sovrapposizioni.
 * Si aspetta `ctx` già trasformato in coordinate logiche A4 della pagina.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {{ strokes?: Array }} pageData
 * @param {{
 *   inkDark?: boolean,
 *   clipRect?: { minX:number, maxX:number, minY:number, maxY:number } | null,
 *   denominator?: number,
 *   unit?: 'mm'|'cm'|'m',
 *   selectedSet?: Set<object> | null,
 *   movingSelection?: object[] | null
 * }} [opts]
 */
export function drawCadDimensionsForPage(ctx, pageData, opts = {}) {
  const strokes = pageData?.strokes;
  if (!ctx || !Array.isArray(strokes) || strokes.length === 0) return;

  const preview = previews.get(opts.movingSelection);
  const layouts = preview?.strokes === strokes ? preview.layouts : getCadLayouts(strokes);
  drawCadLayouts(ctx, layouts, opts);
}

function drawCadLayouts(ctx, layouts, opts, transform = false, dragOffset = null) {
  const {
    inkDark = false,
    clipRect = null,
    denominator = 100,
    unit = 'm',
    selectedSet = null
  } = opts;

  ctx.save();
  if (dragOffset) ctx.translate(dragOffset.dx, dragOffset.dy);
  ctx.font = LABEL_FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (let i = 0; i < layouts.length; i++) {
    const { stroke } = layouts[i];
    const geom = transform ? transformedGeometry(layouts[i]) : layouts[i].geom;
    if (!geom || selectedSet?.has(stroke)) continue;
    if (clipRect && !bboxesOverlap(geom.bbox, clipRect, 48)) continue;

    const isDragging = stroke === _draggingStroke;
    const isHovered = !isDragging && stroke === _hoveredStroke;
    const active = isDragging || isHovered;

    const lineColor = active
      ? (inkDark ? '#7dd3fc' : '#0369a1')
      : (inkDark ? 'rgba(125, 211, 252, 0.72)' : 'rgba(2, 132, 199, 0.72)');
    const extColor = active
      ? (inkDark ? 'rgba(125, 211, 252, 0.72)' : 'rgba(2, 132, 199, 0.68)')
      : (inkDark ? 'rgba(125, 211, 252, 0.42)' : 'rgba(2, 132, 199, 0.42)');
    const tickColor = active
      ? (inkDark ? '#e0f2fe' : '#0c4a6e')
      : (inkDark ? 'rgba(186, 230, 253, 0.9)' : 'rgba(3, 105, 161, 0.9)');
    const textColor = inkDark ? '#e0f2fe' : '#0c4a6e';
    const pillFill = isDragging
      ? (inkDark ? 'rgba(12, 74, 110, 0.95)' : 'rgba(224, 242, 254, 0.96)')
      : (inkDark ? 'rgba(15, 23, 42, 0.88)' : 'rgba(255, 255, 255, 0.92)');

    const label = formatCadLength(pxToCadUnits(geom.lengthPx, denominator, unit), unit);

    // 1) Linee di richiamo perpendicolari
    ctx.beginPath();
    ctx.strokeStyle = extColor;
    ctx.lineWidth = active ? 1.05 : 0.8;
    ctx.moveTo(geom.extAStart.x, geom.extAStart.y);
    ctx.lineTo(geom.extAEnd.x, geom.extAEnd.y);
    ctx.moveTo(geom.extBStart.x, geom.extBStart.y);
    ctx.lineTo(geom.extBEnd.x, geom.extBEnd.y);
    ctx.stroke();

    // 2) Linea di quota parallela
    ctx.beginPath();
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = isDragging ? 1.45 : (isHovered ? 1.25 : 0.95);
    ctx.moveTo(geom.dimStart.x, geom.dimStart.y);
    ctx.lineTo(geom.dimEnd.x, geom.dimEnd.y);
    ctx.stroke();

    // 3) Tacche oblique a 45°
    ctx.beginPath();
    ctx.strokeStyle = tickColor;
    ctx.lineWidth = active ? 1.65 : 1.35;
    ctx.moveTo(geom.tickA1.x, geom.tickA1.y);
    ctx.lineTo(geom.tickA2.x, geom.tickA2.y);
    ctx.moveTo(geom.tickB1.x, geom.tickB1.y);
    ctx.lineTo(geom.tickB2.x, geom.tickB2.y);
    ctx.stroke();

    // 4) Etichetta centrata e sempre diritta lungo la linea
    const textW = ctx.measureText(label).width;
    const pillW = textW + 8;
    const pillH = 14;

    ctx.save();
    ctx.translate(geom.labelX, geom.labelY);
    ctx.rotate(geom.angleRad);
    ctx.fillStyle = pillFill;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(-pillW / 2, -pillH / 2, pillW, pillH, 3.5);
    } else {
      ctx.rect(-pillW / 2, -pillH / 2, pillW, pillH);
    }
    ctx.fill();
    if (active) {
      ctx.strokeStyle = inkDark ? 'rgba(125, 211, 252, 0.85)' : 'rgba(2, 132, 199, 0.78)';
      ctx.lineWidth = 0.95;
      ctx.stroke();
    }
    ctx.fillStyle = textColor;
    ctx.fillText(label, 0, 0.5);
    ctx.restore();
  }

  ctx.restore();
}
