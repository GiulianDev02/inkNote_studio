/**
 * @module notebook/editor/overview-compositor
 *
 * Vista panoramica composita su una singola surface `<canvas id="overviewCanvas">`
 * durante zoom-out spinto (`scale < 0.72` fuori da disegno/testo/selezione attivo):
 * legge direttamente le tile a basso DPR (`lod0`, 0.5x = 128×128px) dalla `TileCache`
 * ed evita l'allocazione di decine di triplette di canvas per-pagina.
 */

import { state, viewport } from '../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT, isPaperDark } from '../render/canvas-helpers.js';
import {
  getPenCapabilities,
  getStartupDevicePerfTier,
  getTierPipelineConfig
} from '../platform/profiles/index.js';
import { drawPaperBackground } from '../render/paper-background.js';
import { drawTextBoxOnCanvas } from '../render/text-box-render.js';
import { TILE_SIZE, TILE_LOD_OVERVIEW_DPR, getTilesIntersectingRect } from '../ink-engine/tile-math.js';
import { ensurePageTileMeta, getCachedTile, buildLod0EntryFromSource } from '../ink-engine/tile-cache.js';
import { collectTileStrokes, blitCachedTileOntoContext, renderTileTransientOntoContext } from '../ink-engine/tile-renderer.js';
import { getInkPipelineConfig } from '../ink-engine/pipeline-config.js';
import {
  isTileWorkerAvailable,
  getPrewarmCancelGen,
  schedulePageTilesInWorker
} from '../render/render-worker-client.js';
import { hasLassoSelectionItems } from '../tools/selection/lasso-overlay.js';
import { snapshotVisiblePageGeometry } from './page-layout-geometry.js';
import {
  OVERVIEW_ZOOM_THRESHOLD,
  OVERVIEW_ZOOM_EXIT_THRESHOLD,
  shouldUseOverviewCompositor,
  shouldScheduleOverviewWorkerJob
} from './overview-compositor-helpers.js';

export {
  OVERVIEW_ZOOM_THRESHOLD,
  OVERVIEW_ZOOM_EXIT_THRESHOLD,
  shouldUseOverviewCompositor,
  shouldScheduleOverviewWorkerJob
};

const OVERVIEW_MAX_DOWNSAMPLES_PER_FRAME = 4;
const OVERVIEW_BATCH_DEBOUNCE_MS = 24;
const OVERVIEW_DEACTIVATE_DISPOSE_DELAY_MS = 1500;

class OverviewCompositor {
  constructor() {
    this._raf = null;
    this._batchTimer = null;
    this._disposeTimer = null;
    this._active = false;
    this._jobGen = 1;
    this._scheduledJobs = new WeakMap();
  }

  isActive() {
    return shouldUseOverviewCompositor({
      scale: viewport?.scale || 1,
      isDrawing: !!state.isDrawing,
      editingTextBoxId: state.editingTextBoxId,
      hasSelection: hasLassoSelectionItems(),
      pageCount: Array.isArray(state.pages) ? state.pages.length : 0,
      wasActive: this._active
    });
  }

  _clearDisposeTimer() {
    if (this._disposeTimer !== null) {
      clearTimeout(this._disposeTimer);
      this._disposeTimer = null;
    }
  }

  syncVisibility({ active = this.isActive(), disposeImmediately = false } = {}) {
    if (typeof document === 'undefined') {
      this._active = !!active;
      return this._active;
    }
    const container = document.getElementById('canvasContainer');
    const canvas = document.getElementById('overviewCanvas');
    const nextActive = !!active;
    if (container) {
      container.classList.toggle('overview-mode', nextActive);
    }
    if (canvas) {
      canvas.classList.toggle('hidden', !nextActive);
      if (nextActive) {
        this._clearDisposeTimer();
      } else if (disposeImmediately) {
        this._clearDisposeTimer();
        if (canvas.width > 0 || canvas.height > 0) {
          canvas.width = 0;
          canvas.height = 0;
        }
      } else if ((canvas.width > 0 || canvas.height > 0) && this._disposeTimer === null) {
        this._disposeTimer = setTimeout(() => {
          this._disposeTimer = null;
          if (this._active) return;
          const ov = document.getElementById('overviewCanvas');
          if (ov && (ov.width > 0 || ov.height > 0)) {
            ov.width = 0;
            ov.height = 0;
          }
        }, OVERVIEW_DEACTIVATE_DISPOSE_DELAY_MS);
      }
    }
    this._active = nextActive;
    return this._active;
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
  }

  forceExitForInteraction() {
    this._clearPendingTimers();
    if (this._active) {
      this._jobGen++;
      this._scheduledJobs = new WeakMap();
    }
    this.syncVisibility({ active: false });
  }

  reset() {
    this._clearPendingTimers();
    this._clearDisposeTimer();
    this._jobGen++;
    this._scheduledJobs = new WeakMap();
    this.syncVisibility({ active: false, disposeImmediately: true });
  }

  scheduleRender() {
    const active = this.isActive();
    if (!active) {
      if (this._active) {
        this.forceExitForInteraction();
      } else {
        this._clearPendingTimers();
      }
      return;
    }
    if (!this._active) {
      this.syncVisibility({ active: true });
    }
    if (this._raf !== null || typeof requestAnimationFrame !== 'function') return;
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      this.renderVisiblePages();
    });
  }

  scheduleBatchRender() {
    if (!this.isActive()) return;
    if (this._batchTimer !== null) return;
    this._batchTimer = setTimeout(() => {
      this._batchTimer = null;
      this.scheduleRender();
    }, OVERVIEW_BATCH_DEBOUNCE_MS);
  }

  renderVisiblePages() {
    if (typeof document === 'undefined') return false;
    const active = this.isActive();
    if (!active) {
      if (this._active) this.forceExitForInteraction();
      else this.syncVisibility({ active: false });
      return false;
    }

    const vpEl = document.getElementById('viewport');
    const ov = document.getElementById('overviewCanvas');
    if (!vpEl || !ov) return false;

    this.syncVisibility({ active: true });

    const { vpRect, visibleIndices, rectByIndex } = snapshotVisiblePageGeometry(vpEl);
    if (!vpRect) return false;
    const cssW = Math.max(1, Math.round(vpRect.width));
    const cssH = Math.max(1, Math.round(vpRect.height));
    const deviceDpr = state.platform?.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
    const dpr = Math.max(1, Math.min(2, deviceDpr));
    const pxW = Math.max(1, Math.round(cssW * dpr));
    const pxH = Math.max(1, Math.round(cssH * dpr));

    if (ov.width !== pxW) ov.width = pxW;
    if (ov.height !== pxH) ov.height = pxH;

    const ctx = ov.getContext?.('2d');
    if (!ctx) return false;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pxW, pxH);
    ctx.restore();

    const pages = Array.isArray(state.pages) ? state.pages : [];
    if (pages.length === 0 || visibleIndices.length === 0) return true;

    const workerOk = isTileWorkerAvailable();
    const caps = getPenCapabilities();
    const perfTier = getStartupDevicePerfTier();
    const tierCfg = getTierPipelineConfig({
      perfTier,
      deviceDpr,
      isIOS: state.platform?.family === 'ios'
    });
    const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
    const allTiles = getTilesIntersectingRect(null, PAGE_WIDTH, PAGE_HEIGHT, TILE_SIZE);
    let downsampleBudget = OVERVIEW_MAX_DOWNSAMPLES_PER_FRAME;
    let hasPendingDownsamples = false;
    let renderContext = null;

    for (let k = 0; k < visibleIndices.length; k++) {
      const i = visibleIndices[k];
      const page = pages[i];
      if (!page || !page.wrapper) continue;
      const pRect = rectByIndex.get(i) || page.wrapper.getBoundingClientRect();
      if (
        pRect.right < vpRect.left ||
        pRect.left > vpRect.right ||
        pRect.bottom < vpRect.top ||
        pRect.top > vpRect.bottom
      ) {
        continue;
      }

      const rx = pRect.left - vpRect.left;
      const ry = pRect.top - vpRect.top;
      const rw = pRect.width;
      const rh = pRect.height;
      if (!(rw > 1) || !(rh > 1)) continue;

      const sx = rw / PAGE_WIDTH;
      const sy = rh / PAGE_HEIGHT;

      ctx.save();
      ctx.setTransform(dpr * sx, 0, 0, dpr * sy, rx * dpr, ry * dpr);
      ctx.beginPath();
      ctx.rect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
      ctx.clip();

      drawPaperBackground(ctx, state.isDarkMode);

      const strokes = Array.isArray(page.strokes) ? page.strokes : [];
      if (strokes.length > 0) {
        let missingTiles = false;
        const allowImmediateTransient = !workerOk || (
          tierCfg.allowOverviewTransientFallback &&
          i === state.activePageIndex &&
          strokes.length <= 150
        );

        for (let t = 0; t < allTiles.length; t++) {
          const tile = allTiles[t];
          const entry = getCachedTile(page, tile.tx, tile.ty, TILE_LOD_OVERVIEW_DPR, inkDark, {
            allowFallbackDpr: true,
            allowHigherDpr: true,
            allowCrossLodFallback: true
          });
          if (entry) {
            if (entry.lodBand !== 'lod0') {
              if (downsampleBudget > 0) {
                downsampleBudget--;
                const down = buildLod0EntryFromSource(page, entry, perfTier);
                blitCachedTileOntoContext(ctx, down || entry, inkDark);
              } else {
                hasPendingDownsamples = true;
                blitCachedTileOntoContext(ctx, entry, inkDark);
              }
            } else {
              blitCachedTileOntoContext(ctx, entry, inkDark);
            }
          } else {
            missingTiles = true;
            if (allowImmediateTransient) {
              const collected = collectTileStrokes(page, tile);
              if (collected.hlStrokes.length > 0 || collected.inkStrokes.length > 0) {
                if (!renderContext) {
                  renderContext = {
                    platformFamily: state.platform?.family || 'desktop',
                    physicalDensityRatio: state.platform?.physicalDensityRatio ?? null,
                    defaultSmoothing: state.smoothing,
                    defaultSmoothingAlgorithm: state.smoothingAlgorithm,
                    inkPipeline: getInkPipelineConfig(),
                    caps
                  };
                }
                renderTileTransientOntoContext(ctx, tile, TILE_LOD_OVERVIEW_DPR, inkDark, {
                  hlStrokes: collected.hlStrokes,
                  inkStrokes: collected.inkStrokes,
                  renderContext
                });
              }
            }
          }
        }

        if (missingTiles && workerOk) {
          const meta = ensurePageTileMeta(page);
          const pageRev = meta ? meta.pageRev : 0;
          const jobGen = `${this._jobGen}:${getPrewarmCancelGen()}`;
          if (shouldScheduleOverviewWorkerJob(this._scheduledJobs, page, { pageRev, inkDark, jobGen })) {
            schedulePageTilesInWorker(page, {
              targetDpr: TILE_LOD_OVERVIEW_DPR,
              includePrefetchRing: false,
              inkDark,
              delayMs: 0,
              priority: i === state.activePageIndex ? 'normal' : 'low',
              onTileBatch: () => this.scheduleBatchRender(),
              onComplete: () => {
                if (this._batchTimer !== null) {
                  clearTimeout(this._batchTimer);
                  this._batchTimer = null;
                }
                this.scheduleRender();
              }
            });
          }
        }
      }

      if (Array.isArray(page.textBoxes) && page.textBoxes.length > 0) {
        for (let j = 0; j < page.textBoxes.length; j++) {
          const tb = page.textBoxes[j];
          if (!tb) continue;
          if (tb.id === state.editingTextBoxId || tb.id === state._draggingTextBoxId) continue;
          drawTextBoxOnCanvas(ctx, tb, inkDark);
        }
      }

      ctx.restore();
    }

    if (hasPendingDownsamples) {
      this.scheduleBatchRender();
    }

    return true;
  }
}

export const overviewCompositor = new OverviewCompositor();
