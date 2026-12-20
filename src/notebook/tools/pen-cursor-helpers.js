// ============================================================
// PEN CURSOR HELPERS — logica pura per cursore a pallino stile OneNote
// ============================================================

import {
  PAGE_WIDTH,
  getEffectiveColor,
  isDarkColorHex,
  isPaperDark,
  hexToRgbA,
  sliderToBaseSize
} from '../render/canvas-helpers.js';

export const INK_CURSOR_TOOLS = Object.freeze(['pen', 'pencil', 'marker', 'highlighter']);

export const PEN_CURSOR_MIN_PX = 3.0;
export const PEN_CURSOR_MAX_PX = 44;
export const PEN_CURSOR_LIFT_COOLDOWN_MS = 260;

export function isInkCursorTool(tool) {
  return INK_CURSOR_TOOLS.includes(tool);
}

export function getDefaultCanvasCursorForTool(tool, {
  penEraserActive = false,
  utilityMode = null
} = {}) {
  if (utilityMode === 'hand') return 'grab';
  if (utilityMode === 'laser') return 'crosshair';
  if (penEraserActive) return 'none';
  if (tool === 'text') return 'text';
  if (isInkCursorTool(tool) || tool === 'eraser') return 'none';
  return 'default';
}

export function shouldShowPenCursorForInput({
  activeTool,
  showPenCursor = true,
  pointerType = 'mouse',
  penEraserActive = false,
  eventIsPenEraser = false,
  scribbleMode = false,
  isPanning = false,
  isPinching = false,
  isDrawing = false,
  isPressed = false,
  activePointerCount = 0,
  lastPenLiftTs = 0,
  now = 0,
  liftCooldownMs = PEN_CURSOR_LIFT_COOLDOWN_MS
} = {}) {
  if (showPenCursor === false) return false;
  if (!isInkCursorTool(activeTool)) return false;
  if (pointerType === 'touch' || pointerType === 'eraser') return false;
  if (penEraserActive || eventIsPenEraser) return false;
  if (scribbleMode || isPanning || isPinching || isDrawing || isPressed) return false;
  if (activePointerCount > 1) return false;
  if (
    pointerType === 'pen' &&
    lastPenLiftTs > 0 &&
    now >= lastPenLiftTs &&
    (now - lastPenLiftTs) < liftCooldownMs
  ) {
    return false;
  }
  return true;
}

export function computePenCursorDiameterPx({
  tool = 'marker',
  strokeWidth = 3,
  canvasRectWidth = PAGE_WIDTH,
  pageWidth = PAGE_WIDTH,
  screenConstantWidth = false
} = {}) {
  const safePageWidth = pageWidth > 0 ? pageWidth : PAGE_WIDTH;
  const scale = canvasRectWidth > 0 ? (canvasRectWidth / safePageWidth) : 1;
  const effScale = screenConstantWidth
    ? (scale < 0.25 ? scale / 0.25 : 1.0)
    : scale;
  const baseSize = sliderToBaseSize(strokeWidth);
  const canvasDiam = tool === 'highlighter'
    ? baseSize * 2.5
    : baseSize * 1.35;
  const tipOffsetPx = 0.6 * Math.min(effScale, 1.5);
  const rawScreenDiam = canvasDiam * effScale + tipOffsetPx;
  const clamped = Math.max(PEN_CURSOR_MIN_PX, Math.min(PEN_CURSOR_MAX_PX, rawScreenDiam));
  return Math.round(clamped * 10) / 10;
}

export function computePenCursorAppearance({
  tool = 'marker',
  color = '#000000',
  opacity = 1.0,
  isDarkMode = false,
  paperColor = null
} = {}) {
  const paperDark = isPaperDark(isDarkMode, paperColor);
  const isHighlighter = tool === 'highlighter';
  const resolvedColor = isHighlighter
    ? (color || '#FFEB3B')
    : getEffectiveColor(color || '#000000', paperDark);

  const rawOpacity = Number.isFinite(opacity) ? opacity : (isHighlighter ? 0.35 : 1.0);
  const fillOpacity = isHighlighter
    ? Math.max(0.38, Math.min(0.72, rawOpacity + 0.15))
    : (tool === 'pencil'
        ? Math.max(0.60, Math.min(0.90, rawOpacity))
        : Math.max(0.75, Math.min(0.94, rawOpacity)));

  const fillIsDark = isDarkColorHex(resolvedColor);
  const background = resolvedColor.startsWith('#')
    ? hexToRgbA(resolvedColor, fillOpacity)
    : resolvedColor;

  const borderColor = fillIsDark
    ? 'rgba(255, 255, 255, 0.90)'
    : 'rgba(15, 23, 42, 0.78)';

  const outerShadow = fillIsDark
    ? '0 0 1px rgba(15, 23, 42, 0.28)'
    : '0 0 1px rgba(255, 255, 255, 0.45)';

  return {
    resolvedColor,
    fillOpacity,
    background,
    borderColor,
    boxShadow: outerShadow
  };
}
