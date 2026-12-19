/**
 * @module notebook/tools/filters/position-modeler
 *
 * Stabilizzatore live autonomo basato su modello fisico massa-molla criticamente
 * smorzato (zeta = 1), ispirato al PositionModeler di Google Ink (`ink-stroke-modeler`).
 * Completamente indipendente da One Euro 2D (`live-stabilizer.js`): gestisce in proprio
 * calcolo `dtMs`, deadzone sub-pixel, guardia spigoli scalata sulla densità fisica e
 * convergenza finale allo stacco (`flushTail`).
 *
 * Usa la soluzione analitica esatta per qualsiasi `dtMs`:
 *   x(t) = target + (d0 + c0 * t) * e^(-w*t)
 *   v(t) = (v0 - w * c0 * t) * e^(-w*t)
 * dove `w = 2*PI*naturalFreqHz` e `c0 = v0 + w * d0`.
 * Garantisce assenza di overshoot e invarianza tra 60 Hz, 120 Hz e 240 Hz.
 */

import { clamp, clamp01, fastHypot } from '../../../shared/core/helpers.js';
import { getDeviceProfile, resolveRelativePhysicalDensity } from '../../platform/profiles/index.js';

export function resolveSpringNaturalFreqHz(stabilization = 0.30) {
  const s = clamp01(stabilization == null ? 0.30 : stabilization);
  // 42 Hz (molto reattivo) -> 11 Hz (molto fluido) con curva dolce
  const expFrac = Math.pow(s, 1.15);
  return 42.0 * Math.pow(11.0 / 42.0, expFrac);
}

const _emitFilterResult = (out, accepted, x, y, pressure, distFromAccepted, dtMs) => {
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

export function createPositionModeler(initialPoint, {
  platform = 'desktop',
  dtMsHint = 16.67,
  physicalDensityRatio = null
} = {}) {
  const defaultProfile = getDeviceProfile(platform);
  const defaultPlatform = defaultProfile.family;
  const defaultPhysicalDensity = physicalDensityRatio;

  const hasInitialPoint = Boolean(initialPoint);
  const initX = Number.isFinite(initialPoint?.x) ? initialPoint.x : 0;
  const initY = Number.isFinite(initialPoint?.y) ? initialPoint.y : 0;
  const initTs = Number.isFinite(initialPoint?.timeStamp) && initialPoint.timeStamp > 0
    ? initialPoint.timeStamp
    : 0;
  const defaultDtMs = (Number.isFinite(dtMsHint) && dtMsHint >= 2 && dtMsHint <= 48)
    ? dtMsHint
    : (defaultProfile.stabilizer?.defaultDtMs || 16.67);

  let _hasInit = hasInitialPoint;
  let _x = initX;
  let _y = initY;
  let _vx = 0;
  let _vy = 0;
  let _lastTargetX = initX;
  let _lastTargetY = initY;
  let _lastAcceptX = initX;
  let _lastAcceptY = initY;
  let _lastRawPressure = initialPoint?.pressure != null ? initialPoint.pressure : 0.5;
  let _lastTiltX = initialPoint?.tiltX || 0;
  let _lastTiltY = initialPoint?.tiltY || 0;
  let _lastTwist = (Number.isFinite(initialPoint?.twist) && initialPoint.twist !== 0) ? initialPoint.twist : 0;
  let _lastPointerType = initialPoint?.pointerType || 'pen';
  let _lastTs = initTs;
  let _observedDtMs = defaultDtMs;
  let _hasDir = false;
  let _dirX = 0;
  let _dirY = 0;
  let _moveCount = 0;

  function _resolveRawPressure(rawPoint) {
    if (rawPoint && !rawPoint._pressureFallback && Number.isFinite(rawPoint.pressure)) {
      _lastRawPressure = rawPoint.pressure;
    }
    return _lastRawPressure;
  }

  function _stepSpringAnalytical(tx, ty, dtSec, omega) {
    const e = Math.exp(-omega * dtSec);
    const dx = _x - tx;
    const dy = _y - ty;
    const cx = _vx + omega * dx;
    const cy = _vy + omega * dy;
    _x = tx + (dx + cx * dtSec) * e;
    _y = ty + (dy + cy * dtSec) * e;
    _vx = (_vx - omega * cx * dtSec) * e;
    _vy = (_vy - omega * cy * dtSec) * e;
  }

  function _advanceDtMs(ts, explicitDtMs) {
    let rawDtMs;
    if (Number.isFinite(explicitDtMs) && explicitDtMs > 0) {
      rawDtMs = explicitDtMs;
      _observedDtMs = _observedDtMs * 0.7 + clamp(rawDtMs, 3, 33.34) * 0.3;
      if (ts > 0) _lastTs = ts;
      return clamp(rawDtMs, 1, 64);
    }
    if (ts > 0 && _lastTs > 0) {
      if (ts > _lastTs) {
        rawDtMs = ts - _lastTs;
        _observedDtMs = _observedDtMs * 0.7 + clamp(rawDtMs, 3, 33.34) * 0.3;
      } else {
        rawDtMs = clamp(_observedDtMs * 0.5, 2.0, 8.33);
      }
    } else {
      rawDtMs = _observedDtMs;
    }
    if (ts > 0) _lastTs = ts;
    return clamp(rawDtMs * 0.75 + _observedDtMs * 0.25, 2, 48);
  }

  return {
    reset(pt) {
      _hasInit = Boolean(pt);
      _x = Number.isFinite(pt?.x) ? pt.x : 0;
      _y = Number.isFinite(pt?.y) ? pt.y : 0;
      _vx = 0;
      _vy = 0;
      _lastTargetX = _x;
      _lastTargetY = _y;
      _lastAcceptX = _x;
      _lastAcceptY = _y;
      _lastRawPressure = pt?.pressure != null ? pt.pressure : 0.5;
      _lastTiltX = pt?.tiltX || 0;
      _lastTiltY = pt?.tiltY || 0;
      _lastTwist = (Number.isFinite(pt?.twist) && pt.twist !== 0) ? pt.twist : 0;
      _lastPointerType = pt?.pointerType || 'pen';
      _lastTs = Number.isFinite(pt?.timeStamp) && pt.timeStamp > 0 ? pt.timeStamp : 0;
      _observedDtMs = defaultDtMs;
      _hasDir = false;
      _dirX = 0;
      _dirY = 0;
      _moveCount = 0;
    },

    update(targetPoint, {
      enabled = true,
      stabilization = 0.30,
      dtMs = null,
      scale = 1.0,
      decoupleZoom = true,
      platform: overridePlat = null,
      physicalDensityRatio: overrideDensity = undefined,
      out = null
    } = {}) {
      const tx = Number.isFinite(targetPoint?.x) ? targetPoint.x : _lastTargetX;
      const ty = Number.isFinite(targetPoint?.y) ? targetPoint.y : _lastTargetY;
      const ts = Number.isFinite(targetPoint?.timeStamp) && targetPoint.timeStamp > 0
        ? targetPoint.timeStamp
        : 0;
      const stepDtMs = _advanceDtMs(ts, dtMs);
      const vpScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
      const geomScale = decoupleZoom !== false ? vpScale : 1.0;
      const relPhys = resolveRelativePhysicalDensity(
        overridePlat || defaultPlatform,
        overrideDensity !== undefined ? overrideDensity : defaultPhysicalDensity
      );
      const cornerMinMove = (0.25 * relPhys) / geomScale;

      const moveX = tx - _lastTargetX;
      const moveY = ty - _lastTargetY;
      const moveLen = fastHypot(moveX, moveY);
      _lastTargetX = tx;
      _lastTargetY = ty;
      _hasInit = true;
      _moveCount++;

      if (!enabled) {
        _x = tx;
        _y = ty;
        _vx = 0;
        _vy = 0;
        _hasDir = moveLen > cornerMinMove;
        if (_hasDir) {
          _dirX = moveX / moveLen;
          _dirY = moveY / moveLen;
        }
        if (out) {
          out.x = _x;
          out.y = _y;
          out.vx = 0;
          out.vy = 0;
          return out;
        }
        return { x: _x, y: _y, vx: 0, vy: 0 };
      }

      // Guardia spigoli: se la direzione inverte nettamente, smorza la velocità residua
      if (moveLen > cornerMinMove) {
        const ndx = moveX / moveLen;
        const ndy = moveY / moveLen;
        if (_hasDir) {
          const dot = _dirX * ndx + _dirY * ndy;
          if (dot < 0.15) {
            _vx *= 0.15;
            _vy *= 0.15;
          }
        }
        _dirX = ndx;
        _dirY = ndy;
        _hasDir = true;
      }

      const omega = Math.PI * 2 * resolveSpringNaturalFreqHz(stabilization);
      _stepSpringAnalytical(tx, ty, stepDtMs * 0.001, omega);

      if (out) {
        out.x = _x;
        out.y = _y;
        out.vx = _vx;
        out.vy = _vy;
        return out;
      }
      return { x: _x, y: _y, vx: _vx, vy: _vy };
    },

    /**
     * Entrypoint autonomo Stage 3a compatibile con `live-filter.js` senza passare
     * da `live-stabilizer.js` (One Euro 2D).
     */
    filterPoint(rawPoint, {
      stabilization = 0.30,
      scale = 1.0,
      decoupleZoom = true,
      platform: overridePlat = null,
      physicalDensityRatio: overrideDensity = undefined,
      out = null
    } = {}) {
      const effStab = stabilization == null ? 0.30 : clamp01(Number.isFinite(stabilization) ? stabilization : 0.30);
      const vpScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
      const geomScale = decoupleZoom !== false ? vpScale : 1.0;
      const deadzone = 0.01 / geomScale;
      const ts = Number.isFinite(rawPoint?.timeStamp) && rawPoint.timeStamp > 0 ? rawPoint.timeStamp : 0;

      if (Number.isFinite(rawPoint?.tiltX)) _lastTiltX = rawPoint.tiltX;
      if (Number.isFinite(rawPoint?.tiltY)) _lastTiltY = rawPoint.tiltY;
      if (Number.isFinite(rawPoint?.twist)) _lastTwist = rawPoint.twist !== 0 ? rawPoint.twist : 0;
      if (rawPoint?.pointerType) _lastPointerType = rawPoint.pointerType;

      if (!_hasInit) {
        this.reset(rawPoint);
        return _emitFilterResult(out, true, _x, _y, _lastRawPressure, 0, _observedDtMs);
      }

      const stepDtMs = _advanceDtMs(ts, null);
      const passPressure = _resolveRawPressure(rawPoint);
      const tx = Number.isFinite(rawPoint?.x) ? rawPoint.x : _lastTargetX;
      const ty = Number.isFinite(rawPoint?.y) ? rawPoint.y : _lastTargetY;
      const relPhys = resolveRelativePhysicalDensity(
        overridePlat || defaultPlatform,
        overrideDensity !== undefined ? overrideDensity : defaultPhysicalDensity
      );
      const cornerMinMove = (0.25 * relPhys) / geomScale;

      const moveX = tx - _lastTargetX;
      const moveY = ty - _lastTargetY;
      const moveLen = fastHypot(moveX, moveY);
      _lastTargetX = tx;
      _lastTargetY = ty;
      _moveCount++;

      if (effStab < 0.005) {
        _x = tx;
        _y = ty;
        _vx = 0;
        _vy = 0;
        _hasDir = moveLen > cornerMinMove;
        if (_hasDir) {
          _dirX = moveX / moveLen;
          _dirY = moveY / moveLen;
        }
        const dist = fastHypot(_x - _lastAcceptX, _y - _lastAcceptY);
        if (dist < deadzone) {
          return _emitFilterResult(out, false, _lastAcceptX, _lastAcceptY, passPressure, dist, stepDtMs);
        }
        _lastAcceptX = _x;
        _lastAcceptY = _y;
        return _emitFilterResult(out, true, _x, _y, passPressure, dist, stepDtMs);
      }

      if (moveLen > cornerMinMove) {
        const ndx = moveX / moveLen;
        const ndy = moveY / moveLen;
        if (_hasDir) {
          const dot = _dirX * ndx + _dirY * ndy;
          if (dot < 0.15) {
            _vx *= 0.15;
            _vy *= 0.15;
          }
        }
        _dirX = ndx;
        _dirY = ndy;
        _hasDir = true;
      }

      const omega = Math.PI * 2 * resolveSpringNaturalFreqHz(effStab);
      _stepSpringAnalytical(tx, ty, stepDtMs * 0.001, omega);

      const dist = fastHypot(_x - _lastAcceptX, _y - _lastAcceptY);
      if (dist < deadzone) {
        return _emitFilterResult(out, false, _lastAcceptX, _lastAcceptY, passPressure, dist, stepDtMs);
      }
      _lastAcceptX = _x;
      _lastAcceptY = _y;
      return _emitFilterResult(out, true, _x, _y, passPressure, dist, stepDtMs);
    },

    /**
     * Completa dolcemente al sollevamento dello stilo (`pointerup`) il ritardo residuo
     * della molla criticamente smorzata avanzando il modello analitico verso l'ultima
     * posizione reale (`_lastTargetX, _lastTargetY`) senza overshoot né ganci inversi.
     */
    flushTail({
      stabilization = 0.30,
      scale = 1.0,
      decoupleZoom = true,
      platform: overridePlat = null,
      physicalDensityRatio: overrideDensity = undefined,
      speedPx = 0,
      prevPoint = null,
      lastPressure = null
    } = {}) {
      const effStab = stabilization == null ? 0.30 : clamp01(Number.isFinite(stabilization) ? stabilization : 0.30);
      if (!_hasInit || _moveCount < 1 || effStab < 0.005) return [];

      const vpScale = Math.max(0.25, Number.isFinite(scale) ? scale : 1.0);
      const geomScale = decoupleZoom !== false ? vpScale : 1.0;
      const relPhys = resolveRelativePhysicalDensity(
        overridePlat || defaultPlatform,
        overrideDensity !== undefined ? overrideDensity : defaultPhysicalDensity
      );

      const gx = _lastTargetX - _lastAcceptX;
      const gy = _lastTargetY - _lastAcceptY;
      const gapLen = fastHypot(gx, gy);
      const minGap = (0.75 * relPhys) / geomScale;
      if (gapLen < minGap) return [];

      // Protezione anti-gancio inverso rispetto all'ultimo segmento committato
      // (allineata a One Euro: consente inversioni strette a V/P/R e blocca solo micro-rimbalzi).
      const dirX = gx / gapLen;
      const dirY = gy / gapLen;
      if (prevPoint) {
        const dx = _lastAcceptX - prevPoint.x;
        const dy = _lastAcceptY - prevPoint.y;
        const tLen = fastHypot(dx, dy);
        if (tLen > (0.5 * relPhys) / geomScale) {
          const dot = (dx / tLen) * dirX + (dy / tLen) * dirY;
          if (dot < -0.80 && gapLen <= (2.2 * relPhys) / geomScale) return [];
        }
      }

      const omega = Math.PI * 2 * resolveSpringNaturalFreqHz(effStab);
      const stepSpacingMin = (0.5 * relPhys) / geomScale;
      const maxSteps = 4;
      const stepDtSec = 0.008;
      const out = [];
      const baseSpeed = Number.isFinite(speedPx) ? speedPx : 0;
      const basePressure = Number.isFinite(lastPressure) ? lastPressure : _lastRawPressure;

      for (let k = 1; k <= maxSteps; k++) {
        _stepSpringAnalytical(_lastTargetX, _lastTargetY, stepDtSec, omega);
        const stepDist = fastHypot(_x - _lastAcceptX, _y - _lastAcceptY);
        const u = k / (maxSteps + 1);
        if (stepDist >= stepSpacingMin) {
          _lastAcceptX = _x;
          _lastAcceptY = _y;
          const tailPt = {
            x: _x,
            y: _y,
            pressure: clamp(basePressure * (1 - 0.10 * u), 0.005, 1.0),
            tiltX: _lastTiltX,
            tiltY: _lastTiltY,
            speed: baseSpeed * (1 - 0.12 * u),
            pointerType: _lastPointerType
          };
          if (_lastTwist !== 0 && _lastPointerType === 'pen') {
            tailPt.twist = _lastTwist;
          }
          out.push(tailPt);
        }
      }

      // Chiude l'eventuale coda residua sub-percentuale fino al punto reale di stacco
      const remX = _lastTargetX - _lastAcceptX;
      const remY = _lastTargetY - _lastAcceptY;
      const remLen = fastHypot(remX, remY);
      if (remLen >= stepSpacingMin) {
        const align = (remX * dirX + remY * dirY) / remLen;
        if (align >= 0.25 && remLen <= gapLen * 0.45) {
          _x = _lastTargetX;
          _y = _lastTargetY;
          _vx = 0;
          _vy = 0;
          _lastAcceptX = _x;
          _lastAcceptY = _y;
          const tailPt = {
            x: _x,
            y: _y,
            pressure: clamp(basePressure * 0.88, 0.005, 1.0),
            tiltX: _lastTiltX,
            tiltY: _lastTiltY,
            speed: baseSpeed * 0.85,
            pointerType: _lastPointerType
          };
          if (_lastTwist !== 0 && _lastPointerType === 'pen') {
            tailPt.twist = _lastTwist;
          }
          out.push(tailPt);
        }
      }
      return out;
    },

    getState() {
      return {
        x: _x,
        y: _y,
        vx: _vx,
        vy: _vy,
        lastTargetX: _lastTargetX,
        lastTargetY: _lastTargetY,
        lastAcceptX: _lastAcceptX,
        lastAcceptY: _lastAcceptY
      };
    }
  };
}
