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
});
