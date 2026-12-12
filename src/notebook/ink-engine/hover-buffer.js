/**
 * @module notebook/ink-engine/hover-buffer
 *
 * Buffer circolare separato e zero-GC per campioni penna in hover pre-contatto.
 * Non entra mai in `stroke.points` né nel buffer Stage 1: viene usato
 * esclusivamente per alimentare l'anteprima effimera su `.prediction-canvas`
 * al momento del `pointerdown` e dei primissimi `pointermove`.
 */

import { fastHypot } from '../../shared/core/helpers.js';

export const DEFAULT_HOVER_BUFFER_CAPACITY = 6;
export const DEFAULT_HOVER_MAX_AGE_MS = 85;
export const DEFAULT_HOVER_MAX_ANCHOR_GAP_PX = 32;
export const DEFAULT_HOVER_MIN_SPAN_PX = 1.5;
export const DEFAULT_HOVER_MIN_STEP_PX = 0.4;

function _resolvePageScaleFactor(opts) {
  const rawScale = opts?.scale;
  const scale = (Number.isFinite(rawScale) && rawScale > 0)
    ? Math.max(0.25, Math.min(8, rawScale))
    : 1;
  const rawRel = opts?.relPhys;
  const relPhys = (Number.isFinite(rawRel) && rawRel > 0)
    ? Math.max(0.5, Math.min(3, rawRel))
    : 1;
  return relPhys / scale;
}

export function createHoverPreContactBuffer({
  capacity = DEFAULT_HOVER_BUFFER_CAPACITY,
  maxAgeMs = DEFAULT_HOVER_MAX_AGE_MS,
  maxAnchorGapPx = DEFAULT_HOVER_MAX_ANCHOR_GAP_PX,
  minSpanPx = DEFAULT_HOVER_MIN_SPAN_PX,
  minStepPx = DEFAULT_HOVER_MIN_STEP_PX
} = {}) {
  const cap = Math.max(2, capacity | 0);
  const ring = new Array(cap);
  for (let i = 0; i < cap; i++) {
    ring[i] = { x: 0, y: 0, timeStamp: 0 };
  }

  let _head = 0; // indice prossimo slot libero
  let _count = 0;
  let _pageIndex = null;

  function clear() {
    _head = 0;
    _count = 0;
    _pageIndex = null;
  }

  function recordSample(point, pageIndex = null, opts = null) {
    if (!point || point.pointerType !== 'pen') return false;
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return false;

    const effMinStep = minStepPx * _resolvePageScaleFactor(opts);
    const ts = Number.isFinite(point.timeStamp) && point.timeStamp > 0 ? point.timeStamp : 0;
    if (_pageIndex !== pageIndex) {
      _head = 0;
      _count = 0;
      _pageIndex = pageIndex;
    }

    if (_count > 0) {
      const lastIdx = (_head - 1 + cap) % cap;
      const prev = ring[lastIdx];
      if (ts > 0 && prev.timeStamp > 0 && ts < prev.timeStamp) {
        _head = 0;
        _count = 0;
      } else {
        const dx = point.x - prev.x;
        const dy = point.y - prev.y;
        if (dx * dx + dy * dy < effMinStep * effMinStep) {
          // Punta praticamente ferma in hover: aggiorna solo posizione/timestamp sullo slot corrente
          prev.x = point.x;
          prev.y = point.y;
          if (ts > 0) prev.timeStamp = ts;
          return true;
        }
      }
    }

    const slot = ring[_head];
    slot.x = point.x;
    slot.y = point.y;
    slot.timeStamp = ts;
    _head = (_head + 1) % cap;
    if (_count < cap) _count++;
    return true;
  }

  function consumeTrail(downPoint, pageIndex = null, { out = null, scale = 1, relPhys = 1 } = {}) {
    const scaleFactor = _resolvePageScaleFactor({ scale, relPhys });
    const effMaxAnchorGap = maxAnchorGapPx * scaleFactor;
    const effMinSpan = minSpanPx * scaleFactor;
    const result = Array.isArray(out) ? out : [];
    result.length = 0;

    const savedCount = _count;
    const savedHead = _head;
    const savedPageIndex = _pageIndex;

    // Consumo single-shot: un tratto non deve mai ereditare hover di tratti precedenti
    clear();

    if (!downPoint || !Number.isFinite(downPoint.x) || !Number.isFinite(downPoint.y)) {
      return result;
    }
    if (savedPageIndex !== pageIndex || savedCount < 2) {
      return result;
    }

    const downTs = Number.isFinite(downPoint.timeStamp) && downPoint.timeStamp > 0
      ? downPoint.timeStamp
      : 0;
    if (downTs <= 0) {
      return result;
    }

    const startIdx = (savedHead - savedCount + cap) % cap;
    for (let i = 0; i < savedCount; i++) {
      const pt = ring[(startIdx + i) % cap];
      if (!pt || !(pt.timeStamp > 0)) continue;
      const age = downTs - pt.timeStamp;
      if (age < 0 || age > maxAgeMs) continue;
      result.push({ x: pt.x, y: pt.y, timeStamp: pt.timeStamp });
    }

    if (result.length < 2) {
      result.length = 0;
      return result;
    }

    const lastHover = result[result.length - 1];
    const gap = fastHypot(downPoint.x - lastHover.x, downPoint.y - lastHover.y);
    if (gap > effMaxAnchorGap) {
      result.length = 0;
      return result;
    }

    const firstHover = result[0];
    const totalSpan = fastHypot(downPoint.x - firstHover.x, downPoint.y - firstHover.y);
    const hoverSpan = fastHypot(lastHover.x - firstHover.x, lastHover.y - firstHover.y);
    if (Math.max(totalSpan, hoverSpan) < effMinSpan) {
      result.length = 0;
      return result;
    }

    if (result.length > 4) {
      result.splice(0, result.length - 4);
    }
    return result;
  }

  return {
    recordSample,
    consumeTrail,
    clear,
    getSize: () => _count
  };
}

const _sharedHoverBuffer = createHoverPreContactBuffer();

export function recordPenHoverSample(point, pageIndex = null, opts = null) {
  return _sharedHoverBuffer.recordSample(point, pageIndex, opts);
}

export function consumeHoverPreContactTrail(downPoint, pageIndex = null, opts = null) {
  return _sharedHoverBuffer.consumeTrail(downPoint, pageIndex, opts || undefined);
}

export function clearHoverBuffer() {
  _sharedHoverBuffer.clear();
}
