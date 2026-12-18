import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyPointerCancelAction,
  shouldSuppressPasteContextMenu,
  PEN_CONTEXT_MENU_COOLDOWN_MS
} from './pointer-cancel-helpers.js';

describe('pointercancel & contextmenu guard helpers', () => {
  it('discards accidental touch, lasso, scribble, pending shape, and brief/synthetic pen strokes on pointercancel', () => {
    // Mismatched pointerId must not cancel active gesture
    assert.equal(classifyPointerCancelAction({
      pointerId: 2,
      currentPointerId: 1,
      pointerType: 'touch',
      isDrawing: true,
      currentStroke: { points: new Array(20).fill({ x: 1, y: 1 }), _hasSeenRealPressure: true, startTime: 0, _pathLen: 80 },
      now: 600
    }), 'ignore');

    // Touch stroke cancelled by palm / OS gesture -> discard
    assert.equal(classifyPointerCancelAction({
      pointerId: 1,
      currentPointerId: 1,
      pointerType: 'touch',
      isDrawing: true,
      activeTool: 'pen',
      currentStroke: { points: new Array(25).fill({ x: 1, y: 1 }), _hasSeenRealPressure: false, startTime: 0, _pathLen: 120 },
      now: 600
    }), 'ink-discard');

    // Brief / short pen stroke cancelled by Scribble or OS gesture -> discard
    assert.equal(classifyPointerCancelAction({
      pointerId: 1,
      currentPointerId: 1,
      pointerType: 'pen',
      isDrawing: true,
      activeTool: 'pen',
      currentStroke: { points: new Array(6).fill({ x: 1, y: 1 }), _hasSeenRealPressure: true, startTime: 500, _pathLen: 18 },
      now: 650
    }), 'ink-discard');

    // Pen stroke without real pressure -> discard
    assert.equal(classifyPointerCancelAction({
      pointerId: 1,
      currentPointerId: 1,
      pointerType: 'pen',
      isDrawing: true,
      activeTool: 'pen',
      currentStroke: { points: new Array(20).fill({ x: 1, y: 1 }), _hasSeenRealPressure: false, startTime: 0, _pathLen: 90 },
      now: 600
    }), 'ink-discard');

    // Freehand lasso cancelled -> discard lasso path
    assert.equal(classifyPointerCancelAction({
      pointerId: 1,
      currentPointerId: 1,
      pointerType: 'pen',
      isDrawing: true,
      activeTool: 'lasso'
    }), 'lasso-path');

    // Pending shape or scribble cancelled -> abort preview cleanly
    assert.equal(classifyPointerCancelAction({
      pointerId: 1,
      currentPointerId: 1,
      pointerType: 'pen',
      isDrawing: true,
      hasPendingShape: true
    }), 'pending-shape');

    assert.equal(classifyPointerCancelAction({
      pointerId: 1,
      currentPointerId: 1,
      pointerType: 'pen',
      isDrawing: true,
      scribbleMode: true
    }), 'scribble');
  });

  it('commits intentional long pen strokes and keeps mutating tool gestures consistent on pointercancel', () => {
    assert.equal(classifyPointerCancelAction({
      pointerId: 1,
      currentPointerId: 1,
      pointerType: 'pen',
      isDrawing: true,
      activeTool: 'pen',
      currentStroke: { points: new Array(18).fill({ x: 1, y: 1 }), _hasSeenRealPressure: true, startTime: 100, _pathLen: 85 },
      now: 600
    }), 'ink-commit');

    // Intentional rapid consecutive desktop pen strokes (e.g. 't'/'l' ~60-90ms, >= 4 pts, >= 16px) commit safely
    assert.equal(classifyPointerCancelAction({
      pointerId: 1,
      currentPointerId: 1,
      pointerType: 'pen',
      isDrawing: true,
      activeTool: 'pen',
      platform: 'desktop',
      currentStroke: { points: new Array(5).fill({ x: 1, y: 1 }), _hasSeenRealPressure: true, startTime: 500, _pathLen: 26 },
      now: 580
    }), 'ink-commit');

    // Intentional ultra-quick 60Hz desktop pen flicks (e.g. dots/accents ~18ms, >= 2 pts, >= 12px) commit safely
    assert.equal(classifyPointerCancelAction({
      pointerId: 1,
      currentPointerId: 1,
      pointerType: 'pen',
      isDrawing: true,
      activeTool: 'pen',
      platform: 'desktop',
      currentStroke: { points: new Array(2).fill({ x: 1, y: 1 }), _hasSeenRealPressure: true, startTime: 500, _pathLen: 24 },
      now: 518
    }), 'ink-commit');

    // Desktop micro-taps (< 2 pts or < 12px) or non-pressure strokes remain discarded
    assert.equal(classifyPointerCancelAction({
      pointerId: 1,
      currentPointerId: 1,
      pointerType: 'pen',
      isDrawing: true,
      activeTool: 'pen',
      platform: 'desktop',
      currentStroke: { points: new Array(2).fill({ x: 1, y: 1 }), _hasSeenRealPressure: true, startTime: 500, _pathLen: 6 },
      now: 540
    }), 'ink-discard');

    assert.equal(classifyPointerCancelAction({
      pointerId: 1,
      currentPointerId: 1,
      pointerType: 'pen',
      isDrawing: true,
      gestureUsedEraser: true
    }), 'eraser');

    assert.equal(classifyPointerCancelAction({
      pointerId: 1,
      currentPointerId: 1,
      pointerType: 'pen',
      isDrawing: true,
      activeTool: 'text',
      gestureUsedEraser: true
    }), 'eraser');

    assert.equal(classifyPointerCancelAction({
      pointerId: 1,
      currentPointerId: 1,
      pointerType: 'touch',
      isDrawing: true,
      activeTool: 'lasso',
      isDraggingSelection: true
    }), 'lasso-drag');

    assert.equal(classifyPointerCancelAction({
      pointerId: 1,
      currentPointerId: 1,
      pointerType: 'touch',
      isDrawing: true,
      activeTool: 'lasso',
      isResizingSelection: true
    }), 'lasso-resize');

    assert.equal(classifyPointerCancelAction({
      pointerId: 1,
      currentPointerId: 1,
      pointerType: 'mouse',
      isDrawing: true,
      activeTool: 'text'
    }), 'text');
  });

  it('suppresses paste context menu for stylus side buttons, active drawing, non-lasso touch, and pen cooldown', () => {
    // Missing clipboard or editing text box
    assert.equal(shouldSuppressPasteContextMenu({ hasClipboard: false }), true);
    assert.equal(shouldSuppressPasteContextMenu({ hasClipboard: true, editingTextBoxId: 'tb1' }), true);

    // Pen/eraser events or stylus side button
    assert.equal(shouldSuppressPasteContextMenu({ hasClipboard: true, isPenEraserEvent: true, pointerType: 'mouse' }), true);
    assert.equal(shouldSuppressPasteContextMenu({ hasClipboard: true, penEraserActive: true, pointerType: 'mouse' }), true);
    assert.equal(shouldSuppressPasteContextMenu({ hasClipboard: true, pointerType: 'pen' }), true);
    assert.equal(shouldSuppressPasteContextMenu({ hasClipboard: true, pointerType: 'eraser' }), true);

    // Recent pen activity cooldown suppresses synthetic browser contextmenu
    assert.equal(shouldSuppressPasteContextMenu({
      hasClipboard: true,
      pointerType: '',
      lastPenActivityTs: 1000,
      now: 1000 + PEN_CONTEXT_MENU_COOLDOWN_MS - 50
    }), true);

    // Touch outside lasso suppressed; touch inside lasso allowed when outside pen cooldown
    assert.equal(shouldSuppressPasteContextMenu({
      hasClipboard: true,
      pointerType: 'touch',
      activeTool: 'pen',
      now: 5000
    }), true);
    assert.equal(shouldSuppressPasteContextMenu({
      hasClipboard: true,
      pointerType: 'touch',
      activeTool: 'lasso',
      lastPenActivityTs: 1000,
      now: 5000
    }), false);

    // Mouse right click after cooldown allowed
    assert.equal(shouldSuppressPasteContextMenu({
      hasClipboard: true,
      pointerType: 'mouse',
      activeTool: 'pen',
      lastPenActivityTs: 1000,
      now: 5000
    }), false);
  });
});
