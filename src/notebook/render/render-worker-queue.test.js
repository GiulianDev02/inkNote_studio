import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createRasterGate,
  createRasterActivity,
  orderPendingTiles,
  deferRenderCompletion,
  deliverRenderCompletion,
  getTileJobPriorityRank,
  getTilePrewarmBatchSize,
  mergeTileJobCompletions,
  reconcileCompatibleTileJob,
  supersedeTileJobsForBand,
  supersedeJobsForKind,
  pruneTileJobs,
  insertTileJobByPriority,
  requeueTileJobFront,
  drainTileQueueCallbacks,
  shouldRestartPrewarmQueue,
  takeNextReadyTileJob,
  getNextTileJobDelayMs,
  deferLowPriorityOverviewJobs
} from './render-worker-queue.js';

describe('render/render-worker-queue: priority ordering and race-free active job superseding', () => {
  it('ranks priorities high < normal < low and defaults unknown priority to normal', () => {
    assert.equal(getTileJobPriorityRank('high'), 0);
    assert.equal(getTileJobPriorityRank('normal'), 1);
    assert.equal(getTileJobPriorityRank('low'), 2);
    assert.equal(getTileJobPriorityRank('other'), 1);
    assert.equal(getTileJobPriorityRank(undefined), 1);
  });

  it('inserts at the tail of each priority band and requeues paused jobs at the front of their band', () => {
    const queue = [];
    const low1 = { id: 'low1', priority: 'low' };
    const norm1 = { id: 'norm1', priority: 'normal' };
    const norm2 = { id: 'norm2', priority: 'normal' };
    const high1 = { id: 'high1', priority: 'high' };
    const high2 = { id: 'high2', priority: 'high' };

    insertTileJobByPriority(queue, low1);
    insertTileJobByPriority(queue, norm1);
    insertTileJobByPriority(queue, high1);
    insertTileJobByPriority(queue, norm2);
    insertTileJobByPriority(queue, high2);
    assert.deepEqual(queue.map((j) => j.id), ['high1', 'high2', 'norm1', 'norm2', 'low1']);

    const pausedNorm = { id: 'pausedNorm', priority: 'normal', superseded: false };
    requeueTileJobFront(queue, pausedNorm);
    assert.deepEqual(queue.map((j) => j.id), ['high1', 'high2', 'pausedNorm', 'norm1', 'norm2', 'low1']);

    // Superseded active job must never be requeued
    requeueTileJobFront(queue, { id: 'staleHigh', priority: 'high', superseded: true });
    assert.deepEqual(queue.map((j) => j.id), ['high1', 'high2', 'pausedNorm', 'norm1', 'norm2', 'low1']);
  });

  it('supersedes matching active and queued jobs for the same (page, lodBand) without disturbing unrelated pages and chains callbacks in FIFO order', () => {
    const pageA = { pageId: 'A' };
    const pageB = { pageId: 'B' };
    const callOrder = [];

    const activeJob = {
      id: 'activeA-lod1',
      page: pageA,
      lodBand: 'lod1',
      priority: 'high',
      superseded: false,
      onComplete: (p, n) => callOrder.push(`active:${p.pageId}:${n}`)
    };
    const queue = [
      {
        id: 'queuedB-lod1',
        page: pageB,
        lodBand: 'lod1',
        priority: 'high',
        onComplete: (p, n) => callOrder.push(`B:${p.pageId}:${n}`)
      },
      {
        id: 'queuedA-lod0',
        page: pageA,
        lodBand: 'lod0',
        priority: 'low',
        onComplete: (p, n) => callOrder.push(`A-lod0:${p.pageId}:${n}`)
      },
      {
        id: 'queuedA-lod1-old',
        page: pageA,
        lodBand: 'lod1',
        priority: 'normal',
        onComplete: (p, n) => callOrder.push(`queued:${p.pageId}:${n}`)
      }
    ];

    const chained = supersedeTileJobsForBand(queue, activeJob, pageA, 'lod1');
    assert.equal(activeJob.superseded, true);
    assert.equal(activeJob.onComplete, null);
    assert.deepEqual(queue.map((j) => j.id), ['queuedB-lod1', 'queuedA-lod0']);

    const merged = mergeTileJobCompletions(chained, (p, n) => callOrder.push(`next:${p.pageId}:${n}`));
    merged(pageA, 4);
    assert.deepEqual(callOrder, ['active:A:4', 'queued:A:4', 'next:A:4']);
  });

  it('drains active and queued callbacks once in FIFO order and skips already-superseded entries', () => {
    const pageA = { pageId: 'A' };
    const pageB = { pageId: 'B' };
    const activeJob = { page: pageA, _applied: 3, superseded: false, onComplete: () => {} };
    const queue = [
      { page: pageB, _applied: 0, superseded: true, onComplete: () => {} },
      { page: pageB, _applied: 2, superseded: false, onComplete: () => {} }
    ];

    const drained = drainTileQueueCallbacks(queue, activeJob);
    assert.equal(queue.length, 0);
    assert.equal(activeJob.superseded, true);
    assert.equal(activeJob.onComplete, null);
    assert.deepEqual(
      drained.map((d) => ({ id: d.page.pageId, applied: d.applied })),
      [{ id: 'A', applied: 3 }, { id: 'B', applied: 2 }]
    );

    assert.deepEqual(drainTileQueueCallbacks(queue, activeJob), []);
  });

  it('returns tier-adaptive worker micro-batch sizes (1 for low, 2 for balanced, 4 for high)', () => {
    assert.equal(getTilePrewarmBatchSize('low'), 1);
    assert.equal(getTilePrewarmBatchSize('balanced'), 2);
    assert.equal(getTilePrewarmBatchSize('high'), 4);
    assert.equal(getTilePrewarmBatchSize(), 2);
  });

  it('supersedes overview/kind jobs per page and prunes off-screen queued/active jobs without losing callbacks', () => {
    const pageA = { pageId: 'A' };
    const pageB = { pageId: 'B' };
    const events = [];

    const activeOverview = {
      id: 'activeA-ov',
      kind: 'overview',
      page: pageA,
      superseded: false,
      _applied: 0,
      onComplete: (p) => events.push(`ov-active:${p.pageId}`)
    };
    const queue = [
      { id: 'qA-ov', kind: 'overview', page: pageA, onComplete: (p) => events.push(`ov-q:${p.pageId}`) },
      { id: 'qB-ov', kind: 'overview', page: pageB, onComplete: (p) => events.push(`ov-B:${p.pageId}`) },
      { id: 'qA-tile', kind: 'tile', page: pageA, onComplete: (p, n) => events.push(`tile-A:${p.pageId}:${n}`) }
    ];

    const chainedOv = supersedeJobsForKind(queue, activeOverview, pageA, 'overview');
    assert.equal(activeOverview.superseded, true);
    assert.equal(Boolean(activeOverview.pruned), false);
    assert.deepEqual(queue.map((j) => j.id), ['qB-ov', 'qA-tile']);
    mergeTileJobCompletions(chainedOv, null)(pageA, 1);
    assert.deepEqual(events, ['ov-active:A', 'ov-q:A']);

    const activeTileB = {
      id: 'activeB-tile',
      kind: 'tile',
      page: pageB,
      superseded: false,
      _applied: 2,
      onComplete: (p, n) => events.push(`prune-activeB:${p.pageId}:${n}`)
    };
    const pruned = pruneTileJobs(queue, activeTileB, (job) => job.page === pageA);
    assert.equal(activeTileB.superseded, true);
    assert.equal(activeTileB.pruned, true);
    assert.deepEqual(queue.map((j) => j.id), ['qA-tile']);
    assert.equal(pruned.length, 2);
    for (const cb of pruned) cb.fn(cb.page, cb.applied);
    assert.deepEqual(events, ['ov-active:A', 'ov-q:A', 'prune-activeB:B:2', 'ov-B:B']);
  });

  it('reconciles compatible active tile jobs without cancelling in-flight batches and returns null on DPR/rev mismatch', () => {
    const pageA = { pageId: 'A' };
    const t0 = { key: '0:0', tx: 0, ty: 0 };
    const t1 = { key: '1:0', tx: 1, ty: 0 };
    const t2 = { key: '2:0', tx: 2, ty: 0 };
    const t3 = { key: '3:0', tx: 3, ty: 0 };
    const calls = [];

    const activeJob = {
      kind: 'tiles',
      page: pageA,
      lodBand: 'lod2',
      dpr: 3.0,
      inkDark: false,
      pageRev: 2,
      priority: 'normal',
      cursor: 2,
      tiles: [t0, t1, t2],
      superseded: false,
      onComplete: (p, n) => calls.push(`orig:${p.pageId}:${n}`)
    };
    const queue = [];

    const res = reconcileCompatibleTileJob(queue, activeJob, {
      page: pageA,
      lodBand: 'lod2',
      dpr: 3.0,
      inkDark: false,
      pageRev: 2,
      priority: 'high',
      pendingTiles: [t1, t3],
      onComplete: (p, n) => calls.push(`extra:${p.pageId}:${n}`)
    });

    assert.ok(res && res.reused);
    assert.equal(activeJob.superseded, false, 'active in-flight batch must not be superseded');
    assert.equal(activeJob.priority, 'high');
    assert.deepEqual(activeJob.tiles.map((t) => t.key), ['0:0', '1:0', '3:0']);
    activeJob.onComplete(pageA, 3);
    assert.deepEqual(calls, ['orig:A:3', 'extra:A:3']);

    // DPR mismatch returns null so caller falls back to superseding
    const mismatch = reconcileCompatibleTileJob(queue, activeJob, {
      page: pageA,
      lodBand: 'lod2',
      dpr: 3.5,
      inkDark: false,
      pageRev: 2,
      pendingTiles: [t0]
    });
    assert.equal(mismatch, null);
  });

  it('restarts prewarm queue only when a paused batch returns after drawing ended with no pending resume timer', () => {
    const idleAfterStalePause = {
      pausedForDrawing: false,
      isDrawing: false,
      hasCurrentStroke: false,
      hasDrawResumeTimer: false,
      queueLength: 1,
      sawPaused: true
    };
    assert.equal(shouldRestartPrewarmQueue(idleAfterStalePause), true);

    assert.equal(shouldRestartPrewarmQueue({ ...idleAfterStalePause, sawPaused: false }), false);
    assert.equal(shouldRestartPrewarmQueue({ ...idleAfterStalePause, pausedForDrawing: true }), false);
    assert.equal(shouldRestartPrewarmQueue({ ...idleAfterStalePause, isDrawing: true }), false);
    assert.equal(shouldRestartPrewarmQueue({ ...idleAfterStalePause, hasCurrentStroke: true }), false);
    assert.equal(shouldRestartPrewarmQueue({ ...idleAfterStalePause, hasDrawResumeTimer: true }), false);
    assert.equal(shouldRestartPrewarmQueue({ ...idleAfterStalePause, queueLength: 0 }), false);
  });

  it('honors per-job notBeforeTs delays and defers low-priority overview jobs without blocking ready tile jobs', () => {
    const deferredOv = { id: 'ov-low', kind: 'overview', priority: 'low', notBeforeTs: 1500 };
    const highOv = { id: 'ov-high', kind: 'overview', priority: 'high', notBeforeTs: 0 };
    const readyTile = { id: 'tile-norm', kind: 'tiles', priority: 'normal', notBeforeTs: 100 };
    const queue = [deferredOv, readyTile, highOv];

    assert.equal(getNextTileJobDelayMs([], 1000), null);
    assert.equal(getNextTileJobDelayMs([deferredOv], 1000), 500);
    assert.equal(getNextTileJobDelayMs(queue, 1000), 0);

    // Re-evaluate the priority of ready jobs even in an unsorted queue.
    assert.equal(takeNextReadyTileJob(queue, 1000)?.id, 'ov-high');
    assert.equal(takeNextReadyTileJob(queue, 1000)?.id, 'tile-norm');
    assert.equal(takeNextReadyTileJob(queue, 1000), null);
    assert.equal(queue.length, 1);

    // Deferring low-priority overview bumps notBeforeTs forward on resume
    const bumped = deferLowPriorityOverviewJobs([deferredOv, highOv], 1200, 1500);
    assert.equal(bumped, 1);
    assert.equal(deferredOv.notBeforeTs, 2700);
    assert.equal(highOv.notBeforeTs, 0);
    assert.equal(getNextTileJobDelayMs([deferredOv], 1200), 1500);
    assert.equal(takeNextReadyTileJob([deferredOv], 2700)?.id, 'ov-low');
  });
});

describe('render completion during pen input', () => {
  for (const kind of ['tiles', 'overview']) {
    it('delivers the finished ' + kind + ' notification once without requeuing pixels', () => {
      const page = {};
      const calls = [];
      const queue = [];
      const notify = (...args) => calls.push(args);
      const job = {
        kind, page, priority: 'high', cancelGen: 7, _applied: 2,
        renderContext: {}, tiles: [{}], onTileBatch: notify,
        onComplete: mergeTileJobCompletions([notify], notify)
      };
      assert.equal(deferRenderCompletion(queue, job), true);
      assert.equal(deferRenderCompletion(queue, job), false);
      assert.deepEqual(pruneTileJobs(queue, null, () => false), []);
      assert.deepEqual(calls, []);
      const done = takeNextReadyTileJob(queue, Date.now());
      assert.equal(done.source, kind);
      assert.equal(done.cancelGen, 7);
      assert.equal(done.kind, 'completion');
      for (const key of ['tiles', 'renderContext', 'onTileBatch']) assert.ok(!(key in done));
      deliverRenderCompletion(done);
      deliverRenderCompletion(done);
      assert.deepEqual(calls, [[page, 2, true], [page, 2, true]]);
      assert.equal(queue.length, 0);
    });
  }

  it('skips superseded work and isolates completions on different pages', () => {
    const queue = [];
    const calls = [];
    const job = page => ({ page, kind: 'tiles', onComplete: p => calls.push(p) });
    assert.equal(deferRenderCompletion(queue, { ...job(0), superseded: true }), false);
    deferRenderCompletion(queue, job(1));
    deferRenderCompletion(queue, job(2));
    queue.find(item => item.page === 1).superseded = true;
    for (const item of queue) deliverRenderCompletion(item);
    assert.deepEqual(calls, [2]);
  });

  it('protects newer strokes when a paused transfer only arrives after resume', () => {
    const calls = [];
    const job = { kind: 'tiles', page: {}, _applied: 1, onComplete: (...args) => calls.push(args) };
    deliverRenderCompletion(job, true);
    assert.deepEqual(calls, [[job.page, 1, true]]);
  });

  it('holds all waiters through a second pause before the first resume runs', async () => {
    const gate = createRasterGate();
    gate.pause();
    gate.pause();
    let count = 0;
    const pending = [gate.wait(), gate.wait()].map(p => p.then(() => count++));
    gate.resume();
    gate.pause();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(count, 0);
    gate.resume();
    await Promise.all(pending);
    assert.equal(count, 2);
    await gate.wait();
  });

  it('limits raster work to one tile only when prioritizing ink on faster devices', () => {
    for (const tier of ['low', 'balanced', 'high']) assert.equal(getTilePrewarmBatchSize(tier, true), 1);
    assert.equal(getTilePrewarmBatchSize('balanced'), 2);
    assert.equal(getTilePrewarmBatchSize('high'), 4);
  });
});

describe('dynamic worker priorities', () => {
  const params = { page: {}, lodBand: 1, dpr: 2, inkDark: false, pageRev: 1 };
  it('moves a promoted job behind high priority peers and ahead of normal work', () => {
    const target = { ...params, kind: 'tiles', priority: 'low', tiles: [] };
    const high = { priority: 'high' };
    const normal = { priority: 'normal' };
    const queue = [high, normal, target];
    reconcileCompatibleTileJob(queue, null, { ...params, priority: 'high' });
    assert.deepEqual(queue, [high, target, normal]);
  });

  it('preserves callbacks for replacement and repeats only invalidated in-flight tiles', () => {
    let calls = 0;
    const onComplete = () => { calls++; };
    const target = { ...params, kind: 'tiles', onComplete, cursor: 2,
      tiles: [{ key: 'a', tileRev: 0 }, { key: 'b', tileRev: 1 }] };
    const pendingTiles = [{ key: 'a', tileRev: 1 }, { key: 'b', tileRev: 1 }];
    reconcileCompatibleTileJob([], target, { ...params, pendingTiles });
    assert.deepEqual(target.tiles.slice(2), [pendingTiles[0]]);
    const queue = [target];
    assert.equal(reconcileCompatibleTileJob(queue, null, { ...params, pageRev: 2 }), null);
    for (const fn of supersedeTileJobsForBand(queue, null, params.page, 1)) fn();
    assert.equal(calls, 1);
  });

  it('follows page switches and ages only ready work', () => {
    const visible = { page: {}, kind: 'tiles', priority: 'normal' };
    const previous = { page: {}, kind: 'tiles', priority: 'high' };
    const queue = [previous, visible];
    assert.equal(takeNextReadyTileJob(queue, 100, visible.page), visible);
    queue.push(visible);
    assert.equal(takeNextReadyTileJob(queue, 100, previous.page), previous);
    const older = { kind: 'overview', priority: 'low' };
    const delayed = { kind: 'overview', priority: 'low', notBeforeTs: 101 };
    queue.push(older, delayed);
    for (let i = 0; i < 8; i++) {
      assert.equal(takeNextReadyTileJob(queue, 100, visible.page), visible);
      queue.unshift(visible);
    }
    assert.equal(takeNextReadyTileJob(queue, 100, visible.page), older);
    assert.equal(delayed.readySkips, undefined);
  });

  it('retains the submitted prefix and reorders missing, edited, tip and prefetch tiles', () => {
    const tile = x => ({ x, y: 0, minX: x, maxX: x + 1, minY: 0, maxY: 1, w: 1, h: 1 });
    const job = { cursor: 1, tiles: [5, -1, 0, 1, 2, 3].map(tile) };
    const view = { minX: 0, maxX: 3, minY: 0, maxY: 1, dx: 1, dy: 0 };
    const focus = { rect: tile(2), erase: true, x: 1.5, y: 0.5 };
    orderPendingTiles(job, view, focus, t => t.x !== 0);
    assert.deepEqual(job.tiles.map(t => t.x), [5, 0, 2, 1, 3, -1]);
    orderPendingTiles(job, { ...view, dx: -1 }, { ...focus, erase: false }, () => true);
    assert.deepEqual(job.tiles.map(t => t.x), [5, 1, 2, 0, -1, 3]);
    orderPendingTiles(job, view, null, () => false);
    assert.equal(job.tiles[1].x, 1);
  });
});

describe('worker pause observations', () => {
  it('waits for all exports and records a later gate separately from the quiet time', () => {
    const replies = [];
    const activity = createRasterActivity(reply => replies.push(reply));
    activity.enter();
    activity.enter();
    activity.observe(1);
    activity.leave(12);
    assert.equal(replies.length, 0);
    activity.leave(15);
    activity.setPause(20);
    activity.observe(2);
    assert.deepEqual(replies, [
      { probe: 1, quietSince: 15, pausedSince: null },
      { probe: 2, quietSince: 15, pausedSince: 20 }
    ]);
  });

  it('does not report a suspension when resumed before the busy operation ends', () => {
    const replies = [];
    const activity = createRasterActivity(reply => replies.push(reply));
    activity.enter();
    activity.setPause(15);
    activity.observe(3);
    activity.setPause(null);
    activity.leave(20);
    assert.deepEqual(replies, [{ probe: 3, quietSince: 20, pausedSince: null }]);
  });
});
