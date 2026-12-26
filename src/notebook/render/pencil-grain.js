/**
 * @module features/render/pencil-grain
 *
 * Motore di resa grafite realistica stile Apple Pencil / Procreate:
 *   - Mappa "paper tooth" isotropica ad alto contrasto (192×192 seamless toroidale,
 *     senza righe diagonali né fondo pastello melmoso): a pressione leggera le valli
 *     della carta restano completamente bianche (alpha = 0), mentre solo le creste
 *     trattengono micro-granelli secchi di grafite; aumentando la pressione il deposito
 *     scende progressivamente nelle valli lasciando comunque respirare micro-pori.
 *   - Atlante 2×2 di timbri organici di punta grafite (4 varianti 64×64 per colore/tier,
 *     LRU limitata + promozione asincrona a ImageBitmap): sostituisce i 13–60 fill()
 *     concentrici precedenti con rapide stampe GPU (`drawImage`) lungo la spina
 *     curva, con rotazione/jitter deterministici e allungamento ellittico guidato
 *     dall'inclinazione reale dello stilo (tiltX/tiltY) per ombreggiare col fianco.
 *   - Modulazione "world-locked" campionata O(1) da `_paperHeightField` alle coordinate
 *     reali della pagina così anche i tratti sottili da scrittura conservano una grana
 *     spezzata autentica senza scivolare sul foglio.
 */

import {
  computePlatformSegmentSteps,
  prepareSegmentCurve,
  evalSegmentCurveInto
} from './stroke-geometry.js';
import {
  isGrainSeed,
  pencilSeed,
  DEFAULT_PENCIL_HARDNESS,
  normalizePencilHardness
} from '../../shared/core/stylus-data.js';
import { state } from '../../shared/core/state.js';
import { parseHexRgb } from './canvas-helpers.js';
import { fastHypot } from '../../shared/core/helpers.js';
import { computeTiltNorm } from '../tools/ink/pen-style.js';
import {
  getPenCapabilities,
  resolveRelativePhysicalDensity
} from '../platform/profiles/index.js';
import { clearEditGeometry, getEditGeometry, keepEditGeometry } from './edit-geometry.js';
import { createCanvasSurface, releaseCanvasSurface } from './canvas-factory.js';

export const GRAPHITE_TILE_SIZE = 192;
export const GRAPHITE_DENSITY_TIERS = 4;
const GRAPHITE_TILE_CACHE_MAX = 24;

const STAMP_CELL_SIZE = 64;
const STAMP_ATLAS_SIZE = STAMP_CELL_SIZE * 2; // 128×128 (4 varianti 2×2)
const GRAPHITE_STAMP_CACHE_MAX = 16;

// Soglie dry-media autentiche su altezza carta [0..1] (monotonicamente crescenti):
// a pressione leggera le valli restano pure (valleyFloor = 0 → carta bianca!),
// con transizioni più morbide tra tier e contrasto deciso tipo mina HB-4B su carta fredda.
const GRAPHITE_TIER_CURVES = [
  { cutLow: 0.47, span: 0.16, valleyFloor: 0.00, ceiling: 0.96 }, // Tier 0: sfiorato / HB leggero leggibile e granuloso
  { cutLow: 0.36, span: 0.16, valleyFloor: 0.00, ceiling: 1.00 }, // Tier 1: medio-leggero / HB ricco
  { cutLow: 0.27, span: 0.17, valleyFloor: 0.00, ceiling: 1.00 }, // Tier 2: medio-forte / B-2B pieno
  { cutLow: 0.19, span: 0.18, valleyFloor: 0.00, ceiling: 1.00 }  // Tier 3: forte / 4B denso con micro-pori visibili
];

// Profili durezza mina (zero RAM/atlanti extra: modulano selezione tier, dente carta e opacità sui 4 tier pre-scaldati)
const PENCIL_HARDNESS_PROFILES = Object.freeze({
  '3H': Object.freeze({ pressureBias: -0.26, alphaScale: 0.72, toothScale: 1.24 }),
  '2H': Object.freeze({ pressureBias: -0.18, alphaScale: 0.80, toothScale: 1.16 }),
  'H':  Object.freeze({ pressureBias: -0.09, alphaScale: 0.90, toothScale: 1.08 }),
  'HB': Object.freeze({ pressureBias:  0.00, alphaScale: 1.00, toothScale: 1.00 }),
  'B':  Object.freeze({ pressureBias:  0.09, alphaScale: 1.06, toothScale: 0.90 }),
  '2B': Object.freeze({ pressureBias:  0.18, alphaScale: 1.12, toothScale: 0.80 }),
  '4B': Object.freeze({ pressureBias:  0.28, alphaScale: 1.18, toothScale: 0.68 })
});

export function resolvePencilHardnessProfile(hardness) {
  const grade = normalizePencilHardness(hardness);
  return PENCIL_HARDNESS_PROFILES[grade] || PENCIL_HARDNESS_PROFILES[DEFAULT_PENCIL_HARDNESS];
}

// Coefficienti pre-normalizzati per modulazione di alpha/densità per pressione e tilt
const _pencilPtB = { x: 0, y: 0 };
const _pencilSegCurve = { linear: false, m1x: 0, m1y: 0, m2x: 0, m2y: 0 };

const _graphiteTileCache = new Map();
const _graphiteStampCache = new Map();
let _graphitePatternCache = new WeakMap();
let _liveDabState = new WeakMap();
let _paperHeightField = null;
let _pencilDiag = null;

export function beginPencilRenderDiag() {
  _pencilDiag = { strokes: 0, dabs: 0, rotatedDabs: 0, skippedDabs: 0, ms: 0 };
  return _pencilDiag;
}

export function endPencilRenderDiag() {
  const out = _pencilDiag;
  _pencilDiag = null;
  return out;
}

// Buffer SoA leggeri per la spina curva (nessun contorno/miter/loop-collapse pesante)
let _pSpineCap = 256;
let _pSpineX = new Float32Array(_pSpineCap);
let _pSpineY = new Float32Array(_pSpineCap);
let _pSpineW = new Float32Array(_pSpineCap);
let _pSpineP = new Float32Array(_pSpineCap);
let _pSpineT = new Float32Array(_pSpineCap);
let _pSpineTX = new Float32Array(_pSpineCap);
let _pSpineTY = new Float32Array(_pSpineCap);
let _pSpineVtx = new Int32Array(_pSpineCap);
let _pSpineLen = 0;

function _ensurePSpineCap(needed) {
  if (needed <= _pSpineCap) return;
  let nextCap = _pSpineCap * 2;
  while (nextCap < needed) nextCap *= 2;
  const nx = new Float32Array(nextCap);
  const ny = new Float32Array(nextCap);
  const nw = new Float32Array(nextCap);
  const np = new Float32Array(nextCap);
  const nt = new Float32Array(nextCap);
  const ntx = new Float32Array(nextCap);
  const nty = new Float32Array(nextCap);
  const nv = new Int32Array(nextCap);
  if (_pSpineLen > 0) {
    nx.set(_pSpineX.subarray(0, _pSpineLen));
    ny.set(_pSpineY.subarray(0, _pSpineLen));
    nw.set(_pSpineW.subarray(0, _pSpineLen));
    np.set(_pSpineP.subarray(0, _pSpineLen));
    nt.set(_pSpineT.subarray(0, _pSpineLen));
    ntx.set(_pSpineTX.subarray(0, _pSpineLen));
    nty.set(_pSpineTY.subarray(0, _pSpineLen));
    nv.set(_pSpineVtx.subarray(0, _pSpineLen));
  }
  _pSpineX = nx;
  _pSpineY = ny;
  _pSpineW = nw;
  _pSpineP = np;
  _pSpineT = nt;
  _pSpineTX = ntx;
  _pSpineTY = nty;
  _pSpineVtx = nv;
  _pSpineCap = nextCap;
}

function _pushPSpine(x, y, w, p, t, tx = 0, ty = 0, minDistSq = 0, vtxIdx = -1) {
  if (minDistSq > 0 && _pSpineLen > 0) {
    const dx = x - _pSpineX[_pSpineLen - 1];
    const dy = y - _pSpineY[_pSpineLen - 1];
    if (dx * dx + dy * dy < minDistSq) return;
  }
  if (_pSpineLen >= _pSpineCap) _ensurePSpineCap(_pSpineLen + 16);
  const idx = _pSpineLen++;
  _pSpineX[idx] = x;
  _pSpineY[idx] = y;
  _pSpineW[idx] = w;
  _pSpineP[idx] = p;
  _pSpineT[idx] = t;
  _pSpineTX[idx] = tx;
  _pSpineTY[idx] = ty;
  _pSpineVtx[idx] = vtxIdx;
}

const BASE_P_SPINE_CAP = 256;
const MAX_RETAINED_P_SPINE_CAP = 4096;

function _trimPencilScratchIfOversized() {
  if (_pSpineCap > MAX_RETAINED_P_SPINE_CAP) {
    _pSpineCap = BASE_P_SPINE_CAP;
    _pSpineX = new Float32Array(BASE_P_SPINE_CAP);
    _pSpineY = new Float32Array(BASE_P_SPINE_CAP);
    _pSpineW = new Float32Array(BASE_P_SPINE_CAP);
    _pSpineP = new Float32Array(BASE_P_SPINE_CAP);
    _pSpineT = new Float32Array(BASE_P_SPINE_CAP);
    _pSpineTX = new Float32Array(BASE_P_SPINE_CAP);
    _pSpineTY = new Float32Array(BASE_P_SPINE_CAP);
    _pSpineVtx = new Int32Array(BASE_P_SPINE_CAP);
    _pSpineLen = 0;
  }
}

function _releaseCacheMap(map) {
  for (const entry of map.values()) {
    if (!entry) continue;
    if (entry.bitmap) releaseCanvasSurface(entry.bitmap);
    if (entry.canvas) releaseCanvasSurface(entry.canvas);
    entry.bitmap = null;
    entry.canvas = null;
  }
  map.clear();
}

export function releasePencilGrainCaches() {
  clearEditGeometry();
  _releaseCacheMap(_graphiteTileCache);
  _releaseCacheMap(_graphiteStampCache);
  _graphitePatternCache = new WeakMap();
  _liveDabState = new WeakMap();
  _trimPencilScratchIfOversized();
}

export function computeStrokeSeed(stroke) {
  if (isGrainSeed(stroke?.grainSeed)) return stroke.grainSeed;
  const p0 = stroke?.points && stroke.points[0];
  if (!p0) return 0x5F3759DF;
  return pencilSeed(p0.x, p0.y, stroke.size);
}

export function resolvePencilGrainTier(pressure) {
  const rawP = Number.isFinite(pressure) ? pressure : 0.5;
  const p = rawP < 0 ? 0 : (rawP > 1 ? 1 : rawP);
  if (p < 0.32) return 0;
  if (p < 0.54) return 1;
  if (p < 0.76) return 2;
  return 3;
}

function _fastHashUint(n) {
  let h = n >>> 0;
  h = ((h ^ (h >>> 15)) * 0x2c1b3c6d) >>> 0;
  h = ((h ^ (h >>> 12)) * 0x297a2d39) >>> 0;
  return (h ^ (h >>> 15)) >>> 0;
}

function _periodicHash(ix, iy, gridN, seed) {
  const wx = ((ix % gridN) + gridN) % gridN;
  const wy = ((iy % gridN) + gridN) % gridN;
  let h = (((wx * 374761393) + (wy * 668265263)) ^ seed) >>> 0;
  h = ((h ^ (h >>> 13)) * 1274126177) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h & 0xFFFF) / 65535;
}

function _periodicValueNoise(x, y, size, cellPx, seed) {
  const gridN = Math.max(1, (size / cellPx) | 0);
  const fx = x / cellPx;
  const fy = y / cellPx;
  const ix0 = Math.floor(fx);
  const iy0 = Math.floor(fy);
  const tx = fx - ix0;
  const ty = fy - iy0;
  const ux = tx * tx * (3 - 2 * tx);
  const uy = ty * ty * (3 - 2 * ty);
  const n00 = _periodicHash(ix0, iy0, gridN, seed);
  const n10 = _periodicHash(ix0 + 1, iy0, gridN, seed);
  const n01 = _periodicHash(ix0, iy0 + 1, gridN, seed);
  const n11 = _periodicHash(ix0 + 1, iy0 + 1, gridN, seed);
  const nx0 = n00 + (n10 - n00) * ux;
  const nx1 = n01 + (n11 - n01) * ux;
  return nx0 + (nx1 - nx0) * uy;
}

/**
 * Genera la mappa altezze carta "cold-press" isotropica (zero hatch diagonale):
 * combina grana fine tattile, micro-agglomerati di fibra, grana per-pixel secca
 * e leggera ondulazione organica macro, poi la stiracchia sull'intero range [0..1].
 */
function _getPaperHeightField() {
  if (_paperHeightField) return _paperHeightField;
  const size = GRAPHITE_TILE_SIZE;
  const total = size * size;
  const raw = new Float32Array(total);
  let minV = 10;
  let maxV = -10;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const macro = _periodicValueNoise(x, y, size, 16, 0x243F6A88);
      const fiber = _periodicValueNoise(x, y, size, 6, 0x13198A2E);
      const tooth = _periodicValueNoise(x, y, size, 3, 0x85A308D3);
      const micro = _periodicValueNoise(x, y, size, 2, 0x7F4A7C15);
      const grit = _periodicHash(x, y, size, 0x5BF03635);
      // Picco netto di carta fredda senza onde sinusoidali regolari
      const v = macro * 0.14 + fiber * 0.24 + tooth * 0.26 + micro * 0.18 + grit * 0.18;
      raw[y * size + x] = v;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
  }

  const invSpan = maxV > minV ? 1 / (maxV - minV) : 1;
  for (let i = 0; i < total; i++) {
    let t = (raw[i] - minV) * invSpan;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    // Contrasto leggermente più netto tra creste e valli
    raw[i] = t;
  }

  _paperHeightField = raw;
  return raw;
}

/**
 * Campionamento O(1) del dente della carta in coordinate pagina ("world-locked").
 * Restituisce un valore [0..1] deterministico per lo stesso punto del foglio.
 */
function _samplePaperToothAt(x, y) {
  const field = _paperHeightField || _getPaperHeightField();
  const size = GRAPHITE_TILE_SIZE;
  // Frequenza ~1.8 px di passo carta: grana nitida e naturale su A4 e zoom
  const ix = ((Math.floor(x * 1.8) % size) + size) % size;
  const iy = ((Math.floor(y * 1.8) % size) + size) % size;
  return field[iy * size + ix];
}

function _evictLruIfFull(map, maxEntries) {
  if (map.size < maxEntries) return;
  const oldest = map.keys().next().value;
  const evicted = map.get(oldest);
  map.delete(oldest);
  if (evicted) {
    if (evicted.bitmap) releaseCanvasSurface(evicted.bitmap);
    if (evicted.canvas) releaseCanvasSurface(evicted.canvas);
    evicted.bitmap = null;
    evicted.canvas = null;
  }
}

function _promoteCanvasToBitmap(map, key, entry) {
  if (typeof createImageBitmap !== 'function' || !entry?.canvas) return;
  try {
    createImageBitmap(entry.canvas).then((bmp) => {
      if (map.get(key) === entry && bmp) {
        entry.bitmap = bmp;
        if (entry.canvas) {
          releaseCanvasSurface(entry.canvas);
          entry.canvas = null;
        }
      } else if (bmp && typeof bmp.close === 'function') {
        try { bmp.close(); } catch {}
      }
    }).catch(() => {});
  } catch {}
}

/**
 * Tile seamless 192×192 di grana grafite dry-media (mantenuta in cache LRU max 24
 * per prewarm, fallback senza `drawImage` e test di densità per tier).
 */
function _getGraphiteTileEntry(hexColor, tier = 1) {
  const safeTier = tier < 0 ? 0 : (tier >= GRAPHITE_DENSITY_TIERS ? GRAPHITE_DENSITY_TIERS - 1 : (tier | 0));
  const colorKey = (hexColor || '#000000').toLowerCase();
  const key = `${colorKey}|${safeTier}`;
  const cached = _graphiteTileCache.get(key);
  if (cached) {
    _graphiteTileCache.delete(key);
    _graphiteTileCache.set(key, cached);
    return cached;
  }

  const size = GRAPHITE_TILE_SIZE;
  const canvas = createCanvasSurface(size, size);
  if (!canvas) return null;
  const gctx = canvas.getContext('2d');
  if (!gctx) {
    releaseCanvasSurface(canvas);
    return null;
  }

  const rgb = parseHexRgb(colorKey) || { r: 15, g: 23, b: 42 };
  const field = _getPaperHeightField();
  const curve = GRAPHITE_TIER_CURVES[safeTier];
  const cutLow = curve.cutLow;
  const invSpan = 1 / curve.span;
  const valleyFloor = curve.valleyFloor;
  const ceilingSpan = curve.ceiling - valleyFloor;
  const img = gctx.createImageData(size, size);
  const data = img.data;
  const totalPx = size * size;

  for (let p = 0; p < totalPx; p++) {
    let t = (field[p] - cutLow) * invSpan;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const s = t * t * (3 - 2 * t);
    const peak = valleyFloor + ceilingSpan * s;

    const idx = p * 4;
    data[idx] = rgb.r;
    data[idx + 1] = rgb.g;
    data[idx + 2] = rgb.b;
    data[idx + 3] = Math.round(peak * 255);
  }
  gctx.putImageData(img, 0, 0);

  _evictLruIfFull(_graphiteTileCache, GRAPHITE_TILE_CACHE_MAX);
  const entry = { canvas, bitmap: null };
  _graphiteTileCache.set(key, entry);
  _promoteCanvasToBitmap(_graphiteTileCache, key, entry);
  return entry;
}

/**
 * Atlante 2×2 (128×128) di 4 timbri di punta grafite distinti (64×64 ciascuno).
 * Ogni timbro combina:
 *  - sagoma radiale organica con bordo frastagliato (nessun contorno liscio vettoriale);
 *  - granelli secchi della stessa mappa carta (valli = alpha 0 → effetto Apple Pencil);
 *  - 4 fasi diverse così lo stamping continuo non presenta mai periodicità visibile.
 */
function _getGraphiteStampAtlasEntry(hexColor, tier = 1) {
  const safeTier = tier < 0 ? 0 : (tier >= GRAPHITE_DENSITY_TIERS ? GRAPHITE_DENSITY_TIERS - 1 : (tier | 0));
  const colorKey = (hexColor || '#000000').toLowerCase();
  const key = `${colorKey}|${safeTier}`;
  const cached = _graphiteStampCache.get(key);
  if (cached) {
    _graphiteStampCache.delete(key);
    _graphiteStampCache.set(key, cached);
    return cached;
  }

  const atlas = createCanvasSurface(STAMP_ATLAS_SIZE, STAMP_ATLAS_SIZE);
  if (!atlas) return null;
  const sctx = atlas.getContext('2d');
  if (!sctx) {
    releaseCanvasSurface(atlas);
    return null;
  }

  const rgb = parseHexRgb(colorKey) || { r: 15, g: 23, b: 42 };
  const field = _getPaperHeightField();
  const fieldSize = GRAPHITE_TILE_SIZE;
  const curve = GRAPHITE_TIER_CURVES[safeTier];
  const cutLow = curve.cutLow;
  const invSpan = 1 / curve.span;
  const ceiling = curve.ceiling;

  const img = sctx.createImageData(STAMP_ATLAS_SIZE, STAMP_ATLAS_SIZE);
  const data = img.data;
  const half = STAMP_CELL_SIZE * 0.5;
  const invHalf = 1 / half;

  // Offset e angoli pre-ruotati diversi per le 4 varianti dell'atlante (una tantum):
  // evita ripetizioni visive anche senza ruotare ogni singolo timbro a runtime.
  const offsetsX = [0, 59, 121, 33];
  const offsetsY = [0, 97, 43, 139];
  const variantAngles = [0.18, 1.12, 2.09, 3.01];

  for (let v = 0; v < 4; v++) {
    const cellX = (v & 1) * STAMP_CELL_SIZE;
    const cellY = ((v >> 1) & 1) * STAMP_CELL_SIZE;
    const ox = offsetsX[v];
    const oy = offsetsY[v];
    const ang = variantAngles[v];
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    const vSeed = _fastHashUint(0x9E3779B9 * (v + 1) + safeTier * 17);

    for (let ly = 0; ly < STAMP_CELL_SIZE; ly++) {
      const ny = (ly + 0.5 - half) * invHalf;
      const ay = cellY + ly;

      for (let lx = 0; lx < STAMP_CELL_SIZE; lx++) {
        const nx = (lx + 0.5 - half) * invHalf;
        const rSq = nx * nx + ny * ny;
        if (rSq >= 1.0) continue;

        const rnx = nx * cosA - ny * sinA;
        const rny = nx * sinA + ny * cosA;
        const r = Math.sqrt(rSq);
        // Leggera asimmetria organica del bordo già orientata per variante
        const angNoise = _periodicHash(
          Math.floor((rnx + 1) * 5) + v * 3,
          Math.floor((rny + 1) * 5) + v * 7,
          16,
          vSeed
        );
        const effR = r + (angNoise - 0.5) * 0.20;
        if (effR >= 0.98) continue;

        // Nucleo più deciso per evitare l'effetto "aerografo" sfocato
        let radial = 1 - Math.max(0, effR - 0.36) / 0.62;
        if (radial <= 0) continue;
        if (radial > 1) radial = 1;
        radial = radial * radial * (3 - 2 * radial);

        // Campiona la mappa carta ruotata a cluster da 2px (grana nitida anche dopo downscaling)
        const sxField = Math.floor(rnx * (half * 0.5)) * 3;
        const syField = Math.floor(rny * (half * 0.5)) * 3;
        const fx = (((ox + sxField) % fieldSize) + fieldSize) % fieldSize;
        const fy = (((oy + syField) % fieldSize) + fieldSize) % fieldSize;
        const tooth = field[fy * fieldSize + fx];

        // Soglia dry-media più netta: picchi pieni e pori puliti = vera grafite densa
        const localCut = cutLow + (1 - radial) * 0.26;
        let t = (tooth - localCut) * invSpan;
        if (t <= 0) continue;
        if (t > 1) t = 1;
        const grain = t * (2 - t); // salita rapida → granelli croccanti, non nebbia morbida

        // Micro-scaglie extra che restano distinte sui bordi e nel corpo
        const fxFleck = Math.floor((rnx + 1) * (STAMP_CELL_SIZE >> 2));
        const fyFleck = Math.floor((rny + 1) * (STAMP_CELL_SIZE >> 2));
        const fleck = _periodicHash(fxFleck, fyFleck, STAMP_CELL_SIZE >> 1, vSeed ^ 0x517cc1b7);
        const dryAlpha = grain * ceiling * (0.68 + 0.32 * radial) * (fleck > 0.10 ? 1.0 : 0.34);
        const aByte = Math.round(Math.min(1, dryAlpha) * 255);
        if (aByte <= 4) continue;

        const idx = (ay * STAMP_ATLAS_SIZE + cellX + lx) * 4;
        data[idx] = rgb.r;
        data[idx + 1] = rgb.g;
        data[idx + 2] = rgb.b;
        data[idx + 3] = aByte;
      }
    }
  }

  sctx.putImageData(img, 0, 0);

  _evictLruIfFull(_graphiteStampCache, GRAPHITE_STAMP_CACHE_MAX);
  const entry = { canvas: atlas, bitmap: null };
  _graphiteStampCache.set(key, entry);
  _promoteCanvasToBitmap(_graphiteStampCache, key, entry);
  return entry;
}

export function prewarmPencilGrainCache(hexColor = null) {
  if (typeof document === 'undefined') return false;
  const color = hexColor || state.currentColor || '#000000';
  _getPaperHeightField();
  _getGraphiteTileEntry(color, 1);
  let ok = true;
  for (let tier = 0; tier < GRAPHITE_DENSITY_TIERS; tier++) {
    if (!_getGraphiteStampAtlasEntry(color, tier)) ok = false;
  }
  return ok;
}

function _graphitePatternFor(ctx, resolvedColor, tier = 1) {
  if (!ctx || typeof ctx.createPattern !== 'function') return null;
  const safeTier = tier < 0 ? 0 : (tier >= GRAPHITE_DENSITY_TIERS ? GRAPHITE_DENSITY_TIERS - 1 : (tier | 0));
  const colorKey = (resolvedColor || '#000000').toLowerCase();
  const key = `${colorKey}|${safeTier}`;
  const tileEntry = _getGraphiteTileEntry(colorKey, safeTier);
  if (!tileEntry) return null;
  const isBitmap = Boolean(tileEntry.bitmap);
  const tile = tileEntry.bitmap || tileEntry.canvas;
  if (!tile) return null;

  let perCtx = _graphitePatternCache.get(ctx);
  const cached = perCtx ? perCtx.get(key) : null;
  if (cached && (!isBitmap || cached.isBitmap)) {
    return cached.pattern;
  }
  try {
    const pattern = ctx.createPattern(tile, 'repeat');
    if (pattern) {
      const MatrixCtor = typeof globalThis !== 'undefined' ? globalThis.DOMMatrix : null;
      if (typeof pattern.setTransform === 'function' && typeof MatrixCtor === 'function') {
        pattern.setTransform(new MatrixCtor().scale(0.45, 0.45));
      }
      if (!perCtx) {
        perCtx = new Map();
        _graphitePatternCache.set(ctx, perCtx);
      }
      if (!cached && perCtx.size >= GRAPHITE_TILE_CACHE_MAX) {
        const oldestKey = perCtx.keys().next().value;
        perCtx.delete(oldestKey);
      }
      perCtx.set(key, { pattern, isBitmap });
    }
    return pattern;
  } catch {
    return cached ? cached.pattern : null;
  }
}

/**
 * Calcola le opacità di riferimento per la resa grafite in funzione di pressione e inclinazione.
 * Valori dry-media realistici: tratti leggeri eterei/granulosi, pressione forte ricca e vellutata.
 */
export function computePencilLayerAlphas(pressure, tilt = 0, hasPattern = true) {
  const rawP = Number.isFinite(pressure) ? pressure : 0.5;
  const p = rawP < 0 ? 0 : (rawP > 1 ? 1 : rawP);
  const rawT = Number.isFinite(tilt) ? tilt : 0;
  const t = rawT < 0 ? 0 : (rawT > 1 ? 1 : rawT);

  const pCurve = Math.pow(p, 0.85);
  const tiltShade = 1 - t * 0.46; // lato della mina = densità distribuita su area maggiore
  if (!hasPattern) {
    return {
      skirt: (0.12 + 0.18 * pCurve) * tiltShade,
      outer: (0.34 + 0.56 * pCurve) * tiltShade,
      core: (0.20 + 0.54 * pCurve) * (1 - t * 0.62),
      heart: Math.max(0, (p - 0.52) / 0.48) * 0.34 * (1 - t * 0.80)
    };
  }
  return {
    skirt: (0.14 + 0.24 * pCurve) * tiltShade,
    outer: (0.40 + 0.58 * pCurve) * tiltShade,
    core: (0.24 + 0.60 * pCurve) * (1 - t * 0.60),
    heart: Math.max(0, (p - 0.50) / 0.50) * 0.32 * (1 - t * 0.78)
  };
}

function _normalizePencilClipRect(clipRect) {
  if (!clipRect) return null;
  const minX = clipRect.minX != null ? clipRect.minX : clipRect.x;
  const minY = clipRect.minY != null ? clipRect.minY : clipRect.y;
  const maxX = clipRect.maxX != null ? clipRect.maxX : ((clipRect.x || 0) + (clipRect.w || 0));
  const maxY = clipRect.maxY != null ? clipRect.maxY : ((clipRect.y || 0) + (clipRect.h || 0));
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) return null;
  if (maxX <= minX || maxY <= minY) return null;
  return { minX, minY, maxX, maxY };
}

/**
 * Calcola la spina curva (Catmull-Rom / quadratic) senza sovra-campionatura aggressiva
 * sui segmenti dritti: la granularità ora nasce dai timbri e dal dente della carta.
 */
function _buildPencilSpineSoA(pts, widths, fromIdx, toIdx, smoothness, opts) {
  _pSpineLen = 0;
  if (!pts || pts.length < 2 || fromIdx >= pts.length || toIdx < fromIdx) return 0;

  const startAt = Math.max(1, fromIdx);
  const plat = opts?.platformFamily || state.platform?.family;
  const caps = opts?.caps || getPenCapabilities();
  const disableVisualFilters = Boolean(opts?.disableVisualFilters);
  const renderDpr = opts?.renderDpr;
  const isLowDprLod = Boolean(opts?.fastTransient) || (Number.isFinite(renderDpr) && renderDpr > 0 && renderDpr <= 0.75);
  const cs = (opts && Number.isFinite(opts.captureScale) && opts.captureScale > 0) ? opts.captureScale : 1.0;
  const relPhys = resolveRelativePhysicalDensity(plat, opts?.physicalDensityRatio ?? null);
  const physFloor = relPhys / Math.max(0.25, Math.min(4.5, cs));
  const spineMinDistSq = disableVisualFilters ? 0 : (isLowDprLod ? (0.45 * physFloor) : (0.18 * physFloor));

  const smoothedPressures = (opts && opts.smoothedPressures) ? opts.smoothedPressures : null;
  for (let i = startAt; i <= toIdx && i < pts.length; i++) {
    const p1 = pts[i - 1];
    const p2 = pts[i];
    if (!p1 || !p2) continue;
    const p0 = i > 1 ? pts[i - 2] : p1;
    const p3 = i + 1 < pts.length ? pts[i + 1] : p2;
    const w1 = widths[i - 1] != null ? widths[i - 1] : 3;
    const w2 = widths[i] != null ? widths[i] : 3;
    const pr1 = (smoothedPressures && smoothedPressures[i - 1] != null)
      ? smoothedPressures[i - 1]
      : (p1.pressure != null ? p1.pressure : 0.5);
    const pr2 = (smoothedPressures && smoothedPressures[i] != null)
      ? smoothedPressures[i]
      : (p2.pressure != null ? p2.pressure : 0.5);
    const tx1 = p1.tiltX || 0;
    const ty1 = p1.tiltY || 0;
    const tx2 = p2.tiltX || 0;
    const ty2 = p2.tiltY || 0;
    const t1Norm = (!tx1 && !ty1) ? 0 : computeTiltNorm(p1);
    const t2Norm = (!tx2 && !ty2) ? 0 : computeTiltNorm(p2);
    const segLen = fastHypot(p2.x - p1.x, p2.y - p1.y);
    const steps = (disableVisualFilters || isLowDprLod)
      ? Math.min(4, Math.max(1, Math.ceil(segLen / 10)))
      : computePlatformSegmentSteps(segLen, smoothness, plat, caps, opts);

    if (steps <= 1) {
      if (_pSpineLen === 0) {
        _pushPSpine(p1.x, p1.y, w1, pr1, t1Norm, tx1, ty1, 0, i - 1);
      }
      _pushPSpine(p2.x, p2.y, w2, pr2, t2Norm, tx2, ty2, spineMinDistSq, i);
      continue;
    }

    const segOpts = (i === startAt && startAt > 1 && opts && opts.curveInterpolation === 'quadratic')
      ? { ...opts, platform: plat, quadStartAtVertex: true }
      : (opts && opts.platform ? opts : { ...(opts || {}), platform: plat });
    prepareSegmentCurve(_pencilSegCurve, p0, p1, p2, p3, segLen, smoothness, segOpts);
    if (_pSpineLen === 0) {
      if (i === startAt && startAt > 1 && !_pencilSegCurve.linear && _pencilSegCurve.isBSpline) {
        evalSegmentCurveInto(_pencilPtB, p1, p2, _pencilSegCurve, 0);
        _pushPSpine(_pencilPtB.x, _pencilPtB.y, w1, pr1, t1Norm, tx1, ty1, 0, i - 1);
      } else {
        _pushPSpine(p1.x, p1.y, w1, pr1, t1Norm, tx1, ty1, 0, i - 1);
      }
    }
    for (let s = 0; s < steps; s++) {
      const f = (s + 1) / steps;
      evalSegmentCurveInto(_pencilPtB, p1, p2, _pencilSegCurve, f);
      _pushPSpine(
        _pencilPtB.x,
        _pencilPtB.y,
        w1 + (w2 - w1) * f,
        pr1 + (pr2 - pr1) * f,
        t1Norm + (t2Norm - t1Norm) * f,
        tx1 + (tx2 - tx1) * f,
        ty1 + (ty2 - ty1) * f,
        spineMinDistSq,
        i
      );
    }
  }

  // Garantisce sempre l'endpoint esatto
  if (_pSpineLen > 0 && toIdx < pts.length) {
    const endP = pts[toIdx];
    if (endP) {
      const last = _pSpineLen - 1;
      const prEnd = (smoothedPressures && smoothedPressures[toIdx] != null)
        ? smoothedPressures[toIdx]
        : (endP.pressure != null ? endP.pressure : 0.5);
      const txEnd = endP.tiltX || 0;
      const tyEnd = endP.tiltY || 0;
      const tEndNorm = (!txEnd && !tyEnd) ? 0 : computeTiltNorm(endP);
      const dx = endP.x - _pSpineX[last];
      const dy = endP.y - _pSpineY[last];
      if (dx * dx + dy * dy < 0.04) {
        _pSpineX[last] = endP.x;
        _pSpineY[last] = endP.y;
        _pSpineW[last] = widths[toIdx];
        _pSpineP[last] = prEnd;
        _pSpineT[last] = tEndNorm;
        _pSpineTX[last] = txEnd;
        _pSpineTY[last] = tyEnd;
        _pSpineVtx[last] = toIdx;
      } else {
        _pushPSpine(endP.x, endP.y, widths[toIdx], prEnd, tEndNorm, txEnd, tyEnd, 0, toIdx);
      }
    }
  }
  return _pSpineLen;
}

/**
 * Stampa un singolo timbro organico di grafite dal 2×2 atlas (con modulazione world-locked
 * del dente carta e allungamento opzionale da inclinazione stilo).
 */
function _stampGraphiteDab(
  ctx,
  atlasImg,
  x,
  y,
  diameter,
  pressure,
  tilt,
  tiltX,
  tiltY,
  baseOpacity,
  dabIndex,
  seed,
  normClip,
  fastMode,
  baseTransform = null,
  hardnessProfile = PENCIL_HARDNESS_PROFILES.HB
) {
  // Allungamento elittico guidato dal fianco della mina quando lo stilo è inclinato
  const stretch = tilt > 0.22 ? 1.0 + (tilt - 0.22) * 1.85 : 1.0;
  const minor = Math.max(1.2, diameter * (tilt > 0.22 ? 1.28 : 1.12));
  const major = minor * stretch;
  // Pending strokes used to stamp their entire length. For this path use
  // the rotated rectangle's half diagonal plus jitter and filtering margin.
  const boundR = normClip?.pending ? major * 0.71 + 4 : major * 0.58;

  if (normClip) {
    if (
      x + boundR < normClip.minX ||
      x - boundR > normClip.maxX ||
      y + boundR < normClip.minY ||
      y - boundR > normClip.maxY
    ) {
      if (_pencilDiag) _pencilDiag.skippedDabs++;
      return;
    }
  }

  // Modulazione world-locked sulla mappa altezze della pagina (O(1), zero trig)
  const tooth = _samplePaperToothAt(x, y);
  // I tratti sottili (<= 4.5 px) e leggeri risentono di più delle valli → effetto mina reale
  const thinBoost = (diameter <= 4.5 ? 0.38 : 0.22) * hardnessProfile.toothScale;
  const pClamped = pressure < 0 ? 0 : (pressure > 1 ? 1 : pressure);
  const toothGate = 0.22 + 0.78 * (1 - pClamped * 0.68);
  const toothMod = 1 - Math.min(0.85, thinBoost * toothGate * (1 - tooth));

  // Curva opacità leggermente più reattiva a pressione bassa/media (0.66..1.00 invariati agli estremi)
  const pBoost = Math.pow(pClamped, 0.72);
  const pFactor = 0.66 + 0.34 * pBoost;
  const tiltFade = tilt > 0.22 ? (1 / Math.pow(stretch, 0.42)) : 1.0;
  const dabAlpha = baseOpacity * pFactor * toothMod * tiltFade * hardnessProfile.alphaScale * (fastMode ? 1.0 : 0.88);
  if (dabAlpha <= 0.015) {
    if (_pencilDiag) _pencilDiag.skippedDabs++;
    return;
  }

  const h = _fastHashUint(((dabIndex * 73856093) ^ seed) >>> 0);
  const variant = h & 3;
  const sx = (variant & 1) * STAMP_CELL_SIZE;
  const sy = ((variant >> 1) & 1) * STAMP_CELL_SIZE;

  // Micro-jitter deterministico (solo < 10% del diametro) per rompere bordi paralleli
  const jitterAmp = Math.min(0.85, diameter * 0.08);
  const jx = (((h >>> 2) & 0xFF) / 255 - 0.5) * jitterAmp;
  const jy = (((h >>> 10) & 0xFF) / 255 - 0.5) * jitterAmp;

  ctx.globalAlpha = dabAlpha > 1 ? 1 : dabAlpha;

  // I tratti dritti (~96%) riusano le 4 varianti già pre-ruotate nell'atlante evitando
  // setTransform/cos/sin per singolo dab; la rotazione dinamica resta attiva solo su tilt reale.
  if (stretch <= 1.08) {
    if (baseTransform && baseTransform.dirty) {
      ctx.setTransform(baseTransform.a, baseTransform.b, baseTransform.c, baseTransform.d, baseTransform.e, baseTransform.f);
      baseTransform.dirty = false;
    }
    if (_pencilDiag) _pencilDiag.dabs++;
    ctx.drawImage(
      atlasImg,
      sx,
      sy,
      STAMP_CELL_SIZE,
      STAMP_CELL_SIZE,
      x + jx - minor * 0.5,
      y + jy - minor * 0.5,
      minor,
      minor
    );
    return;
  }
  if (_pencilDiag) {
    _pencilDiag.dabs++;
    _pencilDiag.rotatedDabs++;
  }

  // Rotazione deterministica per evitare banding; su tilt segue l'azimuth reale dello stilo
  let angle;
  if (stretch > 1.08 && (tiltX !== 0 || tiltY !== 0)) {
    angle = Math.atan2(tiltY, tiltX) + (((h >>> 18) & 0x3F) / 63 - 0.5) * 0.14;
  } else {
    angle = (((h >>> 18) & 0xFF) / 255) * Math.PI * 2;
  }

  if (baseTransform) {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const tx = x + jx;
    const ty = y + jy;
    ctx.setTransform(
      baseTransform.a * cos + baseTransform.c * sin,
      baseTransform.b * cos + baseTransform.d * sin,
      -baseTransform.a * sin + baseTransform.c * cos,
      -baseTransform.b * sin + baseTransform.d * cos,
      baseTransform.a * tx + baseTransform.c * ty + baseTransform.e,
      baseTransform.b * tx + baseTransform.d * ty + baseTransform.f
    );
    baseTransform.dirty = true;
    ctx.drawImage(
      atlasImg,
      sx,
      sy,
      STAMP_CELL_SIZE,
      STAMP_CELL_SIZE,
      -major * 0.5,
      -minor * 0.5,
      major,
      minor
    );
    return;
  }

  ctx.save();
  ctx.translate(x + jx, y + jy);
  ctx.rotate(angle);
  ctx.drawImage(
    atlasImg,
    sx,
    sy,
    STAMP_CELL_SIZE,
    STAMP_CELL_SIZE,
    -major * 0.5,
    -minor * 0.5,
    major,
    minor
  );
  ctx.restore();
}

function _computeDabSpacing(diameter, fastMode, isLowDprLod) {
  const baseFrac = fastMode ? 0.42 : (isLowDprLod ? 0.48 : 0.27);
  const minStep = fastMode ? 1.15 : 0.72;
  const maxStep = fastMode ? 8.5 : 5.5;
  const step = diameter * baseFrac;
  return step < minStep ? minStep : (step > maxStep ? maxStep : step);
}

function _renderFallbackCircleSpine(ctx, m, minWidthFloor, resolvedColor, opacity, normClip, initialDabCount, hardnessProfile = PENCIL_HARDNESS_PROFILES.HB) {
  const pMid = _pSpineP[Math.min(m - 1, m >> 1)];
  const pTier = Math.max(0, Math.min(1, pMid + hardnessProfile.pressureBias));
  const pat = _graphitePatternFor(ctx, resolvedColor, resolvePencilGrainTier(pTier));
  ctx.fillStyle = pat || resolvedColor;
  ctx.globalAlpha = Math.min(1, opacity * computePencilLayerAlphas(pMid, _pSpineT[0], Boolean(pat)).outer * hardnessProfile.alphaScale);

  let emitted = 0;
  for (let i = 0; i < m; i++) {
    const x = _pSpineX[i];
    const y = _pSpineY[i];
    const r = Math.max(minWidthFloor, _pSpineW[i]) * 0.5;
    if (normClip) {
      const pad = r * (1 + _pSpineT[i] * 1.4) + 2;
      if (
        x + pad < normClip.minX ||
        x - pad > normClip.maxX ||
        y + pad < normClip.minY ||
        y - pad > normClip.maxY
      ) {
        continue;
      }
    }
    if (emitted === 0) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
    } else {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, Math.PI * 2);
    }
    emitted++;
  }
  if (emitted > 0) {
    ctx.fill();
  }
  return { rem: 0, dabCount: initialDabCount + m };
}

/**
 * Renderizza la spina `_pSpine*[0..m-1]` come sequenza di timbri organici di grafite.
 * Restituisce il resto di arco e il contatore dab per continuità live incrementale esatta.
 */
function _renderStampSpine(
  ctx,
  m,
  minWidthFloor,
  resolvedColor,
  opacity,
  seed,
  normClip,
  opts,
  initialRem = 0,
  initialDabCount = 0,
  drawFirstStation = true,
  checkpointState = null,
  checkpointStartVtx = 0,
  hardness = DEFAULT_PENCIL_HARDNESS
) {
  const hardnessProfile = resolvePencilHardnessProfile(hardness);
  const renderDpr = opts?.renderDpr;
  const isLowDprLod = Number.isFinite(renderDpr) && renderDpr > 0 && renderDpr <= 0.75;
  const fastMode = Boolean(opts?.fastTransient) || isLowDprLod;
  const hasDrawImage = typeof ctx.drawImage === 'function';

  // Fallback per mock/headless senza `drawImage` (rispetta comunque `normClip`)
  if (!hasDrawImage) {
    return _renderFallbackCircleSpine(ctx, m, minWidthFloor, resolvedColor, opacity, normClip, initialDabCount, hardnessProfile);
  }

  // Cache locale per evitare lookup ripetuti su Map ad ogni dab nello stesso tratto
  const cachedAtlasImgs = [null, null, null, null];
  const resolveAtlasForTier = (tier) => {
    const safeT = tier < 0 ? 0 : (tier > 3 ? 3 : tier);
    const hit = cachedAtlasImgs[safeT];
    if (hit) return hit;
    const entry = _getGraphiteStampAtlasEntry(resolvedColor, safeT);
    const img = entry ? (entry.bitmap || entry.canvas) : null;
    if (img) cachedAtlasImgs[safeT] = img;
    return img;
  };

  const biasPressureForTier = (pVal) => {
    const raw = pVal + hardnessProfile.pressureBias;
    return raw < 0 ? 0 : (raw > 1 ? 1 : raw);
  };

  // Se l'atlante non può essere allocato (es. context headless o errore surface), ripiega
  // sul fallback vettoriale invece di lasciare il tratto completamente invisibile.
  const firstTierImg = resolveAtlasForTier(resolvePencilGrainTier(biasPressureForTier(_pSpineP[0])));
  if (!firstTierImg) {
    return _renderFallbackCircleSpine(ctx, m, minWidthFloor, resolvedColor, opacity, normClip, initialDabCount, hardnessProfile);
  }

  // Seleziona il tier in modo continuo con leggero dithering stocastico tra fasce vicine:
  // elimina completamente gli stacchi netti su rampe di pressione senza doppi drawImage!
  const pickSmoothTierForPressure = (pVal, dabIdx) => {
    const cp = biasPressureForTier(pVal);
    if (cp < 0.24) return 0;
    if (cp < 0.40) return ((_fastHashUint((dabIdx * 2654435761) ^ seed) & 0xFF) / 255) < ((cp - 0.24) / 0.16) ? 1 : 0;
    if (cp < 0.46) return 1;
    if (cp < 0.62) return ((_fastHashUint((dabIdx * 2654435761) ^ seed) & 0xFF) / 255) < ((cp - 0.46) / 0.16) ? 2 : 1;
    if (cp < 0.68) return 2;
    if (cp < 0.84) return ((_fastHashUint((dabIdx * 2654435761) ^ seed) & 0xFF) / 255) < ((cp - 0.68) / 0.16) ? 3 : 2;
    return 3;
  };

  // Do not skip whole segments here: their accumulated spacing and random
  // sequence must be identical to an unclipped pending overlay.
  const dabClip = normClip || (opts?.pendingDabClip ? { ...opts.pendingDabClip, pending: true } : null);
  let baseTransform = null;
  if (typeof ctx.getTransform === 'function' && typeof ctx.setTransform === 'function') {
    const m0 = ctx.getTransform();
    if (
      m0 &&
      Number.isFinite(m0.a) &&
      Number.isFinite(m0.b) &&
      Number.isFinite(m0.c) &&
      Number.isFinite(m0.d) &&
      Number.isFinite(m0.e) &&
      Number.isFinite(m0.f)
    ) {
      baseTransform = { a: m0.a, b: m0.b, c: m0.c, d: m0.d, e: m0.e, f: m0.f, dirty: false };
    }
  }

  let rem = initialRem;
  let dabCount = initialDabCount;

  // Stazione iniziale (solo inizio tratto o render completo)
  if (drawFirstStation) {
    const p0 = _pSpineP[0];
    const w0 = Math.max(minWidthFloor, _pSpineW[0]);
    const img0 = resolveAtlasForTier(resolvePencilGrainTier(biasPressureForTier(p0)));
    if (img0) {
      _stampGraphiteDab(
        ctx, img0,
        _pSpineX[0], _pSpineY[0], w0, p0,
        _pSpineT[0], _pSpineTX[0], _pSpineTY[0],
        opacity, dabCount++, seed, dabClip, fastMode, baseTransform, hardnessProfile
      );
    }
  }

  let lastSavedVtx = checkpointStartVtx - 1;
  for (let i = 1; i < m; i++) {
    const segVtx = _pSpineVtx[i];
    if (checkpointState && segVtx > lastSavedVtx + 1) {
      for (let v = lastSavedVtx + 1; v < segVtx; v++) {
        _recordDabCheckpoint(checkpointState, v + 1, rem, dabCount);
      }
      lastSavedVtx = segVtx - 1;
    }

    const x0 = _pSpineX[i - 1];
    const y0 = _pSpineY[i - 1];
    const x1 = _pSpineX[i];
    const y1 = _pSpineY[i];
    const dx = x1 - x0;
    const dy = y1 - y0;
    const segLen = fastHypot(dx, dy);
    if (segLen >= 0.001) {
      const w0 = Math.max(minWidthFloor, _pSpineW[i - 1]);
      const w1 = Math.max(minWidthFloor, _pSpineW[i]);
      const p0 = _pSpineP[i - 1];
      const p1 = _pSpineP[i];
      const t0 = _pSpineT[i - 1];
      const t1 = _pSpineT[i];
      const tx0 = _pSpineTX[i - 1];
      const ty0 = _pSpineTY[i - 1];
      const tx1 = _pSpineTX[i];
      const ty1 = _pSpineTY[i];

      const avgW = (w0 + w1) * 0.5;
      const spacing = _computeDabSpacing(avgW, fastMode, isLowDprLod);

      // Quick clip reject dell'intero segmento
      if (normClip) {
        const segPad = avgW * (1.2 + Math.max(t0, t1) * 1.4) + 2;
        const minX = (x0 < x1 ? x0 : x1) - segPad;
        const maxX = (x0 > x1 ? x0 : x1) + segPad;
        const minY = (y0 < y1 ? y0 : y1) - segPad;
        const maxY = (y0 > y1 ? y0 : y1) + segPad;
        if (maxX < normClip.minX || minX > normClip.maxX || maxY < normClip.minY || minY > normClip.maxY) {
          const total = rem + segLen;
          const skipped = Math.floor(total / spacing);
          rem = total - skipped * spacing;
          dabCount += skipped;
        } else {
          let d = spacing - rem;
          if (d <= segLen) {
            const invSeg = 1 / segLen;
            while (d <= segLen) {
              const f = d * invSeg;
              const px = x0 + dx * f;
              const py = y0 + dy * f;
              const pw = w0 + (w1 - w0) * f;
              const pp = p0 + (p1 - p0) * f;
              const pt = t0 + (t1 - t0) * f;
              const ptx = tx0 + (tx1 - tx0) * f;
              const pty = ty0 + (ty1 - ty0) * f;
              const img = resolveAtlasForTier(pickSmoothTierForPressure(pp, dabCount));
              if (img) {
                _stampGraphiteDab(
                  ctx, img, px, py, pw, pp, pt, ptx, pty,
                  opacity, dabCount, seed, dabClip, fastMode, baseTransform, hardnessProfile
                );
              }
              dabCount++;
              d += spacing;
            }
            rem = segLen - (d - spacing);
          } else {
            rem += segLen;
          }
        }
      } else {
        let d = spacing - rem;
        if (d <= segLen) {
          const invSeg = 1 / segLen;
          while (d <= segLen) {
            const f = d * invSeg;
            const px = x0 + dx * f;
            const py = y0 + dy * f;
            const pw = w0 + (w1 - w0) * f;
            const pp = p0 + (p1 - p0) * f;
            const pt = t0 + (t1 - t0) * f;
            const ptx = tx0 + (tx1 - tx0) * f;
            const pty = ty0 + (ty1 - ty0) * f;
            const img = resolveAtlasForTier(pickSmoothTierForPressure(pp, dabCount));
            if (img) {
              _stampGraphiteDab(
                ctx, img, px, py, pw, pp, pt, ptx, pty,
                opacity, dabCount, seed, dabClip, fastMode, baseTransform, hardnessProfile
              );
            }
            dabCount++;
            d += spacing;
          }
          rem = segLen - (d - spacing);
        } else {
          rem += segLen;
        }
      }
    }

    if (checkpointState && segVtx >= checkpointStartVtx && (i === m - 1 || _pSpineVtx[i + 1] !== segVtx)) {
      _recordDabCheckpoint(checkpointState, segVtx + 1, rem, dabCount);
      lastSavedVtx = segVtx;
    }
  }

  if (baseTransform && baseTransform.dirty) {
    ctx.setTransform(baseTransform.a, baseTransform.b, baseTransform.c, baseTransform.d, baseTransform.e, baseTransform.f);
  }
  return { rem, dabCount };
}

export function renderPencilDot(ctx, pt, w, resolvedColor, opacity, seed = 0x5F3759DF, widthScale = 1, hardness = DEFAULT_PENCIL_HARDNESS) {
  const hardnessProfile = resolvePencilHardnessProfile(hardness);
  const p = pt?.pressure != null ? pt.pressure : 0.5;
  const tx = pt?.tiltX || 0;
  const ty = pt?.tiltY || 0;
  const tilt = (!tx && !ty) ? 0 : computeTiltNorm(pt);
  const ws = (Number.isFinite(widthScale) && widthScale > 0 && widthScale < 1) ? widthScale : 1.0;
  const diameter = Math.max(1.2 * ws, w || 2);
  const pTier = Math.max(0, Math.min(1, p + hardnessProfile.pressureBias));
  const tier = resolvePencilGrainTier(pTier);

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  if (typeof ctx.drawImage === 'function') {
    const entry = _getGraphiteStampAtlasEntry(resolvedColor, tier);
    const img = entry ? (entry.bitmap || entry.canvas) : null;
    if (img) {
      // Un singolo punto: doppia stampa sovrapposta leggermente più piena
      _stampGraphiteDab(ctx, img, pt.x, pt.y, diameter * 1.12, Math.max(0.35, p), tilt, tx, ty, opacity, 0, seed, null, false, null, hardnessProfile);
      _stampGraphiteDab(ctx, img, pt.x, pt.y, diameter * 0.92, Math.max(0.35, p), tilt, tx, ty, opacity, 1, seed ^ 0x359c449b, null, false, null, hardnessProfile);
      ctx.restore();
      return;
    }
  }

  const pattern = _graphitePatternFor(ctx, resolvedColor, tier);
  const hasPattern = Boolean(pattern);
  const alphas = computePencilLayerAlphas(p, tilt, hasPattern);
  const r = diameter * 0.5;
  ctx.fillStyle = pattern || resolvedColor;
  ctx.globalAlpha = Math.min(1, opacity * alphas.outer * 1.1 * hardnessProfile.alphaScale);
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

const _LIVE_DAB_CHECKPOINT_MAX = 256;

function _recordDabCheckpoint(dabState, vertexIdx, rem, dabCount) {
  if (!dabState || !Number.isFinite(vertexIdx) || vertexIdx < 0) return;
  if (!dabState.checkpoints) dabState.checkpoints = new Map();
  if (dabState.checkpoints.has(vertexIdx)) {
    dabState.checkpoints.delete(vertexIdx);
  }
  dabState.checkpoints.set(vertexIdx, { rem, dabCount });
  if (dabState.checkpoints.size > _LIVE_DAB_CHECKPOINT_MAX) {
    const oldest = dabState.checkpoints.keys().next().value;
    dabState.checkpoints.delete(oldest);
  }
}

export function renderPencilIncrementalSegment(ctx, stroke, pts, batchWidths, firstSegEnd, n, smoothness, resolvedColor, opts = null) {
  const ws = (stroke && Number.isFinite(stroke.widthScale) && stroke.widthScale > 0 && stroke.widthScale < 1)
    ? stroke.widthScale
    : 1.0;
  const m = _buildPencilSpineSoA(pts, batchWidths, firstSegEnd, n - 1, smoothness, opts);
  if (m === 0) return;

  const normClip = _normalizePencilClipRect(opts?.clipRect);
  const opacity = (opts && Number.isFinite(opts.opacity)) ? opts.opacity : 1.0;
  const seed = computeStrokeSeed(stroke);
  const isStart = firstSegEnd <= 1;
  const isRolling = Boolean(opts?.rollingTailRedraw);

  // Ripristina la fase esatta (rem/dabCount) al vertice di partenza tramite WeakMap,
  // così anche `rollingTailRedraw` su vertici intermedi mantiene allineati grana, varianti e opacità.
  const prevState = (!isStart && stroke) ? _liveDabState.get(stroke) : null;
  const startCheckpoint = prevState?.checkpoints?.get(firstSegEnd) || null;
  const resumeState = startCheckpoint || (!isRolling ? prevState : null);
  const initialRem = resumeState ? resumeState.rem : 0;
  const initialCount = resumeState ? resumeState.dabCount : 0;

  const nextState = stroke ? (prevState || { rem: 0, dabCount: 0, checkpoints: new Map() }) : null;
  if (nextState) {
    if (isStart) {
      nextState.checkpoints.clear();
      _recordDabCheckpoint(nextState, 1, 0, 1);
    } else if (!startCheckpoint) {
      _recordDabCheckpoint(nextState, firstSegEnd, initialRem, initialCount);
    }
  }

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  const res = _renderStampSpine(
    ctx,
    m,
    1.15 * ws,
    resolvedColor,
    opacity,
    seed,
    normClip,
    opts,
    initialRem,
    initialCount,
    isStart,
    nextState,
    Math.max(1, firstSegEnd),
    stroke?.pencilHardness || opts?.pencilHardness || DEFAULT_PENCIL_HARDNESS
  );
  ctx.restore();

  if (stroke && nextState) {
    nextState.rem = res.rem;
    nextState.dabCount = res.dabCount;
    _recordDabCheckpoint(nextState, n, res.rem, res.dabCount);
    _liveDabState.set(stroke, nextState);
  }
}

// Full strokes do not use live vertex checkpoints. Store only the seven
// Float32 channels needed to replay the same dabs with any clip or colour.
function fullPencilSpine(pts, widths, smoothness, opts) {
  const key = opts?.editKey;
  if (!key) return _buildPencilSpineSoA(pts, widths, 1, pts.length - 1, smoothness, opts);
  const cached = getEditGeometry(widths, key, opts.editStats, true);
  if (cached) {
    const n = cached.length / 7;
    _pSpineLen = 0;
    _ensurePSpineCap(n);
    const channels = [_pSpineX, _pSpineY, _pSpineW, _pSpineP, _pSpineT, _pSpineTX, _pSpineTY];
    for (let i = 0; i < channels.length; i++) channels[i].set(cached.subarray(i * n, (i + 1) * n));
    _pSpineLen = n;
    return n;
  }
  const n = _buildPencilSpineSoA(pts, widths, 1, pts.length - 1, smoothness, opts);
  if (n && n <= 3072) {
    const data = new Float32Array(7 * n);
    const channels = [_pSpineX, _pSpineY, _pSpineW, _pSpineP, _pSpineT, _pSpineTX, _pSpineTY];
    for (let i = 0; i < channels.length; i++) data.set(channels[i].subarray(0, n), i * n);
    keepEditGeometry(widths, key, data, data.byteLength);
  }
  return n;
}

export function renderPencilGraphiteStroke(ctx, stroke, pts, widths, smoothness, resolvedColor, opacity, opts = null) {
  const diag = _pencilDiag;
  const tStart = diag ? performance.now() : 0;
  const m = fullPencilSpine(pts, widths, smoothness, opts);
  if (m === 0) return;

  const normClip = _normalizePencilClipRect(opts?.clipRect);
  const ws = (stroke && Number.isFinite(stroke.widthScale) && stroke.widthScale > 0 && stroke.widthScale < 1)
    ? stroke.widthScale
    : 1.0;
  const seed = computeStrokeSeed(stroke);

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  _renderStampSpine(
    ctx,
    m,
    1.15 * ws,
    resolvedColor,
    opacity,
    seed,
    normClip,
    opts,
    0,
    0,
    true,
    null,
    0,
    stroke?.pencilHardness || opts?.pencilHardness || DEFAULT_PENCIL_HARDNESS
  );
  ctx.restore();
  if (diag) {
    diag.strokes++;
    diag.ms += performance.now() - tStart;
  }
}

export function renderPencilPreviewStroke(ctx, pts, widths, resolvedColor, opacity = 1.0, opts = null) {
  if (!pts || pts.length === 0) return;
  const hardness = opts?.pencilHardness || DEFAULT_PENCIL_HARDNESS;
  if (pts.length === 1) {
    renderPencilDot(ctx, pts[0], widths[0], resolvedColor, opacity, 0x5F3759DF, 1, hardness);
    return;
  }
  const n = pts.length;
  _pSpineLen = 0;
  for (let i = 0; i < n; i++) {
    const pt = pts[i];
    const p = pt.pressure != null ? pt.pressure : 0.5;
    const tx = pt.tiltX || 0;
    const ty = pt.tiltY || 0;
    _pushPSpine(
      pt.x,
      pt.y,
      widths[i] != null ? widths[i] : 3,
      p,
      (!tx && !ty) ? 0 : computeTiltNorm(pt),
      tx,
      ty,
      0
    );
  }
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  _renderStampSpine(ctx, n, 1.15, resolvedColor, opacity, 0x5F3759DF, null, opts, 0, 0, true, null, 0, hardness);
  ctx.restore();
}
