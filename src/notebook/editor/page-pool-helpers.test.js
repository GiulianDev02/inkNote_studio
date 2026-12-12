import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ZOOM_OUT_MAX_POOL_SLOTS,
  computePoolTargetDpr,
  computePoolOverlayDpr,
  computeNeededPoolPages,
  computePageRectAtIndex,
  computeVisiblePageIndicesFromLayout
} from './page-pool-helpers.js';

describe('page-pool-helpers: screen-and-tier fixed page DPR and dynamic visible pool', () => {
  it('computes fixed page DPR from screen DPR and startup perfTier without changing with zoom scale', () => {
    const desk1xAt100 = computePoolTargetDpr({ deviceDpr: 1.0, perfTier: 'balanced', scale: 1.0 });
    const desk1xAt50 = computePoolTargetDpr({ deviceDpr: 1.0, perfTier: 'balanced', scale: 0.5 });
    const desk1xAt150 = computePoolTargetDpr({ deviceDpr: 1.0, perfTier: 'balanced', scale: 1.5 });
    assert.equal(desk1xAt100, 1.0);
    assert.equal(desk1xAt50, 1.0);
    assert.equal(desk1xAt150, 1.0);

    const surfaceGo = computePoolTargetDpr({ deviceDpr: 1.5, perfTier: 'low', scale: 1.25 });
    assert.equal(surfaceGo, 1.5);

    const retinaLow = computePoolTargetDpr({ deviceDpr: 3.0, perfTier: 'low' });
    const retinaBal = computePoolTargetDpr({ deviceDpr: 3.0, perfTier: 'balanced' });
    const retinaHigh = computePoolTargetDpr({ deviceDpr: 3.0, perfTier: 'high' });
    assert.equal(retinaLow, 1.5);
    assert.equal(retinaBal, 2.5);
    assert.equal(retinaHigh, 3.0);
  });

  it('respects iOS canvas pixel cap and maxRenderDpr regardless of zoom scale', () => {
    const iosCapped = computePoolTargetDpr({
      deviceDpr: 3.0,
      perfTier: 'high',
      maxRenderDpr: 3.8,
      isIOS: true,
      pageWidth: 794,
      pageHeight: 1123,
      maxCanvasPixels: 13_500_000
    });
    const maxSafe = Math.sqrt(13_500_000 / (794 * 1123));
    assert.ok(iosCapped <= Math.min(3.0, maxSafe) + 1e-6);

    const renderCapped = computePoolTargetDpr({
      deviceDpr: 3.0,
      perfTier: 'high',
      maxRenderDpr: 2.0
    });
    assert.equal(renderCapped, 2.0);
  });

  it('keeps overlay DPR lightweight and independent of zoom scale', () => {
    assert.equal(computePoolOverlayDpr({ pageDpr: 1.5, maxOverlayDpr: 1.0 }), 1.0);
    assert.equal(computePoolOverlayDpr({ pageDpr: 2.0, maxOverlayDpr: 1.25 }), 1.25);
    assert.equal(computePoolOverlayDpr({ pageDpr: 1.0, maxOverlayDpr: 1.5 }), 1.0);
  });

  it('expands needed pool indices and slot count up to 24 visible pages and shrinks back at 100%', () => {
    assert.equal(ZOOM_OUT_MAX_POOL_SLOTS, 24);
    const visible20 = Array.from({ length: 20 }, (_, i) => i);
    const zoomedOut = computeNeededPoolPages({
      totalPages: 24,
      activeIndex: 2,
      visibleIndices: visible20,
      poolRadius: 2,
      minSlots: 5
    });
    assert.equal(zoomedOut.targetSlotCount, 20);
    for (let i = 0; i < 20; i++) {
      assert.ok(zoomedOut.neededIndices.includes(i), `page ${i} should stay assigned when visible`);
    }

    const backToNormal = computeNeededPoolPages({
      totalPages: 24,
      activeIndex: 5,
      visibleIndices: [4, 5, 6],
      poolRadius: 2,
      minSlots: 5
    });
    assert.equal(backToNormal.targetSlotCount, 5);
    assert.deepEqual([...backToNormal.neededIndices].sort((a, b) => a - b), [3, 4, 5, 6, 7]);
  });

  it('computes visible page indices and rects in O(1) across 120 pages without scanning all DOM nodes', () => {
    const scale = 0.5;
    const pageW = 794 * scale;
    const pageH = 1123 * scale;
    const stepY = (1123 + 32) * scale;
    const originLeft = 200;
    const originTop = 40 - 48 * stepY;
    const vpRect = { left: 0, top: 0, right: 1280, bottom: 900 };

    const { firstIndex, lastIndex, visibleIndices } = computeVisiblePageIndicesFromLayout({
      totalPages: 120,
      vpRect,
      originLeft,
      originTop,
      stepY,
      pageWidth: pageW,
      pageHeight: pageH
    });
    assert.equal(firstIndex, 47);
    assert.equal(lastIndex, 49);
    assert.deepEqual(visibleIndices, [47, 48, 49]);

    const exactTop = computeVisiblePageIndicesFromLayout({
      totalPages: 120,
      vpRect,
      originLeft,
      originTop: -48 * stepY,
      stepY,
      pageWidth: pageW,
      pageHeight: pageH
    });
    assert.deepEqual(exactTop.visibleIndices, [48, 49]);

    const r48 = computePageRectAtIndex(48, { originLeft, originTop, stepY, width: pageW, height: pageH });
    assert.equal(r48.top, 40);
    assert.equal(r48.bottom, 40 + pageH);

    const offscreenX = computeVisiblePageIndicesFromLayout({
      totalPages: 120,
      vpRect,
      originLeft: 1400,
      originTop: 0,
      stepY,
      pageWidth: pageW,
      pageHeight: pageH
    });
    assert.deepEqual(offscreenX.visibleIndices, []);
  });
});
