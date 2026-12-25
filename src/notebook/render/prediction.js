// ============================================================
// PREDICTED EVENTS: maschera la latenza del driver penna.
// Canvas separato, DPR 1, effimero: clear ad ogni frame.
// Solo per pointerType 'pen' e solo se il browser supporta
// PointerEvent.getPredictedEvents().
// ============================================================

import { activeInkTiming } from '../ink-engine/input-diagnostics.js';
import { state } from '../../shared/core/state.js';
import { fastHypot } from '../../shared/core/helpers.js';
import { PAGE_WIDTH, PAGE_HEIGHT, getStrokeBaseSize, resolveStrokeWidthScale, getEffectiveColor, isPaperDark } from './canvas-helpers.js';
import {
  getDeviceProfile,
  getPenCapabilities,
  getAdaptivePredictionDpr
} from '../platform/profiles/index.js';
import { getPressureParams, computePredictionWidth } from '../tools/ink/pen-style.js';
import { predictKalman2DFromTrail } from './kalman-predictor.js';

export const PREDICTION_ALPHA = 0.80;
export const PREDICTION_SUBPIXEL_SKIP_PX = 0.25;
export const PREDICTION_SUBPIXEL_SKIP_SQ = PREDICTION_SUBPIXEL_SKIP_PX * PREDICTION_SUBPIXEL_SKIP_PX;
export const PREDICTION_MAX_ADVANCE_PX = 24;
export const PREDICTION_MAX_NATIVE_POINTS = 2;

export function acquirePredictionContext(canvas) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  try {
    return canvas.getContext('2d', { desynchronized: true }) || canvas.getContext('2d');
  } catch {
    return canvas.getContext('2d');
  }
}

export function createPredictionRawRing(capacity = 6) {
  const cap = Math.max(2, capacity | 0);
  return {
    cap,
    head: 0,
    count: 0,
    xs: new Float64Array(cap),
    ys: new Float64Array(cap),
    ts: new Float64Array(cap)
  };
}

export function recordPredictionRawPoint(
  ring,
  pt,
  isScreen = false,
  rectScaleX = 1.0,
  rectScaleY = 1.0,
  minMovePagePx = 0.12
) {
  if (!ring || !pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return false;
  const sx = Number.isFinite(rectScaleX) && rectScaleX > 0 ? rectScaleX : 1.0;
  const sy = Number.isFinite(rectScaleY) && rectScaleY > 0 ? rectScaleY : 1.0;
  const px = isScreen ? (pt.x * sx) : pt.x;
  const py = isScreen ? (pt.y * sy) : pt.y;
  const ts = Number.isFinite(pt.timeStamp) && pt.timeStamp > 0 ? pt.timeStamp : 0;
  const cap = ring.cap;

  if (ring.count > 0) {
    const lastIdx = (ring.head - 1 + cap) % cap;
    const prevTs = ring.ts[lastIdx];
    if (ts > 0 && prevTs > 0 && ts < prevTs) {
      ring.head = 0;
      ring.count = 0;
    } else {
      const dx = px - ring.xs[lastIdx];
      const dy = py - ring.ys[lastIdx];
      if (dx * dx + dy * dy < minMovePagePx * minMovePagePx) {
        ring.xs[lastIdx] = px;
        ring.ys[lastIdx] = py;
        if (ts > 0) ring.ts[lastIdx] = ts;
        return true;
      }
    }
  }

  ring.xs[ring.head] = px;
  ring.ys[ring.head] = py;
  ring.ts[ring.head] = ts;
  ring.head = (ring.head + 1) % cap;
  if (ring.count < cap) ring.count++;
  return true;
}

export const COMPACT_PRED_MIN_CSS_PX = 192;
export const COMPACT_PRED_STEP_CSS_PX = 64;

/**
 * Calcola dinamicamente l'orizzonte temporale (ms) della predizione cinematica
 * calibrato per la scrittura fluida senza sovraelongazioni (~17 ms a 60Hz,
 * ~9.4 ms a 120Hz, ~7 ms a 240Hz) con leggero compenso ad alti livelli di
 * stabilizzazione e opzionale ancoraggio alla fase VSync (`eventTimeStamp`/`nowTs`).
 */
export function computeDynamicPredictionHorizonMs({
  frameMedianDtMs = null,
  defaultDtMs = 16.67,
  stabilization = 0.30,
  eventTimeStamp = null,
  nowTs = null
} = {}) {
  const baseFrameDt = (Number.isFinite(frameMedianDtMs) && frameMedianDtMs >= 3.5 && frameMedianDtMs <= 34)
    ? frameMedianDtMs
    : (Number.isFinite(defaultDtMs) && defaultDtMs >= 3.5 && defaultDtMs <= 34 ? defaultDtMs : 16.67);
  let horizon = Math.min(18, Math.max(7.0, baseFrameDt * 0.95 + 1.5));
  if (Number.isFinite(eventTimeStamp) && eventTimeStamp > 0 &&
      Number.isFinite(nowTs) && nowTs >= eventTimeStamp && (nowTs - eventTimeStamp) <= 80) {
    const sampleAgeMs = Math.min(baseFrameDt * 1.25, nowTs - eventTimeStamp);
    const maxVsyncHorizon = Math.min(26, baseFrameDt * 1.45 + 3.0);
    horizon = Math.min(maxVsyncHorizon, Math.max(7.0, baseFrameDt * 0.95 + sampleAgeMs * 0.65 + 1.0));
  }
  const stab = Math.max(0, Math.min(1, Number.isFinite(stabilization) ? stabilization : 0));
  if (stab > 0.35) {
    const extraFrac = (stab - 0.35) / 0.65;
    horizon += Math.pow(extraFrac, 1.3) * Math.min(3.5, baseFrameDt * 0.22);
  }
  return Math.round(horizon * 100) / 100;
}

const BASE_PRED_CAP = 64;
const MAX_RETAINED_PRED_CAP = 256;
let _predCap = BASE_PRED_CAP;
let _predPtsX = new Float64Array(_predCap);
let _predPtsY = new Float64Array(_predCap);
const _KIN_TRAIL_CAP = 20;
const _kinTrailX = new Float64Array(_KIN_TRAIL_CAP);
const _kinTrailY = new Float64Array(_KIN_TRAIL_CAP);
const _kinTrailTs = new Float64Array(_KIN_TRAIL_CAP);
const _strokePredFilterState = new WeakMap();
const _kalmanOpts = {
  invScale: 1.0,
  accGain: 0.55,
  defaultDtMs: 16.67
};
const _kalmanOut = {
  valid: false,
  hasTs: false,
  vx: 0,
  vy: 0,
  ax: 0,
  ay: 0,
  speed: 0,
  advX: 0,
  advY: 0
};

function _ensurePredCapacity(needed) {
  if (needed <= _predCap) return;
  while (_predCap < needed) _predCap *= 2;
  const nextX = new Float64Array(_predCap);
  const nextY = new Float64Array(_predCap);
  nextX.set(_predPtsX);
  nextY.set(_predPtsY);
  _predPtsX = nextX;
  _predPtsY = nextY;
}

function _trimPredBuffersIfOversized() {
  if (_predCap > MAX_RETAINED_PRED_CAP) {
    _predCap = BASE_PRED_CAP;
    _predPtsX = new Float64Array(BASE_PRED_CAP);
    _predPtsY = new Float64Array(BASE_PRED_CAP);
  }
}

function _populateKinematicTrail({
  strokePoints,
  bridgePoints,
  hoverTrail = null,
  rawRing = null,
  bridgeCoordSpace = 'page',
  bridgeScaleX = 1.0,
  bridgeScaleY = 1.0,
  invScale = 1.0
}) {
  let n = 0;
  const strokeLen = Array.isArray(strokePoints) ? strokePoints.length : 0;
  const bridgeLen = Array.isArray(bridgePoints) ? bridgePoints.length : 0;
  const rawCount = rawRing && rawRing.count > 0 ? rawRing.count : 0;
  const isScreenBridge = bridgeCoordSpace === 'screen';
  const totalContactCount = Math.max(strokeLen, rawCount) + bridgeLen;
  const useHoverSeed = totalContactCount < 3 && Array.isArray(hoverTrail) && hoverTrail.length >= 2;

  if (useHoverSeed) {
    const start = Math.max(0, hoverTrail.length - 4);
    for (let i = start; i < hoverTrail.length && n < _KIN_TRAIL_CAP; i++) {
      const p = hoverTrail[i];
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        _kinTrailX[n] = p.x;
        _kinTrailY[n] = p.y;
        _kinTrailTs[n] = Number.isFinite(p.timeStamp) ? p.timeStamp : NaN;
        n++;
      }
    }
  }

  let hasAuthoritativeRawRing = false;
  let lastRawTs = 0;
  if (rawCount >= 2 || (useHoverSeed && rawCount >= 1)) {
    hasAuthoritativeRawRing = true;
    const cap = rawRing.cap;
    const startIdx = (rawRing.head - rawCount + cap) % cap;
    for (let i = 0; i < rawCount && n < _KIN_TRAIL_CAP; i++) {
      const slot = (startIdx + i) % cap;
      const rx = rawRing.xs[slot];
      const ry = rawRing.ys[slot];
      if (Number.isFinite(rx) && Number.isFinite(ry)) {
        const ts = rawRing.ts[slot] > 0 ? rawRing.ts[slot] : NaN;
        _kinTrailX[n] = rx;
        _kinTrailY[n] = ry;
        _kinTrailTs[n] = ts;
        if (Number.isFinite(ts) && ts > lastRawTs) lastRawTs = ts;
        n++;
      }
    }
  } else if (strokeLen > 0) {
    const start = Math.max(0, strokeLen - 6);
    for (let i = start; i < strokeLen && n < _KIN_TRAIL_CAP; i++) {
      const p = strokePoints[i];
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        _kinTrailX[n] = p.x;
        _kinTrailY[n] = p.y;
        _kinTrailTs[n] = Number.isFinite(p.timeStamp) ? p.timeStamp : NaN;
        n++;
      }
    }
  }

  if (bridgeLen > 0) {
    const start = Math.max(0, bridgeLen - 6);
    for (let i = start; i < bridgeLen && n < _KIN_TRAIL_CAP; i++) {
      const p = bridgePoints[i];
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      // rawRing e bridgePoints ricevono gli stessi campioni in moveInkStroke:
      // quando rawRing è popolato accetta dal bridge solo campioni strettamente più recenti
      // per evitare il ripiegamento a zig-zag [A, B, A, B].
      if (hasAuthoritativeRawRing) {
        const pTs = Number.isFinite(p.timeStamp) && p.timeStamp > 0 ? p.timeStamp : 0;
        if (!(pTs > 0 && lastRawTs > 0 && pTs > lastRawTs)) continue;
      }
      const bx = isScreenBridge ? (p.x * bridgeScaleX) : p.x;
      const by = isScreenBridge ? (p.y * bridgeScaleY) : p.y;
      if (n > 0) {
        const lastX = _kinTrailX[n - 1];
        const lastY = _kinTrailY[n - 1];
        if (fastHypot(bx - lastX, by - lastY) < 0.12 * invScale) {
          continue;
        }
      }
      _kinTrailX[n] = bx;
      _kinTrailY[n] = by;
      _kinTrailTs[n] = Number.isFinite(p.timeStamp) ? p.timeStamp : NaN;
      n++;
    }
  }

  return { n, useHoverSeed };
}

function _resolveTailChordTangent(n, invScale = 1.0) {
  if (n < 2) return null;
  const currX = _kinTrailX[n - 1];
  const currY = _kinTrailY[n - 1];
  const minChordPx = 2.4 * invScale;
  let refIdx = n - 2;
  let dx = currX - _kinTrailX[refIdx];
  let dy = currY - _kinTrailY[refIdx];
  let dist = fastHypot(dx, dy);
  while (dist < minChordPx && refIdx > 0) {
    refIdx--;
    dx = currX - _kinTrailX[refIdx];
    dy = currY - _kinTrailY[refIdx];
    dist = fastHypot(dx, dy);
  }
  if (dist < 0.6 * invScale) return null;
  return { ux: dx / dist, uy: dy / dist, dist, refIdx };
}

function _computeKinematicAdvance(
  n,
  useHoverSeed,
  horizonMs,
  maxAdvancePx = PREDICTION_MAX_ADVANCE_PX,
  minStepPx = 1.0,
  invScale = 1.0,
  stroke = null
) {
  const filterState = (!useHoverSeed && stroke && typeof stroke === 'object')
    ? _strokePredFilterState.get(stroke) || null
    : null;
  const resetFilterState = () => {
    if (filterState) {
      filterState.hasDir = false;
      filterState.advLen = 0;
    }
  };

  if (n < 2) {
    resetFilterState();
    return null;
  }

  const effMinStepPx = minStepPx * invScale;
  const effMaxAdvCap = maxAdvancePx * invScale;
  const minChordPx = 3.5 * invScale;
  const prevChordPx = 3.0 * invScale;

  const currX = _kinTrailX[n - 1];
  const currY = _kinTrailY[n - 1];
  let refIdx = n - 2;
  let dx = currX - _kinTrailX[refIdx];
  let dy = currY - _kinTrailY[refIdx];
  let stepDist = fastHypot(dx, dy);

  while (stepDist < minChordPx && refIdx > 0) {
    refIdx--;
    dx = currX - _kinTrailX[refIdx];
    dy = currY - _kinTrailY[refIdx];
    stepDist = fastHypot(dx, dy);
  }
  if (stepDist < effMinStepPx) {
    resetFilterState();
    return null;
  }

  const t1 = _kinTrailTs[n - 1];
  const t0 = _kinTrailTs[refIdx];
  const hasTs1 = Number.isFinite(t1) && Number.isFinite(t0) && t1 > t0;
  const dt1 = hasTs1 ? Math.min(56, Math.max(2, t1 - t0)) : 16.67;

  let dirScale = 1.0;
  let accelScale = 1.0;
  let vx = dx / dt1;
  let vy = dy / dt1;
  const speed1 = stepDist / dt1;

  if (refIdx >= 1) {
    let prevIdx = refIdx - 1;
    let pdx = _kinTrailX[refIdx] - _kinTrailX[prevIdx];
    let pdy = _kinTrailY[refIdx] - _kinTrailY[prevIdx];
    let prevDist = fastHypot(pdx, pdy);
    while (prevDist < prevChordPx && prevIdx > 0) {
      prevIdx--;
      pdx = _kinTrailX[refIdx] - _kinTrailX[prevIdx];
      pdy = _kinTrailY[refIdx] - _kinTrailY[prevIdx];
      prevDist = fastHypot(pdx, pdy);
    }

    if (prevDist >= 0.75 * invScale) {
      const dot = (dx * pdx + dy * pdy) / (stepDist * prevDist);
      if (dot < (useHoverSeed ? 0.25 : 0.05)) {
        resetFilterState();
        return null;
      }
      if (dot < 0.92) {
        const turnNorm = Math.max(0, Math.min(1, (dot - 0.05) / 0.87));
        dirScale = Math.pow(turnNorm, 1.85);
      }

      if (!useHoverSeed && prevIdx >= 1) {
        let p2Idx = prevIdx - 1;
        let p2dx = _kinTrailX[prevIdx] - _kinTrailX[p2Idx];
        let p2dy = _kinTrailY[prevIdx] - _kinTrailY[p2Idx];
        let prev2Dist = fastHypot(p2dx, p2dy);
        while (prev2Dist < prevChordPx && p2Idx > 0) {
          p2Idx--;
          p2dx = _kinTrailX[prevIdx] - _kinTrailX[p2Idx];
          p2dy = _kinTrailY[prevIdx] - _kinTrailY[p2Idx];
          prev2Dist = fastHypot(p2dx, p2dy);
        }
        if (prev2Dist >= 0.75 * invScale) {
          const dot3 = (dx * p2dx + dy * p2dy) / (stepDist * prev2Dist);
          if (dot3 < 0.80) {
            const turn3 = Math.pow(Math.max(0, (dot3 + 0.10) / 0.90), 1.55);
            if (turn3 < dirScale) dirScale = turn3;
          }
        }
      }

      const tp = _kinTrailTs[prevIdx];
      const hasTs0 = hasTs1 && Number.isFinite(t0) && Number.isFinite(tp) && t0 > tp;
      const dt0 = hasTs0 ? Math.min(56, Math.max(2, t0 - tp)) : dt1;
      const speed0 = prevDist / dt0;

      if (hasTs0 && speed0 > 1e-4 && speed1 < speed0 * 0.92) {
        accelScale = Math.max(0.20, Math.min(1.0, (speed1 / speed0) * 0.95));
      }
    }
  }

  const effHorizon = useHoverSeed ? (horizonMs * 0.75) : horizonMs;
  const baseMaxAdv = useHoverSeed ? Math.min(effMaxAdvCap, 16 * invScale) : effMaxAdvCap;
  const effMaxAdvance = baseMaxAdv * (0.15 + 0.85 * dirScale) * accelScale;

  // Stima velocità e accelerazione smorzata con filtro di Kalman 2D leggero (zero-GC)
  const kalmanHorizon = hasTs1
    ? effHorizon
    : Math.min(22.5, Math.max(6.7, effHorizon));
  _kalmanOpts.invScale = invScale;
  _kalmanOpts.accGain = (!useHoverSeed && dirScale >= 0.85 && accelScale >= 0.99) ? 0.55 : 0.0;
  _kalmanOpts.defaultDtMs = 16.67;
  predictKalman2DFromTrail(_kinTrailX, _kinTrailY, _kinTrailTs, n, kalmanHorizon, _kalmanOpts, _kalmanOut);

  let advX;
  let advY;
  if (_kalmanOut.valid) {
    vx = _kalmanOut.vx;
    vy = _kalmanOut.vy;
    advX = _kalmanOut.advX * dirScale * accelScale;
    advY = _kalmanOut.advY * dirScale * accelScale;
  } else if (hasTs1) {
    advX = vx * effHorizon * dirScale * accelScale;
    advY = vy * effHorizon * dirScale * accelScale;
  } else {
    const projScale = Math.min(1.35, Math.max(0.40, effHorizon / 16.67));
    advX = dx * projScale * dirScale * accelScale;
    advY = dy * projScale * dirScale * accelScale;
  }

  let advLen = fastHypot(advX, advY);
  if (advLen < 0.75 * invScale) {
    resetFilterState();
    return null;
  }
  if (advLen > effMaxAdvance) {
    const s = effMaxAdvance / advLen;
    advX *= s;
    advY *= s;
    advLen = effMaxAdvance;
  }

  if (!useHoverSeed && stroke && typeof stroke === 'object') {
    let st = filterState;
    if (!st) {
      st = { hasDir: false, dirX: 0, dirY: 0, advLen: 0 };
      _strokePredFilterState.set(stroke, st);
    }
    let ux = advX / advLen;
    let uy = advY / advLen;
    if (st.hasDir) {
      const dotPrev = ux * st.dirX + uy * st.dirY;
      if (dotPrev < 0.15) {
        st.dirX = ux;
        st.dirY = uy;
        advLen *= 0.35;
      } else {
        const dirBlend = 0.36 + 0.30 * dirScale;
        const bx = st.dirX + (ux - st.dirX) * dirBlend;
        const by = st.dirY + (uy - st.dirY) * dirBlend;
        const bLen = fastHypot(bx, by);
        if (bLen > 1e-4) {
          ux = bx / bLen;
          uy = by / bLen;
          st.dirX = ux;
          st.dirY = uy;
        }
      }
      const lenBlend = advLen < st.advLen ? 0.65 : 0.42;
      advLen = st.advLen + (advLen - st.advLen) * lenBlend;
    } else {
      st.hasDir = true;
      st.dirX = ux;
      st.dirY = uy;
    }
    st.advLen = advLen;
    if (advLen < 0.75 * invScale) return null;
    advX = ux * advLen;
    advY = uy * advLen;
  }

  return { currX, currY, advX, advY, advLen, vx, vy, dirScale, accelScale, effMaxAdvance };
}

function _appendKinematicScratch(
  ptsCount,
  strokePoints,
  bridgePoints,
  horizonMs,
  maxAdvancePx = PREDICTION_MAX_ADVANCE_PX,
  minStepPx = 1.0,
  hoverTrail = null,
  scale = 1.0,
  bridgeCoordSpace = 'page',
  bridgeScaleX = 1.0,
  bridgeScaleY = 1.0,
  rawRing = null,
  stroke = null
) {
  const invScale = 1 / Math.max(0.5, Number.isFinite(scale) ? scale : 1.0);
  const { n, useHoverSeed } = _populateKinematicTrail({
    strokePoints,
    bridgePoints,
    hoverTrail,
    rawRing,
    bridgeCoordSpace,
    bridgeScaleX,
    bridgeScaleY,
    invScale
  });
  const adv = _computeKinematicAdvance(n, useHoverSeed, horizonMs, maxAdvancePx, minStepPx, invScale, stroke);
  if (!adv) return ptsCount;

  // Nei cambi di direzione o per avanzamenti brevi emette 1 solo punto mirato
  // per azzerare l'effetto coda/sfarfallio; 2 punti solo sui tratti lunghi e dritti.
  const useTwoSegments = adv.advLen > 10 * invScale && adv.dirScale >= 0.72;
  if (useTwoSegments) {
    _ensurePredCapacity(ptsCount + 2);
    _predPtsX[ptsCount] = adv.currX + adv.advX * 0.5;
    _predPtsY[ptsCount] = adv.currY + adv.advY * 0.5;
    _predPtsX[ptsCount + 1] = adv.currX + adv.advX;
    _predPtsY[ptsCount + 1] = adv.currY + adv.advY;
    return ptsCount + 2;
  }

  _ensurePredCapacity(ptsCount + 1);
  _predPtsX[ptsCount] = adv.currX + adv.advX;
  _predPtsY[ptsCount] = adv.currY + adv.advY;
  return ptsCount + 1;
}

function _appendNativePredictedContinuation(
  ptsCount,
  startAnchorX,
  startAnchorY,
  remainingMs,
  strokePoints,
  bridgePoints,
  rawRing,
  scale = 1.0,
  bridgeCoordSpace = 'page',
  bridgeScaleX = 1.0,
  bridgeScaleY = 1.0,
  stroke = null
) {
  if (!(remainingMs >= 3.0) || ptsCount < 2) return ptsCount;
  const invScale = 1 / Math.max(0.5, Number.isFinite(scale) ? scale : 1.0);
  const { n, useHoverSeed } = _populateKinematicTrail({
    strokePoints,
    bridgePoints,
    hoverTrail: null,
    rawRing,
    bridgeCoordSpace,
    bridgeScaleX,
    bridgeScaleY,
    invScale
  });
  if (useHoverSeed || n < 2) return ptsCount;

  const kin = _computeKinematicAdvance(n, false, remainingMs, PREDICTION_MAX_ADVANCE_PX, 1.0, invScale, stroke);
  if (!kin || kin.dirScale < 0.75) return ptsCount;

  const tailX = _predPtsX[ptsCount - 1];
  const tailY = _predPtsY[ptsCount - 1];
  const prevX = _predPtsX[ptsCount - 2];
  const prevY = _predPtsY[ptsCount - 2];
  const tdx = tailX - prevX;
  const tdy = tailY - prevY;
  const tDist = fastHypot(tdx, tdy);
  const nativeDist = fastHypot(tailX - startAnchorX, tailY - startAnchorY);
  const remainingBudget = Math.max(0, kin.effMaxAdvance - nativeDist);
  if (remainingBudget < 1.5 * invScale) return ptsCount;

  let dirX = kin.advX;
  let dirY = kin.advY;
  const kinLen = fastHypot(dirX, dirY);
  if (kinLen <= 1e-4) return ptsCount;

  if (tDist >= 0.4 * invScale) {
    const dot = (tdx * dirX + tdy * dirY) / (tDist * kinLen);
    if (dot < 0.45) return ptsCount;
    const uxT = tdx / tDist;
    const uyT = tdy / tDist;
    const uxK = dirX / kinLen;
    const uyK = dirY / kinLen;
    const bx = uxT * 0.6 + uxK * 0.4;
    const by = uyT * 0.6 + uyK * 0.4;
    const bLen = fastHypot(bx, by);
    if (bLen > 1e-4) {
      dirX = (bx / bLen) * kinLen;
      dirY = (by / bLen) * kinLen;
    }
  }

  const extLen = fastHypot(dirX, dirY);
  if (extLen > remainingBudget) {
    const s = remainingBudget / extLen;
    dirX *= s;
    dirY *= s;
  }
  if (fastHypot(dirX, dirY) < 1.2 * invScale) return ptsCount;

  _ensurePredCapacity(ptsCount + 1);
  _predPtsX[ptsCount] = tailX + dirX;
  _predPtsY[ptsCount] = tailY + dirY;
  return ptsCount + 1;
}

export function shouldSkipSubpixelPredictionRedraw(pageData, stroke, bridgePoints, hasNativePredicted, vpScale = 1, bridgeCoordSpace = 'page') {
  if (hasNativePredicted || !pageData || !stroke) return false;
  if (pageData._lastPredStroke !== stroke || !pageData._lastPredBBox) return false;
  if (!Number.isFinite(pageData._lastPredTipX) || !Number.isFinite(pageData._lastPredTipY)) return false;
  if (!Array.isArray(bridgePoints) || bridgePoints.length === 0) return false;
  const tip = bridgePoints[bridgePoints.length - 1];
  if (!tip || !Number.isFinite(tip.x) || !Number.isFinite(tip.y)) return false;
  const dx = tip.x - pageData._lastPredTipX;
  const dy = tip.y - pageData._lastPredTipY;
  if (bridgeCoordSpace === 'screen') {
    return (dx * dx + dy * dy) < PREDICTION_SUBPIXEL_SKIP_SQ;
  }
  const scale = Number.isFinite(vpScale) && vpScale > 0 ? vpScale : 1;
  return (dx * dx + dy * dy) * (scale * scale) < PREDICTION_SUBPIXEL_SKIP_SQ;
}

function _getPredictionDpr(profile = null, caps = null) {
  const prof = profile || getDeviceProfile(state.platform?.family);
  const cap = caps || getPenCapabilities();
  const deviceDpr = state.platform?.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
  return getAdaptivePredictionDpr(prof, {
    deviceDpr,
    refreshTier: cap.refreshTier
  });
}

export function resolvePredictionDpr(opts = null) {
  return _getPredictionDpr(opts?.profile, opts?.caps);
}

let _sharedPredCanvas = null;
let _sharedPredCtx = null;
let _sharedPredDpr = 0;
let _sharedPredOwnerPage = null;

function _attachPredictionContextLossHandlers(canvas) {
  if (!canvas || canvas._predCtxLossAttached || typeof canvas.addEventListener !== 'function') return;
  canvas._predCtxLossAttached = true;
  canvas.addEventListener('contextlost', (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (_sharedPredCanvas === canvas) {
      _sharedPredCtx = null;
      _sharedPredDpr = 0;
    }
    if (_sharedPredOwnerPage && _sharedPredOwnerPage._predCanvas === canvas) {
      _sharedPredOwnerPage._predCtx = null;
      _sharedPredOwnerPage._predDpr = 0;
      _sharedPredOwnerPage._lastPredBBox = null;
    }
  }, { passive: false });
  canvas.addEventListener('contextrestored', () => {
    const nextCtx = acquirePredictionContext(canvas);
    if (_sharedPredCanvas === canvas) {
      _sharedPredCtx = nextCtx;
    }
    if (_sharedPredOwnerPage && _sharedPredOwnerPage._predCanvas === canvas) {
      _sharedPredOwnerPage._predCtx = nextCtx;
    }
  });
}

function _quantizeCompactPredSize(needed, maxDim) {
  const stepped = Math.ceil(Math.max(COMPACT_PRED_MIN_CSS_PX, needed) / COMPACT_PRED_STEP_CSS_PX) * COMPACT_PRED_STEP_CSS_PX;
  return Math.min(maxDim, stepped);
}

function _applyCompactCanvasStyle(canvas, ox, oy, cssW, cssH) {
  if (!canvas || !canvas.style) return;
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  canvas.style.transform = `translate3d(${ox}px, ${oy}px, 0)`;
}

function _ensureCompactPredBacking(pageData, reqCssW, reqCssH, dpr, { allowShrink = false } = {}) {
  const canvas = pageData._predCanvas;
  if (!canvas) return null;
  const targetCssW = _quantizeCompactPredSize(reqCssW, PAGE_WIDTH);
  const targetCssH = _quantizeCompactPredSize(reqCssH, PAGE_HEIGHT);
  const curCssW = pageData._predCssW || 0;
  const curCssH = pageData._predCssH || 0;
  const grow = targetCssW > curCssW || targetCssH > curCssH;
  const shrink = allowShrink && (targetCssW * 2 < curCssW || targetCssH * 2 < curCssH);
  const dprChanged = pageData._predDpr !== dpr;

  if (grow || shrink || dprChanged || !pageData._predCtx || canvas.width === 0 || canvas.height === 0) {
    const nextCssW = grow || shrink ? targetCssW : Math.max(COMPACT_PRED_MIN_CSS_PX, curCssW || targetCssW);
    const nextCssH = grow || shrink ? targetCssH : Math.max(COMPACT_PRED_MIN_CSS_PX, curCssH || targetCssH);
    const reqPxW = Math.max(1, Math.floor(nextCssW * dpr));
    const reqPxH = Math.max(1, Math.floor(nextCssH * dpr));
    if (canvas.width !== reqPxW || canvas.height !== reqPxH) {
      canvas.width = reqPxW;
      canvas.height = reqPxH;
      if (_sharedPredCanvas === canvas) {
        _sharedPredCtx = acquirePredictionContext(canvas);
        _sharedPredDpr = dpr;
      }
      pageData._predCtx = _sharedPredCanvas === canvas ? _sharedPredCtx : acquirePredictionContext(canvas);
    } else if (!pageData._predCtx) {
      pageData._predCtx = acquirePredictionContext(canvas);
    }
    pageData._predCssW = nextCssW;
    pageData._predCssH = nextCssH;
    pageData._predDpr = dpr;
    pageData._lastPredBBox = null;
  }
  return pageData._predCtx;
}

export function releasePredictionCanvasForPage(pageData) {
  if (!pageData) return;
  const c = pageData._predCanvas;
  if (c) {
    if (pageData._predCtx && c.width > 0 && c.height > 0) {
      try {
        pageData._predCtx.save();
        pageData._predCtx.setTransform(1, 0, 0, 1, 0, 0);
        pageData._predCtx.clearRect(0, 0, c.width, c.height);
        pageData._predCtx.restore();
      } catch {}
    }
    if (c.parentNode && typeof c.parentNode.removeChild === 'function') {
      try { c.parentNode.removeChild(c); } catch {}
    }
  }
  if (_sharedPredOwnerPage === pageData) {
    _sharedPredOwnerPage = null;
  }
  pageData._predCanvas = null;
  pageData._predCtx = null;
  pageData._predDpr = 0;
  pageData._predCompact = false;
  pageData._predOriginX = 0;
  pageData._predOriginY = 0;
  pageData._predCssW = 0;
  pageData._predCssH = 0;
  pageData._lastPredBBox = null;
  pageData._lastPredTipX = NaN;
  pageData._lastPredTipY = NaN;
  pageData._lastPredStroke = null;
}

/**
 * Rilascia fisicamente il backing store GPU del canvas condiviso `.prediction-canvas`
 * (chiamato al reset pool / chiusura quaderno).
 */
export function disposeSharedPredictionCanvas() {
  if (_sharedPredOwnerPage) {
    releasePredictionCanvasForPage(_sharedPredOwnerPage);
  }
  if (_sharedPredCanvas) {
    if (_sharedPredCanvas.parentNode && typeof _sharedPredCanvas.parentNode.removeChild === 'function') {
      try { _sharedPredCanvas.parentNode.removeChild(_sharedPredCanvas); } catch {}
    }
    try {
      _sharedPredCanvas.width = 0;
      _sharedPredCanvas.height = 0;
    } catch {}
  }
  _sharedPredCtx = null;
  _sharedPredDpr = 0;
  _sharedPredOwnerPage = null;
  _trimPredBuffersIfOversized();
}

export function ensurePredictionCanvas(pageData, opts = null) {
  if (!pageData || !pageData.wrapper) return null;
  const dpr = _getPredictionDpr(opts?.profile, opts?.caps);

  if (pageData._predCanvas && pageData._predCanvas !== _sharedPredCanvas) {
    if ('parentNode' in pageData._predCanvas &&
        pageData._predCanvas.parentNode !== pageData.wrapper &&
        typeof pageData.wrapper.appendChild === 'function') {
      pageData.wrapper.appendChild(pageData._predCanvas);
    }
    if (pageData._predCompact) {
      return _ensureCompactPredBacking(pageData, pageData._predCssW || COMPACT_PRED_MIN_CSS_PX, pageData._predCssH || COMPACT_PRED_MIN_CSS_PX, dpr);
    }
    const reqW = Math.floor(PAGE_WIDTH * dpr);
    const reqH = Math.floor(PAGE_HEIGHT * dpr);
    if (pageData._predDpr !== dpr || pageData._predCanvas.width !== reqW || pageData._predCanvas.height !== reqH) {
      pageData._predCanvas.width = reqW;
      pageData._predCanvas.height = reqH;
      pageData._predCtx = acquirePredictionContext(pageData._predCanvas);
      pageData._predDpr = dpr;
      pageData._lastPredBBox = null;
      pageData._lastPredTipX = NaN;
      pageData._lastPredTipY = NaN;
      pageData._lastPredStroke = null;
    } else if (!pageData._predCtx) {
      pageData._predCtx = acquirePredictionContext(pageData._predCanvas);
    }
    return pageData._predCtx;
  }

  if (!_sharedPredCanvas) {
    _sharedPredCanvas = document.createElement('canvas');
    _sharedPredCanvas.className = 'prediction-canvas';
    _attachPredictionContextLossHandlers(_sharedPredCanvas);
  }

  if (_sharedPredOwnerPage && _sharedPredOwnerPage !== pageData) {
    releasePredictionCanvasForPage(_sharedPredOwnerPage);
  }

  if (_sharedPredCanvas.parentNode !== pageData.wrapper &&
      typeof pageData.wrapper.appendChild === 'function') {
    pageData.wrapper.appendChild(_sharedPredCanvas);
  }

  _sharedPredOwnerPage = pageData;
  pageData._predCanvas = _sharedPredCanvas;
  pageData._predCompact = true;
  if (!Number.isFinite(pageData._predOriginX)) pageData._predOriginX = 0;
  if (!Number.isFinite(pageData._predOriginY)) pageData._predOriginY = 0;
  const initW = Math.max(COMPACT_PRED_MIN_CSS_PX, pageData._predCssW || COMPACT_PRED_MIN_CSS_PX);
  const initH = Math.max(COMPACT_PRED_MIN_CSS_PX, pageData._predCssH || COMPACT_PRED_MIN_CSS_PX);
  const ctx = _ensureCompactPredBacking(pageData, initW, initH, dpr);
  _applyCompactCanvasStyle(_sharedPredCanvas, pageData._predOriginX, pageData._predOriginY, pageData._predCssW, pageData._predCssH);
  return ctx;
}

export function prewarmPredictionCanvas(pageData, opts = null) {
  if (!pageData || !pageData.wrapper || state.isDrawing) return false;
  const wasReady = Boolean(pageData._predCanvas && pageData._predCtx && pageData._predCanvas.width > 0 && pageData._predCanvas.height > 0);
  const ctx = ensurePredictionCanvas(pageData, opts);
  if (!ctx) return false;
  if (!wasReady) {
    try {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, 1, 1);
      ctx.restore();
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Pulisce le predizioni precedenti.
 *
 * Se pageData._lastPredBBox è null, significa che non c'è nulla da
 * pulire (O(1)). Sui canvas compatti mobili, azzera le coordinate in spazio
 * locale rispetto a `_predOriginX`/`_predOriginY` e comprime il buffer
 * quando `forceFull` viene chiamato a fine tratto.
 */
export function clearPredictions(pageData, forceFull = false) {
  if (!pageData || !pageData._predCtx) return;
  const ctx = pageData._predCtx;
  if (forceFull) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pageData._predCanvas.width, pageData._predCanvas.height);
    ctx.restore();
    if (pageData._predCompact && (pageData._predCssW > COMPACT_PRED_MIN_CSS_PX || pageData._predCssH > COMPACT_PRED_MIN_CSS_PX)) {
      const dpr = pageData._predDpr || _getPredictionDpr();
      _ensureCompactPredBacking(pageData, COMPACT_PRED_MIN_CSS_PX, COMPACT_PRED_MIN_CSS_PX, dpr, { allowShrink: true });
      _applyCompactCanvasStyle(pageData._predCanvas, 0, 0, pageData._predCssW, pageData._predCssH);
      pageData._predOriginX = 0;
      pageData._predOriginY = 0;
    }
    pageData._lastPredBBox = null;
    pageData._lastPredTipX = NaN;
    pageData._lastPredTipY = NaN;
    pageData._lastPredStroke = null;
    pageData._lastPredEventTs = 0;
    return;
  }
  if (!pageData._lastPredBBox) return;
  const dpr = pageData._predDpr || _getPredictionDpr();
  const originX = pageData._predCompact ? (pageData._predOriginX || 0) : 0;
  const originY = pageData._predCompact ? (pageData._predOriginY || 0) : 0;
  const pad = 12;
  const b = pageData._lastPredBBox;
  const x = Math.max(0, Math.floor((b.x - originX - pad) * dpr));
  const y = Math.max(0, Math.floor((b.y - originY - pad) * dpr));
  const r = Math.min(pageData._predCanvas.width, Math.ceil((b.x + b.w - originX + pad) * dpr));
  const bt = Math.min(pageData._predCanvas.height, Math.ceil((b.y + b.h - originY + pad) * dpr));
  if (r > x && bt > y) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(x, y, r - x, bt - y);
    ctx.restore();
  }
  pageData._lastPredBBox = null;
  pageData._lastPredTipX = NaN;
  pageData._lastPredTipY = NaN;
  pageData._lastPredStroke = null;
  pageData._lastPredEventTs = 0;
}

/**
 * Disegna le predizioni.
 *
 * @param {Object} pageData
 * @param {PointerEvent[]} events        — eventi predetti da getPredictedEvents()
 * @param {DOMRect} [rect]               — rect del canvas, passato da getCanvasRect()
 *                                         per riusare la cache di tool-shared.js.
 *                                         Se omesso, fallback a getBoundingClientRect
 *                                         (retrocompat, ma 1-3ms su canvas con scale).
 * @param {Array<{x:number,y:number}>} [bridgePoints] — punti reali in attesa di rAF
 * @param {Object} [opts]                — contesto pre-risolto (`profile`, `caps`, `pressureCtx`, `scale`)
 */
export function drawPredictions(pageData, events, rect, bridgePoints = null, opts = null) {
  const timing = activeInkTiming();
  if (!timing) return drawPredictionOverlay(pageData, events, rect, bridgePoints, opts);
  const start = performance.now();
  const result = drawPredictionOverlay(pageData, events, rect, bridgePoints, opts);
  timing.predictions.write(performance.now() - start);
  return result;
}

function drawPredictionOverlay(pageData, events, rect, bridgePoints, opts) {
  const stroke = state.currentStroke;
  if (!pageData || !stroke || stroke.points.length === 0) return;

  const bridgeCoordSpace = opts?.bridgeCoordSpace === 'screen' ? 'screen' : 'page';
  const hasNativePredicted = Array.isArray(events) && events.length > 0;
  if (shouldSkipSubpixelPredictionRedraw(pageData, stroke, bridgePoints, hasNativePredicted, opts?.scale, bridgeCoordSpace)) {
    return;
  }
  const evTimeStamp = Number.isFinite(opts?.eventTimeStamp) && opts.eventTimeStamp > 0 ? opts.eventTimeStamp : 0;
  if (evTimeStamp > 0 &&
      pageData._lastPredStroke === stroke &&
      pageData._lastPredEventTs === evTimeStamp &&
      pageData._lastPredBBox) {
    return;
  }

  const profile = opts?.profile || getDeviceProfile(state.platform?.family);
  const caps = opts?.caps || getPenCapabilities();
  const ctx = ensurePredictionCanvas(pageData, { profile, caps });
  if (!ctx) return;
  const dpr = pageData._predDpr || _getPredictionDpr(profile, caps);

  const r = rect || (pageData.wrapper || pageData.canvas)?.getBoundingClientRect?.();
  const hasRectScale = Boolean(r && r.width > 0 && r.height > 0);
  const rectScaleX = hasRectScale ? (PAGE_WIDTH / r.width) : 1;
  const rectScaleY = hasRectScale ? (PAGE_HEIGHT / r.height) : 1;
  const isScreenBridge = bridgeCoordSpace === 'screen';
  const invScale = 1 / Math.max(0.5, Number.isFinite(opts?.scale) ? opts.scale : 1.0);
  const rawRing = opts?.rawRing || stroke._rawPredRing || null;

  const last = stroke.points[stroke.points.length - 1];
  const drawnIdx = (Number.isFinite(stroke._drawnIdx) && stroke._drawnIdx > 0) ? (stroke._drawnIdx | 0) : stroke.points.length;
  const anchorIdx = drawnIdx < stroke.points.length ? Math.max(0, drawnIdx - 1) : (stroke.points.length - 1);
  const uncommittedCount = (stroke.points.length - 1) - anchorIdx;
  const anchorPt = uncommittedCount > 0 && stroke._liveCurveTip?.end === drawnIdx
    ? stroke._liveCurveTip : stroke.points[anchorIdx];
  const bridgeLen = Array.isArray(bridgePoints) ? bridgePoints.length : 0;
  const predLen = hasNativePredicted ? events.length : 0;
  _ensurePredCapacity(2 + uncommittedCount + bridgeLen + predLen + 3);

  _predPtsX[0] = anchorPt.x;
  _predPtsY[0] = anchorPt.y;
  let ptsCount = 1;
  let minX = anchorPt.x;
  let maxX = anchorPt.x;
  let minY = anchorPt.y;
  let maxY = anchorPt.y;
  for (let i = anchorIdx + 1; i < stroke.points.length; i++) {
    const up = stroke.points[i];
    if (!up || !Number.isFinite(up.x) || !Number.isFinite(up.y)) continue;
    _predPtsX[ptsCount] = up.x;
    _predPtsY[ptsCount] = up.y;
    ptsCount++;
    if (up.x < minX) minX = up.x;
    if (up.x > maxX) maxX = up.x;
    if (up.y < minY) minY = up.y;
    if (up.y > maxY) maxY = up.y;
  }
  let lastRealTs = Number.isFinite(last.timeStamp) && last.timeStamp > 0 ? last.timeStamp : 0;

  if (bridgeLen > 0) {
    for (let i = 0; i < bridgeLen; i++) {
      const bp = bridgePoints[i];
      if (!bp || !Number.isFinite(bp.x) || !Number.isFinite(bp.y)) continue;
      const bx = isScreenBridge ? (bp.x * rectScaleX) : bp.x;
      const by = isScreenBridge ? (bp.y * rectScaleY) : bp.y;
      _predPtsX[ptsCount] = bx;
      _predPtsY[ptsCount] = by;
      ptsCount++;
      if (bx < minX) minX = bx;
      if (bx > maxX) maxX = bx;
      if (by < minY) minY = by;
      if (by > maxY) maxY = by;
      if (Number.isFinite(bp.timeStamp) && bp.timeStamp > 0) {
        lastRealTs = bp.timeStamp;
      }
    }
  } else if (rawRing && rawRing.count > 0) {
    const rawIdx = (rawRing.head - 1 + rawRing.cap) % rawRing.cap;
    const rawTipX = rawRing.xs[rawIdx];
    const rawTipY = rawRing.ys[rawIdx];
    const rawTipTs = rawRing.ts[rawIdx];
    if (rawTipTs > 0) lastRealTs = rawTipTs;
    if (Number.isFinite(rawTipX) && Number.isFinite(rawTipY)) {
      const lagDist = fastHypot(rawTipX - last.x, rawTipY - last.y);
      if (lagDist >= PREDICTION_SUBPIXEL_SKIP_PX * invScale && lagDist <= 80 * invScale) {
        _predPtsX[ptsCount] = rawTipX;
        _predPtsY[ptsCount] = rawTipY;
        ptsCount++;
        if (rawTipX < minX) minX = rawTipX;
        if (rawTipX > maxX) maxX = rawTipX;
        if (rawTipY < minY) minY = rawTipY;
        if (rawTipY > maxY) maxY = rawTipY;
      }
    }
  }

  if (rawRing && rawRing.count > 0) {
    const rawIdx = (rawRing.head - 1 + rawRing.cap) % rawRing.cap;
    const rawTipTs = rawRing.ts[rawIdx];
    if (rawTipTs > lastRealTs) lastRealTs = rawTipTs;
  }

  const anchorTipX = _predPtsX[ptsCount - 1];
  const anchorTipY = _predPtsY[ptsCount - 1];

  const stabLevel = stroke.stabilization != null ? stroke.stabilization : (state.stabilization ?? 0.30);
  const hoverTrail = opts?.hoverTrail || null;
  const vsyncNowTs = Number.isFinite(opts?.nowTs)
    ? opts.nowTs
    : (evTimeStamp > 0 && typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : null);
  const horizonMs = computeDynamicPredictionHorizonMs({
    frameMedianDtMs: caps.frameMedianDtMs,
    defaultDtMs: profile.stabilizer.defaultDtMs,
    stabilization: stabLevel,
    eventTimeStamp: lastRealTs > 0 ? lastRealTs : evTimeStamp,
    nowTs: vsyncNowTs
  });

  let predAdded = 0;
  let lastPredTs = 0;
  let nativeTruncatedByTurn = false;
  if (predLen > 0 && hasRectScale) {
    const trailInfo = _populateKinematicTrail({
      strokePoints: stroke.points,
      bridgePoints,
      hoverTrail: null,
      rawRing,
      bridgeCoordSpace,
      bridgeScaleX: rectScaleX,
      bridgeScaleY: rectScaleY,
      invScale
    });
    const inTangent = _resolveTailChordTangent(trailInfo.n, invScale);
    let prevUx = inTangent ? inTangent.ux : 0;
    let prevUy = inTangent ? inTangent.uy : 0;
    let hasPrevDir = Boolean(inTangent);
    const maxNativeAdv = PREDICTION_MAX_ADVANCE_PX * invScale;
    const minSegPx = 0.45 * invScale;

    for (let i = 0; i < predLen && predAdded < PREDICTION_MAX_NATIVE_POINTS; i++) {
      const ev = events[i];
      if (!ev || !Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) continue;
      let x = (ev.clientX - r.left) * rectScaleX;
      let y = (ev.clientY - r.top) * rectScaleY;
      const segDx = x - _predPtsX[ptsCount - 1];
      const segDy = y - _predPtsY[ptsCount - 1];
      const segDist = fastHypot(segDx, segDy);
      if (segDist < minSegPx) continue;

      const ux = segDx / segDist;
      const uy = segDy / segDist;
      if (hasPrevDir) {
        const dot = ux * prevUx + uy * prevUy;
        if (dot < 0.25) {
          nativeTruncatedByTurn = true;
          break;
        }
      }

      const advDx = x - anchorTipX;
      const advDy = y - anchorTipY;
      const advDist = fastHypot(advDx, advDy);
      let hitBudgetCap = false;
      if (advDist > maxNativeAdv && advDist > 1e-4) {
        const s = maxNativeAdv / advDist;
        x = anchorTipX + advDx * s;
        y = anchorTipY + advDy * s;
        hitBudgetCap = true;
      }

      _predPtsX[ptsCount] = x;
      _predPtsY[ptsCount] = y;
      ptsCount++;
      predAdded++;
      prevUx = ux;
      prevUy = uy;
      hasPrevDir = true;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (Number.isFinite(ev.timeStamp) && ev.timeStamp > lastPredTs) {
        lastPredTs = ev.timeStamp;
      }
      if (hitBudgetCap) break;
    }
  }

  if (predAdded === 0 && !nativeTruncatedByTurn) {
    const prevCount = ptsCount;
    ptsCount = _appendKinematicScratch(
      ptsCount,
      stroke.points,
      bridgePoints,
      horizonMs,
      PREDICTION_MAX_ADVANCE_PX,
      1.0,
      hoverTrail,
      opts?.scale || 1.0,
      bridgeCoordSpace,
      rectScaleX,
      rectScaleY,
      rawRing,
      stroke
    );
    for (let i = prevCount; i < ptsCount; i++) {
      const kx = _predPtsX[i];
      const ky = _predPtsY[i];
      if (kx < minX) minX = kx;
      if (kx > maxX) maxX = kx;
      if (ky < minY) minY = ky;
      if (ky > maxY) maxY = ky;
    }
  } else if (predAdded > 0 && !nativeTruncatedByTurn && lastPredTs > 0 && lastRealTs > 0) {
    const coveredMs = lastPredTs > lastRealTs
      ? (lastPredTs - lastRealTs)
      : (predAdded === 1 ? Math.min(horizonMs * 0.5, 4) : horizonMs);
    const remainingMs = horizonMs - coveredMs;
    if (remainingMs >= 3.0) {
      const prevCount = ptsCount;
      ptsCount = _appendNativePredictedContinuation(
        ptsCount,
        anchorTipX,
        anchorTipY,
        remainingMs,
        stroke.points,
        bridgePoints,
        rawRing,
        opts?.scale || 1.0,
        bridgeCoordSpace,
        rectScaleX,
        rectScaleY,
        stroke
      );
      for (let i = prevCount; i < ptsCount; i++) {
        const kx = _predPtsX[i];
        const ky = _predPtsY[i];
        if (kx < minX) minX = kx;
        if (kx > maxX) maxX = kx;
        if (ky < minY) minY = ky;
        if (ky > maxY) maxY = ky;
      }
    }
  }

  if (ptsCount < 2) {
    if (pageData._lastPredBBox) clearPredictions(pageData);
    return;
  }

  const pressureCtx = opts?.pressureCtx || stroke._pressureNormCtx || null;
  const inkParams = stroke.inkParams || getPressureParams();
  const baseSize = getStrokeBaseSize({
    size: stroke.size != null ? stroke.size : state.strokeWidth,
    widthScale: stroke.widthScale
  });
  const adaptivePressure = state.settings?.adaptivePressure !== false;
  const tool = stroke.tool || state.activeTool;
  const strokeW = computePredictionWidth({
    tool,
    baseSize,
    lastPoint: last,
    predictedEvents: hasNativePredicted ? events : null,
    inkParams,
    platform: state.platform?.family,
    sensitivity: inkParams.sensitivity,
    hasDynamicPressure: caps.hasDynamicPressure,
    observedPressureMin: caps.pressureMin,
    observedPressureMax: caps.pressureMax,
    adaptivePressure,
    pressureCtx
  });
  const inkDark = isPaperDark(state.isDarkMode, state.paperColor);
  const strokeOpacity = stroke.opacity != null ? stroke.opacity : 1.0;

  const bboxPad = Math.max(12, strokeW + 6);
  const bx = minX - bboxPad;
  const by = minY - bboxPad;
  const bw = (maxX - minX) + bboxPad * 2;
  const bh = (maxY - minY) + bboxPad * 2;

  let drawCtx = ctx;
  let originX = 0;
  let originY = 0;
  if (pageData._predCompact) {
    const prevOriginX = pageData._predOriginX || 0;
    const prevOriginY = pageData._predOriginY || 0;
    const prevCssW = pageData._predCssW || COMPACT_PRED_MIN_CSS_PX;
    const prevCssH = pageData._predCssH || COMPACT_PRED_MIN_CSS_PX;
    const fitsExisting = bx >= prevOriginX + 4 &&
      by >= prevOriginY + 4 &&
      (bx + bw) <= prevOriginX + prevCssW - 4 &&
      (by + bh) <= prevOriginY + prevCssH - 4;
    if (fitsExisting) {
      originX = prevOriginX;
      originY = prevOriginY;
      if (pageData._lastPredBBox) {
        drawCtx.save();
        const pad = 12;
        const b = pageData._lastPredBBox;
        const cx = Math.max(0, Math.floor((b.x - originX - pad) * dpr));
        const cy = Math.max(0, Math.floor((b.y - originY - pad) * dpr));
        const cr = Math.min(pageData._predCanvas.width, Math.ceil((b.x + b.w - originX + pad) * dpr));
        const cb = Math.min(pageData._predCanvas.height, Math.ceil((b.y + b.h - originY + pad) * dpr));
        if (cr > cx && cb > cy) {
          drawCtx.setTransform(1, 0, 0, 1, 0, 0);
          drawCtx.clearRect(cx, cy, cr - cx, cb - cy);
        }
      } else {
        drawCtx.save();
      }
    } else {
      const nextCssW = Math.max(prevCssW, _quantizeCompactPredSize(bw + 48, PAGE_WIDTH));
      const nextCssH = Math.max(prevCssH, _quantizeCompactPredSize(bh + 48, PAGE_HEIGHT));
      const ensuredCtx = _ensureCompactPredBacking(pageData, nextCssW, nextCssH, dpr);
      if (!ensuredCtx) return;
      drawCtx = ensuredCtx;
      const cssW = pageData._predCssW;
      const cssH = pageData._predCssH;
      originX = Math.max(0, Math.min(PAGE_WIDTH - cssW, Math.round(bx + bw * 0.5 - cssW * 0.5)));
      originY = Math.max(0, Math.min(PAGE_HEIGHT - cssH, Math.round(by + bh * 0.5 - cssH * 0.5)));
      pageData._predOriginX = originX;
      pageData._predOriginY = originY;
      _applyCompactCanvasStyle(pageData._predCanvas, originX, originY, cssW, cssH);
      drawCtx.save();
      drawCtx.setTransform(1, 0, 0, 1, 0, 0);
      drawCtx.clearRect(0, 0, pageData._predCanvas.width, pageData._predCanvas.height);
    }
    drawCtx.setTransform(dpr, 0, 0, dpr, -originX * dpr, -originY * dpr);
  } else {
    drawCtx.save();
    if (pageData._lastPredBBox) {
      const pad = 12;
      const b = pageData._lastPredBBox;
      const cx = Math.max(0, Math.floor((b.x - pad) * dpr));
      const cy = Math.max(0, Math.floor((b.y - pad) * dpr));
      const cr = Math.min(pageData._predCanvas.width, Math.ceil((b.x + b.w + pad) * dpr));
      const cb = Math.min(pageData._predCanvas.height, Math.ceil((b.y + b.h + pad) * dpr));
      if (cr > cx && cb > cy) {
        drawCtx.setTransform(1, 0, 0, 1, 0, 0);
        drawCtx.clearRect(cx, cy, cr - cx, cb - cy);
      }
    }
    drawCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  drawCtx.lineCap = 'round';
  drawCtx.lineJoin = 'round';
  drawCtx.globalCompositeOperation = 'source-over';
  drawCtx.globalAlpha = PREDICTION_ALPHA * strokeOpacity;
  drawCtx.strokeStyle = getEffectiveColor(stroke.color || state.currentColor, inkDark);

  const tipRatio = tool === 'highlighter' ? 1.0 : (tool === 'pen' ? 0.50 : 0.84);
  const wsFloorScale = Math.min(1, resolveStrokeWidthScale(stroke));
  const minPredW = 0.4 * wsFloorScale;
  const minTipW = 0.35 * wsFloorScale;
  const wBase = Math.max(minPredW, Number.isFinite(strokeW) ? strokeW : 1);

  const useLinearPrediction = (stroke.curveInterpolation === 'linear') ||
    (opts?.enableSplineCurves === false);

  if (useLinearPrediction) {
    drawCtx.lineWidth = wBase;
    drawCtx.beginPath();
    drawCtx.moveTo(_predPtsX[0], _predPtsY[0]);
    for (let i = 1; i < ptsCount; i++) {
      drawCtx.lineTo(_predPtsX[i], _predPtsY[i]);
    }
    drawCtx.stroke();
  } else if (tipRatio >= 0.999 || (wBase * (1 - tipRatio)) < 0.35) {
    drawCtx.lineWidth = wBase;
    drawCtx.beginPath();
    if (ptsCount === 2) {
      const ax = _predPtsX[0], ay = _predPtsY[0];
      const bx = _predPtsX[1], by = _predPtsY[1];
      const mx = (ax + bx) * 0.5;
      const my = (ay + by) * 0.5;
      drawCtx.moveTo(ax, ay);
      drawCtx.quadraticCurveTo((ax + mx) * 0.5, (ay + my) * 0.5, mx, my);
      drawCtx.quadraticCurveTo((mx + bx) * 0.5, (my + by) * 0.5, bx, by);
    } else {
      let curX = _predPtsX[0];
      let curY = _predPtsY[0];
      drawCtx.moveTo(curX, curY);
      for (let i = 1; i < ptsCount - 1; i++) {
        const cpX = _predPtsX[i];
        const cpY = _predPtsY[i];
        const nextMidX = (cpX + _predPtsX[i + 1]) * 0.5;
        const nextMidY = (cpY + _predPtsY[i + 1]) * 0.5;
        drawCtx.quadraticCurveTo(cpX, cpY, nextMidX, nextMidY);
        curX = nextMidX;
        curY = nextMidY;
      }
      const lastX = _predPtsX[ptsCount - 1];
      const lastY = _predPtsY[ptsCount - 1];
      drawCtx.quadraticCurveTo((curX + lastX) * 0.5, (curY + lastY) * 0.5, lastX, lastY);
    }
    drawCtx.stroke();
  } else {
    const segCount = ptsCount === 2 ? 2 : ptsCount - 1;
    if (ptsCount === 2) {
      const ax = _predPtsX[0], ay = _predPtsY[0];
      const bx = _predPtsX[1], by = _predPtsY[1];
      const mx = (ax + bx) * 0.5;
      const my = (ay + by) * 0.5;
      drawCtx.lineWidth = Math.max(minTipW, wBase);
      drawCtx.beginPath();
      drawCtx.moveTo(ax, ay);
      drawCtx.quadraticCurveTo((ax + mx) * 0.5, (ay + my) * 0.5, mx, my);
      drawCtx.stroke();

      drawCtx.lineWidth = Math.max(minTipW, wBase * tipRatio);
      drawCtx.beginPath();
      drawCtx.moveTo(mx, my);
      drawCtx.quadraticCurveTo((mx + bx) * 0.5, (my + by) * 0.5, bx, by);
      drawCtx.stroke();
    } else {
      let curX = _predPtsX[0];
      let curY = _predPtsY[0];
      for (let i = 1; i < ptsCount - 1; i++) {
        const cpX = _predPtsX[i];
        const cpY = _predPtsY[i];
        const nextMidX = (cpX + _predPtsX[i + 1]) * 0.5;
        const nextMidY = (cpY + _predPtsY[i + 1]) * 0.5;
        const t = (i - 1) / (segCount - 1);
        drawCtx.lineWidth = Math.max(minTipW, wBase * (1 - (1 - tipRatio) * t));
        drawCtx.beginPath();
        drawCtx.moveTo(curX, curY);
        drawCtx.quadraticCurveTo(cpX, cpY, nextMidX, nextMidY);
        drawCtx.stroke();
        curX = nextMidX;
        curY = nextMidY;
      }
      const lastX = _predPtsX[ptsCount - 1];
      const lastY = _predPtsY[ptsCount - 1];
      drawCtx.lineWidth = Math.max(minTipW, wBase * tipRatio);
      drawCtx.beginPath();
      drawCtx.moveTo(curX, curY);
      drawCtx.quadraticCurveTo((curX + lastX) * 0.5, (curY + lastY) * 0.5, lastX, lastY);
      drawCtx.stroke();
    }
  }
  drawCtx.restore();
  let bbox = pageData._lastPredBBoxPool;
  if (bbox) {
    bbox.x = bx;
    bbox.y = by;
    bbox.w = bw;
    bbox.h = bh;
  } else {
    bbox = { x: bx, y: by, w: bw, h: bh };
    pageData._lastPredBBoxPool = bbox;
  }
  pageData._lastPredBBox = bbox;
  pageData._lastPredStroke = stroke;
  pageData._lastPredEventTs = evTimeStamp;
  if (!hasNativePredicted && bridgeLen > 0) {
    const tip = bridgePoints[bridgeLen - 1];
    pageData._lastPredTipX = tip && Number.isFinite(tip.x) ? tip.x : NaN;
    pageData._lastPredTipY = tip && Number.isFinite(tip.y) ? tip.y : NaN;
  } else {
    pageData._lastPredTipX = NaN;
    pageData._lastPredTipY = NaN;
  }
}

export function isPredictionSupported(e) {
  return e.pointerType === 'pen' && typeof e.getPredictedEvents === 'function';
}