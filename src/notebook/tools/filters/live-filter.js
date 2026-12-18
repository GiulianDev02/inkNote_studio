/**
 * @module notebook/tools/filters/live-filter
 *
 * STAGE 2.5 + STAGE 3 — Filtraggio Live Puro (zero decimazione, zero lookahead):
 *   - Stage 2.5 (`enableBaseMicroJitterFilter`): filtro base anti-jitter pre-live in px fisici
 *   - Stage 3 (`live-filter`): ogni modulo è attivabile/disattivabile singolarmente:
 *     1. `enableLiveSpatialFilter`: One Euro Filter 2D FOH (+ lazyString opzionale)
 *     2. `enablePressureSmoothing`: filtro temporale EMA esponenziale sulla pressione
 *     3. `enableTiltSmoothing`: filtro temporale EMA sull'inclinazione dello stilo
 *     4. `decoupleZoom`: calibra soglie e risposta sui millimetri fisici dello schermo
 *   - Commit immediato a 0 punti di ritardo (`_lookahead` eliminato).
 */

import {
  createBaseJitterFilter,
  DEFAULT_BASE_JITTER_STRENGTH,
  normalizeBaseJitterStrength
} from './base-jitter-filter.js';
import {
  createDiagonalWobbleLiveFilter,
  DEFAULT_DIAGONAL_WOBBLE_STRENGTH,
  normalizeDiagonalWobbleStrength
} from './diagonal-wobble-filter.js';
import {
  createStrokeStabilizer,
  DEFAULT_STABILIZER_ALGORITHM,
  normalizeStabilizerAlgorithm
} from './live-stabilizer.js';
import { createPositionModeler } from './position-modeler.js';
import { createPressureSmoother, createTiltSmoother } from '../ink/pen-style.js';
import { getInkPipelineConfig } from './pipeline-config.js';
import { resolveRelativePhysicalDensity } from '../../platform/profiles/capabilities.js';

export function createLiveFilter({
  initialPoint,
  platform = 'desktop',
  caps = null,
  dtMsHint = null,
  pointerType = 'pen',
  physicalDensityRatio = null,
  coordSpace = 'page',
  baseJitterStrength = DEFAULT_BASE_JITTER_STRENGTH,
  diagonalWobbleStrength = DEFAULT_DIAGONAL_WOBBLE_STRENGTH,
  stabilizerAlgorithm = DEFAULT_STABILIZER_ALGORITHM,
  baseJitterFilter = null,
  diagonalWobbleFilter = null,
  stabilizer = null,
  pressureSmoother = null,
  tiltSmoother = null,
  committedPoints = null
} = {}) {
  const activeCoordSpace = coordSpace === 'screen' ? 'screen' : 'page';
  const defaultStabilizerAlgorithm = normalizeStabilizerAlgorithm(stabilizerAlgorithm);
  if (!initialPoint) {
    throw new Error('createLiveFilter requires an initialPoint');
  }

  const defaultBaseJitterStrength = normalizeBaseJitterStrength(baseJitterStrength);
  const defaultDiagonalWobbleStrength = normalizeDiagonalWobbleStrength(diagonalWobbleStrength);
  const hintDt = dtMsHint ?? caps?.pointerMedianDtMs ?? caps?.frameMedianDtMs ?? null;
  const baseJitter = baseJitterFilter || createBaseJitterFilter(initialPoint, {
    platform,
    dtMsHint: hintDt,
    physicalDensityRatio,
    strength: defaultBaseJitterStrength
  });
  const stab = stabilizer || createStrokeStabilizer(initialPoint, {
    platform,
    dtMsHint: hintDt,
    physicalDensityRatio
  });
  const diagWobble = diagonalWobbleFilter || createDiagonalWobbleLiveFilter(initialPoint, {
    platform,
    physicalDensityRatio,
    strength: defaultDiagonalWobbleStrength
  });
  const springModeler = createPositionModeler(initialPoint, {
    dtMsHint: hintDt
  });
  const _springScratch = { x: initialPoint.x, y: initialPoint.y, vx: 0, vy: 0 };
  const _springInputScratch = { x: initialPoint.x, y: initialPoint.y, timeStamp: initialPoint.timeStamp || 0 };
  const pSmooth = pressureSmoother || createPressureSmoother(initialPoint.pressure, {
    initialTimeStamp: initialPoint.timeStamp,
    dtMsHint: hintDt
  });
  const tSmooth = tiltSmoother || createTiltSmoother(initialPoint.tiltX, initialPoint.tiltY, {
    initialTimeStamp: initialPoint.timeStamp,
    dtMsHint: hintDt
  });

  const externalPoints = Array.isArray(committedPoints) ? committedPoints : null;

  const _baseJitterScratch = {
    x: initialPoint.x,
    y: initialPoint.y,
    pressure: initialPoint.pressure,
    tiltX: initialPoint.tiltX || 0,
    tiltY: initialPoint.tiltY || 0,
    pointerType: initialPoint.pointerType || pointerType || 'pen',
    timeStamp: initialPoint.timeStamp || 0,
    _pressureFallback: Boolean(initialPoint._pressureFallback),
    _clusterCount: initialPoint._clusterCount || 1
  };

  const _stabScratch = {
    accepted: false,
    x: initialPoint.x,
    y: initialPoint.y,
    pressure: initialPoint.pressure,
    distFromAccepted: 0,
    dtMs: 16.67
  };

  const _diagWobbleScratch = {
    x: initialPoint.x,
    y: initialPoint.y,
    shiftX: 0,
    shiftY: 0,
    applied: false
  };
  const _diagInputScratch = {
    x: initialPoint.x,
    y: initialPoint.y,
    pointerType: initialPoint.pointerType || pointerType || 'pen',
    timeStamp: initialPoint.timeStamp || 0
  };

  let _standaloneCount = 1;
  let _lastStandalonePrev = {
    x: initialPoint.x,
    y: initialPoint.y,
    pressure: initialPoint.pressure,
    tiltX: initialPoint.tiltX || 0,
    tiltY: initialPoint.tiltY || 0,
    speed: 0,
    timeStamp: initialPoint.timeStamp || 0
  };
  let _lastStandaloneCurr = { ..._lastStandalonePrev };
  let _lastRawTs = Number.isFinite(initialPoint.timeStamp) && initialPoint.timeStamp > 0
    ? initialPoint.timeStamp
    : 0;
  let _lastFallbackPressure = (!initialPoint._pressureFallback && Number.isFinite(initialPoint.pressure))
    ? initialPoint.pressure
    : 0.5;

  let _emaSpeed = 0;
  let _hasEmaSpeed = false;
  let _accumAcceptDtMs = 0;
  let _lastFlushScale = 1.0;
  let _lastFlushStab = 0.30;
  let _lastFlushStabilizerAlgo = defaultStabilizerAlgorithm;
  let _lastFlushDecoupleZoom = true;
  let _lastFlushPhysicalDensity = physicalDensityRatio;

  function _getCommittedCount() {
    return externalPoints ? externalPoints.length : _standaloneCount;
  }

  function _getLastCommittedPoint() {
    if (externalPoints) {
      return externalPoints.length > 0 ? externalPoints[externalPoints.length - 1] : null;
    }
    return _standaloneCount > 0 ? _lastStandaloneCurr : null;
  }

  function _getPrevCommittedPoint() {
    if (externalPoints) {
      return externalPoints.length >= 2 ? externalPoints[externalPoints.length - 2] : null;
    }
    return _standaloneCount >= 2 ? _lastStandalonePrev : null;
  }

  function _recordStandaloneCommit(pt) {
    if (externalPoints || !pt) return;
    _lastStandalonePrev = { ..._lastStandaloneCurr };
    _lastStandaloneCurr = { ...pt };
    _standaloneCount++;
  }

  function _resolveDtMs(rawPoint) {
    const ts = Number.isFinite(rawPoint.timeStamp) ? rawPoint.timeStamp : 0;
    let dtMs = hintDt && hintDt >= 3 && hintDt <= 34 ? hintDt : 16.67;
    if (ts > 0 && _lastRawTs > 0 && ts > _lastRawTs) {
      dtMs = Math.max(2, Math.min(48, ts - _lastRawTs));
    }
    if (ts > 0) _lastRawTs = ts;
    return dtMs;
  }

  return {
    stabilizer: stab,
    pressureSmoother: pSmooth,
    tiltSmoother: tSmooth,
    coordSpace: activeCoordSpace,

    getStats() {
      return {
        committedCount: _getCommittedCount(),
        emaSpeed: _emaSpeed,
        coordSpace: activeCoordSpace
      };
    },

    seedInitialPressure(pressure) {
      if (!Number.isFinite(pressure)) return;
      _lastFallbackPressure = pressure;
      if (typeof pSmooth.seedInitialPressure === 'function') {
        pSmooth.seedInitialPressure(pressure);
      }
      if (!externalPoints) {
        _lastStandaloneCurr.pressure = pressure;
        _lastStandalonePrev.pressure = pressure;
      }
    },

    ingestSample(rawPoint, {
      stabilization = 0.30,
      stabilizerAlgorithm: overrideStabilizerAlgo = undefined,
      pressureSmoothing = 0,
      scale = 1.0,
      lazyString = false,
      physicalDensityRatio: overrideDensity = undefined,
      baseJitterStrength: overrideBaseJitterStrength = undefined,
      diagonalWobbleStrength: overrideDiagWobbleStrength = undefined,
      pipelineConfig = null
    } = {}) {
      if (!rawPoint) return null;

      const cfg = pipelineConfig ? pipelineConfig : getInkPipelineConfig();
      const effStab = cfg.enableLiveSpatialFilter
        ? (stabilization == null ? 0.30 : stabilization)
        : 0;
      const effStabAlgo = overrideStabilizerAlgo !== undefined
        ? normalizeStabilizerAlgorithm(overrideStabilizerAlgo)
        : defaultStabilizerAlgorithm;
      const useSpring = cfg.enableLiveSpatialFilter && effStabAlgo === 'spring' && effStab >= 0.005;
      const useOneEuro = cfg.enableLiveSpatialFilter && effStabAlgo === 'one-euro';
      const effScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
      const decoupleZoom = cfg.decoupleZoom !== false;
      const filterScale = activeCoordSpace === 'screen' ? 1.0 : effScale;
      const filterDecouple = activeCoordSpace === 'screen' ? true : decoupleZoom;
      const effDensity = overrideDensity !== undefined ? overrideDensity : physicalDensityRatio;
      const effBaseJitterStrength = overrideBaseJitterStrength !== undefined
        ? normalizeBaseJitterStrength(overrideBaseJitterStrength)
        : defaultBaseJitterStrength;
      const effDiagWobbleStrength = overrideDiagWobbleStrength !== undefined
        ? normalizeDiagonalWobbleStrength(overrideDiagWobbleStrength)
        : defaultDiagonalWobbleStrength;
      _lastFlushScale = effScale;
      _lastFlushStab = effStab;
      _lastFlushStabilizerAlgo = effStabAlgo;
      _lastFlushDecoupleZoom = decoupleZoom;
      _lastFlushPhysicalDensity = effDensity;

      const stage25Point = (cfg.enableBaseMicroJitterFilter !== false && baseJitter)
        ? baseJitter.filterSample(rawPoint, {
            scale: filterScale,
            decoupleZoom: filterDecouple,
            strength: effBaseJitterStrength,
            physicalDensityRatio: effDensity,
            out: _baseJitterScratch
          })
        : rawPoint;

      const filt = stab.filterPoint(stage25Point, {
        stabilization: useOneEuro ? effStab : 0,
        scale: filterScale,
        decoupleZoom: filterDecouple,
        lazyString: useOneEuro ? !!lazyString : false,
        diagonalWobbleFilter: false,
        physicalDensityRatio: effDensity,
        out: _stabScratch
      });

      const dtMs = filt.dtMs || _resolveDtMs(rawPoint);
      _accumAcceptDtMs += dtMs;

      let outPressure;
      if (rawPoint.pointerType === 'pen') {
        if (cfg.enablePressureSmoothing) {
          outPressure = pSmooth.filterPressure(rawPoint, {
            pressureSmoothing: pressureSmoothing ?? 0,
            dtMs
          });
        } else {
          if (!rawPoint._pressureFallback && Number.isFinite(rawPoint.pressure)) {
            _lastFallbackPressure = rawPoint.pressure;
          }
          outPressure = rawPoint._pressureFallback ? _lastFallbackPressure : rawPoint.pressure;
        }
      } else {
        outPressure = rawPoint.pressure;
      }

      let outTiltX;
      let outTiltY;
      if (cfg.enableTiltSmoothing) {
        const smoothedTilt = tSmooth.filterTilt(rawPoint, { dtMs });
        outTiltX = smoothedTilt.tiltX;
        outTiltY = smoothedTilt.tiltY;
      } else {
        outTiltX = rawPoint.tiltX || 0;
        outTiltY = rawPoint.tiltY || 0;
      }

      if (!filt.accepted) return null;

      const acceptedDtMs = _accumAcceptDtMs > 0 ? _accumAcceptDtMs : dtMs;
      _accumAcceptDtMs = 0;

      let stage3aX = filt.x;
      let stage3aY = filt.y;
      _springInputScratch.x = useSpring ? stage25Point.x : filt.x;
      _springInputScratch.y = useSpring ? stage25Point.y : filt.y;
      _springInputScratch.timeStamp = rawPoint.timeStamp || 0;
      const springOut = springModeler.update(_springInputScratch, {
        enabled: useSpring,
        stabilization: effStab,
        dtMs: acceptedDtMs,
        out: _springScratch
      });
      if (useSpring) {
        stage3aX = springOut.x;
        stage3aY = springOut.y;
      }

      const effPointer = rawPoint.pointerType || pointerType || 'pen';
      _diagInputScratch.x = stage3aX;
      _diagInputScratch.y = stage3aY;
      _diagInputScratch.pointerType = effPointer;
      _diagInputScratch.timeStamp = rawPoint.timeStamp || 0;
      const diagOut = diagWobble.filterPoint(_diagInputScratch, {
        enabled: cfg.enableDiagonalWobbleFilter !== false,
        strength: effDiagWobbleStrength,
        platform,
        pointerType: effPointer,
        scale: filterScale,
        decoupleZoom: filterDecouple,
        dtMs: acceptedDtMs,
        physicalDensityRatio: effDensity,
        out: _diagWobbleScratch
      });

      const outX = diagOut.x;
      const outY = diagOut.y;

      const lastCommitted = _getLastCommittedPoint();
      const prevCommitted = _getPrevCommittedPoint();
      const isHighHzDevice = platform === 'ios' || caps?.refreshTier === 'promotion' ||
        (Number.isFinite(hintDt) && hintDt > 0 && hintDt <= 9.5);
      const isConfirmedStandardDesktop = platform === 'desktop' && caps?.refreshTier === 'standard';
      const isHighHzSample = isHighHzDevice ||
        (!isConfirmedStandardDesktop && dtMs > 0 && dtMs <= 9.5 && acceptedDtMs <= 9.5);
      if (cfg.enableLiveFoldbackGuard !== false && isHighHzSample && lastCommitted && prevCommitted) {
        const l1x = lastCommitted.x - prevCommitted.x;
        const l1y = lastCommitted.y - prevCommitted.y;
        const l2x = outX - lastCommitted.x;
        const l2y = outY - lastCommitted.y;
        const l1 = Math.hypot(l1x, l1y);
        const l2 = Math.hypot(l2x, l2y);
        const relPhys = resolveRelativePhysicalDensity(platform, effDensity);
        const geomDiv = filterDecouple ? filterScale : 1.0;
        const effUnit = relPhys / geomDiv;
        const maxFoldPx = (platform === 'ios' ? 2.4 : 2.15) * effUnit;
        const maxFoldRatio = Math.max(l1 * 1.35, 1.55 * effUnit);
        if (l1 > 1e-4 && l2 > 1e-4 && l2 <= maxFoldPx && l2 <= maxFoldRatio) {
          const dot = (l1x * l2x + l1y * l2y) / (l1 * l2);
          if (dot < -0.45) {
            const foldDist = Math.hypot(outX - prevCommitted.x, outY - prevCommitted.y);
            if (foldDist <= Math.max(l1, 1.55 * effUnit)) {
              return null;
            }
          }
        }
      }

      if (lastCommitted) {
        const dist = Math.hypot(outX - lastCommitted.x, outY - lastCommitted.y);
        const instantSpeed = (dist / Math.max(2, acceptedDtMs)) * 16.67;
        _emaSpeed = _hasEmaSpeed ? (_emaSpeed * 0.65 + instantSpeed * 0.35) : instantSpeed;
        _hasEmaSpeed = true;
      }

      const pt = {
        x: outX,
        y: outY,
        pressure: outPressure,
        tiltX: outTiltX,
        tiltY: outTiltY,
        speed: _hasEmaSpeed ? _emaSpeed : 0,
        pointerType: effPointer,
        timeStamp: rawPoint.timeStamp || 0
      };
      if (effPointer === 'pen' && Number.isFinite(rawPoint.twist) && rawPoint.twist !== 0) {
        pt.twist = ((rawPoint.twist % 360) + 360) % 360;
      }
      _recordStandaloneCommit(pt);
      return pt;
    },

    flushPending({
      lazyString = false,
      stabilization = null,
      stabilizerAlgorithm: overrideStabilizerAlgo = undefined,
      scale = null,
      decoupleZoom = null,
      physicalDensityRatio: overrideDensity = undefined,
      lastCommittedPoint = null,
      pipelineConfig = null
    } = {}) {
      const cfg = pipelineConfig ? pipelineConfig : getInkPipelineConfig();
      const effStabAlgo = overrideStabilizerAlgo !== undefined
        ? normalizeStabilizerAlgorithm(overrideStabilizerAlgo)
        : _lastFlushStabilizerAlgo;
      const effStab = cfg.enableLiveSpatialFilter
        ? (stabilization != null ? stabilization : _lastFlushStab)
        : 0;
      const effScale = scale != null ? scale : _lastFlushScale;
      const effDecouple = decoupleZoom != null ? !!decoupleZoom : _lastFlushDecoupleZoom;
      const effDensity = overrideDensity !== undefined ? overrideDensity : _lastFlushPhysicalDensity;
      const n = _getCommittedCount();
      if (!cfg.enableLiveSpatialFilter || effStabAlgo === 'spring' || !lazyString || n < 2 || typeof stab.flushTail !== 'function') {
        return [];
      }

      const prev = _getPrevCommittedPoint() || lastCommittedPoint;
      const lastP = _getLastCommittedPoint()?.pressure ?? lastCommittedPoint?.pressure;
      const tailScale = activeCoordSpace === 'screen' ? 1.0 : effScale;
      const tailDecouple = activeCoordSpace === 'screen' ? true : effDecouple;
      const tailPts = stab.flushTail({
        lazyString: true,
        stabilization: effStab,
        scale: tailScale,
        decoupleZoom: tailDecouple,
        physicalDensityRatio: effDensity,
        speedPx: _hasEmaSpeed ? _emaSpeed : 0,
        prevPoint: prev,
        lastPressure: lastP
      });
      for (let i = 0; i < tailPts.length; i++) {
        _recordStandaloneCommit(tailPts[i]);
      }
      return tailPts;
    }
  };
}
