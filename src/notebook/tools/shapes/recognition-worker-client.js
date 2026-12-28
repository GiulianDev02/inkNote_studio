/**
 * @module notebook/tools/shapes/recognition-worker-client
 *
 * Dispatcher asincrono verso `recognition.worker.js` (`?worker&inline`) per eseguire
 * i filtri di riconoscimento forme/simboli al rilascio in un thread separato,
 * mantenendo reattività istantanea su `pointerup` e fallback sicuro su main thread.
 */

import RecognitionWorker from './recognition.worker.js?worker&inline';

const MAX_WORKER_CONSECUTIVE_FAILURES = 3;
const WORKER_RETRY_BACKOFF_MS = 2500;

let _worker = null;
let _workerFailed = false;
let _workerFailCount = 0;
let _workerRetryAfterTs = 0;
let _nextId = 1;
let _pendingProfile = null;
const _pending = new Map();

function _isInRetryBackoff() {
  return _workerRetryAfterTs > 0 && Date.now() < _workerRetryAfterTs;
}

export function isRecognitionWorkerAvailable() {
  return !_workerFailed && !_isInRetryBackoff() && typeof Worker !== 'undefined';
}

function _getWorker() {
  if (!isRecognitionWorkerAvailable()) return null;
  if (_worker) return _worker;
  try {
    const instance = new RecognitionWorker();
    _worker = instance;
    instance.onmessage = (e) => {
      if (_worker !== instance) return;
      const { id, ok, result, error } = e.data || {};
      if (ok) {
        _workerFailCount = 0;
        _workerRetryAfterTs = 0;
      }
      const entry = _pending.get(id);
      if (!entry) return;
      _pending.delete(id);
      if (ok) entry.resolve(result);
      else entry.reject(new Error(error || 'recognition worker error'));
    };
    instance.onerror = (e) => {
      if (_worker !== instance) return;
      console.warn('[recognition-worker] Worker error, fallback temporaneo main thread:', e.message || e);
      try { instance.terminate(); } catch {}
      if (_worker === instance) {
        _worker = null;
      }
      const err = new Error(e.message || 'recognition worker fatal error');
      for (const p of _pending.values()) p.reject(err);
      _pending.clear();
      _workerFailCount += 1;
      if (_workerFailCount >= MAX_WORKER_CONSECUTIVE_FAILURES) {
        _workerFailed = true;
        _workerRetryAfterTs = 0;
      } else {
        _workerRetryAfterTs = Date.now() + WORKER_RETRY_BACKOFF_MS * _workerFailCount;
      }
    };
    if (_pendingProfile) {
      instance.postMessage({ id: _nextId++, type: 'setUserSymbolProfile', payload: _pendingProfile });
    }
    return instance;
  } catch (err) {
    terminateRecognitionWorker();
    console.warn('[recognition-worker] Worker non disponibile, fallback main thread:', err);
    _workerFailed = true;
    return null;
  }
}

function _collectTransferables(...objs) {
  const list = [];
  for (let i = 0; i < objs.length; i++) {
    const buf = objs[i]?.packedPoints;
    if (buf instanceof Float32Array && buf.byteLength > 0 && !list.includes(buf.buffer)) {
      list.push(buf.buffer);
    }
  }
  return list.length > 0 ? list : undefined;
}

export function recognizeCadNumberInWorker(payload) {
  const worker = _getWorker();
  if (!worker) return null;
  return new Promise((resolve, reject) => {
    const id = _nextId++;
    _pending.set(id, { resolve, reject, recognition: 'cad' });
    try {
      worker.postMessage({ id, type: 'cadNumber', payload });
    } catch (error) {
      _pending.delete(id);
      reject(error);
    }
  });
}

export function smoothStrokeInFastWorker(payload) {
  const worker = _getWorker();
  if (!worker) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const id = _nextId++;
    _pending.set(id, { resolve, reject });
    try {
      const transfer = _collectTransferables(payload);
      if (transfer) {
        worker.postMessage({ id, type: 'smoothStroke', payload }, transfer);
      } else {
        worker.postMessage({ id, type: 'smoothStroke', payload });
      }
    } catch (err) {
      _pending.delete(id);
      reject(err);
    }
  });
}

export function recognizeAndSmoothInWorker(payload, smoothPayload = null) {
  const worker = _getWorker();
  if (!worker) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const id = _nextId++;
    _pending.set(id, { resolve, reject, recognition: 'ink' });
    try {
      const transfer = _collectTransferables(payload, smoothPayload);
      if (transfer) {
        worker.postMessage({ id, type: 'recognizeAndSmooth', payload, smoothPayload }, transfer);
      } else {
        worker.postMessage({ id, type: 'recognizeAndSmooth', payload, smoothPayload });
      }
    } catch (err) {
      _pending.delete(id);
      reject(err);
    }
  });
}

export function setUserSymbolProfileInWorker(profile) {
  if (_pendingProfile === profile) return;
  _pendingProfile = profile || null;
  // Do not apply a queued conversion using another account's output.
  for (const [id, request] of _pending) {
    if (!request.recognition) continue;
    _pending.delete(id);
    request.resolve(request.recognition === 'cad' ? null : { recogResult: { matched: false } });
  }
  if (!_worker) {
    if (Object.keys(profile?.symbols ?? {}).some(id => id.startsWith('digit_'))) _getWorker();
    return;
  }
  try {
    _worker.postMessage({ id: _nextId++, type: 'setUserSymbolProfile', payload: _pendingProfile });
  } catch {
    terminateRecognitionWorker();
  }
}

export function terminateRecognitionWorker() {
  if (_worker) {
    try { _worker.terminate(); } catch {}
    _worker = null;
    for (const p of _pending.values()) p.reject(new Error('recognition worker terminated'));
    _pending.clear();
  }
}
