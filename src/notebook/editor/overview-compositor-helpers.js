/**
 * @module notebook/editor/overview-compositor-helpers
 *
 * Logica pura (zero DOM / zero Worker) per la soglia di attivazione della
 * vista panoramica composita su singola surface durante zoom-out spinto.
 */

export const OVERVIEW_ZOOM_THRESHOLD = 0.72;

export function shouldUseOverviewCompositor({
  scale = 1,
  isDrawing = false,
  editingTextBoxId = null,
  hasSelection = false,
  pageCount = 0
} = {}) {
  if (!(pageCount > 0)) return false;
  if (isDrawing) return false;
  if (editingTextBoxId) return false;
  if (hasSelection) return false;
  return Number.isFinite(scale) && scale > 0 && scale < OVERVIEW_ZOOM_THRESHOLD;
}
