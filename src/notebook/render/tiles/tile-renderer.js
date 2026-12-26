/**
 * @module notebook/render/tiles/tile-renderer
 *
 * Rasterizzatore puro (zero DOM) per tile logiche 256×256 condiviso tra
 * `render.worker.js` (`OffscreenCanvas` -> `ImageBitmap`) e main thread
 * (`HTMLCanvasElement` fallback).
 *
 * Separa in modo pulito:
 *   - `hlSurface`: livello evidenziatore unificato (zero accumulo tra passate)
 *   - `inkSurface`: inchiostri (`pen`, `pencil`, `marker` e target/forme)
 * mantenendo le tile 100% indipendenti da pattern carta, tema sfondo e caselle di testo.
 */

import { copyChannels } from '../../../shared/persistence/point-format.js';
import { decodePoints, strokePointCount } from '../../../shared/persistence/stroke-points.js';
import { getRawStrokeBBox, bboxesOverlap, setNonEnumerable } from '../stroke-geometry.js';
import { getStrokeBaseSize } from '../canvas-helpers.js';
import { DEFAULT_PENCIL_HARDNESS, normalizePencilHardness } from '../../../shared/core/stylus-data.js';
import { renderFullStroke } from '../stroke-renderer.js';
import { computeHighlighterLayerParams, acquireClearedHighlighterLayer } from '../highlighter-layer.js';
import { DEFAULT_SMOOTHING_ALGORITHM } from '../../tools/filters/post-smoothing.js';
import { createCanvasSurface, releaseCanvasSurface } from '../canvas-factory.js';
import {
  getTileRevisionTokens,
  installCachedTile,
  invalidatePageTiles,
  invalidateTilesForStroke,
  patchTileCacheEntriesInRect
} from './tile-cache.js';
import { querySpatialIndicesForRect } from '../../ink-engine/spatial-index.js';

export const SCRIBBLE_TARGET_COLOR = 'rgba(239, 68, 68, 0.75)';

/**
 * Costruisce le opzioni coerenti per `renderFullStroke` a partire da un `renderContext`
 * condiviso tra main thread, Render Worker, tile cache, overview e pending overlay.
 */
export function buildStrokeRenderOptsFromContext(renderContext, extraOpts = null) {
  const pipe = renderContext?.inkPipeline || null;
  const base = renderContext
    ? {
        platformFamily: renderContext.platformFamily || 'desktop',
        defaultSmoothing: renderContext.defaultSmoothing != null ? renderContext.defaultSmoothing : 0,
        defaultSmoothingAlgorithm: renderContext.defaultSmoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM,
        physicalDensityRatio: renderContext.physicalDensityRatio ?? null,
        diagonalWobbleStrength: renderContext.diagonalWobbleStrength,
        legacySmoothingStrength: renderContext.legacySmoothingStrength,
        widthSmoothingStrength: renderContext.widthSmoothingStrength,
        caps: renderContext.caps || null,
        ...(pipe
          ? {
              enablePostSmoothing: pipe.enablePostSmoothing !== false,
              enableZoomOutPostSmoothing: pipe.enableZoomOutPostSmoothing !== false,
              enableDiagonalWobbleFilter: pipe.enableDiagonalWobbleFilter === true,
              enableWidthSmoothing: pipe.enableWidthSmoothing !== false,
              enableSpeedWidthModulation: pipe.enableSpeedWidthModulation !== false,
              enableDirectionalNib: pipe.enableDirectionalNib !== false,
              inkFillMode: pipe.inkFillMode || (pipe.useQuadCircleFill === false ? 'continuous' : 'quadCircle'),
              useQuadCircleFill: pipe.inkFillMode ? pipe.inkFillMode === 'quadCircle' : Boolean(pipe.useQuadCircleFill),
              enableDynamicEntryTaper: Boolean(pipe.enableDynamicEntryTaper),
              disableVisualFilters: Boolean(pipe.disableVisualFilters)
            }
          : {})
      }
    : {};
  if (renderContext?.stampGeometry) base.stampGeometry = renderContext.stampGeometry;
  return extraOpts ? { ...base, ...extraOpts } : base;
}

/**
 * Raccoglie gli indici/riferimenti dei tratti che intersecano `tile`
 * mantenendo l'ordine originale dei tratti nella pagina.
 * Accetta sia l'array `strokes` sia `pageData` per sfruttare la griglia spaziale O(K).
 */
export function collectTileStrokes(
  strokesOrPage,
  tile,
  { selectedSet = null, targetSet = null, pageData = null, queryPad = 48 } = {}
) {
  const hlStrokes = [];
  const inkStrokes = [];
  const hlIndices = [];
  const inkIndices = [];
  let hasExcludedOverlap = false;

  const resolvedPage = (!Array.isArray(strokesOrPage) && strokesOrPage && Array.isArray(strokesOrPage.strokes))
    ? strokesOrPage
    : pageData;
  const strokes = Array.isArray(strokesOrPage)
    ? strokesOrPage
    : resolvedPage?.strokes;

  if (!Array.isArray(strokes) || !tile) {
    return { hlStrokes, inkStrokes, hlIndices, inkIndices, hasExcludedOverlap };
  }

  const candidateIndices = resolvedPage
    ? querySpatialIndicesForRect(resolvedPage, tile, queryPad)
    : null;
  const iterLen = candidateIndices ? candidateIndices.length : strokes.length;

  for (let k = 0; k < iterLen; k++) {
    const i = candidateIndices ? candidateIndices[k] : k;
    const stroke = strokes[i];
    if (!strokePointCount(stroke)) continue;
    const raw = getRawStrokeBBox(stroke);
    if (!raw) continue;
    const baseSize = getStrokeBaseSize(stroke);
    const pad = stroke.tool === 'highlighter'
      ? Math.max(24, baseSize * 2.5 + 10)
      : Math.max(20, baseSize * 2 + 12);
    if (!bboxesOverlap(raw, tile, pad)) continue;

    if (selectedSet && selectedSet.has(stroke)) {
      hasExcludedOverlap = true;
      continue;
    }

    const isTarget = Boolean(targetSet && targetSet.has(stroke));
    if (isTarget) {
      hasExcludedOverlap = true;
    }

    if (stroke.tool === 'highlighter' && !isTarget) {
      hlStrokes.push(stroke);
      hlIndices.push(i);
    } else {
      inkStrokes.push(stroke);
      inkIndices.push(i);
    }
  }

  return {
    hlStrokes,
    inkStrokes,
    hlIndices,
    inkIndices,
    hasExcludedOverlap
  };
}

function _hydratePostSmoothCache(stroke) {
  if (
    stroke &&
    !stroke._postSmoothCache &&
    stroke.postSmoothCache &&
    typeof stroke.postSmoothCache.key === 'string' &&
    Array.isArray(stroke.postSmoothCache.points)
  ) {
    setNonEnumerable(stroke, '_postSmoothCache', stroke.postSmoothCache);
  }
}

export function serializeStrokeForRenderWorker(stroke) {
  if (!stroke) return null;
  const pts = stroke._deferredPoints ? decodePoints(stroke._deferredPoints) : stroke.points;
  if (!Array.isArray(pts)) return null;
  const points = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    points[i] = {
      x: p.x,
      y: p.y,
      pressure: p.pressure != null ? p.pressure : 0.5,
      tiltX: p.tiltX || 0,
      tiltY: p.tiltY || 0,
      twist: p.twist || 0,
      speed: p.speed || 0,
      pointerType: p.pointerType || 'pen',
      timeStamp: p.timeStamp || 0
    };
  }
  let postSmoothCache = null;
  const cachedSmooth = stroke._postSmoothCache;
  if (cachedSmooth && typeof cachedSmooth.key === 'string' && Array.isArray(cachedSmooth.points)) {
    const sPts = cachedSmooth.points;
    const copied = new Array(sPts.length);
    for (let i = 0; i < sPts.length; i++) {
      const sp = sPts[i];
      copied[i] = {
        x: sp.x,
        y: sp.y,
        pressure: sp.pressure != null ? sp.pressure : 0.5,
        tiltX: sp.tiltX || 0,
        tiltY: sp.tiltY || 0,
        twist: sp.twist || 0,
        speed: sp.speed || 0,
        pointerType: sp.pointerType || 'pen',
        timeStamp: sp.timeStamp || 0
      };
    }
    postSmoothCache = {
      key: cachedSmooth.key,
      points: copied
    };
  }
  return {
    tool: stroke.tool,
    color: stroke.color,
    size: stroke.size,
    opacity: stroke.opacity,
    style: stroke.style || 'solid',
    smoothing: stroke.smoothing,
    smoothingAlgorithm: stroke.smoothingAlgorithm || null,
    ...(stroke.curveInterpolation && stroke.curveInterpolation !== 'catmull-rom'
      ? { curveInterpolation: stroke.curveInterpolation }
      : {}),
    ...(stroke.curveInterpolation === 'cardinal' && Number.isFinite(stroke.curveTension)
      ? { curveTension: stroke.curveTension }
      : {}),
    captureScale: stroke.captureScale || 1.0,
    ...(Number.isFinite(stroke.widthScale) && stroke.widthScale > 0 && stroke.widthScale !== 1
      ? { widthScale: stroke.widthScale }
      : {}),
    ...(stroke.postBaked ? { postBaked: true } : {}),
    ...(Number.isInteger(stroke.grainSeed) ? { grainSeed: stroke.grainSeed } : {}),
    ...(stroke.tool === 'pencil' && stroke.pencilHardness && normalizePencilHardness(stroke.pencilHardness) !== DEFAULT_PENCIL_HARDNESS
      ? { pencilHardness: normalizePencilHardness(stroke.pencilHardness) }
      : {}),
    ...(stroke.cumulativeOverlap ? { cumulativeOverlap: true } : {}),
    isShape: !!stroke.isShape,
    inkParams: stroke.inkParams ? { ...stroke.inkParams } : null,
    postSmoothCache,
    points
  };
}

export const WORKER_PACKED_STRIDE = 9;

function _pointerTypeToWorkerInt(pt) {
  switch (pt) {
    case 'touch': return 1;
    case 'mouse': return 2;
    case 'eraser': return 3;
    default: return 0;
  }
}

function _workerIntToPointerType(n) {
  switch (n) {
    case 1: return 'touch';
    case 2: return 'mouse';
    case 3: return 'eraser';
    default: return 'pen';
  }
}

function _resolveBaseTimestampMs(pts) {
  for (let i = 0; i < pts.length; i++) {
    const ts = pts[i]?.timeStamp;
    if (Number.isFinite(ts) && ts > 0) return ts;
  }
  return 0;
}

function _packPointsIntoBatch(pts, buf, startFloatIdx, baseTsMs) {
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const o = startFloatIdx + i * WORKER_PACKED_STRIDE;
    buf[o]     = p.x;
    buf[o + 1] = p.y;
    buf[o + 2] = p.pressure != null ? p.pressure : 0.5;
    buf[o + 3] = p.tiltX || 0;
    buf[o + 4] = p.tiltY || 0;
    buf[o + 5] = p.speed || 0;
    buf[o + 6] = _pointerTypeToWorkerInt(p.pointerType);
    if (baseTsMs > 0) {
      buf[o + 7] = (Number.isFinite(p.timeStamp) && p.timeStamp > 0) ? (p.timeStamp - baseTsMs) : NaN;
    } else {
      buf[o + 7] = 0;
    }
    buf[o + 8] = p.twist || 0;
  }
}

// The first seven worker channels match legacy storage. Copy, never transfer
// the page's buffer. Time offsets and rotation are separate channels.
function _copyDeferredBatch(source, dest, offset) {
  const { count, twist, times, fixedTwist } = source;
  copyChannels(source, dest, offset, WORKER_PACKED_STRIDE);
  if (!times && !twist && !fixedTwist) return 0;
  const base = times?.find(t => t > 0) || 0;
  for (let i = 0; i < count; i++) {
    const j = offset + i * WORKER_PACKED_STRIDE;
    dest[j+7] = base ? (times[i] > 0 ? times[i] - base : NaN) : 0;
    const tw = twist?.[i] ?? fixedTwist;
    dest[j+8] = times ? (tw || 0) : (Number.isFinite(tw) ? ((tw % 360) + 360) % 360 : 0);
  }
  return base;
}

function _unpackPointsFromBatch(buf, floatOffset, count, baseTsMs) {
  const points = new Array(count);
  for (let i = 0; i < count; i++) {
    const o = floatOffset + i * WORKER_PACKED_STRIDE;
    const dt = buf[o + 7];
    points[i] = {
      x: buf[o],
      y: buf[o + 1],
      pressure: buf[o + 2],
      tiltX: buf[o + 3],
      tiltY: buf[o + 4],
      twist: buf[o + 8] || 0,
      speed: buf[o + 5],
      pointerType: _workerIntToPointerType(buf[o + 6]),
      timeStamp: (baseTsMs > 0 && Number.isFinite(dt)) ? (baseTsMs + dt) : 0
    };
  }
  return points;
}

/**
 * Impacchetta i tratti di un batch `renderPageTiles` dentro un singolo `Float32Array`
 * contiguo trasferibile (`[packedPoints.buffer]`), evitando la serializzazione
 * di migliaia di oggetti JS sul main thread senza mutare o staccare `_packedCache`.
 */
export function encodeTileBatchStrokes(strokes, { fullPrecision = false } = {}) {
  // PDF export preserves the original JS coordinates. Tiles keep Float32.
  const PointArray = fullPrecision ? Float64Array : Float32Array;
  if (!Array.isArray(strokes) || strokes.length === 0) {
    return { strokeMetas: [], packedPoints: new PointArray(0) };
  }

  let totalPoints = 0;
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (!s) continue;
    totalPoints += strokePointCount(s);
    const cachedSmooth = s._postSmoothCache;
    if (cachedSmooth && typeof cachedSmooth.key === 'string' && Array.isArray(cachedSmooth.points)) {
      totalPoints += cachedSmooth.points.length;
    }
  }

  const packedPoints = new PointArray(totalPoints * WORKER_PACKED_STRIDE);
  const strokeMetas = new Array(strokes.length);
  let floatCursor = 0;

  for (let i = 0; i < strokes.length; i++) {
    const stroke = strokes[i];
    const source = stroke?._deferredPoints;
    const pts = source ? null : stroke?.points;
    if (!source && !Array.isArray(pts)) {
      strokeMetas[i] = null;
      continue;
    }
    const count = source ? source.count : pts.length;
    const offset = floatCursor;
    let baseTsMs = 0;
    if (count > 0) {
      if (source) {
        baseTsMs = _copyDeferredBatch(source, packedPoints, offset);
      } else {
        baseTsMs = _resolveBaseTimestampMs(pts);
        _packPointsIntoBatch(pts, packedPoints, offset, baseTsMs);
      }
      floatCursor += count * WORKER_PACKED_STRIDE;
    }

    let postSmoothKey = null;
    let smoothOffset = -1;
    let smoothCount = 0;
    let smoothBaseTsMs = 0;
    const cachedSmooth = stroke._postSmoothCache;
    if (cachedSmooth && typeof cachedSmooth.key === 'string' && Array.isArray(cachedSmooth.points)) {
      postSmoothKey = cachedSmooth.key;
      smoothOffset = floatCursor;
      smoothCount = cachedSmooth.points.length;
      smoothBaseTsMs = _resolveBaseTimestampMs(cachedSmooth.points);
      if (smoothCount > 0) {
        _packPointsIntoBatch(cachedSmooth.points, packedPoints, smoothOffset, smoothBaseTsMs);
        floatCursor += smoothCount * WORKER_PACKED_STRIDE;
      }
    }

    strokeMetas[i] = {
      tool: stroke.tool,
      color: stroke.color,
      size: stroke.size,
      opacity: stroke.opacity,
      style: stroke.style || 'solid',
      smoothing: stroke.smoothing,
      smoothingAlgorithm: stroke.smoothingAlgorithm || null,
      ...(stroke.curveInterpolation && stroke.curveInterpolation !== 'catmull-rom'
        ? { curveInterpolation: stroke.curveInterpolation }
        : {}),
      ...(stroke.curveInterpolation === 'cardinal' && Number.isFinite(stroke.curveTension)
        ? { curveTension: stroke.curveTension }
        : {}),
      captureScale: stroke.captureScale || 1.0,
      ...(Number.isFinite(stroke.widthScale) && stroke.widthScale > 0 && stroke.widthScale !== 1
        ? { widthScale: stroke.widthScale }
        : {}),
      ...(stroke.postBaked ? { postBaked: true } : {}),
      ...(Number.isInteger(stroke.grainSeed) ? { grainSeed: stroke.grainSeed } : {}),
      ...(stroke.tool === 'pencil' && stroke.pencilHardness && normalizePencilHardness(stroke.pencilHardness) !== DEFAULT_PENCIL_HARDNESS
        ? { pencilHardness: normalizePencilHardness(stroke.pencilHardness) }
        : {}),
      ...(stroke.cumulativeOverlap ? { cumulativeOverlap: true } : {}),
      isShape: !!stroke.isShape,
      inkParams: stroke.inkParams ? { ...stroke.inkParams } : null,
      offset,
      count,
      baseTsMs,
      postSmoothKey,
      smoothOffset,
      smoothCount,
      smoothBaseTsMs
    };
  }

  return { strokeMetas, packedPoints };
}

/**
 * Ricostruisce nel Web Worker gli oggetti stroke a partire da `strokeMetas`
 * e dal buffer tipizzato trasferito `packedPoints`.
 */
export function decodeTileBatchStrokes({ strokeMetas = [], packedPoints = null } = {}) {
  if (!Array.isArray(strokeMetas) || strokeMetas.length === 0) return [];
  const buf = packedPoints instanceof Float32Array || packedPoints instanceof Float64Array
    ? packedPoints
    : (packedPoints ? new Float32Array(packedPoints) : new Float32Array(0));
  const strokes = new Array(strokeMetas.length);

  for (let i = 0; i < strokeMetas.length; i++) {
    const m = strokeMetas[i];
    if (!m) {
      strokes[i] = null;
      continue;
    }
    const count = m.count > 0 ? m.count : 0;
    const points = count > 0
      ? _unpackPointsFromBatch(buf, m.offset || 0, count, m.baseTsMs || 0)
      : [];

    let postSmoothCache = null;
    if (typeof m.postSmoothKey === 'string' && m.smoothOffset >= 0) {
      const sCount = m.smoothCount > 0 ? m.smoothCount : 0;
      const sPts = sCount > 0
        ? _unpackPointsFromBatch(buf, m.smoothOffset, sCount, m.smoothBaseTsMs || 0)
        : [];
      postSmoothCache = { key: m.postSmoothKey, points: sPts };
    }

    strokes[i] = {
      tool: m.tool,
      color: m.color,
      size: m.size,
      opacity: m.opacity,
      style: m.style || 'solid',
      smoothing: m.smoothing,
      smoothingAlgorithm: m.smoothingAlgorithm || null,
      ...(m.curveInterpolation ? { curveInterpolation: m.curveInterpolation } : {}),
      ...(m.curveTension != null ? { curveTension: m.curveTension } : {}),
      captureScale: m.captureScale || 1.0,
      ...(m.widthScale != null ? { widthScale: m.widthScale } : {}),
      ...(m.postBaked ? { postBaked: true } : {}),
      ...(Number.isInteger(m.grainSeed) ? { grainSeed: m.grainSeed } : {}),
      ...(m.tool === 'pencil' && m.pencilHardness && normalizePencilHardness(m.pencilHardness) !== DEFAULT_PENCIL_HARDNESS
        ? { pencilHardness: normalizePencilHardness(m.pencilHardness) }
        : {}),
      ...(m.cumulativeOverlap ? { cumulativeOverlap: true } : {}),
      isShape: !!m.isShape,
      inkParams: m.inkParams || null,
      postSmoothCache,
      points
    };
  }

  return strokes;
}


/**
 * Renderizza `hlStrokes` su `hlSurface` (se presente) e `inkStrokes` su `inkSurface`
 * nelle coordinate locali `[0..pxW, 0..pxH]` della `tile`.
 */
export function renderTileLayersToSurfaces({
  hlSurface = null,
  inkSurface = null,
  tile,
  dpr,
  inkDark,
  hlStrokes = [],
  inkStrokes = [],
  renderContext = null,
  targetSet = null
}) {
  if (!tile || !(dpr > 0)) {
    return { ok: false, hasHl: false, hasInk: false, hlLayerAlpha: 0 };
  }

  const pxW = Math.max(1, Math.round(tile.w * dpr));
  const pxH = Math.max(1, Math.round(tile.h * dpr));
  const baseOpts = buildStrokeRenderOptsFromContext(renderContext, {
    renderDpr: dpr,
    clipRect: tile
  });

  let hasHl = false;
  let hlLayerAlpha = 0;
  if (hlSurface && hlStrokes.length > 0) {
    if (hlSurface.width !== pxW) hlSurface.width = pxW;
    if (hlSurface.height !== pxH) hlSurface.height = pxH;
    const hctx = hlSurface.getContext('2d');
    if (hctx) {
      hctx.save();
      hctx.setTransform(1, 0, 0, 1, 0, 0);
      hctx.clearRect(0, 0, pxW, pxH);
      hctx.setTransform(dpr, 0, 0, dpr, -tile.x * dpr, -tile.y * dpr);

      let hasCumulativeHl = false;
      for (let i = 0; i < hlStrokes.length; i++) {
        if (hlStrokes[i] && hlStrokes[i].cumulativeOverlap) {
          hasCumulativeHl = true;
          break;
        }
      }

      if (!hasCumulativeHl) {
        const { layerAlpha, relativeAlphas } = computeHighlighterLayerParams(hlStrokes);
        if (layerAlpha > 0) {
          hlLayerAlpha = layerAlpha;
          for (let i = 0; i < hlStrokes.length; i++) {
            const stroke = hlStrokes[i];
            renderFullStroke(hctx, stroke, inkDark, null, {
              ...baseOpts,
              opaqueHighlighter: true,
              opaqueAlpha: relativeAlphas[i]
            });
          }
          hasHl = true;
        }
      } else {
        const uniformHl = [];
        const cumulHl = [];
        for (let i = 0; i < hlStrokes.length; i++) {
          const s = hlStrokes[i];
          if (!s) continue;
          if (s.cumulativeOverlap) cumulHl.push(s);
          else uniformHl.push(s);
        }
        if (uniformHl.length === 1) {
          const uAlpha = uniformHl[0].opacity != null ? uniformHl[0].opacity : 0.35;
          renderFullStroke(hctx, uniformHl[0], inkDark, null, {
            ...baseOpts,
            opaqueHighlighter: true,
            opaqueAlpha: uAlpha
          });
        } else if (uniformHl.length >= 2) {
          const { layerAlpha, relativeAlphas } = computeHighlighterLayerParams(uniformHl);
          const uLayer = layerAlpha > 0 ? acquireClearedHighlighterLayer(pxW, pxH) : null;
          if (uLayer) {
            const uCtx = uLayer.ctx;
            uCtx.save();
            uCtx.setTransform(dpr, 0, 0, dpr, -tile.x * dpr, -tile.y * dpr);
            for (let i = 0; i < uniformHl.length; i++) {
              renderFullStroke(uCtx, uniformHl[i], inkDark, null, {
                ...baseOpts,
                opaqueHighlighter: true,
                opaqueAlpha: relativeAlphas[i]
              });
            }
            uCtx.restore();
            hctx.save();
            hctx.setTransform(1, 0, 0, 1, 0, 0);
            hctx.globalCompositeOperation = 'source-over';
            hctx.globalAlpha = layerAlpha;
            hctx.drawImage(uLayer.canvas, 0, 0, pxW, pxH, 0, 0, pxW, pxH);
            hctx.restore();
          } else {
            for (let i = 0; i < uniformHl.length; i++) {
              renderFullStroke(hctx, uniformHl[i], inkDark, null, baseOpts);
            }
          }
        }
        for (let i = 0; i < cumulHl.length; i++) {
          renderFullStroke(hctx, cumulHl[i], inkDark, null, baseOpts);
        }
        hlLayerAlpha = 1.0;
        hasHl = true;
      }
      hctx.restore();
    }
  }

  let hasInk = false;
  if (inkSurface && inkStrokes.length > 0) {
    if (inkSurface.width !== pxW) inkSurface.width = pxW;
    if (inkSurface.height !== pxH) inkSurface.height = pxH;
    const ictx = inkSurface.getContext('2d');
    if (ictx) {
      ictx.save();
      ictx.setTransform(1, 0, 0, 1, 0, 0);
      ictx.clearRect(0, 0, pxW, pxH);
      ictx.setTransform(dpr, 0, 0, dpr, -tile.x * dpr, -tile.y * dpr);
      for (let i = 0; i < inkStrokes.length; i++) {
        const stroke = inkStrokes[i];
        _hydratePostSmoothCache(stroke);
        const isTarget = Boolean(targetSet && targetSet.has(stroke));
        renderFullStroke(
          ictx,
          stroke,
          inkDark,
          isTarget ? SCRIBBLE_TARGET_COLOR : null,
          baseOpts
        );
      }
      ictx.restore();
      hasInk = true;
    }
  }

  return { ok: true, hasHl, hasInk, hlLayerAlpha };
}

/**
 * Compone i layer cached di una tile su un contesto di destinazione
 * già scalato in coordinate pagina (`ctx.scale(dpr, dpr)` o `setTransform(dpr, 0, 0, dpr, -ox*dpr, -oy*dpr)`).
 */
export function blitCachedTileOntoContext(ctx, entry, inkDark) {
  if (!ctx || !entry || entry.empty) return;
  if (entry.hlBitmap && entry.hlLayerAlpha > 0) {
    ctx.save();
    ctx.globalCompositeOperation = inkDark ? 'screen' : 'multiply';
    ctx.globalAlpha = entry.hlLayerAlpha;
    ctx.drawImage(entry.hlBitmap, entry.x, entry.y, entry.w, entry.h);
    ctx.restore();
  }
  if (entry.inkBitmap) {
    ctx.drawImage(entry.inkBitmap, entry.x, entry.y, entry.w, entry.h);
  }
}

/**
 * Disegna direttamente una singola tile su `ctx` (senza passare per la cache, es. quando la tile
 * contiene tratti esclusi dal Lazo o target Scribble temporanei, o con `skipCacheBuild: true`).
 */
export function renderTileTransientOntoContext(
  ctx,
  tile,
  dpr,
  inkDark,
  {
    hlStrokes = [],
    inkStrokes = [],
    targetSet = null,
    renderOpts = null,
    renderContext = null
  } = {}
) {
  if (!ctx || !tile || (hlStrokes.length === 0 && inkStrokes.length === 0)) return;
  const pxW = Math.max(1, Math.round(tile.w * dpr));
  const pxH = Math.max(1, Math.round(tile.h * dpr));
  const baseOpts = buildStrokeRenderOptsFromContext(renderContext, {
    renderDpr: dpr,
    clipRect: tile,
    ...(renderOpts || {})
  });

  ctx.save();
  ctx.beginPath();
  ctx.rect(tile.x, tile.y, tile.w, tile.h);
  ctx.clip();

  if (hlStrokes.length > 0) {
    const uniformHl = [];
    const cumulHl = [];
    for (let i = 0; i < hlStrokes.length; i++) {
      const s = hlStrokes[i];
      if (!s) continue;
      if (s.cumulativeOverlap) cumulHl.push(s);
      else uniformHl.push(s);
    }

    if (uniformHl.length === 1) {
      renderFullStroke(ctx, uniformHl[0], inkDark, null, baseOpts);
    } else if (uniformHl.length >= 2) {
      const { layerAlpha, relativeAlphas } = computeHighlighterLayerParams(uniformHl);
      const layer = layerAlpha > 0 ? acquireClearedHighlighterLayer(pxW, pxH) : null;
      if (layer) {
        const hlCtx = layer.ctx;
        hlCtx.save();
        hlCtx.setTransform(dpr, 0, 0, dpr, -tile.x * dpr, -tile.y * dpr);
        for (let i = 0; i < uniformHl.length; i++) {
          renderFullStroke(hlCtx, uniformHl[i], inkDark, null, {
            ...baseOpts,
            opaqueHighlighter: true,
            opaqueAlpha: relativeAlphas[i]
          });
        }
        hlCtx.restore();

        ctx.save();
        ctx.globalCompositeOperation = inkDark ? 'screen' : 'multiply';
        ctx.globalAlpha = layerAlpha;
        ctx.drawImage(layer.canvas, 0, 0, pxW, pxH, tile.x, tile.y, tile.w, tile.h);
        ctx.restore();
      } else if (layerAlpha > 0) {
        for (let i = 0; i < uniformHl.length; i++) {
          renderFullStroke(ctx, uniformHl[i], inkDark, null, baseOpts);
        }
      }
    }

    for (let i = 0; i < cumulHl.length; i++) {
      renderFullStroke(ctx, cumulHl[i], inkDark, null, baseOpts);
    }
  }

  for (let i = 0; i < inkStrokes.length; i++) {
    const stroke = inkStrokes[i];
    _hydratePostSmoothCache(stroke);
    const isTarget = Boolean(targetSet && targetSet.has(stroke));
    renderFullStroke(ctx, stroke, inkDark, isTarget ? SCRIBBLE_TARGET_COLOR : null, baseOpts);
  }

  ctx.restore();
}

/**
 * Fallback sincrono su main thread: rasterizza la tile e la salva in `tileCache`.
 */
export function buildTileCacheEntrySync(
  pageData,
  tile,
  dpr,
  inkDark,
  { perfTier = 'balanced', isIOS = null, isAndroid = null, renderContext = null, preCollected = null } = {}
) {
  if (!pageData || !tile || !(dpr > 0)) return null;
  const resolvedIOS = isIOS != null ? !!isIOS : !!renderContext?.isIOS;
  const resolvedAndroid = isAndroid != null ? !!isAndroid : !!renderContext?.isAndroid;
  const { pageRev, tileRev } = getTileRevisionTokens(pageData, tile.tx, tile.ty);
  const collected = preCollected || collectTileStrokes(pageData, tile);

  if (collected.hlStrokes.length === 0 && collected.inkStrokes.length === 0) {
    return installCachedTile(pageData, {
      tx: tile.tx,
      ty: tile.ty,
      x: tile.x,
      y: tile.y,
      w: tile.w,
      h: tile.h,
      dpr,
      inkDark,
      pageRev,
      tileRev,
      empty: true
    }, perfTier, resolvedIOS, resolvedAndroid);
  }

  const pxW = Math.max(1, Math.round(tile.w * dpr));
  const pxH = Math.max(1, Math.round(tile.h * dpr));
  const hlSurface = collected.hlStrokes.length > 0 ? createCanvasSurface(pxW, pxH) : null;
  const inkSurface = collected.inkStrokes.length > 0 ? createCanvasSurface(pxW, pxH) : null;

  const rendered = renderTileLayersToSurfaces({
    hlSurface,
    inkSurface,
    tile,
    dpr,
    inkDark,
    hlStrokes: collected.hlStrokes,
    inkStrokes: collected.inkStrokes,
    renderContext
  });

  if (!rendered.ok) {
    if (hlSurface) releaseCanvasSurface(hlSurface);
    if (inkSurface) releaseCanvasSurface(inkSurface);
    return null;
  }

  if (!rendered.hasHl && hlSurface) releaseCanvasSurface(hlSurface);
  if (!rendered.hasInk && inkSurface) releaseCanvasSurface(inkSurface);

  return installCachedTile(pageData, {
    tx: tile.tx,
    ty: tile.ty,
    x: tile.x,
    y: tile.y,
    w: tile.w,
    h: tile.h,
    dpr,
    inkDark,
    pageRev,
    tileRev,
    inkBitmap: rendered.hasInk ? inkSurface : null,
    hlBitmap: rendered.hasHl ? hlSurface : null,
    hlLayerAlpha: rendered.hlLayerAlpha,
    empty: !rendered.hasInk && !rendered.hasHl
  }, perfTier, resolvedIOS, resolvedAndroid);
}

/**
 * Stampa in O(1) un singolo nuovo tratto non-evidenziatore direttamente sopra
 * le bitmap già presenti in cache (su tutte le bande LOD esistenti), evitando
 * qualsiasi invalidazione e ri-rasterizzazione dei tratti sottostanti.
 */
export function stampStrokeOntoCachedTiles(
  pageData,
  stroke,
  {
    inkDark = false,
    perfTier = 'balanced',
    isIOS = null,
    isAndroid = null,
    renderContext = null,
    targetDpr = null,
    skipInactiveBands = false,
    createSurface = createCanvasSurface
  } = {}
) {
  if (!pageData || !stroke) {
    return { touched: 0, patched: 0, invalidated: 0 };
  }
  const resolvedIOS = isIOS != null ? !!isIOS : !!renderContext?.isIOS;
  const resolvedAndroid = isAndroid != null ? !!isAndroid : !!renderContext?.isAndroid;
  const raw = getRawStrokeBBox(stroke);
  if (!raw) {
    const dropped = invalidatePageTiles(pageData, null);
    return { touched: 0, patched: 0, invalidated: dropped };
  }
  if (stroke.tool === 'highlighter') {
    const touched = invalidateTilesForStroke(pageData, stroke);
    return { touched, patched: 0, invalidated: touched };
  }

  const baseSize = getStrokeBaseSize(stroke);
  const pad = Math.ceil(baseSize * 2.4 + 14);
  const rect = {
    minX: raw.minX - pad,
    minY: raw.minY - pad,
    maxX: raw.maxX + pad,
    maxY: raw.maxY + pad
  };

  _hydratePostSmoothCache(stroke);
  const baseOpts = renderContext ? buildStrokeRenderOptsFromContext(renderContext) : null;

  return patchTileCacheEntriesInRect(
    pageData,
    rect,
    inkDark,
    (tile, entry) => {
      const canMutateInPlace =
        createSurface === createCanvasSurface &&
        !entry.empty &&
        entry.inkBitmap &&
        typeof entry.inkBitmap.getContext === 'function' &&
        entry.inkBitmap.width === entry.pxW &&
        entry.inkBitmap.height === entry.pxH;
      const surface = canMutateInPlace ? entry.inkBitmap : createSurface(entry.pxW, entry.pxH);
      if (!surface) return { ok: false };
      const sctx = surface.getContext?.('2d');
      if (!sctx) {
        if (!canMutateInPlace) releaseCanvasSurface(surface);
        return { ok: false };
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
        sctx.setTransform(entry.dpr, 0, 0, entry.dpr, -entry.x * entry.dpr, -entry.y * entry.dpr);
        renderFullStroke(sctx, stroke, inkDark, null, {
          ...baseOpts,
          renderDpr: entry.dpr,
          clipRect: tile
        });
        sctx.restore();
        return { ok: true, inkSurface: surface };
      } catch {
        try { sctx.restore(); } catch {}
        if (!canMutateInPlace) releaseCanvasSurface(surface);
        return { ok: false };
      }
    },
    perfTier,
    resolvedIOS,
    {
      targetDpr,
      skipInactiveBands,
      isAndroid: resolvedAndroid
    }
  );
}
