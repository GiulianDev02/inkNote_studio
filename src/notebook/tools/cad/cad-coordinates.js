import { getPageDimensions } from '../../render/canvas-helpers.js';
import { pageCadScale, pxPerCadUnit } from './cad-scale.js';

// Origine comune in alto a sinistra, X a destra, Y in basso (come gli archi
// del solver). Le coordinate, a differenza delle lunghezze, possono essere negative.
export function cadPageSpace(state, page) {
  const denominator = pageCadScale(state, page);
  const pxPerMm = pxPerCadUnit(denominator, 'mm');
  return {
    denominator,
    mmPerPagePx: 1 / pxPerMm,
    modelToPage: ({ x, y }) => ({ x: x * pxPerMm, y: y * pxPerMm }),
    pageToModel: ({ x, y }) => ({ x: x / pxPerMm, y: y / pxPerMm })
  };
}

// Istantanea del rettangolo INTERO della pagina in CSS px client, come in
// snapshotVisiblePageGeometry. Include già pan e zoom, mai il DPR del canvas.
// L'eventuale rotazione oraria è intorno al centro del rettangolo pre-rotazione;
// l'orientamento orizzontale di InkNote cambia invece le dimensioni logiche.
export function cadPageView(state, page, rect, rotationRad = 0) {
  if (!rect || ![rect.left, rect.top, rect.width, rect.height, rotationRad].every(Number.isFinite) ||
      rect.width <= 0 || rect.height <= 0) return null;

  const space = cadPageSpace(state, page);
  const { width, height } = getPageDimensions(state.pageOrientation);
  const { left, top } = rect;
  const sx = rect.width / width, sy = rect.height / height;
  const cx = left + rect.width / 2, cy = top + rect.height / 2;
  const cos = Math.cos(rotationRad), sin = Math.sin(rotationRad);

  function pageToScreen({ x, y }) {
    if (!rotationRad) return { x: left + x * sx, y: top + y * sy };
    const dx = (x - width / 2) * sx, dy = (y - height / 2) * sy;
    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
  }
  function screenToPage({ x, y }) {
    if (!rotationRad) return { x: (x - left) / sx, y: (y - top) / sy };
    const dx = x - cx, dy = y - cy;
    return { x: width / 2 + (dx * cos + dy * sin) / sx, y: height / 2 + (dy * cos - dx * sin) / sy };
  }
  return {
    ...space, pageToScreen, screenToPage,
    modelToScreen: p => pageToScreen(space.modelToPage(p)),
    screenToModel: p => space.pageToModel(screenToPage(p)),
    // Raggio conservativo per la ricerca preliminare in caso di arrotondamenti CSS.
    screenRadiusToPage: px => px / Math.min(sx, sy)
  };
}
