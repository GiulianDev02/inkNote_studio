import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  isInputDiagRecording,
  startInputDiag,
  stopInputDiag,
  clearInputDiag,
  recordDiagStrokeStart,
  nextDiagBatchIndex,
  recordDiagSample,
  recordDiagBatchSummary,
  recordDiagStrokeEnd,
  getInputDiagSummary,
  exportInputDiagJSON,
  exportInputDiagCSV
} from './input-diagnostics.js';

describe('ink-engine/input-diagnostics', () => {
  it('stays completely inactive and records nothing until explicitly started', () => {
    clearInputDiag();
    stopInputDiag();
    assert.equal(isInputDiagRecording(), false);

    recordDiagStrokeStart({ tool: 'pen', pointerType: 'pen', platform: 'ios' });
    recordDiagSample({ rawX: 10, rawY: 20, pressure: 0.4, timeStamp: 100 });
    recordDiagBatchSummary({ rawCount: 3, afterPreprocessCount: 1, minDist: 0.85, reboundDist: 2.0 });
    assert.equal(getInputDiagSummary().sampleCount, 0);
    assert.equal(getInputDiagSummary().strokeCount, 0);
  });

  it('bounds ring buffer, computes flat timestamp ratio, reversals, pressure stddev, and exports JSON/CSV', () => {
    startInputDiag({ maxSamples: 20, clear: true });
    assert.equal(isInputDiagRecording(), true);

    const sId = recordDiagStrokeStart({
      tool: 'pen',
      pointerType: 'pen',
      platform: 'ios',
      scale: 1.5,
      smoothing: 0.2,
      pressureSmoothing: 0.5
    });
    assert.ok(sId > 0);

    const b1 = nextDiagBatchIndex();
    assert.equal(b1, 1);

    // 5 samples: one flat timestamp, one reversal, varying pressures
    recordDiagSample({ strokeId: sId, batchIdx: b1, coalescedCount: 5, rawX: 0, rawY: 0, pressure: 0.2, timeStamp: 100, pointerType: 'pen' });
    recordDiagSample({ strokeId: sId, batchIdx: b1, coalescedCount: 5, rawX: 4, rawY: 0, pressure: 0.3, timeStamp: 108.33, pointerType: 'pen' });
    recordDiagSample({ strokeId: sId, batchIdx: b1, coalescedCount: 5, rawX: 2, rawY: 0, pressure: 0.25, timeStamp: 108.33, pointerType: 'pen' }); // flat ts + reversal!
    recordDiagSample({ strokeId: sId, batchIdx: b1, coalescedCount: 5, rawX: 6, rawY: 0, pressure: 0.4, timeStamp: 116.66, pointerType: 'pen' }); // reversal back forward!
    recordDiagSample({ strokeId: sId, batchIdx: b1, coalescedCount: 5, rawX: 10, rawY: 0, pressure: 0.5, timeStamp: 125.0, isFallback: true, pointerType: 'pen' });
    recordDiagBatchSummary({ strokeId: sId, batchIdx: b1, rawCount: 5, afterPreprocessCount: 3, minDist: 0.85, reboundDist: 2.0 });
    recordDiagStrokeEnd({ strokeId: sId, pointCount: 3 });

    const summary = getInputDiagSummary();
    assert.equal(summary.strokeCount, 1);
    assert.equal(summary.sampleCount, 5);
    assert.equal(summary.flatTimestampCount, 1);
    assert.equal(summary.flatTimestampRatio, 0.25);
    assert.equal(summary.reversalsCount, 2);
    assert.equal(summary.fallbackPressureCount, 1);
    assert.equal(summary.preprocessRawCount, 5);
    assert.equal(summary.preprocessDroppedCount, 2);
    assert.ok(summary.pressureStdDev > 0);
    assert.ok(summary.dtMedianMs > 8 && summary.dtMedianMs < 9);

    const json = JSON.parse(exportInputDiagJSON());
    assert.equal(json.samples.length, 5);
    assert.equal(json.strokes.length, 1);
    assert.equal(json.batches.length, 1);
    assert.equal(json.strokes[0].endPointCount, 3);

    const csv = exportInputDiagCSV();
    const lines = csv.split('\n');
    assert.equal(lines.length, 6);
    assert.ok(lines[0].startsWith('stroke,batch,coalesced,x,y,pressure'));

    // Ring buffer capping at maxSamples = 20
    for (let i = 0; i < 25; i++) {
      recordDiagSample({ strokeId: sId, batchIdx: 2, rawX: i * 2, rawY: 0, pressure: 0.3, timeStamp: 200 + i * 8 });
    }
    assert.equal(getInputDiagSummary().sampleCount, 20);

    stopInputDiag();
    clearInputDiag();
    assert.equal(isInputDiagRecording(), false);
    assert.equal(getInputDiagSummary().sampleCount, 0);
  });
});
