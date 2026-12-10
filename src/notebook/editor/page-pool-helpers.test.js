import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ZOOM_OUT_MIN_DPR,
  ZOOM_OUT_MAX_POOL_SLOTS,
  computePoolTargetDpr,
  computePoolOverlayDpr,
  computeNeededPoolPages
} from './page-pool-helpers.js';

describe('page-pool-helpers: zoom-out DPR scaling and dynamic visible pool', () => {
  it('reduces bitmap DPR smoothly below 0.85x zoom and applies visibleCount VRAM caps', () => {
    const full100 = computePoolTargetDpr({ deviceDpr: 1.5, scale: 1.0, visible: true, maxZoomDprBoost: 1.5, maxRenderDpr: 4 });
    const mid50 = computePoolTargetDpr({ deviceDpr: 1.5, scale: 0.5, visible: true, maxZoomDprBoost: 1.5, maxRenderDpr: 4 });
    const deep25 = computePoolTargetDpr({ deviceDpr: 1.5, scale: 0.25, visible: true, maxZoomDprBoost: 1.5, maxRenderDpr: 4 });
    const desktop1x = computePoolTargetDpr({ deviceDpr: 1.0, scale: 0.25, visible: true });

    assert.equal(full100, 1.5);
    assert.equal(computePoolTargetDpr({ deviceDpr: 1.0, scale: 1.0, visible: true }), 1.5);
    assert.ok(mid50 < full100 && mid50 >= 0.9, `expected 50% DPR ~1.0 on 1.5x screen, got ${mid50}`);
    assert.ok(deep25 <= 0.7 && deep25 >= ZOOM_OUT_MIN_DPR, `expected 25% DPR ~0.65 on 1.5x screen, got ${deep25}`);
    assert.equal(desktop1x, ZOOM_OUT_MIN_DPR);

    const grid10 = computePoolTargetDpr({ deviceDpr: 2.0, scale: 0.6, visible: true, visibleCount: 10 });
    const grid18 = computePoolTargetDpr({ deviceDpr: 2.0, scale: 0.6, visible: true, visibleCount: 18 });
    assert.ok(grid10 <= 0.75, `expected <= 0.75 for 10 visible pages, got ${grid10}`);
    assert.ok(grid18 <= ZOOM_OUT_MIN_DPR + 0.10 + 1e-9, `expected <= 0.55 for 18 visible pages, got ${grid18}`);
  });

  it('preserves zoom-in HiDPI boost and iOS canvas pixel cap at scale >= 0.85', () => {
    const deskZoom = computePoolTargetDpr({
      deviceDpr: 1.5,
      scale: 1.4,
      visible: true,
      maxZoomDprBoost: 1.5,
      maxRenderDpr: 4
    });
    assert.ok(Math.abs(deskZoom - 2.1) < 1e-9, `expected ~2.1, got ${deskZoom}`);

    const iosZoom = computePoolTargetDpr({
      deviceDpr: 3.0,
      scale: 2.0,
      visible: true,
      maxZoomDprBoost: 1.85,
      maxRenderDpr: 3.8,
      isIOS: true,
      pageWidth: 794,
      pageHeight: 1123,
      maxCanvasPixels: 13_500_000
    });
    const maxSafe = Math.sqrt(13_500_000 / (794 * 1123));
    assert.ok(iosZoom <= maxSafe + 1e-6);

    const offscreen = computePoolTargetDpr({ deviceDpr: 2.0, scale: 1.4, visible: false, maxZoomDprBoost: 1.85 });
    assert.equal(offscreen, 2.0);
  });

  it('caps overlay DPR at <= 0.75 during deep zoom-out and <= 1.0 under 0.85x while honoring maxOverlayDpr otherwise', () => {
    assert.equal(computePoolOverlayDpr({ pageDpr: 0.65, maxOverlayDpr: 2.0, scale: 0.25 }), 0.65);
    assert.equal(computePoolOverlayDpr({ pageDpr: 1.2, maxOverlayDpr: 2.0, scale: 0.50 }), 0.75);
    assert.equal(computePoolOverlayDpr({ pageDpr: 1.2, maxOverlayDpr: 2.0, scale: 0.60 }), 1.0);
    assert.equal(computePoolOverlayDpr({ pageDpr: 2.4, maxOverlayDpr: 2.0, scale: 1.20 }), 2.0);
  });

  it('expands needed pool indices and slot count up to 24 visible pages during deep zoom-out and shrinks back at 100%', () => {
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
      assert.ok(zoomedOut.neededIndices.includes(i), `page ${i} should stay assigned when visible at deep zoom-out`);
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
});
