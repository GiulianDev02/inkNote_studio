/**
 * @module features/editor/page-pool
 *
 * POOL DI SLOT DI RENDERING — virtualizzazione dei canvas.
 *
 * @see features/editor/pages.js — refreshCanvasResolution chiama update
 * @see features/tools/dispatcher.js — forceAssign su pointerdown orfano
 */

import { state, viewport } from '../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT, isPaperDark } from '../render/canvas-helpers.js';
import {
  getDeviceProfile,
  getStartupDevicePerfTier,
  getTierPipelineConfig
} from '../platform/profiles/index.js';
import {
  redrawPageCanvas,
  redrawPageRegion,
  paintHdRegionProgressivePreview,
  blitInstalledTilesOntoPage
} from '../render/render.js';
import { drawPaperBackground } from '../render/paper-background.js';
import {
  isTileWorkerAvailable,
  schedulePageTilesInWorker,
  cancelBackgroundPagePrewarm
} from '../render/render-worker-client.js';
import { quantizeTileDpr } from '../ink-engine/tile-math.js';
import { arePageTilesSharpCached } from '../ink-engine/tile-cache.js';
import { redrawSelectionOverlay, hasLassoSelectionItems } from '../tools/selection/lasso-overlay.js';
import { getDefaultCanvasCursorForTool } from '../tools/pen-cursor-helpers.js';
import {
  computePoolTargetDpr,
  computePoolOverlayDpr,
  computeNeededPoolPages
} from './page-pool-helpers.js';
import {
  DEFAULT_HD_TRIGGER_RATIO,
  computeVisiblePageRect,
  computeHdZoomSpec,
  shouldReuseHdRegion,
  shouldRefreshHdDuringMotion
} from '../render/hd-zoom-helpers.js';
import {
  createHdZoomCanvasElement,
  clearHdZoomRegion,
  releaseHdLiveSurface,
  syncHdZoomSlotGeometry
} from '../render/hd-zoom.js';
import {
  releasePredictionCanvasForPage,
  disposeSharedPredictionCanvas
} from '../render/prediction.js';
import { overviewCompositor } from './overview-compositor.js';
import { snapshotVisiblePageGeometry } from './page-layout-geometry.js';

const DEFAULT_MAX_RENDER_DPR = 4;
const IOS_MAX_CANVAS_PIXELS = 13_500_000;
const POOL_FRAME_BUDGET_MS = 10;
const OVERVIEW_POOL_SHRINK_DELAY_MS = 1500;

function _getTierCfg() {
  const perfTier = getStartupDevicePerfTier();
  const deviceDpr = state.platform?.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
  return getTierPipelineConfig({
    perfTier,
    deviceDpr,
    isIOS: state.platform?.family === 'ios'
  });
}

class PageSlot {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'page-canvas';
    this.hdCanvas = createHdZoomCanvasElement('hd-page-canvas');
    this.overlayCanvas = document.createElement('canvas');
    this.overlayCanvas.className = 'overlay-canvas';
    this.ctx = this.canvas.getContext('2d');
    this.hdCtx = this.hdCanvas.getContext('2d');
    this.overlayCtx = this.overlayCanvas.getContext('2d');
    this.hdRegion = null;
    this.pageIndex = -1;
    this.wrapper = null;
    this.dpr = 0;
    this.overlayDpr = 0;

    this._installContextRecovery(this.canvas, 'main');
    this._installContextRecovery(this.hdCanvas, 'hd');
  }

  _installContextRecovery(canvas, kind) {
    if (!canvas || typeof canvas.addEventListener !== 'function') return;
    canvas.addEventListener('contextlost', (e) => {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (kind === 'main') {
        this.ctx = null;
        this.dpr = 0;
      } else {
        this.hdCtx = null;
        this.hdRegion = null;
      }
    }, { passive: false });

    canvas.addEventListener('contextrestored', () => {
      const page = this.pageIndex >= 0 ? state.pages[this.pageIndex] : null;
      if (kind === 'main') {
        this.ctx = this.canvas.getContext('2d');
        this.dpr = 0;
        if (page) {
          page.ctx = this.ctx;
          page.dpr = 0;
          _resizeSlot(this, page, null, { forceRedraw: true });
        }
      } else {
        this.hdCtx = this.hdCanvas.getContext('2d');
        if (page && this.hdRegion) {
          page._hdCtx = this.hdCtx;
          redrawPageRegion(this.hdCtx, page, this.hdRegion, this.hdRegion.dpr, state.isDarkMode, {
            skipCacheBuild: isTileWorkerAvailable()
          });
        }
      }
    });
  }
}

class PageRendererPool {
  constructor() {
    const initialSize = _getTierCfg().poolSize;
    this.slots = Array.from({ length: initialSize }, () => new PageSlot());
    this._deferredQueue = [];
    this._deferredRaf = null;
    this._deferredForce = false;
    this._overviewShrinkTimer = null;
  }

  _clearOverviewShrinkTimer() {
    if (this._overviewShrinkTimer !== null) {
      clearTimeout(this._overviewShrinkTimer);
      this._overviewShrinkTimer = null;
    }
  }

  _cancelDeferredWork() {
    if (this._deferredRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._deferredRaf);
    }
    this._deferredRaf = null;
    this._deferredQueue.length = 0;
    this._deferredForce = false;
  }

  _scheduleDeferredWork() {
    if (this._deferredRaf !== null || this._deferredQueue.length === 0) return;
    if (typeof requestAnimationFrame !== 'function') return;
    this._deferredRaf = requestAnimationFrame(() => {
      this._deferredRaf = null;
      if (this._deferredQueue.length === 0 || state.pages.length === 0) return;
      const { vpRect, rectByIndex, visibleSet } = _snapshotViewportGeometry();
      const visibleCount = visibleSet.size;
      const force = this._deferredForce;
      const startTs = performance.now();

      while (this._deferredQueue.length > 0) {
        const pageIndex = this._deferredQueue.shift();
        const page = state.pages[pageIndex];
        const slot = this._slotFor(pageIndex);
        if (!page || !slot) continue;

        const visible = visibleSet.has(pageIndex);
        const pageRect = rectByIndex.get(pageIndex) || null;
        const targetDpr = getTargetDpr(page, vpRect, { visible, visibleCount });
        const dprChanged = Math.abs((slot.dpr || 0) - targetDpr) > 0.04;
        if (force || dprChanged || (page._pendingBgPaint && visible)) {
          _resizeSlot(slot, page, vpRect, {
            visible,
            visibleCount,
            pageRect,
            forceRedraw: force
          });
        } else {
          _updateHdZoomForSlot(slot, page, vpRect, {
            visible,
            pageRect,
            dpr: slot.dpr
          });
        }

        if (this._deferredQueue.length > 0 && performance.now() - startTs >= POOL_FRAME_BUDGET_MS) {
          this._scheduleDeferredWork();
          return;
        }
      }
      this._deferredForce = false;
    });
  }

  _clearSlotCanvas(slot) {
    try {
      slot.ctx?.save();
      slot.ctx?.setTransform(1, 0, 0, 1, 0, 0);
      slot.ctx?.clearRect(0, 0, slot.canvas.width, slot.canvas.height);
      slot.ctx?.restore();
    } catch {}
    try {
      slot.overlayCtx?.save();
      slot.overlayCtx?.setTransform(1, 0, 0, 1, 0, 0);
      slot.overlayCtx?.clearRect(0, 0, slot.overlayCanvas.width, slot.overlayCanvas.height);
      slot.overlayCtx?.restore();
    } catch {}
    if (slot.overlayCanvas) {
      slot.overlayCanvas.style.opacity = '';
      slot.overlayCanvas.style.mixBlendMode = '';
    }
  }

  _disposeSlotBuffers(slot) {
    if (!slot) return;
    clearHdZoomRegion(slot, null);
    if (slot.canvas) {
      slot.canvas.width = 0;
      slot.canvas.height = 0;
    }
    if (slot.overlayCanvas) {
      slot.overlayCanvas.width = 0;
      slot.overlayCanvas.height = 0;
    }
  }

  reset() {
    this._cancelDeferredWork();
    this._clearOverviewShrinkTimer();
    cancelBackgroundPagePrewarm();
    overviewCompositor.reset();
    for (const slot of this.slots) {
      this._clearSlotCanvas(slot);
      const page = slot.pageIndex >= 0 ? state.pages[slot.pageIndex] : null;
      clearHdZoomRegion(slot, page);
      releaseHdLiveSurface(page, { dispose: true });
      releasePredictionCanvasForPage(page);
      if (slot.wrapper) {
        try { slot.wrapper.removeChild(slot.canvas); } catch {}
        try { slot.wrapper.removeChild(slot.hdCanvas); } catch {}
        try { slot.wrapper.removeChild(slot.overlayCanvas); } catch {}
      }
      if (page) {
        page.canvas = null;
        page.ctx = null;
        page.overlayCanvas = null;
        page.overlayCtx = null;
        page.dpr = 0;
        page.overlayDpr = 0;
        page._pendingBgPaint = false;
        page._hdMainStale = false;
      }
      this._disposeSlotBuffers(slot);
      slot.ctx = null;
      slot.hdCtx = null;
      slot.overlayCtx = null;
      slot.pageIndex = -1;
      slot.wrapper = null;
      slot.dpr = 0;
      slot.overlayDpr = 0;
    }
    disposeSharedPredictionCanvas();
    const targetMinSlots = _getTierCfg().poolSize;
    while (this.slots.length > targetMinSlots) {
      this._disposeSlotBuffers(this.slots.pop());
    }
  }

  _slotFor(pageIndex) {
    for (const slot of this.slots) if (slot.pageIndex === pageIndex) return slot;
    return null;
  }

  _evictTarget(protectedSet = null) {
    const active = state.activePageIndex;
    let victim = null;
    let maxDist = -1;
    let fallbackVictim = null;
    let fallbackMaxDist = -1;
    for (const slot of this.slots) {
      if (slot.pageIndex < 0) return slot;
      const dist = Math.abs(slot.pageIndex - active);
      if (protectedSet && protectedSet.has(slot.pageIndex)) {
        if (dist > fallbackMaxDist) {
          fallbackMaxDist = dist;
          fallbackVictim = slot;
        }
        continue;
      }
      if (dist > maxDist) {
        maxDist = dist;
        victim = slot;
      }
    }
    return victim || fallbackVictim;
  }

  _releaseSlot(slot) {
    const page = slot.pageIndex >= 0 ? state.pages[slot.pageIndex] : null;
    clearHdZoomRegion(slot, page);
    releaseHdLiveSurface(page, { dispose: true });
    releasePredictionCanvasForPage(page);
    if (page) {
      page.canvas = null;
      page.ctx = null;
      page.overlayCanvas = null;
      page.overlayCtx = null;
      page.dpr = 0;
      page.overlayDpr = 0;
      page._pendingBgPaint = false;
      page._hdMainStale = false;
    }
    if (slot.wrapper) {
      try { slot.wrapper.removeChild(slot.canvas); } catch {}
      try { slot.wrapper.removeChild(slot.hdCanvas); } catch {}
      try { slot.wrapper.removeChild(slot.overlayCanvas); } catch {}
    }
    this._clearSlotCanvas(slot);
    slot.pageIndex = -1;
    slot.wrapper = null;
    slot.dpr = 0;
    slot.overlayDpr = 0;
  }

  _assignSlot(slot, pageIndex, opts = {}) {
    const page = state.pages[pageIndex];
    if (!page) return false;
    this._releaseSlot(slot);
    slot.pageIndex = pageIndex;
    slot.wrapper = page.wrapper;
    page.wrapper.appendChild(slot.canvas);
    page.wrapper.appendChild(slot.hdCanvas);
    page.wrapper.appendChild(slot.overlayCanvas);

    page.canvas = slot.canvas;
    page.ctx = slot.ctx;
    page.overlayCanvas = slot.overlayCanvas;
    page.overlayCtx = slot.overlayCtx;
    page.dpr = 0;
    page.overlayDpr = 0;
    page._hdMainStale = false;
    slot.canvas.style.cursor = getDefaultCanvasCursorForTool(state.activeTool, {
      penEraserActive: !!state._penEraserActive,
      showPenCursor: state.settings?.showPenCursor !== false
    });

    _resizeSlot(slot, page, opts.vpRect || null, opts);
    return true;
  }

  /**
   * Percorso leggero eseguibile durante pinch/pan/wheel attivi:
   * assegna subito le pagine visibili rimaste prive di canvas e completa eventuali
   * `_pendingBgPaint` entrati in vista, senza ridisegnare o ridimensionare le pagine già pronte.
   */
  ensureVisibleSlots(activeIndex = state.activePageIndex) {
    if (state.pages.length === 0) return;
    if (overviewCompositor.isActive()) {
      overviewCompositor.scheduleRender();
      return;
    }
    this._clearOverviewShrinkTimer();
    overviewCompositor.syncVisibility({ active: false });
    const { vpRect, visibleIndices, visibleSet, rectByIndex } = _snapshotViewportGeometry();
    if (visibleIndices.length === 0) return;

    const tierCfg = _getTierCfg();
    const visibleCount = visibleIndices.length;
    const { neededIndices, targetSlotCount } = computeNeededPoolPages({
      totalPages: state.pages.length,
      activeIndex,
      visibleIndices,
      poolRadius: tierCfg.poolRadius,
      minSlots: tierCfg.poolSize,
      maxSlots: Math.max(tierCfg.zoomOutMaxSlots, visibleCount)
    });
    const neededSet = new Set(neededIndices);

    let changed = false;
    for (let i = 0; i < visibleIndices.length; i++) {
      const idx = visibleIndices[i];
      const page = state.pages[idx];
      if (!page) continue;
      const existing = this._slotFor(idx);
      const pageRect = rectByIndex.get(idx) || null;
      if (
        !existing ||
        !page.canvas ||
        page.canvas.width === 0 ||
        page._pendingBgPaint ||
        _needsVisibleHdSync(existing, page, vpRect, pageRect, tierCfg)
      ) {
        changed = true;
        break;
      }
    }
    if (!changed) return;

    for (const slot of this.slots) {
      if (slot.pageIndex >= 0 && !neededSet.has(slot.pageIndex)) {
        this._releaseSlot(slot);
      }
    }

    while (this.slots.length < targetSlotCount) {
      this.slots.push(new PageSlot());
    }

    for (let i = 0; i < visibleIndices.length; i++) {
      const idx = visibleIndices[i];
      const page = state.pages[idx];
      if (!page) continue;
      const existing = this._slotFor(idx);
      const pageRect = rectByIndex.get(idx) || null;
      if (existing) {
        if (!page.canvas || page.canvas.width === 0 || !page.ctx) {
          _resizeSlot(existing, page, vpRect, {
            visible: true,
            visibleCount,
            pageRect,
            forceRedraw: true
          });
        } else if (page._pendingBgPaint) {
          page._pendingBgPaint = false;
          page._hdMainStale = false;
          const useWorker = isTileWorkerAvailable();
          syncHdZoomSlotGeometry(existing, page, vpRect, {
            visible: true,
            dpr: existing.dpr,
            pageRect
          });
          redrawPageCanvas(page, state.isDarkMode, {
            skipCacheBuild: useWorker
          });
          if (useWorker && !state.isDrawing && Array.isArray(page.strokes) && page.strokes.length > 0) {
            _scheduleVisiblePageTiles(page, existing.dpr, { priority: 'high', delayMs: 0 });
          }
          if (page.index === state.activePageIndex && hasLassoSelectionItems()) {
            redrawSelectionOverlay(page);
          }
        } else if (_needsVisibleHdSync(existing, page, vpRect, pageRect, tierCfg)) {
          _updateHdZoomForSlot(existing, page, vpRect, {
            visible: true,
            pageRect,
            dpr: existing.dpr
          });
        }
        continue;
      }
      const slot = this._evictTarget(visibleSet);
      if (slot) {
        this._assignSlot(slot, idx, {
          vpRect,
          visible: true,
          visibleCount,
          pageRect
        });
      }
    }
  }

  updateAround(activeIndex, force = false) {
    if (state.pages.length === 0) return;
    this._cancelDeferredWork();

    const overviewActive = overviewCompositor.isActive();
    overviewCompositor.syncVisibility({ active: overviewActive });

    const tierCfg = _getTierCfg();
    const { vpRect, visibleIndices, visibleSet, rectByIndex } = overviewActive
      ? { vpRect: null, visibleIndices: [], visibleSet: new Set(), rectByIndex: new Map() }
      : _snapshotViewportGeometry();
    const visibleCount = visibleIndices.length;
    const { neededIndices, targetSlotCount } = computeNeededPoolPages({
      totalPages: state.pages.length,
      activeIndex,
      visibleIndices: overviewActive ? [activeIndex] : visibleIndices,
      poolRadius: tierCfg.poolRadius,
      minSlots: tierCfg.poolSize,
      maxSlots: overviewActive ? tierCfg.poolSize : Math.max(tierCfg.zoomOutMaxSlots, visibleCount)
    });
    const neededSet = new Set(neededIndices);

    if (overviewActive) {
      for (const slot of this.slots) {
        if (slot.pageIndex >= 0 && !neededSet.has(slot.pageIndex)) {
          this._releaseSlot(slot);
        }
      }
      if (this.slots.length > tierCfg.poolSize && this._overviewShrinkTimer === null) {
        this._overviewShrinkTimer = setTimeout(() => {
          this._overviewShrinkTimer = null;
          if (!overviewCompositor.isActive()) return;
          const minKeep = _getTierCfg().poolSize;
          for (let idx = this.slots.length - 1; idx >= 0 && this.slots.length > minKeep; idx--) {
            const slot = this.slots[idx];
            if (slot.pageIndex < 0) {
              this._disposeSlotBuffers(slot);
              this.slots.splice(idx, 1);
            }
          }
        }, OVERVIEW_POOL_SHRINK_DELAY_MS);
      }
      overviewCompositor.scheduleRender();
      return;
    }
    this._clearOverviewShrinkTimer();

    for (const slot of this.slots) {
      if (slot.pageIndex >= 0 && !neededSet.has(slot.pageIndex)) {
        this._releaseSlot(slot);
      }
    }

    while (this.slots.length < targetSlotCount) {
      this.slots.push(new PageSlot());
    }

    const startTs = typeof performance !== 'undefined' ? performance.now() : 0;
    const canTimeSlice = !force && typeof requestAnimationFrame === 'function';

    for (let k = 0; k < neededIndices.length; k++) {
      const i = neededIndices[k];
      const existing = this._slotFor(i);
      const page = state.pages[i];
      const visible = visibleSet.has(i);
      const pageRect = rectByIndex.get(i) || null;

      if (existing) {
        const targetDpr = getTargetDpr(page, vpRect, { visible, visibleCount });
        const canvasBroken = !existing.canvas.width || !existing.canvas.height || !existing.ctx;
        const dprChanged = Math.abs((existing.dpr || 0) - targetDpr) > 0.04;
        const needsImmediatePaint = canvasBroken || (page?._pendingBgPaint && visible);

        if (needsImmediatePaint || force || dprChanged) {
          if (
            canTimeSlice &&
            !needsImmediatePaint &&
            i !== activeIndex &&
            k > 0 &&
            (performance.now() - startTs) >= POOL_FRAME_BUDGET_MS
          ) {
            this._deferredQueue.push(i);
            continue;
          }
          _resizeSlot(existing, page, vpRect, {
            visible,
            visibleCount,
            pageRect,
            forceRedraw: force || canvasBroken
          });
        } else {
          _updateHdZoomForSlot(existing, page, vpRect, {
            visible,
            pageRect,
            dpr: existing.dpr
          });
        }
        continue;
      }

      const slot = this._evictTarget(visibleSet);
      if (slot) {
        this._assignSlot(slot, i, {
          vpRect,
          visible,
          visibleCount,
          pageRect
        });
      }
    }

    if (this._deferredQueue.length > 0) {
      this._deferredForce = false;
      this._scheduleDeferredWork();
    }

    if (this.slots.length > targetSlotCount) {
      for (let idx = this.slots.length - 1; idx >= 0 && this.slots.length > targetSlotCount; idx--) {
        const slot = this.slots[idx];
        if (slot.pageIndex < 0) {
          this._disposeSlotBuffers(slot);
          this.slots.splice(idx, 1);
        }
      }
    }
  }

  forceAssign(pageIndex, opts = {}) {
    const page = state.pages[pageIndex];
    if (!page) return false;
    if (page.canvas && page.canvas.width > 0 && page.ctx) return true;
    const existing = this._slotFor(pageIndex);
    if (existing) {
      _resizeSlot(existing, page, opts.vpRect || null, { ...opts, forceRedraw: true });
      return true;
    }
    const slot = this._evictTarget();
    if (!slot) return false;
    return this._assignSlot(slot, pageIndex, opts);
  }
}

// ------------------------------------------------------------
// Utility locali
// ------------------------------------------------------------

function _paintPaperOnly(ctx, dpr, isDark) {
  if (!ctx) return;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawPaperBackground(ctx, isDark);
  ctx.restore();
}

function _refreshPageTilesDirtyRect(donePage, installedEntries) {
  if (!donePage || !Array.isArray(installedEntries) || installedEntries.length === 0) return;
  if (donePage._pendingBgPaint || state.isDrawing || !donePage.canvas || !donePage.ctx) return;

  blitInstalledTilesOntoPage(donePage, installedEntries, state.isDarkMode);

  if (donePage.index === state.activePageIndex && hasLassoSelectionItems()) {
    redrawSelectionOverlay(donePage);
  }
}

function _scheduleVisiblePageTiles(page, baseDpr, { priority = 'normal', delayMs = 0 } = {}) {
  if (!page || !Array.isArray(page.strokes) || page.strokes.length === 0) return;
  const tierCfg = _getTierCfg();
  schedulePageTilesInWorker(page, {
    targetDpr: quantizeTileDpr(baseDpr || 1, tierCfg.hdMaxDpr),
    includePrefetchRing: false,
    inkDark: isPaperDark(state.isDarkMode, state.paperColor),
    delayMs,
    priority
  });
}

function _needsVisibleHdSync(slot, page, vpRect, pageRect, tierCfg) {
  if (!slot || !page || !vpRect || !pageRect) return false;
  const deviceDpr = state.platform?.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
  const scale = viewport?.scale || 1;
  const idealDpr = deviceDpr * scale;
  const basePageDpr = slot.dpr || page.dpr || deviceDpr;
  const wantsHd = scale > 1.02 && idealDpr > basePageDpr * DEFAULT_HD_TRIGGER_RATIO;
  const hasHd = Boolean(slot.hdRegion);

  if (!wantsHd && !hasHd) return false;
  if (!wantsHd && hasHd) return true;

  const vis = computeVisiblePageRect({
    pageRect,
    vpRect,
    pageWidth: PAGE_WIDTH,
    pageHeight: PAGE_HEIGHT
  });
  if (!vis) return hasHd;

  const reuses = hasHd && shouldReuseHdRegion(slot.hdRegion, vis, {
    idealDpr,
    maxHdDpr: tierCfg.hdMaxDpr
  });
  if (reuses) return false;

  const hasStrokes = Array.isArray(page.strokes) && page.strokes.length > 0;
  let allSharp = !hasStrokes;
  if (!allSharp) {
    const spec = computeHdZoomSpec({
      pageRect,
      vpRect,
      pageWidth: PAGE_WIDTH,
      pageHeight: PAGE_HEIGHT,
      scale,
      deviceDpr,
      basePageDpr,
      maxHdDpr: tierCfg.hdMaxDpr,
      maxPixels: tierCfg.hdMaxPixels,
      bufferRatio: tierCfg.hdBufferRatio
    });
    if (!spec) return hasHd;
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    const hdTargetDpr = quantizeTileDpr(spec.dpr, tierCfg.hdMaxDpr);
    allSharp = arePageTilesSharpCached(page, spec, hdTargetDpr, inkDark);
  }

  return shouldRefreshHdDuringMotion({
    isPinching: Boolean(viewport?.isPinching),
    hasHdRegion: hasHd,
    reusesExistingRegion: reuses,
    allTilesSharpCached: allSharp
  });
}

function _applyProgressiveOrCachedHdRegion(slot, page, { useWorker = isTileWorkerAvailable(), delayMs = 0 } = {}) {
  if (!slot?.hdCtx || !slot?.hdRegion || !page) return;
  const tierCfg = _getTierCfg();
  const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
  const hdTargetDpr = quantizeTileDpr(slot.hdRegion.dpr, tierCfg.hdMaxDpr);
  const hasStrokes = Array.isArray(page.strokes) && page.strokes.length > 0;
  const allSharp = !hasStrokes || arePageTilesSharpCached(page, slot.hdRegion, hdTargetDpr, inkDark);

  if (allSharp || !useWorker) {
    redrawPageRegion(slot.hdCtx, page, slot.hdRegion, slot.hdRegion.dpr, state.isDarkMode, {
      skipCacheBuild: useWorker
    });
    return;
  }

  paintHdRegionProgressivePreview(slot.hdCtx, page, slot.hdRegion, state.isDarkMode);
  schedulePageTilesInWorker(page, {
    targetDpr: hdTargetDpr,
    visibleRect: slot.hdRegion,
    includePrefetchRing: true,
    inkDark,
    priority: 'high',
    delayMs,
    onTileBatch: _refreshPageTilesDirtyRect
  });
}

function _updateHdZoomForSlot(slot, page, vpRect, opts = {}) {
  const useWorkerPrewarm = isTileWorkerAvailable();
  const res = syncHdZoomSlotGeometry(slot, page, vpRect, opts);
  if (res.changed && !res.active && page?._hdMainStale && page.canvas && page.ctx && !page._pendingBgPaint) {
    page._hdMainStale = false;
    redrawPageCanvas(page, state.isDarkMode, {
      skipCacheBuild: useWorkerPrewarm,
      skipHdSync: true
    });
    if (useWorkerPrewarm && !state.isDrawing && Array.isArray(page.strokes) && page.strokes.length > 0) {
      _scheduleVisiblePageTiles(page, slot?.dpr || page.dpr, { priority: 'normal', delayMs: 80 });
    }
    return res;
  }
  if (res.active && res.changed && slot?.hdCtx && slot?.hdRegion) {
    _applyProgressiveOrCachedHdRegion(slot, page, { useWorker: useWorkerPrewarm, delayMs: 0 });
  }
  return res;
}

function _getViewportRect() {
  const vp = document.getElementById('viewport');
  return vp ? vp.getBoundingClientRect() : null;
}

function _snapshotViewportGeometry() {
  return snapshotVisiblePageGeometry();
}

function isPageVisible(page, cachedVpRect = null, cachedPageRect = null) {
  if (!page?.wrapper) return true;
  const vpRect = cachedVpRect || _getViewportRect();
  if (!vpRect) return true;
  const pRect = cachedPageRect || page.wrapper.getBoundingClientRect();
  return !(pRect.right < vpRect.left || pRect.left > vpRect.right ||
           pRect.bottom < vpRect.top || pRect.top > vpRect.bottom);
}

function getTargetDpr() {
  const deviceDpr = state.platform?.dpr || window.devicePixelRatio || 1;
  const rendering = getDeviceProfile(state.platform?.family).rendering;
  const maxRenderDpr = rendering.maxRenderDpr != null ? rendering.maxRenderDpr : DEFAULT_MAX_RENDER_DPR;
  return computePoolTargetDpr({
    deviceDpr,
    perfTier: getStartupDevicePerfTier(),
    maxRenderDpr,
    isIOS: state.platform?.family === 'ios',
    pageWidth: PAGE_WIDTH,
    pageHeight: PAGE_HEIGHT,
    maxCanvasPixels: IOS_MAX_CANVAS_PIXELS
  });
}

function _resizeSlot(slot, page, cachedVpRect = null, opts = {}) {
  const effectiveVpRect = cachedVpRect || opts.vpRect || null;
  const pageRect = opts.pageRect || (page.wrapper ? page.wrapper.getBoundingClientRect() : null);
  const visible = typeof opts.visible === 'boolean'
    ? opts.visible
    : isPageVisible(page, effectiveVpRect, pageRect);
  const tierCfg = _getTierCfg();
  const dpr = getTargetDpr();
  const newW = Math.floor(PAGE_WIDTH * dpr);
  const newH = Math.floor(PAGE_HEIGHT * dpr);
  const oDpr = computePoolOverlayDpr({
    pageDpr: dpr,
    maxOverlayDpr: tierCfg.maxOverlayDpr
  });
  const oW = Math.floor(PAGE_WIDTH * oDpr);
  const oH = Math.floor(PAGE_HEIGHT * oDpr);

  const unchanged =
    !opts.forceRedraw &&
    slot.dpr === dpr &&
    slot.overlayDpr === oDpr &&
    slot.canvas.width === newW &&
    slot.canvas.height === newH &&
    slot.overlayCanvas.width === oW &&
    slot.overlayCanvas.height === oH &&
    slot.ctx &&
    slot.overlayCtx &&
    page.ctx === slot.ctx &&
    page.overlayCtx === slot.overlayCtx;

  if (unchanged) {
    if (visible && page._pendingBgPaint && !(opts && opts.skipRedraw)) {
      page._pendingBgPaint = false;
      page._hdMainStale = false;
      const useWorker = isTileWorkerAvailable();
      syncHdZoomSlotGeometry(slot, page, effectiveVpRect, { visible, dpr, pageRect });
      redrawPageCanvas(page, state.isDarkMode, { skipCacheBuild: useWorker });
      if (useWorker && !state.isDrawing && Array.isArray(page.strokes) && page.strokes.length > 0) {
        _scheduleVisiblePageTiles(page, dpr, { priority: 'high', delayMs: 0 });
      }
      if (page.index === state.activePageIndex && hasLassoSelectionItems()) {
        redrawSelectionOverlay(page);
      }
    } else if (!(opts && opts.skipRedraw)) {
      _updateHdZoomForSlot(slot, page, effectiveVpRect, {
        visible,
        pageRect,
        dpr,
        force: Boolean(opts && opts.forceRedraw)
      });
    }
    return;
  }

  if (slot.canvas.width !== newW || slot.canvas.height !== newH || !slot.ctx) {
    slot.canvas.width = newW;
    slot.canvas.height = newH;
    slot.ctx = slot.canvas.getContext('2d');
  }
  if (slot.overlayCanvas.width !== oW || slot.overlayCanvas.height !== oH || !slot.overlayCtx) {
    slot.overlayCanvas.width = oW;
    slot.overlayCanvas.height = oH;
    slot.overlayCtx = slot.overlayCanvas.getContext('2d');
  }
  slot.dpr = dpr;
  slot.overlayDpr = oDpr;
  page.dpr = dpr;
  page.overlayDpr = oDpr;
  page.ctx = slot.ctx;
  page.overlayCtx = slot.overlayCtx;
  if (opts && opts.skipRedraw) return;

  const useWorker = isTileWorkerAvailable();
  const canDeferOffscreen =
    !visible &&
    useWorker &&
    Array.isArray(page.strokes) &&
    page.strokes.length >= 4;

  if (canDeferOffscreen) {
    clearHdZoomRegion(slot, page);
    // Mai lasciare il backing buffer trasparente (altrimenti in dark mode appare nero #131416)
    _paintPaperOnly(slot.ctx, dpr, state.isDarkMode);
    page._pendingBgPaint = true;
    page._hdMainStale = false;
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    schedulePageTilesInWorker(page, {
      targetDpr: quantizeTileDpr(dpr, tierCfg.hdMaxDpr),
      includePrefetchRing: false,
      inkDark,
      priority: 'low',
      onComplete: (donePage) => {
        if (!donePage || donePage.canvas !== slot.canvas || !donePage._pendingBgPaint) {
          return;
        }
        donePage._pendingBgPaint = false;
        donePage._hdMainStale = false;
        redrawPageCanvas(donePage, state.isDarkMode, {
          skipCacheBuild: isTileWorkerAvailable()
        });
        if (donePage.index === state.activePageIndex && hasLassoSelectionItems()) {
          redrawSelectionOverlay(donePage);
        }
      }
    });
    return;
  }

  page._pendingBgPaint = false;
  page._hdMainStale = false;
  const hdSync = syncHdZoomSlotGeometry(slot, page, effectiveVpRect, {
    visible,
    dpr,
    pageRect,
    force: Boolean(opts && opts.forceRedraw)
  });
  const useWorkerHdPrewarm = hdSync.active && useWorker;
  redrawPageCanvas(page, state.isDarkMode, {
    skipCacheBuild: useWorker,
    skipHdSync: useWorkerHdPrewarm
  });
  if (useWorkerHdPrewarm && slot?.hdRegion) {
    _applyProgressiveOrCachedHdRegion(slot, page, { useWorker: true, delayMs: 0 });
  } else if (
    useWorker &&
    !state.isDrawing &&
    Array.isArray(page.strokes) &&
    page.strokes.length > 0 &&
    (visible || tierCfg.prewarmAdjacentPages)
  ) {
    schedulePageTilesInWorker(page, {
      targetDpr: quantizeTileDpr(dpr, tierCfg.hdMaxDpr),
      includePrefetchRing: false,
      inkDark: isPaperDark(state.isDarkMode, state.paperColor),
      delayMs: visible ? 140 : 260,
      priority: visible ? 'normal' : 'low'
    });
  }
  if (page.index === state.activePageIndex && hasLassoSelectionItems()) {
    redrawSelectionOverlay(page);
  }
}

export const pagePool = new PageRendererPool();