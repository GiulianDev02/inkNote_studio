/**
 * @module shared/persistence/thumbnail-scheduler
 *
 * Scheduler puro e testabile per la rigenerazione delle miniature con:
 *   - Cooldown minimo per chiave >= 1000 ms (`MIN_THUMBNAIL_COOLDOWN_MS`)
 *   - Rinvio automatico finché l'utente sta scrivendo (`isDrawing() === true`)
 *   - Coalescenza di richieste multiple sulla stessa chiave
 */

export const MIN_THUMBNAIL_COOLDOWN_MS = 1000;
export const DEFAULT_THUMBNAIL_DRAW_DEFER_MS = 400;

export function createThumbnailScheduler({
  minCooldownMs = MIN_THUMBNAIL_COOLDOWN_MS,
  debounceMs = MIN_THUMBNAIL_COOLDOWN_MS,
  deferWhileDrawingMs = DEFAULT_THUMBNAIL_DRAW_DEFER_MS,
  isDrawing = () => false,
  onFlush = () => {},
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id)
} = {}) {
  const safeCooldown = Math.max(
    MIN_THUMBNAIL_COOLDOWN_MS,
    Number.isFinite(Number(minCooldownMs)) ? Math.floor(Number(minCooldownMs)) : MIN_THUMBNAIL_COOLDOWN_MS
  );
  const safeDebounce = Math.max(
    0,
    Number.isFinite(Number(debounceMs)) ? Math.floor(Number(debounceMs)) : safeCooldown
  );
  const safeDeferMs = Math.max(
    50,
    Number.isFinite(Number(deferWhileDrawingMs)) ? Math.floor(Number(deferWhileDrawingMs)) : DEFAULT_THUMBNAIL_DRAW_DEFER_MS
  );

  /** @type {Map<string, { key: string, meta: any, timerId: any, dueAt: number }>} */
  const _entries = new Map();
  /** @type {Map<string, number>} */
  const _lastRunAt = new Map();
  let _disposed = false;

  const _clearEntryTimer = (entry) => {
    if (entry && entry.timerId !== null && entry.timerId !== undefined) {
      clearTimer(entry.timerId);
      entry.timerId = null;
    }
  };

  const _attemptRun = (key) => {
    if (_disposed) return;
    const entry = _entries.get(key);
    if (!entry) return;
    entry.timerId = null;

    if (isDrawing()) {
      entry.dueAt = now() + safeDeferMs;
      entry.timerId = setTimer(() => _attemptRun(key), safeDeferMs);
      return;
    }

    const lastRun = _lastRunAt.get(key) || 0;
    const elapsed = lastRun > 0 ? now() - lastRun : Infinity;
    if (lastRun > 0 && elapsed < safeCooldown) {
      const waitMs = Math.max(1, safeCooldown - elapsed);
      entry.dueAt = now() + waitMs;
      entry.timerId = setTimer(() => _attemptRun(key), waitMs);
      return;
    }

    _entries.delete(key);
    _lastRunAt.set(key, now());
    try {
      Promise.resolve(onFlush(key, entry.meta)).catch(() => {});
    } catch {}
  };

  const schedule = (key, meta = undefined) => {
    if (_disposed || key == null || key === '') return;
    const normKey = String(key);

    let entry = _entries.get(normKey);
    if (!entry) {
      entry = { key: normKey, meta, timerId: null, dueAt: 0 };
      _entries.set(normKey, entry);
    } else if (meta !== undefined) {
      entry.meta = meta;
    }

    const lastRun = _lastRunAt.get(normKey) || 0;
    const elapsed = lastRun > 0 ? now() - lastRun : Infinity;
    const cooldownWait = (lastRun > 0 && elapsed < safeCooldown)
      ? (safeCooldown - elapsed)
      : 0;
    const delay = Math.max(safeDebounce, cooldownWait);

    _clearEntryTimer(entry);
    entry.dueAt = now() + delay;
    entry.timerId = setTimer(() => _attemptRun(normKey), delay);
  };

  const cancel = (key) => {
    if (key == null) return false;
    const normKey = String(key);
    const entry = _entries.get(normKey);
    if (!entry) return false;
    _clearEntryTimer(entry);
    _entries.delete(normKey);
    return true;
  };

  const cancelAll = () => {
    for (const entry of _entries.values()) {
      _clearEntryTimer(entry);
    }
    _entries.clear();
    _lastRunAt.clear();
  };

  const flush = async (key, { ignoreDrawing = false } = {}) => {
    if (_disposed || key == null) return false;
    const normKey = String(key);
    const entry = _entries.get(normKey);
    if (!entry) return false;
    if (!ignoreDrawing && isDrawing()) {
      if (entry.timerId == null) {
        entry.dueAt = now() + safeDeferMs;
        entry.timerId = setTimer(() => _attemptRun(normKey), safeDeferMs);
      }
      return false;
    }
    _clearEntryTimer(entry);
    _entries.delete(normKey);
    _lastRunAt.set(normKey, now());
    await onFlush(normKey, entry.meta);
    return true;
  };

  const hasPending = (key) => (key != null ? _entries.has(String(key)) : _entries.size > 0);
  const getPendingKeys = () => Array.from(_entries.keys());
  const getLastRunAt = (key) => _lastRunAt.get(String(key)) || 0;

  const dispose = () => {
    _disposed = true;
    cancelAll();
  };

  return {
    minCooldownMs: safeCooldown,
    debounceMs: safeDebounce,
    deferWhileDrawingMs: safeDeferMs,
    schedule,
    flush,
    cancel,
    cancelAll,
    hasPending,
    getPendingKeys,
    getLastRunAt,
    dispose
  };
}
