import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  OVERVIEW_ZOOM_THRESHOLD,
  shouldUseOverviewCompositor
} from './overview-compositor-helpers.js';

describe('editor/overview-compositor', () => {
  it('activates only below OVERVIEW_ZOOM_THRESHOLD when idle and not editing or selecting', () => {
    assert.equal(OVERVIEW_ZOOM_THRESHOLD, 0.72);

    assert.equal(shouldUseOverviewCompositor({ scale: 0.50, pageCount: 8 }), true);
    assert.equal(shouldUseOverviewCompositor({ scale: 0.71, pageCount: 1 }), true);
    assert.equal(shouldUseOverviewCompositor({ scale: 0.72, pageCount: 8 }), false);
    assert.equal(shouldUseOverviewCompositor({ scale: 1.00, pageCount: 8 }), false);

    assert.equal(shouldUseOverviewCompositor({ scale: 0.50, pageCount: 0 }), false);
    assert.equal(shouldUseOverviewCompositor({ scale: 0.50, pageCount: 4, isDrawing: true }), false);
    assert.equal(shouldUseOverviewCompositor({ scale: 0.50, pageCount: 4, editingTextBoxId: 'tb_1' }), false);
    assert.equal(shouldUseOverviewCompositor({ scale: 0.50, pageCount: 4, hasSelection: true }), false);
  });
});
