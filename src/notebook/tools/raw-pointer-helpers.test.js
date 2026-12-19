import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  extractPointerEventsBatch,
  shouldHandleRawPointerUpdate,
  filterUnseenPointerMoveEvents,
  resolveSubEventContactState,
  resolveBatchEventTimestamps
} from './raw-pointer-helpers.js';

describe('raw-pointer-helpers (coalesced pointermove extraction)', () => {
  it('extracts coalesced events or falls back to single event cleanly', () => {
    const c1 = { clientX: 1 };
    const c2 = { clientX: 2 };
    assert.deepEqual(extractPointerEventsBatch({ getCoalescedEvents: () => [c1, c2] }), [c1, c2]);

    const plain = { clientX: 5, getCoalescedEvents: () => [] };
    assert.deepEqual(extractPointerEventsBatch(plain), [plain]);
    assert.deepEqual(extractPointerEventsBatch(null), []);
  });

  it('preserves array identity on monotonic timestamps and sorts out-of-order coalesced events cleanly', () => {
    const ordered = [
      { clientX: 10, timeStamp: 100.0 },
      { clientX: 12, timeStamp: 104.2 },
      { clientX: 15, timeStamp: 108.3 }
    ];
    const orderedOut = extractPointerEventsBatch({ getCoalescedEvents: () => ordered });
    assert.equal(orderedOut, ordered, 'monotonic coalesced array must be returned without cloning');

    const disordered = [
      { clientX: 10, timeStamp: 100.0 },
      { clientX: 16, timeStamp: 108.3 },
      { clientX: 13, timeStamp: 104.2 }
    ];
    const sortedOut = extractPointerEventsBatch({ getCoalescedEvents: () => disordered });
    assert.notEqual(sortedOut, disordered);
    assert.deepEqual(sortedOut.map((p) => p.clientX), [10, 13, 16]);
    assert.deepEqual(disordered.map((p) => p.clientX), [10, 16, 13], 'input coalesced array must remain unmutated');
  });

  it('preserves strictly monotonic hardware timestamps 1:1 in resolveBatchEventTimestamps', () => {
    const out = [];
    const batch = [
      { timeStamp: 1004.1 },
      { timeStamp: 1008.2 },
      { timeStamp: 1012.5 }
    ];
    const res = resolveBatchEventTimestamps(batch, { timeStamp: 1012.5 }, {
      prevTimeStamp: 1000.0,
      stepDtMs: 4.17,
      out
    });
    assert.equal(res, out);
    assert.deepEqual(res, [1004.1, 1008.2, 1012.5]);
  });

  it('linearly distributes clumped identical Safari/WKWebView coalesced timestamps and pins final sample to parent timeStamp', () => {
    const parent = { timeStamp: 1016.0 };
    const clumped = [
      { timeStamp: 1016.0 },
      { timeStamp: 1016.0 },
      { timeStamp: 1016.0 },
      { timeStamp: 1016.0 }
    ];
    const res = resolveBatchEventTimestamps(clumped, parent, {
      prevTimeStamp: 1000.0,
      stepDtMs: 4.17
    });
    assert.deepEqual(res, [1004, 1008, 1012, 1016]);
    assert.deepEqual(clumped.map((e) => e.timeStamp), [1016.0, 1016.0, 1016.0, 1016.0], 'native DOM event objects stay unmutated');
  });

  it('resolves partial plateaus while honoring monotonic anchors and caps backfill after long stylus pauses', () => {
    const partial = [
      { timeStamp: 1004 },
      { timeStamp: 1012 },
      { timeStamp: 1012 },
      { timeStamp: 1016 }
    ];
    const resPartial = resolveBatchEventTimestamps(partial, { timeStamp: 1016 }, {
      prevTimeStamp: 1000,
      stepDtMs: 4.17
    });
    assert.equal(resPartial[0], 1004);
    assert.ok(resPartial[1] > 1004 && resPartial[1] < 1012);
    assert.equal(resPartial[2], 1012);
    assert.equal(resPartial[3], 1016);

    // Pause of 500ms before a 3-event clumped batch must cap lookback instead of spreading over 500ms
    const postPause = resolveBatchEventTimestamps(
      [{ timeStamp: 1500 }, { timeStamp: 1500 }, { timeStamp: 1500 }],
      { timeStamp: 1500 },
      { prevTimeStamp: 1000, stepDtMs: 4.17 }
    );
    assert.equal(postPause[2], 1500);
    assert.ok(postPause[0] > 1475 && postPause[0] < postPause[1] && postPause[1] < postPause[2]);
  });

  it('handles empty, single-event, and zero-timestamp batches safely', () => {
    assert.deepEqual(resolveBatchEventTimestamps([], null), []);
    assert.deepEqual(resolveBatchEventTimestamps([{ timeStamp: 0 }], { timeStamp: 55 }), [55]);

    const zeroBatch = [{ timeStamp: 0 }, { timeStamp: 0 }, { timeStamp: 0 }];
    const res = resolveBatchEventTimestamps(zeroBatch, null, { prevTimeStamp: 200, stepDtMs: 5 });
    assert.equal(res.length, 3);
    assert.ok(res[0] > 200 && res[1] > res[0] && res[2] > res[1]);
  });

  it('keeps missing or zero timestamps in relative position when sorting out-of-order coalesced events', () => {
    const mixed = [
      { id: 'a', timeStamp: 100 },
      { id: 'b-missing', timeStamp: 0 },
      { id: 'c', timeStamp: 108 },
      { id: 'd', timeStamp: 104 }
    ];
    const sorted = extractPointerEventsBatch({ getCoalescedEvents: () => mixed });
    assert.deepEqual(sorted.map((e) => e.id), ['a', 'b-missing', 'd', 'c']);
    assert.deepEqual(mixed.map((e) => e.id), ['a', 'b-missing', 'c', 'd'], 'input remains unmutated');
  });

  it('rejects iPadOS lift-off hover sub-events while preserving Windows/Surface stale buttons with real pressure', () => {
    const parent = { pointerType: 'pen', buttons: 1, pressure: 0.45, pointerId: 7 };

    // Real lift-off hover after real pressure was already seen on the stroke
    const liftHover = resolveSubEventContactState(
      { pointerType: 'pen', buttons: 0, pressure: 0, pointerId: 7 },
      parent,
      { hasRealPressure: true }
    );
    assert.equal(liftHover.buttons, 0);
    assert.equal(liftHover.pressure, 0);

    // Pre-contact zero-pressure sample before any real pressure keeps zero fields
    const preContact = resolveSubEventContactState(
      { pointerType: 'pen', buttons: 0, pressure: 0 },
      parent,
      { hasRealPressure: false }
    );
    assert.equal(preContact.buttons, 0);
    assert.equal(preContact.pressure, 0);
    assert.equal(preContact.pointerId, 7);

    // Windows/Surface stale buttons===0 while sub-event reports real pressure>0
    const staleBtn = resolveSubEventContactState(
      { pointerType: 'pen', buttons: 0, pressure: 0.32, pointerId: 7 },
      parent,
      { hasRealPressure: true }
    );
    assert.equal(staleBtn.buttons, 1);
    assert.equal(staleBtn.pressure, 0.32);

    // Explicitly missing fields inherit from pressed parent
    const missingFields = resolveSubEventContactState(
      { pointerType: 'pen' },
      parent,
      { hasRealPressure: true }
    );
    assert.equal(missingFields.buttons, 1);
    assert.equal(missingFields.pressure, 0.45);
  });

  it('gates pointerrawupdate strictly to enabled stylus freehand ink strokes', () => {
    const base = {
      enabled: true,
      supported: true,
      isDrawing: true,
      hasCurrentStroke: true,
      hasPendingShape: false,
      pointerType: 'pen',
      pointerId: 7,
      currentPointerId: 7,
      activeTool: 'pen',
      penEraserActive: false,
      gestureUsedEraser: false
    };
    assert.equal(shouldHandleRawPointerUpdate(base), true);
    assert.equal(shouldHandleRawPointerUpdate({ ...base, activeTool: 'marker' }), true);
    assert.equal(shouldHandleRawPointerUpdate({ ...base, activeTool: 'pencil' }), true);
    assert.equal(shouldHandleRawPointerUpdate({ ...base, activeTool: 'highlighter' }), true);

    assert.equal(shouldHandleRawPointerUpdate({ ...base, enabled: false }), false);
    assert.equal(shouldHandleRawPointerUpdate({ ...base, supported: false }), false);
    assert.equal(shouldHandleRawPointerUpdate({ ...base, isDrawing: false }), false);
    assert.equal(shouldHandleRawPointerUpdate({ ...base, hasPendingShape: true }), false);
    assert.equal(shouldHandleRawPointerUpdate({ ...base, pointerType: 'touch' }), false);
    assert.equal(shouldHandleRawPointerUpdate({ ...base, pointerId: 8 }), false);
    assert.equal(shouldHandleRawPointerUpdate({ ...base, activeTool: 'eraser' }), false);
    assert.equal(shouldHandleRawPointerUpdate({ ...base, activeTool: 'lasso' }), false);
    assert.equal(shouldHandleRawPointerUpdate({ ...base, penEraserActive: true }), false);
    assert.equal(shouldHandleRawPointerUpdate({ ...base, gestureUsedEraser: true }), false);
  });

  it('filters already-processed timestamps cleanly without mutating or cloning unseen batches', () => {
    const batch = [
      { id: 1, timeStamp: 100 },
      { id: 2, timeStamp: 104 },
      { id: 3, timeStamp: 108 }
    ];
    assert.equal(filterUnseenPointerMoveEvents(batch, 0), batch);
    assert.equal(filterUnseenPointerMoveEvents(batch, 95), batch);
    assert.deepEqual(filterUnseenPointerMoveEvents(batch, 108), []);
    assert.deepEqual(filterUnseenPointerMoveEvents(batch, 104).map((e) => e.id), [3]);
    assert.deepEqual(
      filterUnseenPointerMoveEvents([{ id: 1, timeStamp: 100 }, { id: 2, timeStamp: 0 }, { id: 3, timeStamp: 108 }], 104).map((e) => e.id),
      [2, 3]
    );
  });
});
