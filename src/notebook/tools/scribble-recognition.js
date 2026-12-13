/**
 * @module features/tools/scribble-recognition
 *
 * Logica pura (zero DOM / zero Worker) per il riconoscimento del gesto
 * scribble-to-erase e la verifica di eleggibilità per lo strumento attivo.
 */

import { fastHypot } from '../../shared/core/helpers.js';
import {
  resolveRecognitionPhysScale,
  scalePointsToRecognitionSpace
} from './shapes/recognition-scale.js';

export const SCRIBBLE_MIN_POINTS = 12;
export const SCRIBBLE_MIN_REVERSALS = 7;
export const SCRIBBLE_MAX_DURATION_MS = 1200;
const SCRIBBLE_MAX_BBOX_DIAGONAL = 180;
const SCRIBBLE_MAX_PATH_LEN = 1500;
const SCRIBBLE_MIN_AVG_SPEED = 100;
const SCRIBBLE_MIN_RETURN_RATIO = 0.50;
const SCRIBBLE_MIN_MULTI_RETURN_RATIO = 0.12;
const SCRIBBLE_RETURN_RADIUS = 6;
const SCRIBBLE_RETURN_SKIP = 8;
const SCRIBBLE_MAX_NET_RATIO_2D = 0.38;
const SCRIBBLE_RESAMPLE_DIST = 2.0;

function resamplePoints(pts) {
  if (pts.length === 0) return [];
  const out = [pts[0]];
  let last = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (fastHypot(p.x - last.x, p.y - last.y) >= SCRIBBLE_RESAMPLE_DIST) {
      out.push(p);
      last = p;
    }
  }
  const lastOrig = pts[pts.length - 1];
  if (out[out.length - 1] !== lastOrig) out.push(lastOrig);
  return out;
}

function computeReturnRatio(sampled, cellSize, skip) {
  const n = sampled.length;
  if (n < skip + 1) return 0;
  const cells = new Map();
  let returns = 0;
  for (let i = 0; i < n; i++) {
    const p = sampled[i];
    const cx = Math.floor(p.x / cellSize);
    const cy = Math.floor(p.y / cellSize);
    let hasReturn = false;
    for (let dx = -1; dx <= 1 && !hasReturn; dx++) {
      for (let dy = -1; dy <= 1 && !hasReturn; dy++) {
        const key = (cx + dx) + ',' + (cy + dy);
        const prevIdx = cells.get(key);
        if (prevIdx !== undefined && i - prevIdx >= skip) hasReturn = true;
      }
    }
    if (hasReturn) returns++;
    cells.set(cx + ',' + cy, i);
  }
  return returns / n;
}

function computeMultiReturnRatio(sampled, cellSize, skip) {
  const n = sampled.length;
  if (n < skip + 1) return 0;
  const cells = new Map();
  let multiReturns = 0;
  for (let i = 0; i < n; i++) {
    const p = sampled[i];
    const cx = Math.floor(p.x / cellSize);
    const cy = Math.floor(p.y / cellSize);
    const key = cx + ',' + cy;
    const arr = cells.get(key);
    if (arr) {
      let count = 0;
      for (const prevIdx of arr) if (i - prevIdx >= skip) count++;
      if (count >= 2) multiReturns++;
      arr.push(i);
    } else {
      cells.set(key, [i]);
    }
  }
  return multiReturns / n;
}

function computeNetRatio2D(sampled) {
  if (sampled.length < 2) return 1;
  const start = sampled[0];
  const end = sampled[sampled.length - 1];
  let pathLen = 0;
  for (let i = 1; i < sampled.length; i++) {
    pathLen += fastHypot(sampled[i].x - sampled[i - 1].x, sampled[i].y - sampled[i - 1].y);
  }
  if (pathLen < 1) return 1;
  return fastHypot(end.x - start.x, end.y - start.y) / pathLen;
}

export function isScribbleShape(pts, durationMs, opts = {}) {
  if (!Array.isArray(pts) || pts.length < SCRIBBLE_MIN_POINTS) return false;
  if (!durationMs || durationMs > SCRIBBLE_MAX_DURATION_MS) return false;
  const physScale = resolveRecognitionPhysScale(opts);
  const scaledPts = scalePointsToRecognitionSpace(pts, physScale);
  const sampled = resamplePoints(scaledPts);
  if (sampled.length < SCRIBBLE_MIN_POINTS) return false;
  let reversalCount = 0;
  let pathLen = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < sampled.length; i++) {
    const p = sampled[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (i > 0) pathLen += fastHypot(p.x - sampled[i - 1].x, p.y - sampled[i - 1].y);
    if (i >= 2) {
      const v1x = sampled[i - 1].x - sampled[i - 2].x;
      const v1y = sampled[i - 1].y - sampled[i - 2].y;
      const v2x = sampled[i].x - sampled[i - 1].x;
      const v2y = sampled[i].y - sampled[i - 1].y;
      if (v1x * v2x + v1y * v2y < 0) reversalCount++;
    }
  }
  const bboxW = maxX - minX;
  const bboxH = maxY - minY;
  const bboxDiag = fastHypot(bboxW, bboxH);
  const avgSpeed = pathLen / (durationMs / 1000);
  const returnRatio = computeReturnRatio(sampled, SCRIBBLE_RETURN_RADIUS, SCRIBBLE_RETURN_SKIP);
  const multiReturnRatio = computeMultiReturnRatio(sampled, SCRIBBLE_RETURN_RADIUS, SCRIBBLE_RETURN_SKIP);
  const netRatio2D = computeNetRatio2D(sampled);
  if (bboxDiag < 15) return false;
  if (bboxDiag > SCRIBBLE_MAX_BBOX_DIAGONAL) return false;
  if (pathLen > SCRIBBLE_MAX_PATH_LEN) return false;
  if (reversalCount < SCRIBBLE_MIN_REVERSALS) return false;
  if (avgSpeed < SCRIBBLE_MIN_AVG_SPEED) return false;
  if (returnRatio < SCRIBBLE_MIN_RETURN_RATIO) return false;
  if (multiReturnRatio < SCRIBBLE_MIN_MULTI_RETURN_RATIO) return false;
  if (netRatio2D > SCRIBBLE_MAX_NET_RATIO_2D) return false;
  return true;
}

export function isScribbleAllowedForTool(tool) {
  return tool !== 'eraser' && tool !== 'lasso' && tool !== 'highlighter' && tool !== 'text' && tool !== 'pencil';
}
