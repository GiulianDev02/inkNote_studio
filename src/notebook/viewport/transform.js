// ============================================================
// VIEWPORT TRANSFORM + CLAMP RIGOROSO + PINCH
// Fix 1: cache clamp bounds a scale=1 per evitare reflow ad ogni
// frame di pinch.
// ============================================================

import { viewport, state } from '../../shared/core/state.js';
import { computeHorizontalBounds } from './viewport-bounds.js';
import { computeFitWidthScale, computeFitWidthAlignedX, computePinchTranslation } from './zoom-snap.js';
import { viewportCompositor } from '../editor/viewport-compositor.js';
import { invalidatePageLayoutCache } from '../editor/page-layout-geometry.js';
import { getStartupDevicePerfTier } from '../platform/profiles/index.js';
import { activeInkTiming } from '../ink-engine/input-diagnostics.js';

let _viewportChangeHandler = null;
export function setViewportChangeHandler(fn) { _viewportChangeHandler = fn; }

// ------------------------------------------------------------
// CLAMP RIGOROSO + CENTRAMENTO STILE GOODNOTES
// ------------------------------------------------------------
// Quando horizontalScrollLock è attivo (default):
//   - Se il foglio scalato rientra nello schermo, X è centrata.
//   - Se il foglio scalato supera la larghezza del viewport (zoom-in
//     o schermo stretto), X può scorrere in orizzontale fino ai bordi.
// Quando horizontalScrollLock è disattivo:
//   - Comportamento libero originale [min(0, vw - contentW), max(0, vw - contentW)].
// ------------------------------------------------------------

let _clampCache = null;
export function invalidateClampCache() {
  _clampCache = null;
  invalidatePageLayoutCache();
}

function _computeClampBounds() {
  const vpEl = document.getElementById('viewport');
  const container = document.getElementById('canvasContainer');
  if (!vpEl || !container) return null;

  const vw = vpEl.clientWidth;
  const vh = vpEl.clientHeight;
  // Cache key legata alle dimensioni reali di #viewport (aggiornata anche all'apertura sidebar)
  const cacheKey = `${state.pages.length}|${vw}|${vh}`;

  let base;
  if (_clampCache && _clampCache.key === cacheKey) {
    base = _clampCache;
  } else {
    const contentW1 = container.offsetWidth;
    const contentH1 = container.offsetHeight;
    if (contentW1 <= 0 || contentH1 <= 0) return null;
    const firstPage = state.pages[0]?.wrapper || container.querySelector('.page-wrapper');
    const pageW1 = (firstPage && firstPage.offsetWidth > 0) ? firstPage.offsetWidth : contentW1;
    const pageLeft1 = firstPage ? firstPage.offsetLeft : Math.max(0, (contentW1 - pageW1) / 2);
    const vpRect = vpEl.getBoundingClientRect();
    base = {
      key: cacheKey,
      vw,
      vh,
      contentW1,
      contentH1,
      pageW1,
      pageLeft1,
      vpLeft: vpRect && vpRect.width > 0 ? vpRect.left : null,
      vpTop: vpRect && vpRect.height > 0 ? vpRect.top : null
    };
    _clampCache = base;
  }

  // Scala al volo, senza reflow
  const contentW = base.contentW1 * viewport.scale;
  const contentH = base.contentH1 * viewport.scale;
  const pageW = base.pageW1 * viewport.scale;

  const TOP_OVERSCROLL_PX = 160;
  const BOTTOM_OVERSCROLL_PX = 80;

  const hBounds = computeHorizontalBounds({
    vw,
    contentW,
    pageW,
    horizontalScrollLock: state.horizontalScrollLock !== false
  });
  const deltaY = vh - contentH;
  const bounds = {
    minX: hBounds.minX,
    maxX: hBounds.maxX,
    centeredX: hBounds.centeredX,
    isLockedCentered: hBounds.isLockedCentered,
    minY: Math.min(0, deltaY - BOTTOM_OVERSCROLL_PX),
    maxY: Math.max(TOP_OVERSCROLL_PX, deltaY)
  };
  return bounds;
}

/**
 * Restituisce i parametri correnti di adattamento alla larghezza viewport senza reflow ripetuti.
 * @returns {{ fitWidthScale: number, viewportWidth: number, pageWidth: number, pageLeftOffset: number } | null}
 */
export function getViewportFitWidthMetrics() {
  const vpEl = document.getElementById('viewport');
  const container = document.getElementById('canvasContainer');
  if (!vpEl || !container) return null;

  const vw = vpEl.clientWidth;
  const vh = vpEl.clientHeight;
  const cacheKey = `${state.pages.length}|${vw}|${vh}`;
  let pageW1;
  let pageLeft1;
  if (_clampCache && _clampCache.key === cacheKey) {
    pageW1 = _clampCache.pageW1;
    pageLeft1 = _clampCache.pageLeft1;
  } else {
    const firstPage = state.pages[0]?.wrapper || container.querySelector('.page-wrapper');
    pageW1 = (firstPage && firstPage.offsetWidth > 0) ? firstPage.offsetWidth : container.offsetWidth;
    pageLeft1 = firstPage ? firstPage.offsetLeft : Math.max(0, (container.offsetWidth - pageW1) / 2);
  }

  const fitWidthScale = computeFitWidthScale({
    viewportWidth: vw,
    pageWidth: pageW1,
    minScale: viewport.minScale,
    maxScale: viewport.maxScale
  });
  if (!Number.isFinite(fitWidthScale) || fitWidthScale <= 0) return null;

  return {
    fitWidthScale,
    viewportWidth: vw,
    pageWidth: pageW1,
    pageLeftOffset: pageLeft1
  };
}

/**
 * Applica il clamp rigoroso a una posizione grezza.
 * @returns {{x:number, y:number, clampX:number, clampY:number, bounds:object|null}}
 */
export function clampViewport(rawX, rawY) {
  const b = _computeClampBounds();
  if (!b) return { x: rawX, y: rawY, clampX: 0, clampY: 0, bounds: null };

  let x = rawX, y = rawY;
  let clampX = 0, clampY = 0;

  if (rawX > b.maxX) {
    x = b.maxX;
    clampX = rawX - x;
  } else if (rawX < b.minX) {
    x = b.minX;
    clampX = rawX - x;
  }

  if (rawY > b.maxY) {
    y = b.maxY;
    clampY = rawY - y;
  } else if (rawY < b.minY) {
    y = b.minY;
    clampY = rawY - y;
  }

  return { x, y, clampX, clampY, bounds: b };
}

function _getViewportOrigin() {
  const vpEl = document.getElementById('viewport');
  if (!vpEl) return { left: 0, top: 0 };
  const cacheKey = `${state.pages.length}|${vpEl.clientWidth}|${vpEl.clientHeight}`;
  if (
    _clampCache &&
    _clampCache.key === cacheKey &&
    Number.isFinite(_clampCache.vpLeft) &&
    Number.isFinite(_clampCache.vpTop)
  ) {
    return { left: _clampCache.vpLeft, top: _clampCache.vpTop };
  }
  const rect = vpEl.getBoundingClientRect();
  if (_clampCache && _clampCache.key === cacheKey && rect.width > 0 && rect.height > 0) {
    _clampCache.vpLeft = rect.left;
    _clampCache.vpTop = rect.top;
  }
  return { left: rect.left || 0, top: rect.top || 0 };
}

// ------------------------------------------------------------
// APPLY TRANSFORM
// ------------------------------------------------------------

export function applyTransform(animate = false, opts = {}) {
  const container = document.getElementById('canvasContainer');
  if (!container) return;
  clearTimeout(container._transTimer);
  clearTimeout(container._willChangeTimer);
  const scale = viewport.scale || 1;
  if (scale >= 0.7) {
    if (!container.classList.contains('is-transforming')) {
      container.classList.add('is-transforming');
    }
    container._willChangeTimer = setTimeout(() => {
      container.classList.remove('is-transforming');
    }, animate ? 380 : 180);
  } else if (container.classList.contains('is-transforming')) {
    container.classList.remove('is-transforming');
  }
  if (animate) {
    container.classList.add('with-transition');
    container._transTimer = setTimeout(() => {
      container.classList.remove('with-transition');
    }, 350);
  } else if (container.classList.contains('with-transition')) {
    container.classList.remove('with-transition');
  }
  container.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`;
  const zoomText = document.getElementById('zoomText');
  if (zoomText) {
    const zoomPct = Math.round(viewport.scale * 100);
    if (zoomText._lastPct !== zoomPct) {
      zoomText._lastPct = zoomPct;
      zoomText.innerText = `${zoomPct}%`;
    }
  }
  const isMoving = Boolean(
    viewport.isPinching ||
    (viewport.isPanning && !viewport.isGestureSettling) ||
    viewport.isMomentum ||
    viewport.isWheelScrolling
  );
  const perfTier = getStartupDevicePerfTier();
  const skipWorkerDuringMove = perfTier === 'low'
    ? isMoving
    : Boolean(viewport.isMomentum || viewport.isWheelScrolling);
  const deferCompositor = Boolean(
    opts?.deferCompositor ||
    (!animate && isMoving)
  );
  if (deferCompositor) {
    viewportCompositor.scheduleRender({
      skipWorkerSchedule: skipWorkerDuringMove
    });
  } else {
    viewportCompositor.renderNow();
  }
  if (animate) {
    viewportCompositor.startTransitionSync(360);
  }
  const diag = activeInkTiming()?.timeline;
  if (diag) {
    const moveKind = viewport.isPinching
      ? 'pinch'
      : viewport.isMomentum
        ? 'momentum'
        : viewport.isWheelScrolling
          ? 'wheel'
          : viewport.isPanning
            ? 'pan'
            : animate
              ? 'zoom'
              : 'transform';
    diag.noteViewportTransform(performance.now(), moveKind, {
      x: viewport.x,
      y: viewport.y,
      scale: viewport.scale
    });
  }
  if (_viewportChangeHandler) _viewportChangeHandler();
}

// ------------------------------------------------------------
// APPLY PINCH TRANSFORM
// Dopo lo zoom, clampo la posizione per evitare che il foglio
// fuori esca dai bordi del viewport.
// ------------------------------------------------------------

export function applyPinchTransform(startCenter, startTransform, newCenter, targetScale, opts = {}) {
  const viewportOrigin = _getViewportOrigin();
  const nextPos = computePinchTranslation({
    startCenter,
    startTransform,
    newCenter,
    targetScale,
    viewportOrigin
  });
  viewport.x = nextPos.x;
  viewport.y = nextPos.y;
  viewport.scale = targetScale;

  if (opts?.snapFitEdges) {
    const metrics = getViewportFitWidthMetrics();
    if (metrics && Math.abs((metrics.pageWidth * targetScale) - metrics.viewportWidth) <= 2.5) {
      viewport.x = computeFitWidthAlignedX({
        viewportWidth: metrics.viewportWidth,
        pageWidth: metrics.pageWidth,
        pageLeftOffset: metrics.pageLeftOffset,
        scale: targetScale
      });
    }
  }

  const c = clampViewport(viewport.x, viewport.y);
  viewport.x = c.x;
  viewport.y = c.y;

  applyTransform(Boolean(opts?.animate), opts);
}