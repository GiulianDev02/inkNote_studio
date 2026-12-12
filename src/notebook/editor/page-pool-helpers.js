/**
 * @module features/editor/page-pool-helpers
 *
 * Logica pura per il dimensionamento della risoluzione canvas basata su DPR dello
 * schermo e fascia prestazionale del dispositivo (`perfTier`), indipendente dallo zoom,
 * e per la gestione degli slot nel pool.
 */

import { getTierPipelineConfig } from '../platform/profiles/capabilities.js';

export const ZOOM_OUT_MAX_POOL_SLOTS = 24;

/**
 * Calcola il DPR base della pagina in funzione esclusivamente della risoluzione fisica
 * dello schermo (`deviceDpr`) e della fascia hardware calcolata all'avvio (`perfTier`),
 * restando invariato durante pan e zoom (la nitidezza oltre il 125% è affidata a `hdCanvas`,
 * mentre la panoramica sotto il 72% usa `OverviewCompositor` + tile `lod0`).
 */
export function computePoolTargetDpr({
  deviceDpr = 1,
  perfTier = 'balanced',
  maxRenderDpr = 4,
  isIOS = false,
  pageWidth = 794,
  pageHeight = 1123,
  maxCanvasPixels = 13_500_000
} = {}) {
  const safeDeviceDpr = Math.max(1, Number.isFinite(deviceDpr) ? deviceDpr : 1);
  const tierCfg = getTierPipelineConfig({ perfTier, deviceDpr: safeDeviceDpr, isIOS });
  let dpr = Math.min(tierCfg.basePageDpr, Number.isFinite(maxRenderDpr) ? maxRenderDpr : 4);
  if (isIOS && pageWidth > 0 && pageHeight > 0 && maxCanvasPixels > 0) {
    const safeMaxDpr = Math.sqrt(maxCanvasPixels / (pageWidth * pageHeight));
    dpr = Math.min(dpr, safeMaxDpr);
  }
  return Math.max(1, Math.round(dpr * 100) / 100);
}

/**
 * Calcola il DPR del canvas overlay della slot (di default 1.0x su desktop/Android e
 * limitato per fascia su iOS) senza riallocazioni dipendenti dallo zoom.
 */
export function computePoolOverlayDpr({
  pageDpr = 1,
  maxOverlayDpr = 1.0
} = {}) {
  const safePageDpr = Math.max(1, Number.isFinite(pageDpr) ? pageDpr : 1);
  const safeMax = Math.max(0.75, Number.isFinite(maxOverlayDpr) ? maxOverlayDpr : 1.0);
  return Math.round(Math.min(safePageDpr, safeMax) * 100) / 100;
}

/**
 * Determina gli indici pagina da mantenere nel pool e la dimensione target degli slot.
 * Include sempre l'intorno `[activeIndex - poolRadius .. activeIndex + poolRadius]`
 * più tutte le pagine attualmente visibili nel viewport (fino a `maxSlots`).
 */
export function computeNeededPoolPages({
  totalPages = 0,
  activeIndex = 0,
  visibleIndices = [],
  poolRadius = 2,
  minSlots = 5,
  maxSlots = ZOOM_OUT_MAX_POOL_SLOTS
} = {}) {
  if (!(totalPages > 0)) {
    return { neededIndices: [], targetSlotCount: minSlots };
  }

  const safeActive = Math.max(0, Math.min(totalPages - 1, activeIndex | 0));
  const lo = Math.max(0, safeActive - poolRadius);
  const hi = Math.min(totalPages - 1, safeActive + poolRadius);

  const visibleSet = new Set();
  if (Array.isArray(visibleIndices)) {
    for (let i = 0; i < visibleIndices.length; i++) {
      const idx = visibleIndices[i] | 0;
      if (idx >= 0 && idx < totalPages) visibleSet.add(idx);
    }
  }

  const candidateSet = new Set(visibleSet);
  for (let i = lo; i <= hi; i++) {
    candidateSet.add(i);
  }

  const sorted = Array.from(candidateSet).sort((a, b) => {
    const aVis = visibleSet.has(a) ? 0 : 1;
    const bVis = visibleSet.has(b) ? 0 : 1;
    if (aVis !== bVis) return aVis - bVis;
    const da = Math.abs(a - safeActive);
    const db = Math.abs(b - safeActive);
    if (da !== db) return da - db;
    return a - b;
  });

  const cap = Math.max(minSlots, maxSlots);
  const neededIndices = sorted.slice(0, cap);
  const targetSlotCount = Math.min(cap, Math.max(minSlots, neededIndices.length));

  return {
    neededIndices,
    targetSlotCount
  };
}

/**
 * Calcola in O(1) il rettangolo schermo (stile `DOMRect`) della pagina `index`
 * a partire dai parametri uniformi del layout verticale (`originLeft`, `originTop`, `stepY`, `width`, `height`).
 */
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

/**
 * Calcola in O(1) l'intervallo `[firstIndex..lastIndex]` e la lista delle sole pagine
 * il cui bounding box interseca `vpRect`, evitando cicli `getBoundingClientRect()` su 100+ pagine.
 */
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
