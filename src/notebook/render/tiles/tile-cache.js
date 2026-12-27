/**
 * @module notebook/render/tiles/tile-cache
 *
 * Cache LRU a tile logiche 256×256 con budget VRAM adattivo al `perfTier`,
 * tracciamento chirurgico delle revisioni per singola tile e smaltimento sicuro
 * di `ImageBitmap` / `<canvas>` alla rimozione o evacuazione.
 */

import { peekPackedStrokes } from '../../../shared/persistence/lazy-strokes.js';
import { getRawStrokeBBox, setNonEnumerable } from '../stroke-geometry.js';
import { PAGE_WIDTH, PAGE_HEIGHT, getStrokeBaseSize } from '../canvas-helpers.js';
import { createCanvasSurface, releaseCanvasSurface } from '../canvas-factory.js';
import { getTierPipelineConfig } from '../../platform/profiles/capabilities.js';
import {
  TILE_SIZE,
  TILE_LOD_BANDS,
  TILE_LOD_OVERVIEW_DPR,
  resolveTileLodBand,
  getTileLodFallbackOrder,
  getTilesIntersectingRect,
  isTileDprCompatible
} from './tile-math.js';

const TILE_BUDGETS = Object.freeze({
  low: Object.freeze(getTierPipelineConfig({ perfTier: 'low' }).tileBudget),
  balanced: Object.freeze(getTierPipelineConfig({ perfTier: 'balanced' }).tileBudget),
  high: Object.freeze(getTierPipelineConfig({ perfTier: 'high' }).tileBudget)
});

const TILE_BUDGETS_IOS = Object.freeze({
  low: Object.freeze(getTierPipelineConfig({ perfTier: 'low', isIOS: true }).tileBudget),
  balanced: Object.freeze(getTierPipelineConfig({ perfTier: 'balanced', isIOS: true }).tileBudget),
  high: Object.freeze(getTierPipelineConfig({ perfTier: 'high', isIOS: true }).tileBudget)
});

const TILE_BUDGETS_ANDROID = Object.freeze({
  low: Object.freeze(getTierPipelineConfig({ perfTier: 'low', isAndroid: true }).tileBudget),
  balanced: Object.freeze(getTierPipelineConfig({ perfTier: 'balanced', isAndroid: true }).tileBudget),
  high: Object.freeze(getTierPipelineConfig({ perfTier: 'high', isAndroid: true }).tileBudget)
});

const _pageFallbackIds = new WeakMap();
let _nextPageSeq = 1;

// LRU globale in ordine di inserimento/touch su Map (`keys().next()` = più vecchio)
const _cache = new Map();
let _totalPixels = 0;
let _protectedPageKey = null;

export function setProtectedTilePageKey(pageDataOrKey = null) {
  if (!pageDataOrKey) {
    _protectedPageKey = null;
    return null;
  }
  if (typeof pageDataOrKey === 'string') {
    _protectedPageKey = pageDataOrKey;
    return _protectedPageKey;
  }
  _protectedPageKey = _resolvePageKey(pageDataOrKey);
  return _protectedPageKey;
}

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

function _buildEntryKey(pageKey, tx, ty, lodBand = 'lod1') {
  return `${pageKey}|${lodBand}|${tx}|${ty}`;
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
  if (entry._fallbackView) {
    entry._fallbackView = null;
  }
}

export function getTileCacheBudget(perfTier = 'balanced', isIOS = false, isAndroid = false) {
  const map = isIOS ? TILE_BUDGETS_IOS : (isAndroid ? TILE_BUDGETS_ANDROID : TILE_BUDGETS);
  return map[perfTier] || map.balanced;
}

function _pickEvictionKey() {
  let firstKey = null;
  for (const [k, entry] of _cache.entries()) {
    if (firstKey === null) firstKey = k;
    if (!_protectedPageKey || !entry || entry.pageKey !== _protectedPageKey) {
      return k;
    }
  }
  return firstKey;
}

function _evictToBudget(incomingPixels, perfTier = 'balanced', isIOS = false, isAndroid = false) {
  const { maxEntries, maxPixels } = getTileCacheBudget(perfTier, isIOS, isAndroid);
  while (
    _cache.size > 0 &&
    (_cache.size >= maxEntries || _totalPixels + incomingPixels > maxPixels)
  ) {
    const evictKey = _pickEvictionKey();
    if (!evictKey) break;
    const oldEntry = _cache.get(evictKey);
    _cache.delete(evictKey);
    _releaseEntrySurfaces(oldEntry);
  }
}

/**
 * Sincronizza e restituisce i metadati di revisione della pagina.
 * Rileva automaticamente eventuali sostituzioni dell'array `pageData.strokes`
 * (es. Undo/Redo/Pulisci) anche se il caller non ha invalidato esplicitamente.
 */
export function ensurePageTileMeta(pageData, options = null) {
  if (!pageData || typeof pageData !== 'object') return null;
  const pageKey = _resolvePageKey(pageData);
  // Settings changes invalidate every page. Never trigger a lazy unpack
  // just to bump a revision. onReunpack will reconnect the expanded array.
  const packed = options?.skipUnpack ? peekPackedStrokes(pageData) : null;
  const strokes = !packed && Array.isArray(pageData.strokes) ? pageData.strokes : null;
  const strokesLen = packed?.length ?? strokes?.length ?? 0;

  let meta = pageData._tileMeta;
  if (!meta || meta.pageKey !== pageKey) {
    meta = {
      pageKey,
      pageRev: 1,
      workerEpoch: 1,
      overviewVersion: 1,
      tileRevs: Object.create(null),
      strokesRef: strokes,
      strokesLen
    };
    setNonEnumerable(pageData, '_tileMeta', meta);
    return meta;
  }

  if (meta.strokesRef !== strokes || strokesLen !== meta.strokesLen) {
    meta.pageRev++;
    meta.workerEpoch = (meta.workerEpoch || 1) + 1;
    meta.overviewVersion = (meta.overviewVersion || 1) + 1;
    meta.tileRevs = Object.create(null);
    meta.strokesRef = strokes;
    meta.strokesLen = strokesLen;
  }
  return meta;
}

function _ensurePageTileMetaForExplicitSync(pageData) {
  if (!pageData || typeof pageData !== 'object') return null;
  const pageKey = _resolvePageKey(pageData);
  const strokes = Array.isArray(pageData.strokes) ? pageData.strokes : null;
  const strokesLen = strokes ? strokes.length : 0;

  let meta = pageData._tileMeta;
  if (!meta || meta.pageKey !== pageKey) {
    meta = {
      pageKey,
      pageRev: 1,
      workerEpoch: 1,
      overviewVersion: 1,
      tileRevs: Object.create(null),
      strokesRef: strokes,
      strokesLen
    };
    setNonEnumerable(pageData, '_tileMeta', meta);
    return meta;
  }

  if (meta.strokesRef !== strokes) {
    meta.pageRev++;
    meta.workerEpoch = (meta.workerEpoch || 1) + 1;
    meta.overviewVersion = (meta.overviewVersion || 1) + 1;
    meta.tileRevs = Object.create(null);
    meta.strokesRef = strokes;
    meta.strokesLen = strokesLen;
    return meta;
  }

  meta.strokesLen = strokesLen;
  return meta;
}

/**
 * Riallinea `meta.strokesLen` dopo l'aggiunta incrementale di un nuovo tratto
 * senza invalidare le tile già presenti in cache (es. tratto pendente in overlay).
 */
export function syncPageTileMetaStrokesLength(pageData) {
  return _ensurePageTileMetaForExplicitSync(pageData);
}

/**
 * Riallinea `meta.strokesRef` dopo una riespansione lazy trasparente di `pageData.strokes`
 * senza incrementare `pageRev`, evitando invalidazioni false delle tile ancora in cache.
 */
export function syncPageTileMetaStrokesRef(pageData, strokes) {
  if (!pageData || typeof pageData !== 'object') return null;
  const meta = pageData._tileMeta;
  if (!meta || !Array.isArray(strokes)) return meta || null;
  meta.strokesRef = strokes;
  meta.strokesLen = strokes.length;
  return meta;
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

export const WORKER_DIRTY_OPS_GC_THRESHOLD = 256;

/**
 * Esegue il GC pigro della cache tratti del Render Worker (incrementando `workerEpoch`)
 * solo a fine gesto / inattività, evitando reset ripetuti durante una singola cancellazione.
 */
export function flushDeferredWorkerEpochGC(pageData, minDirtyOps = WORKER_DIRTY_OPS_GC_THRESHOLD) {
  if (!pageData || typeof pageData !== 'object') return false;
  const meta = pageData._tileMeta;
  if (!meta) return false;
  const dirtyOps = meta.workerDirtyOps || 0;
  if (dirtyOps < minDirtyOps) return false;
  meta.workerEpoch = (meta.workerEpoch || 1) + 1;
  meta.workerDirtyOps = 0;
  return true;
}

/**
 * Invalida tutte le tile (intera pagina) oppure le sole tile che intersecano `rect`
 * su tutte le bande piramidali (`lod0`, `lod1`, `lod2`).
 * Con `preserveWorkerEpoch: true` evita di svuotare la cache tratti del Render Worker
 * sui batch locali (es. gomma); la pulizia viene rimandata a fine gesto via `flushDeferredWorkerEpochGC`.
 */
export function invalidatePageTiles(pageData, rect = null, { preserveWorkerEpoch = false } = {}) {
  if (!pageData || typeof pageData !== 'object') return 0;

  if (!rect) {
    const meta = ensurePageTileMeta(pageData, { skipUnpack: true });
    if (!meta) return 0;
    meta.pageRev++;
    meta.workerEpoch = (meta.workerEpoch || 1) + 1;
    meta.workerDirtyOps = 0;
    meta.overviewVersion = (meta.overviewVersion || 1) + 1;
    meta.tileRevs = Object.create(null);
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

  const meta = _ensurePageTileMetaForExplicitSync(pageData);
  if (!meta) return 0;
  if (preserveWorkerEpoch) {
    meta.workerDirtyOps = (meta.workerDirtyOps || 0) + 1;
  } else {
    meta.workerEpoch = (meta.workerEpoch || 1) + 1;
    meta.workerDirtyOps = 0;
  }
  meta.overviewVersion = (meta.overviewVersion || 1) + 1;

  const touched = getTilesIntersectingRect(rect, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
  for (let i = 0; i < touched.length; i++) {
    const t = touched[i];
    meta.tileRevs[t.key] = (meta.tileRevs[t.key] || 0) + 1;
    for (let b = 0; b < TILE_LOD_BANDS.length; b++) {
      const cacheKey = _buildEntryKey(meta.pageKey, t.tx, t.ty, TILE_LOD_BANDS[b]);
      const old = _cache.get(cacheKey);
      if (old) {
        _cache.delete(cacheKey);
        _releaseEntrySurfaces(old);
      }
    }
  }
  return touched.length;
}

/**
 * Invalida chirurgicamente le sole tile toccate da un singolo tratto (1–4 tile tipicamente).
 */
export function invalidateTilesForStroke(pageData, stroke, extraPad = 0) {
  if (!pageData || !stroke) return 0;
  const raw = getRawStrokeBBox(stroke);
  if (!raw) return invalidatePageTiles(pageData, null);
  const baseSize = getStrokeBaseSize(stroke);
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

/**
 * Aggiorna in-place le tile già in cache che intersecano `rect` tramite `patchEntryFn(tile, entry)`
 * (es. stampando solo l'ultimo tratto sopra la bitmap esistente senza ri-renderizzare i tratti sotto),
 * preservando intatte tutte le altre tile della pagina e incrementando `tileRev` contro race del Worker.
 */
export function patchTileCacheEntriesInRect(
  pageData,
  rect,
  inkDark,
  patchEntryFn,
  perfTier = 'balanced',
  isIOS = false,
  { targetDpr = null, skipInactiveBands = false, skipFallbackForHeavy = false, isAndroid = false } = {}
) {
  if (!pageData || !rect || typeof patchEntryFn !== 'function') {
    return { touched: 0, patched: 0, invalidated: 0 };
  }
  const meta = _ensurePageTileMetaForExplicitSync(pageData);
  if (!meta) return { touched: 0, patched: 0, invalidated: 0 };
  meta.overviewVersion = (meta.overviewVersion || 1) + 1;

  const targetBand = (skipInactiveBands && Number.isFinite(targetDpr) && targetDpr > 0)
    ? resolveTileLodBand(targetDpr)
    : null;
  const touched = getTilesIntersectingRect(rect, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
  const normInkDark = !!inkDark;
  let patched = 0;
  let invalidated = 0;

  const patchBandEntry = (tile, band, nextTileRev, prevTileRev) => {
    const cacheKey = _buildEntryKey(meta.pageKey, tile.tx, tile.ty, band);
    const entry = _cache.get(cacheKey);
    if (!entry) return 'missing';

    if (
      entry.pageRev !== meta.pageRev ||
      entry.tileRev !== prevTileRev ||
      entry.inkDark !== normInkDark ||
      !_isEntrySurfaceValid(entry)
    ) {
      _cache.delete(cacheKey);
      _releaseEntrySurfaces(entry);
      invalidated++;
      return 'invalidated';
    }

    const patchRes = patchEntryFn(tile, entry);
    if (!patchRes || !patchRes.ok || !patchRes.inkSurface) {
      if (patchRes?.inkSurface && patchRes.inkSurface !== entry.inkBitmap) {
        releaseCanvasSurface(patchRes.inkSurface);
      }
      _cache.delete(cacheKey);
      _releaseEntrySurfaces(entry);
      invalidated++;
      return 'invalidated';
    }

    const newInkSurface = patchRes.inkSurface;
    const newPixels = (entry.pxW * entry.pxH) + (entry.hlBitmap ? entry.pxW * entry.pxH : 0);
    const oldPixels = entry.pixels || 0;
    const deltaPixels = newPixels - oldPixels;

    _cache.delete(cacheKey);
    if (deltaPixels > 0) {
      _evictToBudget(deltaPixels, perfTier, isIOS, isAndroid);
    }

    if (entry.inkBitmap && entry.inkBitmap !== newInkSurface) {
      releaseCanvasSurface(entry.inkBitmap);
    }
    entry.inkBitmap = newInkSurface;
    entry.empty = false;
    entry.tileRev = nextTileRev;
    entry.pixels = newPixels;
    _totalPixels = Math.max(0, _totalPixels + deltaPixels);
    _cache.set(cacheKey, entry);
    patched++;
    return 'patched';
  };

  const dropBandEntry = (tile, band, countAsInvalidated = false) => {
    const cacheKey = _buildEntryKey(meta.pageKey, tile.tx, tile.ty, band);
    const entry = _cache.get(cacheKey);
    if (!entry) return false;
    _cache.delete(cacheKey);
    _releaseEntrySurfaces(entry);
    if (countAsInvalidated) invalidated++;
    return true;
  };

  for (let i = 0; i < touched.length; i++) {
    const tile = touched[i];
    const prevTileRev = meta.tileRevs[tile.key] || 0;
    const nextTileRev = prevTileRev + 1;
    meta.tileRevs[tile.key] = nextTileRev;

    if (!targetBand) {
      for (let b = 0; b < TILE_LOD_BANDS.length; b++) {
        patchBandEntry(tile, TILE_LOD_BANDS[b], nextTileRev, prevTileRev);
      }
      continue;
    }

    const primaryStatus = patchBandEntry(tile, targetBand, nextTileRev, prevTileRev);
    if (primaryStatus === 'patched') {
      for (let b = 0; b < TILE_LOD_BANDS.length; b++) {
        const band = TILE_LOD_BANDS[b];
        if (band !== targetBand) dropBandEntry(tile, band, false);
      }
      continue;
    }

    if (skipFallbackForHeavy) {
      for (let b = 0; b < TILE_LOD_BANDS.length; b++) {
        const band = TILE_LOD_BANDS[b];
        if (band !== targetBand) dropBandEntry(tile, band, true);
      }
      continue;
    }

    let patchedFallback = false;
    const fallbackOrder = getTileLodFallbackOrder(targetBand);
    for (let f = 0; f < fallbackOrder.length; f++) {
      const band = fallbackOrder[f];
      if (band === targetBand) continue;
      if (!patchedFallback) {
        const st = patchBandEntry(tile, band, nextTileRev, prevTileRev);
        if (st === 'patched') patchedFallback = true;
      } else {
        dropBandEntry(tile, band, false);
      }
    }
  }

  return { touched: touched.length, patched, invalidated };
}

export function arePageTilesSharpCached(pageData, rect, targetDpr, inkDark) {
  if (!pageData || !(targetDpr > 0)) return false;
  const tiles = getTilesIntersectingRect(rect, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
  if (tiles.length === 0) return true;
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    const entry = getCachedTile(pageData, t.tx, t.ty, targetDpr, inkDark, {
      allowFallbackDpr: true,
      allowHigherDpr: true
    });
    const isSharp = entry && (!entry.isFallbackDpr || entry.dpr >= targetDpr * 0.86);
    if (!isSharp) return false;
  }
  return true;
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

function _readValidBandEntry(meta, tx, ty, band, inkDark) {
  const cacheKey = _buildEntryKey(meta.pageKey, tx, ty, band);
  const entry = _cache.get(cacheKey);
  if (!entry) return null;

  const expectedTileRev = meta.tileRevs[`${tx}:${ty}`] || 0;
  if (entry.pageRev !== meta.pageRev || entry.tileRev !== expectedTileRev) {
    _cache.delete(cacheKey);
    _releaseEntrySurfaces(entry);
    return null;
  }
  if (entry.inkDark !== !!inkDark) {
    _cache.delete(cacheKey);
    _releaseEntrySurfaces(entry);
    return null;
  }
  if (!_isEntrySurfaceValid(entry)) {
    _cache.delete(cacheKey);
    _releaseEntrySurfaces(entry);
    return null;
  }
  return { cacheKey, entry };
}

/**
 * Cerca una tile in cache per `(pageData, tx, ty)` alla revisione corrente e `inkDark`
 * nella banda LOD corrispondente a `targetDpr`, con fallback opzionale sulle altre bande MIP.
 */
export function getCachedTile(
  pageData,
  tx,
  ty,
  targetDpr,
  inkDark,
  { allowFallbackDpr = false, allowHigherDpr = true, allowCrossLodFallback = allowFallbackDpr } = {}
) {
  const meta = ensurePageTileMeta(pageData);
  if (!meta) return null;
  const targetBand = resolveTileLodBand(targetDpr);

  function _getFallbackView(entry) {
    if (!entry._fallbackView) {
      setNonEnumerable(entry, '_fallbackView', Object.create(entry, {
        isFallbackDpr: { value: true, enumerable: true }
      }));
    }
    return entry._fallbackView;
  }

  const primary = _readValidBandEntry(meta, tx, ty, targetBand, inkDark);
  if (primary) {
    const exactMatch = primary.entry.empty || isTileDprCompatible(primary.entry.dpr, targetDpr, { allowHigher: allowHigherDpr });
    if (exactMatch || allowFallbackDpr) {
      _cache.delete(primary.cacheKey);
      _cache.set(primary.cacheKey, primary.entry);
      return exactMatch ? primary.entry : _getFallbackView(primary.entry);
    }
  }

  if (!allowFallbackDpr && !allowCrossLodFallback) {
    return null;
  }

  const order = getTileLodFallbackOrder(targetBand);
  for (let i = 0; i < order.length; i++) {
    const band = order[i];
    if (band === targetBand) continue;
    const hit = _readValidBandEntry(meta, tx, ty, band, inkDark);
    if (!hit) continue;
    const compatible = hit.entry.empty || isTileDprCompatible(hit.entry.dpr, targetDpr, { allowHigher: allowHigherDpr });
    if (compatible || allowFallbackDpr) {
      _cache.delete(hit.cacheKey);
      _cache.set(hit.cacheKey, hit.entry);
      return compatible ? hit.entry : _getFallbackView(hit.entry);
    }
  }

  return null;
}

// Scheduling must not promote a fallback in the LRU, allocate a fallback
// view or evict an entry for a different theme.
export function hasTilePreview(meta, tx, ty, inkDark) {
  if (!meta) return false;
  const rev = meta.tileRevs[`${tx}:${ty}`] || 0;
  for (const band of TILE_LOD_BANDS) {
    const entry = _cache.get(_buildEntryKey(meta.pageKey, tx, ty, band));
    if (entry && entry.pageRev === meta.pageRev && entry.tileRev === rev &&
        entry.inkDark === !!inkDark && _isEntrySurfaceValid(entry)) return true;
  }
  return false;
}

export function shouldRenderTileInWorker(pageData, tx, ty, targetDpr, inkDark) {
  const exact = getCachedTile(pageData, tx, ty, targetDpr, inkDark, {
    allowFallbackDpr: false,
    allowHigherDpr: true,
    allowCrossLodFallback: false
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
  perfTier = 'balanced',
  isIOS = false,
  isAndroid = false
) {
  const meta = ensurePageTileMeta(pageData);
  const expectedTileRev = meta ? (meta.tileRevs[`${tx}:${ty}`] || 0) : -1;
  if (!meta || meta.pageRev !== pageRev || expectedTileRev !== tileRev) {
    if (inkBitmap) releaseCanvasSurface(inkBitmap);
    if (hlBitmap) releaseCanvasSurface(hlBitmap);
    return null;
  }

  const lodBand = resolveTileLodBand(dpr);
  const pxW = Math.max(1, Math.round(w * dpr));
  const pxH = Math.max(1, Math.round(h * dpr));
  const pixels = empty
    ? 0
    : ((inkBitmap ? pxW * pxH : 0) + (hlBitmap ? pxW * pxH : 0));

  const cacheKey = _buildEntryKey(meta.pageKey, tx, ty, lodBand);
  const existing = _cache.get(cacheKey);
  if (existing) {
    _cache.delete(cacheKey);
    _releaseEntrySurfaces(existing);
  }

  _evictToBudget(pixels, perfTier, isIOS, isAndroid);

  const entry = {
    key: cacheKey,
    pageKey: meta.pageKey,
    lodBand,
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

function _downsampleSurface(srcBitmap, dstW, dstH) {
  if (!srcBitmap) return null;
  const surface = createCanvasSurface(dstW, dstH);
  if (!surface) return null;
  const ctx = surface.getContext?.('2d');
  if (!ctx || typeof ctx.drawImage !== 'function') {
    releaseCanvasSurface(surface);
    return null;
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, dstW, dstH);
  if ('imageSmoothingEnabled' in ctx) ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'medium';
  ctx.drawImage(srcBitmap, 0, 0, dstW, dstH);
  ctx.restore();
  return surface;
}

/**
 * Ricava e mette in cache una tile panoramica `lod0` (`0.5x`) riducendo direttamente
 * una tile `lod1`/`lod2` già rasterizzata, evitando una seconda passata vettoriale.
 */
export function buildLod0EntryFromSource(pageData, sourceEntry, perfTier = 'balanced', isIOS = false, isAndroid = false) {
  if (!pageData || !sourceEntry) return null;
  if (sourceEntry.lodBand === 'lod0') return sourceEntry;
  const meta = ensurePageTileMeta(pageData);
  if (!meta) return null;
  const expectedTileRev = meta.tileRevs[`${sourceEntry.tx}:${sourceEntry.ty}`] || 0;
  if (sourceEntry.pageRev !== meta.pageRev || sourceEntry.tileRev !== expectedTileRev) {
    return null;
  }

  if (sourceEntry.empty) {
    return installCachedTile(pageData, {
      tx: sourceEntry.tx,
      ty: sourceEntry.ty,
      x: sourceEntry.x,
      y: sourceEntry.y,
      w: sourceEntry.w,
      h: sourceEntry.h,
      dpr: TILE_LOD_OVERVIEW_DPR,
      inkDark: sourceEntry.inkDark,
      pageRev: sourceEntry.pageRev,
      tileRev: sourceEntry.tileRev,
      empty: true
    }, perfTier, isIOS, isAndroid);
  }

  const dstW = Math.max(1, Math.round(sourceEntry.w * TILE_LOD_OVERVIEW_DPR));
  const dstH = Math.max(1, Math.round(sourceEntry.h * TILE_LOD_OVERVIEW_DPR));
  const inkDown = sourceEntry.inkBitmap ? _downsampleSurface(sourceEntry.inkBitmap, dstW, dstH) : null;
  const hlDown = sourceEntry.hlBitmap ? _downsampleSurface(sourceEntry.hlBitmap, dstW, dstH) : null;
  if (!inkDown && !hlDown) return null;

  return installCachedTile(pageData, {
    tx: sourceEntry.tx,
    ty: sourceEntry.ty,
    x: sourceEntry.x,
    y: sourceEntry.y,
    w: sourceEntry.w,
    h: sourceEntry.h,
    dpr: TILE_LOD_OVERVIEW_DPR,
    inkDark: sourceEntry.inkDark,
    pageRev: sourceEntry.pageRev,
    tileRev: sourceEntry.tileRev,
    inkBitmap: inkDown,
    hlBitmap: hlDown,
    hlLayerAlpha: sourceEntry.hlLayerAlpha,
    empty: false
  }, perfTier, isIOS, isAndroid);
}

/**
 * Mantiene in cache le sole tile della pagina indicata (se presente) e rilascia
 * tutte le altre dalla VRAM (usato al passaggio in background su Android / tier low).
 */
export function trimTileCacheToPage(keepPageData = null) {
  const keepKey = keepPageData ? _resolvePageKey(keepPageData) : null;
  if (!keepKey) {
    const dropped = _cache.size;
    clearTileCache();
    return dropped;
  }
  let dropped = 0;
  for (const [k, entry] of _cache.entries()) {
    if (!entry || entry.pageKey !== keepKey) {
      _cache.delete(k);
      _releaseEntrySurfaces(entry);
      dropped++;
    }
  }
  return dropped;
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
