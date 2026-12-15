import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { extractPointerEventsBatch } from './raw-pointer-helpers.js';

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
});
