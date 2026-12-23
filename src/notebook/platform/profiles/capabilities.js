/**
 * @module notebook/platform/profiles/capabilities
 *
 * Telemetria hardware/runtime per profilazione adattiva di tablet e stilo
 * (es. iPad Pro ProMotion 120/240Hz vs iPad Air/classico 60Hz,
 * Surface Slim Pen 2 4096 livelli vs Surface Go 1 / MPP 1.5, S Pen / USI,
 * Apple Pencil 1/2/Pro con pressione dinamica vs Pencil USB-C a pressione fissa,
 * presenza di hover e tilt) senza introdurre lag o allocazioni nel percorso caldo.
 */

import {
  BASE_CSS_PX_PER_MM,
  getProfileBaselineDensityRatio,
  resolvePhysicalDisplayMetrics,
  resolveRelativePhysicalDensity
} from '../../../shared/core/platform.js';

function _createFloatRing(capacity) {
  const cap = Math.max(1, capacity | 0);
  return {
    buf: new Float64Array(cap),
    cap,
    head: 0,
    count: 0
  };
}

function _ringPush(ring, value) {
  ring.buf[ring.head] = value;
  ring.head = (ring.head + 1) % ring.cap;
  if (ring.count < ring.cap) ring.count++;
}

function _ringClear(ring) {
  ring.head = 0;
  ring.count = 0;
}

function _ringMedian(ring, scratch) {
  const n = ring.count;
  if (n === 0) return null;
  const buf = ring.buf;
  for (let i = 0; i < n; i++) {
    scratch[i] = buf[i];
  }
  if (n <= 64) {
    // Insertion sort in-place su Float64Array preallocato: zero allocazioni e zero closure
    for (let i = 1; i < n; i++) {
      const x = scratch[i];
      let j = i - 1;
      while (j >= 0 && scratch[j] > x) {
        scratch[j + 1] = scratch[j];
        j--;
      }
      scratch[j + 1] = x;
    }
  } else {
    scratch.subarray(0, n).sort();
  }
  const mid = n >> 1;
  return (n & 1) === 1
    ? scratch[mid]
    : (scratch[mid - 1] + scratch[mid]) * 0.5;
}

/**
 * Classifica il tier di refresh in base alla mediana dei delta temporali (ms).
 * - `'promotion'`: <= 11.5 ms (~120Hz / 240Hz ProMotion)
 * - `'standard'`: > 11.5 ms (~60Hz)
 */
export function classifyRefreshTier(medianDtMs) {
  if (!Number.isFinite(medianDtMs) || medianDtMs <= 0) return 'unknown';
  return medianDtMs <= 11.5 ? 'promotion' : 'standard';
}

/**
 * Classifica la fascia prestazionale del dispositivo (`'high' | 'balanced' | 'low'`)
 * in base alle caratteristiche hardware disponibili all'avvio (core CPU, RAM `deviceMemory`,
 * DPR schermo e famiglia piattaforma), così dispositivi datati/lenti e PC/tablet recenti
 * usano budget di memoria e risoluzione differenti senza ricalcoli continui a runtime.
 */
export function classifyDevicePerfTier({
  frameMedianDtMs = null,
  refreshTier = 'unknown',
  deviceDpr = null,
  hardwareConcurrency = null,
  deviceMemory = null,
  family = null
} = {}) {
  const cores = Number.isFinite(hardwareConcurrency) && hardwareConcurrency > 0 ? hardwareConcurrency : null;
  const mem = Number.isFinite(deviceMemory) && deviceMemory > 0 ? deviceMemory : null;
  const dpr = Number.isFinite(deviceDpr) && deviceDpr > 0 ? deviceDpr : 1;

  if (Number.isFinite(frameMedianDtMs) && frameMedianDtMs > 0) {
    if (frameMedianDtMs >= 21.5) return 'low';
    if (frameMedianDtMs <= 11.5) return 'high';
    if ((cores !== null && cores <= 2) || (mem !== null && mem <= 3)) {
      return 'low';
    }
    if (
      (cores !== null && cores >= 8 && (mem === null || mem >= 8)) ||
      (family === 'android' && dpr >= 2 && cores !== null && cores >= 8 && (mem === null || mem >= 4))
    ) {
      return 'high';
    }
    return 'balanced';
  }

  if (refreshTier === 'promotion') return 'high';

  if (
    (cores !== null && cores <= 2) ||
    (mem !== null && mem <= 3) ||
    (cores !== null && cores <= 4 && mem !== null && mem <= 4) ||
    (cores !== null && cores <= 4 && mem === null && dpr <= 1.5)
  ) {
    return 'low';
  }

  if (
    (cores !== null && cores >= 8 && (mem === null || mem >= 8)) ||
    (cores !== null && cores >= 6 && mem !== null && mem >= 8) ||
    (family === 'ios' && dpr >= 2 && (cores === null || cores >= 6)) ||
    (family === 'android' && dpr >= 2 && cores !== null && cores >= 8 && (mem === null || mem >= 4))
  ) {
    return 'high';
  }

  return 'balanced';
}

export function resolveStartupDevicePerfTier({
  hardwareConcurrency = (typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency))
    ? navigator.hardwareConcurrency
    : null,
  deviceMemory = (typeof navigator !== 'undefined' && Number.isFinite(navigator.deviceMemory))
    ? navigator.deviceMemory
    : null,
  deviceDpr = (typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio))
    ? window.devicePixelRatio
    : 1,
  family = null
} = {}) {
  return classifyDevicePerfTier({
    hardwareConcurrency,
    deviceMemory,
    deviceDpr,
    family
  });
}

/**
 * Restituisce i parametri operativi di rendering per TileCache e compositor
 * unificato su viewport calibrati sulla fascia hardware rilevata all'avvio.
 */
export function getTierPipelineConfig({
  perfTier = 'balanced',
  deviceDpr = 1,
  isIOS = false,
  isAndroid = false,
  isPhone = false
} = {}) {
  const safeDpr = Math.max(1, Number.isFinite(deviceDpr) ? deviceDpr : 1);
  const mobileCompact = isIOS || isAndroid;

  if (perfTier === 'low') {
    return {
      perfTier: 'low',
      basePageDpr: Math.min(safeDpr, 1.5),
      maxOverlayDpr: isIOS ? Math.min(safeDpr, 1.25) : (isAndroid ? Math.min(safeDpr, 1.25) : Math.min(safeDpr, 1.5)),
      tileBudget: mobileCompact
        ? { maxEntries: 100, maxPixels: 12_000_000 }
        : { maxEntries: 130, maxPixels: 14_000_000 },
      viewportMaxPixels: isAndroid ? (isPhone ? 2_000_000 : 2_800_000) : 3_600_000,
      maxTileDpr: 3.0,
      prewarmAdjacentPages: false
    };
  }

  if (perfTier === 'high') {
    return {
      perfTier: 'high',
      basePageDpr: Math.min(safeDpr, isAndroid && isPhone ? 2.5 : 3.0),
      maxOverlayDpr: isIOS ? Math.min(safeDpr, 2.0) : (isAndroid ? Math.min(safeDpr, 2.0) : Math.min(safeDpr, 2.0)),
      tileBudget: isIOS
        ? { maxEntries: 200, maxPixels: 22_000_000 }
        : (isAndroid
            ? { maxEntries: 220, maxPixels: 24_000_000 }
            : { maxEntries: 380, maxPixels: 48_000_000 }),
      viewportMaxPixels: isIOS
        ? 4_200_000
        : (isAndroid ? (isPhone ? 2_600_000 : 3_600_000) : 5_000_000),
      maxTileDpr: isAndroid ? 3.5 : 4.5,
      prewarmAdjacentPages: !isAndroid
    };
  }

  return {
    perfTier: 'balanced',
    basePageDpr: Math.min(safeDpr, 2.5),
    maxOverlayDpr: isIOS ? Math.min(safeDpr, 1.75) : (isAndroid ? Math.min(safeDpr, 1.75) : Math.min(safeDpr, 2.0)),
    tileBudget: isIOS
      ? { maxEntries: 160, maxPixels: 18_000_000 }
      : (isAndroid
          ? { maxEntries: 170, maxPixels: 18_000_000 }
          : { maxEntries: 240, maxPixels: 32_000_000 }),
    viewportMaxPixels: isAndroid ? (isPhone ? 2_400_000 : 3_200_000) : 4_000_000,
    maxTileDpr: isAndroid && isPhone ? 3.0 : 3.5,
    prewarmAdjacentPages: false
  };
}

/**
 * Classifica la risoluzione di quantizzazione della pressione in base al passo
 * minimo osservato tra campioni consecutivi (`pressureStepMin`).
 * - `'none'`: stilo a pressione costante (`hasDynamicPressure === false`)
 * - `'high'`: >= 1024..4096+ livelli nativi (`step <= 0.0022`)
 * - `'medium'`: ~512 livelli (`0.0022 < step <= 0.0034`)
 * - `'low'`: <= 256 livelli (`step > 0.0034` confermato su >= 12 delta)
 */
export function classifyPressureResolution({
  hasDynamicPressure = null,
  pressureStepMin = null,
  deltaCount = 0,
  fineStepCount = 0
} = {}) {
  if (hasDynamicPressure === false) {
    return { tier: 'none', estimatedLevels: 1 };
  }
  if (hasDynamicPressure !== true || !Number.isFinite(pressureStepMin) || pressureStepMin <= 0) {
    return { tier: 'unknown', estimatedLevels: null };
  }

  const estimatedLevels = Math.min(
    8192,
    Math.max(16, Math.round(1 / Math.max(pressureStepMin, 1 / 8192)))
  );

  if (pressureStepMin <= 0.0016 && (fineStepCount >= 2 || deltaCount >= 4)) {
    return { tier: 'high', estimatedLevels };
  }
  if (pressureStepMin <= 0.0022 && deltaCount >= 6) {
    return { tier: 'high', estimatedLevels };
  }
  if (pressureStepMin <= 0.0034 && deltaCount >= 6) {
    return { tier: 'medium', estimatedLevels };
  }
  if (deltaCount >= 12 && pressureStepMin > 0.0034) {
    return { tier: 'low', estimatedLevels };
  }
  return { tier: 'unknown', estimatedLevels };
}

/**
 * Crea un tracker leggero e puro della telemetria penna/display durante la sessione.
 * Usa buffer circolari preallocati (zero `.shift()`, zero allocazioni nel hot path)
 * e ricalcola `_cachedSnapshot` in modo throttled/piggyback ogni `refreshInterval`
 * campioni (default 14) o ai confini `pointerdown`/`pointerup`, evitando ordinamenti
 * e allocazioni a 60–240 Hz su ogni `pointermove` o tick `rAF`.
 */
export function createPenCapabilityTracker({ maxSamples = 64, refreshInterval = 14, perfTier = null, getPerfTier = null } = {}) {
  const cap = Math.max(1, maxSamples | 0);
  const refreshStep = Math.max(1, refreshInterval | 0);
  const pointerDtRing = _createFloatRing(cap);
  const frameDtRing = _createFloatRing(cap);
  const _sortScratch = new Float64Array(cap);
  const _startupPerfTier = (perfTier === 'low' || perfTier === 'balanced' || perfTier === 'high')
    ? perfTier
    : resolveStartupDevicePerfTier();

  let lastPointerTs = 0;
  let lastPointerId = null;
  let hoverSupported = false;
  let hasTilt = false;
  let totalPenSamples = 0;
  let penMovesSinceDown = 0;

  let pMin = Infinity;
  let pMax = -Infinity;
  let prevActivePressure = null;
  let prevActivePointerId = null;
  let minPressureStep = Infinity;
  let pressureDeltaCount = 0;
  let fineStepCount = 0;

  let _dirty = false;
  let _forceRefresh = false;
  let _samplesSinceRefresh = 0;
  let _cachedSnapshot = null;

  function recordFrameInterval(dtMs) {
    if (!Number.isFinite(dtMs) || dtMs < 2 || dtMs > 45) return;
    _ringPush(frameDtRing, dtMs);
    _dirty = true;
    _samplesSinceRefresh++;
    if (frameDtRing.count <= 3 && (_cachedSnapshot === null || _cachedSnapshot.frameMedianDtMs === null)) {
      _forceRefresh = true;
    }
  }

  function _recordSingleEvent(ev, isCoalesced = false) {
    if (!ev) return;
    const pType = ev.pointerType;
    if (pType !== 'pen' && pType !== 'eraser') return;

    let changed = false;

    const ts = Number.isFinite(ev.timeStamp) ? ev.timeStamp : 0;
    const pid = ev.pointerId ?? null;
    if (!isCoalesced) {
      if (ts > 0 && lastPointerTs > 0 && pid === lastPointerId) {
        const dt = ts - lastPointerTs;
        if (dt >= 1.5 && dt <= 45) {
          _ringPush(pointerDtRing, dt);
          changed = true;
        }
      }
      if (ts > 0) {
        lastPointerTs = ts;
        lastPointerId = pid;
      }
    }

    const rawP = Number.isFinite(ev.pressure) ? ev.pressure : 0;
    const buttons = typeof ev.buttons === 'number' ? ev.buttons : 0;

    // Hover penna reale: solo pointermove fuori contatto (mai pointerup)
    if ((!ev.type || ev.type === 'pointermove') && !isCoalesced && buttons === 0 && rawP <= 0) {
      if (!hoverSupported) {
        hoverSupported = true;
        _forceRefresh = true;
        changed = true;
      }
      prevActivePressure = null;
    }

    if ((buttons > 0 || rawP > 0) && rawP > 0) {
      totalPenSamples++;
      penMovesSinceDown++;
      changed = true;
      if (rawP < pMin) pMin = rawP;
      if (rawP > pMax) pMax = rawP;

      if (prevActivePressure !== null && pid === prevActivePointerId) {
        const dp = Math.abs(rawP - prevActivePressure);
        if (dp >= 1e-5 && dp <= 0.35) {
          pressureDeltaCount++;
          if (dp < minPressureStep) minPressureStep = dp;
          if (dp <= 0.0020) fineStepCount++;
        }
      }
      prevActivePressure = rawP;
      prevActivePointerId = pid;
    }

    if (!hasTilt) {
      const tx = Number.isFinite(ev.tiltX) ? ev.tiltX : 0;
      const ty = Number.isFinite(ev.tiltY) ? ev.tiltY : 0;
      const hasAlt = Number.isFinite(ev.altitudeAngle) && ev.altitudeAngle >= 0 && ev.altitudeAngle < Math.PI / 2 - 0.02;
      if (Math.abs(tx) > 0.5 || Math.abs(ty) > 0.5 || hasAlt) {
        hasTilt = true;
        _forceRefresh = true;
        changed = true;
      }
    }

    if (changed) {
      _dirty = true;
      _samplesSinceRefresh++;
    }
  }

  function recordPointerEvent(e) {
    if (!e) return _cachedSnapshot;
    const pType = e.pointerType;
    if (pType !== 'pen' && pType !== 'eraser') return _cachedSnapshot;

    const isDown = e.type === 'pointerdown';
    const isUp = e.type === 'pointerup' || e.type === 'pointercancel';
    if (isDown) {
      if (penMovesSinceDown !== 0) {
        penMovesSinceDown = 0;
        _dirty = true;
      }
      prevActivePressure = null;
    } else if (isUp) {
      prevActivePressure = null;
    }

    if (typeof e.getCoalescedEvents === 'function') {
      const coalesced = e.getCoalescedEvents();
      if (Array.isArray(coalesced) && coalesced.length > 0) {
        for (let i = 0; i < coalesced.length; i++) {
          _recordSingleEvent(coalesced[i], i < coalesced.length - 1);
        }
        if ((isDown || isUp) && (_dirty || _forceRefresh || !_cachedSnapshot)) {
          _forceRefresh = true;
          return getSnapshot();
        }
        return _cachedSnapshot;
      }
    }
    _recordSingleEvent(e, false);
    if ((isDown || isUp) && (_dirty || _forceRefresh || !_cachedSnapshot)) {
      _forceRefresh = true;
      return getSnapshot();
    }
    return _cachedSnapshot;
  }

  function _rebuildSnapshot() {
    const pointerMedian = _ringMedian(pointerDtRing, _sortScratch);
    const frameMedian = _ringMedian(frameDtRing, _sortScratch);
    // Preferiamo i frame rAF per distinguere schermo 60Hz vs 120Hz; in assenza usiamo pointer dt
    const refDt = frameMedian ?? pointerMedian ?? null;
    const refreshTier = classifyRefreshTier(refDt);
    const estimatedHz = refDt ? Math.round(1000 / refDt) : null;

    const spread = (Number.isFinite(pMin) && Number.isFinite(pMax) && pMax >= pMin)
      ? (pMax - pMin)
      : 0;

    // Se abbiamo raccolto >= 14 campioni attivi con valore sostanzialmente costante (>= 0.20 e spread < 0.0025),
    // lo stilo (es. Apple Pencil USB-C / stilo capacitivo attivo) non ha dinamica di pressione.
    // Pressioni leggere reali (< 0.18) con micro-variazioni (>= 0.002) restano invece dinamiche.
    let hasDynamicPressure = null;
    if (totalPenSamples >= 4 && (spread >= 0.015 || (pMin < 0.18 && spread >= 0.002))) {
      hasDynamicPressure = true;
    } else if (totalPenSamples >= 14 && spread < 0.0025 && pMin >= 0.20) {
      hasDynamicPressure = false;
    }

    const pressureStepMin = Number.isFinite(minPressureStep) ? minPressureStep : null;
    const resInfo = classifyPressureResolution({
      hasDynamicPressure,
      pressureStepMin,
      deltaCount: pressureDeltaCount,
      fineStepCount
    });
    const dynamicTier = typeof getPerfTier === 'function' ? getPerfTier() : null;
    const perfTier = (dynamicTier === 'low' || dynamicTier === 'balanced' || dynamicTier === 'high')
      ? dynamicTier
      : _startupPerfTier;

    _cachedSnapshot = {
      refreshTier,
      perfTier,
      estimatedHz,
      pointerMedianDtMs: pointerMedian,
      frameMedianDtMs: frameMedian,
      hoverSupported,
      hasDynamicPressure,
      pressureMin: Number.isFinite(pMin) ? pMin : null,
      pressureMax: Number.isFinite(pMax) ? pMax : null,
      pressureSpread: spread,
      pressureStepMin,
      estimatedPressureLevels: resInfo.estimatedLevels,
      pressureResolutionTier: resInfo.tier,
      hasTilt,
      sampleCount: totalPenSamples,
      penMovesInStroke: penMovesSinceDown
    };
    _dirty = false;
    _forceRefresh = false;
    _samplesSinceRefresh = 0;
    return _cachedSnapshot;
  }

  function getSnapshot(opts) {
    const force = Boolean(opts && opts.force);
    if (_cachedSnapshot && !_dirty && !force && !_forceRefresh) {
      return _cachedSnapshot;
    }
    if (_cachedSnapshot && !force && !_forceRefresh && _samplesSinceRefresh < refreshStep) {
      return _cachedSnapshot;
    }
    return _rebuildSnapshot();
  }

  function reset() {
    _ringClear(pointerDtRing);
    _ringClear(frameDtRing);
    lastPointerTs = 0;
    lastPointerId = null;
    hoverSupported = false;
    hasTilt = false;
    totalPenSamples = 0;
    penMovesSinceDown = 0;
    pMin = Infinity;
    pMax = -Infinity;
    prevActivePressure = null;
    prevActivePointerId = null;
    minPressureStep = Infinity;
    pressureDeltaCount = 0;
    fineStepCount = 0;
    _dirty = false;
    _forceRefresh = false;
    _samplesSinceRefresh = 0;
    _cachedSnapshot = null;
  }

  return {
    recordFrameInterval,
    recordPointerEvent,
    getSnapshot,
    reset
  };
}

/**
 * Calcola la soglia minima di deduplicazione spaziale coalesced in coordinate pagina,
 * indipendente dallo zoom corrente (così i punti ravvicinati restano coerenti anche facendo
 * zoom-in successivo) e tarata sul tier di refresh del digitalizzatore/schermo.
 */
export function getAdaptiveDedupMinDistPx(profile, {
  refreshTier = 'unknown',
  physicalDensityRatio = null
} = {}) {
  const baseMin = profile?.input?.dedupCoalescedMinDistPx || 0;
  if (baseMin <= 0) return 0;

  const tierFactor = refreshTier === 'promotion' ? 0.54 : 0.66;
  const baseline = Math.max(0.28, Math.min(0.68, baseMin * tierFactor));
  const relPhys = resolveRelativePhysicalDensity(profile?.family || 'desktop', physicalDensityRatio);
  if (relPhys === 1.0) return baseline;
  return Math.round(Math.max(0.24, Math.min(0.92, baseline * relPhys)) * 1000) / 1000;
}

export {
  BASE_CSS_PX_PER_MM,
  getProfileBaselineDensityRatio,
  resolvePhysicalDisplayMetrics,
  resolveRelativePhysicalDensity
};

/**
 * Fonde un campione molto vicino al punto precedente tramite media pesata locale
 * (centroide su x, y, pressure, tiltX, tiltY) riducendo la densità del vettore grezzo
 * senza scegliere arbitrariamente un campione affetto da micro-tremolio.
 */
export function mergeLocalCentroidPoint(target, incoming) {
  if (!target || !incoming) return target;
  const count = Number.isFinite(target._clusterCount) && target._clusterCount >= 1
    ? target._clusterCount
    : 1;
  const nextCount = count + 1;
  const inv = 1 / nextCount;

  target.x = (target.x * count + incoming.x) * inv;
  target.y = (target.y * count + incoming.y) * inv;

  if (!incoming._pressureFallback && target._pressureFallback) {
    target.pressure = incoming.pressure;
    target._pressureFallback = false;
  } else if (Number.isFinite(incoming.pressure) && Number.isFinite(target.pressure)) {
    target.pressure = (target.pressure * count + incoming.pressure) * inv;
  }

  target.tiltX = ((target.tiltX || 0) * count + (incoming.tiltX || 0)) * inv;
  target.tiltY = ((target.tiltY || 0) * count + (incoming.tiltY || 0)) * inv;
  const hasTargetTs = Number.isFinite(target.timeStamp) && target.timeStamp > 0;
  const hasIncomingTs = Number.isFinite(incoming.timeStamp) && incoming.timeStamp > 0;
  if (hasTargetTs && hasIncomingTs) {
    target.timeStamp = (target.timeStamp * count + incoming.timeStamp) * inv;
  } else if (hasIncomingTs) {
    target.timeStamp = incoming.timeStamp;
  }
  target._clusterCount = nextCount;
  return target;
}

/**
 * Aggiorna solo pressione e tilt di `target` tramite media locale senza
 * spostare le coordinate `(x, y)` né alterare `timeStamp`: usato quando un
 * campione ridondante in inversione (`dot < 0`) o micro-rimbalzo va scartato
 * spazialmente senza perdere il segnale dinamico della stilo.
 */
export function mergeLocalAttributesOnly(target, incoming) {
  if (!target || !incoming) return target;
  const count = Number.isFinite(target._attrClusterCount) && target._attrClusterCount >= 1
    ? target._attrClusterCount
    : (Number.isFinite(target._clusterCount) && target._clusterCount >= 1 ? target._clusterCount : 1);
  const nextCount = count + 1;
  const inv = 1 / nextCount;

  if (!incoming._pressureFallback && target._pressureFallback) {
    target.pressure = incoming.pressure;
    target._pressureFallback = false;
  } else if (Number.isFinite(incoming.pressure) && Number.isFinite(target.pressure)) {
    target.pressure = (target.pressure * count + incoming.pressure) * inv;
  }

  target.tiltX = ((target.tiltX || 0) * count + (incoming.tiltX || 0)) * inv;
  target.tiltY = ((target.tiltY || 0) * count + (incoming.tiltY || 0)) * inv;
  target._attrClusterCount = nextCount;
  return target;
}

/**
 * Adatta la risoluzione DPR del canvas di predizione:
 * mantiene `1` su schermi 1x / Android 60Hz, usa il DPR nativo (es. `1.5` su Surface Go 1,
 * fino a `2` su desktop HiDPI) quando usa il dirty-bbox O(1), e attiva `2` su iOS / 120Hz.
 */
export function getAdaptivePredictionDpr(profile, {
  deviceDpr = 1,
  refreshTier = 'unknown'
} = {}) {
  const base = profile?.rendering?.predictionDpr || 1;
  if (base >= 2) return base;
  if (refreshTier === 'promotion' && Number.isFinite(deviceDpr) && deviceDpr >= 1.5) {
    return 2;
  }
  if (profile?.family === 'desktop' && Number.isFinite(deviceDpr) && deviceDpr > 1) {
    return Math.min(2, Math.max(base, Math.round(deviceDpr * 100) / 100));
  }
  return base;
}

/**
 * Adatta la suddivisione poligonale dei segmenti alle reali capacità display e hardware:
 *   - su tutti i dispositivi evita la sovra-suddivisione dei micro-segmenti (`<= 1.0px -> 1`, `<= 2.4px -> <= 2`)
 *   - sui dispositivi di fascia bassa (`perfTier === 'low'`, es. Surface Go 1) riduce il lavoro solo sui micro/corti
 *     mantenendo però suddivisioni sufficienti (fino a 4..7) sui tratti medi e lunghi per distinguere le curve.
 */
export function getAdaptiveSegmentSteps(baseSteps, profile, segLen, smoothness, caps = null) {
  if (baseSteps <= 1 || segLen <= 1.0) return 1;
  const rawAdjusted = profile?.rendering?.adjustSegmentSteps
    ? profile.rendering.adjustSegmentSteps(baseSteps, segLen, smoothness)
    : baseSteps;
  const adjusted = segLen <= 2.4 ? Math.min(rawAdjusted, 2) : rawAdjusted;
  if (caps && caps.perfTier === 'low') {
    if (segLen <= 6.0) return Math.min(adjusted, 3);
    if (segLen <= 14.0) return Math.min(adjusted, 4);
    if (segLen <= 28.0) return Math.min(adjusted, 6);
    return Math.min(adjusted, 7);
  }
  const s = smoothness == null ? 0.5 : smoothness;
  if (caps && caps.refreshTier === 'promotion' && profile?.family !== 'ios' && s > 0.70 && segLen > 34) {
    return Math.max(adjusted, 4);
  }
  return adjusted;
}
