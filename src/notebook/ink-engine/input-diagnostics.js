/**
 * @module notebook/ink-engine/input-diagnostics
 *
 * Lightweight, zero-overhead (when inactive) ring buffer logger for raw stylus
 * input diagnostics (e.g. iPad Pro + matte film artifact capture).
 *
 * Pure module: zero DOM dependencies so it can be unit-tested in Node.
 */

import { strokePointCount } from '../../shared/persistence/stroke-points.js';
import { InkPerformance } from './ink-performance.js';

let timing = null;
let stopLongTasks = null;
let stopLoaf = null;

// The browser delivers entries asynchronously. Keep original start times, never
// attribute them to the stroke active at callback time or store page metadata.
function observeLongTasks(timeline) {
  const Observer = globalThis.PerformanceObserver;
  if (!Observer?.supportedEntryTypes?.includes('longtask')) return null;
  const since = performance.now();
  let active = true;
  function collect(entries) {
    if (!active) return;
    for (const entry of entries) {
      if (entry.startTime >= since) timeline.event('longTask', entry.startTime, { durationMs: entry.duration });
    }
  }
  try {
    const observer = new Observer(list => collect(list.getEntries()));
    observer.observe({ type: 'longtask' });
    timeline.longTasksSupported = true;
    return () => {
      collect(observer.takeRecords());
      active = false;
      observer.disconnect();
    };
  } catch {
    return null;
  }
}

function observeLongAnimationFrames(timeline) {
  const Observer = globalThis.PerformanceObserver;
  if (!Observer?.supportedEntryTypes?.includes('long-animation-frame')) return null;
  const since = performance.now();
  const round = value => Math.round(value * 1000) / 1000;
  let active = true;
  function collect(entries) {
    if (!active) return;
    for (const entry of entries) {
      if (entry.startTime < since) continue;
      const scripts = Array.isArray(entry.scripts) ? entry.scripts : null;
      let maxScriptMs = 0;
      if (scripts) {
        for (let i = 0; i < scripts.length; i++) {
          const d = scripts[i]?.duration;
          if (Number.isFinite(d) && d > maxScriptMs) maxScriptMs = d;
        }
      }
      const renderStart = Number.isFinite(entry.renderStart) && entry.renderStart > 0 ? entry.renderStart : 0;
      const styleStart = Number.isFinite(entry.styleAndLayoutStart) && entry.styleAndLayoutStart > 0 ? entry.styleAndLayoutStart : 0;
      const endTime = entry.startTime + (entry.duration || 0);
      timeline.event('loaf', entry.startTime, {
        durationMs: round(entry.duration || 0),
        blockingMs: round(entry.blockingDuration || 0),
        renderMs: renderStart > 0 ? round(Math.max(0, endTime - renderStart)) : 0,
        styleMs: styleStart > 0 ? round(Math.max(0, endTime - styleStart)) : 0,
        scriptCount: scripts ? scripts.length : 0,
        maxScriptMs: round(maxScriptMs)
      });
    }
  }
  try {
    const observer = new Observer(list => collect(list.getEntries()));
    observer.observe({ type: 'long-animation-frame' });
    timeline.longAnimationFramesSupported = true;
    return () => {
      collect(observer.takeRecords());
      active = false;
      observer.disconnect();
    };
  } catch {
    return null;
  }
}

export function activeInkTiming() {
  return _recording ? timing : null;
}

export function getInkPerformanceSummary(limit) {
  return timing?.summary(limit) ?? null;
}

export const DEFAULT_MAX_DIAG_SAMPLES = 600;
const DEFAULT_MAX_DIAG_BATCHES = 240;

let _recording = false;
let _maxSamples = DEFAULT_MAX_DIAG_SAMPLES;
let _samples = [];
let sampleCursor = 0;
let batchCursor = 0;
function ordered(items, cursor) {
  return cursor ? items.slice(cursor).concat(items.slice(0, cursor)) : items.slice();
}
let _batches = [];
let _strokes = [];
let _activeStrokeId = 0;
let _nextStrokeId = 1;
let _batchCounter = 0;
const _onChangeListeners = new Set();

function _notifyChange(reason = 'stroke') {
  for (const fn of _onChangeListeners) {
    try {
      fn(getDiagStatus(), reason);
    } catch {
      // ignore listener errors
    }
  }
}

export function onInputDiagChange(listener) {
  if (typeof listener !== 'function') return () => {};
  _onChangeListeners.add(listener);
  return () => _onChangeListeners.delete(listener);
}

export function isInputDiagRecording() {
  return _recording;
}

export function getDiagStatus() {
  return {
    recording: _recording,
    sampleCount: _samples.length,
    batchCount: _batches.length,
    strokeCount: _strokes.length,
    maxSamples: _maxSamples
  };
}

export function startInputDiag({ maxSamples = DEFAULT_MAX_DIAG_SAMPLES, clear = true } = {}) {
  const safeMax = Number.isFinite(maxSamples) && maxSamples >= 16 ? Math.floor(maxSamples) : DEFAULT_MAX_DIAG_SAMPLES;
  if (clear) clearInputDiag();
  if (safeMax !== _maxSamples) {
    _samples = ordered(_samples, sampleCursor).slice(-safeMax);
    sampleCursor = 0;
    _maxSamples = safeMax;
  }
  timing ??= new InkPerformance();
  timing.resetPending();
  _recording = true;
  stopLongTasks ??= observeLongTasks(timing.timeline);
  stopLoaf ??= observeLongAnimationFrames(timing.timeline);
  _notifyChange(timing.timeline.sequence ? 'resume' : 'start');
  return getDiagStatus();
}

export function stopInputDiag() {
  stopLongTasks?.();
  stopLongTasks = null;
  stopLoaf?.();
  stopLoaf = null;
  timing?.resetPending();
  timing?.timeline.pause();
  _recording = false;
  _notifyChange();
  return getDiagStatus();
}

export function clearInputDiag() {
  sampleCursor = batchCursor = 0;
  if (_recording) {
    stopLongTasks?.();
    stopLoaf?.();
    timing.clear();
    stopLongTasks = observeLongTasks(timing.timeline);
    stopLoaf = observeLongAnimationFrames(timing.timeline);
  } else timing = null;
  _samples = [];
  _batches = [];
  _strokes = [];
  _activeStrokeId = 0;
  _batchCounter = 0;
  _notifyChange('clear');
}

// Only call on the current, already materialized page at gesture start.
export function getDiagnosticPageStats(page) {
  const strokes = page.strokes || [];
  let points = 0;
  for (const stroke of strokes) points += strokePointCount(stroke);
  return { index: page.index, strokes: strokes.length, points, textBoxes: page.textBoxes?.length || 0 };
}

export function recordDiagStrokeStart(meta = null) {
  if (!_recording) return 0;
  timing.resetPending(meta?.pointerDownAt);
  const strokeId = _nextStrokeId++;
  _activeStrokeId = strokeId;
  _batchCounter = 0;
  _strokes.push({
    strokeId,
    tool: meta?.tool || '',
    pointerType: meta?.pointerType || '',
    platform: meta?.platform || '',
    scale: Number.isFinite(meta?.scale) ? Math.round(meta.scale * 1000) / 1000 : 1,
    smoothing: Number.isFinite(meta?.smoothing) ? Math.round(meta.smoothing * 1000) / 1000 : 0,
    pressureSmoothing: Number.isFinite(meta?.pressureSmoothing) ? Math.round(meta.pressureSmoothing * 1000) / 1000 : 0,
    coordSpace: meta?.coordSpace || 'page',
    startTs: Number.isFinite(meta?.timeStamp) ? meta.timeStamp : 0,
    endPointCount: 0,
    pipeline: meta?.pipeline ? {
      useLegacyLiveFilters: Boolean(meta.pipeline.useLegacyLiveFilters),
      enableCentroidMerge: Boolean(meta.pipeline.enableCentroidMerge),
      enableLiveFoldbackGuard: Boolean(meta.pipeline.enableLiveFoldbackGuard),
      enableLandingFix: Boolean(meta.pipeline.enableLandingFix),
      enableDedup: Boolean(meta.pipeline.enableDedup),
      enableBaseMicroJitterFilter: Boolean(meta.pipeline.enableBaseMicroJitterFilter),
      enableDiagonalWobbleFilter: Boolean(meta.pipeline.enableDiagonalWobbleFilter),
      enableWidthSmoothing: Boolean(meta.pipeline.enableWidthSmoothing),
      enableSpeedWidthModulation: meta.pipeline.enableSpeedWidthModulation !== false,
      enableDirectionalNib: meta.pipeline.enableDirectionalNib !== false,
      enableLivePenTailRedraw: Boolean(meta.pipeline.enableLivePenTailRedraw),
      enableExtendedFoldbackGuard: Boolean(meta.pipeline.enableExtendedFoldbackGuard),
      inkFillMode: meta.pipeline.inkFillMode || (meta.pipeline.useQuadCircleFill === false ? 'continuous' : 'quadCircle'),
      useQuadCircleFill: meta.pipeline.inkFillMode
        ? meta.pipeline.inkFillMode === 'quadCircle'
        : meta.pipeline.useQuadCircleFill !== false
    } : null
  });
  const stroke = _strokes.at(-1);
  if (meta?.page) stroke.page = getDiagnosticPageStats(meta.page);
  timing.timeline.beginStroke(stroke, meta?.pointerDownAt);
  if (_strokes.length > 40) _strokes.shift();
  _notifyChange();
  return strokeId;
}

export function nextDiagBatchIndex() {
  if (!_recording) return 0;
  return ++_batchCounter;
}

export function recordDiagSample(sample) {
  if (!_recording || !sample) return;
  const index = _samples.length < _maxSamples ? _samples.length : sampleCursor;
  if (_samples.length === _maxSamples) sampleCursor = (sampleCursor + 1) % _maxSamples;
  const entry = _samples[index] ??= {};
  entry.s = sample.strokeId || _activeStrokeId;
  entry.b = sample.batchIdx || _batchCounter;
  entry.c = Number.isFinite(sample.coalescedCount) ? sample.coalescedCount : 1;
  entry.x = rounded(sample.rawX, 1000);
  entry.y = rounded(sample.rawY, 1000);
  entry.p = rounded(sample.pressure, 10000);
  entry.tx = rounded(sample.tiltX, 100);
  entry.ty = rounded(sample.tiltY, 100);
  entry.t = rounded(sample.timeStamp, 100);
  entry.fb = sample.isFallback ? 1 : 0;
  entry.pt = sample.pointerType || '';
  entry.tw = Number.isFinite(sample.twist) && sample.twist !== 0 ? rounded(sample.twist, 10) : undefined;
}

function rounded(value, factor) {
  return Number.isFinite(value) ? Math.round(value * factor) / factor : 0;
}

export function recordDiagBatchSummary({
  strokeId = _activeStrokeId,
  batchIdx = _batchCounter,
  rawCount = 0,
  afterPreprocessCount = 0,
  minDist = 0,
  reboundDist = 0
} = {}) {
  if (!_recording) return;
  const index = _batches.length < DEFAULT_MAX_DIAG_BATCHES ? _batches.length : batchCursor;
  if (_batches.length === DEFAULT_MAX_DIAG_BATCHES) batchCursor = (batchCursor + 1) % DEFAULT_MAX_DIAG_BATCHES;
  _batches[index] = {
    s: strokeId || _activeStrokeId,
    b: batchIdx,
    raw: rawCount,
    kept: afterPreprocessCount,
    drop: Math.max(0, rawCount - afterPreprocessCount),
    md: Math.round((minDist || 0) * 1000) / 1000,
    rd: Math.round((reboundDist || 0) * 1000) / 1000
  };
}

export function recordDiagStrokeEnd({ strokeId = _activeStrokeId, pointCount = 0, outcome = null } = {}) {
  if (!_recording) return;
  timing.resetPending();
  const targetId = strokeId || _activeStrokeId;
  for (let i = _strokes.length - 1; i >= 0; i--) {
    if (_strokes[i].strokeId === targetId) {
      _strokes[i].endPointCount = pointCount;
      if (outcome) _strokes[i].outcome = outcome;
      break;
    }
  }
  _activeStrokeId = 0;
  timing.timeline.activeStroke = null;
  _notifyChange();
}

function _quantile(sorted, q) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

export function getInputDiagSummary() {
  const n = _samples.length;
  const dts = [];
  const steps = [];
  const pressures = [];
  let flatTimestampCount = 0;
  let tsPairs = 0;
  let reversalsCount = 0;
  let fallbackPressureCount = 0;
  let zeroStepCount = 0;

  let prev = null;
  let prevDx = 0;
  let prevDy = 0;
  let prevLen = 0;

  for (let i = 0; i < n; i++) {
    const cur = _samples[(i + sampleCursor) % n];
    if (cur.fb) fallbackPressureCount++;
    if (cur.p > 0) pressures.push(cur.p);

    if (prev && prev.s === cur.s) {
      if (cur.t > 0 && prev.t > 0) {
        tsPairs++;
        const dt = cur.t - prev.t;
        if (dt <= 0.001) {
          flatTimestampCount++;
        } else if (dt < 200) {
          dts.push(dt);
        }
      }
      const dx = cur.x - prev.x;
      const dy = cur.y - prev.y;
      const step = Math.hypot(dx, dy);
      if (step < 1e-4) {
        zeroStepCount++;
      } else {
        steps.push(step);
        if (prevLen > 1e-4) {
          const dot = (prevDx * dx + prevDy * dy) / (prevLen * step);
          if (dot < -0.35) reversalsCount++;
        }
        prevDx = dx;
        prevDy = dy;
        prevLen = step;
      }
    } else {
      prevDx = 0;
      prevDy = 0;
      prevLen = 0;
    }
    prev = cur;
  }

  dts.sort((a, b) => a - b);
  steps.sort((a, b) => a - b);
  pressures.sort((a, b) => a - b);

  let pressureSum = 0;
  for (let i = 0; i < pressures.length; i++) pressureSum += pressures[i];
  const pressureMean = pressures.length ? pressureSum / pressures.length : 0;
  let pressureVarSum = 0;
  for (let i = 0; i < pressures.length; i++) {
    const d = pressures[i] - pressureMean;
    pressureVarSum += d * d;
  }
  const pressureStdDev = pressures.length ? Math.sqrt(pressureVarSum / pressures.length) : 0;

  let stepSum = 0;
  for (let i = 0; i < steps.length; i++) stepSum += steps[i];
  const meanStepPx = steps.length ? stepSum / steps.length : 0;

  let preprocessDroppedCount = 0;
  let preprocessRawCount = 0;
  for (let i = 0; i < _batches.length; i++) {
    preprocessRawCount += _batches[i].raw;
    preprocessDroppedCount += _batches[i].drop;
  }

  const r3 = (v) => Math.round(v * 1000) / 1000;
  return {
    recording: _recording,
    eraserBatches: timing?.timeline.eraserBatches || 0,
    strokeCount: _strokes.length,
    sampleCount: n,
    batchCount: _batches.length,
    flatTimestampCount,
    flatTimestampRatio: tsPairs > 0 ? r3(flatTimestampCount / tsPairs) : 0,
    dtMedianMs: r3(_quantile(dts, 0.5)),
    dtP95Ms: r3(_quantile(dts, 0.95)),
    minStepPx: steps.length ? r3(steps[0]) : 0,
    meanStepPx: r3(meanStepPx),
    zeroStepCount,
    reversalsCount,
    pressureMin: pressures.length ? r3(pressures[0]) : 0,
    pressureMax: pressures.length ? r3(pressures[pressures.length - 1]) : 0,
    pressureStdDev: r3(pressureStdDev),
    fallbackPressureCount,
    preprocessRawCount,
    preprocessDroppedCount
  };
}

export function getInputDiagSnapshot() {
  return {
    version: 3,
    performance: timing?.snapshot() ?? null,
    summary: getInputDiagSummary(),
    strokes: _strokes.map(stroke => ({ ...stroke })),
    batches: ordered(_batches, batchCursor),
    samples: ordered(_samples, sampleCursor).map(entry => ({ ...entry }))
  };
}

export function exportInputDiagJSON({ pretty = false } = {}) {
  return JSON.stringify(getInputDiagSnapshot(), null, pretty ? 2 : 0);
}

export function exportInputDiagCSV() {
  const header = 'stroke,batch,coalesced,x,y,pressure,tiltX,tiltY,twist,timeStamp,fallback,pointerType';
  const lines = [header];
  for (let i = 0; i < _samples.length; i++) {
    const r = _samples[(i + sampleCursor) % _samples.length];
    lines.push([
      r.s,
      r.b,
      r.c,
      r.x,
      r.y,
      r.p,
      r.tx,
      r.ty,
      r.tw ?? 0,
      r.t,
      r.fb,
      r.pt
    ].join(','));
  }
  return lines.join('\n');
}

export function createInputDiagGlobalApi() {
  return {
    start: startInputDiag,
    stop: stopInputDiag,
    clear: clearInputDiag,
    isRecording: isInputDiagRecording,
    status: getDiagStatus,
    summary: getInputDiagSummary,
    performance: getInkPerformanceSummary,
    snapshot: getInputDiagSnapshot,
    exportJSON: exportInputDiagJSON,
    exportCSV: exportInputDiagCSV
  };
}
