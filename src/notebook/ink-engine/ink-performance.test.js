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
    assert.deepEqual(snap.rows, [[100, 1, 2, 0, 5, 3, 1, 6, 1, 2, 4, 17, 27, null]]);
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


describe('diagnostic timeline', () => {
  it('associates actual input, erasure and recovery frames with a stable settings snapshot', () => {
    const clock = new InkPerformance();
    const log = clock.timeline;
    const cfg = { app: { inkPipeline: { enableDedup: true } } };
    log.configure('start', cfg);
    cfg.app.inkPipeline.enableDedup = false;
    log.beginErase({ mode: 'stroke' });
    log.eraseBatch(1, null, 2, 0, 1);
    log.eraseBatch(2, 3, 5, 1, 2, { transientInkDraws: 4, pencilDraws: 2, pencilRedrawMs: 1.23456 });
    log.endErase(true);
    const stroke = { strokeId: 7 };
    log.beginStroke(stroke);
    clock.queue(5, 6, 7, 7, 1, true);
    clock.queue(8, 9, 10, 7, 2, false);
    assert.equal(stroke.rawBatches, 1);
    assert.equal(stroke.moveBatches, 1);
    assert.ok(stroke.afterEraseMs >= 0);
    const start = log.recovery.start;
    log.recoveryFrame(start + 16);
    log.recoveryFrame(start + 501);
    log.recoveryFrame(start + 601);
    assert.equal(log.recovery, null);
    log.configure('settings', cfg);
    const next = { strokeId: 8 };
    log.beginStroke(next);
    assert.equal(next.afterEraseMs, undefined);
    assert.equal(stroke.settingsId, 1);
    assert.equal(next.settingsId, 2);
    const { settings, events, omittedEvents } = log.snapshot();
    assert.equal(omittedEvents, 0);
    assert.deepEqual(settings.map(x => x.app.inkPipeline.enableDedup), [true, false]);
    assert.deepEqual(events.filter(x => x.type === 'resumeFrame').map(e => e.gapMs), [16, 485]);
    const [idle, changed] = events.filter(x => x.type === 'eraseBatch');
    assert.equal(idle.redrawMs, 0);
    assert.equal(idle.pencilDraws, 0);
    assert.equal(changed.pencilDraws, 2);
    assert.equal(changed.transientInkDraws, 4);
    assert.equal(changed.pencilRedrawMs, 1.235);
    log.endErase(true);
    log.pause();
    const resumed = { strokeId: 9 };
    log.beginStroke(resumed);
    assert.equal(resumed.afterEraseMs, undefined);
    clock.clear();
    assert.equal(clock.timeline.snapshot().settings.length, 0);
  });

  it('bounds events while keeping settings for retained strokes after slider changes', () => {
    const log = new InkPerformance().timeline;
    log.configure('start', { app: { widthSmoothingStrength: 35 } });
    log.beginStroke({ strokeId: 1 });
    for (let i = 0; i < 4200; i++) {
      log.configure('toolbar', { width: i });
      log.event('test', i);
    }
    const { settings, events, omittedEvents } = log.snapshot();
    assert.equal(settings.length, 129);
    assert.equal(settings[0].id, 1);
    assert.equal(events.length, 4096);
    assert.equal(omittedEvents, 104);
    assert.equal(events[0].atMs, 104);
    assert.equal(events.at(-1).atMs, 4199);
  });
});

it('separates scribble preview, release and first live update after a deletion', () => {
  const clock = new InkPerformance();
  const log = clock.timeline;
  const start = performance.now();
  log.scribblePreview(start, start, start, 8, true, 80, 1, 1);
  log.scribbleEnd(start, start, 8, 100, 1, {
    started: 120, ended: 129, pass: 'partial', redrawPixels: 2000, inkMs: 3.75
  });
  log.beginStroke({ strokeId: 9 });
  const now = log.recovery.start;
  for (let i = 1; i <= 2; i++) {
    clock.queue(now + i, now + i + 1, now + i + 2, 9, i, false);
    clock.finish(now + 4, now + 5, now + 6, now + 7, 1, true);
  }
  const events = log.snapshot().events;
  assert.deepEqual(events.map(x => x.type), ['scribbleRecognized','scribbleEnd','resumeInk','resumeFirstMove']);
  assert.equal(events[1].redrawMs, 9);
  assert.equal(events[1].redrawPixels, 2000);
  assert.equal(events[3].source, 'scribble');
  assert.equal(events[3].softwareMs, 6);
  log.scribbleEnd(start, start, 9, 40, 0, null);
  log.beginStroke({ strokeId: 10 });
  assert.equal(log.recovery, null);
});

it('separates coalesced age, last event latency and gaps without counting pen lifts', () => {
  const clock = new InkPerformance(5);
  clock.queue(100, 101, 102, 27, 1, false, 95);
  clock.finish(103, 104, 105, 108, 4, true);
  clock.queue(230, 231, 232, 27, 2, false, 109);
  clock.queue(590, 593, 595, 27, 3, false, 235);
  clock.finish(596, 597, 598, 602, 121, true);
  clock.resetPending();
  clock.queue(1000, 1001, 1002, 28, 1, true, Infinity);
  clock.finish(1003, 1004, 1005, 1006, 1, true);
  clock.frame(1030, true);
  clock.frame(1130, true);
  const { rows, summary, timeline } = clock.snapshot();
  assert.deepEqual(rows[1].slice(11), [12, 493, 494]);
  assert.deepEqual(rows[2].slice(12), [null, null]);
  assert.equal(summary.drawGapMs.count, 1);
  assert.equal(summary.oldestSampleMs.count, 2);
  assert.deepEqual(timeline.events.map(x => x.type), ['slowUpdate', 'frameGap']);
});

it('collects long tasks only while recording and drains the observer on stop', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'PerformanceObserver');
  const listeners = [];
  let disconnected = 0;
  class Observer {
    static supportedEntryTypes = ['longtask'];
    constructor(callback) { listeners.push(callback); }
    observe() {}
    takeRecords() { return [{ startTime: performance.now(), duration: 78 }]; }
    disconnect() { disconnected++; }
  }
  Object.defineProperty(globalThis, 'PerformanceObserver', { value: Observer, configurable: true });
  try {
    startInputDiag();
    clearInputDiag();
    listeners[0]({ getEntries: () => [{ startTime: performance.now(), duration: 99 }] });
    stopInputDiag();
    listeners[1]({ getEntries: () => [{ startTime: performance.now(), duration: 100 }] });
    const { timeline } = getInputDiagSnapshot().performance;
    assert.equal(timeline.longTasksSupported, true);
    assert.deepEqual(timeline.events.map(e => e.durationMs), [78]);
    assert.equal(disconnected, 2);
  } finally {
    stopInputDiag();
    clearInputDiag();
    if (previous) Object.defineProperty(globalThis, 'PerformanceObserver', previous);
    else delete globalThis.PerformanceObserver;
  }
});

it('separates frame timestamps, callback entry and raw draws without counting lifted time', () => {
  const clock = new InkPerformance(2);
  clock.resetPending(100);
  clock.timeline.beginStroke({ strokeId: 48, tool: 'pencil' });
  clock.frame(103, true, 165);
  for (let i = 0; i < 81; i++) {
    const t = 166 + i * 5;
    clock.queue(t, t, t, 48, i, true, t);
    clock.finish(t, t, t, t + 1, 1, true);
  }
  clock.frame(571, true, 575);
  clock.frame(588, true, 654);
  clock.frame(700, false, 710);
  clock.frame(9000, true, 9001);
  const snap = clock.snapshot();
  const events = snap.timeline.events;
  assert.deepEqual(events.map(x => x.type), ['firstFrameDelay', 'frameGap', 'callbackGap']);
  assert.equal(events[0].callbackGapMs, 65);
  assert.equal(events[1].gapMs, 468);
  assert.equal(events[1].callbackGapMs, 410);
  assert.equal(events[1].fromDownMs, 475);
  assert.equal(events[1].drawsSinceCallback, 81);
  assert.equal(events[2].drawsSinceCallback, 0);
  assert.deepEqual(snap.frameIntervalsMs, [468, 17]);
});

it('tracks eraser cursor frame, first move, throttled ignored moves and summary timings', () => {
  const log = new InkPerformance().timeline;
  log.configure('start', { app: { tool: 'eraser' } });
  log.beginErase({ mode: 'stroke', pointerType: 'eraser', cursorWasVisible: false, recovered: false });
  const t0 = log.eraser.startMs;
  log.eraseIgnoredMove(t0 + 5, { reason: 'no-recovery-button32', buttons: 32 });
  log.eraseIgnoredMove(t0 + 20, { reason: 'no-recovery-button32', buttons: 32 });
  log.eraseIgnoredMove(t0 + 50, { reason: 'viewport-gesture', buttons: 32 });
  log.eraseCursorFrame(t0 + 18, { reason: 'down', wasVisible: false, rafWaitMs: 18 });
  log.eraseFirstMove(t0 + 25, { eventDtMs: 25, distPx: 12.5, cursorVisible: true });
  log.eraseBatch(t0 + 26, null, 3, 0, 1, null, { distPx: 12.5 });
  log.eraseBatch(t0 + 42, t0 + 43, 4, 2, 2, { pass: 'partial' }, { distPx: 20 });
  log.endErase(true, { reason: 'pointerup', workerActive: null });

  const { events } = log.snapshot();
  const startEv = events.find(e => e.type === 'eraseStart');
  assert.equal(startEv.cursorWasVisible, false);
  assert.equal('_batches' in startEv, false);
  assert.equal('_lastIgnoredAt' in startEv, false);

  const ignored = events.filter(e => e.type === 'eraseIgnoredMove');
  assert.equal(ignored.length, 2);
  assert.equal(ignored[0].reason, 'no-recovery-button32');
  assert.equal(ignored[1].reason, 'viewport-gesture');

  const cursorEv = events.find(e => e.type === 'eraserCursorFrame');
  assert.equal(cursorEv.reason, 'down');
  assert.equal(cursorEv.fromDownMs, 18);

  const firstMove = events.find(e => e.type === 'eraseFirstMove');
  assert.equal(firstMove.fromDownMs, 25);
  assert.equal(firstMove.distPx, 12.5);

  const batches = events.filter(e => e.type === 'eraseBatch');
  assert.deepEqual(batches.map(b => b.batchIdx), [0, 1]);
  assert.equal(batches[1].distPx, 20);

  const endEv = events.find(e => e.type === 'eraseEnd');
  assert.equal(endEv.modified, true);
  assert.equal(endEv.reason, 'pointerup');
  assert.equal(endEv.batches, 2);
  assert.equal(endEv.totalChanged, 2);
  assert.equal(endEv.firstCursorMs, 18);
  assert.equal(endEv.firstMoveMs, 25);
  assert.equal(endEv.firstHitMs, 42);
  assert.ok(endEv.durationMs >= 0);
});

it('tracks scroll, pan and zoom viewport gestures with gaps, fps and flush on snapshot', () => {
  const clock = new InkPerformance();
  const log = clock.timeline;
  log.noteViewportTransform(100, 'wheel', { x: 0, y: 0, scale: 1 });
  log.noteViewportTransform(116, 'wheel', { x: 0, y: -40, scale: 1 });
  log.noteViewportTransform(186, 'wheel', { x: 0, y: -120, scale: 1 });
  log.noteViewportTransform(202, 'pinch', { x: 0, y: -120, scale: 1.25 });
  log.noteViewportTransform(252, 'pinch', { x: -10, y: -140, scale: 1.5 });
  const events = log.snapshot().events;
  assert.equal(events.length, 2);
  assert.equal(events[0].type, 'viewportGesture');
  assert.equal(events[0].kind, 'wheel');
  assert.equal(events[0].updates, 3);
  assert.equal(events[0].gaps50ms, 1);
  assert.equal(events[0].maxGapMs, 70);
  assert.equal(events[0].deltaY, -120);
  assert.ok(events[0].avgFps > 0);
  assert.equal(events[1].kind, 'pinch');
  assert.equal(events[1].startScale, 1.25);
  assert.equal(events[1].endScale, 1.5);
  assert.equal(events[1].deltaX, -10);
});

it('collects long-animation-frame entries only while recording with compact numeric fields', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'PerformanceObserver');
  const listeners = new Map();
  let disconnected = 0;
  class Observer {
    static supportedEntryTypes = ['longtask', 'long-animation-frame'];
    constructor(callback) { this._cb = callback; }
    observe({ type }) { listeners.set(type, this._cb); }
    takeRecords() {
      if (listeners.get('long-animation-frame') !== this._cb) return [];
      return [{
        startTime: performance.now(),
        duration: 120,
        blockingDuration: 45,
        renderStart: performance.now() + 30,
        styleAndLayoutStart: performance.now() + 50,
        scripts: [{ duration: 18, sourceURL: 'https://example.invalid/secret.js' }, { duration: 42 }]
      }];
    }
    disconnect() { disconnected++; }
  }
  Object.defineProperty(globalThis, 'PerformanceObserver', { value: Observer, configurable: true });
  try {
    startInputDiag();
    clearInputDiag();
    stopInputDiag();
    const { timeline } = getInputDiagSnapshot().performance;
    assert.equal(timeline.longAnimationFramesSupported, true);
    const loafs = timeline.events.filter(e => e.type === 'loaf');
    assert.equal(loafs.length, 1);
    assert.equal(loafs[0].durationMs, 120);
    assert.equal(loafs[0].blockingMs, 45);
    assert.equal(loafs[0].scriptCount, 2);
    assert.equal(loafs[0].maxScriptMs, 42);
    assert.equal('sourceURL' in loafs[0], false);
    assert.ok(disconnected >= 2);
  } finally {
    stopInputDiag();
    clearInputDiag();
    if (previous) Object.defineProperty(globalThis, 'PerformanceObserver', previous);
    else delete globalThis.PerformanceObserver;
  }
});
