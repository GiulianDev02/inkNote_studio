/**
 * @module notebook/editor/pdf-export.worker
 *
 * Web Worker dedicato all'esportazione PDF A4 fuori dal thread UI.
 */

import { buildPdfDocumentCore } from './pdf-export-core.js';

import { decodePdfPage } from './pdf-page.js';

// Backpressure: one outstanding request per document. The next page is not
// prepared until the previous page has been added to the PDF.
const waiting = new Map();

function requestPage(id, index) {
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    self.postMessage({ id, type: 'requestPage', index });
  });
}

self.onmessage = async (e) => {
  const { id, type, payload } = e.data || {};
  if (type === 'page') {
    const pending = waiting.get(id);
    if (!pending) return;
    waiting.delete(id);
    if (e.data.error) pending.reject(new Error(e.data.error));
    else pending.resolve(e.data.page);
    return;
  }
  if (type !== 'buildPdf') {
    self.postMessage({ id, ok: false, error: `Unknown pdf worker message type: ${type}` });
    return;
  }

  try {
    const pdfBytes = await buildPdfDocumentCore(payload, (done, total) => {
      self.postMessage({ id, progress: { done, total } });
    }, async index => decodePdfPage(await requestPage(id, index)));
    const out = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes);
    const buffer = out.byteOffset === 0 && out.byteLength === out.buffer.byteLength
      ? out.buffer
      : out.slice().buffer;
    self.postMessage({ id, ok: true, buffer }, [buffer]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  } finally {
    waiting.delete(id);
  }
};
