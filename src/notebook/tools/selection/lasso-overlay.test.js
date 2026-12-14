import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getVisualBoundingBoxFromReal,
  getHandlePositions,
  getEdgeHandlePositions,
  hitTestHandleAtScale,
  getSelectionDirtyRect
} from './lasso-overlay.js';

test('getVisualBoundingBoxFromReal enforces minimum scaled box centered around small selection', () => {
  const expanded = getVisualBoundingBoxFromReal(
    { minX: 100, maxX: 108, minY: 200, maxY: 210, width: 8, height: 10 },
    2
  );
  // minSize = 40 / 2 = 20 around center (104, 205)
  assert.deepEqual(expanded, {
    minX: 94,
    maxX: 114,
    minY: 195,
    maxY: 215,
    width: 20,
    height: 20
  });

  const unchanged = getVisualBoundingBoxFromReal(
    { minX: 10, maxX: 110, minY: 20, maxY: 80, width: 100, height: 60 },
    1
  );
  assert.deepEqual(unchanged, {
    minX: 10,
    maxX: 110,
    minY: 20,
    maxY: 80,
    width: 100,
    height: 60
  });
});

test('hitTestHandleAtScale and handle positions respect boundaries and zoom scale', () => {
  const bbox = { minX: 50, maxX: 150, minY: 60, maxY: 160, width: 100, height: 100 };

  const handles = getHandlePositions(bbox);
  assert.deepEqual(handles, {
    nw: { x: 50, y: 60 },
    ne: { x: 150, y: 60 },
    sw: { x: 50, y: 160 },
    se: { x: 150, y: 160 }
  });

  assert.deepEqual(getEdgeHandlePositions(bbox), {
    n: { x: 100, y: 60 },
    s: { x: 100, y: 160 },
    w: { x: 50, y: 110 },
    e: { x: 150, y: 110 }
  });

  assert.equal(hitTestHandleAtScale({ x: 54, y: 64 }, bbox, 1), 'nw');
  assert.equal(hitTestHandleAtScale({ x: 146, y: 64 }, bbox, 1), 'ne');
  assert.equal(hitTestHandleAtScale({ x: 54, y: 156 }, bbox, 1), 'sw');
  assert.equal(hitTestHandleAtScale({ x: 145, y: 155 }, bbox, 1), 'se');
  assert.equal(hitTestHandleAtScale({ x: 100, y: 63 }, bbox, 1), 'n');
  assert.equal(hitTestHandleAtScale({ x: 100, y: 157 }, bbox, 1), 's');
  assert.equal(hitTestHandleAtScale({ x: 53, y: 110 }, bbox, 1), 'w');
  assert.equal(hitTestHandleAtScale({ x: 147, y: 110 }, bbox, 1), 'e');
  assert.equal(hitTestHandleAtScale({ x: 100, y: 188 }, bbox, 1), 'rotate');
  // At 2x zoom corner hit radius is 7.5px, so distance 10 misses
  assert.equal(hitTestHandleAtScale({ x: 60, y: 60 }, bbox, 2), null);
});

test('getSelectionDirtyRect pads wide strokes and textBoxes cleanly and returns null when empty', () => {
  assert.equal(getSelectionDirtyRect([], []), null);

  const dirty = getSelectionDirtyRect(
    [{ tool: 'pen', size: 16, widthScale: 1.5, points: [{ x: 100, y: 120 }, { x: 180, y: 160 }] }],
    [{ x: 200, y: 180, width: 80, height: 32, angle: 0 }]
  );
  assert.ok(dirty);
  assert.ok(dirty.minX <= 100 - 28);
  assert.ok(dirty.minY <= 120 - 28);
  assert.ok(dirty.maxX >= 280 + 28);
  assert.ok(dirty.maxY >= 212 + 28);
});
