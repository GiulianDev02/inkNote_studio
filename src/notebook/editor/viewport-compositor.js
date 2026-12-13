/**
 * @module notebook/editor/viewport-compositor
 *
 * Compositor unificato su singola surface `<canvas id="viewportCompositorCanvas">`
 * per tutti i livelli di zoom (0.25× – 5×):
 *   - sostituisce completamente PageRendererPool (.page-canvas / .hd-page-canvas)
 *     ed OverviewCompositor (#overviewCanvas)
 *   - disegna sfondo vettoriale nitido solo sulla porzione visibile della pagina
 *   - compone direttamente le tile 256×256 dalla TileCache (con fallback cross-LOD
 *     e downsampling lod0 in panoramica)
 *   - delega al Render Worker le sole tile visibili mancanti o a risoluzione inferiore,
 *     con rendering transitorio selettivo per selezione Lazo, target Scribble ed
 *     edit locali (gomma/commit/undo) senza flicker
 */

import { state, viewport } from '../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT, isPaperDark } from '../render/canvas-helpers.js';
import {
  getStartupDevicePerfTier,
  getTierPipelineConfig
} from '../platform/profiles/index.js';
import { drawPaperBackgroundVector } from '../render/paper-background.js';
import { drawTextBoxOnCanvas } from '../render/text-box-render.js';
import {
  buildTileRenderContext,
  tileIntersectsOverlaySet,
  renderTilesTransientOntoContext
} from '../render/render.js';
import { redrawActiveLiveOverlays } from '../render/canvas-overlay.js';
import { bboxesOverlap, getTextBoxAABB } from '../render/stroke-geometry.js';
import {
  TILE_SIZE,
  computeAdaptiveTileDpr,
  getTilesIntersectingRect
} from '../ink-engine/tile-math.js';
import {
  ensurePageTileMeta,
  getCachedTile,
  buildLod0EntryFromSource,
  invalidatePageTiles
} from '../ink-engine/tile-cache.js';
import { blitCachedTileOntoContext } from '../ink-engine/tile-renderer.js';
import {
  isTileWorkerAvailable,
  getPrewarmCancelGen,
  schedulePageTilesInWorker,
  cancelBackgroundPagePrewarm,
  hasPendingTileJobsForPage
} from '../render/render-worker-client.js';
import { isPageDirty } from '../../shared/persistence/session.js';
import { packStrokes } from '../../shared/persistence/serialization.js';
import { collectProtectedEditorPages, pruneOffscreenPagesMemory } from './page-memory.js';
import { snapshotVisiblePageGeometry } from './page-layout-geometry.js';
import {
  computeViewportBackingDpr,
  computeVisiblePageSubRect,
  shouldScheduleCompositorWorkerJob,
  shouldRenderMissingTileTransiently,
  shouldTriggerBatchRedraw,
  shouldRetainSyncTransientPage
} from './viewport-compositor-helpers.js';

const COMPOSITOR_MAX_DOWNSAMPLES_PER_FRAME = 4;
const COMPOSITOR_BATCH_DEBOUNCE_MS = 16;

class ViewportCompositor {
  constructor() {
    this._raf = null;
    this._batchTimer = null;
    this._transitionRaf = null;
    this._transitionEndAt = 0;
    this._jobGen = 1;
    this._scheduledJobs = new WeakMap();
    this._pendingSyncTransientPages = new Set();
    this._pendingDeferredWorkerPages = new Set();
    this._needsProgressiveBatchRedraw = false;
    this._pendingSyncUncached = false;
    this._pendingSkipWorkerSchedule = false;
    this._workerDebounceTimer = null;
    this._pruneTimer = null;
    this._lastPruneAt = 0;
  }

  _clearPendingTimers() {
    if (this._raf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._raf);
      this._raf = null;
    }
    if (this._batchTimer !== null) {
      clearTimeout(this._batchTimer);
      this._batchTimer = null;
    }
    if (this._workerDebounceTimer !== null) {
      clearTimeout(this._workerDebounceTimer);
      this._workerDebounceTimer = null;
    }
    if (this._pruneTimer !== null) {
      clearTimeout(this._pruneTimer);
      this._pruneTimer = null;
    }
  }

  stopTransitionSync() {
    if (this._transitionRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._transitionRaf);
    }
    this._transitionRaf = null;
    this._transitionEndAt = 0;
  }

  startTransitionSync(durationMs = 340) {
    if (typeof requestAnimationFrame !== 'function') return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this._transitionEndAt = Math.max(this._transitionEndAt, now + Math.max(50, durationMs));
    if (this._transitionRaf !== null) return;

    const tick = () => {
      this._transitionRaf = null;
      this.renderVisiblePages();
      const t = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (t < this._transitionEndAt && state.pages.length > 0) {
        this._transitionRaf = requestAnimationFrame(tick);
      } else {
        this._transitionEndAt = 0;
      }
    };
    this._transitionRaf = requestAnimationFrame(tick);
  }

  reset() {
    this._clearPendingTimers();
    this.stopTransitionSync();
    cancelBackgroundPagePrewarm();
    this._jobGen++;
    this._scheduledJobs = new WeakMap();
    this._pendingSyncTransientPages.clear();
    this._pendingDeferredWorkerPages.clear();
    this._needsProgressiveBatchRedraw = false;
    this._pendingSyncUncached = false;
    this._pendingSkipWorkerSchedule = false;
    this._lastPruneAt = 0;
    if (typeof document !== 'undefined') {
      const canvas = document.getElementById('viewportCompositorCanvas');
      if (canvas && (canvas.width > 0 || canvas.height > 0)) {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
  }

  invalidateWorkerJobs() {
    this._jobGen++;
    this._scheduledJobs = new WeakMap();
  }

  renderNow(opts = {}) {
    if (this._raf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._raf);
      this._raf = null;
    }
    this._pendingSyncUncached = false;
    this._pendingSkipWorkerSchedule = false;
    if (opts.pageData && opts.allowSyncTransient) {
      this._pendingSyncTransientPages.add(opts.pageData);
    }
    return this.renderVisiblePages(opts);
  }

  scheduleRender(opts = {}) {
    if (opts.pageData && opts.allowSyncTransient) {
      this._pendingSyncTransientPages.add(opts.pageData);
    }
    if (typeof requestAnimationFrame !== 'function') {
      return this.renderVisiblePages(opts);
    }
    if (opts.syncUncached) {
      this._pendingSyncUncached = true;
    }
    if (opts.skipWorkerSchedule && this._raf === null) {
      this._pendingSkipWorkerSchedule = true;
    } else if (!opts.skipWorkerSchedule) {
      this._pendingSkipWorkerSchedule = false;
    }
    if (this._raf !== null) return true;
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      const syncUncached = this._pendingSyncUncached;
      const skipWorkerSchedule = this._pendingSkipWorkerSchedule;
      this._pendingSyncUncached = false;
      this._pendingSkipWorkerSchedule = false;
      this.renderVisiblePages({ syncUncached, skipWorkerSchedule });
    });
    return true;
  }

  scheduleBatchRender(delayMs = COMPOSITOR_BATCH_DEBOUNCE_MS) {
    if (this._batchTimer !== null) return;
    this._batchTimer = setTimeout(() => {
      this._batchTimer = null;
      this.scheduleRender();
    }, delayMs);
  }

  _scheduleWorkerForVisiblePage({
    page,
    pageIndex,
    vis,
    tileTargetDpr,
    inkDark,
    isMoving,
    missingWorkerKeys
  }) {
    if (!page || !vis || !Array.isArray(missingWorkerKeys) || missingWorkerKeys.length === 0) return false;
    if (!isTileWorkerAvailable() || state.isDrawing) return false;

    const meta = ensurePageTileMeta(page);
    const pageRev = meta ? meta.pageRev : 0;
    const jobGen = `${this._jobGen}:${getPrewarmCancelGen()}:${missingWorkerKeys.join(',')}`;
    if (!shouldScheduleCompositorWorkerJob(this._scheduledJobs, page, {
      pageRev,
      inkDark,
      tileTargetDpr,
      jobGen
    })) {
      return false;
    }

    schedulePageTilesInWorker(page, {
      targetDpr: tileTargetDpr,
      visibleRect: vis,
      includePrefetchRing: !isMoving,
      inkDark,
      delayMs: isMoving ? 90 : 0,
      priority: pageIndex === state.activePageIndex ? 'high' : 'normal',
      onTileBatch: () => {
        if (this._needsProgressiveBatchRedraw) {
          this.scheduleBatchRender();
        }
      },
      onComplete: (_donePage, applied = 0) => {
        if (this._batchTimer !== null) {
          clearTimeout(this._batchTimer);
          this._batchTimer = null;
        }
        if (applied > 0 || this._needsProgressiveBatchRedraw || this._pendingSyncTransientPages.has(page)) {
          this.scheduleRender();
        }
      }
    });
    return true;
  }

  _flushDeferredWorkerRefresh() {
    const pendingPages = Array.from(this._pendingDeferredWorkerPages);
    this._pendingDeferredWorkerPages.clear();
    for (let i = 0; i < pendingPages.length; i++) {
      this._scheduledJobs.delete(pendingPages[i]);
    }

    if (typeof document === 'undefined' || !isTileWorkerAvailable() || state.isDrawing) return false;
    const vpEl = document.getElementById('viewport');
    if (!vpEl) return false;

    const { vpRect, visibleIndices, rectByIndex } = snapshotVisiblePageGeometry(vpEl);
    if (!vpRect || visibleIndices.length === 0) return false;

    const pages = Array.isArray(state.pages) ? state.pages : [];
    if (pages.length === 0) return false;

    const deviceDpr = state.platform?.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
    const perfTier = getStartupDevicePerfTier();
    const isIOS = state.platform?.family === 'ios';
    const tierCfg = getTierPipelineConfig({ perfTier, deviceDpr, isIOS });
    const isMoving = Boolean(viewport?.isPinching || viewport?.isPanning);
    const scale = viewport?.scale || 1;
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    const tileTargetDpr = computeAdaptiveTileDpr({
      scale,
      deviceDpr,
      perfTier,
      maxRenderDpr: tierCfg.maxTileDpr,
      maxZoomDpr: tierCfg.maxTileDpr
    });

    let scheduledAny = false;
    for (let k = 0; k < visibleIndices.length; k++) {
      const idx = visibleIndices[k];
      const page = pages[idx];
      if (!page || !page.wrapper) continue;
      const strokes = Array.isArray(page.strokes) ? page.strokes : [];
      if (strokes.length === 0) {
        this._pendingSyncTransientPages.delete(page);
        continue;
      }
      const pRect = rectByIndex.get(idx) || page.wrapper.getBoundingClientRect();
      const vis = computeVisiblePageSubRect(pRect, vpRect, PAGE_WIDTH, PAGE_HEIGHT);
      if (!vis) continue;

      const tiles = getTilesIntersectingRect(vis, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
      const missingWorkerKeys = [];
      let hasUncachedVisibleTiles = false;
      for (let t = 0; t < tiles.length; t++) {
        const tile = tiles[t];
        const entry = getCachedTile(page, tile.tx, tile.ty, tileTargetDpr, inkDark, {
          allowFallbackDpr: true,
          allowHigherDpr: true,
          allowCrossLodFallback: true
        });
        if (!entry) {
          hasUncachedVisibleTiles = true;
          missingWorkerKeys.push(tile.key);
        } else {
          const isSharp = !entry.isFallbackDpr || entry.dpr >= tileTargetDpr * 0.86;
          if (!isSharp) {
            missingWorkerKeys.push(tile.key);
          }
        }
      }

      if (!hasUncachedVisibleTiles) {
        this._pendingSyncTransientPages.delete(page);
      }
      if (missingWorkerKeys.length > 0) {
        this._scheduledJobs.delete(page);
        if (this._scheduleWorkerForVisiblePage({
          page,
          pageIndex: idx,
          vis,
          tileTargetDpr,
          inkDark,
          isMoving,
          missingWorkerKeys
        })) {
          scheduledAny = true;
        }
      }
    }
    return scheduledAny;
  }

  scheduleDeferredWorkerRefresh(pageData = null, delayMs = 550) {
    if (!isTileWorkerAvailable()) return;
    if (pageData) {
      this._pendingDeferredWorkerPages.add(pageData);
    }
    if (this._workerDebounceTimer !== null) {
      clearTimeout(this._workerDebounceTimer);
      this._workerDebounceTimer = null;
    }
    this._workerDebounceTimer = setTimeout(() => {
      this._workerDebounceTimer = null;
      if (state.isDrawing) {
        if (this._pendingDeferredWorkerPages.size > 0) {
          this.scheduleDeferredWorkerRefresh(null, 280);
        }
        return;
      }
      this._flushDeferredWorkerRefresh();
    }, Math.max(16, delayMs));
  }

  /**
   * Invalida le tile nella `dirtyRect` della pagina (o l'intera pagina se `dirtyRect` è null)
   * e aggiorna immediatamente il viewport senza flicker.
   */
  invalidateAndRender(
    pageData,
    dirtyRect = null,
    {
      allowSyncTransient = true,
      scheduleWorkerRefetch = true,
      delayWorkerMs = 0,
      immediate = true
    } = {}
  ) {
    if (pageData) {
      invalidatePageTiles(pageData, dirtyRect);
      this._scheduledJobs.delete(pageData);
      if (allowSyncTransient) {
        this._pendingSyncTransientPages.add(pageData);
      }
    }

    const deferWorker = !scheduleWorkerRefetch || delayWorkerMs > 0;
    if (immediate) {
      this.renderNow({ skipWorkerSchedule: deferWorker });
    } else {
      this.scheduleRender({ skipWorkerSchedule: deferWorker });
    }

    if (scheduleWorkerRefetch && delayWorkerMs > 0 && pageData && isTileWorkerAvailable() && Array.isArray(pageData.strokes) && pageData.strokes.length > 0) {
      this.scheduleDeferredWorkerRefresh(pageData, delayWorkerMs);
    }
  }

  /**
   * Pre-rasterizza le tile visibili all'apertura del quaderno (con attesa limitata sul Worker)
   * e compone subito il primo frame completo prima di chiudere il dialog di caricamento.
   */
  async ensureVisiblePagesPrepared({ timeoutMs = 1600 } = {}) {
    if (typeof document === 'undefined') return false;
    const pages = Array.isArray(state.pages) ? state.pages : [];
    if (pages.length === 0) return true;

    const vpEl = document.getElementById('viewport');
    if (!vpEl) return false;

    const { vpRect, visibleIndices, rectByIndex } = snapshotVisiblePageGeometry(vpEl);
    if (!vpRect || visibleIndices.length === 0) {
      this.renderNow({ syncUncached: true });
      return true;
    }

    const workerOk = isTileWorkerAvailable();
    if (!workerOk) {
      this.renderNow({ syncUncached: true });
      return true;
    }

    const deviceDpr = state.platform?.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
    const perfTier = getStartupDevicePerfTier();
    const isIOS = state.platform?.family === 'ios';
    const tierCfg = getTierPipelineConfig({ perfTier, deviceDpr, isIOS });
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    const tileTargetDpr = computeAdaptiveTileDpr({
      scale: viewport?.scale || 1,
      deviceDpr,
      perfTier,
      maxRenderDpr: tierCfg.maxTileDpr,
      maxZoomDpr: tierCfg.maxTileDpr
    });

    const jobPromises = [];
    for (let k = 0; k < visibleIndices.length; k++) {
      const idx = visibleIndices[k];
      const page = pages[idx];
      if (!page || !Array.isArray(page.strokes) || page.strokes.length === 0) continue;
      const pRect = rectByIndex.get(idx) || page.wrapper?.getBoundingClientRect?.();
      const vis = computeVisiblePageSubRect(pRect, vpRect, PAGE_WIDTH, PAGE_HEIGHT);
      if (!vis) continue;

      jobPromises.push(new Promise((resolve) => {
        schedulePageTilesInWorker(page, {
          targetDpr: tileTargetDpr,
          visibleRect: vis,
          includePrefetchRing: true,
          inkDark,
          priority: idx === state.activePageIndex ? 'high' : 'normal',
          delayMs: 0,
          onComplete: () => resolve(true)
        });
      }));
    }

    if (jobPromises.length > 0) {
      await Promise.race([
        Promise.all(jobPromises),
        new Promise((resolve) => setTimeout(resolve, Math.max(200, timeoutMs)))
      ]);
    }

    this.renderNow({ syncUncached: true });
    return true;
  }

  renderVisiblePages({ syncUncached = false, skipWorkerSchedule = false } = {}) {
    if (typeof document === 'undefined') return false;
    const vpEl = document.getElementById('viewport');
    const canvas = document.getElementById('viewportCompositorCanvas');
    if (!vpEl || !canvas) return false;

    const { vpRect, visibleIndices, rectByIndex } = snapshotVisiblePageGeometry(vpEl);
    if (!vpRect || !(vpRect.width > 0) || !(vpRect.height > 0)) return false;

    const deviceDpr = state.platform?.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
    const perfTier = getStartupDevicePerfTier();
    const isIOS = state.platform?.family === 'ios';
    const tierCfg = getTierPipelineConfig({ perfTier, deviceDpr, isIOS });
    const isMoving = Boolean(viewport?.isPinching || viewport?.isPanning);
    const backingDpr = computeViewportBackingDpr({
      deviceDpr,
      perfTier,
      isIOS,
      vpWidth: vpRect.width,
      vpHeight: vpRect.height,
      maxPixels: tierCfg.viewportMaxPixels,
      maxDprOverride: isMoving ? (isIOS ? 1.0 : 1.25) : null
    });

    const pxW = Math.max(1, Math.round(vpRect.width * backingDpr));
    const pxH = Math.max(1, Math.round(vpRect.height * backingDpr));
    if (canvas.width !== pxW) canvas.width = pxW;
    if (canvas.height !== pxH) canvas.height = pxH;

    const ctx = canvas.getContext?.('2d');
    if (!ctx) return false;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pxW, pxH);
    ctx.restore();

    const pages = Array.isArray(state.pages) ? state.pages : [];
    if (pages.length === 0 || visibleIndices.length === 0) {
      redrawActiveLiveOverlays();
      return true;
    }

    const workerOk = isTileWorkerAvailable();
    const scale = viewport?.scale || 1;
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    const tileTargetDpr = computeAdaptiveTileDpr({
      scale,
      deviceDpr,
      perfTier,
      maxRenderDpr: tierCfg.maxTileDpr,
      maxZoomDpr: tierCfg.maxTileDpr
    });

    const selectedList = (state.selectedStrokes && state.selectedStrokes.length > 0)
      ? state.selectedStrokes
      : null;
    const targetList = (state.scribbleMode && state.scribbleTargets && state.scribbleTargets.length > 0)
      ? state.scribbleTargets
      : null;
    const selectedSet = selectedList ? new Set(selectedList) : null;
    const targetSet = targetList ? new Set(targetList) : null;
    const selectedTextSet = (Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0)
      ? new Set(state.selectedTextBoxes)
      : null;

    let downsampleBudget = COMPOSITOR_MAX_DOWNSAMPLES_PER_FRAME;
    let hasPendingDownsamples = false;
    let hadSkippedBlankTiles = false;
    let hadBlurryFallback = false;
    let renderContext = null;
    const visiblePageSet = new Set();

    for (let k = 0; k < visibleIndices.length; k++) {
      const i = visibleIndices[k];
      const page = pages[i];
      if (!page || !page.wrapper) continue;
      const pRect = rectByIndex.get(i) || page.wrapper.getBoundingClientRect();
      const vis = computeVisiblePageSubRect(pRect, vpRect, PAGE_WIDTH, PAGE_HEIGHT);
      if (!vis) continue;

      visiblePageSet.add(page);

      const allowSyncPage =
        syncUncached ||
        !workerOk ||
        this._pendingSyncTransientPages.has(page);

      ctx.save();
      ctx.setTransform(
        backingDpr * vis.sx,
        0,
        0,
        backingDpr * vis.sy,
        vis.ox * backingDpr,
        vis.oy * backingDpr
      );
      ctx.beginPath();
      ctx.rect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
      ctx.clip();

      drawPaperBackgroundVector(ctx, state.isDarkMode, vis, { bleed: 2 });

      let hasUncachedVisibleTiles = false;
      const strokes = Array.isArray(page.strokes) ? page.strokes : [];
      if (strokes.length > 0) {
        const tiles = getTilesIntersectingRect(vis, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
        const transientTiles = [];
        const missingWorkerKeys = [];

        for (let t = 0; t < tiles.length; t++) {
          const tile = tiles[t];
          const hasOverlayTouch =
            tileIntersectsOverlaySet(tile, selectedList) ||
            tileIntersectsOverlaySet(tile, targetList);

          if (hasOverlayTouch) {
            transientTiles.push(tile);
            continue;
          }

          const entry = getCachedTile(page, tile.tx, tile.ty, tileTargetDpr, inkDark, {
            allowFallbackDpr: true,
            allowHigherDpr: true,
            allowCrossLodFallback: true
          });

          if (entry) {
            const isSharp = !entry.isFallbackDpr || entry.dpr >= tileTargetDpr * 0.86;
            if (!isSharp) {
              missingWorkerKeys.push(tile.key);
              hadBlurryFallback = true;
            }

            if (!isMoving && tileTargetDpr <= 0.625 && entry.lodBand !== 'lod0') {
              if (downsampleBudget > 0) {
                downsampleBudget--;
                const down = buildLod0EntryFromSource(page, entry, perfTier, isIOS);
                blitCachedTileOntoContext(ctx, down || entry, inkDark);
              } else {
                hasPendingDownsamples = true;
                blitCachedTileOntoContext(ctx, entry, inkDark);
              }
            } else {
              blitCachedTileOntoContext(ctx, entry, inkDark);
            }
          } else {
            hasUncachedVisibleTiles = true;
            missingWorkerKeys.push(tile.key);
            if (shouldRenderMissingTileTransiently({
              allowSyncPage,
              isMoving,
              strokeCount: strokes.length
            })) {
              transientTiles.push(tile);
            } else {
              hadSkippedBlankTiles = true;
            }
          }
        }

        if (transientTiles.length > 0) {
          if (!renderContext) renderContext = buildTileRenderContext();
          renderTilesTransientOntoContext(ctx, page, transientTiles, tileTargetDpr, inkDark, {
            selectedSet,
            targetSet,
            renderContext
          });
        }

        if (!skipWorkerSchedule && !viewport?.isPinching && missingWorkerKeys.length > 0 && workerOk && !state.isDrawing) {
          this._scheduleWorkerForVisiblePage({
            page,
            pageIndex: i,
            vis,
            tileTargetDpr,
            inkDark,
            isMoving,
            missingWorkerKeys
          });
        }
      }

      if (workerOk && !shouldRetainSyncTransientPage({
        hasUncachedVisibleTiles,
        isVisible: true,
        isMoving
      })) {
        this._pendingSyncTransientPages.delete(page);
      }

      if (Array.isArray(page.textBoxes) && page.textBoxes.length > 0) {
        for (let j = 0; j < page.textBoxes.length; j++) {
          const tb = page.textBoxes[j];
          if (!tb) continue;
          if (selectedTextSet && selectedTextSet.has(tb)) continue;
          if (tb.id === state.editingTextBoxId || tb.id === state._draggingTextBoxId) continue;
          const w = Math.max(80, tb.width || 240);
          const hEst = Math.max(48, tb.height || (tb._layoutCache && tb._layoutCache.height) || 400);
          const aabb = getTextBoxAABB({ ...tb, width: w, height: hEst });
          const tbBox = aabb
            ? { minX: aabb.minX - 8, maxX: aabb.maxX + 8, minY: aabb.minY - 8, maxY: aabb.maxY + 12 }
            : { minX: tb.x - 8, maxX: tb.x + w + 8, minY: tb.y - 8, maxY: tb.y + hEst + 12 };
          if (!bboxesOverlap(tbBox, vis, 0)) continue;
          drawTextBoxOnCanvas(ctx, tb, inkDark);
        }
      }

      ctx.restore();
    }

    if (this._pendingSyncTransientPages.size > 0) {
      const pageSet = new Set(pages);
      for (const p of this._pendingSyncTransientPages) {
        if (!pageSet.has(p)) {
          this._pendingSyncTransientPages.delete(p);
        } else if (!visiblePageSet.has(p) && !shouldRetainSyncTransientPage({
          hasUncachedVisibleTiles: false,
          isVisible: false,
          isMoving
        })) {
          this._pendingSyncTransientPages.delete(p);
        }
      }
    }

    this._needsProgressiveBatchRedraw = shouldTriggerBatchRedraw({
      hadSkippedBlankTiles,
      hadBlurryFallback,
      hasPendingDownsamples
    });

    if (hasPendingDownsamples) {
      this.scheduleBatchRender();
    }

    redrawActiveLiveOverlays();
    if (!isMoving && !state.isDrawing && pages.length > 4) {
      this._scheduleOffscreenMemoryPrune(visibleIndices, perfTier);
    }
    return true;
  }

  _scheduleOffscreenMemoryPrune(visibleIndices, perfTier) {
    if (this._pruneTimer !== null) return;
    const now = Date.now();
    const waitMs = Math.max(120, 800 - (now - this._lastPruneAt));
    const visCopy = Array.isArray(visibleIndices) ? visibleIndices.slice() : [];
    this._pruneTimer = setTimeout(() => {
      this._pruneTimer = null;
      if (state.isDrawing || viewport?.isPinching || viewport?.isPanning) return;
      const pages = Array.isArray(state.pages) ? state.pages : [];
      if (pages.length <= 4) return;
      this._lastPruneAt = Date.now();
      const protectedPages = collectProtectedEditorPages(pages, state);
      pruneOffscreenPagesMemory({
        pages,
        visibleIndices: visCopy,
        activePageIndex: state.activePageIndex,
        protectedPages,
        perfTier,
        packFn: packStrokes,
        canRecompactPage: (page) => (
          !isPageDirty(page.pageId) &&
          !hasPendingTileJobsForPage(page) &&
          !this._pendingSyncTransientPages.has(page)
        )
      });
    }, waitMs);
  }
}

export const viewportCompositor = new ViewportCompositor();
