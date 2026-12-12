import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  OVERVIEW_ZOOM_THRESHOLD,
  OVERVIEW_ZOOM_EXIT_THRESHOLD,
  shouldUseOverviewCompositor,
  shouldScheduleOverviewWorkerJob
} from './overview-compositor-helpers.js';

describe('editor/overview-compositor', () => {
  it('activates below OVERVIEW_ZOOM_THRESHOLD and applies hysteresis exit threshold when already active', () => {
    assert.equal(OVERVIEW_ZOOM_THRESHOLD, 0.72);
    assert.equal(OVERVIEW_ZOOM_EXIT_THRESHOLD, 0.76);

    assert.equal(shouldUseOverviewCompositor({ scale: 0.50, pageCount: 8 }), true);
    assert.equal(shouldUseOverviewCompositor({ scale: 0.71, pageCount: 1 }), true);
    assert.equal(shouldUseOverviewCompositor({ scale: 0.72, pageCount: 8 }), false);
    assert.equal(shouldUseOverviewCompositor({ scale: 1.00, pageCount: 8 }), false);

    // Hysteresis around 72%: once active, stays active until crossing 76%
    assert.equal(shouldUseOverviewCompositor({ scale: 0.72, pageCount: 8, wasActive: true }), true);
    assert.equal(shouldUseOverviewCompositor({ scale: 0.75, pageCount: 8, wasActive: true }), true);
    assert.equal(shouldUseOverviewCompositor({ scale: 0.76, pageCount: 8, wasActive: true }), false);

    assert.equal(shouldUseOverviewCompositor({ scale: 0.50, pageCount: 0 }), false);
    assert.equal(shouldUseOverviewCompositor({ scale: 0.50, pageCount: 4, isDrawing: true }), false);
    assert.equal(shouldUseOverviewCompositor({ scale: 0.50, pageCount: 4, editingTextBoxId: 'tb_1' }), false);
    assert.equal(shouldUseOverviewCompositor({ scale: 0.50, pageCount: 4, hasSelection: true }), false);
  });

  it('schedules lod0 worker jobs once per page revision/theme/overview-session', () => {
    const tracker = new WeakMap();
    const page1 = { pageId: 'ov-p1' };
    const page2 = { pageId: 'ov-p2' };

    assert.equal(shouldScheduleOverviewWorkerJob(tracker, page1, { pageRev: 1, inkDark: false, jobGen: 1 }), true);
    assert.equal(shouldScheduleOverviewWorkerJob(tracker, page1, { pageRev: 1, inkDark: false, jobGen: 1 }), false, 'same pageRev+session must not re-queue on batch return');
    assert.equal(shouldScheduleOverviewWorkerJob(tracker, page2, { pageRev: 1, inkDark: false, jobGen: 1 }), true);

    assert.equal(shouldScheduleOverviewWorkerJob(tracker, page1, { pageRev: 2, inkDark: false, jobGen: 1 }), true, 'pageRev bump must re-schedule');
    assert.equal(shouldScheduleOverviewWorkerJob(tracker, page1, { pageRev: 2, inkDark: true, jobGen: 1 }), true, 'theme flip must re-schedule');
    assert.equal(shouldScheduleOverviewWorkerJob(tracker, page1, { pageRev: 2, inkDark: true, jobGen: 2 }), true, 'new overview session after zoom cycle must re-schedule');
  });
});
