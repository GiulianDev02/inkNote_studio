import { updateCadMarker } from '../tools/cad/cad-scale-marker.js';
import { pageCadScale } from '../tools/cad/cad-scale.js';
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

import { strokePointCount } from '../../shared/persistence/stroke-points.js';
import { activeInkTiming } from '../ink-engine/input-diagnostics.js';
import { state, viewport } from '../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT, isPaperDark } from '../render/canvas-helpers.js';
import {
  getDeviceProfile,
  getStartupDevicePerfTier,
  getTierPipelineConfig
} from '../platform/profiles/index.js';
import { drawPaperBackgroundVector } from '../render/paper-background.js';
import { drawTextBoxOnCanvas } from '../render/text-box-render.js';
import { drawCadDimensionsForPage } from '../tools/cad/cad-dimension-renderer.js';
import {
  buildTileRenderContext,
  tileIntersectsOverlaySet,
  renderTilesTransientOntoContext
} from '../render/render.js';
import { redrawActiveLiveOverlays } from '../render/canvas-overlay.js';
import { bboxesOverlap, getTextBoxAABB, mergeDirtyBBox } from '../render/stroke-geometry.js';
import {
  TILE_SIZE,
  computeAdaptiveTileDpr,
  getTilesIntersectingRect
} from '../render/tiles/tile-math.js';
import {
  ensurePageTileMeta,
  getCachedTile,
  clearTileCache,
  invalidatePageTiles,
  setProtectedTilePageKey
} from '../render/tiles/tile-cache.js';
import {
  getCachedPageOverview,
  shouldRenderPageOverviewInWorker,
  blitCachedPageOverviewOntoContext,
  invalidatePageOverview,
  clearPageOverviewCache
} from '../render/tiles/page-overview-cache.js';
import {
  blitCachedTileOntoContext,
  buildStrokeRenderOptsFromContext
} from '../render/tiles/tile-renderer.js';
import { renderFullStroke } from '../render/stroke-renderer.js';
import {
  deferBackgroundGraphics,
  updateWorkerTileView,
  isTileWorkerAvailable,
  getPrewarmCancelGen,
  schedulePageTilesInWorker,
  schedulePageOverviewInWorker,
  pruneRenderWorkerJobs,
  cancelBackgroundPagePrewarm,
  hasPendingTileJobsForPage
} from '../render/render-worker-client.js';
import { isPageDirty } from '../../shared/persistence/session.js';
import { packEditorStrokes as packStrokes } from '../../shared/persistence/serialization.js';
import { collectProtectedEditorPages, pruneOffscreenPagesMemory } from './page-memory.js';
import { createStrokeWindowScheduler } from './stroke-window.js';
import { snapshotVisiblePageGeometry } from './page-layout-geometry.js';
import {
  computeViewportBackingDpr,
  computeVisiblePageSubRect,
  shouldScheduleCompositorWorkerJob,
  hasUncoveredTileKeys,
  shouldRenderMissingTileTransiently,
  shouldTriggerBatchRedraw,
  shouldRetainSyncTransientPage,
  isOverviewZoomMode,
  isCompositorFrameReusable,
  computeCompositorDirtyPixelBox,
  shouldDrawPendingTileFillInPass
} from './viewport-compositor-helpers.js';

class ViewportCompositor {
  constructor() {
    this._strokeWindow = createStrokeWindowScheduler({
      busy: () => Boolean(state.isDrawing || state.currentStroke || state.pendingShape ||
        state.selectedStrokes?.length || state.scribbleMode || state.lassoPath?.length),
      moving: () => this._isViewportMoving() || viewport.isPanning,
      current: page => page && state.pages[page.index] === page
    });
    this._raf = null;
    this._transitionRaf = null;
    this._transitionEndAt = 0;
    this._jobGen = 1;
    this._settingsRefreshGen = null;
    this._scheduledJobs = new WeakMap();
    this._scheduledJobKeys = new WeakMap();
    this._scheduledPrefetchJobs = new WeakMap();
    this._scheduledOverviewJobs = new WeakMap();
    this._pendingOverlayStrokes = new WeakMap();
    this._pendingSyncTransientPages = new Set();
    this._pendingDeferredWorkerPages = new Set();
    this._needsProgressiveBatchRedraw = false;
    this._pendingSyncUncached = false;
    this._pendingSkipWorkerSchedule = false;
    this._pendingAllowDuringDrawing = false;
    this._workerPaintTimer = null;
    this._workerDebounceTimer = null;
    this._pruneTimer = null;
    this._lastPruneAt = 0;
    this._pruneVisibleIndices = null;
    this._lastComposedFrame = null;
    this._pendingDirtyPage = null;
    this._pendingDirtyRect = null;
    this._pendingDirtyForceFull = false;
  }

  addPendingOverlayStroke(pageData, stroke) {
    if (!pageData || !stroke) return false;
    let list = this._pendingOverlayStrokes.get(pageData);
    if (!Array.isArray(list)) {
      list = [];
      this._pendingOverlayStrokes.set(pageData, list);
    }
    if (!list.includes(stroke)) {
      list.push(stroke);
    }
    return true;
  }

  removePendingOverlayStroke(pageData, stroke) {
    if (!pageData || !stroke) return false;
    const list = this._pendingOverlayStrokes.get(pageData);
    if (!Array.isArray(list) || list.length === 0) return false;
    const idx = list.indexOf(stroke);
    if (idx < 0) return false;
    list.splice(idx, 1);
    if (list.length === 0) {
      this._pendingOverlayStrokes.delete(pageData);
    }
    return true;
  }

  _clearPendingTileFillStrokes(pageData) {
    if (!pageData) return false;
    const list = this._pendingOverlayStrokes.get(pageData);
    if (!Array.isArray(list) || list.length === 0) return false;
    let removed = false;
    for (let i = list.length - 1; i >= 0; i--) {
      const ps = list[i];
      if (ps && ps._pendingTileFill && !ps._postSmoothPending && !ps._awaitingCommit) {
        ps._pendingTileFill = false;
        list.splice(i, 1);
        removed = true;
      }
    }
    if (list.length === 0) {
      this._pendingOverlayStrokes.delete(pageData);
    }
    return removed;
  }

  getPendingOverlayStrokes(pageData) {
    if (!pageData) return null;
    const list = this._pendingOverlayStrokes.get(pageData);
    return Array.isArray(list) && list.length > 0 ? list : null;
  }

  _getValidPendingOverlayStrokes(pageData, pageStrokes) {
    const list = this._pendingOverlayStrokes.get(pageData);
    if (!Array.isArray(list) || list.length === 0) return [];
    if (!Array.isArray(pageStrokes) || pageStrokes.length === 0) {
      this._pendingOverlayStrokes.delete(pageData);
      return [];
    }
    let dirty = false;
    for (let i = list.length - 1; i >= 0; i--) {
      if (!pageStrokes.includes(list[i])) {
        list.splice(i, 1);
        dirty = true;
      }
    }
    if (dirty && list.length === 0) {
      this._pendingOverlayStrokes.delete(pageData);
      return [];
    }
    return list;
  }

  _clearPendingTimers() {
    if (this._workerPaintTimer !== null) {
      clearTimeout(this._workerPaintTimer);
      this._workerPaintTimer = null;
    }
    if (this._raf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._raf);
      this._raf = null;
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
      this.renderVisiblePages({ reason: 'transition' });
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
    this._strokeWindow.reset();
    this._clearPendingTimers();
    this.stopTransitionSync();
    cancelBackgroundPagePrewarm();
    clearPageOverviewCache();
    setProtectedTilePageKey(null);
    this._jobGen++;
    this._settingsRefreshGen = null;
    this._scheduledJobs = new WeakMap();
    this._scheduledJobKeys = new WeakMap();
    this._scheduledPrefetchJobs = new WeakMap();
    this._scheduledOverviewJobs = new WeakMap();
    this._pendingOverlayStrokes = new WeakMap();
    this._pendingSyncTransientPages.clear();
    this._pendingDeferredWorkerPages.clear();
    this._needsProgressiveBatchRedraw = false;
    this._pendingSyncUncached = false;
    this._pendingSkipWorkerSchedule = false;
    this._pendingAllowDuringDrawing = false;
    this._lastPruneAt = 0;
    this._pruneVisibleIndices = null;
    this._lastComposedFrame = null;
    this._pendingDirtyPage = null;
    this._pendingDirtyRect = null;
    this._pendingDirtyForceFull = false;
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
    this._settingsRefreshGen = null;
    this._scheduledJobs = new WeakMap();
    this._scheduledJobKeys = new WeakMap();
    this._scheduledPrefetchJobs = new WeakMap();
    this._scheduledOverviewJobs = new WeakMap();
  }

  forgetPage(pageData) {
    if (!pageData) return;
    this._strokeWindow.forget(pageData);
    this._scheduledJobs.delete(pageData);
    this._scheduledJobKeys.delete(pageData);
    this._scheduledPrefetchJobs.delete(pageData);
    this._scheduledOverviewJobs.delete(pageData);
    this._pendingOverlayStrokes.delete(pageData);
    this._pendingSyncTransientPages.delete(pageData);
    this._pendingDeferredWorkerPages.delete(pageData);
    if (this._pendingDirtyPage === pageData) {
      this._pendingDirtyPage = null;
      this._pendingDirtyRect = null;
      this._pendingDirtyForceFull = true;
    }
  }

  _isViewportMoving() {
    return Boolean(
      viewport?.isPinching ||
      (viewport?.isPanning && !viewport?.isGestureSettling) ||
      viewport?.isMomentum ||
      viewport?.isWheelScrolling
    );
  }

  _resolveCompositorPipeline() {
    const family = state.platform?.family || 'desktop';
    const isIOS = family === 'ios';
    const isAndroid = family === 'android';
    const isPhone = state.platform?.viewportClass === 'phone';
    const deviceDpr = state.platform?.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
    const perfTier = getStartupDevicePerfTier();
    const tierCfg = getTierPipelineConfig({
      perfTier,
      deviceDpr,
      isIOS,
      isAndroid,
      isPhone
    });
    const profileMaxRenderDpr = getDeviceProfile(family)?.rendering?.maxRenderDpr;
    const maxTileDpr = profileMaxRenderDpr != null
      ? Math.min(profileMaxRenderDpr, tierCfg.maxTileDpr)
      : tierCfg.maxTileDpr;
    return {
      isIOS,
      isAndroid,
      isPhone,
      deviceDpr,
      perfTier,
      tierCfg,
      maxTileDpr
    };
  }

  renderNow(opts = {}) {
    if (this._raf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._raf);
      this._raf = null;
    }
    this._pendingSyncUncached = false;
    this._pendingSkipWorkerSchedule = false;
    this._pendingAllowDuringDrawing = false;
    this._pendingDirtyPage = null;
    this._pendingDirtyRect = null;
    this._pendingDirtyForceFull = false;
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
    // A worker can finish while idle, then lose the race to pointerdown
    // before rAF. Never postpone an explicit viewport or edit request.
    this._workerOnly = this._raf === null ? !!opts.workerOnly : this._workerOnly && !!opts.workerOnly;
    if (opts.syncUncached) {
      this._pendingSyncUncached = true;
    }
    if (opts.allowDuringDrawing) {
      this._pendingAllowDuringDrawing = true;
    }
    if (opts.skipWorkerSchedule && this._raf === null) {
      this._pendingSkipWorkerSchedule = true;
    } else if (!opts.skipWorkerSchedule) {
      this._pendingSkipWorkerSchedule = false;
    }
    const dirtyPage = opts.dirtyPage || (opts.dirtyRect ? opts.pageData : null);
    if (dirtyPage && opts.dirtyRect && !this._pendingDirtyForceFull) {
      if (!this._pendingDirtyPage) {
        this._pendingDirtyPage = dirtyPage;
        this._pendingDirtyRect = { ...opts.dirtyRect };
      } else if (this._pendingDirtyPage === dirtyPage) {
        this._pendingDirtyRect = mergeDirtyBBox(
          this._pendingDirtyRect,
          opts.dirtyRect.minX,
          opts.dirtyRect.maxX,
          opts.dirtyRect.minY,
          opts.dirtyRect.maxY
        );
      } else {
        this._pendingDirtyForceFull = true;
        this._pendingDirtyPage = null;
        this._pendingDirtyRect = null;
      }
    } else {
      this._pendingDirtyForceFull = true;
      this._pendingDirtyPage = null;
      this._pendingDirtyRect = null;
    }
    if (this._raf !== null) return true;
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      const syncUncached = this._pendingSyncUncached;
      const skipWorkerSchedule = this._pendingSkipWorkerSchedule;
      const allowDuringDrawing = this._pendingAllowDuringDrawing;
      const nextDirtyPage = this._pendingDirtyForceFull ? null : this._pendingDirtyPage;
      const nextDirtyRect = this._pendingDirtyForceFull ? null : this._pendingDirtyRect;
      this._pendingSyncUncached = false;
      this._pendingSkipWorkerSchedule = false;
      this._pendingAllowDuringDrawing = false;
      this._pendingDirtyPage = null;
      this._pendingDirtyRect = null;
      this._pendingDirtyForceFull = false;
      if (this._workerOnly && this._settingsRefreshGen !== null) return;
      if (this._workerOnly && (state.isDrawing || state.currentStroke || deferBackgroundGraphics())) {
        this._scheduleWorkerPaint();
        return;
      }
      this.renderVisiblePages({
        reason: this._workerOnly ? 'worker' : 'scheduled',
        syncUncached,
        skipWorkerSchedule,
        allowDuringDrawing,
        dirtyPage: nextDirtyPage,
        dirtyRect: nextDirtyRect
      });
    });
    return true;
  }

  scheduleBatchRender() {
    this.scheduleRender();
  }

  // A worker already in flight can finish after the next pointerdown.
  // Coalesce only background repaints. Direct ink/eraser feedback stays synchronous.
  _scheduleWorkerPaint() {
    if (this._settingsRefreshGen !== null || this._workerPaintTimer !== null) return;
    if (!state.isDrawing && !state.currentStroke && !deferBackgroundGraphics()) {
      this.scheduleRender({ workerOnly: true });
      return;
    }
    this._workerPaintTimer = setTimeout(() => {
      this._workerPaintTimer = null;
      this._scheduleWorkerPaint();
    }, 220);
  }

  _schedulePrefetchRingForPage({
    page,
    vis,
    tileTargetDpr,
    inkDark
  }) {
    if (!page || !vis || !isTileWorkerAvailable() || state.isDrawing || this._isViewportMoving()) {
      return false;
    }
    const meta = ensurePageTileMeta(page);
    const pageRev = meta ? meta.pageRev : 0;
    const jobGen = `${this._jobGen}:${getPrewarmCancelGen()}`;
    const shouldSchedule = shouldScheduleCompositorWorkerJob(this._scheduledPrefetchJobs, page, {
      pageRev,
      inkDark,
      tileTargetDpr,
      jobGen,
      isMoving: false
    });
    if (!shouldSchedule) return false;

    schedulePageTilesInWorker(page, {
      targetDpr: tileTargetDpr,
      visibleRect: vis,
      includePrefetchRing: true,
      inkDark,
      delayMs: 60,
      priority: 'low',
      onComplete: (_donePage, applied = 0) => {
        if (applied > 0 && this._needsProgressiveBatchRedraw) {
          this._scheduleWorkerPaint();
        }
      }
    });
    return true;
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
    const jobGen = `${this._jobGen}:${getPrewarmCancelGen()}`;
    const metaChanged = shouldScheduleCompositorWorkerJob(this._scheduledJobs, page, {
      pageRev,
      inkDark,
      tileTargetDpr,
      jobGen,
      isMoving
    });
    const prevKeys = metaChanged ? null : this._scheduledJobKeys.get(page);
    const hasNewUncovered = hasUncoveredTileKeys(prevKeys, missingWorkerKeys);
    const hasPending = hasPendingTileJobsForPage(page);
    if (!metaChanged && !hasNewUncovered && hasPending) {
      return false;
    }
    const mergedKeys = prevKeys ? new Set(prevKeys) : new Set();
    for (let i = 0; i < missingWorkerKeys.length; i++) {
      mergedKeys.add(missingWorkerKeys[i]);
    }
    this._scheduledJobKeys.set(page, mergedKeys);

    const delayMs = viewport?.isPinching ? 75 : (isMoving ? 16 : 0);
    schedulePageTilesInWorker(page, {
      targetDpr: tileTargetDpr,
      visibleRect: vis,
      includePrefetchRing: false,
      inkDark,
      delayMs,
      priority: pageIndex === state.activePageIndex ? 'high' : 'normal',
      onTileBatch: () => {
        if (this._needsProgressiveBatchRedraw) {
          this._scheduleWorkerPaint();
        }
      },
      onComplete: (_donePage, applied = 0, deferred = false) => {
        // New strokes may have invalidated these tiles while the callback waited.
        const clearedTileFill = !deferred && this._clearPendingTileFillStrokes(page);
        if (deferred || applied > 0 || clearedTileFill || this._needsProgressiveBatchRedraw || this._pendingSyncTransientPages.has(page)) {
          this._scheduleWorkerPaint();
        }
        if (!deferred && !this._isViewportMoving() && !state.isDrawing) {
          this._schedulePrefetchRingForPage({
            page,
            vis,
            tileTargetDpr,
            inkDark
          });
        }
      }
    });
    return true;
  }

  _scheduleOverviewForVisiblePage({
    page,
    pageIndex,
    inkDark,
    priority = null,
    delayMs = 0
  }) {
    if (!page || !isTileWorkerAvailable() || state.isDrawing) return false;
    if (!shouldRenderPageOverviewInWorker(page, inkDark)) return false;

    const meta = ensurePageTileMeta(page);
    const pageRev = meta ? meta.pageRev : 0;
    const overviewVersion = meta ? (meta.overviewVersion || 1) : 1;
    const prev = this._scheduledOverviewJobs.get(page);
    if (
      prev &&
      prev.pageRev === pageRev &&
      prev.overviewVersion === overviewVersion &&
      prev.inkDark === !!inkDark &&
      prev.jobGen === this._jobGen &&
      prev.cancelGen === getPrewarmCancelGen()
    ) {
      return false;
    }
    this._scheduledOverviewJobs.set(page, {
      pageRev,
      overviewVersion,
      inkDark: !!inkDark,
      jobGen: this._jobGen,
      cancelGen: getPrewarmCancelGen()
    });

    const effPriority = priority || (pageIndex === state.activePageIndex ? 'high' : 'normal');
    schedulePageOverviewInWorker(page, {
      inkDark,
      delayMs,
      priority: effPriority,
      onComplete: (_donePage, applied = 0, deferred = false) => {
        // New strokes may have invalidated these tiles while the callback waited.
        const clearedTileFill = !deferred && this._clearPendingTileFillStrokes(page);
        if (deferred || applied > 0 || clearedTileFill) {
          this._scheduleWorkerPaint();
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
      this._scheduledJobKeys.delete(pendingPages[i]);
      this._scheduledPrefetchJobs.delete(pendingPages[i]);
      this._scheduledOverviewJobs.delete(pendingPages[i]);
    }

    if (typeof document === 'undefined' || !isTileWorkerAvailable() || state.isDrawing) return false;
    const vpEl = document.getElementById('viewport');
    if (!vpEl) return false;

    const { vpRect, visibleIndices, rectByIndex } = snapshotVisiblePageGeometry(vpEl);
    if (!vpRect || visibleIndices.length === 0) return false;

    const pages = Array.isArray(state.pages) ? state.pages : [];
    if (pages.length === 0) return false;

    const { deviceDpr, perfTier, tierCfg, maxTileDpr } = this._resolveCompositorPipeline();
    const isMoving = this._isViewportMoving();
    const scale = viewport?.scale || 1;
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    const tileTargetDpr = computeAdaptiveTileDpr({
      scale,
      deviceDpr,
      perfTier,
      maxRenderDpr: maxTileDpr,
      maxZoomDpr: tierCfg.maxTileDpr
    });
    const isOverviewZoom = isOverviewZoomMode({ scale, tileTargetDpr });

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
      if (isOverviewZoom) {
        if (this._scheduleOverviewForVisiblePage({
          page,
          pageIndex: idx,
          inkDark,
          priority: idx === state.activePageIndex ? 'high' : 'normal',
          delayMs: isMoving ? 60 : 0
        })) {
          scheduledAny = true;
        }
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
        this._scheduledJobKeys.delete(page);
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
      } else if (!isMoving && strokes.length > 24 && shouldRenderPageOverviewInWorker(page, inkDark)) {
        this._scheduleOverviewForVisiblePage({
          page,
          pageIndex: idx,
          inkDark,
          priority: 'low',
          delayMs: 1500
        });
      }
    }
    return scheduledAny;
  }

  scheduleDeferredWorkerRefresh(pageData = null, delayMs = 750) {
    if (!isTileWorkerAvailable()) return;
    if (pageData) {
      this._pendingDeferredWorkerPages.add(pageData);
    }
    const safeDelay = Math.max(16, delayMs);
    this._deferredWorkerDelayMs = safeDelay;
    if (this._workerDebounceTimer !== null) {
      clearTimeout(this._workerDebounceTimer);
      this._workerDebounceTimer = null;
    }
    this._workerDebounceTimer = setTimeout(() => {
      this._workerDebounceTimer = null;
      if (state.isDrawing || state.currentStroke || this._isViewportMoving() || deferBackgroundGraphics()) {
        if (this._pendingDeferredWorkerPages.size > 0) {
          this.scheduleDeferredWorkerRefresh(null, Math.max(450, this._deferredWorkerDelayMs || 750));
        }
        return;
      }
      const diag = activeInkTiming()?.timeline;
      const start = diag ? performance.now() : 0;
      this._flushDeferredWorkerRefresh();
      diag?.work('scheduleTiles', start);
    }, safeDelay);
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
      allowDuringDrawing = false,
      invalidateOverview = true,
      scheduleWorkerRefetch = true,
      delayWorkerMs = 0,
      immediate = true,
      preserveWorkerEpoch = false
    } = {}
  ) {
    if (pageData) {
      invalidatePageTiles(pageData, dirtyRect, { preserveWorkerEpoch });
      if (invalidateOverview) {
        invalidatePageOverview(pageData);
      }
      this._scheduledJobs.delete(pageData);
      this._scheduledJobKeys.delete(pageData);
      this._scheduledPrefetchJobs.delete(pageData);
      this._scheduledOverviewJobs.delete(pageData);
      if (allowSyncTransient) {
        this._pendingSyncTransientPages.add(pageData);
      }
    }

    const deferWorker = !scheduleWorkerRefetch || delayWorkerMs > 0;
    const dirtyArgs = (pageData && dirtyRect) ? { dirtyPage: pageData, dirtyRect } : {};
    if (immediate) {
      this.renderNow({ reason: 'invalidation', skipWorkerSchedule: deferWorker, allowDuringDrawing, ...dirtyArgs });
    } else {
      this.scheduleRender({ skipWorkerSchedule: deferWorker, allowDuringDrawing, ...dirtyArgs });
    }

    if (scheduleWorkerRefetch && delayWorkerMs > 0 && pageData && isTileWorkerAvailable() && Array.isArray(pageData.strokes) && pageData.strokes.length > 0) {
      this.scheduleDeferredWorkerRefresh(pageData, delayWorkerMs);
    }
  }

  // Keep the last complete frame while new tiles are prepared. The first
  // paint lets the settings dialog close before any synchronous fallback.
  scheduleSettingsRefresh() {
    this.invalidateWorkerJobs();
    cancelBackgroundPagePrewarm();
    const generation = this._jobGen;
    this._settingsRefreshGen = generation;
    const run = async (prepared = false) => {
      if (this._settingsRefreshGen !== generation) return;
      if (!state.pages.length) {
        this._settingsRefreshGen = null;
        return;
      }
      if (state.isDrawing || state.currentStroke || this._isViewportMoving() || deferBackgroundGraphics()) {
        setTimeout(() => run(prepared), 120);
        return;
      }
      if (!prepared) {
        try {
          await this._prepareVisiblePages(1600);
        } catch {
          // A failed worker still needs a complete local redraw.
        }
        // Recheck generation and pen activity after the asynchronous job.
        return run(true);
      }
      this._settingsRefreshGen = null;
      this.renderNow({ syncUncached: true, reason: 'settings' });
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(() => run()));
    } else {
      setTimeout(() => run(), 0);
    }
  }

  /**
   * Pre-rasterizza le tile visibili all'apertura del quaderno (con attesa limitata sul Worker)
   * e compone subito il primo frame completo prima di chiudere il dialog di caricamento.
   */
  async ensureVisiblePagesPrepared({ timeoutMs = 1600 } = {}) {
    if (typeof document === 'undefined') return false;
    if (!state.pages?.length) return true;
    if (!document.getElementById('viewport')) return false;
    const ready = await this._prepareVisiblePages(timeoutMs);
    this.renderNow({ syncUncached: ready, reason: 'open' });
    return true;
  }

  async _prepareVisiblePages(timeoutMs) {
    const pages = state.pages;
    const vpEl = document.getElementById('viewport');
    if (!vpEl) return false;

    const { vpRect, visibleIndices, rectByIndex } = snapshotVisiblePageGeometry(vpEl);
    if (!vpRect || visibleIndices.length === 0) {
      return true;
    }

    const workerOk = isTileWorkerAvailable();
    if (!workerOk) {
      return true;
    }

    const {
      deviceDpr,
      perfTier,
      tierCfg,
      maxTileDpr
    } = this._resolveCompositorPipeline();
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    const scale = viewport?.scale || 1;
    const tileTargetDpr = computeAdaptiveTileDpr({
      scale,
      deviceDpr,
      perfTier,
      maxRenderDpr: maxTileDpr,
      maxZoomDpr: tierCfg.maxTileDpr
    });
    const isOverviewZoom = isOverviewZoomMode({ scale, tileTargetDpr });

    const jobPromises = [];
    for (let k = 0; k < visibleIndices.length; k++) {
      const idx = visibleIndices[k];
      const page = pages[idx];
      if (!page || !Array.isArray(page.strokes) || page.strokes.length === 0) continue;
      if (isOverviewZoom) {
        jobPromises.push(new Promise((resolve) => {
          schedulePageOverviewInWorker(page, {
            inkDark,
            priority: idx === state.activePageIndex ? 'high' : 'normal',
            delayMs: 0,
            onComplete: () => resolve(true)
          });
        }));
        continue;
      }
      const pRect = rectByIndex.get(idx) || page.wrapper?.getBoundingClientRect?.();
      const vis = computeVisiblePageSubRect(pRect, vpRect, PAGE_WIDTH, PAGE_HEIGHT);
      if (!vis) continue;

      jobPromises.push(new Promise((resolve) => {
        schedulePageTilesInWorker(page, {
          targetDpr: tileTargetDpr,
          visibleRect: vis,
          includePrefetchRing: false,
          inkDark,
          priority: idx === state.activePageIndex ? 'high' : 'normal',
          delayMs: 0,
          onComplete: () => resolve(true)
        });
      }));
    }

    if (!jobPromises.length) return true;
    let timer;
    try {
      return await Promise.race([
        Promise.all(jobPromises).then(() => true),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), Math.max(200, timeoutMs)); })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  renderVisiblePages(opts = {}) {
    const timeline = activeInkTiming()?.timeline;
    if (!timeline) return this._compose(opts);
    const start = performance.now();
    const previous = timeline.composition;
    const trace = timeline.eraseRedraw || {
      pass: 'none', redrawPixels: 0, pendingDraws: 0, transientInkDraws: 0,
      inkMs: 0, pencilDraws: 0, pencilRedrawMs: 0, highlighterMs: 0
    };
    trace.transientTiles = 0;
    timeline.composition = trace;
    const reason = timeline.eraseRedraw ? (timeline.eraser ? 'eraser' : 'scribble')
      : opts.reason || (opts.syncUncached ? 'uncached' : opts.dirtyRect ? 'localEdit'
        : opts.pageData ? 'page' : 'viewport');
    try {
      return this._compose(opts);
    } finally {
      timeline.composition = previous;
      const duration = performance.now() - start;
      timeline.event('composite', start, {
        reason, strokeId: opts.strokeId, settingsId: timeline.current?.id,
        durationMs: Math.round(duration * 1000) / 1000, drawing: !!state.isDrawing,
        pass: trace.pass, fallback: trace.fallback, redrawPixels: trace.redrawPixels,
        syncUncached: !!opts.syncUncached, transientTiles: trace.transientTiles,
        transientInkDraws: trace.transientInkDraws, pendingDraws: trace.pendingDraws || 0,
        pencilDraws: trace.pencilDraws, pencilMs: Math.round(trace.pencilRedrawMs * 1000) / 1000
      });
    }
  }

  _compose({
    syncUncached = false,
    skipWorkerSchedule = false,
    allowDuringDrawing = false,
    dirtyPage = null,
    pageData = null,
    dirtyRect = null
  } = {}) {
    if (typeof document === 'undefined') return false;
    const vpEl = document.getElementById('viewport');
    const canvas = document.getElementById('viewportCompositorCanvas');
    if (!vpEl || !canvas) return false;
    if (canvas !== this._observedCanvas) {
      this._observedCanvas = canvas;
      const invalidate = () => {
        this._lastComposedFrame = null;
        this.invalidateWorkerJobs();
        cancelBackgroundPagePrewarm();
      };
      canvas.addEventListener?.('contextlost', () => {
        if (canvas !== this._observedCanvas) return;
        activeInkTiming()?.recordSurface('viewportLost');
        invalidate();
      });
      canvas.addEventListener?.('contextrestored', () => {
        if (canvas !== this._observedCanvas) return;
        activeInkTiming()?.recordSurface('viewportRestored');
        invalidate();
        clearTileCache();
        clearPageOverviewCache();
        this.scheduleRender({ allowDuringDrawing: true });
      });
    }

    const { vpRect, visibleIndices, rectByIndex } = snapshotVisiblePageGeometry(vpEl);
    // Keep an already scheduled pass aligned even on a reused frame.
    this._pruneVisibleIndices = visibleIndices;
    if (!vpRect || !(vpRect.width > 0) || !(vpRect.height > 0)) return false;

    const {
      isIOS,
      isAndroid,
      deviceDpr,
      perfTier,
      tierCfg,
      maxTileDpr
    } = this._resolveCompositorPipeline();
    const isMoving = this._isViewportMoving();
    const movingMaxDpr = (isIOS || isAndroid)
      ? (perfTier === 'low' ? 1.25 : 1.5)
      : 1.25;
    const backingDpr = computeViewportBackingDpr({
      deviceDpr,
      perfTier,
      isIOS,
      isAndroid,
      vpWidth: vpRect.width,
      vpHeight: vpRect.height,
      maxPixels: tierCfg.viewportMaxPixels,
      maxDprOverride: isMoving ? movingMaxDpr : null
    });

    const pxW = Math.max(1, Math.round(vpRect.width * backingDpr));
    const pxH = Math.max(1, Math.round(vpRect.height * backingDpr));
    const sizeChanged = canvas.width !== pxW || canvas.height !== pxH;
    if (canvas.width !== pxW) canvas.width = pxW;
    if (canvas.height !== pxH) canvas.height = pxH;

    const ctx = canvas.getContext?.('2d');
    if (!ctx || ctx.isContextLost?.()) {
      this._lastComposedFrame = null;
      return false;
    }

    const pages = Array.isArray(state.pages) ? state.pages : [];
    if (pages.length === 0 || visibleIndices.length === 0) {
      this._lastComposedFrame = null;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, pxW, pxH);
      ctx.restore();
      redrawActiveLiveOverlays();
      return true;
    }

    const activePage = pages[state.activePageIndex] || null;
    setProtectedTilePageKey(activePage);

    const visiblePageSet = new Set();
    const visEntries = [];
    const visKeyParts = [];
    for (let k = 0; k < visibleIndices.length; k++) {
      const idx = visibleIndices[k];
      const page = pages[idx];
      if (!page || !page.wrapper) continue;
      visiblePageSet.add(page);
      const pRect = rectByIndex.get(idx) || page.wrapper.getBoundingClientRect();
      const vis = computeVisiblePageSubRect(pRect, vpRect, PAGE_WIDTH, PAGE_HEIGHT);
      if (!vis) continue;
      updateWorkerTileView(page, vis);
      visEntries.push({ idx, page, vis });
      visKeyParts.push(`${idx}:${page.pageId || ''}:${vis.ox.toFixed(2)},${vis.oy.toFixed(2)},${vis.sx.toFixed(4)},${vis.sy.toFixed(4)}`);
    }

    if (visEntries.length === 0) {
      this._lastComposedFrame = null;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, pxW, pxH);
      ctx.restore();
      redrawActiveLiveOverlays();
      return true;
    }

    if (isMoving && visiblePageSet.size > 0) {
      pruneRenderWorkerJobs((job) => (
        !job.page ||
        visiblePageSet.has(job.page) ||
        job.page === activePage
      ));
    }

    const workerOk = isTileWorkerAvailable();
    const scale = viewport?.scale || 1;
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    const tileTargetDpr = computeAdaptiveTileDpr({
      scale,
      deviceDpr,
      perfTier,
      maxRenderDpr: maxTileDpr,
      maxZoomDpr: tierCfg.maxTileDpr
    });
    const isOverviewZoom = isOverviewZoomMode({ scale, tileTargetDpr });

    const selectedList = (state.selectedStrokes && state.selectedStrokes.length > 0)
      ? state.selectedStrokes
      : null;
    const selectedSet = selectedList ? new Set(selectedList) : null;
    const selectedTextSet = (Array.isArray(state.selectedTextBoxes) && state.selectedTextBoxes.length > 0)
      ? new Set(state.selectedTextBoxes)
      : null;

    visKeyParts.push(`te:${state.editingTextBoxId || ''}|td:${state._draggingTextBoxId || ''}`);
    const nextFrame = {
      pxW,
      pxH,
      backingDpr,
      inkDark,
      bgPatternKey: `${state.bgPattern || ''}|${state.paperColor || ''}|${state.patternColor || ''}|${state.showMargins !== false}`,
      visibleKey: visKeyParts.join(';'),
      hasActiveOverlay: Boolean(selectedList || selectedTextSet),
      isMoving
    };

    if (this._lastComposedFrame?.visibleKey !== nextFrame.visibleKey ||
        this._lastComposedFrame?.isMoving !== isMoving || sizeChanged) {
      this._strokeWindow.update(visEntries, perfTier);
    } else if (dirtyRect && allowDuringDrawing) {
      // A transient erase pass can wake neighbours after the last pan.
      this._strokeWindow.releaseAfterEdit(visEntries, perfTier);
    }

    const edit = activeInkTiming()?.timeline.composition;
    const resolvedDirtyPage = dirtyPage || (dirtyRect ? pageData : null);
    const partial = resolvedDirtyPage && dirtyRect && !syncUncached && !sizeChanged &&
      isCompositorFrameReusable(this._lastComposedFrame, nextFrame);
    if (edit) {
      edit.fallback = syncUncached ? 'forced' : sizeChanged ? 'resized'
        : !resolvedDirtyPage || !dirtyRect ? 'noDirtyRegion' : !partial ? 'frameChanged' : 'pageOutsideView';
    }
    if (partial) {
      const targetEntry = visEntries.find((e) => e.page === resolvedDirtyPage);
      if (targetEntry) {
        const dirtyBox = computeCompositorDirtyPixelBox({
          dirtyRect,
          vis: targetEntry.vis,
          backingDpr,
          canvasW: pxW,
          canvasH: pxH,
          pageWidth: PAGE_WIDTH,
          pageHeight: PAGE_HEIGHT,
          padPx: 2
        });
        if (!dirtyBox.visible) {
          if (edit) edit.pass = 'outside';
          this._lastComposedFrame = nextFrame;
          redrawActiveLiveOverlays();
          return true;
        }
        if (edit) edit.fallback = 'largeRegion';
        if (dirtyBox.pw * dirtyBox.ph < pxW * pxH * 0.72) {
          if (edit) edit.fallback = 'partialFailed';
          const partialResult = this._renderDirtyPageRectOnCanvas(ctx, {
            entry: targetEntry,
            dirtyBox,
            backingDpr,
            tileTargetDpr,
            isOverviewZoom,
            inkDark,
            workerOk,
            skipWorkerSchedule,
            allowDuringDrawing,
            isMoving,
            selectedList,
            selectedSet,
            selectedTextSet
          });
          if (partialResult) {
            if (edit) {
              edit.pass = 'partial';
              edit.fallback = null;
              edit.redrawPixels = dirtyBox.pw * dirtyBox.ph;
            }
            if (partialResult.hadSkippedBlankTiles || partialResult.hadBlurryFallback) {
              this._needsProgressiveBatchRedraw = true;
            }
            this._lastComposedFrame = nextFrame;
            redrawActiveLiveOverlays();
            return true;
          }
        }
      }
    }

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pxW, pxH);
    ctx.restore();
    if (edit) {
      edit.pass = 'full';
      edit.redrawPixels = pxW * pxH;
    }

    let hadSkippedBlankTiles = false;
    let hadBlurryFallback = false;
    let renderContext = null;

    for (let k = 0; k < visEntries.length; k++) {
      const { idx: i, page, vis } = visEntries[k];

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
      const pendingStrokes = this._getValidPendingOverlayStrokes(page, strokes);
      const excludedSetForTransient = (selectedSet || pendingStrokes.length > 0)
        ? new Set([
            ...(selectedSet || []),
            ...pendingStrokes
          ])
        : null;

      const hasUnbakedPending = pendingStrokes.some(
        (ps) => ps && (ps._postSmoothPending || ps._awaitingCommit)
      );
      let hasHeavyOrPencil = null;
      const isHeavyOrPencilPage = () => {
        if (hasHeavyOrPencil !== null) return hasHeavyOrPencil;
        let pencilCount = 0;
        let totalPts = 0;
        for (let s = 0; s < strokes.length; s++) {
          const st = strokes[s];
          if (!st) continue;
          totalPts += strokePointCount(st);
          if (st.tool === 'pencil') pencilCount++;
          if (pencilCount >= 4 || totalPts > 1500) {
            hasHeavyOrPencil = true;
            return true;
          }
        }
        hasHeavyOrPencil = false;
        return false;
      };

      if (strokes.length > 0) {
        const overviewEntry = getCachedPageOverview(page, inkDark, { allowStale: true });

        if (isOverviewZoom && !selectedList) {
          if (overviewEntry) {
            if (!overviewEntry.isStale) {
              this._clearPendingTileFillStrokes(page);
            }
            blitCachedPageOverviewOntoContext(ctx, overviewEntry, inkDark);
            if (overviewEntry.isStale) {
              hadBlurryFallback = true;
              if (!skipWorkerSchedule && !viewport?.isPinching && workerOk && !state.isDrawing && !hasUnbakedPending) {
                this._scheduleOverviewForVisiblePage({
                  page,
                  pageIndex: i,
                  inkDark,
                  priority: i === state.activePageIndex ? 'high' : 'normal',
                  delayMs: isMoving ? 60 : 0
                });
              }
            }
          } else {
            const tiles = getTilesIntersectingRect(vis, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
            const transientTiles = [];
            for (let t = 0; t < tiles.length; t++) {
              const tile = tiles[t];
              const entry = getCachedTile(page, tile.tx, tile.ty, tileTargetDpr, inkDark, {
                allowFallbackDpr: true,
                allowHigherDpr: true,
                allowCrossLodFallback: true
              });
              if (entry) {
                blitCachedTileOntoContext(ctx, entry, inkDark);
              } else if (
                !workerOk ||
                syncUncached ||
                (allowDuringDrawing && allowSyncPage) ||
                (!state.isDrawing && allowSyncPage) ||
                (!isMoving && !state.isDrawing && !isHeavyOrPencilPage() && strokes.length <= 24)
              ) {
                transientTiles.push(tile);
              } else {
                hadSkippedBlankTiles = true;
              }
            }
            if (transientTiles.length > 0) {
              if (!renderContext) renderContext = buildTileRenderContext();
              renderTilesTransientOntoContext(ctx, page, transientTiles, tileTargetDpr, inkDark, {
                selectedSet: excludedSetForTransient,
                renderContext
              });
            }
            if (!skipWorkerSchedule && !viewport?.isPinching && workerOk && !state.isDrawing && !hasUnbakedPending) {
              this._scheduleOverviewForVisiblePage({
                page,
                pageIndex: i,
                inkDark,
                priority: 'high',
                delayMs: isMoving ? 40 : 0
              });
            }
          }
          if (workerOk) {
            this._pendingSyncTransientPages.delete(page);
          }
        } else {
          const tiles = getTilesIntersectingRect(vis, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
          const transientTiles = [];
          const overviewFallbackTiles = [];
          const missingWorkerKeys = [];
          const pendingFillClipTiles = [];

          for (let t = 0; t < tiles.length; t++) {
            const tile = tiles[t];
            const hasOverlayTouch =
              tileIntersectsOverlaySet(tile, selectedList);

            if (hasOverlayTouch) {
              transientTiles.push(tile);
              pendingFillClipTiles.push(tile);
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
              blitCachedTileOntoContext(ctx, entry, inkDark);
            } else {
              hasUncachedVisibleTiles = true;
              missingWorkerKeys.push(tile.key);
              pendingFillClipTiles.push(tile);
              if (shouldRenderMissingTileTransiently({
                allowSyncPage,
                syncUncached,
                workerAvailable: workerOk,
                isMoving,
                isDrawing: Boolean(state.isDrawing),
                allowDuringDrawing,
                hasHeavyOrPencil: isHeavyOrPencilPage(),
                strokeCount: strokes.length
              })) {
                transientTiles.push(tile);
              } else if (overviewEntry) {
                overviewFallbackTiles.push(tile);
                hadBlurryFallback = true;
              } else {
                hadSkippedBlankTiles = true;
              }
            }
          }

          if (overviewFallbackTiles.length > 0 && overviewEntry) {
            ctx.save();
            ctx.beginPath();
            for (let t = 0; t < overviewFallbackTiles.length; t++) {
              const ft = overviewFallbackTiles[t];
              ctx.rect(ft.x, ft.y, ft.w, ft.h);
            }
            ctx.clip();
            blitCachedPageOverviewOntoContext(ctx, overviewEntry, inkDark);
            ctx.restore();
          }

          if (transientTiles.length > 0) {
            if (!renderContext) renderContext = buildTileRenderContext();
            const useFastTransient = Boolean(isMoving || state.isDrawing || allowDuringDrawing);
            renderTilesTransientOntoContext(ctx, page, transientTiles, tileTargetDpr, inkDark, {
              selectedSet: excludedSetForTransient,
              renderContext,
              renderOpts: useFastTransient ? { fastTransient: true } : undefined
            });
          }

          if (missingWorkerKeys.length === 0) {
            this._clearPendingTileFillStrokes(page);
          }

          if (pendingStrokes.length > 0) {
            page._activePendingFillClipTiles = pendingFillClipTiles;
            page._activePendingFillTotalTiles = tiles.length;
          } else {
            page._activePendingFillClipTiles = null;
            page._activePendingFillTotalTiles = 0;
          }

          const allowWorkerDuringPinch = !viewport?.isPinching || perfTier !== 'low';
          if (!skipWorkerSchedule && allowWorkerDuringPinch && workerOk && !state.isDrawing && !hasUnbakedPending) {
            if (missingWorkerKeys.length > 0) {
              if (isMoving && !viewport?.isPinching && !overviewEntry && strokes.length > 24) {
                this._scheduleOverviewForVisiblePage({
                  page,
                  pageIndex: i,
                  inkDark,
                  priority: 'high',
                  delayMs: 20
                });
              }
              this._scheduleWorkerForVisiblePage({
                page,
                pageIndex: i,
                vis,
                tileTargetDpr,
                inkDark,
                isMoving,
                missingWorkerKeys
              });
            } else if (!isMoving) {
              this._schedulePrefetchRingForPage({
                page,
                vis,
                tileTargetDpr,
                inkDark
              });
              if (strokes.length > 24 && shouldRenderPageOverviewInWorker(page, inkDark)) {
                this._scheduleOverviewForVisiblePage({
                  page,
                  pageIndex: i,
                  inkDark,
                  priority: 'low',
                  delayMs: 1500
                });
              }
            }
          }

          if (workerOk && !shouldRetainSyncTransientPage({
            hasUncachedVisibleTiles,
            isVisible: true,
            isMoving
          })) {
            this._pendingSyncTransientPages.delete(page);
          }
        }
      } else if (workerOk) {
        this._pendingSyncTransientPages.delete(page);
      }

      const activeClipTiles = page._activePendingFillClipTiles || null;
      const activeClipTotal = page._activePendingFillTotalTiles || 0;
      page._activePendingFillClipTiles = null;
      page._activePendingFillTotalTiles = 0;
      if (pendingStrokes.length > 0) {
        if (!renderContext) renderContext = buildTileRenderContext();
        const pendingBaseOpts = buildStrokeRenderOptsFromContext(renderContext, {
          renderDpr: tileTargetDpr,
          skipPostSmooth: true,
          ...(pendingStrokes.length >= 6 ? { fastTransient: true } : {})
        });
        for (let p = 0; p < pendingStrokes.length; p++) {
          const ps = pendingStrokes[p];
          if (!ps || (selectedSet && selectedSet.has(ps))) continue;
          if (!shouldDrawPendingTileFillInPass({
            pendingTileFill: Boolean(ps._pendingTileFill),
            isOverviewZoom,
            clipTilesCount: activeClipTiles ? activeClipTiles.length : 0
          })) {
            continue;
          }
          const shouldClipToUncached = Boolean(
            ps._pendingTileFill &&
            !isOverviewZoom &&
            activeClipTiles &&
            activeClipTiles.length > 0 &&
            activeClipTiles.length < activeClipTotal
          );
          if (shouldClipToUncached) {
            ctx.save();
            ctx.beginPath();
            for (let c = 0; c < activeClipTiles.length; c++) {
              const ct = activeClipTiles[c];
              ctx.rect(ct.x, ct.y, ct.w, ct.h);
            }
            ctx.clip();
          }
          const pendingStart = edit && ps.tool === 'pencil' ? performance.now() : 0;
          renderFullStroke(
            ctx,
            ps,
            inkDark,
            null,
            pendingBaseOpts
          );
          if (edit) {
            edit.pendingDraws = (edit.pendingDraws || 0) + 1;
            if (ps.tool === 'pencil') {
              edit.pencilDraws++;
              edit.pencilRedrawMs += performance.now() - pendingStart;
            }
          }
          if (shouldClipToUncached) {
            ctx.restore();
          }
        }
      }

      if (Array.isArray(page.textBoxes) && page.textBoxes.length > 0) {
        for (let j = 0; j < page.textBoxes.length; j++) {
          const tb = page.textBoxes[j];
          if (!tb) continue;
          if (selectedTextSet && selectedTextSet.has(tb)) continue;
          if (tb.id === state.editingTextBoxId || tb.id === state._draggingTextBoxId) continue;
          const w = Math.max(tb.isSymbol ? 24 : 80, tb.width || 240);
          const hEst = Math.max(48, tb.height || (tb._layoutCache && tb._layoutCache.height) || 400);
          const aabb = getTextBoxAABB({ ...tb, width: w, height: hEst });
          const tbBox = aabb
            ? { minX: aabb.minX - 8, maxX: aabb.maxX + 8, minY: aabb.minY - 8, maxY: aabb.maxY + 12 }
            : { minX: tb.x - 8, maxX: tb.x + w + 8, minY: tb.y - 8, maxY: tb.y + hEst + 12 };
          if (!bboxesOverlap(tbBox, vis, 0)) continue;
          drawTextBoxOnCanvas(ctx, tb, inkDark);
        }
      }

      updateCadMarker(page, state.cadEnabled ? pageCadScale(state, page) : null, viewport.scale, inkDark);
      if (state.cadEnabled && state.cadShowDimensions) {
        drawCadDimensionsForPage(ctx, page, {
          inkDark,
          clipRect: vis,
          denominator: pageCadScale(state, page),
          unit: state.cadUnit,
          selectedSet,
          movingSelection: (state.isDraggingSelection || state.isResizingSelection) ? state.selectedStrokes : null
        });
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
      hasPendingDownsamples: false
    });
    this._lastComposedFrame = nextFrame;

    redrawActiveLiveOverlays();
    const minPagesForPrune = (isIOS || perfTier === 'low') ? 2 : 4;
    if (!isMoving && !state.isDrawing && pages.length > minPagesForPrune) {
      this._scheduleOffscreenMemoryPrune(perfTier, minPagesForPrune);
    }
    return true;
  }

  _renderDirtyPageRectOnCanvas(
    ctx,
    {
      entry,
      dirtyBox,
      backingDpr,
      tileTargetDpr,
      isOverviewZoom,
      inkDark,
      workerOk,
      skipWorkerSchedule,
      allowDuringDrawing = false,
      isMoving,
      selectedList = null,
      selectedSet = null,
      selectedTextSet = null
    }
  ) {
    const { idx: i, page, vis } = entry;
    const subRect = dirtyBox.pageDirtyRect;
    const strokes = Array.isArray(page.strokes) ? page.strokes : [];
    const pendingStrokes = this._getValidPendingOverlayStrokes(page, strokes);
    const excludedSetForTransient = (selectedSet || pendingStrokes.length > 0)
      ? new Set([
          ...(selectedSet || []),
          ...pendingStrokes
        ])
      : null;
    const hasUnbakedPending = pendingStrokes.some(
      (ps) => ps && (ps._postSmoothPending || ps._awaitingCommit)
    );
    const allowSyncPage = !workerOk || this._pendingSyncTransientPages.has(page);

    let hasHeavyOrPencil = null;
    const isHeavyOrPencilPage = () => {
      if (hasHeavyOrPencil !== null) return hasHeavyOrPencil;
      let pencilCount = 0;
      let totalPts = 0;
      for (let s = 0; s < strokes.length; s++) {
        const st = strokes[s];
        if (!st) continue;
        totalPts += strokePointCount(st);
        if (st.tool === 'pencil') pencilCount++;
        if (pencilCount >= 4 || totalPts > 1500) {
          hasHeavyOrPencil = true;
          return true;
        }
      }
      hasHeavyOrPencil = false;
      return false;
    };

    let renderContext = null;
    let hadSkippedBlankTiles = false;
    let hadBlurryFallback = false;

    ctx.save();
    // 1. Clip ai bordi esatti della pagina A4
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

    // 2. Clip sul box intero in pixel fisici e pulizia chirurgica del solo dirtyRect
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    ctx.rect(dirtyBox.px0, dirtyBox.py0, dirtyBox.pw, dirtyBox.ph);
    ctx.clip();
    ctx.clearRect(dirtyBox.px0, dirtyBox.py0, dirtyBox.pw, dirtyBox.ph);

    // 3. Ripristino trasformazione pagina per disegnare il contenuto del dirtyRect
    ctx.setTransform(
      backingDpr * vis.sx,
      0,
      0,
      backingDpr * vis.sy,
      vis.ox * backingDpr,
      vis.oy * backingDpr
    );

    drawPaperBackgroundVector(ctx, state.isDarkMode, subRect, { bleed: 2 });

    if (strokes.length > 0) {
      const overviewEntry = getCachedPageOverview(page, inkDark, { allowStale: true });

      if (isOverviewZoom && !selectedList) {
        if (overviewEntry) {
          if (!overviewEntry.isStale) {
            this._clearPendingTileFillStrokes(page);
          }
          blitCachedPageOverviewOntoContext(ctx, overviewEntry, inkDark);
          if (overviewEntry.isStale) {
            hadBlurryFallback = true;
            if (!skipWorkerSchedule && !viewport?.isPinching && workerOk && !state.isDrawing && !hasUnbakedPending) {
              this._scheduleOverviewForVisiblePage({
                page,
                pageIndex: i,
                inkDark,
                priority: i === state.activePageIndex ? 'high' : 'normal',
                delayMs: 0
              });
            }
          }
        } else {
          const tiles = getTilesIntersectingRect(subRect, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
          const transientTiles = [];
          for (let t = 0; t < tiles.length; t++) {
            const tile = tiles[t];
            const tileEntry = getCachedTile(page, tile.tx, tile.ty, tileTargetDpr, inkDark, {
              allowFallbackDpr: true,
              allowHigherDpr: true,
              allowCrossLodFallback: true
            });
            if (tileEntry) {
              blitCachedTileOntoContext(ctx, tileEntry, inkDark);
            } else if (
              !workerOk ||
              (allowDuringDrawing && allowSyncPage) ||
              (!state.isDrawing && allowSyncPage) ||
              (!isMoving && !state.isDrawing && !isHeavyOrPencilPage() && strokes.length <= 24)
            ) {
              transientTiles.push(tile);
            } else {
              hadSkippedBlankTiles = true;
            }
          }
          if (transientTiles.length > 0) {
            renderContext = buildTileRenderContext();
            renderTilesTransientOntoContext(ctx, page, transientTiles, tileTargetDpr, inkDark, {
              visibleClip: subRect,
              selectedSet: excludedSetForTransient,
              renderContext
            });
          }
          if (!skipWorkerSchedule && !viewport?.isPinching && workerOk && !state.isDrawing && !hasUnbakedPending) {
            this._scheduleOverviewForVisiblePage({
              page,
              pageIndex: i,
              inkDark,
              priority: 'high',
              delayMs: 0
            });
          }
        }
      } else {
        const tiles = getTilesIntersectingRect(subRect, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
        const transientTiles = [];
        const overviewFallbackTiles = [];
        const missingWorkerKeys = [];
        const pendingFillClipTiles = [];

        for (let t = 0; t < tiles.length; t++) {
          const tile = tiles[t];
          const hasOverlayTouch =
            tileIntersectsOverlaySet(tile, selectedList);
          if (hasOverlayTouch) {
            transientTiles.push(tile);
            pendingFillClipTiles.push(tile);
            continue;
          }
          const tileEntry = getCachedTile(page, tile.tx, tile.ty, tileTargetDpr, inkDark, {
            allowFallbackDpr: true,
            allowHigherDpr: true,
            allowCrossLodFallback: true
          });
          if (tileEntry) {
            const isSharp = !tileEntry.isFallbackDpr || tileEntry.dpr >= tileTargetDpr * 0.86;
            if (!isSharp) {
              missingWorkerKeys.push(tile.key);
              hadBlurryFallback = true;
            }
            blitCachedTileOntoContext(ctx, tileEntry, inkDark);
          } else {
            missingWorkerKeys.push(tile.key);
            pendingFillClipTiles.push(tile);
            if (shouldRenderMissingTileTransiently({
              allowSyncPage,
              syncUncached: false,
              workerAvailable: workerOk,
              isMoving,
              isDrawing: Boolean(state.isDrawing),
              allowDuringDrawing,
              hasHeavyOrPencil: isHeavyOrPencilPage(),
              strokeCount: strokes.length
            })) {
              transientTiles.push(tile);
            } else if (overviewEntry) {
              overviewFallbackTiles.push(tile);
              hadBlurryFallback = true;
            } else {
              hadSkippedBlankTiles = true;
            }
          }
        }

        if (overviewFallbackTiles.length > 0 && overviewEntry) {
          ctx.save();
          ctx.beginPath();
          for (let t = 0; t < overviewFallbackTiles.length; t++) {
            const ft = overviewFallbackTiles[t];
            ctx.rect(ft.x, ft.y, ft.w, ft.h);
          }
          ctx.clip();
          blitCachedPageOverviewOntoContext(ctx, overviewEntry, inkDark);
          ctx.restore();
        }

        if (transientTiles.length > 0) {
          if (!renderContext) renderContext = buildTileRenderContext();
          renderTilesTransientOntoContext(ctx, page, transientTiles, tileTargetDpr, inkDark, {
            visibleClip: subRect,
            selectedSet: excludedSetForTransient,
            renderContext
          });
        }

        if (missingWorkerKeys.length === 0 && !pendingStrokes.some((ps) => ps && ps._pendingTileFill && !tileIntersectsOverlaySet(subRect, [ps]))) {
          this._clearPendingTileFillStrokes(page);
        }

        if (pendingStrokes.length > 0) {
          page._activePendingFillClipTiles = pendingFillClipTiles;
          page._activePendingFillTotalTiles = tiles.length;
        } else {
          page._activePendingFillClipTiles = null;
          page._activePendingFillTotalTiles = 0;
        }

        if (!skipWorkerSchedule && !viewport?.isPinching && workerOk && !state.isDrawing && !hasUnbakedPending && missingWorkerKeys.length > 0) {
          this._scheduleWorkerForVisiblePage({
            page,
            pageIndex: i,
            vis,
            tileTargetDpr,
            inkDark,
            isMoving: false,
            missingWorkerKeys
          });
        }
      }
    }

    const dirtyClipTiles = page._activePendingFillClipTiles || null;
    const dirtyClipTotal = page._activePendingFillTotalTiles || 0;
    page._activePendingFillClipTiles = null;
    page._activePendingFillTotalTiles = 0;
    if (pendingStrokes.length > 0) {
      if (!renderContext) renderContext = buildTileRenderContext();
      // Finalized strokes can still be waiting for their first worker tile.
      // They are excluded from the transient pass and painted exactly once here.
      const editStats = activeInkTiming()?.timeline.composition;
      const pendingBaseOpts = buildStrokeRenderOptsFromContext(renderContext, {
        renderDpr: tileTargetDpr,
        skipPostSmooth: true,
        reuseEditGeometry: true,
        pendingDabClip: subRect,
        editStats
      });
      for (let p = 0; p < pendingStrokes.length; p++) {
        const ps = pendingStrokes[p];
        if (!ps || (selectedSet && selectedSet.has(ps)) || !tileIntersectsOverlaySet(subRect, [ps])) continue;
        if (!shouldDrawPendingTileFillInPass({
          pendingTileFill: Boolean(ps._pendingTileFill),
          isOverviewZoom,
          clipTilesCount: dirtyClipTiles ? dirtyClipTiles.length : 0
        })) {
          continue;
        }
        const shouldClipToUncached = Boolean(
          ps._pendingTileFill &&
          !isOverviewZoom &&
          dirtyClipTiles &&
          dirtyClipTiles.length > 0 &&
          dirtyClipTiles.length < dirtyClipTotal
        );
        if (shouldClipToUncached) {
          ctx.save();
          ctx.beginPath();
          for (let c = 0; c < dirtyClipTiles.length; c++) {
            const ct = dirtyClipTiles[c];
            ctx.rect(ct.x, ct.y, ct.w, ct.h);
          }
          ctx.clip();
        }
        const started = editStats ? performance.now() : 0;
        renderFullStroke(ctx, ps, inkDark, null, pendingBaseOpts);
        if (editStats) {
          const elapsed = performance.now() - started;
          editStats.pendingDraws = (editStats.pendingDraws || 0) + 1;
          if (ps.tool === 'highlighter') editStats.highlighterMs += elapsed;
          else {
            editStats.inkMs += elapsed;
            editStats.transientInkDraws++;
            if (ps.tool === 'pencil') {
              editStats.pencilDraws++;
              editStats.pencilRedrawMs += elapsed;
            }
          }
        }
        if (shouldClipToUncached) {
          ctx.restore();
        }
      }
    }

    if (Array.isArray(page.textBoxes) && page.textBoxes.length > 0) {
      for (let j = 0; j < page.textBoxes.length; j++) {
        const tb = page.textBoxes[j];
        if (!tb) continue;
        if (selectedTextSet && selectedTextSet.has(tb)) continue;
        if (tb.id === state.editingTextBoxId || tb.id === state._draggingTextBoxId) continue;
        const w = Math.max(tb.isSymbol ? 24 : 80, tb.width || 240);
        const hEst = Math.max(48, tb.height || (tb._layoutCache && tb._layoutCache.height) || 400);
        const aabb = getTextBoxAABB({ ...tb, width: w, height: hEst });
        const tbBox = aabb
          ? { minX: aabb.minX - 8, maxX: aabb.maxX + 8, minY: aabb.minY - 8, maxY: aabb.maxY + 12 }
          : { minX: tb.x - 8, maxX: tb.x + w + 8, minY: tb.y - 8, maxY: tb.y + hEst + 12 };
        if (!bboxesOverlap(tbBox, subRect, 0)) continue;
        drawTextBoxOnCanvas(ctx, tb, inkDark);
      }
    }

    if (state.cadEnabled && state.cadShowDimensions) {
      drawCadDimensionsForPage(ctx, page, {
        inkDark,
        clipRect: subRect,
        denominator: pageCadScale(state, page),
        unit: state.cadUnit,
        selectedSet,
        movingSelection: (state.isDraggingSelection || state.isResizingSelection) ? state.selectedStrokes : null
      });
    }

    ctx.restore();
    return { hadSkippedBlankTiles, hadBlurryFallback };
  }

  _scheduleOffscreenMemoryPrune(perfTier, minPagesForPrune = 4) {
    if (this._pruneTimer !== null) return;
    let startIndex = 0;
    const runSlice = () => {
      this._pruneTimer = null;
      const pages = state.pages;
      const visibleIndices = this._pruneVisibleIndices;
      if (!visibleIndices?.length || !pages || pages.length <= minPagesForPrune) return;
      if (state.isDrawing || state.currentStroke || this._isViewportMoving() || viewport?.isPanning) {
        this._pruneTimer = setTimeout(runSlice, 200);
        return;
      }
      const deadline = performance.now() + 3;
      const { nextIndex } = pruneOffscreenPagesMemory({
        pages,
        visibleIndices,
        activePageIndex: state.activePageIndex,
        protectedPages: collectProtectedEditorPages(pages, state),
        perfTier,
        packFn: packStrokes,
        startIndex,
        shouldYield: () => performance.now() >= deadline,
        canRecompactPage: (page) => (
          !isPageDirty(page.pageId) &&
          !hasPendingTileJobsForPage(page) &&
          !this._pendingSyncTransientPages.has(page) &&
          !this.getPendingOverlayStrokes(page)
        )
      });
      if (nextIndex !== undefined) {
        startIndex = nextIndex;
        this._pruneTimer = setTimeout(runSlice, 16);
      } else {
        this._lastPruneAt = Date.now();
      }
    };
    const waitMs = Math.max(120, 800 - (Date.now() - this._lastPruneAt));
    this._pruneTimer = setTimeout(runSlice, waitMs);
  }
}

export const viewportCompositor = new ViewportCompositor();
