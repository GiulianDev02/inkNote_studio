/**
 * @module notebook/editor/pdf-export-client
 *
 * Dispatcher per `pdf-export.worker.js` (`?worker&inline`) con fallback
 * automatico su main thread se i Web Worker / OffscreenCanvas non sono supportati.
 */

import { preparePdfPage, serializePdfPage } from './pdf-page.js';

const PDF_WORKER_IDLE_MS = 10000;

let _worker = null;
let _workerFailed = false;
let _nextId = 1;
let _idleTerminateTimer = null;
const _pending = new Map();

function _clearIdleTerminateTimer() {
  if (_idleTerminateTimer !== null) {
    clearTimeout(_idleTerminateTimer);
    _idleTerminateTimer = null;
  }
}

function _scheduleIdleTerminate() {
  _clearIdleTerminateTimer();
  if (!_worker || _pending.size > 0) return;
  _idleTerminateTimer = setTimeout(() => {
    _idleTerminateTimer = null;
    if (_pending.size === 0) {
      terminatePdfExportWorker();
    }
  }, PDF_WORKER_IDLE_MS);
}

function _supportsPdfWorker() {
  return (
    typeof Worker !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined'
  );
}

async function _getWorker() {
  if (_workerFailed) return null;
  if (!_supportsPdfWorker()) {
    _workerFailed = true;
    return null;
  }
  if (_worker) return _worker;
  try {
    const { default: PdfExportWorker } = await import('./pdf-export.worker.js?worker&inline');
    if (_workerFailed) return null;
    if (_worker) return _worker;
    const worker = new PdfExportWorker();
    _worker = worker;
    _worker.onmessage = (e) => {
      const { id, ok, buffer, progress, error } = e.data || {};
      const entry = _pending.get(id);
      if (!entry) return;
      if (e.data.type === 'requestPage') {
        const { index } = e.data;
        try {
          const { page, transfer } = preparePdfPage(entry.pages[index], index);
          worker.postMessage({ id, type: 'page', page }, transfer);
        } catch (err) {
          worker.postMessage({ id, type: 'page', error: err?.message || 'Page unavailable' });
        }
        return;
      }
      if (progress) {
        if (entry.onProgress) entry.onProgress(progress.done, progress.total);
        return;
      }
      _pending.delete(id);
      if (ok && buffer) {
        entry.resolve(new Uint8Array(buffer));
      } else {
        entry.reject(new Error(error || 'pdf worker error'));
      }
    };
    _worker.onmessageerror = _worker.onerror = (e) => {
      if (_worker !== worker) return;
      worker.terminate();
      console.warn('[pdf-export] Worker error, fallback main thread:', e.message || e);
      const err = new Error(e.message || 'pdf worker fatal error');
      for (const p of _pending.values()) p.reject(err);
      _pending.clear();
      _worker = null;
      _workerFailed = true;
    };
    return _worker;
  } catch (err) {
    console.warn('[pdf-export] Worker non disponibile, fallback main thread:', err);
    _workerFailed = true;
    return null;
  }
}

export async function generatePdfBytesOffThread(payload, onProgress = null) {
  _clearIdleTerminateTimer();
  // The modal locks edits. Freeze order, keeping page references local.
  const { pages: source = [], ...settings } = payload;
  const pages = source.slice();
  settings.pageCount = pages.length;
  const worker = await _getWorker();
  if (worker) {
    try {
      return await new Promise((resolve, reject) => {
        const id = _nextId++;
        _pending.set(id, { resolve, reject, onProgress, pages });
        try {
          worker.postMessage({ id, type: 'buildPdf', payload: settings });
        } catch (err) {
          _pending.delete(id);
          reject(err);
        }
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      // All input buffers remain intact after a worker failure.
    } finally {
      _scheduleIdleTerminate();
    }
  }
  const { buildPdfDocumentCore } = await import('./pdf-export-core.js');
  return buildPdfDocumentCore(settings, onProgress, index => serializePdfPage(pages[index], index));
}

export function terminatePdfExportWorker() {
  _clearIdleTerminateTimer();
  if (_worker) {
    try { _worker.terminate(); } catch {}
    _worker = null;
    for (const p of _pending.values()) p.reject(new globalThis.DOMException('PDF export stopped', 'AbortError'));
    _pending.clear();
  }
}
