import { DiagnosticTimeline } from './diagnostic-timeline.js';

// One row per live overlay update. Times share the performance.now() origin.
// Prediction can run before or after a flush, so its CPU cost is independent.
const fields = ['eventMs', 'strokeId', 'batchId', 'rawUpdate', 'points',
  'inputMs', 'captureMs', 'bufferMs', 'preprocessMs', 'filterMs', 'renderMs', 'softwareMs',
  'oldestSampleMs', 'drawGapMs'];
const round = value => Math.round(value * 1000) / 1000;

class TimingRing {
  constructor(capacity, columns = 1) {
    this.capacity = capacity;
    this.columns = columns;
    this.data = new Float64Array(capacity * columns);
    this.total = 0;
  }
  write(value) {
    const offset = (this.total++ % this.capacity) * this.columns;
    this.data[offset] = value;
    return offset;
  }
  read(column = 0, limit = this.capacity) {
    const n = Math.min(limit, this.total, this.capacity);
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = this.data[((this.total - n + i) % this.capacity) * this.columns + column];
    }
    return out;
  }
}

function stats(values) {
  if (!values.length) return null;
  values.sort();
  let sum = 0;
  for (const value of values) sum += value;
  const n = values.length;
  return {
    count: n, mean: round(sum / n),
    median: round((values[(n - 1) >> 1] + values[n >> 1]) / 2),
    p95: round(values[Math.ceil(n * 0.95) - 1]), max: round(values[n - 1])
  };
}

export class InkPerformance {
  constructor(capacity = 16384) {
    this.updates = new TimingRing(capacity, fields.length);
    this.predictions = new TimingRing(capacity);
    this.frames = new TimingRing(capacity);
    this.sampleIntervals = new TimingRing(capacity);
    this.clear();
  }

  clear() {
    this.updates.total = this.predictions.total = this.frames.total = this.sampleIntervals.total = 0;
    this.skipped = this.invalid = 0;
    this.cacheMiB = this.peakCacheMiB = null;
    this.context = {};
    this.memory = { samples: [], surfaces: {}, window: {
      expanded: 0, compacted: 0, warmMs: 0, releaseMs: 0, skippedPendingOrUnsaved: 0, skippedMismatch: 0
    } };
    this.timeline = new DiagnosticTimeline();
    this.resetPending();
  }

  recordSurface(key) {
    const counters = this.memory.surfaces;
    counters[key] = (counters[key] || 0) + 1;
  }

  resetPending(pointerDownAt = null) {
    this.downAt = Number.isFinite(pointerDownAt) ? pointerDownAt : null;
    this.lastCallback = this.downAt;
    this.drawsAtCallback = this.updates.total;
    this.received = this.lastFrame = this.lastSample = null;
    this.oldest = Infinity;
    this.lastDraw = null;
  }

  // Only actual DOM timestamps, never the interpolated points used by filters.
  penSample(time) {
    if (!Number.isFinite(time) || time <= 0) return;
    const dt = time - this.lastSample;
    if (this.lastSample !== null && dt > 0 && dt < 200) this.sampleIntervals.write(dt);
    this.lastSample = time;
  }

  // The rAF timestamp and actual callback entry can diverge. Neither tells
  // us when a particular canvas command reached the physical display.
  frame(time, drawing, callbackAt = time) {
    if (!drawing) {
      this.lastCallback = this.lastFrame = this.downAt = null;
      this.drawsAtCallback = this.updates.total;
      return;
    }
    const gap = this.lastFrame === null ? null : time - this.lastFrame;
    const elapsed = this.lastCallback === null ? null : callbackAt - this.lastCallback;
    if (gap > 0) this.frames.write(gap);
    if (gap >= 50 || elapsed >= 50) {
      const type = gap === null ? 'firstFrameDelay' : gap >= 50 ? 'frameGap' : 'callbackGap';
      this.timeline.event(type, time, {
        strokeId: this.timeline.activeStroke?.strokeId,
        tool: this.timeline.activeStroke?.tool,
        gapMs: gap === null ? null : round(gap),
        callbackAtMs: round(callbackAt),
        callbackGapMs: elapsed === null ? null : round(elapsed),
        fromDownMs: this.downAt === null ? null : round(callbackAt - this.downAt),
        drawsSinceCallback: this.updates.total - this.drawsAtCallback
      });
    }
    this.lastFrame = time;
    this.lastCallback = callbackAt;
    this.drawsAtCallback = this.updates.total;
  }

  cache(pixels) {
    this.cacheMiB = round(pixels * 4 / 1048576);
    this.peakCacheMiB = Math.max(this.peakCacheMiB || 0, this.cacheMiB);
  }

  queue(eventTime, received, captured, strokeId, batchId, rawUpdate, oldestSample = eventTime) {
    if (this.strokeId !== strokeId) {
      this.oldest = Infinity;
      this.lastDraw = null;
    }
    this.received = null;
    if (!(eventTime > 0 && eventTime <= received && received <= captured && Number.isFinite(captured))) {
      this.invalid++;
      this.oldest = Infinity;
      return;
    }
    // More than one dispatched move can feed a single rAF flush.
    if (oldestSample > 0 && oldestSample <= received) this.oldest = Math.min(this.oldest, oldestSample);
    this.eventTime = eventTime;
    this.received = received;
    this.captured = captured;
    this.strokeId = strokeId;
    this.batchId = batchId;
    this.rawUpdate = rawUpdate;
    const stroke = this.timeline.activeStroke;
    if (stroke && stroke.strokeId === strokeId) {
      if (rawUpdate) stroke.rawBatches++;
      else stroke.moveBatches++;
    }
  }

  finish(start, filteredFrom, renderFrom, end, points, drawn) {
    const received = this.received;
    const oldest = this.oldest;
    this.oldest = Infinity;
    this.received = null;
    if (received === null) return;
    if (!drawn) {
      this.skipped++;
      return;
    }
    if (!(this.captured <= start && start <= filteredFrom && filteredFrom <= renderFrom &&
        renderFrom <= end && Number.isFinite(end))) {
      this.invalid++;
      return;
    }
    const offset = this.updates.write(this.eventTime);
    const data = this.updates.data;
    data[offset + 1] = this.strokeId;
    data[offset + 2] = this.batchId;
    data[offset + 3] = this.rawUpdate ? 1 : 0;
    data[offset + 4] = points;
    data[offset + 5] = received - this.eventTime;
    data[offset + 6] = this.captured - received;
    data[offset + 7] = start - this.captured;
    data[offset + 8] = filteredFrom - start;
    data[offset + 9] = renderFrom - filteredFrom;
    data[offset + 10] = end - renderFrom;
    data[offset + 11] = end - this.eventTime;
    const age = Number.isFinite(oldest) ? end - oldest : NaN;
    const gap = this.lastDraw === null ? NaN : end - this.lastDraw;
    data[offset + 12] = age;
    data[offset + 13] = gap;
    this.lastDraw = end;
    if (age >= 50 || gap >= 50 || end - this.eventTime >= 50) {
      this.timeline.event('slowUpdate', end, {
        strokeId: this.strokeId, batchId: this.batchId, points,
        tool: this.timeline.activeStroke?.tool, settingsId: this.timeline.current?.id,
        oldestSampleMs: round(age), drawGapMs: round(gap), softwareMs: round(end - this.eventTime)
      });
    }
    const recovery = this.timeline.recovery;
    if (recovery && recovery.strokeId === this.strokeId && !recovery.firstDraw) {
      recovery.firstDraw = true;
      this.timeline.event('resumeFirstMove', end, {
        strokeId: this.strokeId, source: recovery.source,
        elapsedMs: round(end - recovery.start), inputMs: round(received - this.eventTime),
        softwareMs: round(end - this.eventTime)
      });
    }
  }

  summary(limit = this.updates.capacity) {
    const result = {};
    for (let i = 5; i < fields.length; i++) {
      const values = this.updates.read(i, limit);
      result[fields[i]] = stats(i < 12 ? values : values.filter(Number.isFinite));
    }
    result.predictionMs = stats(this.predictions.read(0, limit));
    const intervals = this.frames.read(0, limit);
    result.frameMs = stats(intervals);
    result.fps = result.frameMs?.mean ? round(1000 / result.frameMs.mean) : null;
    const samples = stats(this.sampleIntervals.read(0, limit));
    result.penHz = samples?.median ? round(1000 / samples.median) : null;
    // Estimate callback gaps relative to the observed fast quartile, not a fixed 60 Hz.
    const period = intervals.length >= 10 ? intervals[Math.floor(intervals.length / 4)] : null;
    result.framePeriodMs = period ? round(period) : null;
    result.estimatedMissedFrames = null;
    if (period) {
      let missed = 0;
      for (const dt of intervals) missed += Math.max(0, Math.round(dt / period) - 1);
      result.estimatedMissedFrames = missed;
    }
    return { ...result, cacheMiB: this.cacheMiB, peakCacheMiB: this.peakCacheMiB };
  }

  snapshot() {
    const { capacity, total, data } = this.updates;
    const rows = [];
    for (let i = Math.max(0, total - capacity); i < total; i++) {
      const offset = (i % capacity) * fields.length;
      rows.push(fields.map((_, col) => Number.isFinite(data[offset + col]) ? round(data[offset + col]) : null));
    }
    return {
      memory: structuredClone(this.memory),
      timeline: this.timeline.snapshot(),
      context: { ...this.context }, capacity, totalUpdates: total,
      skippedWithoutDraw: this.skipped, invalidTimestamps: this.invalid,
      definition: 'softwareMs starts at the latest dispatched move. oldestSampleMs starts at the oldest valid original sample in this flush. drawGapMs is the interval between consecutive live draws of the same stroke, including pauses. All end at canvas command completion, excluding GPU/display. Prediction timed independently.',
      summary: this.summary(), columns: fields.slice(), rows,
      frameIntervalsMs: Array.from(this.frames.read(), round),
      predictionCallsMs: Array.from(this.predictions.read(), round)
    };
  }
}
