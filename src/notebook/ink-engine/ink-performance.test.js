import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InkPerformance } from './ink-performance.js';
import {
  activeInkTiming, startInputDiag, stopInputDiag, clearInputDiag, getInputDiagSnapshot,
  recordDiagSample, recordDiagBatchSummary, exportInputDiagCSV
} from './input-diagnostics.js';

describe('software latency for live ink', () => {
  it('uses the last dispatched move in a flush and accounts for prediction independently', () => {
    const clock = new InkPerformance(4);
    clock.queue(90, 92, 93, 1, 1, false);
    clock.queue(100, 103, 104, 1, 2, false);
    clock.predictions.write(2);
    clock.finish(110, 111, 113, 117, 5, true);
    const snap = clock.snapshot();
    assert.deepEqual(snap.rows, [[100, 1, 2, 0, 5, 3, 1, 6, 1, 2, 4, 17]]);
    assert.equal(snap.summary.softwareMs.mean, 17);
    assert.equal(snap.summary.predictionMs.mean, 2);
    assert.equal(snap.summary.frameMs, null);
  });

  it('excludes missing, invalid, cancelled and non-drawing batches', () => {
    const clock = new InkPerformance(4);
    clock.queue(1, 2, 3, 1, 1, false);
    clock.resetPending();
    clock.finish(4, 5, 6, 7, 1, true);
    for (const t of [NaN, -2, 0, Date.now()]) {
      clock.queue(t, 2, 3, 1, 1, true);
      clock.finish(4, 5, 6, 7, 1, true);
    }
    clock.queue(1, 2, 3, 1, 1, true);
    clock.finish(4, 5, 6, 7, 1, false);
    clock.finish(4, 5, 6, 7, 1, true);
    assert.equal(clock.summary().softwareMs, null);
    assert.equal(clock.snapshot().invalidTimestamps, 4);
    assert.equal(clock.snapshot().skippedWithoutDraw, 1);
  });

  it('bounds history, keeps chronological rows, and calculates recent HUD and full statistics', () => {
    const clock = new InkPerformance(4);
    for (let i = 1; i <= 7; i++) {
      clock.queue(1, 1, 1, 3, i, true);
      clock.finish(1, 1, 1, 1 + i, 1, true);
    }
    const snap = clock.snapshot();
    assert.equal(snap.totalUpdates, 7);
    assert.deepEqual(snap.rows.map(row => row[2]), [4, 5, 6, 7]);
    assert.ok(snap.rows.every(row => row[3] === 1));
    assert.deepEqual(snap.summary.softwareMs, { count: 4, mean: 5.5, median: 5.5, p95: 7, max: 7 });
    assert.equal(clock.summary(2).softwareMs.mean, 6.5);
  });

  it('derives frame gaps and pen frequency without counting pauses between strokes', () => {
    const clock = new InkPerformance(20);
    for (let i = 0; i <= 10; i++) clock.frame(10 * i, true);
    clock.frame(130, true);
    clock.frame(180, false);
    clock.frame(9000, true);
    clock.penSample(10);
    clock.penSample(15);
    clock.resetPending();
    clock.penSample(100);
    clock.cache(524288);
    clock.cache(262144);
    const summary = clock.summary();
    assert.equal(summary.frameMs.count, 11);
    assert.equal(summary.framePeriodMs, 10);
    assert.equal(summary.estimatedMissedFrames, 2);
    assert.equal(summary.penHz, 200);
    assert.equal(summary.peakCacheMiB, 2);
    assert.equal(summary.cacheMiB, 1);
  });

  it('freezes on stop, resumes without stale input and clears captured data', () => {
    startInputDiag({ maxSamples: 16 });
    const clock = activeInkTiming();
    clock.queue(1, 2, 3, 1, 1, false);
    clock.finish(4, 5, 6, 7, 1, true);
    clock.queue(8, 9, 10, 1, 2, false);
    stopInputDiag();
    assert.equal(activeInkTiming(), null);
    startInputDiag({ clear: false });
    activeInkTiming().finish(30, 31, 32, 33, 1, true);
    assert.equal(getInputDiagSnapshot().performance.totalUpdates, 1);
    clearInputDiag();
    assert.equal(getInputDiagSnapshot().performance.totalUpdates, 0);
    stopInputDiag();
    clearInputDiag();
    assert.equal(getInputDiagSnapshot().performance, null);
  });

  it('preserves CSV, JSON and snapshot order after overwriting raw and batch slots', () => {
    startInputDiag({ maxSamples: 16 });
    recordDiagSample({ rawX: 1, twist: 90 });
    const first = getInputDiagSnapshot();
    for (let i = 2; i <= 256; i++) {
      recordDiagSample({ rawX: i, batchIdx: i });
      recordDiagBatchSummary({ rawCount: 1, batchIdx: i });
    }
    const snap = getInputDiagSnapshot();
    assert.equal(first.samples[0].tw, 90);
    assert.equal(snap.samples[0].tw, undefined);
    assert.equal(snap.samples[0].x, 241);
    assert.equal(snap.samples.at(-1).x, 256);
    assert.equal(snap.batches[0].b, 17);
    assert.equal(exportInputDiagCSV().split('\n')[1].split(',')[3], '241');
    stopInputDiag();
    clearInputDiag();
  });
});
