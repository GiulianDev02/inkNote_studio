/**
 * @module notebook/render/ink-ribbon-hybrid
 *
 * Algoritmo ibrido indipendente ("Cerchi selettivi a blocchi") per Penna e
 * Stilografica. Mantiene intatti sia `fillContinuousInkRibbon` sia
 * `fillQuadCircleInkRibbon`, riducendo i costi di rasterizzazione di trapezi e
 * cerchi senza sacrificare la morbidezza delle giunture arrotondate:
 *   1. Emette il disco `arc()` solo su estremità, confini tra blocchi, curve
 *      apprezzabili, salti di raggio o quando il cuneo esterno supera la soglia
 *      sub-pixel (`HYBRID_CIRCLE_SAGITTA_PX`).
 *   2. Suddivide i tratti lunghi in blocchi da `HYBRID_CHUNK_STEP` nodi con
 *      chiamate `fill()` separate (quando il target è opaco o isolato),
 *      sigillando matematicamente ogni giuntura con un disco sul nodo condiviso.
 */

import {
  populateInkRibbonSpine,
  populateInkRibbonBatchSpine
} from './ink-ribbon.js';

export const HYBRID_CHUNK_MAX_NODES = 48;
export const HYBRID_CHUNK_STEP = 36;
export const HYBRID_CHUNK_MERGE_TAIL = 12;
export const HYBRID_CIRCLE_SAGITTA_PX = 0.12;
export const HYBRID_TURN_DOT_THRESHOLD = 0.90;
export const HYBRID_RADIUS_STEP_RATIO = 0.18;

function _fastHypot(dx, dy) {
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Decide se emettere il disco circolare di giunzione sul nodo `i`.
 * Garantisce sempre il disco su estremità e confini tra blocchi (zero buchi).
 */
export function shouldEmitHybridJoinCircle(i, m, x, y, r, isChunkBoundary = false, minR = 0.10) {
  if (i <= 0 || i >= m - 1 || isChunkBoundary) return true;

  const rCurr = Math.max(minR, r[i]);
  const rPrev = Math.max(minR, r[i - 1]);
  const rNext = Math.max(minR, r[i + 1]);

  const dx0 = x[i] - x[i - 1];
  const dy0 = y[i] - y[i - 1];
  const dx1 = x[i + 1] - x[i];
  const dy1 = y[i + 1] - y[i];
  const len0 = _fastHypot(dx0, dy0);
  const len1 = _fastHypot(dx1, dy1);

  if (len0 < 0.01 || len1 < 0.01) return true;
  if (Math.abs(rCurr - rPrev) >= len0 || Math.abs(rNext - rCurr) >= len1) return true;

  const maxAdjR = Math.max(rPrev, rCurr, rNext);
  if (maxAdjR > 0) {
    if (Math.abs(rCurr - rPrev) / maxAdjR >= HYBRID_RADIUS_STEP_RATIO) return true;
    if (Math.abs(rNext - rCurr) / maxAdjR >= HYBRID_RADIUS_STEP_RATIO) return true;
  }

  const dot = (dx0 * dx1 + dy0 * dy1) / (len0 * len1);
  if (dot <= HYBRID_TURN_DOT_THRESHOLD) return true;

  // Freccia del cuneo esterno tra due segmenti quasi allineati: r * (1 - cos(theta / 2))
  const cosHalf = Math.sqrt(Math.max(0, (1 + dot) * 0.5));
  const sagitta = rCurr * (1 - cosHalf);
  return sagitta >= HYBRID_CIRCLE_SAGITTA_PX;
}

/**
 * Riempie la spina `(x, y, r)` di lunghezza `m` usando cerchi selettivi e
 * quadrilateri rastremati con lo stesso verso orario (Y-down) di `arc(..., false)`.
 * Con `allowMultiFill: true`, i tratti lunghi vengono spezzati in `fill()` separate
 * con disco obbligatorio sul nodo di confine per azzerare il rischio di fessure.
 */
export function fillHybridSpine(
  targetCtx,
  x,
  y,
  r,
  m,
  minRenderWidth = 0.22,
  { allowMultiFill = true } = {}
) {
  if (!targetCtx || m <= 0) return;
  const minR = Math.max(0.10, minRenderWidth * 0.5);

  if (m === 1) {
    const cr = Math.max(r[0], Math.max(minR, 0.45));
    targetCtx.beginPath();
    targetCtx.moveTo(x[0] + cr, y[0]);
    targetCtx.arc(x[0], y[0], cr, 0, Math.PI * 2, false);
    targetCtx.fill();
    return;
  }

  const splitChunks = m > HYBRID_CHUNK_MAX_NODES;
  const useSeparateFills = splitChunks && allowMultiFill;
  if (!useSeparateFills) {
    targetCtx.beginPath();
  }

  let start = 0;
  while (start < m - 1) {
    let end = splitChunks ? Math.min(m - 1, start + HYBRID_CHUNK_STEP) : (m - 1);
    if (splitChunks && (m - 1 - end) < HYBRID_CHUNK_MERGE_TAIL) {
      end = m - 1;
    }

    if (useSeparateFills) {
      targetCtx.beginPath();
    }

    const nodeStart = (!useSeparateFills && start > 0) ? (start + 1) : start;
    for (let i = nodeStart; i <= end; i++) {
      const isBoundary = splitChunks && (i === start || i === end);
      if (!shouldEmitHybridJoinCircle(i, m, x, y, r, isBoundary, minR)) continue;
      const cx = x[i];
      const cy = y[i];
      const cr = Math.max(minR, r[i]);
      targetCtx.moveTo(cx + cr, cy);
      targetCtx.arc(cx, cy, cr, 0, Math.PI * 2, false);
    }

    for (let i = start; i < end; i++) {
      const x0 = x[i];
      const y0 = y[i];
      const r0 = Math.max(minR, r[i]);
      const x1 = x[i + 1];
      const y1 = y[i + 1];
      const r1 = Math.max(minR, r[i + 1]);
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = _fastHypot(dx, dy);
      if (len < 0.01) continue;
      if (Math.abs(r1 - r0) >= len) continue;
      const nx = -dy / len;
      const ny = dx / len;
      targetCtx.moveTo(x0 + nx * r0, y0 + ny * r0);
      targetCtx.lineTo(x0 - nx * r0, y0 - ny * r0);
      targetCtx.lineTo(x1 - nx * r1, y1 - ny * r1);
      targetCtx.lineTo(x1 + nx * r1, y1 + ny * r1);
      targetCtx.closePath();
    }

    if (useSeparateFills) {
      targetCtx.fill();
    }

    if (end >= m - 1) break;
    start = end;
  }

  if (!useSeparateFills) {
    targetCtx.fill();
  }
}

export function fillHybridInkRibbon(
  targetCtx,
  renderPts,
  widths,
  smoothness,
  platform,
  minRenderWidth = 0.22,
  capsOverride = null,
  opts = null
) {
  const spine = populateInkRibbonSpine(renderPts, widths, smoothness, platform, minRenderWidth, capsOverride, opts);
  if (!spine) return;
  if (spine.m < 2) {
    const cx = spine.m > 0 ? spine.x[0] : spine.fallbackX;
    const cy = spine.m > 0 ? spine.y[0] : spine.fallbackY;
    const cr = Math.max(spine.m > 0 ? spine.r[0] : spine.fallbackR, 0.45);
    targetCtx.beginPath();
    targetCtx.moveTo(cx + cr, cy);
    targetCtx.arc(cx, cy, cr, 0, Math.PI * 2, false);
    targetCtx.fill();
    return;
  }
  const allowMultiFill = opts?.allowMultiFill !== false;
  fillHybridSpine(targetCtx, spine.x, spine.y, spine.r, spine.m, minRenderWidth, { allowMultiFill });
}

export function fillHybridBatchRibbon(
  targetCtx,
  pts,
  firstSegEnd,
  n,
  widthSource,
  minRenderWidth = 0.22,
  opts = null
) {
  const spine = populateInkRibbonBatchSpine(pts, firstSegEnd, n, widthSource, minRenderWidth, opts);
  if (!spine || spine.m === 0) return;
  if (spine.m === 1) {
    if (_fastHypot(spine.lastP.x - spine.x[0], spine.lastP.y - spine.y[0]) >= 0.02) {
      const cr = Math.max(spine.lastR, 0.25);
      targetCtx.beginPath();
      targetCtx.moveTo(spine.lastP.x + cr, spine.lastP.y);
      targetCtx.arc(spine.lastP.x, spine.lastP.y, cr, 0, Math.PI * 2, false);
      targetCtx.fill();
    }
    return;
  }
  const allowMultiFill = opts?.allowMultiFill !== false;
  fillHybridSpine(targetCtx, spine.x, spine.y, spine.r, spine.m, minRenderWidth, { allowMultiFill });
}
