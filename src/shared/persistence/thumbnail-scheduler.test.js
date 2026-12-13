import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createThumbnailScheduler, MIN_THUMBNAIL_COOLDOWN_MS } from './thumbnail-scheduler.js';

function createFakeClock() {
  let time = 10_000;
  let nextId = 1;
  const timers = new Map();

  const setTimer = (fn, ms) => {
    const id = nextId++;
    timers.set(id, { id, fn, runAt: time + Math.max(0, ms) });
    return id;
  };
  const clearTimer = (id) => {
    timers.delete(id);
  };
  const advanceBy = async (ms) => {
    const target = time + ms;
    while (true) {
      let next = null;
      for (const entry of timers.values()) {
        if (entry.runAt <= target && (!next || entry.runAt < next.runAt)) {
          next = entry;
        }
      }
      if (!next) break;
      timers.delete(next.id);
      time = next.runAt;
      next.fn();
      await Promise.resolve();
    }
    time = target;
  };

  return {
    now: () => time,
    setTimer,
    clearTimer,
    advanceBy
  };
}

describe('thumbnail-scheduler', () => {
  it('enforces >= 1000 ms per-key cooldown and coalesces rapid invalidations', async () => {
    const clock = createFakeClock();
    const flushes = [];
    const scheduler = createThumbnailScheduler({
      minCooldownMs: 300, // floor must clamp up to MIN_THUMBNAIL_COOLDOWN_MS (1000)
      debounceMs: 250,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      onFlush: (key, meta) => flushes.push({ key, meta, at: clock.now() })
    });

    assert.equal(scheduler.minCooldownMs, MIN_THUMBNAIL_COOLDOWN_MS);

    scheduler.schedule('p1', { rev: 1 });
    scheduler.schedule('p1', { rev: 2 });
    await clock.advanceBy(249);
    assert.equal(flushes.length, 0);

    await clock.advanceBy(1);
    assert.equal(flushes.length, 1);
    assert.deepEqual(flushes[0], { key: 'p1', meta: { rev: 2 }, at: 10_250 });

    // Scheduling again immediately must wait full >= 1000 ms cooldown from last run
    scheduler.schedule('p1', { rev: 3 });
    await clock.advanceBy(999);
    assert.equal(flushes.length, 1);

    await clock.advanceBy(1);
    assert.equal(flushes.length, 2);
    assert.equal(flushes[1].at - flushes[0].at, 1000);
    assert.deepEqual(flushes[1].meta, { rev: 3 });
  });

  it('defers regeneration automatically while user is actively drawing and runs once drawing stops', async () => {
    const clock = createFakeClock();
    let drawing = true;
    const flushes = [];
    const scheduler = createThumbnailScheduler({
      debounceMs: 100,
      deferWhileDrawingMs: 400,
      isDrawing: () => drawing,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      onFlush: (key) => flushes.push({ key, at: clock.now() })
    });

    scheduler.schedule('page-1');
    await clock.advanceBy(100);
    assert.equal(flushes.length, 0, 'must not flush while drawing');

    await clock.advanceBy(800);
    assert.equal(flushes.length, 0, 'remains deferred while still drawing');
    assert.equal(scheduler.hasPending('page-1'), true);

    drawing = false;
    await clock.advanceBy(400);
    assert.equal(flushes.length, 1);
    assert.equal(scheduler.hasPending('page-1'), false);
  });

  it('supports cancel and cancelAll cleanly', async () => {
    const clock = createFakeClock();
    const flushes = [];
    const scheduler = createThumbnailScheduler({
      debounceMs: 200,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      onFlush: (key) => flushes.push(key)
    });

    scheduler.schedule('a');
    scheduler.schedule('b');
    assert.equal(scheduler.cancel('a'), true);
    assert.deepEqual(scheduler.getPendingKeys(), ['b']);

    scheduler.cancelAll();
    await clock.advanceBy(2000);
    assert.equal(flushes.length, 0);
  });
});
