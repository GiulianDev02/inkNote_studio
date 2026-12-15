import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeViewportBackingDpr,
  computeVisiblePageSubRect,
  shouldScheduleCompositorWorkerJob,
  hasUncoveredTileKeys,
  shouldRenderMissingTileTransiently,
  shouldTriggerBatchRedraw,
  shouldRetainSyncTransientPage,
  isOverviewZoomMode,
  shouldUseOverviewFallback,
  isCompositorFrameReusable,
  computeCompositorDirtyPixelBox,
  resolveDirectStampCommitPlan,
  shouldDrawPendingTileFillInPass
} from './viewport-compositor-helpers.js';

describe('viewport-compositor-helpers', () => {
  it('caps compositor backing DPR tightly per perfTier, platform, and pixel budget', () => {
    const lowSurface = computeViewportBackingDpr({
      deviceDpr: 2.0,
      perfTier: 'low',
      isIOS: false,
      vpWidth: 1024,
      vpHeight: 768,
      maxPixels: 3_600_000
    });
    assert.equal(lowSurface, 1.5);

    const lowLargeScreen = computeViewportBackingDpr({
      deviceDpr: 2.0,
      perfTier: 'low',
      isIOS: false,
      vpWidth: 2560,
      vpHeight: 1600,
      maxPixels: 3_600_000
    });
    assert.ok(lowLargeScreen < 1.0 && lowLargeScreen >= 0.75);
    assert.ok(Math.round(2560 * lowLargeScreen) * Math.round(1600 * lowLargeScreen) <= 3_700_000);

    const iosHigh = computeViewportBackingDpr({
      deviceDpr: 3.0,
      perfTier: 'high',
      isIOS: true,
      vpWidth: 1024,
      vpHeight: 768,
      maxPixels: 4_200_000
    });
    assert.equal(iosHigh, 2.0);

    const clampedOverlay = computeViewportBackingDpr({
      deviceDpr: 3.0,
      perfTier: 'high',
      isIOS: true,
      vpWidth: 800,
      vpHeight: 600,
      maxPixels: 4_200_000,
      maxDprOverride: 1.5
    });
    assert.equal(clampedOverlay, 1.5);

    const androidPhone = computeViewportBackingDpr({
      deviceDpr: 3.0,
      perfTier: 'high',
      isAndroid: true,
      vpWidth: 412,
      vpHeight: 915,
      maxPixels: 2_600_000
    });
    assert.equal(androidPhone, 2.5);

    const androidTablet = computeViewportBackingDpr({
      deviceDpr: 2.5,
      perfTier: 'high',
      isAndroid: true,
      vpWidth: 800,
      vpHeight: 1280,
      maxPixels: 3_600_000
    });
    assert.ok(androidTablet < 2.0 && androidTablet >= 1.8, 'tablet backing DPR must stay bounded by viewportMaxPixels');
  });

  it('computes visible page sub-rect in logical A4 coordinates and skips offscreen pages', () => {
    const vpRect = { left: 100, top: 80, right: 1100, bottom: 880, width: 1000, height: 800 };

    const offscreen = computeVisiblePageSubRect(
      { left: 100, top: 1000, right: 894, bottom: 2123, width: 794, height: 1123 },
      vpRect
    );
    assert.equal(offscreen, null);

    const partial = computeVisiblePageSubRect(
      { left: 200, top: -200, right: 200 + 794 * 2, bottom: -200 + 1123 * 2, width: 794 * 2, height: 1123 * 2 },
      vpRect
    );
    assert.ok(partial);
    assert.equal(partial.sx, 2);
    assert.equal(partial.sy, 2);
    assert.equal(partial.ox, 100);
    assert.equal(partial.oy, -280);
    assert.equal(partial.minX, 0);
    assert.equal(partial.maxX, 450);
    assert.equal(partial.minY, 140);
    assert.equal(partial.maxY, 540);
  });

  it('deduplicates repeated worker scheduling until pageRev, theme, DPR, or jobGen changes', () => {
    const tracker = new WeakMap();
    const page = { pageId: 'p1' };

    assert.equal(
      shouldScheduleCompositorWorkerJob(tracker, page, {
        pageRev: 1,
        inkDark: false,
        tileTargetDpr: 1.5,
        jobGen: '1:0:0:0'
      }),
      true
    );
    assert.equal(
      shouldScheduleCompositorWorkerJob(tracker, page, {
        pageRev: 1,
        inkDark: false,
        tileTargetDpr: 1.5,
        jobGen: '1:0:0:0'
      }),
      false
    );
    assert.equal(
      shouldScheduleCompositorWorkerJob(tracker, page, {
        pageRev: 2,
        inkDark: false,
        tileTargetDpr: 1.5,
        jobGen: '1:0:0:0',
        isMoving: true
      }),
      true
    );
    // Settling from moving -> stationary with identical metadata must reschedule immediately
    assert.equal(
      shouldScheduleCompositorWorkerJob(tracker, page, {
        pageRev: 2,
        inkDark: false,
        tileTargetDpr: 1.5,
        jobGen: '1:0:0:0',
        isMoving: false
      }),
      true
    );
    assert.equal(
      shouldScheduleCompositorWorkerJob(tracker, page, {
        pageRev: 2,
        inkDark: false,
        tileTargetDpr: 1.5,
        jobGen: '1:0:0:0',
        isMoving: false
      }),
      false
    );

    const covered = new Set(['0:0', '1:0', '0:1']);
    assert.equal(hasUncoveredTileKeys(covered, ['1:0', '0:1']), false);
    assert.equal(hasUncoveredTileKeys(covered, ['1:0', '2:0']), true);
  });

  it('never blocks active drawing or heavy/pencil pages when a background Worker is available', () => {
    // Active drawing never renders missing tiles synchronously when Worker is available
    assert.equal(
      shouldRenderMissingTileTransiently({
        allowSyncPage: true,
        workerAvailable: true,
        isDrawing: true,
        hasHeavyOrPencil: false,
        strokeCount: 4
      }),
      false
    );
    // Heavy or pencil pages wait for Worker / overview fallback unless explicitly requested
    assert.equal(
      shouldRenderMissingTileTransiently({
        allowSyncPage: false,
        workerAvailable: true,
        isDrawing: false,
        hasHeavyOrPencil: true,
        strokeCount: 12
      }),
      false
    );
    assert.equal(
      shouldRenderMissingTileTransiently({
        allowSyncPage: false,
        workerAvailable: true,
        isDrawing: false,
        hasHeavyOrPencil: false,
        strokeCount: 500
      }),
      false
    );
    // Protected sync edits, lightweight non-pencil pages, syncUncached, and no-worker fallback render immediately
    assert.equal(
      shouldRenderMissingTileTransiently({
        allowSyncPage: true,
        workerAvailable: true,
        isDrawing: false,
        hasHeavyOrPencil: false,
        strokeCount: 500
      }),
      true
    );
    assert.equal(
      shouldRenderMissingTileTransiently({
        allowSyncPage: false,
        workerAvailable: true,
        isDrawing: false,
        hasHeavyOrPencil: false,
        strokeCount: 18
      }),
      true
    );
    assert.equal(
      shouldRenderMissingTileTransiently({
        syncUncached: true,
        workerAvailable: true,
        isDrawing: true,
        hasHeavyOrPencil: true,
        strokeCount: 500
      }),
      true
    );
    assert.equal(
      shouldRenderMissingTileTransiently({
        allowSyncPage: false,
        workerAvailable: false,
        isDrawing: true,
        hasHeavyOrPencil: true,
        strokeCount: 500
      }),
      true
    );
    // Explicit allowDuringDrawing (e.g. eraser edits) allows crisp protected transient render
    assert.equal(
      shouldRenderMissingTileTransiently({
        allowSyncPage: true,
        workerAvailable: true,
        isDrawing: true,
        allowDuringDrawing: true,
        hasHeavyOrPencil: true,
        strokeCount: 500
      }),
      true
    );
    assert.equal(
      shouldRenderMissingTileTransiently({
        allowSyncPage: false,
        workerAvailable: true,
        isDrawing: true,
        allowDuringDrawing: true,
        hasHeavyOrPencil: true,
        strokeCount: 500
      }),
      false
    );
  });

  it('retains sync-transient protection while visible tiles remain uncached and gates batch redraws cleanly', () => {
    assert.equal(
      shouldRetainSyncTransientPage({ hasUncachedVisibleTiles: true, isVisible: true, isMoving: false }),
      true
    );
    assert.equal(
      shouldRetainSyncTransientPage({ hasUncachedVisibleTiles: false, isVisible: true, isMoving: true }),
      false
    );
    assert.equal(
      shouldRetainSyncTransientPage({ hasUncachedVisibleTiles: false, isVisible: false, isMoving: false }),
      false
    );
    assert.equal(
      shouldTriggerBatchRedraw({ hadSkippedBlankTiles: false, hadBlurryFallback: false, hasPendingDownsamples: false }),
      false
    );
    assert.equal(
      shouldTriggerBatchRedraw({ hadSkippedBlankTiles: true, hadBlurryFallback: false, hasPendingDownsamples: false }),
      true
    );
    assert.equal(
      shouldTriggerBatchRedraw({ hadSkippedBlankTiles: false, hadBlurryFallback: true, hasPendingDownsamples: false }),
      true
    );
  });

  it('detects overview zoom thresholds (< 70% on 1x/1.5x or low tileTargetDpr) while keeping HiDPI fit-width on sharp tiles', () => {
    assert.equal(isOverviewZoomMode({ scale: 0.69, tileTargetDpr: 1.0 }), true);
    assert.equal(isOverviewZoomMode({ scale: 0.48, tileTargetDpr: 1.5 }), false);
    assert.equal(isOverviewZoomMode({ scale: 0.35, tileTargetDpr: 1.5 }), true);
    assert.equal(isOverviewZoomMode({ scale: 0.70, tileTargetDpr: 1.0 }), false);
    assert.equal(isOverviewZoomMode({ scale: 0.85, tileTargetDpr: 0.625 }), true);

    assert.equal(
      shouldUseOverviewFallback({ isOverviewZoom: true, isMoving: false, hasOverviewEntry: true, hasUncachedTiles: false }),
      true
    );
    assert.equal(
      shouldUseOverviewFallback({ isOverviewZoom: true, isMoving: false, hasOverviewEntry: false, hasUncachedTiles: true }),
      false
    );
    assert.equal(
      shouldUseOverviewFallback({ isOverviewZoom: false, isMoving: true, hasOverviewEntry: true, hasUncachedTiles: true }),
      true
    );
    assert.equal(
      shouldUseOverviewFallback({ isOverviewZoom: false, isMoving: true, hasOverviewEntry: true, hasUncachedTiles: false }),
      false
    );
  });

  it('validates steady frame reuse and computes integer backing-pixel dirty rects cleanly', () => {
    const baseFrame = {
      pxW: 1200,
      pxH: 900,
      backingDpr: 1.5,
      inkDark: false,
      bgPatternKey: 'ruled|||true',
      visibleKey: '0:p1:100.00,20.00,1.0000,1.0000;te:|td:',
      hasActiveOverlay: false,
      isMoving: false
    };

    assert.equal(isCompositorFrameReusable(baseFrame, { ...baseFrame }), true);
    assert.equal(isCompositorFrameReusable(baseFrame, { ...baseFrame, isMoving: true }), false);
    assert.equal(isCompositorFrameReusable(baseFrame, { ...baseFrame, hasActiveOverlay: true }), false);
    assert.equal(isCompositorFrameReusable(baseFrame, { ...baseFrame, inkDark: true }), false);
    assert.equal(isCompositorFrameReusable(baseFrame, { ...baseFrame, pxW: 1280 }), false);
    assert.equal(isCompositorFrameReusable(baseFrame, { ...baseFrame, bgPatternKey: 'grid|||true' }), false);

    const vis = { minX: 0, minY: 50, maxX: 794, maxY: 650, sx: 1.25, sy: 1.25, ox: 40, oy: -62.5 };
    const box = computeCompositorDirtyPixelBox({
      dirtyRect: { minX: 100, minY: 120, maxX: 220, maxY: 260 },
      vis,
      backingDpr: 2,
      canvasW: 1600,
      canvasH: 1200,
      pageWidth: 794,
      pageHeight: 1123,
      padPx: 2
    });
    assert.equal(box.visible, true);
    assert.equal(Number.isInteger(box.px0), true);
    assert.equal(Number.isInteger(box.py0), true);
    assert.equal(Number.isInteger(box.pw), true);
    assert.equal(Number.isInteger(box.ph), true);
    assert.ok(box.pw > 0 && box.ph > 0);
    assert.ok(box.pageDirtyRect.minX <= 100 && box.pageDirtyRect.maxX >= 220);
    assert.ok(box.pageDirtyRect.minY <= 120 && box.pageDirtyRect.maxY >= 260);

    const offscreenBox = computeCompositorDirtyPixelBox({
      dirtyRect: { minX: 100, minY: 700, maxX: 220, maxY: 900 },
      vis,
      backingDpr: 2,
      canvasW: 1600,
      canvasH: 1200
    });
    assert.equal(offscreenBox.visible, false);
  });

  it('plans O(1) shape/stroke commits cleanly across cached tiles, missing tiles, pencil, and overview zoom', () => {
    // 1. All tiles cached & stamped at normal zoom: zero pending overlay, zero worker refresh
    assert.deepEqual(
      resolveDirectStampCommitPlan({
        stampRes: { touched: 4, patched: 4, invalidated: 0 },
        ovStamped: false,
        isOverviewZoom: false,
        hasAnyOverviewEntry: false,
        workerAvailable: true,
        tool: 'pen'
      }),
      {
        hasMissingTiles: false,
        hasStaleOverview: false,
        keepTileFill: false,
        needsWorkerRefresh: false,
        allowSyncTransient: false
      }
    );

    // 2. Partial cache hit on pen shape: sync-transient fills uncached tiles without pending overlay double-draw
    assert.deepEqual(
      resolveDirectStampCommitPlan({
        stampRes: { touched: 4, patched: 2, invalidated: 0 },
        ovStamped: false,
        isOverviewZoom: false,
        workerAvailable: true,
        tool: 'pen'
      }),
      {
        hasMissingTiles: true,
        hasStaleOverview: false,
        keepTileFill: false,
        needsWorkerRefresh: true,
        allowSyncTransient: true
      }
    );

    // 3. Partial cache hit on pencil shape: keeps _pendingTileFill overlay (no heavy sync transient)
    assert.deepEqual(
      resolveDirectStampCommitPlan({
        stampRes: { touched: 4, patched: 2, invalidated: 0 },
        ovStamped: false,
        isOverviewZoom: false,
        workerAvailable: true,
        tool: 'pencil'
      }),
      {
        hasMissingTiles: true,
        hasStaleOverview: false,
        keepTileFill: true,
        needsWorkerRefresh: true,
        allowSyncTransient: false
      }
    );

    // 4. Zero tiles cached on brand new page: keeps _pendingTileFill until worker builds tiles
    const brandNew = resolveDirectStampCommitPlan({
      stampRes: { touched: 4, patched: 0, invalidated: 0 },
      ovStamped: false,
      isOverviewZoom: false,
      workerAvailable: true,
      tool: 'pen'
    });
    assert.equal(brandNew.keepTileFill, true);
    assert.equal(brandNew.allowSyncTransient, true);
    assert.equal(brandNew.needsWorkerRefresh, true);

    // 5. Overview zoom (<70%) with fresh overview stamped O(1): no pending fill, no redundant worker wakeup
    assert.deepEqual(
      resolveDirectStampCommitPlan({
        stampRes: { touched: 4, patched: 0, invalidated: 0 },
        ovStamped: true,
        isOverviewZoom: true,
        hasAnyOverviewEntry: true,
        workerAvailable: true,
        tool: 'pen'
      }),
      {
        hasMissingTiles: true,
        hasStaleOverview: false,
        keepTileFill: false,
        needsWorkerRefresh: false,
        allowSyncTransient: false
      }
    );

    // 6. Overview zoom (<70%) with stale overview: keeps _pendingTileFill + schedules overview worker refresh
    const staleOv = resolveDirectStampCommitPlan({
      stampRes: { touched: 4, patched: 0, invalidated: 0 },
      ovStamped: false,
      isOverviewZoom: true,
      hasAnyOverviewEntry: true,
      workerAvailable: true,
      tool: 'pen'
    });
    assert.equal(staleOv.hasStaleOverview, true);
    assert.equal(staleOv.keepTileFill, true);
    assert.equal(staleOv.needsWorkerRefresh, true);
  });

  it('gates _pendingTileFill rendering in compositor passes so cached tiles never double-draw', () => {
    assert.equal(shouldDrawPendingTileFillInPass({ pendingTileFill: false, isOverviewZoom: false, clipTilesCount: 0 }), true);
    assert.equal(shouldDrawPendingTileFillInPass({ pendingTileFill: true, isOverviewZoom: false, clipTilesCount: 0 }), false);
    assert.equal(shouldDrawPendingTileFillInPass({ pendingTileFill: true, isOverviewZoom: false, clipTilesCount: 2 }), true);
    assert.equal(shouldDrawPendingTileFillInPass({ pendingTileFill: true, isOverviewZoom: true, clipTilesCount: 0 }), true);
  });
});


