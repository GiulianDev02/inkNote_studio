import { activeInkTiming } from '../ink-engine/input-diagnostics.js';
import { peekUnpackedStrokes } from '../../shared/persistence/lazy-strokes.js';
import { compactPointSource, deferPoints } from '../../shared/persistence/stroke-points.js';
import { getRawStrokeBBox, bboxesOverlap } from '../render/stroke-geometry.js';
import { evictStrokeRenderCaches } from './page-memory.js';

const WARM_PAD = 48;
const KEEP_PAD = { low: 96, balanced: 128, high: 160 };
const SETTLE_MS = 850;

// Coordinates are page units. Prefetch a little farther in the direction
// of travel, but keep a larger band on both sides to avoid pan oscillations.
export function warmRect(vis, previous) {
  const dx = previous ? Math.max(-48, Math.min(48, (vis.minX - previous.minX) * 2)) : 0;
  const dy = previous ? Math.max(-48, Math.min(48, (vis.minY - previous.minY) * 2)) : 0;
  return {
    minX: vis.minX + Math.min(dx, 0), maxX: vis.maxX + Math.max(dx, 0),
    minY: vis.minY + Math.min(dy, 0), maxY: vis.maxY + Math.max(dy, 0)
  };
}

// No array filtering: references, selection, cell indices and undo positions
// continue to refer to the same strokes. Every point remains accessible.
export function updateStrokeWindow(strokes, rect, {
  release = false, perfTier = 'balanced', start = 0, shouldYield = null
} = {}) {
  const stats = activeInkTiming()?.memory.window;
  const started = stats ? performance.now() : 0;
  const pad = release ? (KEEP_PAD[perfTier] || KEEP_PAD.balanced) : WARM_PAD;
  let i = start;
  for (; i < strokes.length; i++) {
    if (i > start && shouldYield?.()) break;
    const s = strokes[i];
    if (!s) continue;
    if (release ? s._deferredPoints : !s._deferredPoints) continue;
    if (release && (!s._packedCache || s._postSmoothPending || s._awaitingCommit || s._pendingTileFill)) {
      if (stats) stats.skippedPendingOrUnsaved++;
      continue;
    }
    // Very long gestures stay demand-driven rather than monopolising a slice.
    if ((release ? s._packedCache.count : s._deferredPoints.count) > 4096) continue;
    const bounds = getRawStrokeBBox(s);
    if (!bounds) continue;
    const nearby = bboxesOverlap(bounds, rect, pad);
    if (!release) {
      if (nearby) {
        void s.points;
        if (stats) stats.expanded++;
      }
      continue;
    }
    if (nearby) continue;
    const source = compactPointSource(s);
    if (!source) {
      if (stats) stats.skippedMismatch++;
      continue;
    }
    evictStrokeRenderCaches(s);
    deferPoints(s, source);
    if (stats) stats.compacted++;
  }
  if (stats) stats[release ? 'releaseMs' : 'warmMs'] += performance.now() - started;
  return i < strokes.length ? i : null;
}

export function createStrokeWindowScheduler({ busy, moving, current, now = () => performance.now() }) {
  let views = [];
  let previous = new WeakMap();
  let timer = null;
  let settledAt = 0;
  let release = false;
  let tier;
  let index = 0;
  let cursor = 0;

  function schedule(delay) {
    timer = setTimeout(run, delay);
  }

  function run() {
    timer = null;
    if (busy() || (release && moving())) {
      schedule(160);
      return;
    }
    if (release && now() < settledAt) {
      schedule(Math.ceil(settledAt - now()));
      return;
    }
    const deadline = now() + (moving() ? 0.75 : 2);
    const shouldYield = () => now() >= deadline;
    while (index < views.length) {
      const { page, vis, ahead } = views[index];
      const strokes = current(page) && peekUnpackedStrokes(page);
      if (strokes?.length && (release || vis.sx >= 1.5)) {
        const next = updateStrokeWindow(strokes, release ? vis : ahead, {
          start: cursor, release, perfTier: tier, shouldYield
        });
        if (next !== null) {
          cursor = next;
          schedule(16);
          return;
        }
      }
      index++;
      cursor = 0;
    }
    if (!release) {
      release = true;
      index = 0;
      schedule(Math.max(0, settledAt - now()));
    } else {
      views = [];
    }
  }

  return {
    update(entries, perfTier) {
      tier = perfTier;
      views = entries.map(({ page, vis }) => {
        const ahead = warmRect(vis, previous.get(page));
        previous.set(page, vis);
        return { page, vis, ahead };
      });
      settledAt = now() + SETTLE_MS;
      index = cursor = 0;
      if (release && timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      release = false;
      if (timer === null) schedule(16);
    },
    releaseAfterEdit(entries, perfTier) {
      // Preserve scheduled prefetch. Never re-expand points just to erase.
      settledAt = now() + SETTLE_MS;
      if (timer !== null && !release) return;
      if (timer !== null) clearTimeout(timer);
      views = entries.map(({ page, vis }) => ({ page, vis }));
      index = cursor = 0;
      release = true;
      tier = perfTier;
      schedule(SETTLE_MS);
    },
    forget(page) {
      previous.delete(page);
      for (const view of views) if (view.page === page) view.page = null;
    },
    reset() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      views = [];
      previous = new WeakMap();
    }
  };
}
