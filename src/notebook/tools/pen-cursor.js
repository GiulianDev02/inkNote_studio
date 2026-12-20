// ============================================================
// PEN CURSOR — puntino proporzionale stile OneNote per strumenti di scrittura
// ============================================================

import { state, viewport } from '../../shared/core/state.js';
import { on } from '../../shared/core/events.js';
import { PAGE_WIDTH } from '../render/canvas-helpers.js';
import { getCanvasRect, getPageSurfaceElement, isPenEraser } from './pointer-utils.js';
import {
  isInkCursorTool,
  shouldShowPenCursorForInput,
  computePenCursorDiameterPx,
  computePenCursorAppearance
} from './pen-cursor-helpers.js';

let _penCursorEl = null;
let _penCursorRaf = null;
let _penCursorLastX = 0;
let _penCursorLastY = 0;
let _penCursorPageData = null;
let _lastPenLiftTs = 0;
let _lastPointerType = 'mouse';

function _isPenCursorEnabled() {
  return state.settings?.showPenCursor !== false;
}

export function notifyPenLift(ts = (typeof performance !== 'undefined' ? performance.now() : Date.now())) {
  _lastPenLiftTs = Number.isFinite(ts) ? ts : 0;
  hidePenCursor();
}

function _ensurePenCursor() {
  if (_penCursorEl) return _penCursorEl;
  let el = document.getElementById('penCursor');
  if (!el) {
    el = document.createElement('div');
    el.id = 'penCursor';
    el.className = 'pen-cursor';
    el.setAttribute('aria-hidden', 'true');
    document.body.appendChild(el);
  }
  _penCursorEl = el;
  return el;
}

export function syncBodyInkCursorClass() {
  if (typeof document === 'undefined' || !document.body) return;
  const active = !state.utilityMode &&
    (isInkCursorTool(state.activeTool) || state.activeTool === 'eraser' || !!state._penEraserActive);
  document.body.classList.toggle('ink-cursor-active', active);
}

function _applyPenCursorFrame() {
  _penCursorRaf = null;
  const el = _penCursorEl;
  const pageData = _penCursorPageData;
  const surfaceEl = getPageSurfaceElement(pageData);
  if (!el || !surfaceEl) return;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const canShow = shouldShowPenCursorForInput({
    activeTool: state.activeTool,
    showPenCursor: _isPenCursorEnabled(),
    pointerType: _lastPointerType,
    penEraserActive: !!state._penEraserActive,
    scribbleMode: !!state.scribbleMode,
    isPanning: !!viewport.isPanning,
    isPinching: !!viewport.isPinching,
    isDrawing: !!state.isDrawing || !!state.currentStroke,
    isPressed: false,
    activePointerCount: viewport.activePointers?.size || 0,
    lastPenLiftTs: _lastPenLiftTs,
    now
  });
  if (!canShow) {
    el.classList.remove('visible');
    return;
  }

  const rect = getCanvasRect(surfaceEl);
  if (!rect || rect.width <= 0) {
    el.classList.remove('visible');
    return;
  }

  const diameter = computePenCursorDiameterPx({
    tool: state.activeTool,
    strokeWidth: state.strokeWidth,
    canvasRectWidth: rect.width,
    pageWidth: PAGE_WIDTH,
    screenConstantWidth: !!state.settings?.screenConstantWidth
  });
  const appearance = computePenCursorAppearance({
    tool: state.activeTool,
    color: state.currentColor,
    opacity: state.currentOpacity,
    isDarkMode: state.isDarkMode,
    paperColor: state.paperColor
  });

  const sizeStr = `${diameter}px`;
  if (el.style.width !== sizeStr) el.style.width = sizeStr;
  if (el.style.height !== sizeStr) el.style.height = sizeStr;
  const tfm = `translate3d(${_penCursorLastX}px, ${_penCursorLastY}px, 0) translate(-50%, -50%)`;
  if (el.style.transform !== tfm) el.style.transform = tfm;
  if (el.style.backgroundColor !== appearance.background) el.style.backgroundColor = appearance.background;
  if (el.style.borderColor !== appearance.borderColor) el.style.borderColor = appearance.borderColor;
  if (el.style.boxShadow !== appearance.boxShadow) el.style.boxShadow = appearance.boxShadow;
  el.classList.add('visible');
}

export function updatePenCursor(e, pageData) {
  if (!e || !getPageSurfaceElement(pageData)) return;
  _lastPointerType = e?.pointerType || 'mouse';
  if (!shouldShowPenCursor(e)) {
    hidePenCursor();
    return;
  }
  _ensurePenCursor();
  _penCursorLastX = e.clientX;
  _penCursorLastY = e.clientY;
  _penCursorPageData = pageData;
  syncBodyInkCursorClass();
  if (_penCursorRaf === null) {
    _penCursorRaf = requestAnimationFrame(_applyPenCursorFrame);
  }
}

export function hidePenCursor() {
  if (_penCursorRaf !== null) {
    cancelAnimationFrame(_penCursorRaf);
    _penCursorRaf = null;
  }
  _penCursorPageData = null;
  if (_penCursorEl) _penCursorEl.classList.remove('visible');
}

export function shouldShowPenCursor(e) {
  if (state.utilityMode) return false;
  const isPressed = Boolean(
    e && (
      e.type === 'pointerdown' ||
      (typeof e.buttons === 'number' && (e.buttons & 1) !== 0) ||
      (e.pointerType === 'pen' && Number.isFinite(e.pressure) && e.pressure > 0)
    )
  );
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return shouldShowPenCursorForInput({
    activeTool: state.activeTool,
    showPenCursor: _isPenCursorEnabled(),
    pointerType: e?.pointerType || 'mouse',
    penEraserActive: !!state._penEraserActive,
    eventIsPenEraser: isPenEraser(e),
    scribbleMode: !!state.scribbleMode,
    isPanning: !!viewport.isPanning,
    isPinching: !!viewport.isPinching,
    isDrawing: !!state.isDrawing || !!state.currentStroke,
    isPressed,
    activePointerCount: viewport.activePointers?.size || 0,
    lastPenLiftTs: _lastPenLiftTs,
    now
  });
}

function _refreshIfVisible() {
  syncBodyInkCursorClass();
  if (!_isPenCursorEnabled() || !isInkCursorTool(state.activeTool) || state._penEraserActive) {
    hidePenCursor();
    return;
  }
  if (_penCursorEl && _penCursorEl.classList.contains('visible') && getPageSurfaceElement(_penCursorPageData)) {
    if (_penCursorRaf === null) {
      _penCursorRaf = requestAnimationFrame(_applyPenCursorFrame);
    }
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('inknote:tool-changed', _refreshIfVisible);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hidePenCursor();
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('inknote:notebook-opened', _refreshIfVisible);
  window.addEventListener('inknote:notebook-closed', hidePenCursor);
  window.addEventListener('blur', hidePenCursor);
}

on('toolbar-settings:changed', _refreshIfVisible);
on('settings:changed', _refreshIfVisible);
