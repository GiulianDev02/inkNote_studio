/**
 * @module notebook/render/tiles/page-overview-cache
 *
 * Cache LRU a singolo bitmap per pagina (~0.42×–0.55× DPR) in stile OneNote:
 *   - Fornisce un'anteprima immediata a zoom ridotti (< 70%) e durante scrolling/momentum
 *     su pagine con molti tratti, evitando l'esplosione N_pagine × 20 tile dentro TileCache.
 *   - Supporta fallback `allowStale: true` (mostra la precedente anteprima leggermente
 *     obsoleta finché il Worker non termina il refresh, zero flash bianchi).
 *   - Supporta lo stamp incrementale in O(1) di un singolo tratto sopra `inkBitmap`.
 */

import { PAGE_WIDTH, PAGE_HEIGHT } from '../canvas-helpers.js';
import { createCanvasSurface, releaseCanvasSurface } from '../canvas-factory.js';
import { renderFullStroke } from '../stroke-renderer.js';
import { DEFAULT_SMOOTHING_ALGORITHM } from '../../tools/filters/post-smoothing.js';
import { ensurePageTileMeta } from './tile-cache.js';

const OVERVIEW_BUDGETS = Object.freeze({
  low: Object.freeze({ maxEntries: 48, maxPixels: 8_000_000, dpr: 0.42 }),
  balanced: Object.freeze({ maxEntries: 72, maxPixels: 14_000_000, dpr: 0.48 }),
  high: Object.freeze({ maxEntries: 100, maxPixels: 22_000_000, dpr: 0.55 })
});

const OVERVIEW_BUDGETS_IOS = Object.freeze({
  low: Object.freeze({ maxEntries: 36, maxPixels: 6_000_000, dpr: 0.36 }),
  balanced: Object.freeze({ maxEntries: 54, maxPixels: 10_000_000, dpr: 0.42 }),
  high: Object.freeze({ maxEntries: 72, maxPixels: 16_000_000, dpr: 0.48 })
});

const OVERVIEW_BUDGETS_ANDROID = Object.freeze({
  low: Object.freeze({ maxEntries: 36, maxPixels: 6_000_000, dpr: 0.42 }),
  balanced: Object.freeze({ maxEntries: 48, maxPixels: 9_000_000, dpr: 0.48 }),
  high: Object.freeze({ maxEntries: 60, maxPixels: 12_000_000, dpr: 0.52 })
});

const _overviewCache = new Map();
let _overviewPixels = 0;

export function getPageOverviewBudget(perfTier = 'balanced', isIOS = false, isAndroid = false) {
  const map = isIOS ? OVERVIEW_BUDGETS_IOS : (isAndroid ? OVERVIEW_BUDGETS_ANDROID : OVERVIEW_BUDGETS);
  return map[perfTier] || map.balanced;
}

export function getPageOverviewTargetDpr(perfTier = 'balanced', isIOS = false, isAndroid = false) {
  return getPageOverviewBudget(perfTier, isIOS, isAndroid).dpr;
}

function _releaseOverviewEntry(entry) {
  if (!entry) return;
  if (entry.pixels) {
    _overviewPixels = Math.max(0, _overviewPixels - entry.pixels);
    entry.pixels = 0;
  }
  if (entry.inkBitmap) {
    releaseCanvasSurface(entry.inkBitmap);
    entry.inkBitmap = null;
  }
  if (entry.hlBitmap) {
    releaseCanvasSurface(entry.hlBitmap);
    entry.hlBitmap = null;
  }
  if (entry._staleView) {
    entry._staleView = null;
  }
}

function _isOverviewEntrySurfaceValid(entry) {
  if (!entry) return false;
  if (entry.empty) return true;
  if (entry.inkBitmap && (entry.inkBitmap.width === 0 || entry.inkBitmap.height === 0)) {
    return false;
  }
  if (entry.hlBitmap && (entry.hlBitmap.width === 0 || entry.hlBitmap.height === 0)) {
    return false;
  }
  return Boolean(entry.inkBitmap || entry.hlBitmap);
}

function _evictOverviewToBudget(incomingPixels, perfTier = 'balanced', isIOS = false, protectedPageKey = null, isAndroid = false) {
  const { maxEntries, maxPixels } = getPageOverviewBudget(perfTier, isIOS, isAndroid);
  while (
    _overviewCache.size > 0 &&
    (_overviewCache.size >= maxEntries || _overviewPixels + incomingPixels > maxPixels)
  ) {
    let evictKey = null;
    let firstKey = null;
    for (const [k, entry] of _overviewCache.entries()) {
      if (firstKey === null) firstKey = k;
      if (!protectedPageKey || !entry || entry.pageKey !== protectedPageKey) {
        evictKey = k;
        break;
      }
    }
    const chosen = evictKey || firstKey;
    if (!chosen) break;
    const oldEntry = _overviewCache.get(chosen);
    _overviewCache.delete(chosen);
    _releaseOverviewEntry(oldEntry);
  }
}

export function getCachedPageOverview(pageData, inkDark, { allowStale = true } = {}) {
  const meta = ensurePageTileMeta(pageData);
  if (!meta) return null;
  const entry = _overviewCache.get(meta.pageKey);
  if (!entry) return null;
  if (entry.inkDark !== !!inkDark || !_isOverviewEntrySurfaceValid(entry)) {
    return null;
  }
  const exact = entry.pageRev === meta.pageRev && entry.overviewVersion === (meta.overviewVersion || 1);
  if (!exact && !allowStale) {
    return null;
  }
  _overviewCache.delete(meta.pageKey);
  _overviewCache.set(meta.pageKey, entry);
  if (exact) return entry;
  if (!entry._staleView) {
    Object.defineProperty(entry, '_staleView', {
      value: Object.create(entry, {
        isStale: { value: true, enumerable: true }
      }),
      writable: true,
      configurable: true,
      enumerable: false
    });
  }
  return entry._staleView;
}

export function shouldRenderPageOverviewInWorker(pageData, inkDark) {
  if (!pageData || !Array.isArray(pageData.strokes) || pageData.strokes.length === 0) {
    return false;
  }
  const exact = getCachedPageOverview(pageData, inkDark, { allowStale: false });
  return !exact;
}

export function installCachedPageOverview(
  pageData,
  {
    dpr,
    inkDark,
    pageRev,
    overviewVersion = 1,
    inkBitmap = null,
    hlBitmap = null,
    hlLayerAlpha = 0,
    empty = false
  },
  perfTier = 'balanced',
  isIOS = false,
  isAndroid = false
) {
  const meta = ensurePageTileMeta(pageData);
  const currentOv = meta ? (meta.overviewVersion || 1) : -1;
  if (!meta || meta.pageRev !== pageRev || currentOv !== overviewVersion) {
    if (inkBitmap) releaseCanvasSurface(inkBitmap);
    if (hlBitmap) releaseCanvasSurface(hlBitmap);
    return null;
  }

  const pxW = Math.max(1, Math.round(PAGE_WIDTH * dpr));
  const pxH = Math.max(1, Math.round(PAGE_HEIGHT * dpr));
  const pixels = empty
    ? 0
    : ((inkBitmap ? pxW * pxH : 0) + (hlBitmap ? pxW * pxH : 0));

  const existing = _overviewCache.get(meta.pageKey);
  if (existing) {
    _overviewCache.delete(meta.pageKey);
    _releaseOverviewEntry(existing);
  }

  _evictOverviewToBudget(pixels, perfTier, isIOS, meta.pageKey, isAndroid);

  const entry = {
    pageKey: meta.pageKey,
    dpr,
    pxW,
    pxH,
    pixels,
    inkDark: !!inkDark,
    pageRev,
    overviewVersion,
    empty: Boolean(empty || (!inkBitmap && !hlBitmap)),
    inkBitmap: empty ? null : inkBitmap,
    hlBitmap: empty ? null : hlBitmap,
    hlLayerAlpha: hlBitmap ? (Number.isFinite(hlLayerAlpha) ? hlLayerAlpha : 0.35) : 0
  };

  _overviewCache.set(meta.pageKey, entry);
  _overviewPixels += pixels;
  return entry;
}

/**
 * Aggiorna in O(1) l'overview esistente della pagina stampandovi il singolo nuovo
 * tratto (evitando il rebuild dell'intera pagina), solo se l'overview era già aggiornato.
 */
export function stampStrokeOntoCachedPageOverview(
  pageData,
  stroke,
  {
    inkDark = false,
    perfTier = 'balanced',
    isIOS = false,
    isAndroid = false,
    renderContext = null,
    expectedOverviewVersion = null,
    createSurface = createCanvasSurface
  } = {}
) {
  if (!pageData || !stroke || stroke.tool === 'highlighter') return false;
  const meta = ensurePageTileMeta(pageData);
  if (!meta) return false;
  const entry = _overviewCache.get(meta.pageKey);
  if (!entry || entry.inkDark !== !!inkDark || !_isOverviewEntrySurfaceValid(entry)) {
    return false;
  }
  const targetVer = expectedOverviewVersion != null ? expectedOverviewVersion : (meta.overviewVersion || 1);
  if (entry.pageRev !== meta.pageRev || entry.overviewVersion !== targetVer) {
    return false;
  }

  const canMutateInPlace =
    createSurface === createCanvasSurface &&
    !entry.empty &&
    entry.inkBitmap &&
    typeof entry.inkBitmap.getContext === 'function' &&
    entry.inkBitmap.width === entry.pxW &&
    entry.inkBitmap.height === entry.pxH;
  const surface = canMutateInPlace ? entry.inkBitmap : createSurface(entry.pxW, entry.pxH);
  if (!surface) return false;
  const sctx = surface.getContext?.('2d');
  if (!sctx) {
    if (!canMutateInPlace) releaseCanvasSurface(surface);
    return false;
  }

  try {
    sctx.save();
    if (!canMutateInPlace) {
      sctx.setTransform(1, 0, 0, 1, 0, 0);
      sctx.clearRect(0, 0, entry.pxW, entry.pxH);
      if (!entry.empty && entry.inkBitmap) {
        sctx.drawImage(entry.inkBitmap, 0, 0, entry.pxW, entry.pxH);
      }
    }
    sctx.setTransform(entry.dpr, 0, 0, entry.dpr, 0, 0);
    const baseOpts = renderContext
      ? {
          platformFamily: renderContext.platformFamily || 'desktop',
          defaultSmoothing: renderContext.defaultSmoothing != null ? renderContext.defaultSmoothing : 0,
          defaultSmoothingAlgorithm: renderContext.defaultSmoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM,
          physicalDensityRatio: renderContext.physicalDensityRatio ?? null,
          diagonalWobbleStrength: renderContext.diagonalWobbleStrength,
          legacySmoothingStrength: renderContext.legacySmoothingStrength,
          widthSmoothingStrength: renderContext.widthSmoothingStrength,
          caps: renderContext.caps || null,
          renderDpr: entry.dpr,
          ...(renderContext.inkPipeline
            ? {
                enablePostSmoothing: renderContext.inkPipeline.enablePostSmoothing !== false,
                enableZoomOutPostSmoothing: renderContext.inkPipeline.enableZoomOutPostSmoothing !== false,
                enableDiagonalWobbleFilter: renderContext.inkPipeline.enableDiagonalWobbleFilter === true,
                enableWidthSmoothing: renderContext.inkPipeline.enableWidthSmoothing !== false,
                useQuadCircleFill: Boolean(renderContext.inkPipeline.useQuadCircleFill),
                enableDynamicEntryTaper: Boolean(renderContext.inkPipeline.enableDynamicEntryTaper),
                disableVisualFilters: Boolean(renderContext.inkPipeline.disableVisualFilters)
              }
            : {})
        }
      : { renderDpr: entry.dpr };

    renderFullStroke(sctx, stroke, !!inkDark, null, baseOpts);
    sctx.restore();
  } catch {
    try { sctx.restore(); } catch {}
    if (!canMutateInPlace) releaseCanvasSurface(surface);
    return false;
  }

  const newPixels = (entry.pxW * entry.pxH) + (entry.hlBitmap ? entry.pxW * entry.pxH : 0);
  const deltaPixels = newPixels - (entry.pixels || 0);
  _overviewCache.delete(meta.pageKey);
  if (deltaPixels > 0) {
    _evictOverviewToBudget(deltaPixels, perfTier, isIOS, meta.pageKey, isAndroid);
  }
  if (entry.inkBitmap && entry.inkBitmap !== surface) {
    releaseCanvasSurface(entry.inkBitmap);
  }
  entry.inkBitmap = surface;
  entry.empty = false;
  entry.overviewVersion = meta.overviewVersion || 1;
  entry.pixels = newPixels;
  _overviewPixels = Math.max(0, _overviewPixels + deltaPixels);
  _overviewCache.set(meta.pageKey, entry);
  return true;
}

export function blitCachedPageOverviewOntoContext(ctx, entry, inkDark) {
  if (!ctx || !entry || entry.empty) return;
  if (entry.hlBitmap && entry.hlLayerAlpha > 0) {
    ctx.save();
    ctx.globalCompositeOperation = inkDark ? 'screen' : 'multiply';
    ctx.globalAlpha = entry.hlLayerAlpha;
    ctx.drawImage(entry.hlBitmap, 0, 0, PAGE_WIDTH, PAGE_HEIGHT);
    ctx.restore();
  }
  if (entry.inkBitmap) {
    ctx.drawImage(entry.inkBitmap, 0, 0, PAGE_WIDTH, PAGE_HEIGHT);
  }
}

export function invalidatePageOverview(pageData) {
  const meta = ensurePageTileMeta(pageData);
  if (!meta) return false;
  const old = _overviewCache.get(meta.pageKey);
  if (!old) return false;
  _overviewCache.delete(meta.pageKey);
  _releaseOverviewEntry(old);
  return true;
}

export function clearPageOverviewCache() {
  for (const entry of _overviewCache.values()) {
    _releaseOverviewEntry(entry);
  }
  _overviewCache.clear();
  _overviewPixels = 0;
}

export function getPageOverviewCacheStats() {
  return {
    entries: _overviewCache.size,
    totalPixels: _overviewPixels
  };
}
