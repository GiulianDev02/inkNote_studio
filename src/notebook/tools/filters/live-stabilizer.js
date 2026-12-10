/**
 * @module notebook/tools/filters/live-stabilizer
 *
 * Logica pura (zero DOM / zero store globale) per il filtro geometrico live XY durante la scrittura:
 *   - 0% (`stabilization < 0.005`): bypass puro 1:1 senza alcun filtro sulle coordinate né lag
 *   - 1..100%: One Euro Filter 2D isotropico O(1) con discretizzazione continua esatta
 *     First-Order Hold (FOH) invariante al refresh rate (60Hz / 120Hz / 240Hz) e deadzone
 *     stazionaria progressiva
 *   - `lazyString=true`: aggiunge un cordino virtuale O(1) modulato dallo slider live con
 *     chiusura dolce guidata dalla velocità allo stacco (`flushTail`)
 *
 * La stabilizzazione live gestisce esclusivamente le coordinate `(x, y)` lasciando invariata
 * la pressione (regolata separatamente in `tools/ink/pen-style.js`). I parametri sono agnostici
 * allo strumento (identici per Penna, Matita e Stilografica).
 */

import { clamp, clamp01 } from '../../../shared/core/helpers.js';
import { getDeviceProfile, resolveRelativePhysicalDensity } from '../../platform/profiles/index.js';

export function getStabilizerParams(
  stabilization = 0.30,
  scale = 1.0,
  platform = 'desktop',
  lazyString = false,
  decoupleZoom = true,
  physicalDensityRatio = null
) {
  const s = clamp01(stabilization == null ? 0.30 : stabilization);
  const vpScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
  const geomScale = decoupleZoom ? 1.0 : vpScale;
  const profile = getDeviceProfile(platform);
  const plat = profile.family;
  const stabCfg = profile.stabilizer;
  const relPhysical = resolveRelativePhysicalDensity(plat, physicalDensityRatio);

  if (s < 0.005) {
    return {
      mode: 'bypass',
      platform: plat,
      s: 0,
      relPhysical,
      minCutoff: Infinity,
      beta: 0,
      fastSlope: 0,
      dCutoff: 1.0,
      cutoffScale: 1.0,
      lazyString: false,
      lazyRadius: 0,
      deadzone: 0.01,
      restDeadzone: 0.01
    };
  }

  // iOS Apple Pencil 120/240Hz resta leggermente più reattivo per lag percettivo minimo sul vetro
  const cutoffScale = plat === 'ios' ? 1.35 : (plat === 'android' ? 1.08 : 1.0);
  const t = clamp01((s - 0.005) / 0.995);

  // Curva unica C-infinito più graduale lungo l'intera corsa (expFrac = t^1.55) con taglio
  // efficace già al 15..35% contro il micro-tremolio a basso zoom e leggibilità al 100%.
  const expFrac = Math.pow(t, 1.55);
  const minCutoff = 52.0 * Math.pow(10.5 / 52.0, expFrac);
  const beta = 1.35 * Math.pow(0.16 / 1.35, expFrac);
  const fastSlope = 0.12 + 0.55 * Math.pow(Math.max(0, 1 - Math.pow(t, 2.2)), 1.6);
  const dCutoff = 9.0 - Math.pow(t, 1.35) * 3.5;

  // Cordino progressivo più dolce e calibrato su millimetri fisici reali (max 3.60 px @ baseline)
  const isLazy = !!lazyString;
  const lazyRadius = isLazy
    ? (((Math.pow(t, 1.35) * 3.60) * relPhysical) / geomScale)
    : 0;

  const baseDeadzone = Math.pow(t, 2.5) * 0.115;
  const profileMinDeadzone = typeof stabCfg.minDeadzonePx === 'function'
    ? stabCfg.minDeadzonePx(s)
    : (stabCfg.minDeadzonePx || 0);
  const deadzone = Math.min(1.35, (Math.max(profileMinDeadzone, baseDeadzone) * relPhysical) / geomScale);

  // Anti-tremolio stazionario con curva Hill spostata verso destra (k = 0.21, exp = 3.2):
  // quasi assente nei bassi valori (1..20%) per non alterare dettagli o stacco 0->1,
  // efficace nella fascia media/alta (50..100%) per bloccare il tremolio a punta ferma.
  const restMax = Math.min(2.6, Math.max(deadzone, ((stabCfg.restDeadzoneMinPx || 1.38) * relPhysical) / geomScale));
  const t32 = Math.pow(t, 3.2);
  const k32 = Math.pow(0.21, 3.2);
  const restHill = clamp01((t32 / (t32 + k32)) * (1 + k32));

  // Modulazione rispetto allo zoom: a zoom basso/100% i micro-tremolii pesano di più rispetto
  // al tratto visibile, quindi il filtro taglia più a fondo a basso zoom e si apre progressivamente
  // in zoom-in (>100%) dove la mano controlla già il dettaglio fine sullo schermo.
  const zoomCutFactor = vpScale < 1.0
    ? clamp(0.45 + 0.55 * vpScale, 0.50, 1.0)
    : (1.0 + 0.35 * Math.min(1.8, vpScale - 1.0));
  const zoomOutRestFloor = vpScale < 0.90 ? clamp(((0.55 * relPhysical) / vpScale) * Math.min(1, t / 0.25), 0, 2.0) : 0;
  const restDeadzone = Math.max(
    deadzone + restHill * Math.max(0, restMax - deadzone),
    zoomOutRestFloor
  );

  return {
    mode: isLazy ? 'lazy-string' : 'one-euro',
    platform: plat,
    s,
    relPhysical,
    minCutoff: minCutoff * cutoffScale * zoomCutFactor,
    beta: beta * cutoffScale * zoomCutFactor,
    fastSlope: fastSlope * cutoffScale * zoomCutFactor,
    dCutoff,
    cutoffScale,
    lazyString: isLazy,
    lazyRadius,
    deadzone,
    restDeadzone
  };
}

/**
 * Sospende la preview predittiva su `.prediction-canvas` solo quando il raggio su schermo
 * del cordino (`lazyRadius * vpScale`) è percettibile (>= 0.35 px), evitando uno scatto
 * di latenza tra `0%` e i bassissimi valori (`1..5%`) quando il cordino è quasi nullo.
 */
export function shouldSuspendPredictionForLazyString(stabilization = 0.30, _scale = 1.0) {
  const s = clamp01(stabilization == null ? 0.30 : stabilization);
  if (s < 0.005) return false;
  const t = clamp01((s - 0.005) / 0.995);
  return (Math.pow(t, 1.35) * 3.60) >= 0.35;
}

/**
 * Crea uno stabilizzatore stateful per un singolo tratto, indipendente dallo strumento.
 * Implementa un One Euro Filter 2D isotropico O(1) con discretizzazione continua esatta
 * First-Order Hold (FOH) su rampa lineare `[prevInput, currInput]`, più cordino virtuale
 * opzionale (`lazyString`) con chiusura dolce guidata dalla velocità (`flushTail`).
 */
export function createStrokeStabilizer(initialPoint = null, {
  platform = 'desktop',
  dtMsHint = null,
  physicalDensityRatio = null
} = {}) {
  const defaultProfile = getDeviceProfile(platform);
  const defaultPlatform = defaultProfile.family;
  const defaultPhysicalDensity = physicalDensityRatio;

  const RING_CAP = 16;
  const ringX = new Float64Array(RING_CAP);
  const ringY = new Float64Array(RING_CAP);
  const ringArc = new Float64Array(RING_CAP);
  let ringHead = -1;
  let ringLen = 0;

  let hasInit = false;
  let cumArc = 0;
  let moveCount = 0;
  let lastRawX = 0;
  let lastRawY = 0;
  let lastInputX = 0;
  let lastInputY = 0;
  let anchorX = 0;
  let anchorY = 0;
  let hasLazyUsed = false;
  let lastFilteredX = 0;
  let lastFilteredY = 0;
  let edx = 0;
  let edy = 0;
  let lastAcceptX = 0;
  let lastAcceptY = 0;
  let lastRawPressure = 0.5;
  let lastTiltX = 0;
  let lastTiltY = 0;
  let lastPointerType = 'pen';
  let lastRawTs = 0;
  let observedDtMs = (Number.isFinite(dtMsHint) && dtMsHint >= 3 && dtMsHint <= 34)
    ? dtMsHint
    : defaultProfile.stabilizer.defaultDtMs;

  const _pushRing = (x, y, arc) => {
    ringHead = (ringHead + 1) % RING_CAP;
    ringX[ringHead] = x;
    ringY[ringHead] = y;
    ringArc[ringHead] = arc;
    if (ringLen < RING_CAP) ringLen++;
  };

  if (initialPoint) {
    hasInit = true;
    const initTs = Number.isFinite(initialPoint.timeStamp) && initialPoint.timeStamp > 0
      ? initialPoint.timeStamp
      : 0;
    cumArc = 0;
    moveCount = 0;
    lastRawX = initialPoint.x;
    lastRawY = initialPoint.y;
    lastInputX = initialPoint.x;
    lastInputY = initialPoint.y;
    anchorX = initialPoint.x;
    anchorY = initialPoint.y;
    lastFilteredX = initialPoint.x;
    lastFilteredY = initialPoint.y;
    edx = 0;
    edy = 0;
    lastAcceptX = initialPoint.x;
    lastAcceptY = initialPoint.y;
    lastRawPressure = initialPoint.pressure != null ? initialPoint.pressure : 0.5;
    lastTiltX = initialPoint.tiltX || 0;
    lastTiltY = initialPoint.tiltY || 0;
    lastPointerType = initialPoint.pointerType || 'pen';
    lastRawTs = initTs;
    _pushRing(initialPoint.x, initialPoint.y, 0);
  }

  const _resolveRawPressure = (rawPoint) => {
    if (rawPoint && !rawPoint._pressureFallback && Number.isFinite(rawPoint.pressure)) {
      lastRawPressure = rawPoint.pressure;
    }
    return lastRawPressure;
  };

  let _cachedCfg = null;
  let _cachedCfgLevel = NaN;
  let _cachedCfgScale = NaN;
  let _cachedCfgPlat = '';
  let _cachedCfgLazy = null;
  let _cachedCfgDecoupleZoom = null;
  let _cachedCfgDensity = undefined;

  const _emitResult = (out, accepted, x, y, pressure, distFromAccepted, dtMs) => {
    if (out) {
      out.accepted = accepted;
      out.x = x;
      out.y = y;
      out.pressure = pressure;
      out.distFromAccepted = distFromAccepted;
      out.dtMs = dtMs;
      return out;
    }
    return { accepted, x, y, pressure, distFromAccepted, dtMs };
  };

  return {

    filterPoint(rawPoint, {
      stabilization,
      smoothing,
      scale = 1.0,
      decoupleZoom = true,
      platform: overridePlat = null,
      lazyString = false,
      diagonalWobbleFilter = true,
      physicalDensityRatio: overrideDensity = undefined,
      out = null
    } = {}) {
      const rawLevel = stabilization !== undefined
        ? stabilization
        : (smoothing !== undefined ? smoothing : 0.30);
      const effLevel = rawLevel == null ? 0.30 : (Number.isFinite(rawLevel) ? rawLevel : 0.30);
      const vpScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
      const isDecouple = decoupleZoom !== false;
      const effPlat = overridePlat || defaultPlatform;
      const isLazy = !!lazyString;
      const effDensity = overrideDensity !== undefined ? overrideDensity : defaultPhysicalDensity;

      let cfg = _cachedCfg;
      if (!cfg ||
          effLevel !== _cachedCfgLevel ||
          vpScale !== _cachedCfgScale ||
          effPlat !== _cachedCfgPlat ||
          isLazy !== _cachedCfgLazy ||
          isDecouple !== _cachedCfgDecoupleZoom ||
          effDensity !== _cachedCfgDensity) {
        cfg = getStabilizerParams(effLevel, vpScale, effPlat, isLazy, isDecouple, effDensity);
        _cachedCfg = cfg;
        _cachedCfgLevel = effLevel;
        _cachedCfgScale = vpScale;
        _cachedCfgPlat = effPlat;
        _cachedCfgLazy = isLazy;
        _cachedCfgDecoupleZoom = isDecouple;
        _cachedCfgDensity = effDensity;
      }
      const ts = Number.isFinite(rawPoint.timeStamp) ? rawPoint.timeStamp : 0;

      if (!hasInit) {
        hasInit = true;
        cumArc = 0;
        moveCount = 0;
        lastRawX = rawPoint.x;
        lastRawY = rawPoint.y;
        lastInputX = rawPoint.x;
        lastInputY = rawPoint.y;
        anchorX = rawPoint.x;
        anchorY = rawPoint.y;
        lastFilteredX = rawPoint.x;
        lastFilteredY = rawPoint.y;
        edx = 0;
        edy = 0;
        lastAcceptX = rawPoint.x;
        lastAcceptY = rawPoint.y;
        lastRawPressure = rawPoint.pressure != null ? rawPoint.pressure : 0.5;
        lastTiltX = rawPoint.tiltX || 0;
        lastTiltY = rawPoint.tiltY || 0;
        lastPointerType = rawPoint.pointerType || 'pen';
        lastRawTs = ts > 0 ? ts : 0;
        _pushRing(rawPoint.x, rawPoint.y, 0);
        return _emitResult(out, true, rawPoint.x, rawPoint.y, lastRawPressure, 0, observedDtMs);
      }

      let rawDtMs;
      if (ts > 0 && lastRawTs > 0) {
        if (ts > lastRawTs) {
          rawDtMs = ts - lastRawTs;
          observedDtMs = observedDtMs * 0.7 + clamp(rawDtMs, 3, 33.34) * 0.3;
        } else {
          rawDtMs = clamp(observedDtMs * 0.5, 2.0, 8.33);
        }
      } else {
        rawDtMs = observedDtMs;
      }
      const effectiveDtMs = clamp(rawDtMs * 0.75 + observedDtMs * 0.25, 2, 48);
      if (ts > 0) {
        lastRawTs = ts;
      }

      lastRawX = rawPoint.x;
      lastRawY = rawPoint.y;
      if (Number.isFinite(rawPoint.tiltX)) lastTiltX = rawPoint.tiltX;
      if (Number.isFinite(rawPoint.tiltY)) lastTiltY = rawPoint.tiltY;
      if (rawPoint.pointerType) lastPointerType = rawPoint.pointerType;

      // Fascia 0 (stabilization=0): tracciamento puro 1:1, ma mantiene attivo il filtro chirurgico
      // contro l'ondulazione diagonale lenta (MPP / N-trig desktop pen) se abilitato.
      if (cfg.mode === 'bypass') {
        const prevInputX0 = lastInputX;
        const prevInputY0 = lastInputY;
        const inputDx0 = rawPoint.x - prevInputX0;
        const inputDy0 = rawPoint.y - prevInputY0;
        const stepInput0 = Math.hypot(inputDx0, inputDy0);
        cumArc += stepInput0;
        lastInputX = rawPoint.x;
        lastInputY = rawPoint.y;
        anchorX = rawPoint.x;
        anchorY = rawPoint.y;
        _pushRing(rawPoint.x, rawPoint.y, cumArc);
        moveCount++;

        const dtSec0 = Math.max(0.002, effectiveDtMs * 0.001);
        const velDtSec0 = rawDtMs > 50 ? clamp(rawDtMs * 0.001, dtSec0, 1.0) : dtSec0;
        const vx0 = (inputDx0 * vpScale) / velDtSec0;
        const vy0 = (inputDy0 * vpScale) / velDtSec0;
        if (moveCount === 1) {
          edx = vx0;
          edy = vy0;
        } else {
          const alphaD0 = 1 - Math.exp(-velDtSec0 * 2 * Math.PI * 7.5);
          edx += (vx0 - edx) * alphaD0;
          edy += (vy0 - edy) * alphaD0;
        }

        const passPressure = _resolveRawPressure(rawPoint);
        let outX = rawPoint.x;
        let outY = rawPoint.y;

        if (
          diagonalWobbleFilter !== false &&
          effPlat === 'desktop' &&
          lastPointerType === 'pen' &&
          moveCount >= 3
        ) {
          const speedPhys0 = Math.hypot(edx, edy) / (cfg.relPhysical || 1.0);
          if (speedPhys0 >= 4.0 && speedPhys0 < 210.0) {
            let dirX = edx;
            let dirY = edy;
            if (ringLen >= 4) {
              const spanOff = Math.min(ringLen - 1, 6);
              const spanSlot = (ringHead - spanOff + RING_CAP) % RING_CAP;
              const cdx = rawPoint.x - ringX[spanSlot];
              const cdy = rawPoint.y - ringY[spanSlot];
              if (cdx * cdx + cdy * cdy > 1.0) {
                dirX = cdx;
                dirY = cdy;
              }
            }
            const dNormSq = dirX * dirX + dirY * dirY;
            if (dNormSq > 1e-6) {
              const diagRatio = (2 * Math.abs(dirX * dirY)) / dNormSq;
              if (diagRatio > 0.28) {
                const diagWeight = Math.pow((diagRatio - 0.28) / 0.72, 1.15);
                const slowBand = clamp01(1 - Math.max(0, speedPhys0 - 75) / 135);
                const blend0 = clamp01(diagWeight * slowBand * 0.90);
                if (blend0 > 1e-4) {
                  const targetFc0 = 15.0 + 0.035 * speedPhys0;
                  const a0 = dtSec0 * 2 * Math.PI * targetFc0;
                  const e0 = Math.exp(-a0);
                  const phi0 = a0 < 1e-4 ? (1 - 0.5 * a0 + (a0 * a0) / 6) : ((1 - e0) / a0);
                  const fx = e0 * lastFilteredX + (1 - phi0) * rawPoint.x + (phi0 - e0) * prevInputX0;
                  const fy = e0 * lastFilteredY + (1 - phi0) * rawPoint.y + (phi0 - e0) * prevInputY0;
                  const candX = rawPoint.x + (fx - rawPoint.x) * blend0;
                  const candY = rawPoint.y + (fy - rawPoint.y) * blend0;
                  const maxShift0 = (0.65 * (cfg.relPhysical || 1.0)) / vpScale;
                  const sdx = candX - rawPoint.x;
                  const sdy = candY - rawPoint.y;
                  const smag = Math.hypot(sdx, sdy);
                  if (smag > maxShift0 && smag > 1e-6) {
                    const k0 = maxShift0 / smag;
                    outX = rawPoint.x + sdx * k0;
                    outY = rawPoint.y + sdy * k0;
                  } else {
                    outX = candX;
                    outY = candY;
                  }
                }
              }
            }
          }
        }

        lastFilteredX = outX;
        lastFilteredY = outY;

        const dist = Math.hypot(outX - lastAcceptX, outY - lastAcceptY);
        if (dist < cfg.deadzone) {
          return _emitResult(out, false, lastAcceptX, lastAcceptY, passPressure, dist, effectiveDtMs);
        }
        lastAcceptX = outX;
        lastAcceptY = outY;
        return _emitResult(out, true, outX, outY, passPressure, dist, effectiveDtMs);
      }

      // Effetto cordino (Lazy String) opzionale: trattiene la traccia finché la penna
      // resta dentro il cerchio di raggio `lazyRadius`, poi tira il capo lungo la corda tesa.
      let inputX = rawPoint.x;
      let inputY = rawPoint.y;
      if (cfg.lazyRadius > 0) {
        hasLazyUsed = true;
        const adx = rawPoint.x - anchorX;
        const ady = rawPoint.y - anchorY;
        const ad = Math.hypot(adx, ady);
        if (ad <= cfg.lazyRadius) {
          const slackDtSec = clamp((Number.isFinite(rawDtMs) ? rawDtMs : effectiveDtMs) * 0.001, 0.002, 1.0);
          const alphaDecay = 1 - Math.exp(-slackDtSec * 2 * Math.PI * cfg.dCutoff);
          edx *= (1 - alphaDecay);
          edy *= (1 - alphaDecay);
          const passPressure = _resolveRawPressure(rawPoint);
          return _emitResult(out, false, lastAcceptX, lastAcceptY, passPressure, 0, effectiveDtMs);
        }
        inputX = rawPoint.x - (adx / ad) * cfg.lazyRadius;
        inputY = rawPoint.y - (ady / ad) * cfg.lazyRadius;
        anchorX = inputX;
        anchorY = inputY;
      }

      const prevInputX = lastInputX;
      const prevInputY = lastInputY;
      const inputDx = inputX - prevInputX;
      const inputDy = inputY - prevInputY;
      const stepInput = Math.hypot(inputDx, inputDy);
      cumArc += stepInput;
      lastInputX = inputX;
      lastInputY = inputY;
      _pushRing(inputX, inputY, cumArc);
      moveCount++;

      // Valuta progressione curva su span fisico minimo (indipendente dagli Hz del digitizer)
      const minLegArc = Math.max(0.45, cfg.deadzone * 0.9);
      let midSlot = -1;
      let farSlot = -1;
      for (let off = 1; off < ringLen; off++) {
        const slot = (ringHead - off + RING_CAP) % RING_CAP;
        if (midSlot < 0) {
          if (cumArc - ringArc[slot] >= minLegArc) {
            midSlot = slot;
          }
        } else if (ringArc[midSlot] - ringArc[slot] >= minLegArc) {
          farSlot = slot;
          break;
        }
      }
      if (midSlot < 0 && ringLen >= 2) midSlot = (ringHead - 1 + RING_CAP) % RING_CAP;
      if (farSlot < 0 && ringLen >= 3) {
        const oldestSlot = (ringHead - (ringLen - 1) + RING_CAP) % RING_CAP;
        if (midSlot !== oldestSlot) {
          farSlot = oldestSlot;
        } else {
          midSlot = (ringHead - 1 + RING_CAP) % RING_CAP;
          farSlot = oldestSlot;
        }
      }

      const distInput = Math.hypot(inputX - lastAcceptX, inputY - lastAcceptY);
      let isProgressiveCurve = false;
      if (midSlot >= 0 && farSlot >= 0 && midSlot !== farSlot) {
        const v1x = ringX[midSlot] - ringX[farSlot];
        const v1y = ringY[midSlot] - ringY[farSlot];
        const v2x = inputX - ringX[midSlot];
        const v2y = inputY - ringY[midSlot];
        const span2 = Math.hypot(inputX - ringX[farSlot], inputY - ringY[farSlot]);
        isProgressiveCurve = (v1x * v2x + v1y * v2y > 0) &&
          span2 >= Math.max(0.75, cfg.deadzone * 1.8);
      }
      const isResting = cfg.lazyRadius > 0
        ? false
        : (!isProgressiveCurve && distInput < cfg.restDeadzone);

      const dtSec = Math.max(0.002, effectiveDtMs * 0.001);
      const velDtSec = rawDtMs > 50 ? clamp(rawDtMs * 0.001, dtSec, 1.0) : dtSec;
      const velScale = vpScale;
      const vx = (inputDx * velScale) / velDtSec;
      const vy = (inputDy * velScale) / velDtSec;

      if (moveCount === 1) {
        edx = vx;
        edy = vy;
      } else {
        const alphaD = 1 - Math.exp(-velDtSec * 2 * Math.PI * cfg.dCutoff);
        edx += (vx - edx) * alphaD;
        edy += (vy - edy) * alphaD;
      }

      const speedScreenPxS = Math.hypot(edx, edy);
      const speedPhysPxS = speedScreenPxS / (cfg.relPhysical || 1.0);
      let fc = cfg.minCutoff + cfg.beta * speedPhysPxS + (cfg.fastSlope || 0) * Math.max(0, speedPhysPxS - 140);

      // Riduzione opzionale dell'ondulazione diagonale lenta (MPP / N-trig su Windows / Surface):
      // attenua selettivamente (in scala logaritmica) la frequenza di taglio lungo le diagonali
      // a bassa/media velocità, lasciando inalterati tratti orizzontali/verticali, archi rapidi e iOS/Android.
      if (
        diagonalWobbleFilter !== false &&
        effPlat === 'desktop' &&
        lastPointerType === 'pen' &&
        speedPhysPxS >= 6.0 &&
        speedPhysPxS < 240.0
      ) {
        let dirX = edx;
        let dirY = edy;
        if (ringLen >= 4) {
          const spanOff = Math.min(ringLen - 1, 6);
          const spanSlot = (ringHead - spanOff + RING_CAP) % RING_CAP;
          const cdx = inputX - ringX[spanSlot];
          const cdy = inputY - ringY[spanSlot];
          if (cdx * cdx + cdy * cdy > 1.0) {
            dirX = cdx;
            dirY = cdy;
          }
        }
        const dNormSq = dirX * dirX + dirY * dirY;
        if (dNormSq > 1e-6) {
          const diagRatio = (2 * Math.abs(dirX * dirY)) / dNormSq;
          if (diagRatio > 0.25) {
            const diagWeight = Math.pow((diagRatio - 0.25) / 0.75, 1.15);
            const slowBand = clamp01(1 - Math.max(0, speedPhysPxS - 90) / 150);
            const stabRamp = 0.55 + 0.45 * Math.min(1, cfg.s / 0.20);
            const blendToDiag = clamp01(diagWeight * slowBand * (0.86 + 0.12 * clamp01(cfg.s)) * stabRamp);
            const targetDiagFc = (10.5 - 4.5 * clamp01(cfg.s)) + 0.025 * speedPhysPxS;
            if (fc > targetDiagFc && blendToDiag > 1e-4) {
              fc = fc * Math.pow(targetDiagFc / fc, blendToDiag);
            }
          }
        }
      }

      const a = dtSec * 2 * Math.PI * fc;
      const e = Math.exp(-a);
      const phi = a < 1e-4 ? (1 - 0.5 * a + (a * a) / 6) : ((1 - e) / a);

      // Soluzione analitica First-Order Hold (FOH)
      const filteredX = e * lastFilteredX + (1 - phi) * inputX + (phi - e) * prevInputX;
      const filteredY = e * lastFilteredY + (1 - phi) * inputY + (phi - e) * prevInputY;

      const passPressure = _resolveRawPressure(rawPoint);

      // Mantieni l'avanzamento filtrato continuo anche durante isResting per evitare
      // lo scatto all'indietro verso p0 al momento dello sblocco direzionale.
      lastFilteredX = filteredX;
      lastFilteredY = filteredY;

      if (isResting) {
        return _emitResult(out, false, filteredX, filteredY, passPressure, distInput, effectiveDtMs);
      }

      const dist = Math.hypot(filteredX - lastAcceptX, filteredY - lastAcceptY);
      if (dist < cfg.deadzone) {
        return _emitResult(out, false, filteredX, filteredY, passPressure, dist, effectiveDtMs);
      }

      lastAcceptX = filteredX;
      lastAcceptY = filteredY;

      return _emitResult(out, true, filteredX, filteredY, passPressure, dist, effectiveDtMs);
    },

    /**
     * Completa dolcemente al sollevamento dello stilo (`pointerup`) l'eventuale coda residua
     * lasciata dal cordino (`lazyString`), modulando il recupero sulla velocità d'uscita:
     *   - stacco lento/fermo (<= 35 px/s) -> nessuno scatto sulla punta
     *   - stacco fluido/veloce -> arco quadratico tangente in 2–5 punti verso `lastRaw`
     */
    flushTail({
      lazyString = false,
      stabilization = 0.30,
      scale = 1.0,
      decoupleZoom = true,
      speedPx = 0,
      prevPoint = null,
      lastPressure = null,
      physicalDensityRatio: overrideDensity = undefined
    } = {}) {
      if (!hasInit || !hasLazyUsed || !lazyString || stabilization < 0.005) return [];
      const relPhys = resolveRelativePhysicalDensity(
        defaultPlatform,
        overrideDensity !== undefined ? overrideDensity : defaultPhysicalDensity
      );
      const gx = lastRawX - lastAcceptX;
      const gy = lastRawY - lastAcceptY;
      const gapLen = Math.hypot(gx, gy);
      if (gapLen < 1.25 * relPhys) return [];

      const vpScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
      const velScale = decoupleZoom !== false ? 1.0 : vpScale;
      const speedFromCord = Math.hypot(edx, edy);
      const speedFromEma = (Number.isFinite(speedPx) ? speedPx : 0) * 60 * velScale;
      const vScreen = moveCount >= 2 ? speedFromCord : Math.max(speedFromCord, speedFromEma);
      const vPhys = vScreen / relPhys;
      if (vPhys <= 35) return [];

      let tx = gx / gapLen;
      let ty = gy / gapLen;
      if (prevPoint) {
        const dx = lastAcceptX - prevPoint.x;
        const dy = lastAcceptY - prevPoint.y;
        const tLen = Math.hypot(dx, dy);
        if (tLen > 0.5) {
          const ux = dx / tLen;
          const uy = dy / tLen;
          const dot = ux * tx + uy * ty;
          if (dot < -0.15) return [];
          tx = ux * 0.65 + tx * 0.35;
          ty = uy * 0.65 + ty * 0.35;
          const blendLen = Math.hypot(tx, ty) || 1;
          tx /= blendLen;
          ty /= blendLen;
        }
      }

      const catchRatio = clamp((vPhys - 35) / 280, 0.15, 1.0);
      const reach = gapLen * catchRatio;
      const p0x = lastAcceptX;
      const p0y = lastAcceptY;
      const p2x = p0x + (gx / gapLen) * reach;
      const p2y = p0y + (gy / gapLen) * reach;
      const p1x = p0x + tx * (reach * 0.45);
      const p1y = p0y + ty * (reach * 0.45);

      const steps = Math.max(2, Math.min(5, Math.ceil(reach / (3.5 * relPhys))));
      const out = [];
      const baseSpeed = Number.isFinite(speedPx) ? speedPx : (vScreen / (60 * velScale));
      const basePressure = Number.isFinite(lastPressure) ? lastPressure : lastRawPressure;
      for (let k = 1; k <= steps; k++) {
        const u = k / steps;
        const inv = 1 - u;
        out.push({
          x: inv * inv * p0x + 2 * inv * u * p1x + u * u * p2x,
          y: inv * inv * p0y + 2 * inv * u * p1y + u * u * p2y,
          pressure: clamp(basePressure * (1 - 0.14 * catchRatio * u), 0.005, 1.0),
          tiltX: lastTiltX,
          tiltY: lastTiltY,
          speed: baseSpeed * (1 - 0.12 * u),
          pointerType: lastPointerType
        });
      }
      lastAcceptX = p2x;
      lastAcceptY = p2y;
      return out;
    }
  };
}
