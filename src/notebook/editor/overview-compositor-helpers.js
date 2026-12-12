/**
 * @module notebook/editor/overview-compositor-helpers
 *
 * Logica pura (zero DOM / zero Worker) per la soglia di attivazione della
 * vista panoramica composita su singola surface durante zoom-out spinto.
 */

export const OVERVIEW_ZOOM_THRESHOLD = 0.72;
export const OVERVIEW_ZOOM_EXIT_THRESHOLD = 0.76;

export function shouldUseOverviewCompositor({
  scale = 1,
  isDrawing = false,
  editingTextBoxId = null,
  hasSelection = false,
  pageCount = 0,
  wasActive = false
} = {}) {
  if (!(pageCount > 0)) return false;
  if (isDrawing) return false;
  if (editingTextBoxId) return false;
  if (hasSelection) return false;
  if (!Number.isFinite(scale) || !(scale > 0)) return false;
  const threshold = wasActive ? OVERVIEW_ZOOM_EXIT_THRESHOLD : OVERVIEW_ZOOM_THRESHOLD;
  return scale < threshold;
}

export function shouldScheduleOverviewWorkerJob(trackerMap, page, { pageRev, inkDark, jobGen }) {
  if (!trackerMap || !page) return false;
  const prev = trackerMap.get(page);
  if (prev && prev.pageRev === pageRev && prev.inkDark === !!inkDark && prev.jobGen === jobGen) {
    return false;
  }
  trackerMap.set(page, { pageRev, inkDark: !!inkDark, jobGen });
  return true;
}

