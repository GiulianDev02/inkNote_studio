import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  FINGER_WRITING_ORPHAN_GRACE_MS,
  hasActiveTouchPointer,
  canAbortTouchDrawingForPinch,
  shouldPreserveTouchMoveDuringDrawing,
  shouldPruneOrphanFingerWritingPointer,
  shouldPruneStaleTouchPointer,
  STALE_TOUCH_POINTER_IDLE_MS,
  shouldEnforcePinchMaxInitialDist
} from './finger-writing-gestures.js';

describe('viewport/finger-writing-gestures: 2-finger pinch & pan coordination during finger writing', () => {
  it('allows aborting active touch stroke only when 2nd touch lands and no pen is blocking', () => {
    const activeTouchMap = new Map([[1, { pointerType: 'touch', fingerWriting: true }]]);
    const activeMouseMap = new Map([[1, { pointerType: 'mouse', fingerWriting: true }]]);
    const emptyMap = new Map();

    // 2nd finger down while 1st finger is drawing -> MUST allow abort & pinch
    assert.equal(canAbortTouchDrawingForPinch({
      fingerWriting: true,
      pointerType: 'touch',
      pointerCount: 2,
      activePointers: activeTouchMap,
      penEraserActive: false,
      penBlockingTouches: false
    }), true);

    // 1st touch alone must not abort
    assert.equal(canAbortTouchDrawingForPinch({
      fingerWriting: true,
      pointerType: 'touch',
      pointerCount: 1,
      activePointers: activeTouchMap,
      penEraserActive: false,
      penBlockingTouches: false
    }), false);

    // Real stylus/pen active or blocking touches -> MUST block
    assert.equal(canAbortTouchDrawingForPinch({
      fingerWriting: true,
      pointerType: 'touch',
      pointerCount: 2,
      activePointers: activeTouchMap,
      penEraserActive: false,
      penBlockingTouches: true
    }), false);
    assert.equal(canAbortTouchDrawingForPinch({
      fingerWriting: true,
      pointerType: 'touch',
      pointerCount: 2,
      activePointers: activeTouchMap,
      penEraserActive: true,
      penBlockingTouches: false
    }), false);

    // When active drawing came from mouse (not touch) -> do not allow touch pinch abort
    assert.equal(canAbortTouchDrawingForPinch({
      fingerWriting: true,
      pointerType: 'touch',
      pointerCount: 2,
      activePointers: activeMouseMap,
      penEraserActive: false,
      penBlockingTouches: false
    }), false);

    // Without an existing touch pointer -> cannot pinch
    assert.equal(hasActiveTouchPointer(emptyMap), false);
    assert.equal(canAbortTouchDrawingForPinch({
      fingerWriting: true,
      pointerType: 'touch',
      pointerCount: 2,
      activePointers: emptyMap,
      penEraserActive: false,
      penBlockingTouches: false
    }), false);
  });

  it('preserves active touch pointer during finger-writing pointermove so 2nd finger gets live coordinates', () => {
    assert.equal(shouldPreserveTouchMoveDuringDrawing({
      fingerWriting: true,
      pointerType: 'touch',
      isDrawing: true,
      penEraserActive: false,
      penBlockingTouches: false
    }), true);

    // If palm rejection is ON (fingerWriting=false) or stylus is blocking, clear touch pointers instead
    assert.equal(shouldPreserveTouchMoveDuringDrawing({
      fingerWriting: false,
      pointerType: 'touch',
      isDrawing: true,
      penEraserActive: false,
      penBlockingTouches: false
    }), false);
    assert.equal(shouldPreserveTouchMoveDuringDrawing({
      fingerWriting: true,
      pointerType: 'touch',
      isDrawing: true,
      penEraserActive: false,
      penBlockingTouches: true
    }), false);
    assert.equal(shouldPreserveTouchMoveDuringDrawing({
      fingerWriting: true,
      pointerType: 'mouse',
      isDrawing: true,
      penEraserActive: false,
      penBlockingTouches: false
    }), false);
  });

  it('never prunes live 1st finger on margin/pause or 2->1->2 re-pinch while cleaning stale primary orphans', () => {
    const ptr = {
      pointerType: 'touch',
      fingerWriting: true,
      downTime: 1000,
      lastActivityTime: 1000
    };

    // Genuine 2nd simultaneous finger (isPrimary=false) held even 3s later -> NEVER prune!
    assert.equal(shouldPruneOrphanFingerWritingPointer({
      ptrId: 1,
      ptr,
      eventPointerId: 2,
      isPrimary: false,
      now: 4000
    }), false);

    // Simultaneous/fast synthetic primary within grace window -> preserve
    assert.equal(shouldPruneOrphanFingerWritingPointer({
      ptrId: 1,
      ptr,
      eventPointerId: 2,
      isPrimary: true,
      now: 1000 + FINGER_WRITING_ORPHAN_GRACE_MS - 10
    }), false);

    // New primary touch after grace window (OS missed previous pointerup) -> prune stale orphan
    assert.equal(shouldPruneOrphanFingerWritingPointer({
      ptrId: 1,
      ptr,
      eventPointerId: 2,
      isPrimary: true,
      now: 1000 + FINGER_WRITING_ORPHAN_GRACE_MS + 50
    }), true);
  });

  it('relaxes max-initial-dist palm guard when palmRejection is disabled (tall smartphones)', () => {
    assert.equal(shouldEnforcePinchMaxInitialDist({ palmRejection: true }), true);
    assert.equal(shouldEnforcePinchMaxInitialDist({ palmRejection: false }), false);
  });

  it('prunes stale orphan touch pointers even when palmRejection is active (iPadOS dropped pointerup)', () => {
    const touchPtr = {
      pointerType: 'touch',
      fingerWriting: false,
      downTime: 1000,
      lastActivityTime: 1000
    };

    // Reused pointerId must always prune stale entry regardless of idle time
    assert.equal(shouldPruneStaleTouchPointer({
      ptrId: 7,
      ptr: touchPtr,
      eventPointerId: 7,
      isPrimary: true,
      now: 1020
    }), true);

    // Fresh different primary touch within idle threshold -> preserve (could be rapid 2nd touch)
    assert.equal(shouldPruneStaleTouchPointer({
      ptrId: 7,
      ptr: touchPtr,
      eventPointerId: 8,
      isPrimary: true,
      now: 1000 + STALE_TOUCH_POINTER_IDLE_MS - 10
    }), false);

    // Stale different primary touch beyond idle threshold even with fingerWriting=false -> prune
    assert.equal(shouldPruneStaleTouchPointer({
      ptrId: 7,
      ptr: touchPtr,
      eventPointerId: 8,
      isPrimary: true,
      now: 1000 + STALE_TOUCH_POINTER_IDLE_MS + 10
    }), true);

    // Simultaneous 2nd finger (isPrimary=false) must never be pruned
    assert.equal(shouldPruneStaleTouchPointer({
      ptrId: 7,
      ptr: touchPtr,
      eventPointerId: 8,
      isPrimary: false,
      now: 1000 + STALE_TOUCH_POINTER_IDLE_MS + 5000
    }), false);

    // Pen and mouse pointers must never be pruned by stale touch guard
    assert.equal(shouldPruneStaleTouchPointer({
      ptrId: 7,
      ptr: { pointerType: 'pen', fingerWriting: false, downTime: 1000, lastActivityTime: 1000 },
      eventPointerId: 7,
      isPrimary: true,
      now: 5000
    }), false);
    assert.equal(shouldPruneStaleTouchPointer({
      ptrId: 7,
      ptr: { pointerType: 'mouse', fingerWriting: false, downTime: 1000, lastActivityTime: 1000 },
      eventPointerId: 8,
      isPrimary: true,
      now: 5000
    }), false);
  });
});
