/**
 * @module notebook/render/tiles/tile-math
 *
 * Logica pura (zero DOM) per la griglia di tile logiche 256×256 in coordinate
 * pagina A4 (794×1123), calcolo DPR adattivo a zoom e performance tier,
 * ordinamento dal centro del viewport e prefetch 1-tile di adiacenza.
 */

import { PAGE_WIDTH, PAGE_HEIGHT } from '../canvas-helpers.js';

export const TILE_SIZE = 256;

export const TILE_LOD_OVERVIEW_DPR = 0.5;
export const TILE_LOD_BANDS = Object.freeze(['lod0', 'lod1', 'lod2']);

// Passi multipli di 0.25 (e 0.5 oltre 2.0): garantiscono che `256 * tileDpr`
// sia sempre un intero esatto sui bordi interni della griglia (zero cuciture).
export const TILE_DPR_STEPS = Object.freeze([
  0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0
]);

export const TIER_MAX_TILE_DPR = Object.freeze({
  low: 3.0,
  balanced: 3.5,
  high: 4.5
});

/**
 * Classifica un DPR tile nella banda piramidale MIP/LOD:
 *   - `'lod0'`: panoramic/overview (`<= 0.625`, tipicamente 0.5x = 128×128px per tile)
 *   - `'lod1'`: zoom standard (`0.75x..1.5x`)
 *   - `'lod2'`: zoom HD (`>= 1.75x`)
 */
export function resolveTileLodBand(dpr) {
  if (!(dpr > 0)) return 'lod1';
  if (dpr <= 0.625) return 'lod0';
  if (dpr <= 1.625) return 'lod1';
  return 'lod2';
}

export function getTileLodFallbackOrder(targetBand) {
  if (targetBand === 'lod0') return ['lod0', 'lod1', 'lod2'];
  if (targetBand === 'lod1') return ['lod1', 'lod2', 'lod0'];
  return ['lod2', 'lod1', 'lod0'];
}

/**
 * Quantizza il DPR richiesto su uno step discreto sicuro in `[0.5 .. maxDpr]`.
 */
export function quantizeTileDpr(rawDpr, maxDpr = 5.0) {
  const safeMax = Math.max(0.5, Number.isFinite(maxDpr) ? maxDpr : 5.0);
  const clamped = Math.max(0.5, Math.min(safeMax, Number.isFinite(rawDpr) ? rawDpr : 1.0));
  let best = TILE_DPR_STEPS[0];
  let bestDist = Infinity;
  for (let i = 0; i < TILE_DPR_STEPS.length; i++) {
    const step = TILE_DPR_STEPS[i];
    if (step > safeMax + 1e-6) break;
    const dist = Math.abs(step - clamped);
    if (dist < bestDist || (dist === bestDist && step > best)) {
      bestDist = dist;
      best = step;
    }
  }
  return best;
}

/**
 * Calcola il DPR target delle tile in funzione di zoom, DPR schermo, tier device
 * e limiti del profilo piattaforma.
 */
export function computeAdaptiveTileDpr({
  scale = 1,
  deviceDpr = 1,
  perfTier = 'balanced',
  maxRenderDpr = 5.0,
  maxZoomDpr = 5.5
} = {}) {
  const safeScale = (Number.isFinite(scale) && scale > 0) ? scale : 1;
  const safeDeviceDpr = Math.max(1, Number.isFinite(deviceDpr) ? deviceDpr : 1);
  const tierCap = TIER_MAX_TILE_DPR[perfTier] || TIER_MAX_TILE_DPR.balanced;
  const effectiveMax = Math.max(
    1.0,
    Math.min(
      Number.isFinite(maxRenderDpr) ? maxRenderDpr : 5.0,
      Number.isFinite(maxZoomDpr) ? maxZoomDpr : 5.5,
      tierCap
    )
  );

  if (safeDeviceDpr < 2.0) {
    if (safeScale < 0.85) {
      const factor = Math.max(0.42, Math.min(1, safeScale * 1.35));
      const downscaled = Math.min(safeDeviceDpr, Math.max(0.5, safeDeviceDpr * factor));
      return quantizeTileDpr(downscaled, effectiveMax);
    }
  } else if (safeScale < 0.92) {
    const zoomSlope = safeDeviceDpr >= 2.5 ? 1.08 : 1.18;
    const factor = Math.max(0.42, Math.min(1, safeScale * zoomSlope));
    const downscaled = Math.min(safeDeviceDpr, Math.max(0.5, safeDeviceDpr * factor));
    return quantizeTileDpr(downscaled, effectiveMax);
  }

  const ideal = safeDeviceDpr * Math.max(1, safeScale);
  return quantizeTileDpr(ideal, effectiveMax);
}

/**
 * Determina se una tile già in cache è abbastanza nitida per essere blitted a `targetDpr`
 * senza doverla ri-rasterizzare subito.
 */
export function isTileDprCompatible(cachedDpr, targetDpr, { allowHigher = true } = {}) {
  if (!(cachedDpr > 0) || !(targetDpr > 0)) return false;
  if (cachedDpr < targetDpr * 0.86) return false;
  if (!allowHigher && cachedDpr > targetDpr * 1.45) return false;
  return true;
}

export function getTileGridDimensions(
  pageWidth = PAGE_WIDTH,
  pageHeight = PAGE_HEIGHT,
  tileSize = TILE_SIZE
) {
  const safeW = Math.max(1, pageWidth || PAGE_WIDTH);
  const safeH = Math.max(1, pageHeight || PAGE_HEIGHT);
  const safeTile = Math.max(32, tileSize | 0 || TILE_SIZE);
  return {
    cols: Math.ceil(safeW / safeTile),
    rows: Math.ceil(safeH / safeTile),
    tileSize: safeTile
  };
}

/**
 * Restituisce i bound logici di pagina della tile `(tx, ty)`.
 */
export function getTileBounds(
  tx,
  ty,
  pageWidth = PAGE_WIDTH,
  pageHeight = PAGE_HEIGHT,
  tileSize = TILE_SIZE
) {
  const { cols, rows, tileSize: ts } = getTileGridDimensions(pageWidth, pageHeight, tileSize);
  if (tx < 0 || tx >= cols || ty < 0 || ty >= rows) return null;
  const x = tx * ts;
  const y = ty * ts;
  const maxX = Math.min(pageWidth, x + ts);
  const maxY = Math.min(pageHeight, y + ts);
  const w = maxX - x;
  const h = maxY - y;
  if (w <= 0 || h <= 0) return null;
  return {
    tx,
    ty,
    key: `${tx}:${ty}`,
    x,
    y,
    w,
    h,
    minX: x,
    minY: y,
    maxX,
    maxY
  };
}

function _normalizeRect(rect, pageWidth, pageHeight) {
  if (!rect) {
    return { minX: 0, minY: 0, maxX: pageWidth, maxY: pageHeight };
  }
  const minX = rect.minX != null ? rect.minX : (rect.x != null ? rect.x : 0);
  const minY = rect.minY != null ? rect.minY : (rect.y != null ? rect.y : 0);
  const maxX = rect.maxX != null ? rect.maxX : (minX + (rect.w != null ? rect.w : (rect.width != null ? rect.width : pageWidth)));
  const maxY = rect.maxY != null ? rect.maxY : (minY + (rect.h != null ? rect.h : (rect.height != null ? rect.height : pageHeight)));
  const cMinX = Math.max(0, Math.min(pageWidth, minX));
  const cMinY = Math.max(0, Math.min(pageHeight, minY));
  const cMaxX = Math.max(0, Math.min(pageWidth, maxX));
  const cMaxY = Math.max(0, Math.min(pageHeight, maxY));
  if (cMaxX <= cMinX || cMaxY <= cMinY) return null;
  return { minX: cMinX, minY: cMinY, maxX: cMaxX, maxY: cMaxY };
}

/**
 * Restituisce tutte le tile della griglia che intersecano `rect` (o l'intera pagina se `rect` è nullo).
 */
export function getTilesIntersectingRect(
  rect,
  pageWidth = PAGE_WIDTH,
  pageHeight = PAGE_HEIGHT,
  tileSize = TILE_SIZE
) {
  const norm = _normalizeRect(rect, pageWidth, pageHeight);
  if (!norm) return [];
  const { cols, rows, tileSize: ts } = getTileGridDimensions(pageWidth, pageHeight, tileSize);
  const tx0 = Math.max(0, Math.floor(norm.minX / ts));
  const tx1 = Math.min(cols - 1, Math.floor(Math.max(norm.minX, norm.maxX - 1e-4) / ts));
  const ty0 = Math.max(0, Math.floor(norm.minY / ts));
  const ty1 = Math.min(rows - 1, Math.floor(Math.max(norm.minY, norm.maxY - 1e-4) / ts));

  const out = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const b = getTileBounds(tx, ty, pageWidth, pageHeight, ts);
      if (b) out.push(b);
    }
  }
  return out;
}

/**
 * Pianifica le tile visibili + anello di prefetch 1-tile intorno al viewport,
 * ordinate dal centro verso l'esterno per massimizzare la reattività percettiva.
 */
export function planVisibleTiles({
  visibleRect = null,
  scale = 1,
  deviceDpr = 1,
  perfTier = 'balanced',
  maxRenderDpr = 5.0,
  maxZoomDpr = 5.5,
  pageWidth = PAGE_WIDTH,
  pageHeight = PAGE_HEIGHT,
  tileSize = TILE_SIZE,
  includePrefetchRing = true
} = {}) {
  const targetDpr = computeAdaptiveTileDpr({
    scale,
    deviceDpr,
    perfTier,
    maxRenderDpr,
    maxZoomDpr
  });

  const vis = _normalizeRect(visibleRect, pageWidth, pageHeight);
  if (!vis) {
    return { targetDpr, visibleTiles: [], prefetchTiles: [], allTiles: [] };
  }

  const cx = (vis.minX + vis.maxX) * 0.5;
  const cy = (vis.minY + vis.maxY) * 0.5;
  const sortByCenter = (a, b) => {
    const ax = a.x + a.w * 0.5 - cx;
    const ay = a.y + a.h * 0.5 - cy;
    const bx = b.x + b.w * 0.5 - cx;
    const by = b.y + b.h * 0.5 - cy;
    return (ax * ax + ay * ay) - (bx * bx + by * by);
  };

  const visibleTiles = getTilesIntersectingRect(vis, pageWidth, pageHeight, tileSize);
  visibleTiles.sort(sortByCenter);

  if (!includePrefetchRing) {
    return {
      targetDpr,
      visibleTiles,
      prefetchTiles: [],
      allTiles: visibleTiles
    };
  }

  const visKeys = new Set();
  for (let i = 0; i < visibleTiles.length; i++) {
    visKeys.add(visibleTiles[i].key);
  }

  const ringRect = {
    minX: Math.max(0, vis.minX - tileSize),
    minY: Math.max(0, vis.minY - tileSize),
    maxX: Math.min(pageWidth, vis.maxX + tileSize),
    maxY: Math.min(pageHeight, vis.maxY + tileSize)
  };
  const ringAll = getTilesIntersectingRect(ringRect, pageWidth, pageHeight, tileSize);
  const prefetchTiles = [];
  for (let i = 0; i < ringAll.length; i++) {
    if (!visKeys.has(ringAll[i].key)) {
      prefetchTiles.push(ringAll[i]);
    }
  }
  prefetchTiles.sort(sortByCenter);

  return {
    targetDpr,
    visibleTiles,
    prefetchTiles,
    allTiles: visibleTiles.concat(prefetchTiles)
  };
}
