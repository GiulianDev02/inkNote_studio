import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveHoverCursorMode,
  resolvePointerMoveAction,
  resolvePointerUpAction,
  shouldRecoverPressedPenMove
} from './dispatcher-helpers.js';

describe('dispatcher pen-tail eraser priority helpers', () => {
  it('gives hover cursor priority to pen-tail eraser over lasso, text, and ink tools', () => {
    assert.equal(resolveHoverCursorMode({
      activeTool: 'lasso',
      isPenEraserEvent: true
    }), 'eraser');

    assert.equal(resolveHoverCursorMode({
      activeTool: 'text',
      penEraserActive: true
    }), 'eraser');

    assert.equal(resolveHoverCursorMode({
      activeTool: 'pen',
      isPenEraserEvent: true
    }), 'eraser');

    assert.equal(resolveHoverCursorMode({
      activeTool: 'lasso',
      isPenEraserEvent: false,
      penEraserActive: false
    }), 'lasso');

    assert.equal(resolveHoverCursorMode({
      activeTool: 'text',
      isPenEraserEvent: false,
      penEraserActive: false
    }), 'text');
  });

  it('routes pointermove to eraser before lasso, resize, drag, pendingShape, and text when penEraserActive or gestureUsedEraser is set', () => {
    assert.equal(resolvePointerMoveAction({
      activeTool: 'lasso',
      penEraserActive: true,
      gestureUsedEraser: true,
      isResizingSelection: true,
      isDraggingSelection: true,
      pendingShape: true
    }), 'eraser');

    assert.equal(resolvePointerMoveAction({
      activeTool: 'lasso',
      penEraserActive: true,
      gestureUsedEraser: false
    }), 'eraser');

    assert.equal(resolvePointerMoveAction({
      activeTool: 'lasso',
      penEraserActive: false,
      gestureUsedEraser: false
    }), 'lasso');

    assert.equal(resolvePointerMoveAction({
      activeTool: 'lasso',
      isDraggingSelection: true
    }), 'lasso-drag');
  });

  it('routes pointerup to eraser and never falls through to endLasso or endInkStroke', () => {
    assert.equal(resolvePointerUpAction({
      activeTool: 'lasso',
      penEraserActive: true,
      gestureUsedEraser: true,
      isDrawing: true
    }), 'eraser');

    assert.equal(resolvePointerUpAction({
      activeTool: 'lasso',
      penEraserActive: true,
      gestureUsedEraser: false,
      isDrawing: true
    }), 'eraser');

    assert.equal(resolvePointerUpAction({
      activeTool: 'text',
      penEraserActive: false,
      gestureUsedEraser: true,
      isTextToolGesture: false,
      isDrawing: true
    }), 'eraser');

    assert.equal(resolvePointerUpAction({
      activeTool: 'lasso',
      penEraserActive: false,
      gestureUsedEraser: false,
      isDrawing: true
    }), 'lasso');
  });

  it('disables pressed-pen move recovery in text mode unless pen-eraser is active or utility mode is on', () => {
    assert.equal(shouldRecoverPressedPenMove({
      activeTool: 'text',
      isPenEraserEvent: false
    }), false);

    assert.equal(shouldRecoverPressedPenMove({
      activeTool: 'text',
      isPenEraserEvent: true
    }), true);

    assert.equal(shouldRecoverPressedPenMove({
      activeTool: 'marker',
      isPenEraserEvent: false
    }), true);

    assert.equal(shouldRecoverPressedPenMove({
      activeTool: 'marker',
      utilityMode: 'hand'
    }), false);

    assert.equal(shouldRecoverPressedPenMove({
      activeTool: 'marker',
      utilityMode: 'laser'
    }), false);
  });
});

