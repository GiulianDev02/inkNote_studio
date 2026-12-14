/**
 * @module notebook/tools/shapes/recognition.worker
 *
 * Web Worker dedicato per i filtri di riconoscimento al rilascio
 * (frecce, linee ultra-dritte, parentesi/simboli matematici, lettere greche),
 * così l'alzata della penna non rallenta mai il thread principale né contende
 * la coda di rendering tile.
 */

import { runReleaseRecognitionCore } from './release-recognition-core.js';
import {
  computePostSmoothedPoints,
  normalizeSmoothingAlgorithm
} from '../filters/post-smoothing.js';

function _runSmoothPayload(payload) {
  const {
    points = [],
    smoothness = 0,
    algorithm = 'auto',
    platform = 'desktop',
    captureScale = 1.0,
    enableDiagonalWobbleFilter = true,
    diagonalWobbleStrength = 65,
    enableZoomOutPostSmoothing = true,
    physicalDensityRatio = null
  } = payload || {};
  const algo = normalizeSmoothingAlgorithm(algorithm);
  return computePostSmoothedPoints(points, {
    smoothness,
    algorithm: algo,
    platform,
    captureScale,
    enableDiagonalWobbleFilter,
    diagonalWobbleStrength,
    enableZoomOutPostSmoothing,
    physicalDensityRatio
  });
}

self.onmessage = (e) => {
  const { id, type, payload, smoothPayload } = e.data || {};
  try {
    if (type === 'recognizeRelease') {
      const result = runReleaseRecognitionCore(payload);
      self.postMessage({ id, ok: true, result });
      return;
    }
    if (type === 'smoothStroke') {
      const result = _runSmoothPayload(payload);
      self.postMessage({ id, ok: true, result });
      return;
    }
    if (type === 'recognizeAndSmooth') {
      const recogResult = runReleaseRecognitionCore(payload);
      let smoothedPoints = null;
      if ((!recogResult || !recogResult.matched) && smoothPayload && Array.isArray(smoothPayload.points)) {
        smoothedPoints = _runSmoothPayload(smoothPayload);
      }
      self.postMessage({
        id,
        ok: true,
        result: { recogResult, smoothedPoints }
      });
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
