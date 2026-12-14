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

import { clamp, clamp01 } from '../../../shared/core/helpers.js';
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

function _copyPointInto(dst, src) {
  dst.x = src.x;
  dst.y = src.y;
  dst.pressure = src.pressure != null ? src.pressure : 0.5;
  dst.tiltX = src.tiltX || 0;
  dst.tiltY = src.tiltY || 0;
  dst.speed = src.speed || 0;
  dst.pointerType = src.pointerType || 'pen';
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
    const pPrev = pts[i - 1];
    const pCurr = pts[i];
    const pNext = pts[i + 1];
    const dst = _overlayPool[i];
    _copyPointInto(dst, pCurr);

    const v1x = pCurr.x - pPrev.x;
    const v1y = pCurr.y - pPrev.y;
    const v2x = pNext.x - pCurr.x;
    const v2y = pNext.y - pCurr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);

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
      const shiftMag = Math.hypot(dx, dy);
      if (shiftMag > maxShift && shiftMag > 1e-6) {
        const k = maxShift / shiftMag;
        dx *= k;
        dy *= k;
      }
      dst.x = pCurr.x + dx;
      dst.y = pCurr.y + dy;
    }

    _overlayView[i] = dst;
  }

  _copyPointInto(_overlayPool[n - 1], pts[n - 1]);
  _overlayView[n - 1] = _overlayPool[n - 1];

  return _overlayView;
}
