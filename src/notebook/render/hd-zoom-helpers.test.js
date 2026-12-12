import test from 'node:test';
import assert from 'node:assert/strict';
import { sliderToBaseSize } from './canvas-helpers.js';
import {
  computeVisiblePageRect,
  computeHdZoomSpec,
  shouldReuseHdRegion,
  shouldRefreshHdDuringMotion,
  isPointInsideHdRegion,
  doesBBoxOverlapHdRegion
} from './hd-zoom-helpers.js';

const PAGE_W = 794;
const PAGE_H = 1123;

test('computeHdZoomSpec returns null at <=100% when basePageDpr covers screen DPR, and activates at 120% on 1.5x screens', () => {
  const at100 = computeHdZoomSpec({
    pageRect: { left: 100, top: 50, right: 894, bottom: 1173, width: 794, height: 1123 },
    vpRect: { left: 0, top: 0, right: 1280, bottom: 840 },
    pageWidth: PAGE_W,
    pageHeight: PAGE_H,
    scale: 1.0,
    deviceDpr: 1.0,
    basePageDpr: 1.0
  });
  assert.equal(at100, null);

  const at120Surface = computeHdZoomSpec({
    pageRect: { left: 100, top: 50, right: 1052.8, bottom: 1397.6, width: 952.8, height: 1347.6 },
    vpRect: { left: 0, top: 0, right: 1280, bottom: 840 },
    pageWidth: PAGE_W,
    pageHeight: PAGE_H,
    scale: 1.2,
    deviceDpr: 1.5,
    basePageDpr: 1.5
  });
  assert.ok(at120Surface, 'Surface Go 1 (dpr=1.5) at 120% zoom activates crisp HD live canvas');
  assert.ok(Math.abs(at120Surface.dpr - 1.8) < 1e-6);

  const spec = computeHdZoomSpec({
    pageRect: { left: 100, top: 50, right: 1291, bottom: 1734.5, width: 1191, height: 1684.5 },
    vpRect: { left: 0, top: 0, right: 1280, bottom: 840 },
    pageWidth: PAGE_W,
    pageHeight: PAGE_H,
    scale: 1.5,
    deviceDpr: 1.5,
    basePageDpr: 2.25
  });
  assert.equal(spec, null);
});

test('computeHdZoomSpec computes crisp buffered ROI capped safely at 350%-400% zoom', () => {
  const scale = 3.5;
  const pageRect = {
    left: -300,
    top: -400,
    right: -300 + PAGE_W * scale,
    bottom: -400 + PAGE_H * scale,
    width: PAGE_W * scale,
    height: PAGE_H * scale
  };
  const vpRect = { left: 0, top: 56, right: 1280, bottom: 840 };

  const spec = computeHdZoomSpec({
    pageRect,
    vpRect,
    pageWidth: PAGE_W,
    pageHeight: PAGE_H,
    scale,
    deviceDpr: 1.5,
    basePageDpr: 2.25
  });

  assert.ok(spec, 'expected HD region spec at 350% zoom');
  assert.ok(spec.dpr >= 4.0 && spec.dpr <= 6.0, `expected HD DPR in [4..6], got ${spec.dpr}`);
  assert.ok(spec.w < PAGE_W && spec.h < PAGE_H, 'ROI must stay smaller than full page at 350%');
  assert.ok(spec.pxW <= 2800 && spec.pxH <= 2800, 'backing dimensions must respect maxDim');
  assert.ok(spec.pxW * spec.pxH <= 4_500_000, 'backing area must respect maxPixels');

  const vis = computeVisiblePageRect({ pageRect, vpRect, pageWidth: PAGE_W, pageHeight: PAGE_H });
  assert.ok(vis);
  assert.ok(spec.x <= vis.minX && spec.x + spec.w >= vis.maxX);
  assert.ok(spec.y <= vis.minY && spec.y + spec.h >= vis.maxY);
});

test('computeHdZoomSpec returns null when page is completely off-screen', () => {
  const spec = computeHdZoomSpec({
    pageRect: { left: 0, top: -3000, right: 2400, bottom: -50, width: 2400, height: 2950 },
    vpRect: { left: 0, top: 0, right: 1280, bottom: 840 },
    pageWidth: PAGE_W,
    pageHeight: PAGE_H,
    scale: 3.0,
    deviceDpr: 1.5,
    basePageDpr: 2.25
  });
  assert.equal(spec, null);
});

test('shouldReuseHdRegion reuses existing buffer on small pans and invalidates beyond buffer edge', () => {
  const existing = { x: 100, y: 150, w: 420, h: 300, dpr: 4.5, pxW: 1890, pxH: 1350 };

  assert.equal(
    shouldReuseHdRegion(existing, { minX: 140, maxX: 480, minY: 180, maxY: 420 }, { idealDpr: 4.5 }),
    true
  );
  // Pan beyond right edge of buffered ROI
  assert.equal(
    shouldReuseHdRegion(existing, { minX: 220, maxX: 550, minY: 180, maxY: 420 }, { idealDpr: 4.5 }),
    false
  );
  // Significant zoom-in beyond DPR tolerance
  assert.equal(
    shouldReuseHdRegion(existing, { minX: 140, maxX: 380, minY: 180, maxY: 360 }, { idealDpr: 6.0 }),
    false
  );
});

test('isPointInsideHdRegion & doesBBoxOverlapHdRegion check containment and overlap accurately', () => {
  const region = { x: 100, y: 200, w: 300, h: 200 };
  assert.equal(isPointInsideHdRegion({ x: 250, y: 300 }, region), true);
  assert.equal(isPointInsideHdRegion({ x: 420, y: 300 }, region), false);
  assert.equal(doesBBoxOverlapHdRegion({ minX: 80, maxX: 110, minY: 250, maxY: 280 }, region), true);
  assert.equal(doesBBoxOverlapHdRegion({ minX: 10, maxX: 70, minY: 250, maxY: 280 }, region, 10), false);
});

test('sliderToBaseSize extends lowest nib sizes 1..3 while keeping 4..25 unchanged', () => {
  const s1 = sliderToBaseSize(1);
  const s2 = sliderToBaseSize(2);
  const s3 = sliderToBaseSize(3);
  const s4 = sliderToBaseSize(4);
  assert.ok(s1 < 0.35, `expected size 1 < 0.35, got ${s1}`);
  assert.ok(s1 < s2 && s2 < s3 && s3 < s4, 'sizes 1..4 must stay strictly increasing');
  assert.ok(Math.abs(s2 - 0.5) < 1e-6, `expected size 2 == 0.5, got ${s2}`);
  assert.ok(Math.abs(s4 - 0.5 * Math.pow(4, 0.75)) < 1e-6);
});

test('shouldRefreshHdDuringMotion refreshes immediately on pan/wheel outside buffer and waits during pinch unless sharp tiles are cached', () => {
  assert.equal(
    shouldRefreshHdDuringMotion({
      isPinching: false,
      hasHdRegion: true,
      reusesExistingRegion: true,
      allTilesSharpCached: false
    }),
    false
  );
  assert.equal(
    shouldRefreshHdDuringMotion({
      isPinching: false,
      hasHdRegion: true,
      reusesExistingRegion: false,
      allTilesSharpCached: false
    }),
    true
  );
  assert.equal(
    shouldRefreshHdDuringMotion({
      isPinching: true,
      hasHdRegion: true,
      reusesExistingRegion: false,
      allTilesSharpCached: false
    }),
    false
  );
  assert.equal(
    shouldRefreshHdDuringMotion({
      isPinching: true,
      hasHdRegion: true,
      reusesExistingRegion: false,
      allTilesSharpCached: true
    }),
    true
  );
});
