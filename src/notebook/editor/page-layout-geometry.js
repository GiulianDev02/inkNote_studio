/**
 * @module notebook/editor/page-layout-geometry
 *
 * Geometria O(1) delle pagine visibili nel viewport:
 * legge le metriche base (`offsetLeft`, `offsetTop`, `offsetWidth`, `offsetHeight`, passo verticale)
 * una sola volta per dimensione finestra/lista pagine e calcola al volo le coordinate schermo
 * correnti tramite il solo `container.getBoundingClientRect()`, evitando O(N) letture DOM
 * su quaderni lunghi (50–100+ pagine) durante scroll, pan, zoom e Vista Panoramica.
 */

import { state, viewport } from '../../shared/core/state.js';

export function computePageRectAtIndex(index, {
  originLeft = 0,
  originTop = 0,
  stepY = 0,
  width = 0,
  height = 0
} = {}) {
  const top = originTop + index * stepY;
  return {
    left: originLeft,
    top,
    right: originLeft + width,
    bottom: top + height,
    width,
    height
  };
}

export function computeVisiblePageIndicesFromLayout({
  totalPages = 0,
  vpRect = null,
  originLeft = 0,
  originTop = 0,
  stepY = 0,
  pageWidth = 0,
  pageHeight = 0
} = {}) {
  if (!(totalPages > 0) || !vpRect || !(pageWidth > 0) || !(pageHeight > 0)) {
    return { firstIndex: 0, lastIndex: -1, visibleIndices: [] };
  }
  if (originLeft + pageWidth < vpRect.left || originLeft > vpRect.right) {
    return { firstIndex: 0, lastIndex: -1, visibleIndices: [] };
  }
  if (totalPages === 1 || !(stepY > 0)) {
    const top0 = originTop;
    const bot0 = originTop + pageHeight;
    if (bot0 < vpRect.top || top0 > vpRect.bottom) {
      return { firstIndex: 0, lastIndex: -1, visibleIndices: [] };
    }
    return { firstIndex: 0, lastIndex: 0, visibleIndices: [0] };
  }

  const rawFirst = Math.ceil((vpRect.top - originTop - pageHeight) / stepY);
  const rawLast = Math.floor((vpRect.bottom - originTop) / stepY);
  const firstIndex = Math.max(0, rawFirst);
  const lastIndex = Math.min(totalPages - 1, rawLast);
  if (lastIndex < firstIndex) {
    return { firstIndex: 0, lastIndex: -1, visibleIndices: [] };
  }

  const visibleIndices = [];
  for (let i = firstIndex; i <= lastIndex; i++) {
    visibleIndices.push(i);
  }
  return { firstIndex, lastIndex, visibleIndices };
}

let _layoutCache = null;
let _vpRectCache = null;

export function invalidatePageLayoutCache() {
  _layoutCache = null;
  _vpRectCache = null;
}

function _readBaseLayoutMetrics(pages, container) {
  const totalPages = pages.length;
  if (totalPages === 0 || !container) return null;

  const firstWrapper = pages[0]?.wrapper;
  const secondWrapper = totalPages >= 2 ? pages[1]?.wrapper : null;
  if (!firstWrapper) return null;

  const winW = typeof window !== 'undefined' ? window.innerWidth : 0;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 0;
  const key = `${totalPages}|${winW}|${winH}`;

  if (
    _layoutCache &&
    _layoutCache.key === key &&
    _layoutCache.firstWrapper === firstWrapper &&
    _layoutCache.secondWrapper === secondWrapper
  ) {
    return _layoutCache;
  }

  const pageBoxW = firstWrapper.offsetWidth;
  const pageBoxH = firstWrapper.offsetHeight;
  const containerOffsetW = container.offsetWidth;
  const containerOffsetH = container.offsetHeight;
  if (!(pageBoxW > 0) || !(pageBoxH > 0) || !(containerOffsetW > 0) || !(containerOffsetH > 0)) {
    return null;
  }

  const page0OffsetLeft = firstWrapper.offsetLeft;
  const page0OffsetTop = firstWrapper.offsetTop;
  const stepY = secondWrapper
    ? (secondWrapper.offsetTop - page0OffsetTop)
    : (pageBoxH + 32);

  if (!(stepY > 0)) return null;

  _layoutCache = {
    key,
    firstWrapper,
    secondWrapper,
    page0OffsetLeft,
    page0OffsetTop,
    pageBoxW,
    pageBoxH,
    stepY,
    containerOffsetW,
    containerOffsetH
  };
  return _layoutCache;
}

function _readViewportRectCached(resolvedVp, totalPages) {
  const winW = typeof window !== 'undefined' ? window.innerWidth : 0;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 0;
  const key = `${totalPages}|${winW}|${winH}`;
  if (_vpRectCache && _vpRectCache.key === key && _vpRectCache.vpEl === resolvedVp) {
    return _vpRectCache.rect;
  }
  const rect = resolvedVp.getBoundingClientRect();
  if (rect && rect.width > 0 && rect.height > 0) {
    _vpRectCache = { key, vpEl: resolvedVp, rect };
  }
  return rect;
}

function _buildScaledLayout(vpEl) {
  const pages = Array.isArray(state.pages) ? state.pages : [];
  if (pages.length === 0 || typeof document === 'undefined') return null;

  const resolvedVp = vpEl || document.getElementById('viewport');
  const container = document.getElementById('canvasContainer');
  if (!resolvedVp || !container) return null;

  const vpRect = _readViewportRectCached(resolvedVp, pages.length);
  const base = _readBaseLayoutMetrics(pages, container);
  if (!base) {
    return { vpRect, pages, scaled: null };
  }

  const isCssTransition = Boolean(container.classList?.contains?.('with-transition'));
  if (
    !isCssTransition &&
    vpRect &&
    Number.isFinite(viewport?.x) &&
    Number.isFinite(viewport?.y) &&
    Number.isFinite(viewport?.scale) &&
    viewport.scale > 0
  ) {
    const scale = viewport.scale;
    return {
      vpRect,
      pages,
      scaled: {
        originLeft: vpRect.left + viewport.x + base.page0OffsetLeft * scale,
        originTop: vpRect.top + viewport.y + base.page0OffsetTop * scale,
        stepY: base.stepY * scale,
        width: base.pageBoxW * scale,
        height: base.pageBoxH * scale
      }
    };
  }

  const containerRect = container.getBoundingClientRect();
  const fallbackScale = viewport?.scale || 1;
  const scaleX = containerRect.width > 0 ? (containerRect.width / base.containerOffsetW) : fallbackScale;
  const scaleY = containerRect.height > 0 ? (containerRect.height / base.containerOffsetH) : fallbackScale;
  if (!(scaleX > 0) || !(scaleY > 0)) {
    return { vpRect, pages, scaled: null };
  }

  return {
    vpRect,
    pages,
    scaled: {
      originLeft: containerRect.left + base.page0OffsetLeft * scaleX,
      originTop: containerRect.top + base.page0OffsetTop * scaleY,
      stepY: base.stepY * scaleY,
      width: base.pageBoxW * scaleX,
      height: base.pageBoxH * scaleY
    }
  };
}

/**
 * Snapshot O(1) del viewport e delle sole pagine visibili (`visibleIndices`, `visibleSet`, `rectByIndex`).
 * Ricade automaticamente su scan DOM completo se il layout CSS non è ancora disponibile.
 */
export function snapshotVisiblePageGeometry(vpEl = null) {
  const empty = {
    vpRect: null,
    rectByIndex: new Map(),
    visibleIndices: [],
    visibleSet: new Set(),
    layout: null
  };

  const info = _buildScaledLayout(vpEl);
  if (!info || !info.vpRect || info.pages.length === 0) return empty;

  const { vpRect, pages, scaled } = info;
  const rectByIndex = new Map();
  const visibleSet = new Set();

  if (scaled) {
    const { visibleIndices } = computeVisiblePageIndicesFromLayout({
      totalPages: pages.length,
      vpRect,
      originLeft: scaled.originLeft,
      originTop: scaled.originTop,
      stepY: scaled.stepY,
      pageWidth: scaled.width,
      pageHeight: scaled.height
    });
    for (let k = 0; k < visibleIndices.length; k++) {
      const i = visibleIndices[k];
      rectByIndex.set(i, computePageRectAtIndex(i, scaled));
      visibleSet.add(i);
    }
    return {
      vpRect,
      rectByIndex,
      visibleIndices,
      visibleSet,
      layout: scaled
    };
  }

  const visibleIndices = [];
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (!p || !p.wrapper) continue;
    const pRect = p.wrapper.getBoundingClientRect();
    rectByIndex.set(i, pRect);
    const vis = !(pRect.right < vpRect.left || pRect.left > vpRect.right ||
                  pRect.bottom < vpRect.top || pRect.top > vpRect.bottom);
    if (vis) {
      visibleIndices.push(i);
      visibleSet.add(i);
    }
  }
  return { vpRect, rectByIndex, visibleIndices, visibleSet, layout: null };
}

/**
 * Calcola in O(1) l'indice pagina stimato sotto il centro del viewport + rettangolo visibile,
 * per `getMostCenteredPage()` senza scansioni O(N) su quaderni lunghi.
 */
export function getVisiblePageCenterSearchData(vpEl = null) {
  const snap = snapshotVisiblePageGeometry(vpEl);
  if (!snap.vpRect) return null;

  let centerCandidateIndex = -1;
  if (snap.layout && snap.layout.stepY > 0 && state.pages.length > 0) {
    const vpCenterY = snap.vpRect.top + snap.vpRect.height / 2;
    centerCandidateIndex = Math.max(
      0,
      Math.min(
        state.pages.length - 1,
        Math.round((vpCenterY - snap.layout.originTop - snap.layout.height / 2) / snap.layout.stepY)
      )
    );
  }

  return {
    ...snap,
    centerCandidateIndex,
    getRectForIndex(idx) {
      const cached = snap.rectByIndex.get(idx);
      if (cached) return cached;
      if (snap.layout) {
        const rect = computePageRectAtIndex(idx, snap.layout);
        snap.rectByIndex.set(idx, rect);
        return rect;
      }
      const wrapper = state.pages[idx]?.wrapper;
      if (!wrapper) return null;
      const rect = wrapper.getBoundingClientRect();
      snap.rectByIndex.set(idx, rect);
      return rect;
    }
  };
}
