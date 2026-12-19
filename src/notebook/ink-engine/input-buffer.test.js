import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  capturePointerEventBatchToBuffer,
  takePendingBatch
} from './input-buffer.js';
import { invalidateStrokeRect } from '../tools/pointer-utils.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from '../render/canvas-helpers.js';
import { iosProfile } from '../platform/profiles/ios.js';

describe('ink-engine/input-buffer: Stage 1 coalesced capture & filterEvent guard', () => {
  it('filters unpressed coalesced pen hover sub-events before coordinate/pressure materialization', () => {
    takePendingBatch();
    invalidateStrokeRect();
    const mockCanvas = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT })
    };

    const coalesced = [
      { pointerType: 'pen', clientX: 100, clientY: 120, pressure: 0.48, buttons: 1, timeStamp: 1000 },
      { pointerType: 'pen', clientX: 104, clientY: 122, pressure: 0.52, buttons: 1, timeStamp: 1004.17 },
      // Trailing unpressed hover sample interleaved in coalesced Apple Pencil batch
      { pointerType: 'pen', clientX: 106, clientY: 121, pressure: 0, buttons: 0, timeStamp: 1008.34 },
      { pointerType: 'pen', clientX: 109, clientY: 124, pressure: 0.46, buttons: 1, timeStamp: 1012.51 }
    ];
    const parentEvent = {
      pointerType: 'pen',
      clientX: 109,
      clientY: 124,
      pressure: 0.46,
      buttons: 1,
      timeStamp: 1012.51,
      getCoalescedEvents: () => coalesced
    };

    const queued = capturePointerEventBatchToBuffer(parentEvent, mockCanvas, {
      fallbackPointerType: 'pen',
      prevTimeStamp: 996,
      filterEvent: (subEv) => !iosProfile.input.shouldIgnoreUnpressedPenMove(subEv, true)
    });

    const batch = takePendingBatch();
    invalidateStrokeRect();

    assert.equal(queued, 3, 'queued count must exclude filtered coalesced hover sample');
    assert.equal(batch.length, 3);
    assert.equal(batch[0].x, 100);
    assert.equal(batch[1].x, 104);
    assert.equal(batch[2].x, 109);
  });

  it('skips already-processed raw pointer samples when minExclusiveTs is provided', () => {
    takePendingBatch();
    invalidateStrokeRect();
    const mockCanvas = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT })
    };

    const coalesced = [
      { pointerType: 'pen', clientX: 50, clientY: 50, pressure: 0.4, buttons: 1, timeStamp: 200 },
      { pointerType: 'pen', clientX: 55, clientY: 52, pressure: 0.45, buttons: 1, timeStamp: 204 },
      { pointerType: 'pen', clientX: 60, clientY: 54, pressure: 0.5, buttons: 1, timeStamp: 208 }
    ];
    const parentEvent = {
      pointerType: 'pen',
      clientX: 60,
      clientY: 54,
      pressure: 0.5,
      buttons: 1,
      timeStamp: 208,
      getCoalescedEvents: () => coalesced
    };

    const queued = capturePointerEventBatchToBuffer(parentEvent, mockCanvas, {
      fallbackPointerType: 'pen',
      prevTimeStamp: 204,
      minExclusiveTs: 204
    });

    const batch = takePendingBatch();
    invalidateStrokeRect();

    assert.equal(queued, 1);
    assert.equal(batch.length, 1);
    assert.equal(batch[0].x, 60);
    assert.equal(batch[0].timeStamp, 208);
  });
});
