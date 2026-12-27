/**
 * @module features/render/render
 *
 * RENDERING CANVAS — core di disegno stroke (full/incremental/dashed/dot),
 * compositing offscreen / export PDF e helper di rasterizzazione transitoria
 * condivisi con il compositor unificato su viewport.
 */

import { strokePointCount } from '../../shared/persistence/stroke-points.js';
import {
  getRawStrokeBBox,
  bboxesOverlap,
  clampDirtyRect,
  getTextBoxAABB
} from './stroke-geometry.js';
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
import { drawPaperBackground } from './paper-background.js';
import { drawTextBoxOnCanvas } from './text-box-render.js';
import { renderFullStroke } from './stroke-renderer.js';
import { computeHighlighterLayerParams, acquireClearedHighlighterLayer } from './highlighter-layer.js';
import { TILE_SIZE, quantizeTileDpr, getTilesIntersectingRect } from './tiles/tile-math.js';
import { getCachedTile, invalidatePageTiles } from './tiles/tile-cache.js';
import { activeInkTiming } from '../ink-engine/input-diagnostics.js';
import { querySpatialIndicesForRect } from '../ink-engine/spatial-index.js';
import {
  SCRIBBLE_TARGET_COLOR,
  blitCachedTileOntoContext,
  buildTileCacheEntrySync,
  buildStrokeRenderOptsFromContext
} from './tiles/tile-renderer.js';
import { getInkPipelineConfig, DEFAULT_WIDTH_SMOOTHING_STRENGTH } from '../tools/filters/pipeline-config.js';
import {
  DEFAULT_SMOOTHING_ALGORITHM,
  DEFAULT_LEGACY_SMOOTHING_STRENGTH
} from '../tools/filters/post-smoothing.js';
import { DEFAULT_DIAGONAL_WOBBLE_STRENGTH } from '../tools/filters/diagonal-wobble-filter.js';

export function buildTileRenderContext() {
  const caps = getPenCapabilities();
  const family = state.platform?.family || 'desktop';
  return {
    platformFamily: family,
    isIOS: family === 'ios',
    isAndroid: family === 'android',
    isPhone: state.platform?.viewportClass === 'phone',
    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
    defaultSmoothing: state.smoothing,
    defaultSmoothingAlgorithm: state.smoothingAlgorithm || DEFAULT_SMOOTHING_ALGORITHM,
    inkPipeline: getInkPipelineConfig(),
    diagonalWobbleStrength: state.settings?.diagonalWobbleStrength ?? DEFAULT_DIAGONAL_WOBBLE_STRENGTH,
    legacySmoothingStrength: state.settings?.legacySmoothingStrength ?? DEFAULT_LEGACY_SMOOTHING_STRENGTH,
    widthSmoothingStrength: state.settings?.widthSmoothingStrength ?? DEFAULT_WIDTH_SMOOTHING_STRENGTH,
    caps,
    perfTier: caps?.perfTier || 'balanced'
  };
}

export function drawUnifiedHighlighterPass(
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
      drawUnifiedHighlighterPass(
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

export function tileIntersectsOverlaySet(tile, strokesList) {
  if (!Array.isArray(strokesList) || strokesList.length === 0) return false;
  for (let i = 0; i < strokesList.length; i++) {
    const stroke = strokesList[i];
    if (!stroke) continue;
    const raw = getRawStrokeBBox(stroke);
    if (!raw) continue;
    const baseSize = getStrokeBaseSize(stroke);
    const pad = stroke.tool === 'highlighter'
      ? Math.max(28, baseSize * 3 + 12)
      : Math.max(28, baseSize * 4.5 + 16);
    if (bboxesOverlap(raw, tile, pad)) return true;
  }
  return false;
}

/**
 * Disegna vettorialmente un elenco di tile transitorie (es. tile con tratti selezionati
 * da Lazo, target Scribble o dirty-edit in corso prima del commit su Worker).
 * Assume che `ctx` sia già trasformato in coordinate logiche pagina A4 (794×1123).
 */
export function renderTilesTransientOntoContext(
  ctx,
  pageData,
  uncachedTiles,
  drawDpr,
  inkDark,
  {
    visibleClip = null,
    selectedSet = null,
    targetSet = null,
    renderContext = null,
    renderOpts = null
  } = {}
) {
  if (!ctx || !pageData || !Array.isArray(uncachedTiles) || uncachedTiles.length === 0) return;
  const strokes = pageData.strokes;
  if (!Array.isArray(strokes) || strokes.length === 0) return;

  let unMinX = Infinity;
  let unMinY = Infinity;
  let unMaxX = -Infinity;
  let unMaxY = -Infinity;
  for (let i = 0; i < uncachedTiles.length; i++) {
    const t = uncachedTiles[i];
    if (t.x < unMinX) unMinX = t.x;
    if (t.y < unMinY) unMinY = t.y;
    if (t.maxX > unMaxX) unMaxX = t.maxX;
    if (t.maxY > unMaxY) unMaxY = t.maxY;
  }
  if (!Number.isFinite(unMinX)) return;

  const unionRect = { minX: unMinX, minY: unMinY, maxX: unMaxX, maxY: unMaxY };
  const candidateIndices = querySpatialIndicesForRect(pageData, unionRect, 48);
  if (candidateIndices.length === 0) return;

  const hlStrokes = [];
  const visibleHl = visibleClip ? [] : hlStrokes;
  const inkStrokes = [];
  for (let k = 0; k < candidateIndices.length; k++) {
    const stroke = strokes[candidateIndices[k]];
    if (!strokePointCount(stroke)) continue;
    const raw = getRawStrokeBBox(stroke);
    if (!raw) continue;
    const baseSize = getStrokeBaseSize(stroke);
    const pad = stroke.tool === 'highlighter'
      ? Math.max(24, baseSize * 2.5 + 10)
      : Math.max(20, baseSize * 2 + 12);

    // A partial compositor pass already clips to these exact backing pixels.
    // Keep the entire highlighter group for its shared opacity calculation.
    const visible = !visibleClip || bboxesOverlap(raw, visibleClip, pad);
    if (!visible && stroke.tool !== 'highlighter') continue;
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
      if (visibleClip && visible) visibleHl.push(stroke);
    } else if (visible) {
      inkStrokes.push(stroke);
    }
  }

  if (visibleHl.length === 0 && inkStrokes.length === 0) return;

  const rc = renderContext || buildTileRenderContext();
  // For a partial repaint, only stamp graphite near the actual dirty pixels.
  // Keep the original tile bounds for scratch compositing and the grain origin.
  const graphiteClip = visibleClip ? {
    minX: Math.max(unionRect.minX, visibleClip.minX - 2),
    minY: Math.max(unionRect.minY, visibleClip.minY - 2),
    maxX: Math.min(unionRect.maxX, visibleClip.maxX + 2),
    maxY: Math.min(unionRect.maxY, visibleClip.maxY + 2)
  } : null;
  const effectiveRenderOpts = buildStrokeRenderOptsFromContext(rc, {
    clipRect: unionRect,
    graphiteClip,
    ...(renderOpts || {})
  });

  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < uncachedTiles.length; i++) {
    const t = uncachedTiles[i];
    ctx.rect(t.x, t.y, t.w, t.h);
  }
  ctx.clip();

  const stats = activeInkTiming()?.timeline.composition;
  if (stats) stats.transientTiles += uncachedTiles.length;
  if (visibleClip && !targetSet && !renderOpts?.fastTransient) {
    effectiveRenderOpts.reuseEditGeometry = true;
    effectiveRenderOpts.editStats = stats;
  }
  const hlStart = stats ? performance.now() : 0;
  if (visibleHl.length > 0) {
    if (hlStrokes.length === 1) {
      renderFullStroke(ctx, hlStrokes[0], inkDark, null, effectiveRenderOpts);
    } else {
      const m = ctx.getTransform ? ctx.getTransform() : null;
      const sx = m ? Math.hypot(m.a, m.b) : drawDpr;
      const sy = m ? Math.hypot(m.c, m.d) : drawDpr;
      const tx = m ? m.e : 0;
      const ty = m ? m.f : 0;
      const cw = ctx.canvas ? ctx.canvas.width : Math.ceil(PAGE_WIDTH * drawDpr);
      const ch = ctx.canvas ? ctx.canvas.height : Math.ceil(PAGE_HEIGHT * drawDpr);

      let uMinX = Infinity;
      let uMinY = Infinity;
      let uMaxX = -Infinity;
      let uMaxY = -Infinity;
      for (let i = 0; i < hlStrokes.length; i++) {
        const s = hlStrokes[i];
        const raw = getRawStrokeBBox(s);
        if (!raw) continue;
        const pad = Math.max(24, getStrokeBaseSize(s) * 2.5 + 10);
        if (raw.minX - pad < uMinX) uMinX = raw.minX - pad;
        if (raw.minY - pad < uMinY) uMinY = raw.minY - pad;
        if (raw.maxX + pad > uMaxX) uMaxX = raw.maxX + pad;
        if (raw.maxY + pad > uMaxY) uMaxY = raw.maxY + pad;
      }

      // Keep the layer origin and alpha identical to a full repaint. Moving
      // the origin can change subpixel coverage along translucent edges.
      if (Number.isFinite(uMinX)) {
        const hlPx = Math.max(0, Math.floor(tx + uMinX * sx));
        const hlPy = Math.max(0, Math.floor(ty + uMinY * sy));
        const hlRight = Math.min(cw, Math.ceil(tx + uMaxX * sx));
        const hlBottom = Math.min(ch, Math.ceil(ty + uMaxY * sy));
        const hlPw = hlRight - hlPx;
        const hlPh = hlBottom - hlPy;
        const layer = (hlPw > 0 && hlPh > 0) ? acquireClearedHighlighterLayer(hlPw, hlPh) : null;
        if (layer) {
          const { layerAlpha, relativeAlphas } = computeHighlighterLayerParams(hlStrokes);
          if (layerAlpha > 0) {
            const hlCtx = layer.ctx;
            hlCtx.save();
            hlCtx.setTransform(sx, 0, 0, sy, tx - hlPx, ty - hlPy);
            let nextVisible = 0;
            for (let i = 0; i < hlStrokes.length; i++) {
              if (hlStrokes[i] !== visibleHl[nextVisible]) continue;
              nextVisible++;
              renderFullStroke(hlCtx, hlStrokes[i], inkDark, null, {
                ...effectiveRenderOpts,
                opaqueHighlighter: true,
                opaqueAlpha: relativeAlphas[i]
              });
            }
            hlCtx.restore();

            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.globalCompositeOperation = inkDark ? 'screen' : 'multiply';
            ctx.globalAlpha = layerAlpha;
            ctx.drawImage(layer.canvas, 0, 0, hlPw, hlPh, hlPx, hlPy, hlPw, hlPh);
            ctx.restore();
          }
        } else {
          for (let i = 0; i < visibleHl.length; i++) {
            renderFullStroke(ctx, visibleHl[i], inkDark, null, effectiveRenderOpts);
          }
        }
      }
    }
  }

  const inkStart = stats ? performance.now() : 0;
  if (stats) {
    stats.highlighterMs += inkStart - hlStart;
    stats.transientInkDraws += inkStrokes.length;
  }
  for (let i = 0; i < inkStrokes.length; i++) {
    const stroke = inkStrokes[i];
    const isTarget = Boolean(targetSet && targetSet.has(stroke));
    const pencilStart = stats && stroke.tool === 'pencil' ? performance.now() : null;
    renderFullStroke(
      ctx,
      stroke,
      inkDark,
      isTarget ? SCRIBBLE_TARGET_COLOR : null,
      effectiveRenderOpts
    );
    if (pencilStart !== null) {
      stats.pencilDraws++;
      stats.pencilRedrawMs += performance.now() - pencilStart;
    }
  }

  if (stats) stats.inkMs += performance.now() - inkStart;
  ctx.restore();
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
    renderOpts = null
  } = {}
) {
  const strokes = pageData?.strokes;
  if (!Array.isArray(strokes) || strokes.length === 0) return;

  const isExport = !!pageData._isExport;
  const selectedList = (!isExport && state.selectedStrokes && state.selectedStrokes.length > 0)
    ? state.selectedStrokes
    : null;
  const selectedSet = selectedList ? new Set(selectedList) : null;

  const family = state.platform?.family || 'desktop';
  const tierCfg = getTierPipelineConfig({
    perfTier: getStartupDevicePerfTier(),
    deviceDpr: state.platform?.dpr || 1,
    isIOS: family === 'ios',
    isAndroid: family === 'android',
    isPhone: state.platform?.viewportClass === 'phone'
  });
  const tileTargetDpr = quantizeTileDpr(drawDpr, tierCfg.maxTileDpr);
  const tiles = getTilesIntersectingRect(clipRect, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
  let renderContext = null;

  const uncachedTiles = [];

  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i];
    const hasOverlayTouch =
      tileIntersectsOverlaySet(tile, selectedList);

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
        if (!renderContext) renderContext = buildTileRenderContext();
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
  }

  if (uncachedTiles.length === 0) return;

  renderTilesTransientOntoContext(ctx, pageData, uncachedTiles, drawDpr, inkDark, {
    selectedSet,
    renderContext,
    renderOpts
  });
}

export function redrawPageCanvas(pageData, forceTargetDark = state.isDarkMode, opts = {}) {
  const ctx = pageData?.ctx;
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
      drawUnifiedHighlighterPass(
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
        renderOpts: opts.renderOpts || null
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
        const w = Math.max(tb.isSymbol ? 24 : 80, tb.width || 240);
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
}

/**
 * Invalida le tile intersecate da un singolo tratto e opzionalmente ridisegna un backing canvas
 * offscreen (usato per esportazioni/test), mentre il viewport usa `viewportCompositor`.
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

  return true;
}