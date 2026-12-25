/**
 * @module notebook/tools/filters/live-filter
 *
 * STAGE 2.5 + STAGE 3 — Filtraggio Live Puro (zero decimazione, zero lookahead):
 *   - Stage 2.5 (`enableBaseMicroJitterFilter`): filtro base anti-jitter pre-live in px fisici
 *   - Stage 3 (`live-filter`): instrada Stage 3a in modo mutuamente esclusivo tra:
 *     1. `live-stabilizer.js` (One Euro Filter 2D FOH + lazyString opzionale)
 *     2. `position-modeler.js` (Massa-molla criticamente smorzato autonomo + flushTail)
 *     senza istanziare né eseguire l'algoritmo non selezionato.
 *   - In parallelo sul campione:
 *     - Stage 3b (`enableDiagonalWobbleFilter`): anti-ondulazione diagonali desktop
 *     - Smorzamento pressione (`pressureSmoothing`, 0% = bypass 1:1)
 *     - `enableTiltSmoothing`: filtro temporale EMA sull'inclinazione dello stilo
 *     - `decoupleZoom`: calibra soglie e risposta sui millimetri fisici dello schermo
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
import { fastHypot } from '../../../shared/core/helpers.js';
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
  positionModeler = null,
  pressureSmoother = null,
  tiltSmoother = null,
  essential = false,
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
  const baseJitter = essential ? null : baseJitterFilter || createBaseJitterFilter(initialPoint, {
    platform,
    dtMsHint: hintDt,
    physicalDensityRatio,
    strength: defaultBaseJitterStrength
  });
  const diagWobble = essential ? null : diagonalWobbleFilter || createDiagonalWobbleLiveFilter(initialPoint, {
    platform,
    physicalDensityRatio,
    strength: defaultDiagonalWobbleStrength
  });

  // Istanzia esclusivamente lo stabilizzatore Stage 3a scelto (zero allocazioni/stato incrociato)
  let stab = stabilizer || (!essential && defaultStabilizerAlgorithm === 'one-euro'
    ? createStrokeStabilizer(initialPoint, {
        platform,
        dtMsHint: hintDt,
        physicalDensityRatio
      })
    : null);
  let springModeler = positionModeler || (!essential && defaultStabilizerAlgorithm === 'spring'
    ? createPositionModeler(initialPoint, {
        platform,
        dtMsHint: hintDt,
        physicalDensityRatio
      })
    : null);

  function _ensureOneEuro(seedPoint) {
    if (!stab) {
      stab = createStrokeStabilizer(seedPoint || initialPoint, {
        platform,
        dtMsHint: hintDt,
        physicalDensityRatio
      });
    }
    return stab;
  }

  function _ensureSpring(seedPoint) {
    if (!springModeler) {
      springModeler = createPositionModeler(seedPoint || initialPoint, {
        platform,
        dtMsHint: hintDt,
        physicalDensityRatio
      });
    }
    return springModeler;
  }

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

  const _stage3aScratch = {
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

  const _baseJitterOpts = {
    scale: 1.0,
    decoupleZoom: true,
    strength: defaultBaseJitterStrength,
    physicalDensityRatio,
    out: _baseJitterScratch
  };
  const _springOpts = {
    stabilization: 0.30,
    scale: 1.0,
    decoupleZoom: true,
    platform,
    physicalDensityRatio,
    out: _stage3aScratch
  };
  const _oneEuroOpts = {
    stabilization: 0.30,
    scale: 1.0,
    decoupleZoom: true,
    lazyString: false,
    physicalDensityRatio,
    out: _stage3aScratch
  };
  const _diagOpts = {
    enabled: true,
    strength: defaultDiagonalWobbleStrength,
    platform,
    pointerType: initialPoint.pointerType || pointerType || 'pen',
    scale: 1.0,
    decoupleZoom: true,
    dtMs: 16.67,
    physicalDensityRatio,
    out: _diagWobbleScratch
  };
  const _pressureOpts = { pressureSmoothing: 0, dtMs: 16.67 };
  const _tiltOpts = { dtMs: 16.67 };
  let _cachedFoldDensity = physicalDensityRatio;
  let _cachedFoldRelPhys = resolveRelativePhysicalDensity(platform, physicalDensityRatio);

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
    get stabilizer() { return stab; },
    get positionModeler() { return springModeler; },
    pressureSmoother: pSmooth,
    tiltSmoother: tSmooth,
    coordSpace: activeCoordSpace,

    getStats() {
      return {
        committedCount: _getCommittedCount(),
        emaSpeed: _emaSpeed,
        coordSpace: activeCoordSpace,
        stabilizerAlgorithm: _lastFlushStabilizerAlgo
      };
    },

    seedInitialPressure(pressure) {
      if (!Number.isFinite(pressure)) return;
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
      const effStab = stabilization == null ? 0.30 : stabilization;
      const effStabAlgo = overrideStabilizerAlgo !== undefined
        ? normalizeStabilizerAlgorithm(overrideStabilizerAlgo)
        : defaultStabilizerAlgorithm;
      const useSpring = effStabAlgo === 'spring';
      const effScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
      const decoupleZoom = cfg.decoupleZoom !== false;
      const filterScale = activeCoordSpace === 'screen' ? 1.0 : effScale;
      const filterDecouple = activeCoordSpace === 'screen' ? true : decoupleZoom;
      const effDensity = overrideDensity !== undefined ? overrideDensity : physicalDensityRatio;
      _lastFlushScale = effScale;
      _lastFlushStab = effStab;
      _lastFlushStabilizerAlgo = effStabAlgo;
      _lastFlushDecoupleZoom = decoupleZoom;
      _lastFlushPhysicalDensity = effDensity;

      let stage25Point = rawPoint;
      if (cfg.enableBaseMicroJitterFilter !== false && baseJitter) {
        _baseJitterOpts.scale = filterScale;
        _baseJitterOpts.decoupleZoom = filterDecouple;
        _baseJitterOpts.strength = overrideBaseJitterStrength === undefined
          ? defaultBaseJitterStrength : normalizeBaseJitterStrength(overrideBaseJitterStrength);
        _baseJitterOpts.physicalDensityRatio = effDensity;
        stage25Point = baseJitter.filterSample(rawPoint, _baseJitterOpts);
      }

      let filt;
      // Zero lookahead. Deduplication already ran once on the current batch.
      if (essential && effStab < 0.005 && !lazyString) {
        filt = _stage3aScratch;
        filt.accepted = true;
        filt.x = rawPoint.x;
        filt.y = rawPoint.y;
        filt.dtMs = _resolveDtMs(rawPoint);
      } else if (useSpring) {
        _springOpts.stabilization = effStab;
        _springOpts.scale = filterScale;
        _springOpts.decoupleZoom = filterDecouple;
        _springOpts.physicalDensityRatio = effDensity;
        filt = _ensureSpring(initialPoint).filterPoint(stage25Point, _springOpts);
      } else {
        _oneEuroOpts.stabilization = effStab;
        _oneEuroOpts.scale = filterScale;
        _oneEuroOpts.decoupleZoom = filterDecouple;
        _oneEuroOpts.lazyString = !!lazyString;
        _oneEuroOpts.physicalDensityRatio = effDensity;
        filt = _ensureOneEuro(initialPoint).filterPoint(stage25Point, _oneEuroOpts);
      }

      const dtMs = filt.dtMs || _resolveDtMs(rawPoint);
      _accumAcceptDtMs += dtMs;

      let outPressure;
      if (rawPoint.pointerType === 'pen') {
        _pressureOpts.pressureSmoothing = pressureSmoothing ?? 0;
        _pressureOpts.dtMs = dtMs;
        outPressure = pSmooth.filterPressure(rawPoint, _pressureOpts);
      } else {
        outPressure = rawPoint.pressure;
      }

      let outTiltX;
      let outTiltY;
      if (cfg.enableTiltSmoothing) {
        _tiltOpts.dtMs = dtMs;
        const smoothedTilt = tSmooth.filterTilt(rawPoint, _tiltOpts);
        outTiltX = smoothedTilt.tiltX;
        outTiltY = smoothedTilt.tiltY;
      } else {
        outTiltX = rawPoint.tiltX || 0;
        outTiltY = rawPoint.tiltY || 0;
      }

      if (!filt.accepted) return null;

      const acceptedDtMs = _accumAcceptDtMs > 0 ? _accumAcceptDtMs : dtMs;
      _accumAcceptDtMs = 0;

      const effPointer = rawPoint.pointerType || pointerType || 'pen';
      let outX = filt.x;
      let outY = filt.y;
      if (diagWobble) {
        _diagInputScratch.x = filt.x;
        _diagInputScratch.y = filt.y;
        _diagInputScratch.pointerType = effPointer;
        _diagInputScratch.timeStamp = rawPoint.timeStamp || 0;
        _diagOpts.enabled = cfg.enableDiagonalWobbleFilter === true;
        _diagOpts.strength = overrideDiagWobbleStrength === undefined
          ? defaultDiagonalWobbleStrength : normalizeDiagonalWobbleStrength(overrideDiagWobbleStrength);
        _diagOpts.pointerType = effPointer;
        _diagOpts.scale = filterScale;
        _diagOpts.decoupleZoom = filterDecouple;
        _diagOpts.dtMs = acceptedDtMs;
        _diagOpts.physicalDensityRatio = effDensity;
        const diagOut = diagWobble.filterPoint(_diagInputScratch, _diagOpts);
        outX = diagOut.x;
        outY = diagOut.y;
      }

      const lastCommitted = _getLastCommittedPoint();
      if (!essential && cfg.enableLiveFoldbackGuard !== false) {
        const prevCommitted = _getPrevCommittedPoint();
        const isConfirmedStandardDesktop = platform === 'desktop' && caps?.refreshTier === 'standard';
        const isHighHzDevice = platform === 'ios' || caps?.refreshTier === 'promotion' ||
          (!isConfirmedStandardDesktop && Number.isFinite(hintDt) && hintDt > 0 && hintDt <= 9.5);
        const isHighHzSample = isHighHzDevice ||
          (!isConfirmedStandardDesktop && dtMs > 0 && dtMs <= 9.5 && acceptedDtMs <= 9.5);
        if (isHighHzSample && lastCommitted && prevCommitted) {
          const l1x = lastCommitted.x - prevCommitted.x;
          const l1y = lastCommitted.y - prevCommitted.y;
          const l2x = outX - lastCommitted.x;
          const l2y = outY - lastCommitted.y;
          const l1 = fastHypot(l1x, l1y);
          const l2 = fastHypot(l2x, l2y);
          if (effDensity !== _cachedFoldDensity) {
            _cachedFoldDensity = effDensity;
            _cachedFoldRelPhys = resolveRelativePhysicalDensity(platform, effDensity);
          }
          const relPhys = _cachedFoldRelPhys;
          const geomDiv = filterDecouple ? filterScale : 1.0;
          const effUnit = relPhys / geomDiv;
          const extFold = cfg.enableExtendedFoldbackGuard === true;
          const maxFoldPx = (extFold ? 4.2 : (platform === 'ios' ? 2.4 : 2.15)) * effUnit;
          const maxFoldRatio = extFold
            ? Math.max(l1 * 1.65, 3.2 * effUnit)
            : Math.max(l1 * 1.35, 1.55 * effUnit);
          const foldDotThreshold = extFold ? -0.35 : -0.45;
          if (l1 > 1e-4 && l2 > 1e-4 && l2 <= maxFoldPx && l2 <= maxFoldRatio) {
            const dot = (l1x * l2x + l1y * l2y) / (l1 * l2);
            if (dot < foldDotThreshold) {
              const foldDist = fastHypot(outX - prevCommitted.x, outY - prevCommitted.y);
              if (foldDist <= Math.max(l1, (extFold ? 3.2 : 1.55) * effUnit)) {
                return null;
              }
            }
          }
        }
      }

      if (lastCommitted) {
        const dist = fastHypot(outX - lastCommitted.x, outY - lastCommitted.y);
        const instantSpeed = (dist / Math.max(2, acceptedDtMs)) * 16.67;
        // EMA temporale invariante agli Hz: a 60 Hz (16.67 ms) alpha ~= 0.35,
        // mentre a 120/240 Hz evita gli scatti di velocità da attrito su pellicola opaca.
        const speedAlpha = 1 - Math.exp(-Math.max(1, acceptedDtMs) / 38.7);
        _emaSpeed = _hasEmaSpeed
          ? (_emaSpeed * (1 - speedAlpha) + instantSpeed * speedAlpha)
          : instantSpeed;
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
      lastCommittedPoint = null
    } = {}) {
      const effStabAlgo = overrideStabilizerAlgo !== undefined
        ? normalizeStabilizerAlgorithm(overrideStabilizerAlgo)
        : _lastFlushStabilizerAlgo;
      const effStab = stabilization != null ? stabilization : _lastFlushStab;
      const effScale = scale != null ? scale : _lastFlushScale;
      const effDecouple = decoupleZoom != null ? !!decoupleZoom : _lastFlushDecoupleZoom;
      const effDensity = overrideDensity !== undefined ? overrideDensity : _lastFlushPhysicalDensity;
      const n = _getCommittedCount();
      if (n < 1) return [];

      const prev = _getPrevCommittedPoint() || lastCommittedPoint;
      const lastP = _getLastCommittedPoint()?.pressure ?? lastCommittedPoint?.pressure;
      const tailScale = activeCoordSpace === 'screen' ? 1.0 : effScale;
      const tailDecouple = activeCoordSpace === 'screen' ? true : effDecouple;

      let tailPts = [];
      if (effStabAlgo === 'spring') {
        if (!springModeler || typeof springModeler.flushTail !== 'function' || effStab < 0.005) {
          return [];
        }
        tailPts = springModeler.flushTail({
          stabilization: effStab,
          scale: tailScale,
          decoupleZoom: tailDecouple,
          platform,
          physicalDensityRatio: effDensity,
          speedPx: _hasEmaSpeed ? _emaSpeed : 0,
          prevPoint: prev,
          lastPressure: lastP
        });
      } else {
        const isLazyCatchup = Boolean(lazyString);
        if (!stab || typeof stab.flushTail !== 'function' || (isLazyCatchup ? n < 2 : effStab < 0.005)) {
          return [];
        }
        tailPts = stab.flushTail({
          lazyString: isLazyCatchup,
          stabilization: effStab,
          scale: tailScale,
          decoupleZoom: tailDecouple,
          physicalDensityRatio: effDensity,
          speedPx: _hasEmaSpeed ? _emaSpeed : 0,
          prevPoint: prev,
          lastPressure: lastP
        });
      }

      for (let i = 0; i < tailPts.length; i++) {
        _recordStandaloneCommit(tailPts[i]);
      }
      return tailPts;
    }
  };
}
