// ============================================================
// SCRIBBLE-TO-ERASE
// ============================================================

import { state, viewport } from '../../shared/core/state.js';
import { getStrokeBaseSize } from '../render/canvas-helpers.js';
import { fastHypot } from '../../shared/core/helpers.js';
import { viewportCompositor } from '../editor/viewport-compositor.js';
import {
  clearOverlay,
  markOverlayDirty,
  beginViewportLivePageTransform,
  endViewportLivePageTransform
} from '../render/canvas-overlay.js';
import { invalidateTilesForStroke } from '../render/tiles/tile-cache.js';
import { querySpatialIndicesForRect, invalidateSpatialIndex } from '../ink-engine/spatial-index.js';
import { getRawStrokeBBox, invalidateStrokeBBox, mergeDirtyBBox } from '../render/stroke-geometry.js';
import { pushHistory } from '../history/history.js';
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

const SCRIBBLE_HIT_RADIUS = 6;
const SCRIBBLE_BBOX_PAD = 16;
const SCRIBBLE_STROKE_WEIGHT = 0.6;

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

export function resetScribbleState() {
  state.scribbleMode = false;
  state.scribbleTargets = [];
  _lastScribbleTargetCheckTime = 0;
  _lastScribbleCheckTime = 0;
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

  const _drawScribbleOnLive = () => {
    clearOverlay(pageData);
    const tx = beginViewportLivePageTransform(pageData);
    if (!tx || !tx.ctx) return;
    try {
      markOverlayDirty(pageData);
      drawScribbleStroke(tx.ctx, state.currentStroke, tx.effectiveDpr || 1, { preserveTransform: true });
    } finally {
      endViewportLivePageTransform(tx);
    }
  };

  if (!state.scribbleMode) {
    if (!isScribbleShape(pts, durationMs, recogOpts)) return;
    state.scribbleMode = true;
    state.scribbleTargets = findStrokesIntersectingScribble(pts, pageData, physScale);
    _lastScribbleTargetCheckTime = performance.now();
    viewportCompositor.renderNow({ pageData, allowSyncTransient: true });
    _drawScribbleOnLive();
  } else {
    const now = performance.now();
    if (now - _lastScribbleTargetCheckTime < SCRIBBLE_TARGET_INTERVAL_MS) return;
    _lastScribbleTargetCheckTime = now;
    const prevTargets = state.scribbleTargets;
    const newTargets = findStrokesIntersectingScribble(pts, pageData, physScale);
    if (newTargets.length !== prevTargets.length) {
      state.scribbleTargets = newTargets;
      viewportCompositor.renderNow({ pageData, allowSyncTransient: true });
      _drawScribbleOnLive();
    }
  }
}

function _computeStrokesDirtyRect(strokes) {
  if (!Array.isArray(strokes) || strokes.length === 0) return null;
  let dirty = null;
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (!s) continue;
    const raw = getRawStrokeBBox(s);
    if (!raw) continue;
    const baseSize = getStrokeBaseSize(s);
    const pad = s.tool === 'highlighter'
      ? Math.max(24, baseSize * 2.5 + 12)
      : Math.max(20, baseSize * 2.5 + 14);
    dirty = mergeDirtyBBox(dirty, raw.minX - pad, raw.maxX + pad, raw.minY - pad, raw.maxY + pad);
  }
  return dirty;
}

function pointToSegmentDistSq(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 0.0001) {
    const ex = px - ax, ey = py - ay;
    return ex * ex + ey * ey;
  }
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  const cx = ax + t * dx, cy = ay + t * dy;
  const ex = px - cx, ey = py - cy;
  return ex * ex + ey * ey;
}

function findStrokesIntersectingScribble(scribblePoints, pageData, physScale = 1.0) {
  if (scribblePoints.length === 0 || pageData.strokes.length === 0) return [];

  const effHitRadius = Math.max(3.5, Math.min(12, SCRIBBLE_HIT_RADIUS / Math.max(0.5, physScale)));
  const effBboxPad = Math.max(SCRIBBLE_BBOX_PAD, effHitRadius + 10);

  let sbMinX = Infinity, sbMaxX = -Infinity, sbMinY = Infinity, sbMaxY = -Infinity;
  for (let i = 0; i < scribblePoints.length; i++) {
    const p = scribblePoints[i];
    if (p.x < sbMinX) sbMinX = p.x; if (p.x > sbMaxX) sbMaxX = p.x;
    if (p.y < sbMinY) sbMinY = p.y; if (p.y > sbMaxY) sbMaxY = p.y;
  }
  sbMinX -= effBboxPad; sbMaxX += effBboxPad;
  sbMinY -= effBboxPad; sbMaxY += effBboxPad;

  const segCount = Math.max(0, scribblePoints.length - 1);
  const segAX = new Float64Array(segCount);
  const segAY = new Float64Array(segCount);
  const segBX = new Float64Array(segCount);
  const segBY = new Float64Array(segCount);
  const segMidX = new Float64Array(segCount);
  const segMidY = new Float64Array(segCount);
  const segHalfLen = new Float64Array(segCount);
  for (let i = 0; i < segCount; i++) {
    const a = scribblePoints[i];
    const b = scribblePoints[i + 1];
    segAX[i] = a.x;
    segAY[i] = a.y;
    segBX[i] = b.x;
    segBY[i] = b.y;
    segMidX[i] = (a.x + b.x) * 0.5;
    segMidY[i] = (a.y + b.y) * 0.5;
    segHalfLen[i] = fastHypot(b.x - a.x, b.y - a.y) * 0.5;
  }

  const candidateIndices = querySpatialIndicesForRect(
    pageData,
    { minX: sbMinX, maxX: sbMaxX, minY: sbMinY, maxY: sbMaxY },
    effBboxPad + 32
  );
  const targets = [];
  for (let k = 0; k < candidateIndices.length; k++) {
    const stroke = pageData.strokes[candidateIndices[k]];
    if (!stroke) continue;
    const raw = getRawStrokeBBox(stroke);
    if (!raw) continue;
    if (raw.maxX < sbMinX || raw.minX > sbMaxX || raw.maxY < sbMinY || raw.minY > sbMaxY) continue;

    const strokeR = getStrokeBaseSize(stroke) * SCRIBBLE_STROKE_WEIGHT;
    const threshold = effHitRadius + strokeR;
    const thresholdSq = threshold * threshold;

    let hit = false;
    const pts = stroke.points;
    for (let pIdx = 0; pIdx < pts.length; pIdx++) {
      const sp = pts[pIdx];
      for (let i = 0; i < segCount; i++) {
        const quickR = segHalfLen[i] + threshold;
        const dmx = sp.x - segMidX[i];
        const dmy = sp.y - segMidY[i];
        if (dmx * dmx + dmy * dmy > quickR * quickR) continue;

        const dSq = pointToSegmentDistSq(sp.x, sp.y, segAX[i], segAY[i], segBX[i], segBY[i]);
        if (dSq < thresholdSq) { hit = true; break; }
      }
      if (hit) break;
    }
    if (hit) targets.push(stroke);
  }
  return targets;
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
  const targets = findStrokesIntersectingScribble(
    state.currentStroke ? state.currentStroke.points : [],
    pageData,
    physScale
  );
  const prevTargets = Array.isArray(state.scribbleTargets) ? state.scribbleTargets : [];
  const affected = new Set([...prevTargets, ...targets]);
  const dirtyRect = _computeStrokesDirtyRect(Array.from(affected));
  if (targets.length > 0) {
    for (const t of targets) {
      invalidateTilesForStroke(pageData, t);
      invalidateStrokeBBox(t);
    }
    pageData.strokes = pageData.strokes.filter(s => !targets.includes(s));
    invalidateSpatialIndex(pageData);
    scheduleSave({ pageId: pageData?.pageId });
    pushHistory();
  }
  state.scribbleMode = false;
  state.scribbleTargets = [];
  _lastScribbleTargetCheckTime = 0;
  _lastScribbleCheckTime = 0;
  clearOverlay(pageData);
  if (targets.length > 0) {
    viewportCompositor.invalidateAndRender(pageData, dirtyRect || null, {
      allowSyncTransient: true,
      delayWorkerMs: 550
    });
  } else if (prevTargets.length > 0) {
    viewportCompositor.renderNow({ pageData, allowSyncTransient: true });
  }
  return true;
}