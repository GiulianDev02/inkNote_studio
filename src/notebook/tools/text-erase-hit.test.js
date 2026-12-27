import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  segmentIntersectsAABB,
  doesEraserBatchHitTextBox,
  findTextBoxesIntersectingScribble,
  includeErasedTextBox
} from './text-erase-hit.js';

describe('text-erase-hit', () => {
  it('detects exact segment vs AABB intersection', () => {
    assert.equal(segmentIntersectsAABB(0, 50, 200, 50, 80, 20, 120, 80), true);
    assert.equal(segmentIntersectsAABB(90, 30, 110, 40, 80, 20, 120, 80), true);
    assert.equal(segmentIntersectsAABB(0, 0, 50, 0, 80, 20, 120, 80), false);
    assert.equal(segmentIntersectsAABB(100, 0, 100, 10, 80, 20, 120, 80), false);
  });

  it('hits compact symbol textBox with eraser point or segment', () => {
    const symBox = { id: 'tb_1', x: 100, y: 100, width: 32, height: 34, angle: 0, text: 'β', isSymbol: true };
    assert.equal(doesEraserBatchHitTextBox(symBox, [{ x: 116, y: 116 }], 6), true);
    assert.equal(doesEraserBatchHitTextBox(symBox, [{ x: 96, y: 116 }], 6), true);
    // Fast swipe across the box with only endpoints outside.
    assert.equal(doesEraserBatchHitTextBox(symBox, [{ x: 50, y: 116 }, { x: 180, y: 116 }], 4), true);
    // Far from the compact box (would falsely hit if width were clamped to 80px).
    assert.equal(doesEraserBatchHitTextBox(symBox, [{ x: 165, y: 116 }], 6), false);
  });

  it('handles rotated text boxes accurately', () => {
    const rotated = { id: 'tb_r', x: 200, y: 200, width: 120, height: 40, angle: Math.PI / 2, text: 'Note' };
    // Center is (260, 220). After 90 deg rotation, box spans x:[240..280], y:[160..280].
    assert.equal(doesEraserBatchHitTextBox(rotated, [{ x: 260, y: 170 }], 4), true);
    assert.equal(doesEraserBatchHitTextBox(rotated, [{ x: 210, y: 220 }], 4), false);
  });

  it('finds intersected text boxes for scribble-to-erase (respecting from offset)', () => {
    const pageData = {
      strokes: [],
      textBoxes: [
        { id: 't1', x: 100, y: 100, width: 100, height: 40, text: 'Ciao' },
        { id: 't2', x: 400, y: 400, width: 30, height: 34, text: '∑', isSymbol: true }
      ]
    };
    const scribble = [
      { x: 90, y: 120 }, { x: 180, y: 110 }, { x: 110, y: 135 }, { x: 190, y: 125 }
    ];
    assert.deepEqual(findTextBoxesIntersectingScribble(scribble, pageData, 1.0), [0]);
    const scribbleSym = [
      { x: 0, y: 0 }, { x: 390, y: 415 }, { x: 440, y: 420 }
    ];
    assert.deepEqual(findTextBoxesIntersectingScribble(scribbleSym, pageData, 1.0, 1), [1]);
  });

  it('expands dirtyRect to include erased textBox with padding', () => {
    const tb = { id: 't1', x: 100, y: 200, width: 32, height: 36, isSymbol: true };
    const rect = includeErasedTextBox(null, tb, 10);
    assert.equal(rect.minX, 90);
    assert.equal(rect.maxX, 142);
    assert.equal(rect.minY, 190);
    assert.equal(rect.maxY, 246);
  });
});
