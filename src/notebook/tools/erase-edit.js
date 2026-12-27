import { noteWorkerTileEdit } from '../render/render-worker-client.js';
import { applyStrokeReplacements } from '../ink-engine/spatial-index.js';
import { getStrokeBaseSize } from '../render/canvas-helpers.js';
import { getRawStrokeBBox, mergeDirtyBBox } from '../render/stroke-geometry.js';
import { viewportCompositor } from '../editor/viewport-compositor.js';
import { markPageDirty } from '../../shared/persistence/session.js';

export function erasePadding(stroke) {
  const size = getStrokeBaseSize(stroke);
  return stroke.tool === 'highlighter'
    ? Math.max(28, size * 3 + 12)
    : Math.max(28, size * 4.5 + 16);
}

export function includeErasedStroke(rect, stroke) {
  const raw = getRawStrokeBBox(stroke);
  if (!raw) return rect;
  const pad = erasePadding(stroke);
  return mergeDirtyBBox(rect, raw.minX - pad, raw.maxX + pad, raw.minY - pad, raw.maxY + pad);
}

// Both tools keep the stroke array and spatial index alive. A single tile
// invalidation covers all replacements and removed text boxes. The caller owns the undo boundary.
export function applyEraseEdit(
  page,
  replacements,
  dirtyRect,
  timeline,
  { invalidateOverview = true, removedTextBoxIds = null, tip = null } = {}
) {
  const hasStrokes = replacements && replacements.size > 0;
  let removedTextCount = 0;
  if (removedTextBoxIds && Array.isArray(page?.textBoxes) && page.textBoxes.length > 0) {
    const idSet = removedTextBoxIds instanceof Set ? removedTextBoxIds : new Set(removedTextBoxIds);
    if (idSet.size > 0) {
      const nextBoxes = [];
      for (let i = 0; i < page.textBoxes.length; i++) {
        const tb = page.textBoxes[i];
        if (tb && idSet.has(tb.id)) {
          removedTextCount += 1;
          continue;
        }
        nextBoxes.push(tb);
      }
      if (removedTextCount > 0) {
        page.textBoxes = nextBoxes;
      }
    }
  }
  if (!hasStrokes && removedTextCount === 0) return null;
  if (hasStrokes) {
    applyStrokeReplacements(page, replacements);
  }
  noteWorkerTileEdit(page, dirtyRect, tip, true);
  if (page.pageId) markPageDirty(page.pageId);
  const started = timeline ? performance.now() : 0;
  const stats = timeline ? {
    transientInkDraws: 0, pencilDraws: 0, pencilRedrawMs: 0,
    inkMs: 0, highlighterMs: 0, redrawPixels: 0, pass: 'none'
  } : null;
  if (timeline) timeline.eraseRedraw = stats;
  try {
    viewportCompositor.invalidateAndRender(page, dirtyRect, {
      allowSyncTransient: true,
      allowDuringDrawing: true,
      invalidateOverview,
      scheduleWorkerRefetch: false,
      preserveWorkerEpoch: true
    });
  } finally {
    if (timeline) timeline.eraseRedraw = null;
  }
  return stats && { ...stats, started, ended: performance.now() };
}
