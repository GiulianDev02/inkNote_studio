/**
 * @module notebook/ink-engine/tile-cache
 *
 * Cache LRU a tile logiche 256×256 con budget VRAM adattivo al `perfTier`,
 * tracciamento chirurgico delle revisioni per singola tile e smaltimento sicuro
 * di `ImageBitmap` / `<canvas>` alla rimozione o evacuazione.
 */

import { getRawStrokeBBox, setNonEnumerable } from '../render/stroke-geometry.js';
import { PAGE_WIDTH, PAGE_HEIGHT, sliderToBaseSize } from '../render/canvas-helpers.js';
import { releaseCanvasSurface } from '../render/canvas-factory.js';
import {
  TILE_SIZE,
  getTilesIntersectingRect,
  isTileDprCompatible
} from './tile-math.js';

const TILE_BUDGETS = Object.freeze({
  low: Object.freeze({ maxEntries: 140, maxPixels: 20_000_000 }),
  balanced: Object.freeze({ maxEntries: 260, maxPixels: 40_000_000 }),
  high: Object.freeze({ maxEntries: 420, maxPixels: 64_000_000 })
});

const _pageFallbackIds = new WeakMap();
let _nextPageSeq = 1;

// LRU globale in ordine di inserimento/touch su Map (`keys().next()` = più vecchio)
const _cache = new Map();
let _totalPixels = 0;

function _resolvePageKey(pageData) {
  if (!pageData || typeof pageData !== 'object') return null;
  if (typeof pageData.pageId === 'string' && pageData.pageId) {
    return pageData.pageId;
  }
  let id = _pageFallbackIds.get(pageData);
  if (!id) {
    id = `__anon_page_${_nextPageSeq++}`;
    _pageFallbackIds.set(pageData, id);
  }
  return id;
}

function _buildEntryKey(pageKey, tx, ty) {
  return `${pageKey}|${tx}|${ty}`;
}

function _releaseEntrySurfaces(entry) {
  if (!entry) return;
  if (entry.pixels) {
    _totalPixels = Math.max(0, _totalPixels - entry.pixels);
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
}

export function getTileCacheBudget(perfTier = 'balanced') {
  return TILE_BUDGETS[perfTier] || TILE_BUDGETS.balanced;
}

function _evictToBudget(incomingPixels, perfTier = 'balanced') {
  const { maxEntries, maxPixels } = getTileCacheBudget(perfTier);
  while (
    _cache.size > 0 &&
    (_cache.size >= maxEntries || _totalPixels + incomingPixels > maxPixels)
  ) {
    const oldestKey = _cache.keys().next().value;
    const oldEntry = _cache.get(oldestKey);
    _cache.delete(oldestKey);
    _releaseEntrySurfaces(oldEntry);
  }
}

/**
 * Sincronizza e restituisce i metadati di revisione della pagina.
 * Rileva automaticamente eventuali sostituzioni dell'array `pageData.strokes`
 * (es. Undo/Redo/Pulisci) anche se il caller non ha invalidato esplicitamente.
 */
export function ensurePageTileMeta(pageData) {
  if (!pageData || typeof pageData !== 'object') return null;
  const pageKey = _resolvePageKey(pageData);
  const strokes = Array.isArray(pageData.strokes) ? pageData.strokes : null;
  const strokesLen = strokes ? strokes.length : 0;

  let meta = pageData._tileMeta;
  if (!meta || meta.pageKey !== pageKey) {
    meta = {
      pageKey,
      pageRev: 1,
      tileRevs: Object.create(null),
      strokesRef: strokes,
      strokesLen
    };
    setNonEnumerable(pageData, '_tileMeta', meta);
    return meta;
  }

  if (meta.strokesRef !== strokes || strokesLen !== meta.strokesLen) {
    meta.pageRev++;
    meta.tileRevs = Object.create(null);
    meta.strokesRef = strokes;
    meta.strokesLen = strokesLen;
  }
  return meta;
}

export function syncPageTileStrokesTracking(pageData) {
  if (!pageData || typeof pageData !== 'object') return;
  const meta = ensurePageTileMeta(pageData);
  if (!meta) return;
  meta.strokesRef = Array.isArray(pageData.strokes) ? pageData.strokes : null;
  meta.strokesLen = meta.strokesRef ? meta.strokesRef.length : 0;
}

export function getTileRevisionTokens(pageData, tx, ty) {
  const meta = ensurePageTileMeta(pageData);
  if (!meta) return { pageRev: 0, tileRev: 0 };
  const tileKey = `${tx}:${ty}`;
  return {
    pageRev: meta.pageRev,
    tileRev: meta.tileRevs[tileKey] || 0
  };
}

/**
 * Invalida tutte le tile (intera pagina) oppure le sole tile che intersecano `rect`.
 */
export function invalidatePageTiles(pageData, rect = null) {
  if (!pageData || typeof pageData !== 'object') return 0;
  const meta = ensurePageTileMeta(pageData);
  if (!meta) return 0;

  if (!rect) {
    meta.pageRev++;
    meta.tileRevs = Object.create(null);
    meta.strokesRef = Array.isArray(pageData.strokes) ? pageData.strokes : null;
    meta.strokesLen = meta.strokesRef ? meta.strokesRef.length : 0;
    const prefix = `${meta.pageKey}|`;
    let dropped = 0;
    for (const [k, entry] of _cache.entries()) {
      if (k.startsWith(prefix)) {
        _cache.delete(k);
        _releaseEntrySurfaces(entry);
        dropped++;
      }
    }
    return dropped;
  }

  const touched = getTilesIntersectingRect(rect, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
  for (let i = 0; i < touched.length; i++) {
    const t = touched[i];
    meta.tileRevs[t.key] = (meta.tileRevs[t.key] || 0) + 1;
    const cacheKey = _buildEntryKey(meta.pageKey, t.tx, t.ty);
    const old = _cache.get(cacheKey);
    if (old) {
      _cache.delete(cacheKey);
      _releaseEntrySurfaces(old);
    }
  }
  meta.strokesRef = Array.isArray(pageData.strokes) ? pageData.strokes : null;
  meta.strokesLen = meta.strokesRef ? meta.strokesRef.length : 0;
  return touched.length;
}

/**
 * Invalida chirurgicamente le sole tile toccate da un singolo tratto (1–4 tile tipicamente).
 */
export function invalidateTilesForStroke(pageData, stroke, extraPad = 0) {
  if (!pageData || !stroke) return 0;
  const raw = getRawStrokeBBox(stroke);
  if (!raw) return invalidatePageTiles(pageData, null);
  const baseSize = sliderToBaseSize(stroke.size);
  const pad = Math.max(
    extraPad,
    stroke.tool === 'highlighter'
      ? Math.ceil(baseSize * 2.8 + 12)
      : Math.ceil(baseSize * 2.4 + 14)
  );
  return invalidatePageTiles(pageData, {
    minX: raw.minX - pad,
    minY: raw.minY - pad,
    maxX: raw.maxX + pad,
    maxY: raw.maxY + pad
  });
}

function _isEntrySurfaceValid(entry) {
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

/**
 * Cerca una tile in cache per `(pageData, tx, ty)` alla revisione corrente e `inkDark`.
 * Se `allowFallbackDpr = true`, ritorna anche una tile a DPR diverso quando serve
 * un preview istantaneo durante zoom/pan prima che il Worker completi il nuovo DPR.
 */
export function getCachedTile(
  pageData,
  tx,
  ty,
  targetDpr,
  inkDark,
  { allowFallbackDpr = false, allowHigherDpr = true } = {}
) {
  const meta = ensurePageTileMeta(pageData);
  if (!meta) return null;
  const cacheKey = _buildEntryKey(meta.pageKey, tx, ty);
  const entry = _cache.get(cacheKey);
  if (!entry) return null;

  const expectedTileRev = meta.tileRevs[`${tx}:${ty}`] || 0;
  if (entry.pageRev !== meta.pageRev || entry.tileRev !== expectedTileRev) {
    _cache.delete(cacheKey);
    _releaseEntrySurfaces(entry);
    return null;
  }
  if (entry.inkDark !== !!inkDark) {
    return null;
  }
  if (!_isEntrySurfaceValid(entry)) {
    _cache.delete(cacheKey);
    _releaseEntrySurfaces(entry);
    return null;
  }

  const exactMatch = entry.empty || isTileDprCompatible(entry.dpr, targetDpr, { allowHigher: allowHigherDpr });
  if (!exactMatch && !allowFallbackDpr) {
    return null;
  }

  // LRU touch O(1)
  _cache.delete(cacheKey);
  _cache.set(cacheKey, entry);

  return exactMatch ? entry : { ...entry, isFallbackDpr: true };
}

export function shouldRenderTileInWorker(pageData, tx, ty, targetDpr, inkDark) {
  const exact = getCachedTile(pageData, tx, ty, targetDpr, inkDark, {
    allowFallbackDpr: false,
    allowHigherDpr: false
  });
  return !exact;
}

/**
 * Installa in cache una tile rasterizzata (vuota o con `inkBitmap`/`hlBitmap`),
 * verificando che la revisione della tile non sia cambiata nel frattempo.
 */
export function installCachedTile(
  pageData,
  {
    tx,
    ty,
    x,
    y,
    w,
    h,
    dpr,
    inkDark,
    pageRev,
    tileRev,
    inkBitmap = null,
    hlBitmap = null,
    hlLayerAlpha = 0,
    empty = false
  },
  perfTier = 'balanced'
) {
  const meta = ensurePageTileMeta(pageData);
  const expectedTileRev = meta ? (meta.tileRevs[`${tx}:${ty}`] || 0) : -1;
  if (!meta || meta.pageRev !== pageRev || expectedTileRev !== tileRev) {
    if (inkBitmap) releaseCanvasSurface(inkBitmap);
    if (hlBitmap) releaseCanvasSurface(hlBitmap);
    return null;
  }

  const pxW = Math.max(1, Math.round(w * dpr));
  const pxH = Math.max(1, Math.round(h * dpr));
  const pixels = empty
    ? 0
    : ((inkBitmap ? pxW * pxH : 0) + (hlBitmap ? pxW * pxH : 0));

  const cacheKey = _buildEntryKey(meta.pageKey, tx, ty);
  const existing = _cache.get(cacheKey);
  if (existing) {
    _cache.delete(cacheKey);
    _releaseEntrySurfaces(existing);
  }

  _evictToBudget(pixels, perfTier);

  const entry = {
    key: cacheKey,
    pageKey: meta.pageKey,
    tx,
    ty,
    x,
    y,
    w,
    h,
    dpr,
    pxW,
    pxH,
    pixels,
    inkDark: !!inkDark,
    pageRev,
    tileRev,
    empty: Boolean(empty || (!inkBitmap && !hlBitmap)),
    inkBitmap: empty ? null : inkBitmap,
    hlBitmap: empty ? null : hlBitmap,
    hlLayerAlpha: hlBitmap ? (Number.isFinite(hlLayerAlpha) ? hlLayerAlpha : 0.35) : 0
  };

  _cache.set(cacheKey, entry);
  _totalPixels += pixels;
  return entry;
}

/**
 * Svuota tutte le tile in cache (es. chiusura quaderno / reset editor).
 */
export function clearTileCache() {
  for (const entry of _cache.values()) {
    _releaseEntrySurfaces(entry);
  }
  _cache.clear();
  _totalPixels = 0;
}

export function getTileCacheStats() {
  return {
    entries: _cache.size,
    totalPixels: _totalPixels
  };
}
