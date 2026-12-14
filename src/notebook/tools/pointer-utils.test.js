import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isPenEraser,
  resetPointPool,
  invalidateStrokeRect,
  getPageSurfaceElement,
  screenPointToPage,
  pagePointToScreen
} from './pointer-utils.js';

test('isPenEraser detects eraser pointerType, button 5, and buttons bitmask 32', () => {
  assert.equal(isPenEraser(null), false);
  assert.equal(isPenEraser({ pointerType: 'pen', button: 0, buttons: 1 }), false);
  assert.equal(isPenEraser({ pointerType: 'eraser' }), true);
  assert.equal(isPenEraser({ pointerType: 'pen', button: 5 }), true);
  assert.equal(isPenEraser({ pointerType: 'pen', buttons: 32 }), true);
  assert.equal(isPenEraser({ pointerType: 'pen', buttons: 33 }), true);
});

test('getPageSurfaceElement resolves page wrapper under unified compositor and legacy canvas fallback', () => {
  const wrapperEl = { tagName: 'DIV' };
  const canvasEl = { tagName: 'CANVAS' };
  assert.equal(getPageSurfaceElement({ wrapper: wrapperEl }), wrapperEl);
  assert.equal(getPageSurfaceElement({ wrapper: wrapperEl, canvas: canvasEl }), wrapperEl);
  assert.equal(getPageSurfaceElement({ canvas: canvasEl }), canvasEl);
  assert.equal(getPageSurfaceElement(null), null);
  assert.equal(getPageSurfaceElement({}), null);
});

test('resetPointPool and invalidateStrokeRect run cleanly', () => {
  assert.doesNotThrow(() => {
    resetPointPool();
    invalidateStrokeRect();
  });
});

test('screenPointToPage and pagePointToScreen propagate non-zero barrel-roll twist and omit zero twist', () => {
  const rect = { scaleX: 2, scaleY: 2 };
  const withTwist = screenPointToPage({ x: 50, y: 60, pressure: 0.5, twist: 90, pointerType: 'pen', timeStamp: 10 }, rect);
  assert.equal(withTwist.x, 100);
  assert.equal(withTwist.y, 120);
  assert.equal(withTwist.twist, 90);

  const backToScreen = pagePointToScreen(withTwist, rect);
  assert.equal(backToScreen.x, 50);
  assert.equal(backToScreen.twist, 90);

  // Zero-twist writes onto reused target clean out stale twist field
  screenPointToPage({ x: 10, y: 20, pressure: 0.5, twist: 0, pointerType: 'pen', timeStamp: 20 }, rect, withTwist);
  assert.equal('twist' in withTwist, false);
});
