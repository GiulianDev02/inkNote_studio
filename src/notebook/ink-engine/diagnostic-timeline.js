// All times share the performance.now() origin. Only allocated while recording.
const round = value => Math.round(value * 1000) / 1000;
const LIMIT = 128;

export class DiagnosticTimeline {
  constructor() {
    this.settings = [];
    this.events = [];
    this.cursor = 0;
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
  }

  configure(reason, values) {
    // Capture only at session boundaries and committed changes, never per point.
    const snapshot = JSON.parse(JSON.stringify(values));
    this.current = { id: ++this.sequence, atMs: round(performance.now()), reason, ...snapshot };
    this.settings.push(this.current);
    if (this.settings.length > LIMIT) this.settings.shift();
  }

  event(type, at, fields = {}) {
    const index = this.events.length < 1024 ? this.events.length : this.cursor;
    this.events[index] = { type, atMs: round(at), ...fields };
    this.cursor = (index + 1) % 1024;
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
      transientInkDraws: redraw?.transientInkDraws ?? 0,
      pencilDraws: redraw?.pencilDraws ?? 0,
      pencilRedrawMs: round(redraw?.pencilRedrawMs ?? 0),
      editMs: round((renderStart ?? end) - start),
      redrawMs: renderStart === null ? 0 : round(end - renderStart)
    });
  }

  endErase(modified) {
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
    this.recovery = { start: now, until: now + 500, last: now };
    this.event('resumeInk', now, { strokeId: stroke.strokeId, afterEraseMs: stroke.afterEraseMs });
  }

  recoveryFrame(now) {
    const recovery = this.recovery;
    if (!recovery || now <= recovery.last) return;
    this.event('resumeFrame', now, { elapsedMs: round(now - recovery.start), gapMs: round(now - recovery.last) });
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
    return JSON.parse(JSON.stringify({
      settings: [...all.values()].sort((a, b) => a.id - b.id),
      totalConfigurations: this.sequence, eraserBatches: this.eraserBatches,
      events: events.filter(e => !e.settingsId || all.has(e.settingsId)).sort((a, b) => a.atMs - b.atMs)
    }));
  }
}
