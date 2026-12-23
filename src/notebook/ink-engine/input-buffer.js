/**
 * @module notebook/ink-engine/input-buffer
 *
 * STAGE 1 — Cattura Input & Buffering (`pointermove` -> buffer rAF):
 *   - Estrazione puramente sincrona dei sottocampioni coalesced (`extractPointerEventsBatch`)
 *   - Conversione in coordinate logiche pagina (0..PAGE_WIDTH, 0..PAGE_HEIGHT) + tilt + pressione
 *   - Accodamento a zero allocazioni nel doppio buffer preallocato `_bufferA` / `_bufferB`
 *   - Nessun calcolo di deduplica, centroide, stabilizzazione o budget su `pointermove`
 */

import { recordDisplayFrameInterval } from '../platform/profiles/index.js';
import { getCanvasCoords, getScreenCanvasCoords, resetPointPool } from '../tools/pointer-utils.js';
import {
  extractPointerEventsBatch,
  filterUnseenPointerMoveEvents,
  resolveBatchEventTimestamps
} from '../tools/raw-pointer-helpers.js';

const _bufferA = [];
const _bufferB = [];
const _batchTsScratch = [];
let _activeBuffer = _bufferA;

const _flushState = { rafId: null, pageData: null, handler: null };
let _lastRafFrameTs = 0;

export function takePendingBatch() {
  const batch = _activeBuffer;
  _activeBuffer = (_activeBuffer === _bufferA) ? _bufferB : _bufferA;
  _activeBuffer.length = 0;
  return batch;
}

export function pushPointsToBatch(points) {
  if (!Array.isArray(points) || points.length === 0) return;
  for (let i = 0; i < points.length; i++) {
    _activeBuffer.push(points[i]);
  }
}

export function getPendingBatchPoints() {
  return _activeBuffer;
}

/**
 * Estrae e converte gli eventi coalesced di un `pointermove` direttamente nel
 * buffer rAF attivo senza alcuna decimazione sincrona.
 * Se `coordSpace === 'screen'`, cattura direttamente in pixel CSS schermo senza scalare per lo zoom.
 * Ritorna il numero di campioni accodati.
 */
export function capturePointerEventBatchToBuffer(e, canvas, {
  fallbackPointerType = null,
  pressureCtx = null,
  onPoint = null,
  filterEvent = null,
  coordSpace = 'page',
  prevTimeStamp = 0,
  stepDtMs = 8.33,
  minExclusiveTs = 0
} = {}) {
  if (!e || !canvas) return 0;
  const rawEvents = extractPointerEventsBatch(e);
  if (rawEvents.length === 0) return 0;
  const events = minExclusiveTs > 0
    ? filterUnseenPointerMoveEvents(rawEvents, minExclusiveTs)
    : rawEvents;
  if (events.length === 0) return 0;

  const timestamps = resolveBatchEventTimestamps(events, e, {
    prevTimeStamp,
    stepDtMs,
    out: _batchTsScratch
  });
  const fallbackType = fallbackPointerType || e.pointerType || '';
  const useScreen = coordSpace === 'screen';
  let queuedCount = 0;
  for (let i = 0; i < events.length; i++) {
    const subEv = events[i];
    if (filterEvent && filterEvent(subEv, i, events) === false) {
      continue;
    }
    const pt = useScreen
      ? getScreenCanvasCoords(subEv, canvas, fallbackType, pressureCtx, false)
      : getCanvasCoords(subEv, canvas, fallbackType, pressureCtx, false);
    if (timestamps[i] > 0) {
      pt.timeStamp = timestamps[i];
    }
    if (onPoint) onPoint(pt, subEv);
    _activeBuffer.push(pt);
    queuedCount++;
  }
  return queuedCount;
}

function _onRafTick(rafTs = 0) {
  _flushState.rafId = null;
  if (Number.isFinite(rafTs) && rafTs > 0) {
    if (_lastRafFrameTs > 0) {
      recordDisplayFrameInterval(rafTs - _lastRafFrameTs);
    }
    _lastRafFrameTs = rafTs;
  }
  const pageData = _flushState.pageData;
  const handler = _flushState.handler;
  const batch = takePendingBatch();
  _flushState.pageData = null;
  try {
    if (handler) handler(pageData, batch);
  } finally {
    batch.length = 0;
    resetPointPool();
  }
}

export function scheduleInputFlush(pageData, handler) {
  _flushState.pageData = pageData;
  if (handler) _flushState.handler = handler;
  if (_flushState.rafId !== null) return;
  _flushState.rafId = requestAnimationFrame(_onRafTick);
}

export function cancelInputFlush() {
  if (_flushState.rafId !== null) {
    cancelAnimationFrame(_flushState.rafId);
    _flushState.rafId = null;
  }
  _activeBuffer.length = 0;
  _flushState.pageData = null;
  resetPointPool();
}

export function forceInputFlushNow(pageData, handler) {
  if (_flushState.rafId !== null) {
    cancelAnimationFrame(_flushState.rafId);
    _flushState.rafId = null;
  }
  const batch = takePendingBatch();
  _flushState.pageData = null;
  const targetHandler = handler || _flushState.handler;
  try {
    if (targetHandler) targetHandler(pageData, batch);
  } finally {
    batch.length = 0;
    resetPointPool();
  }
}
