/**
 * @module notebook/render/delegated-ink
 *
 * Integrazione opzionale con Web Delegated Ink Trails (`navigator.ink.requestPresenter`).
 * Disattivata di default; quando l'utente la attiva dalle Impostazioni viene
 * forzata su `'pen'` e `'marker'` (anche con filtri/stabilizzatori attivi),
 * eseguendosi insieme alla nostra `.prediction-canvas` per confronto diretto.
 */

import { getEffectiveColor, isPaperDark, getStrokeBaseSize } from './canvas-helpers.js';

let _presenter = null;
let _presenterEl = null;
let _status = 'idle'; // 'idle' | 'pending' | 'ready' | 'unsupported' | 'error'
let _pendingToken = 0;

export function isDelegatedInkSupported() {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.ink) &&
    typeof navigator.ink.requestPresenter === 'function'
  );
}

export function shouldUseDelegatedInk({
  enabled = false,
  tool = 'marker',
  scribbleMode = false,
  hasPendingShape = false
} = {}) {
  if (enabled !== true) return false;
  if (scribbleMode || hasPendingShape) return false;
  return tool === 'pen' || tool === 'marker';
}

export function resolveDelegatedInkTrailStyle({
  tool = 'marker',
  color = '#000000',
  strokeWidth = 3,
  widthScale = null,
  isDarkMode = false,
  paperColor = null,
  scale = 1.0,
  lastPointWidth = null
} = {}) {
  const paperDark = isPaperDark(isDarkMode, paperColor);
  const resolvedColor = getEffectiveColor(color || '#000000', paperDark);
  const base = (Number.isFinite(lastPointWidth) && lastPointWidth > 0)
    ? lastPointWidth
    : getStrokeBaseSize(strokeWidth, widthScale) * (tool === 'pen' ? 0.95 : 1.05);
  const safeScale = (Number.isFinite(scale) && scale > 0) ? Math.max(0.25, scale) : 1.0;
  const diameter = Math.max(1.2, Math.min(48, Math.round(base * safeScale * 10) / 10));
  return {
    color: resolvedColor,
    diameter
  };
}

export function getDelegatedInkStatus() {
  return _status;
}

export function isDelegatedInkReady(presentationArea = null) {
  if (_status !== 'ready' || !_presenter) return false;
  if (presentationArea && _presenterEl !== presentationArea) return false;
  return true;
}

export function needsDelegatedInkSync(presentationArea = null) {
  if (!presentationArea) return false;
  if (!isDelegatedInkSupported()) return false;
  if (_presenterEl === presentationArea && (_status === 'ready' || _status === 'pending' || _status === 'unsupported' || _status === 'error')) {
    return false;
  }
  return true;
}

export function clearDelegatedInkPresenter() {
  _pendingToken++;
  _presenter = null;
  _presenterEl = null;
  _status = isDelegatedInkSupported() ? 'idle' : 'unsupported';
}

export function syncDelegatedInkPresenter(presentationArea, { enabled = false } = {}) {
  if (enabled !== true || !presentationArea) {
    clearDelegatedInkPresenter();
    return Promise.resolve({ status: _status, presenter: null });
  }
  if (!isDelegatedInkSupported()) {
    _presenter = null;
    _presenterEl = null;
    _status = 'unsupported';
    return Promise.resolve({ status: 'unsupported', presenter: null });
  }
  if (_presenter && _presenterEl === presentationArea && _status === 'ready') {
    return Promise.resolve({ status: 'ready', presenter: _presenter });
  }
  if (_status === 'pending' && _presenterEl === presentationArea) {
    return Promise.resolve({ status: 'pending', presenter: null });
  }

  const token = ++_pendingToken;
  _presenter = null;
  _presenterEl = presentationArea;
  _status = 'pending';

  try {
    return Promise.resolve(navigator.ink.requestPresenter({ presentationArea }))
      .then((presenter) => {
        if (token !== _pendingToken || _presenterEl !== presentationArea) {
          return { status: _status, presenter: _presenter };
        }
        if (presenter && typeof presenter.updateInkTrailStartPoint === 'function') {
          _presenter = presenter;
          _status = 'ready';
          return { status: 'ready', presenter };
        }
        _presenter = null;
        _status = 'unsupported';
        return { status: 'unsupported', presenter: null };
      })
      .catch(() => {
        if (token === _pendingToken) {
          _presenter = null;
          _status = 'error';
        }
        return { status: _status, presenter: null };
      });
  } catch {
    _presenter = null;
    _status = 'error';
    return Promise.resolve({ status: 'error', presenter: null });
  }
}

export function updateDelegatedInkTrail(rawEvent, opts = {}) {
  if (!rawEvent || !_presenter || _status !== 'ready') return false;
  if (!shouldUseDelegatedInk(opts)) return false;
  if (opts.presentationArea && _presenterEl !== opts.presentationArea) return false;
  const style = resolveDelegatedInkTrailStyle(opts);
  try {
    _presenter.updateInkTrailStartPoint(rawEvent, style);
    return true;
  } catch {
    return false;
  }
}
