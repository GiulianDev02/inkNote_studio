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
import { getDeviceProfile } from '../platform/profiles/index.js';
import { redrawPageCanvas, redrawPageRegion } from '../render/render.js';
import { isWorkerOffscreenSupported } from '../render/canvas-factory.js';
import {
  schedulePageTilesInWorker,
  cancelBackgroundPagePrewarm
} from '../render/render-worker-client.js';
import { quantizeTileDpr } from '../ink-engine/tile-math.js';
import { redrawSelectionOverlay, hasLassoSelectionItems } from '../tools/selection/lasso-overlay.js';
import { getDefaultCanvasCursorForTool } from '../tools/pen-cursor-helpers.js';
import {
  ZOOM_OUT_MAX_POOL_SLOTS,
  computePoolTargetDpr,
  computePoolOverlayDpr,
  computeNeededPoolPages
} from './page-pool-helpers.js';
import {
  createHdZoomCanvasElement,
  clearHdZoomRegion,
  releaseHdLiveSurface,
  syncHdZoomSlotGeometry,
  updateHdZoomRegion
} from '../render/hd-zoom.js';
import {
  acquirePredictionContext,
  resolvePredictionDpr
} from '../render/prediction.js';

const POOL_SIZE = 5;
const POOL_RADIUS = 2;
const DEFAULT_MAX_RENDER_DPR = 4;
const DEFAULT_MAX_ZOOM_DPR_BOOST = 1.3;
const IOS_MAX_CANVAS_PIXELS = 13_500_000;

class PageSlot {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'page-canvas';
    this.hdCanvas = createHdZoomCanvasElement('hd-page-canvas');
    this.overlayCanvas = document.createElement('canvas');
    this.overlayCanvas.className = 'overlay-canvas';
    this.predCanvas = document.createElement('canvas');
    this.predCanvas.className = 'prediction-canvas';
    this.ctx = this.canvas.getContext('2d');
    this.hdCtx = this.hdCanvas.getContext('2d');
    this.overlayCtx = this.overlayCanvas.getContext('2d');
    this.predCtx = acquirePredictionContext(this.predCanvas);
    this.hdRegion = null;
    this.pageIndex = -1;
    this.wrapper = null;
    this.dpr = 0;
    this.overlayDpr = 0;
    this.predDpr = 0;
  }
}

class PageRendererPool {
  constructor() {
    this.slots = Array.from({ length: POOL_SIZE }, () => new PageSlot());
  }

  _clearSlotCanvas(slot) {
    try {
      slot.ctx.save();
      slot.ctx.setTransform(1, 0, 0, 1, 0, 0);
      slot.ctx.clearRect(0, 0, slot.canvas.width, slot.canvas.height);
      slot.ctx.restore();
    } catch {}
    try {
      slot.overlayCtx.save();
      slot.overlayCtx.setTransform(1, 0, 0, 1, 0, 0);
      slot.overlayCtx.clearRect(0, 0, slot.overlayCanvas.width, slot.overlayCanvas.height);
      slot.overlayCtx.restore();
    } catch {}
    try {
      if (slot.predCtx && slot.predCanvas && slot.predCanvas.width > 0 && slot.predCanvas.height > 0) {
        slot.predCtx.save();
        slot.predCtx.setTransform(1, 0, 0, 1, 0, 0);
        slot.predCtx.clearRect(0, 0, slot.predCanvas.width, slot.predCanvas.height);
        slot.predCtx.restore();
      }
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
    if (slot.predCanvas) {
      slot.predCanvas.width = 0;
      slot.predCanvas.height = 0;
      slot.predCtx = null;
      slot.predDpr = 0;
    }
  }

  reset() {
    cancelBackgroundPagePrewarm();
    for (const slot of this.slots) {
      this._clearSlotCanvas(slot);
      const page = slot.pageIndex >= 0 ? state.pages[slot.pageIndex] : null;
      clearHdZoomRegion(slot, page);
      releaseHdLiveSurface(page, { dispose: true });
      if (slot.wrapper) {
        try { slot.wrapper.removeChild(slot.canvas); } catch {}
        try { slot.wrapper.removeChild(slot.hdCanvas); } catch {}
        try { slot.wrapper.removeChild(slot.overlayCanvas); } catch {}
        try { slot.wrapper.removeChild(slot.predCanvas); } catch {}
      }
      if (page) {
        page.canvas = null;
        page.ctx = null;
        page.overlayCanvas = null;
        page.overlayCtx = null;
        page.dpr = 0;
        page.overlayDpr = 0;
        page._pendingBgPaint = false;
        if (page._predCanvas && page._predCanvas !== slot.predCanvas) {
          try { page._predCanvas.remove(); } catch {}
          page._predCanvas.width = 0;
          page._predCanvas.height = 0;
        }
        page._predCanvas = null;
        page._predCtx = null;
        page._predDpr = 0;
        page._lastPredBBox = null;
        page._lastPredTipX = NaN;
        page._lastPredTipY = NaN;
        page._lastPredStroke = null;
      }
      slot.pageIndex = -1;
      slot.wrapper = null;
      slot.dpr = 0;
      slot.overlayDpr = 0;
    }
    while (this.slots.length > POOL_SIZE) {
      this._disposeSlotBuffers(this.slots.pop());
    }
  }

  _slotFor(pageIndex) {
    for (const slot of this.slots) if (slot.pageIndex === pageIndex) return slot;
    return null;
  }

  _evictTarget() {
    const active = state.activePageIndex;
    let victim = null;
    let maxDist = -1;
    for (const slot of this.slots) {
      if (slot.pageIndex < 0) return slot;
      const dist = Math.abs(slot.pageIndex - active);
      if (dist > maxDist) { maxDist = dist; victim = slot; }
    }
    return victim;
  }

  _releaseSlot(slot) {
    const page = slot.pageIndex >= 0 ? state.pages[slot.pageIndex] : null;
    clearHdZoomRegion(slot, page);
    releaseHdLiveSurface(page, { dispose: true });
    if (page) {
      page.canvas = null;
      page.ctx = null;
      page.overlayCanvas = null;
      page.overlayCtx = null;
      page.dpr = 0;
      page.overlayDpr = 0;
      page._pendingBgPaint = false;
      if (page._predCanvas && page._predCanvas !== slot.predCanvas) {
        try { page._predCanvas.remove(); } catch {}
        page._predCanvas.width = 0;
        page._predCanvas.height = 0;
      }
      page._predCanvas = null;
      page._predCtx = null;
      page._predDpr = 0;
      page._lastPredBBox = null;
      page._lastPredTipX = NaN;
      page._lastPredTipY = NaN;
      page._lastPredStroke = null;
    }
    if (slot.wrapper) {
      try { slot.wrapper.removeChild(slot.canvas); } catch {}
      try { slot.wrapper.removeChild(slot.hdCanvas); } catch {}
      try { slot.wrapper.removeChild(slot.overlayCanvas); } catch {}
      try { slot.wrapper.removeChild(slot.predCanvas); } catch {}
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
    page.wrapper.appendChild(slot.predCanvas);

    page.canvas = slot.canvas;
    page.ctx = slot.ctx;
    page.overlayCanvas = slot.overlayCanvas;
    page.overlayCtx = slot.overlayCtx;
    page._predCanvas = slot.predCanvas;
    page._predCtx = slot.predCtx;
    page._predDpr = slot.predDpr;
    page._lastPredBBox = null;
    page._lastPredTipX = NaN;
    page._lastPredTipY = NaN;
    page._lastPredStroke = null;
    page.dpr = 0;
    page.overlayDpr = 0;
    slot.canvas.style.cursor = getDefaultCanvasCursorForTool(state.activeTool, {
      penEraserActive: !!state._penEraserActive
    });

    _resizeSlot(slot, page, null, opts);
    return true;
  }

  updateAround(activeIndex, force = false) {
    if (state.pages.length === 0) return;
    const vpRect = _getViewportRect();
    const visibleIndices = _collectVisiblePageIndices(vpRect);
    const { neededIndices, targetSlotCount } = computeNeededPoolPages({
      totalPages: state.pages.length,
      activeIndex,
      visibleIndices,
      poolRadius: POOL_RADIUS,
      minSlots: POOL_SIZE,
      maxSlots: ZOOM_OUT_MAX_POOL_SLOTS
    });
    const neededSet = new Set(neededIndices);

    for (const slot of this.slots) {
      if (slot.pageIndex >= 0 && !neededSet.has(slot.pageIndex)) {
        this._releaseSlot(slot);
      }
    }

    while (this.slots.length < targetSlotCount) {
      this.slots.push(new PageSlot());
    }

    for (const i of neededIndices) {
      const existing = this._slotFor(i);
      const page = state.pages[i];
      if (existing) {
        const targetDpr = getTargetDpr(page, vpRect);
        const dprChanged = Math.abs((existing.dpr || 0) - targetDpr) > 0.04;
        if (force || dprChanged || (page?._pendingBgPaint && isPageVisible(page, vpRect))) {
          _resizeSlot(existing, page, vpRect);
        } else {
          _updateHdZoomForSlot(existing, page, vpRect, {
            visible: isPageVisible(page, vpRect),
            dpr: existing.dpr
          });
        }
        continue;
      }
      const slot = this._evictTarget();
      if (slot) this._assignSlot(slot, i, { vpRect });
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
    if (page.canvas) return true;
    const slot = this._evictTarget();
    if (!slot) return false;
    return this._assignSlot(slot, pageIndex, opts);
  }
}

// ------------------------------------------------------------
// Utility locali
// ------------------------------------------------------------

function _refreshPageTilesDirtyRect(donePage, installedEntries) {
  if (!donePage || !Array.isArray(installedEntries) || installedEntries.length === 0) return;
  if (donePage._pendingBgPaint || state.isDrawing || !donePage.canvas || !donePage.ctx) return;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < installedEntries.length; i++) {
    const e = installedEntries[i];
    if (!e || e.empty) continue;
    if (e.x < minX) minX = e.x;
    if (e.y < minY) minY = e.y;
    if (e.maxX > maxX) maxX = e.maxX;
    if (e.maxY > maxY) maxY = e.maxY;
  }
  if (!Number.isFinite(minX)) return;

  const dirtyRect = { minX, minY, maxX, maxY };
  const hd = donePage._hdRegion;
  const coveredByHd = Boolean(
    donePage._hdCtx &&
    hd &&
    dirtyRect.minX >= hd.x &&
    dirtyRect.minY >= hd.y &&
    dirtyRect.maxX <= hd.x + hd.w &&
    dirtyRect.maxY <= hd.y + hd.h
  );

  if (coveredByHd) {
    redrawPageRegion(donePage._hdCtx, donePage, hd, hd.dpr, state.isDarkMode, {
      dirtyRect,
      skipCacheBuild: true
    });
  } else {
    redrawPageCanvas(donePage, state.isDarkMode, {
      dirtyRect,
      skipCacheBuild: true,
      skipHdCacheBuild: true
    });
  }

  if (donePage.index === state.activePageIndex && hasLassoSelectionItems()) {
    redrawSelectionOverlay(donePage);
  }
}

function _updateHdZoomForSlot(slot, page, vpRect, opts = {}) {
  const useWorkerPrewarm = isWorkerOffscreenSupported();
  const res = updateHdZoomRegion(slot, page, vpRect, {
    ...opts,
    skipCacheBuild: useWorkerPrewarm
  });
  if (
    res.active &&
    res.changed &&
    useWorkerPrewarm &&
    slot?.hdRegion &&
    Array.isArray(page?.strokes) &&
    page.strokes.length > 0
  ) {
    schedulePageTilesInWorker(page, {
      targetDpr: quantizeTileDpr(slot.hdRegion.dpr, 5.0),
      visibleRect: slot.hdRegion,
      includePrefetchRing: true,
      inkDark: isPaperDark(state.isDarkMode, state.paperColor),
      delayMs: 80,
      onTileBatch: _refreshPageTilesDirtyRect
    });
  }
  return res;
}

function _getViewportRect() {
  const vp = document.getElementById('viewport');
  return vp ? vp.getBoundingClientRect() : null;
}

function isPageVisible(page, cachedVpRect = null) {
  if (!page.wrapper) return true;
  const vpRect = cachedVpRect || _getViewportRect();
  if (!vpRect) return true;
  const pRect = page.wrapper.getBoundingClientRect();
  return !(pRect.right < vpRect.left || pRect.left > vpRect.right ||
           pRect.bottom < vpRect.top || pRect.top > vpRect.bottom);
}

function _collectVisiblePageIndices(vpRect) {
  if (!vpRect || state.pages.length === 0) return [];
  const visible = [];
  for (let i = 0; i < state.pages.length; i++) {
    const p = state.pages[i];
    if (p && p.wrapper && isPageVisible(p, vpRect)) {
      visible.push(i);
    }
  }
  return visible;
}

function getTargetDpr(page, cachedVpRect = null) {
  const deviceDpr = state.platform.dpr || window.devicePixelRatio || 1;
  const rendering = getDeviceProfile(state.platform?.family).rendering;
  const maxZoomDprBoost = rendering.maxZoomDprBoost != null ? rendering.maxZoomDprBoost : DEFAULT_MAX_ZOOM_DPR_BOOST;
  const maxRenderDpr = rendering.maxRenderDpr != null ? rendering.maxRenderDpr : DEFAULT_MAX_RENDER_DPR;
  return computePoolTargetDpr({
    deviceDpr,
    scale: viewport?.scale || 1,
    visible: isPageVisible(page, cachedVpRect),
    maxZoomDprBoost,
    maxRenderDpr,
    isIOS: state.platform?.family === 'ios',
    pageWidth: PAGE_WIDTH,
    pageHeight: PAGE_HEIGHT,
    maxCanvasPixels: IOS_MAX_CANVAS_PIXELS
  });
}

function _syncSlotPredictionCanvas(slot, page, shouldPreallocate) {
  if (!slot || !page || !slot.predCanvas) return;
  if (!shouldPreallocate) {
    page._predCanvas = slot.predCanvas;
    page._predCtx = slot.predCtx;
    page._predDpr = slot.predDpr;
    return;
  }
  const predDpr = resolvePredictionDpr();
  const reqW = Math.floor(PAGE_WIDTH * predDpr);
  const reqH = Math.floor(PAGE_HEIGHT * predDpr);
  if (slot.predCanvas.width !== reqW || slot.predCanvas.height !== reqH || slot.predDpr !== predDpr) {
    slot.predCanvas.width = reqW;
    slot.predCanvas.height = reqH;
    slot.predCtx = acquirePredictionContext(slot.predCanvas);
    slot.predDpr = predDpr;
    page._lastPredBBox = null;
    page._lastPredTipX = NaN;
    page._lastPredTipY = NaN;
    page._lastPredStroke = null;
  } else if (!slot.predCtx) {
    slot.predCtx = acquirePredictionContext(slot.predCanvas);
  }
  page._predCanvas = slot.predCanvas;
  page._predCtx = slot.predCtx;
  page._predDpr = slot.predDpr;
}

function _resizeSlot(slot, page, cachedVpRect = null, opts = {}) {
  const effectiveVpRect = cachedVpRect || opts.vpRect || null;
  const visible = isPageVisible(page, effectiveVpRect);
  const dpr = getTargetDpr(page, effectiveVpRect);
  const newW = Math.floor(PAGE_WIDTH * dpr);
  const newH = Math.floor(PAGE_HEIGHT * dpr);
  const rendering = getDeviceProfile(state.platform?.family).rendering;
  const maxOverlayDpr = rendering.maxOverlayDpr != null
    ? rendering.maxOverlayDpr
    : (state.platform.isIOS ? 2 : 1.5);
  const oDpr = computePoolOverlayDpr({
    pageDpr: dpr,
    maxOverlayDpr,
    scale: viewport?.scale || 1
  });
  const oW = Math.floor(PAGE_WIDTH * oDpr);
  const oH = Math.floor(PAGE_HEIGHT * oDpr);

  const shouldPreallocatePred = visible || page.index === state.activePageIndex || Boolean(opts && opts.ensurePred);
  _syncSlotPredictionCanvas(slot, page, shouldPreallocatePred);

  const unchanged =
    !opts.forceRedraw &&
    slot.dpr === dpr &&
    slot.overlayDpr === oDpr &&
    slot.canvas.width === newW &&
    slot.canvas.height === newH &&
    slot.overlayCanvas.width === oW &&
    slot.overlayCanvas.height === oH &&
    page.ctx === slot.ctx &&
    page.overlayCtx === slot.overlayCtx;

  if (unchanged) {
    if (visible && page._pendingBgPaint && !(opts && opts.skipRedraw)) {
      page._pendingBgPaint = false;
      syncHdZoomSlotGeometry(slot, page, effectiveVpRect, { visible, dpr });
      redrawPageCanvas(page);
      if (page.index === state.activePageIndex && hasLassoSelectionItems()) {
        redrawSelectionOverlay(page);
      }
    } else if (!(opts && opts.skipRedraw)) {
      _updateHdZoomForSlot(slot, page, effectiveVpRect, {
        visible,
        dpr,
        force: Boolean(opts && opts.forceRedraw)
      });
    }
    return;
  }

  if (slot.canvas.width !== newW || slot.canvas.height !== newH) {
    slot.canvas.width = newW;
    slot.canvas.height = newH;
    slot.ctx = slot.canvas.getContext('2d');
  }
  if (slot.overlayCanvas.width !== oW || slot.overlayCanvas.height !== oH) {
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

  const canDeferOffscreen =
    !visible &&
    isWorkerOffscreenSupported() &&
    Array.isArray(page.strokes) &&
    page.strokes.length >= 4;

  if (canDeferOffscreen) {
    clearHdZoomRegion(slot, page);
    page._pendingBgPaint = true;
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    schedulePageTilesInWorker(page, {
      targetDpr: quantizeTileDpr(dpr, 5.0),
      includePrefetchRing: false,
      inkDark,
      onComplete: (donePage) => {
        if (!donePage || donePage.canvas !== slot.canvas || donePage.dpr !== dpr || !donePage._pendingBgPaint) {
          return;
        }
        donePage._pendingBgPaint = false;
        redrawPageCanvas(donePage);
        if (donePage.index === state.activePageIndex && hasLassoSelectionItems()) {
          redrawSelectionOverlay(donePage);
        }
      }
    });
    return;
  }

  page._pendingBgPaint = false;
  const hdSync = syncHdZoomSlotGeometry(slot, page, effectiveVpRect, {
    visible,
    dpr,
    force: Boolean(opts && opts.forceRedraw)
  });
  const useWorkerHdPrewarm = hdSync.active && isWorkerOffscreenSupported();
  redrawPageCanvas(page, state.isDarkMode, {
    skipHdCacheBuild: useWorkerHdPrewarm
  });
  if (
    useWorkerHdPrewarm &&
    slot?.hdRegion &&
    Array.isArray(page.strokes) &&
    page.strokes.length > 0
  ) {
    schedulePageTilesInWorker(page, {
      targetDpr: quantizeTileDpr(slot.hdRegion.dpr, 5.0),
      visibleRect: slot.hdRegion,
      includePrefetchRing: true,
      inkDark: isPaperDark(state.isDarkMode, state.paperColor),
      delayMs: 80,
      onTileBatch: _refreshPageTilesDirtyRect
    });
  }
  if (page.index === state.activePageIndex && hasLassoSelectionItems()) {
    redrawSelectionOverlay(page);
  }
}

export const pagePool = new PageRendererPool();