/**
 * @module features/history/history-helpers
 *
 * Funzioni pure di hashing per la deduplicazione degli snapshot Undo/Redo.
 */

import { pointStride } from '../../shared/persistence/point-format.js';

export function hashString(h, str) {
  let out = h | 0;
  const s = typeof str === 'string' ? str : String(str ?? '');
  for (let j = 0; j < s.length; j++) {
    out = ((out * 31) + s.charCodeAt(j)) | 0;
  }
  return out | 0;
}

export function computeStrokeHash(s) {
  if (!s) return 0;
  const source = s._deferredPoints;
  const stride = source ? pointStride(source) : 0;
  const pts = !source && Array.isArray(s.points) ? s.points : [];
  const count = source ? source.count : pts.length;
  let h = hashString(0, s.tool || 'pen');
  h = ((h * 31) + (count | 0)) | 0;
  h = ((h * 31) + (s.size | 0)) | 0;
  h = ((h * 31) + (((s.opacity != null ? s.opacity : 1.0) * 1000) | 0)) | 0;
  h = hashString(h, s.style || 'solid');
  h = hashString(h, s.color || '#000000');
  if (s.cadGeometry != null) h = ((h * 31) + (s.cadGeometry ? 1 : 2)) | 0;
  if (Number.isFinite(s.cadDimOffset) && s.cadDimOffset !== 0) {
    h = ((h * 31) + Math.round(s.cadDimOffset * 10)) | 0;
  }

  for (let k = 0; k < count; k++) {
    if (source) {
      const o = k * stride;
      h = ((h * 31) + Math.round(source.packed[o] * 100)) | 0;
      h = ((h * 31) + Math.round(source.packed[o+1] * 100)) | 0;
      h = ((h * 31) + Math.round(source.packed[o+2] * 1000)) | 0;
      continue;
    }
    const pt = pts[k];
    if (!pt) continue;
    h = ((h * 31) + Math.round((pt.x || 0) * 100)) | 0;
    h = ((h * 31) + Math.round((pt.y || 0) * 100)) | 0;
    h = ((h * 31) + Math.round(((pt.pressure != null ? pt.pressure : 0.5)) * 1000)) | 0;
  }
  return h | 0;
}

// Ogni comando pubblica un nuovo documento. Le istantanee successive
// condividono il riferimento senza ricodificare la geometria a ogni tratto.
const cadHashes = new WeakMap();
export function computeHistoryStateHash(page, appearance = {}, getStrokeHash = computeStrokeHash) {
  const bgPattern = appearance?.bgPattern || '';
  const paperColor = appearance?.paperColor || '';
  const patternColor = appearance?.patternColor || '';
  const showMargins = appearance?.showMargins !== false ? 1 : 0;
  const patternSpacing = appearance?.patternSpacing || 'normal';
  const pageOrientation = (appearance?.pageOrientation || 'portrait') + (appearance?.cadScale ?? '');

  if (!page) {
    let h = hashString(-1, bgPattern);
    h = hashString(h, paperColor);
    h = hashString(h, patternColor);
    h = hashString(h, patternSpacing);
    h = hashString(h, pageOrientation);
    h = ((h * 31) + showMargins) | 0;
    return h | 0;
  }

  const strokes = Array.isArray(page.strokes) ? page.strokes : [];
  let h = strokes.length | 0;
  if (page.inkCad) {
    if (!cadHashes.has(page.inkCad)) cadHashes.set(page.inkCad, hashString(1, JSON.stringify(page.inkCad)));
    h = ((h * 31) + cadHashes.get(page.inkCad)) | 0;
  }
  const hashFn = typeof getStrokeHash === 'function' ? getStrokeHash : computeStrokeHash;

  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (!s) continue;
    h = ((h * 31) + hashFn(s)) | 0;
  }

  const textBoxes = Array.isArray(page.textBoxes) ? page.textBoxes : [];
  h = ((h * 31) + (textBoxes.length | 0)) | 0;
  for (let i = 0; i < textBoxes.length; i++) {
    const tb = textBoxes[i];
    if (!tb) continue;
    h = hashString(h, tb.id || '');
    h = hashString(h, tb.text || '');
    h = ((h * 31) + Math.round((tb.x || 0) * 10)) | 0;
    h = ((h * 31) + Math.round((tb.y || 0) * 10)) | 0;
    h = ((h * 31) + Math.round((tb.width || 0) * 10)) | 0;
    h = ((h * 31) + Math.round((tb.height || 0) * 10)) | 0;
    h = ((h * 31) + Math.round(tb.fontSize || 18)) | 0;
    h = ((h * 31) + Math.round((tb.angle || 0) * 10000)) | 0;
    h = ((h * 31) + (tb.bold ? 1 : 0) + (tb.italic ? 2 : 0) + (tb.underline ? 4 : 0) + (tb.strikethrough ? 8 : 0)) | 0;
    h = ((h * 31) + Math.round((tb.lineHeight || 1.35) * 100)) | 0;
    h = hashString(h, tb.highlightColor || '');
    h = hashString(h, tb.fontFamily || 'sans');
    h = hashString(h, tb.align || 'left');
    h = hashString(h, tb.color || '#000000');
  }

  h = hashString(h, bgPattern);
  h = hashString(h, paperColor);
  h = hashString(h, patternColor);
  h = hashString(h, patternSpacing);
  h = hashString(h, pageOrientation);
  h = ((h * 31) + showMargins) | 0;
  return h | 0;
}

/**
 * Determina se il ripristino di una pagina da snapshot (Undo/Redo)
 * deve pulire la selezione lazo o un tracciato lazo attivo sulla pagina.
 */
export function shouldClearSelectionOnRestore({
  hasSelection = false,
  hasLassoPath = false,
  selectionPageId = null,
  targetPageId = null,
  targetPageIndex = -1,
  activePageIndex = -1
} = {}) {
  if (!hasSelection && !hasLassoPath) return false;
  if (selectionPageId && targetPageId) {
    return selectionPageId === targetPageId;
  }
  return targetPageIndex === activePageIndex;
}

