/**
 * @module notebook/tools/shapes/recognition.worker
 *
 * Web Worker dedicato per i filtri di riconoscimento al rilascio
 * (frecce, linee ultra-dritte, parentesi/simboli matematici, lettere greche),
 * così l'alzata della penna non rallenta mai il thread principale né contende
 * la coda di rendering tile.
 */

import { runReleaseRecognitionCore } from './release-recognition-core.js';

self.onmessage = (e) => {
  const { id, type, payload } = e.data || {};
  try {
    if (type === 'recognizeRelease') {
      const result = runReleaseRecognitionCore(payload);
      self.postMessage({ id, ok: true, result });
      return;
    }
    self.postMessage({ id, ok: false, error: `Unknown recognition worker task: ${type}` });
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  }
};
