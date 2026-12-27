/**
 * @module notebook/render/render-worker-queue
 *
 * Helper puri per la gestione race-free della coda a priorità del Render Worker.
 * Il job attualmente in esecuzione (`activeJob`) viene estratto dalla coda prima
 * dell'`await`, così eventuali ri-pianificazioni o inserimenti prioritari non
 * possono mai spostare o rimuovere il job di un'altra pagina.
 */

// A completed raster job has no more pixels to produce. Only queue the
// notification, so new requests for that page can still schedule real work.
export function deferRenderCompletion(queue, job) {
  if (!job || job.superseded || typeof job.onComplete !== 'function') return false;
  requeueTileJobFront(queue, {
    kind: 'completion',
    source: job.kind,
    page: job.page,
    priority: job.priority,
    cancelGen: job.cancelGen,
    _applied: job._applied || 0,
    onComplete: job.onComplete
  });
  job.onComplete = null;
  return true;
}

export function deliverRenderCompletion(job, deferred = job.kind === 'completion') {
  const callback = job.onComplete;
  job.onComplete = null;
  if (!callback || job.superseded) return;
  try { callback(job.page, job._applied || 0, deferred); } catch {}
}

// A pause may start during a synchronous raster operation. Only wait at
// boundaries where all shared scratch canvases have already been exported.
export function createRasterGate() {
  let gate = null;
  let unlock = null;
  return {
    pause() {
      if (!gate) gate = new Promise(resolve => { unlock = resolve; });
    },
    resume() {
      unlock?.();
      gate = unlock = null;
    },
    async wait() {
      while (gate) await gate;
    }
  };
}

// All times here use performance.timeOrigin + performance.now(). An
// asynchronous bitmap export can receive a pause message before it ends.
// Acknowledge only after all concurrent jobs are finished or at a safe
// boundary. The observer never suspends a job or adds a yield.
export function createRasterActivity(onQuiet) {
  let busy = 0;
  let quietSince = 0;
  let pausedAt = null;
  const waiting = [];
  function report(probe) {
    onQuiet({
      probe, quietSince,
      pausedSince: pausedAt === null ? null : Math.max(quietSince, pausedAt)
    });
  }
  return {
    enter() { busy++; },
    leave(now) {
      if (--busy) return;
      quietSince = now;
      for (const probe of waiting) report(probe);
      waiting.length = 0;
    },
    setPause(epoch) { pausedAt = epoch; },
    observe(probe) {
      if (busy) waiting.push(probe);
      else report(probe);
    }
  };
}

const PRIORITY_RANK = Object.freeze({
  high: 0,
  normal: 1,
  low: 2
});

export function getTileJobPriorityRank(priority) {
  return PRIORITY_RANK[priority] ?? PRIORITY_RANK.normal;
}

export function getTilePrewarmBatchSize(perfTier = 'balanced', prioritizeInk = false) {
  if (prioritizeInk) return 1;
  if (perfTier === 'low') return 1;
  if (perfTier === 'high') return 4;
  return 2;
}

/**
 * Concatena in ordine FIFO le callback `onComplete` di eventuali job sostituiti
 * con la nuova callback `nextOnComplete`.
 */
export function mergeTileJobCompletions(chainedCompletes, nextOnComplete) {
  const list = Array.isArray(chainedCompletes)
    ? chainedCompletes.filter((fn) => typeof fn === 'function')
    : [];
  const hasNext = typeof nextOnComplete === 'function';
  if (list.length === 0 && !hasNext) return null;
  if (list.length === 0) return nextOnComplete;
  return (donePage, appliedCount, deferred) => {
    for (let i = 0; i < list.length; i++) {
      try { list[i](donePage, appliedCount, deferred); } catch {}
    }
    if (hasNext) {
      nextOnComplete(donePage, appliedCount, deferred);
    }
  };
}

/**
 * Rimuove dalla coda i job in attesa corrispondenti a `(page, lodBand)` e, se
 * `activeJob` appartiene alla stessa coppia `(page, lodBand)`, lo marca come
 * `superseded` così non notificherà una `onComplete` obsoleta al ritorno del batch.
 * Restituisce le callback `onComplete` raccolte in ordine FIFO.
 */
export function supersedeTileJobsForBand(queue, activeJob, page, lodBand) {
  const chained = [];
  if (
    activeJob &&
    !activeJob.superseded &&
    activeJob.page === page &&
    activeJob.lodBand === lodBand
  ) {
    activeJob.superseded = true;
    if (typeof activeJob.onComplete === 'function') {
      chained.push(activeJob.onComplete);
      activeJob.onComplete = null;
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const oldJob = queue[i];
    if (oldJob && oldJob.page === page && oldJob.lodBand === lodBand) {
      if (typeof oldJob.onComplete === 'function') {
        chained.push(oldJob.onComplete);
      }
      queue.splice(i, 1);
      i--;
    }
  }
  return chained;
}

/**
 * Riconcilia un job `'tiles'` compatibile già attivo o in coda per `(page, lodBand)`
 * quando `dpr`, `inkDark` e `pageRev` coincidono, aggiornando solo le tile residue
 * (`[cursor .. end)`) e concatenando `onComplete` senza annullare il batch in-flight.
 */
export function reconcileCompatibleTileJob(
  queue,
  activeJob,
  {
    page,
    lodBand,
    dpr,
    inkDark,
    pageRev,
    priority = 'normal',
    pendingTiles = [],
    onTileBatch = null,
    onComplete = null,
    renderContext = null
  } = {}
) {
  const normInkDark = !!inkDark;
  const isCompatible = (job) => Boolean(
    job &&
    !job.superseded &&
    job.kind === 'tiles' &&
    job.page === page &&
    job.lodBand === lodBand &&
    job.dpr === dpr &&
    job.inkDark === normInkDark &&
    job.pageRev === pageRev
  );

  const targetJob = isCompatible(activeJob) ? activeJob : queue.find(isCompatible);
  // Leave incompatible jobs intact for supersedeTileJobsForBand to collect.
  if (!targetJob) return null;

  const extraCallbacks = [];
  for (let i = 0; i < queue.length; i++) {
    const oldJob = queue[i];
    if (!oldJob || oldJob.page !== page || oldJob.lodBand !== lodBand) continue;
    if (oldJob === targetJob) continue;
    if (typeof oldJob.onComplete === 'function') {
      extraCallbacks.push(oldJob.onComplete);
    }
    queue.splice(i, 1);
    i--;
  }

  // Se il batch in-flight corrispondeva a una revisione precedente incompatibile, non dovremmo
  // essere qui; gestiamo comunque l'eventuale activeJob incompatibile marcandolo superseded.
  if (
    activeJob &&
    activeJob !== targetJob &&
    !activeJob.superseded &&
    activeJob.page === page &&
    activeJob.lodBand === lodBand
  ) {
    activeJob.superseded = true;
    if (typeof activeJob.onComplete === 'function') {
      extraCallbacks.unshift(activeJob.onComplete);
      activeJob.onComplete = null;
    }
  }

  const cursor = Math.max(0, Math.min(targetJob.cursor || 0, Array.isArray(targetJob.tiles) ? targetJob.tiles.length : 0));
  // A new edit can invalidate a tile while the previous batch is in flight.
  const coveredKeys = new Map();
  if (Array.isArray(targetJob.tiles)) {
    for (let i = 0; i < cursor; i++) {
      const k = targetJob.tiles[i]?.key;
      if (k) coveredKeys.set(k, targetJob.tiles[i].tileRev);
    }
  } else {
    targetJob.tiles = [];
  }

  const nextTail = [];
  for (let i = 0; i < pendingTiles.length; i++) {
    const t = pendingTiles[i];
    if (t && (!coveredKeys.has(t.key) || coveredKeys.get(t.key) !== t.tileRev)) {
      nextTail.push(t);
    }
  }
  targetJob.tiles.splice(cursor, targetJob.tiles.length - cursor, ...nextTail);

  if (getTileJobPriorityRank(priority) < getTileJobPriorityRank(targetJob.priority)) {
    targetJob.priority = priority;
    // The active job is not in the queue. A waiting job must move to
    // the end of its new band, without overtaking earlier peers.
    const queuedAt = queue.indexOf(targetJob);
    if (queuedAt >= 0) {
      queue.splice(queuedAt, 1);
      insertTileJobByPriority(queue, targetJob);
    }
  }
  if (typeof onTileBatch === 'function') {
    targetJob.onTileBatch = onTileBatch;
  }
  if (renderContext) {
    targetJob.renderContext = renderContext;
  }

  const existingComplete = typeof targetJob.onComplete === 'function' ? targetJob.onComplete : null;
  const chained = existingComplete ? [existingComplete, ...extraCallbacks] : extraCallbacks;
  targetJob.onComplete = mergeTileJobCompletions(chained, onComplete);
  return { reused: true, job: targetJob };
}

/**
 * Rimuove o invalida job pendenti/in-flight per la stessa coppia `(page, kind)`
 * (es. job `'overview'` multipli sulla stessa pagina).
 */
export function supersedeJobsForKind(queue, activeJob, page, kind) {
  const chained = [];
  if (
    activeJob &&
    !activeJob.superseded &&
    activeJob.page === page &&
    activeJob.kind === kind
  ) {
    activeJob.superseded = true;
    if (typeof activeJob.onComplete === 'function') {
      chained.push(activeJob.onComplete);
      activeJob.onComplete = null;
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const oldJob = queue[i];
    if (oldJob && oldJob.page === page && oldJob.kind === kind) {
      if (typeof oldJob.onComplete === 'function') {
        chained.push(oldJob.onComplete);
      }
      queue.splice(i, 1);
      i--;
    }
  }
  return chained;
}

/**
 * Rimuove dalla coda (e marca superseded se attivo) tutti i job per cui `predicate(job)` è false,
 * drenando eventuali callback pendenti così nessun caller resta sospeso.
 */
export function pruneTileJobs(queue, activeJob, predicate) {
  const callbacks = [];
  if (typeof predicate !== 'function') return callbacks;
  if (activeJob && !activeJob.superseded && !predicate(activeJob)) {
    activeJob.superseded = true;
    activeJob.pruned = true;
    if (typeof activeJob.onComplete === 'function') {
      callbacks.push({ fn: activeJob.onComplete, page: activeJob.page, applied: activeJob._applied || 0 });
      activeJob.onComplete = null;
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const job = queue[i];
    // Pending notifications carry no raster work. Preserve their deferred
    // status and avoid calling them synchronously while the viewport moves.
    if (job?.kind === 'completion') continue;
    if (!job || !predicate(job)) {
      if (job && !job.superseded && typeof job.onComplete === 'function') {
        callbacks.push({ fn: job.onComplete, page: job.page, applied: job._applied || 0 });
        job.onComplete = null;
      }
      queue.splice(i, 1);
      i--;
    }
  }
  return callbacks;
}

/**
 * Inserisce `jobEntry` in fondo alla propria fascia di priorità (`high` < `normal` < `low`).
 */
export function insertTileJobByPriority(queue, jobEntry) {
  const rank = getTileJobPriorityRank(jobEntry?.priority);
  for (let i = 0; i < queue.length; i++) {
    if (getTileJobPriorityRank(queue[i]?.priority) > rank) {
      queue.splice(i, 0, jobEntry);
      return;
    }
  }
  queue.push(jobEntry);
}

/**
 * Reinserisce un job parzialmente completato/messo in pausa in testa alla propria
 * fascia di priorità (dopo eventuali job di priorità strettamente superiore).
 */
export function requeueTileJobFront(queue, jobEntry) {
  if (!jobEntry || jobEntry.superseded) return;
  const rank = getTileJobPriorityRank(jobEntry.priority);
  for (let i = 0; i < queue.length; i++) {
    if (getTileJobPriorityRank(queue[i]?.priority) >= rank) {
      queue.splice(i, 0, jobEntry);
      return;
    }
  }
  queue.push(jobEntry);
}

/**
 * Rimuove `activeJob` se ancora presente e drena tutte le callback pendenti in FIFO.
 */
export function drainTileQueueCallbacks(queue, activeJob = null) {
  const callbacks = [];
  if (activeJob && !activeJob.superseded) {
    activeJob.superseded = true;
    if (typeof activeJob.onComplete === 'function') {
      callbacks.push({ fn: activeJob.onComplete, page: activeJob.page, applied: activeJob._applied || 0 });
      activeJob.onComplete = null;
    }
  }
  while (queue.length > 0) {
    const job = queue.shift();
    if (job && !job.superseded && typeof job.onComplete === 'function') {
      callbacks.push({ fn: job.onComplete, page: job.page, applied: job._applied || 0 });
      job.onComplete = null;
    }
  }
  return callbacks;
}

/**
 * Indica se, al termine di `_drainPrewarmQueue()`, occorre riavviare la coda
 * dopo un ritorno `{ paused: true }` arrivato quando la scrittura è già finita
 * e `_drawResumeTimer` non è più armato.
 */
export function shouldRestartPrewarmQueue({
  pausedForDrawing = false,
  isDrawing = false,
  hasCurrentStroke = false,
  hasDrawResumeTimer = false,
  queueLength = 0,
  sawPaused = false
} = {}) {
  return Boolean(
    sawPaused &&
    !pausedForDrawing &&
    !isDrawing &&
    !hasCurrentStroke &&
    !hasDrawResumeTimer &&
    queueLength > 0
  );
}

// Reconsider the active page after every batch, including after a pen
// pause. Count ready turns only, so time spent drawing never ages a job.
const MAX_READY_SKIPS = 8;

export function takeNextReadyTileJob(queue, now = Date.now(), activePage = null) {
  if (!Array.isArray(queue) || !queue.length) return null;
  let best = -1;
  let bestRank = Infinity;
  for (let i = 0; i < queue.length; i++) {
    const job = queue[i];
    if (!job || job.notBeforeTs > now) continue;
    let rank = getTileJobPriorityRank(job.priority);
    if (activePage && job.kind === 'tiles' && job.priority !== 'low') {
      rank = job.page === activePage ? 0 : 1;
    }
    const skips = job.readySkips || 0;
    if (skips >= MAX_READY_SKIPS) rank = -skips;
    if (rank < bestRank) {
      bestRank = rank;
      best = i;
    }
  }
  if (best < 0) return null;
  const [next] = queue.splice(best, 1);
  next.readySkips = 0;
  if (next.kind !== 'completion') {
    for (const waiting of queue) {
      if (waiting && !(waiting.notBeforeTs > now)) waiting.readySkips = (waiting.readySkips || 0) + 1;
    }
  }
  return next;
}

function intersects(tile, rect) {
  return rect && tile.minX < rect.maxX && tile.maxX > rect.minX &&
    tile.minY < rect.maxY && tile.maxY > rect.minY;
}

// The prefix belongs to completed work or a batch in flight. Only the
// unsubmitted suffix may be reordered. Never query the cache in sort().
export function orderPendingTiles(job, view, focus, hasPreview) {
  const { tiles, cursor } = job;
  if (!view || tiles.length - cursor < 2) return;
  const cx = (view.minX + view.maxX) / 2;
  const cy = (view.minY + view.maxY) / 2;
  const tipVisible = focus && focus.x >= view.minX && focus.x < view.maxX &&
    focus.y >= view.minY && focus.y < view.maxY;
  const tail = tiles.slice(cursor);
  for (const tile of tail) {
    const x = tile.x + tile.w / 2;
    const y = tile.y + tile.h / 2;
    const visible = intersects(tile, view);
    const nearEdit = visible && intersects(tile, focus?.rect);
    const atTip = visible && tipVisible && focus.x >= tile.minX && focus.x < tile.maxX &&
      focus.y >= tile.minY && focus.y < tile.maxY;
    if (visible) {
      // Even among missing tiles, prefer the last erase and pen endpoint.
      const detail = nearEdit && focus.erase ? 0 : atTip ? 1 : nearEdit ? 2 : 3;
      tile.rank = (hasPreview(tile) ? 4 : 0) + detail;
    } else {
      const ahead = (x - cx) * view.dx + (y - cy) * view.dy > 0;
      tile.rank = ahead ? 8 : 9;
    }
    const dx = x - (visible && tipVisible ? focus.x : cx);
    const dy = y - (visible && tipVisible ? focus.y : cy);
    tile.distance2 = dx * dx + dy * dy;
  }
  tail.sort((a, b) => a.rank - b.rank || a.distance2 - b.distance2);
  for (let i = 0; i < tail.length; i++) tiles[cursor + i] = tail[i];
}

/**
 * Restituisce l'attesa minima in millisecondi per il prossimo job in coda
 * (`0` se almeno un job è già pronto, `null` se la coda è vuota).
 */
export function getNextTileJobDelayMs(queue, now = Date.now()) {
  if (!Array.isArray(queue) || queue.length === 0) return null;
  let minDelay = Infinity;
  for (let i = 0; i < queue.length; i++) {
    const job = queue[i];
    if (!job || !(job.notBeforeTs > now)) return 0;
    const wait = job.notBeforeTs - now;
    if (wait < minDelay) minDelay = wait;
  }
  return Number.isFinite(minDelay) ? Math.max(0, minDelay) : null;
}

/**
 * Posticipa i job di overview a bassa priorità già accodati così non partano
 * subito alla breve ripresa (`RESUME_DELAY_MS`) tra un tratto e il successivo.
 */
export function deferLowPriorityOverviewJobs(queue, now = Date.now(), minDelayMs = 1500) {
  if (!Array.isArray(queue) || queue.length === 0 || !(minDelayMs > 0)) return 0;
  const targetTs = now + minDelayMs;
  let count = 0;
  for (let i = 0; i < queue.length; i++) {
    const job = queue[i];
    if (job && job.kind === 'overview' && job.priority === 'low') {
      if (!(job.notBeforeTs >= targetTs)) {
        job.notBeforeTs = targetTs;
        count++;
      }
    }
  }
  return count;
}

