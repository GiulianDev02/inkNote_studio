// All times share the performance.now() origin. Only allocated while recording.
const round = value => Math.round(value * 1000) / 1000;
const LIMIT = 128;
const EVENT_LIMIT = 4096;

function redrawDetails(redraw) {
  return {
    pass: redraw?.pass ?? 'none',
    redrawPixels: redraw?.redrawPixels ?? 0,
    transientInkDraws: redraw?.transientInkDraws ?? 0,
    inkMs: round(redraw?.inkMs ?? 0),
    highlighterMs: round(redraw?.highlighterMs ?? 0),
    pendingDraws: redraw?.pendingDraws ?? 0,
    geometryHits: redraw?.geometryHits ?? 0,
    geometryMisses: redraw?.geometryMisses ?? 0,
    pencilGeometryHits: redraw?.pencilGeometryHits ?? 0,
    pencilDraws: redraw?.pencilDraws ?? 0,
    pencilRedrawMs: round(redraw?.pencilRedrawMs ?? 0)
  };
}

export class DiagnosticTimeline {
  constructor() {
    this.settings = [];
    this.events = [];
    this.cursor = 0;
    this.totalEvents = 0;
    this.longTasksSupported = false;
    this.sequence = 0;
    this.eraserBatches = 0;
    this.strokeSettings = new Map();
    this.pause();
  }

  pause() {
    this.lastErase = null;
    this.recovery = null;
    this.eraser = null;
    this.activeStroke = null;
    this.eraseRedraw = null;
    this.eraseSource = null;
  }

  configure(reason, values) {
    // Capture only at session boundaries and committed changes, never per point.
    const snapshot = JSON.parse(JSON.stringify(values));
    this.current = { id: ++this.sequence, atMs: round(performance.now()), reason, ...snapshot };
    this.settings.push(this.current);
    if (this.settings.length > LIMIT) this.settings.shift();
  }

  event(type, at, fields = {}) {
    this.totalEvents++;
    const index = this.events.length < EVENT_LIMIT ? this.events.length : this.cursor;
    this.events[index] = { type, atMs: round(at), ...fields };
    this.cursor = (index + 1) % EVENT_LIMIT;
  }

  work(type, start, strokeId) {
    this.event(type, start, { strokeId, durationMs: round(performance.now() - start) });
  }

  beginErase(fields) {
    this.recovery = this.lastErase = null;
    this.eraser = { ...fields, settingsId: this.current?.id, startMs: round(performance.now()) };
    this.event('eraseStart', this.eraser.startMs, this.eraser);
  }

  eraseBatch(start, renderStart, candidates, changed, points, redraw = null) {
    const end = performance.now();
    this.eraserBatches++;
    this.event('eraseBatch', start, {
      candidates, changed, points, mode: this.eraser?.mode, settingsId: this.current?.id,
      ...redrawDetails(redraw),
      editMs: round((renderStart ?? end) - start),
      redrawMs: renderStart === null ? 0 : round(end - renderStart)
    });
  }

  scribblePreview(start, hitStart, drawStart, strokeId, first, points, added, targets) {
    this.event(first ? 'scribbleRecognized' : 'scribblePreview', start, {
      strokeId, settingsId: this.current?.id, points, added, targets,
      recognitionMs: first ? round(hitStart - start) : 0,
      hitTestMs: round(drawStart - hitStart), previewMs: round(performance.now() - drawStart)
    });
  }

  scribbleEnd(start, hitsDone, strokeId, points, changed, redraw, historyMs = 0) {
    const now = performance.now();
    this.event('scribbleEnd', start, {
      strokeId, settingsId: this.current?.id, points, changed, ...redrawDetails(redraw),
      hitTestMs: round(hitsDone - start), historyMs: round(historyMs),
      redrawMs: redraw ? round(redraw.ended - redraw.started) : 0,
      durationMs: round(now - start)
    });
    this.recovery = null;
    this.lastErase = changed ? now : null;
    this.eraseSource = 'scribble';
  }

  endErase(modified) {
    this.eraseSource = 'eraser';
    const now = performance.now();
    this.event('eraseEnd', now, { modified });
    this.lastErase = modified ? now : null;
    this.eraser = null;
  }

  beginStroke(stroke, pointerDownAt = null) {
    this.activeStroke = stroke;
    stroke.settingsId = this.current?.id ?? null;
    this.strokeSettings.set(stroke.strokeId, this.current);
    if (this.strokeSettings.size > 40) this.strokeSettings.delete(this.strokeSettings.keys().next().value);
    stroke.rawBatches = stroke.moveBatches = 0;
    if (this.lastErase === null) return;
    const now = Math.max(this.lastErase, pointerDownAt ?? performance.now());
    stroke.afterEraseMs = round(now - this.lastErase);
    this.lastErase = null;
    this.recovery = { start: now, until: now + 500, last: now, strokeId: stroke.strokeId, source: this.eraseSource };
    this.event('resumeInk', now, { source: this.eraseSource, strokeId: stroke.strokeId, afterEraseMs: stroke.afterEraseMs });
  }

  recoveryFrame(now) {
    const recovery = this.recovery;
    if (!recovery || now <= recovery.last) return;
    this.event('resumeFrame', now, { strokeId: recovery.strokeId, source: recovery.source, elapsedMs: round(now - recovery.start), gapMs: round(now - recovery.last) });
    recovery.last = now;
    if (now >= recovery.until) this.recovery = null;
  }

  snapshot() {
    // Keep references for the last 40 strokes valid even after many UI changes.
    const all = new Map();
    for (const cfg of [...this.strokeSettings.values(), ...this.settings]) {
      if (cfg) all.set(cfg.id, cfg);
    }
    const events = this.events.slice(this.cursor).concat(this.events.slice(0, this.cursor));
    const retained = events.filter(e => !e.settingsId || all.has(e.settingsId));
    return JSON.parse(JSON.stringify({
      longTasksSupported: this.longTasksSupported,
      capacity: EVENT_LIMIT, totalEvents: this.totalEvents, omittedEvents: this.totalEvents - retained.length,
      settings: [...all.values()].sort((a, b) => a.id - b.id),
      totalConfigurations: this.sequence, eraserBatches: this.eraserBatches,
      events: retained.sort((a, b) => a.atMs - b.atMs)
    }));
  }
}
