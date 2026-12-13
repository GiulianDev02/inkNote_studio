/**
 * @module features/render/render
 *
 * RENDERING CANVAS — core di disegno stroke (full/incremental/dashed/dot),
 * cache bitmap per-stroke, compositing pagina e blit/clear bbox.
 *
 * Highlighter unificato a pen/marker:
 *   - jitter perpendicolare ±1.2px (bordo "ruvido")
 *   - width variation con pressione/velocità
 *   - rendering OPACO su overlay (alpha + multiply/screen al blit)
 *   - nessun campo `_lastHighlighterBBox` (era per-page, causava bleed)
 *
 * Pencil:
 *   - alpha interna 0.55 (grana grafite) × opacity utente
 *   - rende su main canvas (drawIncrementalBatch → drawFullStroke)
 *
 * Opacity:
 *   - applicata al BLIT (non al disegno) per evitare accumulo alpha
 *     tra segmenti adiacenti
 *
 * @see core/types.js  — Stroke, PageData, BBox
 * @see render/ink-ribbon.js
 * @see render/paper-background.js
 */

import {
  getRawStrokeBBox,
  bboxesOverlap,
  clampDirtyRect,
  getTextBoxAABB
} from './stroke-geometry.js';
import { doesBBoxOverlapHdRegion } from './hd-zoom-helpers.js';
import { state } from '../../shared/core/state.js';
import {
  getPenCapabilities,
  getStartupDevicePerfTier,
  getTierPipelineConfig
} from '../platform/profiles/index.js';
import {
  PAGE_WIDTH, PAGE_HEIGHT, isPaperDark,
  getStrokeBaseSize
} from './canvas-helpers.js';
import { drawPaperBackground, drawPaperBackgroundVector } from './paper-background.js';
import { drawTextBoxOnCanvas } from './text-box-render.js';
import { renderFullStroke, renderStrokeDot } from './stroke-renderer.js';
import { computeHighlighterLayerParams, acquireClearedHighlighterLayer } from './highlighter-layer.js';
import { TILE_SIZE, quantizeTileDpr, getTilesIntersectingRect } from '../ink-engine/tile-math.js';
import { getCachedTile, invalidatePageTiles } from '../ink-engine/tile-cache.js';
import { querySpatialIndicesForRect } from '../ink-engine/spatial-index.js';
import {
  SCRIBBLE_TARGET_COLOR,
  blitCachedTileOntoContext,
  buildTileCacheEntrySync
} from '../ink-engine/tile-renderer.js';
import { getInkPipelineConfig } from '../ink-engine/pipeline-config.js';

function _drawUnifiedHighlighterPass(
  ctx,
  hlStrokes,
  dpr,
  _inkDark,
  baseOffsetX,
  baseOffsetY,
  px,
  py,
  pw,
  ph,
  renderOpts = null
) {
  if (!hlStrokes || hlStrokes.length === 0) return;
  if (hlStrokes.length === 1) {
    renderFullStroke(ctx, hlStrokes[0], _inkDark, null, renderOpts);
    return;
  }

  let hasCumulative = false;
  for (let i = 0; i < hlStrokes.length; i++) {
    if (hlStrokes[i] && hlStrokes[i].cumulativeOverlap) {
      hasCumulative = true;
      break;
    }
  }
  if (hasCumulative) {
    const uniformHl = [];
    const cumulHl = [];
    for (let i = 0; i < hlStrokes.length; i++) {
      const s = hlStrokes[i];
      if (!s) continue;
      if (s.cumulativeOverlap) cumulHl.push(s);
      else uniformHl.push(s);
    }
    if (uniformHl.length > 0) {
      _drawUnifiedHighlighterPass(
        ctx,
        uniformHl,
        dpr,
        _inkDark,
        baseOffsetX,
        baseOffsetY,
        px,
        py,
        pw,
        ph,
        renderOpts
      );
    }
    for (let i = 0; i < cumulHl.length; i++) {
      renderFullStroke(ctx, cumulHl[i], _inkDark, null, renderOpts);
    }
    return;
  }

  let uMinX = Infinity;
  let uMinY = Infinity;
  let uMaxX = -Infinity;
  let uMaxY = -Infinity;
  for (let i = 0; i < hlStrokes.length; i++) {
    const stroke = hlStrokes[i];
    const raw = getRawStrokeBBox(stroke);
    if (!raw) continue;
    const pad = Math.max(24, getStrokeBaseSize(stroke) * 2.5 + 10);
    if (raw.minX - pad < uMinX) uMinX = raw.minX - pad;
    if (raw.minY - pad < uMinY) uMinY = raw.minY - pad;
    if (raw.maxX + pad > uMaxX) uMaxX = raw.maxX + pad;
    if (raw.maxY + pad > uMaxY) uMaxY = raw.maxY + pad;
  }
  if (!Number.isFinite(uMinX)) return;

  const hlPx = Math.max(px, Math.floor((uMinX - baseOffsetX) * dpr));
  const hlPy = Math.max(py, Math.floor((uMinY - baseOffsetY) * dpr));
  const hlRight = Math.min(px + pw, Math.ceil((uMaxX - baseOffsetX) * dpr));
  const hlBottom = Math.min(py + ph, Math.ceil((uMaxY - baseOffsetY) * dpr));
  const hlPw = hlRight - hlPx;
  const hlPh = hlBottom - hlPy;
  if (hlPw <= 0 || hlPh <= 0) return;

  const layer = acquireClearedHighlighterLayer(hlPw, hlPh);
  if (!layer) {
    for (let i = 0; i < hlStrokes.length; i++) {
      renderFullStroke(ctx, hlStrokes[i], _inkDark, null, renderOpts);
    }
    return;
  }

  const { layerAlpha, relativeAlphas } = computeHighlighterLayerParams(hlStrokes);
  if (layerAlpha <= 0) return;

  const hlCtx = layer.ctx;
  hlCtx.save();
  hlCtx.setTransform(dpr, 0, 0, dpr, -(baseOffsetX * dpr + hlPx), -(baseOffsetY * dpr + hlPy));

  for (let i = 0; i < hlStrokes.length; i++) {
    renderFullStroke(hlCtx, hlStrokes[i], _inkDark, null, {
      ...(renderOpts || {}),
      opaqueHighlighter: true,
      opaqueAlpha: relativeAlphas[i]
    });
  }
  hlCtx.restore();

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = _inkDark ? 'screen' : 'multiply';
  ctx.globalAlpha = layerAlpha;
  ctx.drawImage(layer.canvas, 0, 0, hlPw, hlPh, hlPx, hlPy, hlPw, hlPh);
  ctx.restore();
}

function _buildTileRenderContext() {
  const caps = getPenCapabilities();
  return {
    platformFamily: state.platform?.family || 'desktop',
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
    defaultSmoothing: state.smoothing,
    defaultSmoothingAlgorithm: state.smoothingAlgorithm,
    inkPipeline: getInkPipelineConfig(),
    caps,
    perfTier: caps?.perfTier || 'balanced'
  };
}

function _tileIntersectsOverlaySet(tile, strokesList) {
  if (!Array.isArray(strokesList) || strokesList.length === 0) return false;
  for (let i = 0; i < strokesList.length; i++) {
    const stroke = strokesList[i];
    if (!stroke) continue;
    const raw = getRawStrokeBBox(stroke);
    if (!raw) continue;
    const baseSize = getStrokeBaseSize(stroke);
    const pad = stroke.tool === 'highlighter'
      ? Math.max(24, baseSize * 2.5 + 10)
      : Math.max(20, baseSize * 2 + 12);
    if (bboxesOverlap(raw, tile, pad)) return true;
  }
  return false;
}

function _renderPageStrokesWithTileCache(
  ctx,
  pageData,
  clipRect,
  drawDpr,
  inkDark,
  {
    skipCacheBuild = false,
    useCache = true,
    renderOpts = null,
    baseOffsetX = 0,
    baseOffsetY = 0,
    destPx = 0,
    destPy = 0,
    destPw = PAGE_WIDTH,
    destPh = PAGE_HEIGHT
  } = {}
) {
  const strokes = pageData?.strokes;
  if (!Array.isArray(strokes) || strokes.length === 0) return;

  const isExport = !!pageData._isExport;
  const selectedList = (!isExport && state.selectedStrokes && state.selectedStrokes.length > 0)
    ? state.selectedStrokes
    : null;
  const targetList = (!isExport && state.scribbleMode && state.scribbleTargets && state.scribbleTargets.length > 0)
    ? state.scribbleTargets
    : null;
  const selectedSet = selectedList ? new Set(selectedList) : null;
  const targetSet = targetList ? new Set(targetList) : null;

  const tierCfg = getTierPipelineConfig({
    perfTier: getStartupDevicePerfTier(),
    deviceDpr: state.platform?.dpr || 1,
    isIOS: state.platform?.family === 'ios'
  });
  const tileTargetDpr = quantizeTileDpr(drawDpr, tierCfg.hdMaxDpr);
  const tiles = getTilesIntersectingRect(clipRect, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
  let renderContext = null;

  const uncachedTiles = [];
  let unMinX = Infinity;
  let unMinY = Infinity;
  let unMaxX = -Infinity;
  let unMaxY = -Infinity;

  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i];
    const hasOverlayTouch =
      _tileIntersectsOverlaySet(tile, selectedList) ||
      _tileIntersectsOverlaySet(tile, targetList);

    if (useCache && !hasOverlayTouch) {
      let entry = getCachedTile(pageData, tile.tx, tile.ty, tileTargetDpr, inkDark, {
        allowFallbackDpr: true,
        allowHigherDpr: true
      });
      const isSharpFallback = entry && (!entry.isFallbackDpr || entry.dpr >= tileTargetDpr * 0.86);
      if (isSharpFallback) {
        blitCachedTileOntoContext(ctx, entry, inkDark);
        continue;
      }
      if (!skipCacheBuild) {
        if (!renderContext) renderContext = _buildTileRenderContext();
        entry = buildTileCacheEntrySync(pageData, tile, tileTargetDpr, inkDark, {
          perfTier: renderContext.perfTier,
          renderContext
        });
        if (entry) {
          blitCachedTileOntoContext(ctx, entry, inkDark);
          continue;
        }
      }
    }

    uncachedTiles.push(tile);
    if (tile.x < unMinX) unMinX = tile.x;
    if (tile.y < unMinY) unMinY = tile.y;
    if (tile.maxX > unMaxX) unMaxX = tile.maxX;
    if (tile.maxY > unMaxY) unMaxY = tile.maxY;
  }

  if (uncachedTiles.length === 0) return;

  const unionRect = { minX: unMinX, minY: unMinY, maxX: unMaxX, maxY: unMaxY };
  const candidateIndices = querySpatialIndicesForRect(pageData, unionRect, 48);
  if (candidateIndices.length === 0) return;

  const hlStrokes = [];
  const inkStrokes = [];
  for (let k = 0; k < candidateIndices.length; k++) {
    const stroke = strokes[candidateIndices[k]];
    if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) continue;
    const raw = getRawStrokeBBox(stroke);
    if (!raw) continue;
    const baseSize = getStrokeBaseSize(stroke);
    const pad = stroke.tool === 'highlighter'
      ? Math.max(24, baseSize * 2.5 + 10)
      : Math.max(20, baseSize * 2 + 12);

    let touchesUncached = false;
    for (let tIdx = 0; tIdx < uncachedTiles.length; tIdx++) {
      if (bboxesOverlap(raw, uncachedTiles[tIdx], pad)) {
        touchesUncached = true;
        break;
      }
    }
    if (!touchesUncached) continue;
    if (selectedSet && selectedSet.has(stroke)) continue;

    const isTarget = Boolean(targetSet && targetSet.has(stroke));
    if (stroke.tool === 'highlighter' && !isTarget) {
      hlStrokes.push(stroke);
    } else {
      inkStrokes.push(stroke);
    }
  }

  if (hlStrokes.length === 0 && inkStrokes.length === 0) return;

  if (!renderContext) renderContext = _buildTileRenderContext();
  const effectiveRenderOpts = {
    enableSplineCurves: renderContext.inkPipeline.enableSplineCurves !== false,
    enablePostSmoothing: renderContext.inkPipeline.enablePostSmoothing !== false,
    enableDiagonalWobbleFilter: renderContext.inkPipeline.enableDiagonalWobbleFilter !== false,
    physicalDensityRatio: renderContext.physicalDensityRatio ?? null,
    clipRect: unionRect,
    ...(renderOpts || {})
  };

  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < uncachedTiles.length; i++) {
    const t = uncachedTiles[i];
    ctx.rect(t.x, t.y, t.w, t.h);
  }
  ctx.clip();

  if (hlStrokes.length > 0) {
    _drawUnifiedHighlighterPass(
      ctx,
      hlStrokes,
      drawDpr,
      inkDark,
      baseOffsetX,
      baseOffsetY,
      destPx,
      destPy,
      destPw,
      destPh,
      effectiveRenderOpts
    );
  }

  for (let i = 0; i < inkStrokes.length; i++) {
    const stroke = inkStrokes[i];
    const isTarget = Boolean(targetSet && targetSet.has(stroke));
    renderFullStroke(
      ctx,
      stroke,
      inkDark,
      isTarget ? SCRIBBLE_TARGET_COLOR : null,
      effectiveRenderOpts
    );
  }

  ctx.restore();
}

export function redrawPageCanvas(pageData, forceTargetDark = state.isDarkMode, opts = {}) {
  const ctx = pageData.ctx;
  if (!ctx || !pageData.canvas) return;
  const dpr = pageData.dpr || 1;
  const skipBackground = !!opts.skipBackground;
  const skipTextBoxes = !!opts.skipTextBoxes;
  const skipCacheBuild = !!opts.skipCacheBuild;
  const textBoxFilter = typeof opts.textBoxFilter === 'function' ? opts.textBoxFilter : null;
  const inkDark = opts.inkDark != null
    ? !!opts.inkDark
    : isPaperDark(forceTargetDark, skipBackground ? null : state.paperColor);

  const dirtyRect = opts.dirtyRect
    ? clampDirtyRect(opts.dirtyRect, PAGE_WIDTH, PAGE_HEIGHT)
    : null;
  if (opts.dirtyRect && !dirtyRect) return;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  let destPx = 0;
  let destPy = 0;
  let destPw = pageData.canvas.width;
  let destPh = pageData.canvas.height;
  if (dirtyRect) {
    destPx = Math.max(0, Math.floor(dirtyRect.minX * dpr));
    destPy = Math.max(0, Math.floor(dirtyRect.minY * dpr));
    destPw = Math.min(pageData.canvas.width - destPx, Math.ceil(dirtyRect.maxX * dpr) - destPx);
    destPh = Math.min(pageData.canvas.height - destPy, Math.ceil(dirtyRect.maxY * dpr) - destPy);
    if (destPw <= 0 || destPh <= 0) {
      ctx.restore();
      return;
    }
    ctx.clearRect(destPx, destPy, destPw, destPh);
    ctx.beginPath();
    ctx.rect(destPx, destPy, destPw, destPh);
    ctx.clip();
  } else {
    ctx.clearRect(0, 0, pageData.canvas.width, pageData.canvas.height);
  }
  ctx.scale(dpr, dpr);

  if (!skipBackground) {
    drawPaperBackground(ctx, forceTargetDark, dirtyRect, dirtyRect ? { bleed: 2 } : null);
  }

  const isExport = !!pageData._isExport;
  if (isExport) {
    const hlStrokes = [];
    const inkStrokes = [];
    const exportIndices = dirtyRect ? querySpatialIndicesForRect(pageData, dirtyRect, 48) : null;
    const iterCount = exportIndices ? exportIndices.length : pageData.strokes.length;
    for (let k = 0; k < iterCount; k++) {
      const i = exportIndices ? exportIndices[k] : k;
      const stroke = pageData.strokes[i];
      if (!stroke) continue;
      if (dirtyRect) {
        const raw = getRawStrokeBBox(stroke);
        if (!raw) continue;
        const baseSize = getStrokeBaseSize(stroke);
        const pad = stroke.tool === 'highlighter'
          ? Math.max(24, baseSize * 2.5 + 10)
          : Math.max(20, baseSize * 2 + 12);
        if (!bboxesOverlap(raw, dirtyRect, pad)) continue;
      }
      if (stroke.tool === 'highlighter') hlStrokes.push(stroke);
      else inkStrokes.push(stroke);
    }
    if (hlStrokes.length > 0) {
      _drawUnifiedHighlighterPass(
        ctx, hlStrokes, dpr, inkDark, 0, 0, destPx, destPy, destPw, destPh,
        opts.renderOpts || null
      );
    }
    for (let i = 0; i < inkStrokes.length; i++) {
      renderFullStroke(ctx, inkStrokes[i], inkDark, null, opts.renderOpts || null);
    }
  } else {
    _renderPageStrokesWithTileCache(
      ctx,
      pageData,
      dirtyRect,
      dpr,
      inkDark,
      {
        skipCacheBuild,
        useCache: opts.useCache !== false,
        renderOpts: opts.renderOpts || null,
        baseOffsetX: 0,
        baseOffsetY: 0,
        destPx,
        destPy,
        destPw,
        destPh
      }
    );
  }

  if (!skipTextBoxes && Array.isArray(pageData.textBoxes) && pageData.textBoxes.length > 0) {
    const selectedTextSet = (!isExport && Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0)
      ? new Set(state.selectedTextBoxes) : null;
    for (let i = 0; i < pageData.textBoxes.length; i++) {
      const tb = pageData.textBoxes[i];
      if (!tb) continue;
      if (textBoxFilter && !textBoxFilter(tb)) continue;
      if (selectedTextSet && selectedTextSet.has(tb)) continue;
      if (!isExport && (tb.id === state.editingTextBoxId || tb.id === state._draggingTextBoxId)) {
        continue;
      }
      if (dirtyRect) {
        const w = Math.max(80, tb.width || 240);
        const hEst = Math.max(48, tb.height || (tb._layoutCache && tb._layoutCache.height) || 400);
        const aabb = getTextBoxAABB({ ...tb, width: w, height: hEst });
        const tbBox = aabb
          ? { minX: aabb.minX - 8, maxX: aabb.maxX + 8, minY: aabb.minY - 8, maxY: aabb.maxY + 12 }
          : { minX: tb.x - 8, maxX: tb.x + w + 8, minY: tb.y - 8, maxY: tb.y + hEst + 12 };
        if (!bboxesOverlap(tbBox, dirtyRect, 0)) continue;
      }
      drawTextBoxOnCanvas(ctx, tb, inkDark);
    }
  }

  ctx.restore();

  if (!opts.skipHdSync && pageData._hdCtx && pageData._hdRegion) {
    const hdSkipCacheBuild = opts.skipHdCacheBuild != null
      ? Boolean(opts.skipHdCacheBuild)
      : skipCacheBuild;
    redrawPageRegion(
      pageData._hdCtx,
      pageData,
      pageData._hdRegion,
      pageData._hdRegion.dpr,
      forceTargetDark,
      {
        dirtyRect,
        skipCacheBuild: hdSkipCacheBuild,
        inkDark: opts.inkDark
      }
    );
  }
}

/**
 * Ri-vettorializza/compone in HD solo la porzione `region` (`{ x, y, w, h, dpr, pxW, pxH }`)
 * sfruttando la Tile Cache 256×256 per inchiostri ed evidenziatori e disegnando sfondo
 * vettoriale e caselle di testo nitide sopra la regione visibile.
 */
export function redrawPageRegion(ctx, pageData, region, hdDpr, forceTargetDark = state.isDarkMode, opts = {}) {
  if (!ctx || !pageData || !region || !(region.w > 0) || !(region.h > 0)) return;
  const dpr = hdDpr || region.dpr || 1;
  const skipCacheBuild = !!opts.skipCacheBuild;
  const useCache = opts.useCache !== false && !pageData._isExport;
  const inkDark = opts.inkDark != null
    ? !!opts.inkDark
    : isPaperDark(forceTargetDark, state.paperColor);

  let clipRect = {
    minX: region.x,
    minY: region.y,
    maxX: region.x + region.w,
    maxY: region.y + region.h
  };
  if (opts.dirtyRect) {
    const d = clampDirtyRect(opts.dirtyRect, PAGE_WIDTH, PAGE_HEIGHT);
    if (!d) return;
    clipRect = {
      minX: Math.max(clipRect.minX, d.minX),
      minY: Math.max(clipRect.minY, d.minY),
      maxX: Math.min(clipRect.maxX, d.maxX),
      maxY: Math.min(clipRect.maxY, d.maxY)
    };
    if (clipRect.maxX <= clipRect.minX || clipRect.maxY <= clipRect.minY) return;
  }

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const regionPxW = region.pxW || Math.round(region.w * dpr);
  const regionPxH = region.pxH || Math.round(region.h * dpr);
  let destPx = 0;
  let destPy = 0;
  let destPw = regionPxW;
  let destPh = regionPxH;

  if (opts.dirtyRect) {
    destPx = Math.max(0, Math.floor((clipRect.minX - region.x) * dpr));
    destPy = Math.max(0, Math.floor((clipRect.minY - region.y) * dpr));
    destPw = Math.min(regionPxW - destPx, Math.ceil((clipRect.maxX - region.x) * dpr) - destPx);
    destPh = Math.min(regionPxH - destPy, Math.ceil((clipRect.maxY - region.y) * dpr) - destPy);
    if (destPw <= 0 || destPh <= 0) {
      ctx.restore();
      return;
    }
    ctx.clearRect(destPx, destPy, destPw, destPh);
    ctx.beginPath();
    ctx.rect(destPx, destPy, destPw, destPh);
    ctx.clip();
  } else {
    ctx.clearRect(0, 0, regionPxW, regionPxH);
  }

  ctx.setTransform(dpr, 0, 0, dpr, -region.x * dpr, -region.y * dpr);
  drawPaperBackgroundVector(ctx, forceTargetDark, clipRect, opts.dirtyRect ? { bleed: 2 } : null);

  _renderPageStrokesWithTileCache(
    ctx,
    pageData,
    clipRect,
    dpr,
    inkDark,
    {
      skipCacheBuild,
      useCache,
      renderOpts: opts.renderOpts || null,
      baseOffsetX: region.x,
      baseOffsetY: region.y,
      destPx,
      destPy,
      destPw,
      destPh
    }
  );

  _drawVisibleTextBoxesForClip(ctx, pageData, clipRect, inkDark);

  ctx.restore();
}

function _drawVisibleTextBoxesForClip(ctx, pageData, clipRect, inkDark) {
  if (!Array.isArray(pageData.textBoxes) || pageData.textBoxes.length === 0) return;
  const selectedTextSet = (Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0)
    ? new Set(state.selectedTextBoxes) : null;
  for (let i = 0; i < pageData.textBoxes.length; i++) {
    const tb = pageData.textBoxes[i];
    if (!tb) continue;
    if (selectedTextSet && selectedTextSet.has(tb)) continue;
    if (tb.id === state.editingTextBoxId || tb.id === state._draggingTextBoxId) continue;
    const w = Math.max(80, tb.width || 240);
    const hEst = Math.max(48, tb.height || (tb._layoutCache && tb._layoutCache.height) || 400);
    const aabb = getTextBoxAABB({ ...tb, width: w, height: hEst });
    const tbBox = aabb
      ? { minX: aabb.minX - 8, maxX: aabb.maxX + 8, minY: aabb.minY - 8, maxY: aabb.maxY + 12 }
      : { minX: tb.x - 8, maxX: tb.x + w + 8, minY: tb.y - 8, maxY: tb.y + hEst + 12 };
    if (!bboxesOverlap(tbBox, clipRect, 0)) continue;
    drawTextBoxOnCanvas(ctx, tb, inkDark);
  }
}

/**
 * Anteprima HD progressiva a costo quasi zero su main thread (stile OneNote / GoodNotes):
 * compone lo sfondo vettoriale nitido + le eventuali tile già in cache (anche LOD inferiore)
 * oppure copia sub-rettangoli dal canvas base mentre il Render Worker rasterizza le tile `lod2`.
 */
export function paintHdRegionProgressivePreview(ctx, pageData, region, forceTargetDark = state.isDarkMode) {
  if (!ctx || !pageData || !region || !(region.w > 0) || !(region.h > 0)) return;
  const dpr = region.dpr || 1;
  const regionPxW = region.pxW || Math.round(region.w * dpr);
  const regionPxH = region.pxH || Math.round(region.h * dpr);
  const inkDark = isPaperDark(forceTargetDark, state.paperColor);
  const clipRect = {
    minX: region.x,
    minY: region.y,
    maxX: region.x + region.w,
    maxY: region.y + region.h
  };

  const tierCfg = getTierPipelineConfig({
    perfTier: getStartupDevicePerfTier(),
    deviceDpr: state.platform?.dpr || 1,
    isIOS: state.platform?.family === 'ios'
  });
  const tileTargetDpr = quantizeTileDpr(dpr, tierCfg.hdMaxDpr);
  const tiles = getTilesIntersectingRect(clipRect, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, regionPxW, regionPxH);
  ctx.setTransform(dpr, 0, 0, dpr, -region.x * dpr, -region.y * dpr);
  drawPaperBackgroundVector(ctx, forceTargetDark, clipRect);

  const hasStrokes = Array.isArray(pageData.strokes) && pageData.strokes.length > 0;
  if (hasStrokes) {
    const canBlitBaseCanvas = Boolean(
      pageData.canvas &&
      !pageData._pendingBgPaint &&
      pageData.canvas.width > 0 &&
      pageData.canvas.height > 0
    );
    const baseDpr = pageData.dpr || 1;

    for (let i = 0; i < tiles.length; i++) {
      const tile = tiles[i];
      const entry = getCachedTile(pageData, tile.tx, tile.ty, tileTargetDpr, inkDark, {
        allowFallbackDpr: true,
        allowHigherDpr: true,
        allowCrossLodFallback: true
      });
      if (entry) {
        blitCachedTileOntoContext(ctx, entry, inkDark);
      } else if (canBlitBaseCanvas) {
        const sx = Math.max(0, tile.x * baseDpr);
        const sy = Math.max(0, tile.y * baseDpr);
        const sw = Math.min(pageData.canvas.width - sx, tile.w * baseDpr);
        const sh = Math.min(pageData.canvas.height - sy, tile.h * baseDpr);
        if (sw > 0 && sh > 0) {
          ctx.drawImage(pageData.canvas, sx, sy, sw, sh, tile.x, tile.y, sw / baseDpr, sh / baseDpr);
        }
      }
    }
  }

  _drawVisibleTextBoxesForClip(ctx, pageData, clipRect, inkDark);
  ctx.restore();
}

/**
 * Aggiorna chirurgicamente i soli rettangoli delle singole tile installate dal Worker,
 * evitando di estendere la dirtyRect alle tile vicine ancora non pronte.
 */
export function blitInstalledTilesOntoPage(pageData, installedEntries, forceTargetDark = state.isDarkMode) {
  if (!pageData || !Array.isArray(installedEntries) || installedEntries.length === 0) return;
  const inkDark = isPaperDark(forceTargetDark, state.paperColor);
  const hd = pageData._hdRegion;
  const hdCtx = pageData._hdCtx;
  const mainCtx = pageData.ctx;
  const mainCanvas = pageData.canvas;
  const mainDpr = pageData.dpr || 1;

  for (let i = 0; i < installedEntries.length; i++) {
    const e = installedEntries[i];
    if (!e || e.empty) continue;
    const eMaxX = e.maxX != null ? e.maxX : (e.x + e.w);
    const eMaxY = e.maxY != null ? e.maxY : (e.y + e.h);
    const tileRect = { minX: e.x, minY: e.y, maxX: eMaxX, maxY: eMaxY };

    let paintedHdFull = false;
    if (hdCtx && hd) {
      const clipRect = {
        minX: Math.max(hd.x, e.x),
        minY: Math.max(hd.y, e.y),
        maxX: Math.min(hd.x + hd.w, eMaxX),
        maxY: Math.min(hd.y + hd.h, eMaxY)
      };
      if (clipRect.maxX > clipRect.minX && clipRect.maxY > clipRect.minY) {
        if (e.dpr >= hd.dpr * 0.86) {
          const hdDpr = hd.dpr || 1;
          const regionPxW = hd.pxW || Math.round(hd.w * hdDpr);
          const regionPxH = hd.pxH || Math.round(hd.h * hdDpr);
          const destPx = Math.max(0, Math.floor((clipRect.minX - hd.x) * hdDpr));
          const destPy = Math.max(0, Math.floor((clipRect.minY - hd.y) * hdDpr));
          const destPw = Math.min(regionPxW - destPx, Math.ceil((clipRect.maxX - hd.x) * hdDpr) - destPx);
          const destPh = Math.min(regionPxH - destPy, Math.ceil((clipRect.maxY - hd.y) * hdDpr) - destPy);
          if (destPw > 0 && destPh > 0) {
            hdCtx.save();
            hdCtx.setTransform(1, 0, 0, 1, 0, 0);
            hdCtx.clearRect(destPx, destPy, destPw, destPh);
            hdCtx.beginPath();
            hdCtx.rect(destPx, destPy, destPw, destPh);
            hdCtx.clip();
            hdCtx.setTransform(hdDpr, 0, 0, hdDpr, -hd.x * hdDpr, -hd.y * hdDpr);
            drawPaperBackgroundVector(hdCtx, forceTargetDark, clipRect, { bleed: 2 });
            blitCachedTileOntoContext(hdCtx, e, inkDark);
            _drawVisibleTextBoxesForClip(hdCtx, pageData, clipRect, inkDark);
            hdCtx.restore();
          }
        }
        if (e.x >= hd.x && e.y >= hd.y && eMaxX <= hd.x + hd.w && eMaxY <= hd.y + hd.h) {
          paintedHdFull = true;
          pageData._hdMainStale = true;
        }
      }
    }

    if (!paintedHdFull && mainCtx && mainCanvas && !pageData._pendingBgPaint) {
      const destPx = Math.max(0, Math.floor(e.x * mainDpr));
      const destPy = Math.max(0, Math.floor(e.y * mainDpr));
      const destPw = Math.min(mainCanvas.width - destPx, Math.ceil(eMaxX * mainDpr) - destPx);
      const destPh = Math.min(mainCanvas.height - destPy, Math.ceil(eMaxY * mainDpr) - destPy);
      if (destPw > 0 && destPh > 0) {
        mainCtx.save();
        mainCtx.setTransform(1, 0, 0, 1, 0, 0);
        mainCtx.clearRect(destPx, destPy, destPw, destPh);
        mainCtx.beginPath();
        mainCtx.rect(destPx, destPy, destPw, destPh);
        mainCtx.clip();
        mainCtx.scale(mainDpr, mainDpr);
        drawPaperBackground(mainCtx, forceTargetDark, tileRect, { bleed: 2 });
        blitCachedTileOntoContext(mainCtx, e, inkDark);
        _drawVisibleTextBoxesForClip(mainCtx, pageData, tileRect, inkDark);
        mainCtx.restore();
      }
    }
  }
}

/**
 * Disegna un singolo stroke appena confermato anche sul layer HD visibile (se interseca).
 */
export function renderStrokeOntoHdRegion(pageData, stroke, forceTargetDark = state.isDarkMode) {
  if (!pageData || !pageData._hdCtx || !pageData._hdRegion || !stroke) return false;
  const region = pageData._hdRegion;
  const raw = getRawStrokeBBox(stroke);
  if (!raw) return false;
  const baseSize = getStrokeBaseSize(stroke);
  const pad = Math.max(24, baseSize * 3 + 12);
  if (!doesBBoxOverlapHdRegion(raw, region, pad)) return false;

  const ctx = pageData._hdCtx;
  const dpr = region.dpr || 1;
  const inkDark = isPaperDark(forceTargetDark, state.paperColor);
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, -region.x * dpr, -region.y * dpr);
  if (!stroke.points || stroke.points.length <= 1) {
    renderStrokeDot(ctx, dpr, stroke, inkDark, {
      applyHighlighterComposite: true,
      offsetX: region.x,
      offsetY: region.y
    });
  } else {
    renderFullStroke(ctx, stroke, inkDark);
  }
  ctx.restore();
  return true;
}

/**
 * Ridisegna un singolo tratto isolato dentro `dirtyRect` (quando non interseca altri tratti
 * o caselle di testo), evitando la scansione pagina e i passaggi completi di `redrawPageCanvas`.
 */
export function redrawSingleStrokeDirtyRect(
  pageData,
  stroke,
  dirtyRect,
  forceTargetDark = state.isDarkMode,
  opts = {}
) {
  if (!pageData || !stroke || !dirtyRect) return false;
  const clamped = clampDirtyRect(dirtyRect, PAGE_WIDTH, PAGE_HEIGHT);
  if (!clamped) return false;

  invalidatePageTiles(pageData, clamped);

  const inkDark = opts.inkDark != null
    ? !!opts.inkDark
    : isPaperDark(forceTargetDark, state.paperColor);

  const ctx = pageData.ctx;
  if (ctx && pageData.canvas) {
    const dpr = pageData.dpr || 1;
    const destPx = Math.max(0, Math.floor(clamped.minX * dpr));
    const destPy = Math.max(0, Math.floor(clamped.minY * dpr));
    const destPw = Math.min(pageData.canvas.width - destPx, Math.ceil(clamped.maxX * dpr) - destPx);
    const destPh = Math.min(pageData.canvas.height - destPy, Math.ceil(clamped.maxY * dpr) - destPy);
    if (destPw > 0 && destPh > 0) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(destPx, destPy, destPw, destPh);
      ctx.beginPath();
      ctx.rect(destPx, destPy, destPw, destPh);
      ctx.clip();
      ctx.scale(dpr, dpr);
      drawPaperBackground(ctx, forceTargetDark, clamped, { bleed: 2 });
      renderFullStroke(ctx, stroke, inkDark, null, opts.renderOpts || null);
      ctx.restore();
    }
  }

  if (!opts.skipHdSync && pageData._hdCtx && pageData._hdRegion) {
    const region = pageData._hdRegion;
    const clipRect = {
      minX: Math.max(region.x, clamped.minX),
      minY: Math.max(region.y, clamped.minY),
      maxX: Math.min(region.x + region.w, clamped.maxX),
      maxY: Math.min(region.y + region.h, clamped.maxY)
    };
    if (clipRect.maxX > clipRect.minX && clipRect.maxY > clipRect.minY) {
      const hdCtx = pageData._hdCtx;
      const hdDpr = region.dpr || 1;
      const regionPxW = region.pxW || Math.round(region.w * hdDpr);
      const regionPxH = region.pxH || Math.round(region.h * hdDpr);
      const destPx = Math.max(0, Math.floor((clipRect.minX - region.x) * hdDpr));
      const destPy = Math.max(0, Math.floor((clipRect.minY - region.y) * hdDpr));
      const destPw = Math.min(regionPxW - destPx, Math.ceil((clipRect.maxX - region.x) * hdDpr) - destPx);
      const destPh = Math.min(regionPxH - destPy, Math.ceil((clipRect.maxY - region.y) * hdDpr) - destPy);
      if (destPw > 0 && destPh > 0) {
        hdCtx.save();
        hdCtx.setTransform(1, 0, 0, 1, 0, 0);
        hdCtx.clearRect(destPx, destPy, destPw, destPh);
        hdCtx.beginPath();
        hdCtx.rect(destPx, destPy, destPw, destPh);
        hdCtx.clip();
        hdCtx.setTransform(hdDpr, 0, 0, hdDpr, -region.x * hdDpr, -region.y * hdDpr);
        drawPaperBackgroundVector(hdCtx, forceTargetDark, clipRect, { bleed: 2 });
        renderFullStroke(hdCtx, stroke, inkDark, null, opts.renderOpts || null);
        hdCtx.restore();
      }
    }
  }
  return true;
}