import { decimalMark } from './decimal-mark.js';
import { getRawStrokeBBox } from '../../render/stroke-geometry.js';

const MAX_GAP_MS = 1800;

// A bounded release log, not a second copy of the page. Timestamp pen lifts,
// not worker replies. No saved ids or extra properties on notebook objects.
export function createNumberMemory() {
  const events = [];
  let run, owner, serial = 0;
  function clear() {
    events.length = 0;
    run = owner = null;
  }
  function retainPage(page) {
    if (!owner?.has(page)) clear();
  }
  function record(page, stroke, points, now = performance.now()) {
    retainPage(page);
    if (!page || !points?.length) return clear();
    owner ??= new WeakSet([page]);
    const box = getRawStrokeBBox({ points });
    if (!box) return clear();
    const { minX, maxX, minY, maxY } = box;
    events.push({ seq: ++serial, at: now, key: new WeakSet([stroke]),
      box: { ...box, w: maxX - minX, h: maxY - minY, cx: (maxX + minX) / 2, cy: (maxY + minY) / 2 },
      ends: [{ y: points[0].y }, { y: points.at(-1).y }],
      tool: stroke.tool, color: stroke.color, scale: stroke.captureScale });
    if (events.length > 32) events.shift();
  }
  function compatible(page, event, after = run?.at) {
    const box = page?.textBoxes?.at(-1);
    return run && owner?.has(page) && run.key.has(box) &&
      event && event.seq > run.seq && event.at - after <= MAX_GAP_MS &&
      event.tool === run.tool && event.color === run.color && event.scale === run.scale &&
      Object.keys(run.snapshot).every(k => run.snapshot[k] === box[k]);
  }
  function punctuation(page, event) {
    if (!compatible(page, event) || event.seq !== run.seq + 1) return null;
    const { h, maxX, maxY } = run.area;
    const dx = event.box.cx - maxX;
    if (dx < -0.035 * h || dx > (run.snapshot.text.endsWith('1') ? 0.66 : 0.52) * h) return null;
    return decimalMark(event.box, event.ends, h, maxY);
  }
  function pending(page, stroke) {
    return !!run && !!punctuation(page, events.find(e => e.key.has(stroke)));
  }
  function plan(page, stroke, partners, digit, bounds) {
    const event = events.find(e => e.key.has(stroke));
    if (!owner?.has(page) || !event || !bounds || !/^[0-9]$/.test(digit)) return null;
    const area = { ...bounds, h: bounds.maxY - bounds.minY, w: bounds.maxX - bounds.minX };
    const single = { event, area, text: digit };
    const start = event.seq - partners.length;
    const middle = start === run?.seq + 2 ? events.find(e => e.seq === start - 1) : null;
    if (!compatible(page, event, middle?.at) || run.snapshot.text.length >= 24) return single;
    const { h, maxX, maxY } = run.area;
    const gap = area.minX - maxX;
    if (area.h < h * 0.6 || area.h > h * 1.55 || Math.abs(area.maxY - maxY) > h * 0.32 ||
        gap < -0.12 * h || area.maxX <= maxX + 0.04 * h) return single;

    // For a digit made of several strokes, count all of its partners once.
    const parts = events.filter(e => e.seq >= start && e.seq < event.seq);
    if (parts.length !== partners.length || parts.some(e => !partners.some(p => e.key.has(p)))) return single;
    const previous = page.textBoxes.at(-1);
    let mark = '', separator;
    if (middle && !/[.,]/.test(previous.text)) {
      mark = punctuation(page, middle);
      if (!mark || mark === '?' || middle.box.cx > area.minX + h * 0.035 ||
          area.minX - middle.box.cx > h * 0.55) return single;
      // Only the original unconverted mark immediately before this digit.
      const first = parts.length ? partners.find(p => parts[0].key.has(p)) : stroke;
      const i = page.strokes.lastIndexOf(first);
      separator = page.strokes[(i < 0 ? page.strokes.length : i) - 1];
      if (!middle.key.has(separator) || separator.isShape || separator.color !== middle.color ||
          separator.tool !== middle.tool) return single;
      const actual = getRawStrokeBBox(separator);
      if (!actual || Math.abs((actual.minX + actual.maxX) / 2 - middle.box.cx) > h * 0.12 ||
          Math.abs((actual.minY + actual.maxY) / 2 - middle.box.cy) > h * 0.12) return single;
    } else if (start !== run.seq + 1 || gap > h * (previous.text.endsWith('1') || digit === '1' ? 0.7 : 0.53)) return single;

    return { previous, separator, event, text: previous.text + mark + digit,
      area: { ...run.area, maxX: area.maxX, w: area.maxX - run.area.minX } };
  }
  function remember(plan, box) {
    if (!plan || (run && plan.event.seq <= run.seq)) return;
    const { seq, at, tool, color, scale } = plan.event;
    run = { seq, at, tool, color, scale, area: plan.area, key: new WeakSet([box]), snapshot: { ...box } };
  }
  return { clear, retainPage, record, pending, plan, remember };
}
