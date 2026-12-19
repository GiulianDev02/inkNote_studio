/**
 * @module notebook/tools/filters/live-overlay-filter
 *
 * Micro-filtro visivo non distruttivo (zero lookahead, zero allocazioni live)
 * applicato SOLO sulla vista temporanea passata al rebase dell'overlay durante
 * la scrittura, lasciando intatti i punti originali in `stroke.points`.
 *
 * Si attiva esclusivamente quando anche lo Stadio 4 finale interverrà al
 * `pointerup` (`smoothness > 0.005` oppure cattura in zoom-out `< 0.90x`),
 * convergendo visivamente verso il tratto finale senza introdurre ritardo
 * sull'estremità sotto la punta né alterare spigoli netti o forme.
 */

import { clamp, clamp01, fastHypot, setNonEnumerable } from '../../../shared/core/helpers.js';
import { resolveRelativePhysicalDensity, resolveProfileFamily } from '../../platform/profiles/index.js';

const _overlayPool = [];
const _overlayView = [];

function _ensurePoolSize(n) {
  while (_overlayPool.length < n) {
    _overlayPool.push({
      x: 0,
      y: 0,
      pressure: 0.5,
      tiltX: 0,
      tiltY: 0,
      speed: 0,
      pointerType: 'pen'
    });
  }
}

function _makeDisplayPoint(src) {
  return {
    x: src.x,
    y: src.y,
    pressure: src.pressure != null ? src.pressure : 0.5,
    tiltX: src.tiltX || 0,
    tiltY: src.tiltY || 0,
    speed: src.speed || 0,
    pointerType: src.pointerType || 'pen'
  };
}

function _copyPointInto(dst, src) {
  dst.x = src.x;
  dst.y = src.y;
  dst.pressure = src.pressure != null ? src.pressure : 0.5;
  dst.tiltX = src.tiltX || 0;
  dst.tiltY = src.tiltY || 0;
  dst.speed = src.speed || 0;
  dst.pointerType = src.pointerType || 'pen';
}

function _computeSmoothedVertexInto(dst, pPrev, pCurr, pNext, alpha, maxShift) {
  _copyPointInto(dst, pCurr);

  const v1x = pCurr.x - pPrev.x;
  const v1y = pCurr.y - pPrev.y;
  const v2x = pNext.x - pCurr.x;
  const v2y = pNext.y - pCurr.y;
  const l1 = fastHypot(v1x, v1y);
  const l2 = fastHypot(v2x, v2y);

  let localAlpha = alpha;
  if (l1 > 1e-4 && l2 > 1e-4) {
    const cos = (v1x * v2x + v1y * v2y) / (l1 * l2);
    if (cos < 0.45) {
      localAlpha *= clamp01((cos - 0.05) / 0.40);
    }
  }

  if (localAlpha > 0.005) {
    let dx = (0.5 * (pPrev.x + pNext.x) - pCurr.x) * localAlpha;
    let dy = (0.5 * (pPrev.y + pNext.y) - pCurr.y) * localAlpha;
    const shiftMag = fastHypot(dx, dy);
    if (shiftMag > maxShift && shiftMag > 1e-6) {
      const k = maxShift / shiftMag;
      dx *= k;
      dy *= k;
    }
    dst.x = pCurr.x + dx;
    dst.y = pCurr.y + dy;
  }
}

export function resolveLiveOverlayFilterAlpha({
  smoothness = 0,
  captureScale = 1.0,
  enableZoomOutPostSmoothing = true
} = {}) {
  const s = Number.isFinite(smoothness) ? clamp01(smoothness) : 0;
  const cs = (Number.isFinite(captureScale) && captureScale > 0) ? captureScale : 1.0;
  const zoomOutSeverity = (enableZoomOutPostSmoothing !== false && cs < 0.90) ? clamp01((0.90 - cs) / 0.55) : 0;
  const zoomOutAlpha = 0.28 * zoomOutSeverity;
  const smoothAlpha = s > 0.005 ? Math.min(0.42, 0.12 + s * 0.30) : 0;
  return Math.max(smoothAlpha, zoomOutAlpha);
}

/**
 * Sincronizza in O(nuovi punti) la cache non-enumerabile `_liveDisplayPts` su `stroke`
 * per abilitare il rebase a finestra mobile anche oltre i primi 12 punti senza mai
 * spostare i punti a monte già consolidati sul canvas live e senza introdurre ritardo
 * sulla punta (`n - 1`).
 */
export function syncLiveOverlayStrokeDisplayPoints(stroke, {
  tool = null,
  style = null,
  isShape = null,
  smoothness = 0,
  captureScale = 1.0,
  platformFamily = 'desktop',
  physicalDensityRatio = null,
  enableZoomOutPostSmoothing = true,
  forceRebuild = false
} = {}) {
  const pts = stroke?.points;
  if (!Array.isArray(pts)) return pts;
  const n = pts.length;
  const effTool = tool || stroke.tool || 'pen';
  const effStyle = style || stroke.style || 'solid';
  const effShape = isShape != null ? Boolean(isShape) : Boolean(stroke.isShape);

  const alpha = resolveLiveOverlayFilterAlpha({
    smoothness,
    captureScale,
    enableZoomOutPostSmoothing
  });

  if (n < 4 || effShape || effTool === 'highlighter' || (effStyle && effStyle !== 'solid') || alpha <= 0.005) {
    if (stroke._liveDisplayPts) {
      stroke._liveDisplayPts.length = 0;
    }
    setNonEnumerable(stroke, '_liveDisplaySyncedCount', 0);
    return pts;
  }

  let cache = Array.isArray(stroke._liveDisplayPts) ? stroke._liveDisplayPts : null;
  if (!cache) {
    cache = [];
    setNonEnumerable(stroke, '_liveDisplayPts', cache);
  }

  const safeScale = clamp(Number.isFinite(captureScale) && captureScale > 0 ? captureScale : 1.0, 0.25, 4.5);
  const relPhys = resolveRelativePhysicalDensity(resolveProfileFamily(platformFamily), physicalDensityRatio);
  const maxShift = (0.65 * relPhys) / safeScale;

  const alphaQ = Math.round(alpha * 1000);
  const maxShiftQ = Math.round(maxShift * 1000);
  const prevSynced = (!forceRebuild &&
    Number.isFinite(stroke._liveDisplaySyncedCount) &&
    stroke._liveDisplaySyncedCount >= 2 &&
    stroke._liveDisplaySyncedCount <= n &&
    cache.length >= stroke._liveDisplaySyncedCount &&
    stroke._liveDisplayAlphaQ === alphaQ &&
    stroke._liveDisplayMaxShiftQ === maxShiftQ)
    ? (stroke._liveDisplaySyncedCount | 0)
    : 0;

  while (cache.length < n) {
    cache.push(_makeDisplayPoint(pts[cache.length]));
  }
  cache.length = n;

  if (prevSynced === 0) {
    _copyPointInto(cache[0], pts[0]);
  }

  // Ricalcola solo dal penultimo punto già presente (`prevSynced - 1`, che in precedenza era punta raw
  // e ora possiede il vicino destro) fino a `n - 2`: i punti `<= prevSynced - 2` restano immutabili.
  const startIdx = prevSynced > 0 ? Math.max(1, prevSynced - 1) : 1;
  for (let i = startIdx; i < n - 1; i++) {
    _computeSmoothedVertexInto(cache[i], pts[i - 1], pts[i], pts[i + 1], alpha, maxShift);
  }
  _copyPointInto(cache[n - 1], pts[n - 1]);

  setNonEnumerable(stroke, '_liveDisplaySyncedCount', n);
  setNonEnumerable(stroke, '_liveDisplayAlphaQ', alphaQ);
  setNonEnumerable(stroke, '_liveDisplayMaxShiftQ', maxShiftQ);
  return cache;
}

/**
 * Pianifica l'aggiornamento live a finestra mobile per `pen`/`marker` solidi oltre `maxRebasePts`:
 *   - `'incremental'`: nessuno spostamento necessario o tratto lungo con self-loop oltre budget
 *   - `'full-rebase'`: sotto `maxRebasePts` (pulisce e ridisegna `0..n-1`)
 *   - `'tail-clip-slice'`: pulisce solo `dirtyBBox` della coda e ridisegna `[drawStart .. n-1]`
 *     in O(1) dentro la clip esatta quando nessun segmento precedente attraversa la coda
 *   - `'tail-clip-full'`: pulisce solo `dirtyBBox` e clippa `0..n-1` dentro `dirtyBBox` quando un
 *     occhiello precedente rientra nella regione di coda (fino a `maxLoopRedrawPoints`)
 */
export function planRollingLiveTailRedraw({
  displayPts,
  drawnIdx = 0,
  maxRebasePts = 12,
  maxLoopRedrawPoints = 220,
  pad = 24,
  prevRawTip = null,
  lookbackPoints = 4
} = {}) {
  const n = Array.isArray(displayPts) ? displayPts.length : 0;
  if (n < 2 || drawnIdx <= 0 || drawnIdx >= n) {
    return { mode: 'incremental', fromIdx: drawnIdx, dirtyBBox: null };
  }
  if (n <= maxRebasePts) {
    return { mode: 'full-rebase', fromIdx: 0, dirtyBBox: null };
  }

  const safePad = Number.isFinite(pad) && pad > 0 ? pad : 24;
  const tailAnchorIdx = Math.max(1, drawnIdx - Math.max(2, lookbackPoints | 0));

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = tailAnchorIdx; i < n; i++) {
    const p = displayPts[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.x - safePad < minX) minX = p.x - safePad;
    if (p.x + safePad > maxX) maxX = p.x + safePad;
    if (p.y - safePad < minY) minY = p.y - safePad;
    if (p.y + safePad > maxY) maxY = p.y + safePad;
  }
  if (prevRawTip && Number.isFinite(prevRawTip.x) && Number.isFinite(prevRawTip.y)) {
    if (prevRawTip.x - safePad < minX) minX = prevRawTip.x - safePad;
    if (prevRawTip.x + safePad > maxX) maxX = prevRawTip.x + safePad;
    if (prevRawTip.y - safePad < minY) minY = prevRawTip.y - safePad;
    if (prevRawTip.y + safePad > maxY) maxY = prevRawTip.y + safePad;
  }
  if (!Number.isFinite(minX)) {
    return { mode: 'incremental', fromIdx: drawnIdx, dirtyBBox: null };
  }

  const dirtyBBox = { minX, maxX, minY, maxY };

  // Arretra `drawStart` finché esce con margine da `dirtyBBox` (evita il startCap dentro la clip)
  let drawStart = tailAnchorIdx;
  let backArc = 0;
  const exitMargin = 2;
  const minExitArc = safePad * 1.15;
  while (drawStart > 0) {
    const pCurr = displayPts[drawStart];
    const pPrev = displayPts[drawStart - 1];
    if (!pCurr || !pPrev) break;
    backArc += fastHypot(pCurr.x - pPrev.x, pCurr.y - pPrev.y);
    drawStart--;
    const outsideBox =
      pPrev.x < minX - exitMargin ||
      pPrev.x > maxX + exitMargin ||
      pPrev.y < minY - exitMargin ||
      pPrev.y > maxY + exitMargin;
    if (outsideBox && backArc >= minExitArc) {
      break;
    }
  }

  if (drawStart <= 0) {
    if (n <= maxLoopRedrawPoints) {
      return { mode: 'tail-clip-full', fromIdx: 0, dirtyBBox };
    }
    return { mode: 'incremental', fromIdx: drawnIdx, dirtyBBox: null };
  }

  let hasEarlierOverlap = false;
  for (let i = 1; i <= drawStart; i++) {
    const a = displayPts[i - 1];
    const b = displayPts[i];
    if (!a || !b) continue;
    const segMinX = a.x < b.x ? a.x : b.x;
    const segMaxX = a.x > b.x ? a.x : b.x;
    const segMinY = a.y < b.y ? a.y : b.y;
    const segMaxY = a.y > b.y ? a.y : b.y;
    if (segMaxX >= minX && segMinX <= maxX && segMaxY >= minY && segMinY <= maxY) {
      hasEarlierOverlap = true;
      break;
    }
  }

  if (hasEarlierOverlap) {
    if (n <= maxLoopRedrawPoints) {
      return { mode: 'tail-clip-full', fromIdx: 0, dirtyBBox };
    }
    return { mode: 'incremental', fromIdx: drawnIdx, dirtyBBox: null };
  }

  return { mode: 'tail-clip-slice', fromIdx: drawStart + 1, dirtyBBox };
}

/**
 * Restituisce i punti temporanei per il solo rendering su overlay live.
 * Quando non necessario (o su batch incrementali senza rebase) restituisce
 * direttamente `pts` in O(1).
 */
export function buildLiveOverlayDisplayPoints(pts, {
  fromIdx = 0,
  tool = 'pen',
  style = 'solid',
  isShape = false,
  smoothness = 0,
  captureScale = 1.0,
  platformFamily = 'desktop',
  physicalDensityRatio = null,
  enableZoomOutPostSmoothing = true
} = {}) {
  if (!Array.isArray(pts)) return pts;
  const n = pts.length;
  if (n < 4 || n > 400 || fromIdx > 1) return pts;
  if (isShape || tool === 'highlighter' || (style && style !== 'solid')) return pts;

  const alpha = resolveLiveOverlayFilterAlpha({
    smoothness,
    captureScale,
    enableZoomOutPostSmoothing
  });
  if (alpha <= 0.005) return pts;

  const safeScale = clamp(Number.isFinite(captureScale) && captureScale > 0 ? captureScale : 1.0, 0.25, 4.5);
  const relPhys = resolveRelativePhysicalDensity(resolveProfileFamily(platformFamily), physicalDensityRatio);
  const maxShift = (0.65 * relPhys) / safeScale;

  _ensurePoolSize(n);
  _overlayView.length = n;

  _copyPointInto(_overlayPool[0], pts[0]);
  _overlayView[0] = _overlayPool[0];

  for (let i = 1; i < n - 1; i++) {
    const dst = _overlayPool[i];
    _computeSmoothedVertexInto(dst, pts[i - 1], pts[i], pts[i + 1], alpha, maxShift);
    _overlayView[i] = dst;
  }

  _copyPointInto(_overlayPool[n - 1], pts[n - 1]);
  _overlayView[n - 1] = _overlayPool[n - 1];

  return _overlayView;
}
