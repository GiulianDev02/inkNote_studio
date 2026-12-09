/**
 * @module notebook/ink-engine/live-pipeline
 *
 * Step 1 della pipeline di scrittura (`v0.6.0`):
 *   1. Cattura campioni con budget adattivo per piattaforma (`iOS`, `Android`, `Surface/Desktop`),
 *      risoluzione fisica (`dpr * scale`) e fascia prestazionale (`perfTier`).
 *   2. Finestra scorrevole a ritardo di 1 solo punto (`lookahead`) quando attiva la stabilizzazione:
 *      - mantiene la punta immediata visibile sul layer di predizione (`fillBridgePoints`)
 *      - applica al punto in uscita dalla punta il filtro `One Euro 2D FOH` + micro-gaussiano
 *        live a 3 tap con protezione angoli, eliminando lo scatto al `pointerup`
 *      - esegue decimazione collineare online O(1) sui punti ancora non committati, salvando
 *        solo i punti necessari per geometria, pressione e inclinazione.
 *   3. Legge direttamente i punti committati (`committedPoints` / stato leggero di coda)
 *      senza duplicare buffer `TypedArray` paralleli a fine tratto.
 */

import { getAdaptiveSampleBudget } from '../platform/profiles/capabilities.js';
import { createStrokeStabilizer } from '../tools/filters/live-stabilizer.js';
import { createPressureSmoother, createTiltSmoother } from '../tools/ink/pen-style.js';

function _clamp(val, min, max) {
  return val < min ? min : (val > max ? max : val);
}

function _clamp01(val) {
  return _clamp(val, 0, 1);
}

/**
 * Valuta in O(1) se il punto intermedio `b` tra `a` e `c` è geometricamente e
 * dinamicamente ridondante (quasi collineare con variazione trascurabile di pressione
 * e inclinazione), così da poterlo collassare prima del commit definitivo.
 */
export function canCollapseCollinearSample(a, b, c, budget) {
  if (!a || !b || !c || !budget) return false;
  const tol = budget.collinearTolPagePx;
  if (!(tol > 0)) return false;

  const acX = c.x - a.x;
  const acY = c.y - a.y;
  const acSq = acX * acX + acY * acY;
  const maxSpan = budget.maxMergedSpanPx || 12;
  if (acSq > maxSpan * maxSpan) return false;
  if (acSq < 1e-8) {
    const dpZero = Math.abs((b.pressure ?? 0.5) - (a.pressure ?? 0.5));
    return dpZero <= (budget.pressureMergeTol ?? 0.022);
  }

  const abX = b.x - a.x;
  const abY = b.y - a.y;
  const u = (abX * acX + abY * acY) / acSq;
  if (u < -0.04 || u > 1.04) return false;

  const cross = Math.abs(abX * acY - abY * acX);
  const perpSq = (cross * cross) / acSq;
  if (perpSq > tol * tol) return false;

  const uClamped = _clamp01(u);
  const pA = a.pressure ?? 0.5;
  const pB = b.pressure ?? 0.5;
  const pC = c.pressure ?? 0.5;
  const pInterp = pA + (pC - pA) * uClamped;
  if (Math.abs(pB - pInterp) > (budget.pressureMergeTol ?? 0.022)) return false;

  const tiltTol = budget.tiltMergeTolDeg ?? 2.5;
  if (tiltTol < 45) {
    const txInterp = (a.tiltX || 0) + ((c.tiltX || 0) - (a.tiltX || 0)) * uClamped;
    const tyInterp = (a.tiltY || 0) + ((c.tiltY || 0) - (a.tiltY || 0)) * uClamped;
    if (Math.abs((b.tiltX || 0) - txInterp) > tiltTol || Math.abs((b.tiltY || 0) - tyInterp) > tiltTol) {
      return false;
    }
  }

  return true;
}

/**
 * Micro-filtro live a 3 tap con protezione cuspidi sul punto intermedio `mid`
 * prima che venga committato sul layer attivo, riducendo l'ondulazione MPP / zoom-out
 * senza ritardi né scatto finale al `pointerup`.
 */
export function refineMidpointWithMicroGaussian(prev, mid, next, {
  stabilization = 0.30,
  scale = 1.0
} = {}) {
  const stab = _clamp01(stabilization == null ? 0 : stabilization);
  if (stab < 0.005 || !prev || !mid || !next) return false;

  const v1x = mid.x - prev.x;
  const v1y = mid.y - prev.y;
  const v2x = next.x - mid.x;
  const v2y = next.y - mid.y;
  const d1 = Math.hypot(v1x, v1y);
  const d2 = Math.hypot(v2x, v2y);
  if (d1 < 0.05 || d2 < 0.05) return false;

  const safeScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
  const isZoomOut = safeScale < 0.98;

  let weight = isZoomOut
    ? _clamp(0.22 + (1 - safeScale) * 0.30 + stab * 0.14, 0.20, 0.48)
    : _clamp(0.10 + stab * 0.18, 0.10, 0.28);

  // Protezione spigoli/cuspidi: preserva intatti angoli acuti e cambi netti di direzione
  const minLeg = Math.min(d1, d2);
  if (minLeg > 2.2) {
    const cosAng = (v1x * v2x + v1y * v2y) / (d1 * d2);
    if (cosAng < 0.48) {
      const cornerT = _clamp01((cosAng - 0.12) / 0.36);
      const minScale = Math.min(1, (minLeg - 2.2) / 3.0);
      weight *= 1 - (1 - cornerT) * minScale;
    }
  }
  if (weight <= 0.01) return false;

  // Media pesata su lunghezza arco locale (evita trascinamenti asimmetrici)
  const wPrev = d2;
  const wNext = d1;
  const wMid = d1 + d2;
  const invSum = 1 / (wPrev + wMid + wNext);
  const gx = (prev.x * wPrev + mid.x * wMid + next.x * wNext) * invSum;
  const gy = (prev.y * wPrev + mid.y * wMid + next.y * wNext) * invSum;

  let dx = (gx - mid.x) * weight;
  let dy = (gy - mid.y) * weight;
  const maxShift = isZoomOut
    ? Math.min(1.4, 0.40 / Math.max(0.32, safeScale))
    : 0.28;
  const mag = Math.hypot(dx, dy);
  if (mag <= 1e-5) return false;
  if (mag > maxShift) {
    const s = maxShift / mag;
    dx *= s;
    dy *= s;
  }

  mid.x += dx;
  mid.y += dy;
  return true;
}

function _copyPointFields(dst, src) {
  dst.x = src.x;
  dst.y = src.y;
  dst.pressure = src.pressure;
  dst.tiltX = src.tiltX || 0;
  dst.tiltY = src.tiltY || 0;
  dst.speed = src.speed || 0;
  dst.timeStamp = src.timeStamp || 0;
  dst.isSyntheticFallback = Boolean(src.isSyntheticFallback || src._pressureFallback);
}

export function createLiveInkPipeline({
  initialPoint,
  platform = 'desktop',
  caps = null,
  dtMsHint = null,
  pointerType = 'pen',
  stabilizer = null,
  pressureSmoother = null,
  tiltSmoother = null,
  committedPoints = null
} = {}) {
  if (!initialPoint) {
    throw new Error('createLiveInkPipeline requires an initialPoint');
  }

  const hintDt = dtMsHint ?? caps?.pointerMedianDtMs ?? caps?.frameMedianDtMs ?? null;
  const stab = stabilizer || createStrokeStabilizer(initialPoint, { platform, dtMsHint: hintDt });
  const pSmooth = pressureSmoother || createPressureSmoother(initialPoint.pressure, {
    initialTimeStamp: initialPoint.timeStamp,
    dtMsHint: hintDt
  });
  const tSmooth = tiltSmoother || createTiltSmoother(initialPoint.tiltX, initialPoint.tiltY, {
    initialTimeStamp: initialPoint.timeStamp,
    dtMsHint: hintDt
  });

  const externalPoints = Array.isArray(committedPoints) ? committedPoints : null;

  const _stabScratch = {
    accepted: false,
    x: initialPoint.x,
    y: initialPoint.y,
    pressure: initialPoint.pressure,
    distFromAccepted: 0,
    dtMs: 16.67
  };

  // Fallback leggero per uso standalone (test senza array `stroke.points` esterno)
  let _standaloneCount = 1;
  const _prevCommittedScratch = {
    x: initialPoint.x,
    y: initialPoint.y,
    pressure: initialPoint.pressure,
    tiltX: initialPoint.tiltX || 0,
    tiltY: initialPoint.tiltY || 0,
    speed: 0,
    timeStamp: initialPoint.timeStamp || 0,
    isSyntheticFallback: Boolean(initialPoint._pressureFallback)
  };
  const _lastCommittedScratch = {
    x: initialPoint.x,
    y: initialPoint.y,
    pressure: initialPoint.pressure,
    tiltX: initialPoint.tiltX || 0,
    tiltY: initialPoint.tiltY || 0,
    speed: 0,
    timeStamp: initialPoint.timeStamp || 0,
    isSyntheticFallback: Boolean(initialPoint._pressureFallback)
  };

  const _lookahead = {
    active: false,
    x: 0,
    y: 0,
    pressure: 0.5,
    tiltX: 0,
    tiltY: 0,
    speed: 0,
    pointerType: pointerType || initialPoint.pointerType || 'pen',
    timeStamp: 0,
    isSyntheticFallback: false
  };

  const _candidateScratch = {
    x: 0,
    y: 0,
    pressure: 0.5,
    tiltX: 0,
    tiltY: 0,
    speed: 0,
    pointerType: pointerType || initialPoint.pointerType || 'pen',
    timeStamp: 0,
    isSyntheticFallback: false
  };

  let _emaSpeed = 0;
  let _hasEmaSpeed = false;
  let _droppedCollinearCount = 0;
  let _hasLiveMicroSmoothed = false;
  let _lastFlushScale = 1.0;
  let _lastFlushStab = 0.30;

  let _cachedBudget = null;
  let _budgetProfile = null;
  let _budgetCaps = null;
  let _budgetScale = NaN;
  let _budgetDpr = NaN;

  function _getBudget(profile, runtimeCaps, scale, dpr) {
    const effCaps = runtimeCaps || caps;
    if (!_cachedBudget ||
        _budgetProfile !== profile ||
        _budgetCaps !== effCaps ||
        _budgetScale !== scale ||
        _budgetDpr !== dpr) {
      _cachedBudget = getAdaptiveSampleBudget({
        profile,
        caps: effCaps,
        scale,
        dpr
      });
      _budgetProfile = profile;
      _budgetCaps = effCaps;
      _budgetScale = scale;
      _budgetDpr = dpr;
    }
    return _cachedBudget;
  }

  function _getCommittedCount() {
    return externalPoints ? externalPoints.length : _standaloneCount;
  }

  function _getLastCommittedPoint() {
    if (externalPoints) {
      return externalPoints.length > 0 ? externalPoints[externalPoints.length - 1] : null;
    }
    return _standaloneCount > 0 ? _lastCommittedScratch : null;
  }

  function _getPrevCommittedPoint() {
    if (externalPoints) {
      return externalPoints.length >= 2 ? externalPoints[externalPoints.length - 2] : null;
    }
    return _standaloneCount >= 2 ? _prevCommittedScratch : null;
  }

  function _recordStandaloneCommit(pt) {
    if (externalPoints) return;
    if (_standaloneCount >= 1) {
      _copyPointFields(_prevCommittedScratch, _lastCommittedScratch);
    }
    _copyPointFields(_lastCommittedScratch, pt);
    _standaloneCount++;
  }

  function _commitSlot(slot, microSmoothed = false) {
    if (microSmoothed) {
      _hasLiveMicroSmoothed = true;
    }
    const pt = {
      x: slot.x,
      y: slot.y,
      pressure: slot.pressure,
      tiltX: slot.tiltX,
      tiltY: slot.tiltY,
      speed: slot.speed,
      pointerType: slot.pointerType,
      timeStamp: slot.timeStamp
    };
    _recordStandaloneCommit(slot);
    return pt;
  }

  function _copySlot(dst, src) {
    dst.x = src.x;
    dst.y = src.y;
    dst.pressure = src.pressure;
    dst.tiltX = src.tiltX;
    dst.tiltY = src.tiltY;
    dst.speed = src.speed;
    dst.pointerType = src.pointerType;
    dst.timeStamp = src.timeStamp;
    dst.isSyntheticFallback = Boolean(src.isSyntheticFallback);
  }

  return {
    stabilizer: stab,
    pressureSmoother: pSmooth,
    tiltSmoother: tSmooth,

    hasLookahead() {
      return _lookahead.active;
    },

    hasLiveMicroSmoothed() {
      return _hasLiveMicroSmoothed;
    },

    getStats() {
      return {
        committedCount: _getCommittedCount(),
        droppedCollinearCount: _droppedCollinearCount,
        hasLookahead: _lookahead.active,
        hasLiveMicroSmoothed: _hasLiveMicroSmoothed
      };
    },

    seedInitialPressure(pressure, _syntheticCount = 1) {
      if (!Number.isFinite(pressure)) return;
      if (typeof pSmooth.seedInitialPressure === 'function') {
        pSmooth.seedInitialPressure(pressure);
      }
      if (!externalPoints) {
        if (_lastCommittedScratch.isSyntheticFallback) {
          _lastCommittedScratch.pressure = pressure;
          _lastCommittedScratch.isSyntheticFallback = false;
        }
        if (_prevCommittedScratch.isSyntheticFallback) {
          _prevCommittedScratch.pressure = pressure;
          _prevCommittedScratch.isSyntheticFallback = false;
        }
      }
      if (_lookahead.active && _lookahead.isSyntheticFallback) {
        _lookahead.pressure = pressure;
        _lookahead.isSyntheticFallback = false;
      }
    },

    syncCommittedAt(idx, pt) {
      if (externalPoints || !pt) return;
      const lastIdx = _standaloneCount - 1;
      if (idx === lastIdx) {
        _copyPointFields(_lastCommittedScratch, pt);
      } else if (idx === lastIdx - 1) {
        _copyPointFields(_prevCommittedScratch, pt);
      }
    },

    /**
     * Accoda su `outArray` (riutilizzato a zero allocazioni) l'eventuale punto
     * ancora in finestra lookahead prima del commit su overlay, così `prediction.js`
     * mantiene la continuità visiva sotto la punta con latenza zero.
     */
    fillBridgePoints(outArray) {
      if (!Array.isArray(outArray)) return outArray;
      outArray.length = 0;
      if (_lookahead.active) {
        outArray.push(_lookahead);
      }
      return outArray;
    },

    ingestFilteredSample(rawPoint, {
      stabilization = 0.30,
      pressureSmoothing = 0,
      scale = 1.0,
      dpr = 1.0,
      lazyString = false,
      profile = null,
      caps: runtimeCaps = null,
      enableDecimation = true,
      enableLiveMicroSmooth = true
    } = {}) {
      const effStab = stabilization == null ? 0.30 : stabilization;
      const effScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
      _lastFlushScale = effScale;
      _lastFlushStab = effStab;

      const filt = stab.filterPoint(rawPoint, {
        stabilization: effStab,
        scale: effScale,
        lazyString: !!lazyString,
        out: _stabScratch
      });
      const smoothedPressure = pSmooth.filterPressure(rawPoint, {
        pressureSmoothing: pressureSmoothing ?? 0,
        dtMs: filt.dtMs
      });
      const smoothedTilt = tSmooth.filterTilt(rawPoint, {
        dtMs: filt.dtMs
      });
      if (!filt.accepted) return null;

      const committedLen = _getCommittedCount();
      const lastCommitted = _getLastCommittedPoint();
      let prevX = _lookahead.active ? _lookahead.x : 0;
      let prevY = _lookahead.active ? _lookahead.y : 0;
      if (!_lookahead.active && lastCommitted) {
        prevX = lastCommitted.x;
        prevY = lastCommitted.y;
      }

      if (_lookahead.active || committedLen > 0) {
        const dist = _lookahead.active
          ? Math.hypot(filt.x - prevX, filt.y - prevY)
          : filt.distFromAccepted;
        const rawDt = filt.dtMs || 8.33;
        const instantSpeed = (dist / Math.max(2, rawDt)) * 16.67;
        _emaSpeed = _hasEmaSpeed ? (_emaSpeed * 0.65 + instantSpeed * 0.35) : instantSpeed;
        _hasEmaSpeed = true;
      }

      _candidateScratch.x = filt.x;
      _candidateScratch.y = filt.y;
      _candidateScratch.pressure = rawPoint.pointerType === 'pen' ? smoothedPressure : rawPoint.pressure;
      _candidateScratch.tiltX = smoothedTilt.tiltX;
      _candidateScratch.tiltY = smoothedTilt.tiltY;
      _candidateScratch.speed = _hasEmaSpeed ? _emaSpeed : 0;
      _candidateScratch.pointerType = rawPoint.pointerType || pointerType || 'pen';
      _candidateScratch.timeStamp = rawPoint.timeStamp || 0;
      _candidateScratch.isSyntheticFallback = Boolean(rawPoint.pointerType === 'pen' && rawPoint._pressureFallback);

      const useLookahead = effStab >= 0.005;
      if (!useLookahead) {
        if (_lookahead.active) {
          // Se lo slider passa a 0% a metà tratto, scarica prima il lookahead
          const flushed = _commitSlot(_lookahead, false);
          _lookahead.active = false;
          const direct = _commitSlot(_candidateScratch, false);
          return [flushed, direct];
        }
        return _commitSlot(_candidateScratch, false);
      }

      if (!_lookahead.active) {
        _copySlot(_lookahead, _candidateScratch);
        _lookahead.active = true;
        return null;
      }

      // Valuta il punto `_lookahead` con contesto completo `(lastCommitted, _lookahead, _candidateScratch)`
      if (enableDecimation && lastCommitted && committedLen >= 2) {
        const budget = _getBudget(profile, runtimeCaps, effScale, dpr);
        if (canCollapseCollinearSample(lastCommitted, _lookahead, _candidateScratch, budget)) {
          _droppedCollinearCount++;
          _copySlot(_lookahead, _candidateScratch);
          _lookahead.active = true;
          return null;
        }
      }

      let didMicroSmooth = false;
      if (enableLiveMicroSmooth && lastCommitted) {
        didMicroSmooth = refineMidpointWithMicroGaussian(lastCommitted, _lookahead, _candidateScratch, {
          stabilization: effStab,
          scale: effScale
        });
      }

      const committed = _commitSlot(_lookahead, didMicroSmooth);
      _copySlot(_lookahead, _candidateScratch);
      _lookahead.active = true;
      return committed;
    },

    flushPending({
      lazyString = false,
      stabilization = null,
      scale = null,
      lastCommittedPoint = null
    } = {}) {
      const out = [];
      if (_lookahead.active) {
        out.push(_commitSlot(_lookahead, false));
        _lookahead.active = false;
      }

      const effStab = stabilization != null ? stabilization : _lastFlushStab;
      const effScale = scale != null ? scale : _lastFlushScale;
      const n = _getCommittedCount() + (externalPoints ? out.length : 0);
      if (lazyString && n >= 2 && typeof stab.flushTail === 'function') {
        const prev = out.length >= 2
          ? out[out.length - 2]
          : (out.length === 1
            ? (_getLastCommittedPoint() || lastCommittedPoint)
            : (_getPrevCommittedPoint() || lastCommittedPoint));
        const lastP = out.length >= 1
          ? out[out.length - 1].pressure
          : (_getLastCommittedPoint()?.pressure ?? lastCommittedPoint?.pressure);
        const tailPts = stab.flushTail({
          lazyString: true,
          stabilization: effStab,
          scale: effScale,
          speedPx: _hasEmaSpeed ? _emaSpeed : 0,
          prevPoint: prev,
          lastPressure: lastP
        });
        for (let i = 0; i < tailPts.length; i++) {
          const tp = tailPts[i];
          _recordStandaloneCommit(tp);
          out.push(tp);
        }
      }
      return out;
    }
  };
}
