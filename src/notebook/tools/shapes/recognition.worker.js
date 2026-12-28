/**
 * @module notebook/tools/shapes/recognition.worker
 *
 * Web Worker dedicato per i filtri di riconoscimento al rilascio
 * (frecce, linee ultra-dritte, parentesi/simboli matematici, lettere greche),
 * così l'alzata della penna non rallenta mai il thread principale né contende
 * la coda di rendering tile.
 */

import { recognizeCadWriting } from '../cad/cad-dimensioning.js';
import { createDigitModel } from './vector/digits.js';
import { runReleaseRecognitionCore } from './release-recognition-core.js';
import {
  computePostSmoothedPoints,
  normalizeSmoothingAlgorithm,
  releasePostSmoothingScratch
} from '../filters/post-smoothing.js';
import { releaseDiagonalWobbleScratch } from '../filters/diagonal-wobble-filter.js';
import { unpackStrokePointsFromFloat32 } from '../filters/packed-stroke-points.js';

const WORKER_SCRATCH_IDLE_MS = 10000;
let _idleReleaseTimer = null;

function _clearIdleTimer() {
  if (_idleReleaseTimer !== null) {
    clearTimeout(_idleReleaseTimer);
    _idleReleaseTimer = null;
  }
}

function _scheduleScratchRelease() {
  _clearIdleTimer();
  _idleReleaseTimer = setTimeout(() => {
    _idleReleaseTimer = null;
    releasePostSmoothingScratch();
    releaseDiagonalWobbleScratch();
  }, WORKER_SCRATCH_IDLE_MS);
}

function _extractSmoothPoints(payload) {
  if (payload?.packedPoints instanceof Float32Array) {
    return unpackStrokePointsFromFloat32(
      payload.packedPoints,
      payload.pointCount || 0,
      payload.baseTsMs || 0
    );
  }
  return Array.isArray(payload?.points) ? payload.points : [];
}

function _runSmoothPayload(payload) {
  const {
    smoothness = 0,
    algorithm = 'auto',
    platform = 'desktop',
    captureScale = 1.0,
    enableDiagonalWobbleFilter = false,
    diagonalWobbleStrength = 65,
    enableZoomOutPostSmoothing = true,
    physicalDensityRatio = null
  } = payload || {};
  const points = _extractSmoothPoints(payload);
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

// Load once, on numeric calibration or the first digit.
let digitModel;
function predictDigit(paths, profile) {
  digitModel ??= createDigitModel();
  return digitModel(paths, profile);
}

let _cachedUserSymbolProfile = null;

function _runRecognitionWithCachedProfile(payload) {
  if (!payload || typeof payload !== 'object') return { matched: false };
  const effective = payload.userProfile !== undefined
    ? payload
    : { ...payload, userProfile: _cachedUserSymbolProfile };
  return runReleaseRecognitionCore({ ...effective, predictDigit });
}

self.onmessage = (e) => {
  const { id, type, payload, smoothPayload } = e.data || {};
  _clearIdleTimer();
  try {
    if (type === 'setUserSymbolProfile') {
      _cachedUserSymbolProfile = payload || null;
      if (Object.keys(payload?.symbols ?? {}).some(key => key.startsWith('digit_'))) {
        digitModel ??= createDigitModel();
      }
      // FIFO with recognition requests. Never train on a pointer event.
      digitModel?.prepare(_cachedUserSymbolProfile);
      self.postMessage({ id, ok: true, result: true });
      return;
    }
    if (type === 'cadNumber') {
      const result = recognizeCadWriting(payload.strokes, payload.angleRad, {
        physScale: payload.physScale, userProfile: _cachedUserSymbolProfile, predictDigit, preview: payload.preview
      });
      self.postMessage({ id, ok: true, result });
      return;
    }
    if (type === 'recognizeRelease') {
      const result = _runRecognitionWithCachedProfile(payload);
      self.postMessage({ id, ok: true, result });
      return;
    }
    if (type === 'smoothStroke') {
      const result = _runSmoothPayload(payload);
      self.postMessage({ id, ok: true, result });
      return;
    }
    if (type === 'recognizeAndSmooth') {
      const recogResult = _runRecognitionWithCachedProfile(payload);
      let smoothedPoints = null;
      const hasSmoothPoints = smoothPayload && (
        Array.isArray(smoothPayload.points) ||
        smoothPayload.packedPoints instanceof Float32Array
      );
      if ((!recogResult || !recogResult.matched) && hasSmoothPoints) {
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
  } finally {
    _scheduleScratchRelease();
  }
};
