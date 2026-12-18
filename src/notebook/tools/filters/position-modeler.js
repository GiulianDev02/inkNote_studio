/**
 * @module notebook/tools/filters/position-modeler
 *
 * Modello fisico massa-molla criticamente smorzato (zeta = 1) ispirato al
 * PositionModeler di Google Ink (`ink-stroke-modeler`), privo di ricampionamento
 * a passo fisso e zero-GC sul percorso caldo.
 *
 * Usa la soluzione analitica esatta per qualsiasi `dtMs`:
 *   x(t) = target + (d0 + c0 * t) * e^(-w*t)
 *   v(t) = (v0 - w * c0 * t) * e^(-w*t)
 * dove `w = 2*PI*naturalFreqHz` e `c0 = v0 + w * d0`.
 * Garantisce assenza di overshoot e invarianza tra 60 Hz, 120 Hz e 240 Hz.
 */

import { clamp, clamp01 } from '../../../shared/core/helpers.js';

export function resolveSpringNaturalFreqHz(stabilization = 0.30) {
  const s = clamp01(stabilization == null ? 0.30 : stabilization);
  // 42 Hz (molto reattivo) -> 11 Hz (molto fluido) con curva dolce
  const expFrac = Math.pow(s, 1.15);
  return 42.0 * Math.pow(11.0 / 42.0, expFrac);
}

export function createPositionModeler(initialPoint, { dtMsHint = 16.67 } = {}) {
  const initX = Number.isFinite(initialPoint?.x) ? initialPoint.x : 0;
  const initY = Number.isFinite(initialPoint?.y) ? initialPoint.y : 0;
  const initTs = Number.isFinite(initialPoint?.timeStamp) && initialPoint.timeStamp > 0
    ? initialPoint.timeStamp
    : 0;
  const defaultDtMs = (Number.isFinite(dtMsHint) && dtMsHint >= 2 && dtMsHint <= 48)
    ? dtMsHint
    : 16.67;

  let _x = initX;
  let _y = initY;
  let _vx = 0;
  let _vy = 0;
  let _lastTargetX = initX;
  let _lastTargetY = initY;
  let _lastTs = initTs;
  let _hasDir = false;
  let _dirX = 0;
  let _dirY = 0;

  return {
    reset(pt) {
      _x = Number.isFinite(pt?.x) ? pt.x : 0;
      _y = Number.isFinite(pt?.y) ? pt.y : 0;
      _vx = 0;
      _vy = 0;
      _lastTargetX = _x;
      _lastTargetY = _y;
      _lastTs = Number.isFinite(pt?.timeStamp) && pt.timeStamp > 0 ? pt.timeStamp : 0;
      _hasDir = false;
      _dirX = 0;
      _dirY = 0;
    },

    update(targetPoint, {
      enabled = true,
      stabilization = 0.30,
      dtMs = null,
      out = null
    } = {}) {
      const tx = Number.isFinite(targetPoint?.x) ? targetPoint.x : _lastTargetX;
      const ty = Number.isFinite(targetPoint?.y) ? targetPoint.y : _lastTargetY;
      const ts = Number.isFinite(targetPoint?.timeStamp) && targetPoint.timeStamp > 0
        ? targetPoint.timeStamp
        : 0;

      let stepDtMs = defaultDtMs;
      if (Number.isFinite(dtMs) && dtMs > 0) {
        stepDtMs = clamp(dtMs, 1, 64);
      } else if (ts > 0 && _lastTs > 0 && ts > _lastTs) {
        stepDtMs = clamp(ts - _lastTs, 1, 64);
      }
      if (ts > 0) _lastTs = ts;

      const moveX = tx - _lastTargetX;
      const moveY = ty - _lastTargetY;
      const moveLen = Math.hypot(moveX, moveY);
      _lastTargetX = tx;
      _lastTargetY = ty;

      if (!enabled) {
        _x = tx;
        _y = ty;
        _vx = 0;
        _vy = 0;
        _hasDir = moveLen > 0.25;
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
      if (moveLen > 0.25) {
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

      const dtSec = stepDtMs * 0.001;
      const freqHz = resolveSpringNaturalFreqHz(stabilization);
      const omega = Math.PI * 2 * freqHz;
      const e = Math.exp(-omega * dtSec);

      const dx = _x - tx;
      const dy = _y - ty;
      const cx = _vx + omega * dx;
      const cy = _vy + omega * dy;

      _x = tx + (dx + cx * dtSec) * e;
      _y = ty + (dy + cy * dtSec) * e;
      _vx = (_vx - omega * cx * dtSec) * e;
      _vy = (_vy - omega * cy * dtSec) * e;

      if (out) {
        out.x = _x;
        out.y = _y;
        out.vx = _vx;
        out.vy = _vy;
        return out;
      }
      return { x: _x, y: _y, vx: _vx, vy: _vy };
    },

    getState() {
      return { x: _x, y: _y, vx: _vx, vy: _vy, lastTargetX: _lastTargetX, lastTargetY: _lastTargetY };
    }
  };
}
