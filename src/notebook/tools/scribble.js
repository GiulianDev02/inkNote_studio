// ============================================================
// SCRIBBLE-TO-ERASE
// ============================================================

import { findStrokesIntersectingScribble } from './scribble-hit-test.js';
import { findTextBoxesIntersectingScribble, includeErasedTextBox } from './text-erase-hit.js';
import { getTextBoxDimensions, normalizeTextBoxAngle } from '../render/stroke-geometry.js';
import { state, viewport } from '../../shared/core/state.js';
import { viewportCompositor } from '../editor/viewport-compositor.js';
import {
  clearOverlay,
  markOverlayDirty,
  beginViewportLivePageTransform,
  endViewportLivePageTransform
} from '../render/canvas-overlay.js';
import { SCRIBBLE_TARGET_COLOR, buildStrokeRenderOptsFromContext } from '../render/tiles/tile-renderer.js';
import { renderFullStroke } from '../render/stroke-renderer.js';
import { buildTileRenderContext } from '../render/render.js';
import { activeInkTiming, recordDiagStrokeEnd } from '../ink-engine/input-diagnostics.js';
import { flushDeferredWorkerEpochGC } from '../render/tiles/tile-cache.js';
import { applyEraseEdit, includeErasedStroke } from './erase-edit.js';
import { flushHistory, pushHistory } from '../history/history.js';
import { scheduleSave } from '../../shared/persistence/autosave.js';
import {
  resolveRecognitionPhysScale
} from './shapes/recognition-scale.js';
import {
  SCRIBBLE_MIN_POINTS,
  SCRIBBLE_MAX_DURATION_MS,
  isScribbleShape,
  isScribbleAllowedForTool
} from './scribble-recognition.js';

export { isScribbleShape, isScribbleAllowedForTool };

// Throttle temporale: invece di controllare ogni 3 punti (che con la
// penna a 240Hz significa ogni 12ms — troppo frequente — e con batch
// grandi da 8-16 punti significa mai), controlliamo al massimo 1 volta
// ogni SCRIBBLE_CHECK_INTERVAL_MS. Indipendente dal rate di input.
const SCRIBBLE_CHECK_INTERVAL_MS = 30;

// Throttle temporale per l'aggiornamento dei target in scribble mode.
// Prima era basato su 15 punti, che con la penna significava ~10ms
// (troppo frequente) e con il mouse ~75ms (troppo diradato).
const SCRIBBLE_TARGET_INTERVAL_MS = 40;

let _lastScribbleTargetCheckTime = 0;
let _lastScribbleCheckTime = 0;
let _previewCount = 0;

const SCRIBBLE_ERASE_COLOR = 'rgba(220, 38, 38, 0.6)';

export function drawScribbleSegment(ctx, stroke, dpr = 1, { preserveTransform = false } = {}) {
  const pts = stroke.points;
  const n = pts.length;
  if (n < 2 || !ctx) return;
  const p1 = pts[n - 2], p2 = pts[n - 1];
  ctx.save();
  if (!preserveTransform) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  ctx.strokeStyle = SCRIBBLE_ERASE_COLOR;
  ctx.fillStyle = SCRIBBLE_ERASE_COLOR;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(stroke.size * 2, 4);
  ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
  ctx.restore();
}

export function drawScribbleStroke(ctx, stroke, dpr = 1, { preserveTransform = false } = {}) {
  const pts = stroke.points;
  if (pts.length < 2 || !ctx) return;
  ctx.save();
  if (!preserveTransform) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  ctx.strokeStyle = SCRIBBLE_ERASE_COLOR;
  ctx.fillStyle = SCRIBBLE_ERASE_COLOR;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(stroke.size * 2, 4);
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
  ctx.restore();
}

function _drawScribbleTextTargetHighlight(ctx, tb) {
  if (!ctx || !tb) return;
  const { w, h } = getTextBoxDimensions(tb);
  const angle = normalizeTextBoxAngle(tb.angle);
  ctx.save();
  if (angle !== 0) {
    const cx = tb.x + w * 0.5;
    const cy = tb.y + h * 0.5;
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.translate(-cx, -cy);
  }
  ctx.fillStyle = 'rgba(220, 38, 38, 0.16)';
  ctx.strokeStyle = SCRIBBLE_TARGET_COLOR;
  ctx.lineWidth = 2;
  ctx.fillRect(tb.x - 2, tb.y - 2, w + 4, h + 4);
  ctx.strokeRect(tb.x - 2, tb.y - 2, w + 4, h + 4);
  ctx.restore();
}

export function resetScribbleState() {
  _previewCount = 0;
  state.scribbleMode = false;
  state.scribbleTargets = [];
  state.scribbleTextTargets = [];
  _lastScribbleTargetCheckTime = 0;
  _lastScribbleCheckTime = 0;
}

export function cancelScribble() {
  const strokeId = state.currentStroke?._diagStrokeId;
  resetScribbleState();
  const diag = activeInkTiming()?.timeline;
  if (diag && strokeId) {
    diag.event('scribbleCancel', performance.now(), { strokeId });
    recordDiagStrokeEnd({ strokeId, outcome: 'scribbleCancel' });
  }
}

export function checkForScribble(pageData) {
  if (!state.currentStroke) return;
  if (!isScribbleAllowedForTool(state.activeTool) ||
      !isScribbleAllowedForTool(state.currentStroke.tool)) {
    return;
  }
  const pts = state.currentStroke.points;
  if (pts.length < SCRIBBLE_MIN_POINTS) return;

  const startTime = state.currentStroke.startTime || performance.now();
  const durationMs = performance.now() - startTime;

  // Cutoff temporale (non su pts.length): se lo stroke dura già più di
  // SCRIBBLE_MAX_DURATION_MS, non può essere uno scribble (isScribbleShape
  // lo rifiuterebbe comunque). Indipendente dal rate di input:
  //   - Mouse (60-240 pt/s): 100pt = 500-1500ms → cutoff a 100pt ~ 1200ms ✓
  //   - Penna (960-1920 pt/s): 100pt = 50-100ms → cutoff a 100pt blocca
  //     il check prima che l'utente abbia finito lo scribble ✗
  if (!state.scribbleMode && durationMs > SCRIBBLE_MAX_DURATION_MS) return;

  // Throttle temporale per la fase di rilevamento iniziale. Prima era
  // `pts.length % 3 === 0`, ma con la penna (batch da 8-16 punti) il
  // check può essere sistematicamente skippato (es. 100 → 108 → 116 →
  // 124: nessuno è multiplo di 3). Ora throttle a 1 check / 30ms.
  if (!state.scribbleMode) {
    const now = performance.now();
    if (now - _lastScribbleCheckTime < SCRIBBLE_CHECK_INTERVAL_MS) return;
    _lastScribbleCheckTime = now;
  }

  const scale = (Number.isFinite(state.currentStroke?.captureScale) && state.currentStroke.captureScale > 0)
    ? state.currentStroke.captureScale
    : (viewport.scale || 1.0);
  const recogOpts = {
    scale,
    platform: state.platform?.family || 'desktop',
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null
  };
  const physScale = resolveRecognitionPhysScale(recogOpts);

  const diag = activeInkTiming()?.timeline;
  const first = !state.scribbleMode;
  const start = performance.now();
  if (first) {
    if (!isScribbleShape(pts, durationMs, recogOpts)) return;
    state.scribbleMode = true;
    state.scribbleTargets = [];
    state.scribbleTextTargets = [];
    _previewCount = 0;
  } else if (start - _lastScribbleTargetCheckTime < SCRIBBLE_TARGET_INTERVAL_MS) return;
  _lastScribbleTargetCheckTime = start;
  const hitStart = diag ? performance.now() : 0;
  // Include the segment that connects the previous sample to this batch.
  const from = _previewCount > 0 ? _previewCount - 1 : 0;
  const hits = findStrokesIntersectingScribble(pts, pageData, physScale, from);
  const textHits = findTextBoxesIntersectingScribble(pts, pageData, physScale, from);
  _previewCount = pts.length;
  const added = [];
  for (const index of hits) {
    const target = pageData.strokes[index];
    if (!state.scribbleTargets.includes(target)) {
      state.scribbleTargets.push(target);
      added.push(target);
    }
  }
  const addedTexts = [];
  if (!Array.isArray(state.scribbleTextTargets)) state.scribbleTextTargets = [];
  for (const index of textHits) {
    const tb = pageData.textBoxes[index];
    if (tb && !state.scribbleTextTargets.includes(tb)) {
      state.scribbleTextTargets.push(tb);
      addedTexts.push(tb);
    }
  }
  const drawStart = diag ? performance.now() : 0;
  // The base page stays untouched. Subsequent segments are already painted
  // by tool-shared, so only newly intersected strokes/text boxes need highlighting.
  if (first || added.length || addedTexts.length) {
    if (first) clearOverlay(pageData);
    const tx = beginViewportLivePageTransform(pageData);
    if (tx?.ctx) {
      try {
        markOverlayDirty(pageData);
        if (added.length) {
          const opts = buildStrokeRenderOptsFromContext(buildTileRenderContext());
          for (const target of added) renderFullStroke(tx.ctx, target, false, SCRIBBLE_TARGET_COLOR, opts);
        }
        if (addedTexts.length) {
          for (const tb of addedTexts) _drawScribbleTextTargetHighlight(tx.ctx, tb);
        }
        if (first) drawScribbleStroke(tx.ctx, state.currentStroke, tx.effectiveDpr || 1, { preserveTransform: true });
      } finally {
        endViewportLivePageTransform(tx);
      }
    }
  }
  diag?.scribblePreview(start, hitStart, drawStart, state.currentStroke._diagStrokeId,
    first, pts.length, added.length + addedTexts.length, state.scribbleTargets.length + state.scribbleTextTargets.length);
}

export function finalizeScribble(pageData) {
  if (!state.scribbleMode) return false;
  const scale = (Number.isFinite(state.currentStroke?.captureScale) && state.currentStroke.captureScale > 0)
    ? state.currentStroke.captureScale
    : (viewport.scale || 1.0);
  const physScale = resolveRecognitionPhysScale({
    scale,
    platform: state.platform?.family || 'desktop',
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null
  });
  const diag = activeInkTiming()?.timeline;
  const start = diag ? performance.now() : 0;
  const strokeId = state.currentStroke?._diagStrokeId;
  const points = state.currentStroke?.points || [];
  // Recheck the whole gesture against the current page on release. Preview
  // indices must never be trusted after asynchronous recognition or an edit.
  const indices = findStrokesIntersectingScribble(points, pageData, physScale);
  const textIndices = findTextBoxesIntersectingScribble(points, pageData, physScale);
  const hitsDone = diag ? performance.now() : 0;
  const replacements = new Map();
  const removedTextBoxIds = new Set();
  let rect = null;
  for (const index of indices) {
    replacements.set(index, []);
    rect = includeErasedStroke(rect, pageData.strokes[index]);
  }
  for (const index of textIndices) {
    const tb = pageData.textBoxes?.[index];
    if (!tb || !tb.id) continue;
    removedTextBoxIds.add(tb.id);
    rect = includeErasedTextBox(rect, tb, 12);
    if (state.selectedTextBoxId === tb.id) state.selectedTextBoxId = null;
    if (state.editingTextBoxId === tb.id) state.editingTextBoxId = null;
  }
  resetScribbleState();
  clearOverlay(pageData);
  let stats = null;
  let historyMs = 0;
  const totalRemoved = replacements.size + removedTextBoxIds.size;
  if (totalRemoved > 0) {
    // Separate preceding ink and the next stroke, even inside the debounce.
    const beforeHistory = diag ? performance.now() : 0;
    flushHistory();
    if (diag) historyMs = performance.now() - beforeHistory;
    stats = applyEraseEdit(pageData, replacements, rect, diag, {
      removedTextBoxIds, tip: points[points.length - 1]
    });
    pushHistory({ delayMs: 260, isolate: true });
    scheduleSave({ pageId: pageData.pageId });
    if (pageData.strokes.length) {
      const prevDirtyOps = pageData._tileMeta?.workerDirtyOps || 0;
      if (flushDeferredWorkerEpochGC(pageData)) {
        diag?.event('workerEpochGc', performance.now(), {
          source: 'scribble',
          prevDirtyOps,
          workerEpoch: pageData._tileMeta?.workerEpoch || 1
        });
      }
      viewportCompositor.scheduleDeferredWorkerRefresh(pageData, 900);
    }
  }
  if (diag) {
    diag.scribbleEnd(start, hitsDone, strokeId, points.length, totalRemoved, stats, historyMs);
    if (strokeId) recordDiagStrokeEnd({ strokeId, pointCount: 0, outcome: 'scribble' });
  }
  return true;
}
