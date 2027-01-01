import { normalizeAngleUnit } from '../tools/cad/cad-angle.js';
import { normalizeCadPageScales } from '../../shared/persistence/cad-page-scales.js';
// ============================================================
// TOOLBAR SETTINGS — impostazioni per-notebook della toolbar.
//
// Novità v2.1:
//   - paperColor / patternColor (colori custom del foglio)
//     - null = usa il default del tema
//     - hex  = override dell'utente
//   - migrazione soft: notebook senza questi campi → null
// ============================================================

import { state } from '../../shared/core/state.js';
import { emit, on } from '../../shared/core/events.js';
import { isAppFullscreen } from '../../shared/core/fullscreen.js';
import { isLegacyBlackColor } from '../../shared/core/helpers.js';
import {
  DEFAULT_SMOOTHING_ALGORITHM,
  normalizeSmoothingAlgorithm
} from '../tools/filters/post-smoothing.js';
import {
  DEFAULT_STABILIZER_ALGORITHM,
  normalizeStabilizerAlgorithm
} from '../tools/filters/live-stabilizer.js';
import { getDeviceProfile } from '../platform/profiles/index.js';
import {
  DEFAULT_PENCIL_HARDNESS,
  normalizePencilHardness
} from '../../shared/core/stylus-data.js';
import {
  DEFAULT_CAD_UNIT,
  DEFAULT_CAD_SCALE_DENOMINATOR,
  normalizeCadUnit,
  normalizeCadScaleDenominator
} from '../tools/cad/cad-scale.js';

export function getDefaultPressureSmoothingForPlatform(platformFamily = null) {
  const family = platformFamily || state.platform?.family || 'desktop';
  const val = getDeviceProfile(family)?.stabilizer?.defaultPressureSmoothing;
  return (typeof val === 'number' && Number.isFinite(val))
    ? Math.max(0, Math.min(100, Math.round(val)))
    : DEFAULT_TOOLBAR_SETTINGS.pressureSmoothing;
}

export const HIGHLIGHTER_COLORS = ['#FFEB3B', '#7CFF7C', '#FF7CBE', '#7CD4FF', '#FFA97C'];
export const HIGHLIGHTER_DEFAULT_COLOR = HIGHLIGHTER_COLORS[0];

export const LAST_TOOLBAR_STORAGE_KEY = 'inknote_last_toolbar_settings';
export const VALID_TOOLS = ['pen', 'pencil', 'marker', 'highlighter', 'eraser', 'lasso', 'text'];

export const DEFAULT_TOOLBAR_SETTINGS = {
  activeTool: 'marker',
  tools: {
    pen:         { color: '#000000', width: 3, opacity: 1.0, style: 'solid', stabilization: 30, stabilizerAlgorithm: DEFAULT_STABILIZER_ALGORITHM, lazyString: false, pressureSmoothing: 0, smoothing: 35, smoothingAlgorithm: DEFAULT_SMOOTHING_ALGORITHM },
    pencil:      { color: '#000000', width: 3, opacity: 1.0, style: 'solid', hardness: DEFAULT_PENCIL_HARDNESS, stabilization: 30, stabilizerAlgorithm: DEFAULT_STABILIZER_ALGORITHM, lazyString: false, pressureSmoothing: 0, smoothing: 35, smoothingAlgorithm: DEFAULT_SMOOTHING_ALGORITHM },
    marker:      { color: '#000000', width: 3, opacity: 1.0, style: 'solid', stabilization: 30, stabilizerAlgorithm: DEFAULT_STABILIZER_ALGORITHM, lazyString: false, pressureSmoothing: 0, smoothing: 35, smoothingAlgorithm: DEFAULT_SMOOTHING_ALGORITHM },
    highlighter: { color: HIGHLIGHTER_DEFAULT_COLOR, width: 3, opacity: 0.35, style: 'solid', cumulativeOverlap: false, stabilization: 30, stabilizerAlgorithm: DEFAULT_STABILIZER_ALGORITHM, lazyString: false, pressureSmoothing: 0, smoothing: 0, smoothingAlgorithm: DEFAULT_SMOOTHING_ALGORITHM }
  },
  eraserSize: 3,
  eraserMode: 'stroke',
  lassoMode: 'freehand',
  lassoSelectInk: true,
  lassoSelectText: true,
  snapLines: true,
  snapEndpoints: true,
  snapMidpoints: true,
  lineAngleOrigin: 'x',
  snapShapes: true,
  snapCircles: true,
  snapRectangles: true,
  snapTriangles: true,
  snapArrows: true,
  snapMathSymbols: false,
  snapGreekLetters: false,
  snapNumbers: false,
  cadEnabled: false,
  cadShowDimensions: true,
  cadUnit: DEFAULT_CAD_UNIT,
  cadAngleUnit: 'deg',
  cadScaleDenominator: DEFAULT_CAD_SCALE_DENOMINATOR,
  stabilization: 30,
  stabilizerAlgorithm: DEFAULT_STABILIZER_ALGORITHM,
  lazyString: false,
  pressureSmoothing: 0,
  smoothing: 35,
  smoothingAlgorithm: DEFAULT_SMOOTHING_ALGORITHM,
  compactMode: false,
  recentColors: [],
  paperColor: null,
  patternColor: null,
  showMargins: true,
  patternSpacing: 'normal',
  pageOrientation: 'portrait',
  text: {
    fontFamily: 'sans',
    fontSize: 18,
    bold: false,
    italic: false,
    underline: false,
    strikethrough: false,
    highlightColor: null,
    lineHeight: 1.35,
    align: 'left',
    color: '#000000'
  }
};

const VALID_TEXT_FONTS = ['sans', 'serif', 'mono', 'hand'];
const VALID_TEXT_ALIGNS = ['left', 'center', 'right'];

export const STROKE_STYLES = ['solid', 'dashed', 'dashed-large', 'dotted', 'dash-dot'];

function _normalizeStyle(v) {
  return STROKE_STYLES.includes(v) ? v : 'solid';
}

function _normalizeActiveTool(v) {
  return VALID_TOOLS.includes(v) ? v : DEFAULT_TOOLBAR_SETTINGS.activeTool;
}

export const ERASER_RADII = [3, 8, 16, 30, 50];

let _current = null;
let _activeTool = DEFAULT_TOOLBAR_SETTINGS.activeTool;

// Profilo temporaneo dello strumento Schizzo: non cambiare le preferenze
// del quaderno né quelle ereditate dai prossimi quaderni.
let freeSketch = false;
export function setFreeSketchInput(enabled) {
  freeSketch = enabled;
  if (_current) _syncRuntime();
}

export function isFreeSketchInput() { return freeSketch; }

function _readLastSavedToolbarSettings() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LAST_TOOLBAR_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function _writeLastSavedToolbarSettings(snapshot) {
  try {
    if (typeof localStorage === 'undefined' || !snapshot) return;
    localStorage.setItem(LAST_TOOLBAR_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // ignore storage quota/privacy errors
  }
}

function _defaultOpacityFor(name) {
  return DEFAULT_TOOLBAR_SETTINGS.tools[name]?.opacity ?? 1.0;
}

function _applyCompactToDOM(compact) {
  if (typeof document === 'undefined' || !document.body) return;
  document.body.classList.toggle('compact-mode', compact);
  const btn = document.getElementById('compactExitBtn');
  if (btn) {
    btn.title = compact ? 'Esci da schermo intero' : 'Schermo intero';
  }
  const expandIcon = document.getElementById('compactIconExpand');
  const reduceIcon = document.getElementById('compactIconReduce');
  if (expandIcon) expandIcon.style.display = compact ? '' : 'none';
  if (reduceIcon) reduceIcon.style.display = compact ? 'none' : '';
}

function _syncRuntime() {
  const conf = _current.tools[_activeTool];
  const resolvedSmoothing = (conf && typeof conf.smoothing === 'number')
    ? conf.smoothing
    : (_current.smoothing ?? 0);
  const resolvedStabilization = (conf && typeof conf.stabilization === 'number')
    ? conf.stabilization
    : (_current.stabilization ?? 30);
  const resolvedStabilizerAlgo = (conf && typeof conf.stabilizerAlgorithm === 'string')
    ? conf.stabilizerAlgorithm
    : (_current.stabilizerAlgorithm ?? DEFAULT_STABILIZER_ALGORITHM);
  const resolvedAlgorithm = (conf && typeof conf.smoothingAlgorithm === 'string')
    ? conf.smoothingAlgorithm
    : (_current.smoothingAlgorithm ?? DEFAULT_SMOOTHING_ALGORITHM);
  const resolvedLazy = (conf && typeof conf.lazyString === 'boolean')
    ? conf.lazyString
    : !!_current.lazyString;
  const resolvedPressureSmoothing = (conf && typeof conf.pressureSmoothing === 'number')
    ? conf.pressureSmoothing
    : (_current.pressureSmoothing ?? getDefaultPressureSmoothingForPlatform());
  state.smoothing           = resolvedSmoothing / 100;
  state.smoothingAlgorithm  = normalizeSmoothingAlgorithm(resolvedAlgorithm);
  state.stabilization       = resolvedStabilization / 100;
  state.stabilizerAlgorithm = normalizeStabilizerAlgorithm(resolvedStabilizerAlgo);
  state.lazyString          = !!resolvedLazy;
  state.pressureSmoothing   = resolvedPressureSmoothing / 100;
  state.compactMode   = !!_current.compactMode;
  state.eraserSize   = _current.eraserSize;
  state.eraserMode   = _current.eraserMode;
  state.lassoMode       = _current.lassoMode === 'rect' ? 'rect' : 'freehand';
  state.lassoSelectInk  = _current.lassoSelectInk !== false;
  state.lassoSelectText = _current.lassoSelectText !== false;
  state.snapLines        = !freeSketch && !!_current.snapLines;
  state.snapEndpoints    = _current.snapEndpoints !== false;
  state.snapMidpoints    = _current.snapMidpoints !== false;
  state.lineAngleOrigin  = _current.lineAngleOrigin === 'y' ? 'y' : 'x';
  state.snapCircles      = !!_current.snapCircles;
  state.snapRectangles   = !!_current.snapRectangles;
  state.snapTriangles    = !!_current.snapTriangles;
  state.snapArrows       = !!_current.snapArrows;
  state.snapMathSymbols  = !!_current.snapMathSymbols;
  state.snapGreekLetters = !!_current.snapGreekLetters;
  state.snapNumbers      = !!_current.snapNumbers;
  state.snapShapes       = !freeSketch && !!(
    state.snapCircles ||
    state.snapRectangles ||
    state.snapTriangles ||
    state.snapArrows ||
    state.snapMathSymbols ||
    state.snapGreekLetters ||
    state.snapNumbers
  );
  state.cadEnabled          = !!_current.cadEnabled;
  state.cadShowDimensions   = _current.cadShowDimensions !== false;
  state.cadAngleUnit = normalizeAngleUnit(_current.cadAngleUnit);
  state.cadUnit             = normalizeCadUnit(_current.cadUnit);
  state.cadPageScales = _current.cadPageScales;
  state.cadScaleDenominator = normalizeCadScaleDenominator(_current.cadScaleDenominator);
  state.activeTool   = _activeTool;
  // Colori, margini, spaziatura e orientamento foglio
  state.paperColor      = _current.paperColor   || null;
  state.patternColor    = _current.patternColor || null;
  state.showMargins     = _current.showMargins !== false;
  state.patternSpacing  = _current.patternSpacing || 'normal';
  state.pageOrientation = _current.pageOrientation || 'portrait';
  state.textStyle       = { ..._current.text };

  if (conf) {
    state.currentColor      = conf.color;
    state.strokeWidth       = conf.width;
    state.currentOpacity    = conf.opacity != null ? conf.opacity : 1.0;
    state.currentStyle      = conf.style || 'solid';
    state.cumulativeOverlap = _activeTool === 'highlighter'
      ? Boolean(conf.cumulativeOverlap)
      : false;
    state.pencilHardness = _activeTool === 'pencil'
      ? normalizePencilHardness(conf.hardness)
      : DEFAULT_PENCIL_HARDNESS;
  } else {
    state.cumulativeOverlap = false;
    state.pencilHardness = DEFAULT_PENCIL_HARDNESS;
  }
}

function _normalizeHexOrNull(v) {
  if (v == null) return null;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return '#' + s.slice(1).split('').map(c => c + c).join('').toLowerCase();
  }
  return null;
}

function _clampSmoothing(v, fallback = 0) {
  return (typeof v === 'number' && Number.isFinite(v))
    ? Math.max(0, Math.min(100, Math.round(v)))
    : fallback;
}

function _normalize(raw) {
  const merged = {
    ...DEFAULT_TOOLBAR_SETTINGS,
    ...(raw || {}),
    tools: { ...DEFAULT_TOOLBAR_SETTINGS.tools, ...((raw && raw.tools) || {}) }
  };
  merged.activeTool = _normalizeActiveTool(merged.activeTool);
  const hasRawTopSmoothing = typeof raw?.smoothing === 'number' && Number.isFinite(raw.smoothing);
  const defaultTopSmoothing = merged.activeTool === 'highlighter' ? 0 : DEFAULT_TOOLBAR_SETTINGS.smoothing;
  const legacySmoothing = _clampSmoothing(raw?.smoothing, defaultTopSmoothing);
  const legacyAlgo = normalizeSmoothingAlgorithm(raw?.smoothingAlgorithm);
  const legacyStabFallback = raw?.smoothing === 0 ? 0 : DEFAULT_TOOLBAR_SETTINGS.stabilization;
  const legacyStabilization = _clampSmoothing(raw?.stabilization, legacyStabFallback);
  const legacyStabilizerAlgo = normalizeStabilizerAlgorithm(raw?.stabilizerAlgorithm);
  const legacyLazyString = !!raw?.lazyString;
  const defaultPressureSmoothing = getDefaultPressureSmoothingForPlatform();
  const legacyPressureSmoothing = _clampSmoothing(
    raw?.pressureSmoothing,
    defaultPressureSmoothing
  );

  for (const name of ['pen', 'pencil', 'marker']) {
    const rawTool = (raw && raw.tools && raw.tools[name]) || null;
    const t = merged.tools[name] || {};
    const toolStabFallback = (rawTool?.smoothing === 0 && raw?.stabilization === undefined) ? 0 : legacyStabilization;
    const toolSmoothFallback = hasRawTopSmoothing
      ? legacySmoothing
      : DEFAULT_TOOLBAR_SETTINGS.tools[name].smoothing;
    merged.tools[name] = {
      color: typeof t.color === 'string' ? t.color : DEFAULT_TOOLBAR_SETTINGS.tools[name].color,
      width: typeof t.width === 'number' ? t.width : DEFAULT_TOOLBAR_SETTINGS.tools[name].width,
      opacity: typeof t.opacity === 'number'
        ? Math.max(0.1, Math.min(1.0, t.opacity))
        : _defaultOpacityFor(name),
      style: _normalizeStyle(t.style),
      ...(name === 'pencil' ? { hardness: normalizePencilHardness(rawTool?.hardness ?? t.hardness) } : {}),
      stabilization: _clampSmoothing(rawTool?.stabilization, toolStabFallback),
      stabilizerAlgorithm: rawTool?.stabilizerAlgorithm !== undefined
        ? normalizeStabilizerAlgorithm(rawTool.stabilizerAlgorithm)
        : legacyStabilizerAlgo,
      lazyString: typeof rawTool?.lazyString === 'boolean' ? rawTool.lazyString : legacyLazyString,
      pressureSmoothing: _clampSmoothing(rawTool?.pressureSmoothing, legacyPressureSmoothing),
      smoothing: _clampSmoothing(rawTool?.smoothing, toolSmoothFallback),
      smoothingAlgorithm: rawTool?.smoothingAlgorithm !== undefined
        ? normalizeSmoothingAlgorithm(rawTool.smoothingAlgorithm)
        : legacyAlgo
    };
  }
  const rawHl = (raw && raw.tools && raw.tools.highlighter) || null;
  const hl = merged.tools.highlighter || {};
  const hlColor = isLegacyBlackColor(hl.color) ? HIGHLIGHTER_DEFAULT_COLOR : hl.color;
  const hlStabFallback = (rawHl?.smoothing === 0 && raw?.stabilization === undefined) ? 0 : legacyStabilization;
  const hlSmoothFallback = hasRawTopSmoothing
    ? legacySmoothing
    : DEFAULT_TOOLBAR_SETTINGS.tools.highlighter.smoothing;
  merged.tools.highlighter = {
    color: typeof hlColor === 'string' ? hlColor : HIGHLIGHTER_DEFAULT_COLOR,
    width: typeof hl.width === 'number' ? hl.width : 3,
    opacity: typeof hl.opacity === 'number'
      ? Math.max(0.1, Math.min(1.0, hl.opacity))
      : _defaultOpacityFor('highlighter'),
    style: _normalizeStyle(hl.style),
    cumulativeOverlap: typeof rawHl?.cumulativeOverlap === 'boolean'
      ? rawHl.cumulativeOverlap
      : DEFAULT_TOOLBAR_SETTINGS.tools.highlighter.cumulativeOverlap,
    stabilization: _clampSmoothing(rawHl?.stabilization, hlStabFallback),
    stabilizerAlgorithm: rawHl?.stabilizerAlgorithm !== undefined
      ? normalizeStabilizerAlgorithm(rawHl.stabilizerAlgorithm)
      : legacyStabilizerAlgo,
    lazyString: typeof rawHl?.lazyString === 'boolean' ? rawHl.lazyString : legacyLazyString,
    pressureSmoothing: _clampSmoothing(rawHl?.pressureSmoothing, legacyPressureSmoothing),
    smoothing: _clampSmoothing(rawHl?.smoothing, hlSmoothFallback),
    smoothingAlgorithm: rawHl?.smoothingAlgorithm !== undefined
      ? normalizeSmoothingAlgorithm(rawHl.smoothingAlgorithm)
      : legacyAlgo
  };

  // Migrazione legacy: autoShapeEnabled → snapLines/snapShapes
  if (raw && typeof raw.snapLines !== 'boolean' && typeof raw.snapShapes !== 'boolean') {
    if (typeof raw.autoShapeEnabled === 'boolean') {
      merged.snapLines  = raw.autoShapeEnabled;
      merged.snapShapes = raw.autoShapeEnabled;
    }
  }
  merged.snapLines = merged.snapLines !== false;
  merged.snapEndpoints = merged.snapEndpoints !== false;
  merged.snapMidpoints = merged.snapMidpoints !== false;
  merged.lineAngleOrigin = merged.lineAngleOrigin === 'y' ? 'y' : 'x';

  // Migrazione soft: snapShapes → toggle per categoria
  const hasPerShape = raw && (
    typeof raw.snapCircles === 'boolean' ||
    typeof raw.snapRectangles === 'boolean' ||
    typeof raw.snapTriangles === 'boolean' ||
    typeof raw.snapArrows === 'boolean' ||
    typeof raw.snapMathSymbols === 'boolean' ||
    typeof raw.snapGreekLetters === 'boolean' ||
    typeof raw.snapNumbers === 'boolean'
  );
  if (!hasPerShape && raw && typeof raw.snapShapes === 'boolean') {
    merged.snapCircles      = raw.snapShapes;
    merged.snapRectangles   = raw.snapShapes;
    merged.snapTriangles    = raw.snapShapes;
    merged.snapArrows       = raw.snapShapes;
    merged.snapMathSymbols  = false;
    merged.snapGreekLetters = false;
    merged.snapNumbers      = false;
  } else {
    merged.snapCircles      = merged.snapCircles      !== false;
    merged.snapRectangles   = merged.snapRectangles   !== false;
    merged.snapTriangles    = merged.snapTriangles    !== false;
    merged.snapArrows       = merged.snapArrows       !== false;
    merged.snapMathSymbols  = merged.snapMathSymbols  === true;
    merged.snapGreekLetters = merged.snapGreekLetters === true;
    merged.snapNumbers      = merged.snapNumbers      === true;
  }
  merged.snapShapes = !!(
    merged.snapCircles ||
    merged.snapRectangles ||
    merged.snapTriangles ||
    merged.snapArrows ||
    merged.snapMathSymbols ||
    merged.snapGreekLetters ||
    merged.snapNumbers
  );
  merged.cadEnabled          = merged.cadEnabled === true;
  merged.cadShowDimensions   = merged.cadShowDimensions !== false;
  merged.cadAngleUnit = normalizeAngleUnit(merged.cadAngleUnit);
  merged.cadUnit             = normalizeCadUnit(merged.cadUnit);
  merged.cadPageScales = normalizeCadPageScales(merged.cadPageScales);
  merged.cadScaleDenominator = normalizeCadScaleDenominator(merged.cadScaleDenominator);

  merged.eraserSize      = Math.max(1, Math.min(5, merged.eraserSize || 3));
  merged.eraserMode      = merged.eraserMode === 'point' ? 'point' : 'stroke';
  merged.lassoMode       = merged.lassoMode === 'rect' ? 'rect' : 'freehand';
  merged.lassoSelectInk  = merged.lassoSelectInk !== false;
  merged.lassoSelectText = merged.lassoSelectText !== false;
  const activeConfForSmoothing = merged.tools[merged.activeTool];
  merged.smoothing       = activeConfForSmoothing
    ? activeConfForSmoothing.smoothing
    : legacySmoothing;
  merged.smoothingAlgorithm = activeConfForSmoothing
    ? activeConfForSmoothing.smoothingAlgorithm
    : legacyAlgo;
  merged.stabilization   = activeConfForSmoothing
    ? activeConfForSmoothing.stabilization
    : legacyStabilization;
  merged.stabilizerAlgorithm = activeConfForSmoothing
    ? activeConfForSmoothing.stabilizerAlgorithm
    : legacyStabilizerAlgo;
  merged.lazyString      = activeConfForSmoothing
    ? !!activeConfForSmoothing.lazyString
    : legacyLazyString;
  merged.pressureSmoothing = activeConfForSmoothing
    ? activeConfForSmoothing.pressureSmoothing
    : legacyPressureSmoothing;
  merged.recentColors = Array.isArray(merged.recentColors) ? merged.recentColors.slice() : [];

  merged.paperColor      = _normalizeHexOrNull(merged.paperColor);
  merged.patternColor    = _normalizeHexOrNull(merged.patternColor);
  merged.showMargins     = merged.showMargins !== false;
  merged.patternSpacing  = merged.patternSpacing === 'tight' || merged.patternSpacing === 'wide'
    ? merged.patternSpacing
    : 'normal';
  merged.pageOrientation = merged.pageOrientation === 'landscape' ? 'landscape' : 'portrait';

  const rawText = (raw && raw.text) || {};
  const rawLH = Number(rawText.lineHeight);
  merged.text = {
    fontFamily: VALID_TEXT_FONTS.includes(rawText.fontFamily) ? rawText.fontFamily : 'sans',
    fontSize: typeof rawText.fontSize === 'number'
      ? Math.max(10, Math.min(72, Math.round(rawText.fontSize)))
      : 18,
    bold: !!rawText.bold,
    italic: !!rawText.italic,
    underline: !!rawText.underline,
    strikethrough: !!rawText.strikethrough,
    highlightColor: _normalizeHexOrNull(rawText.highlightColor),
    lineHeight: Number.isFinite(rawLH) && rawLH >= 1.0 && rawLH <= 3.0 ? Math.round(rawLH * 100) / 100 : 1.35,
    align: VALID_TEXT_ALIGNS.includes(rawText.align) ? rawText.align : 'left',
    color: _normalizeHexOrNull(rawText.color) || '#000000'
  };

  delete merged.autoShapeEnabled;
  delete merged.subbarVisible;
  return merged;
}

export function initToolbarSettings(notebookSettings = null) {
  const lastSaved = _readLastSavedToolbarSettings();
  _current = notebookSettings ? _normalize(notebookSettings) : _normalize(lastSaved || null);
  // Lo stato schermo intero / compatto segue lo stato globale attivo dell'app
  _current.compactMode = isAppFullscreen();

  if (notebookSettings && VALID_TOOLS.includes(notebookSettings.activeTool)) {
    _activeTool = notebookSettings.activeTool;
  } else if (lastSaved && VALID_TOOLS.includes(lastSaved.activeTool)) {
    _activeTool = lastSaved.activeTool;
  } else {
    _activeTool = _current.activeTool || DEFAULT_TOOLBAR_SETTINGS.activeTool;
  }
  _current.activeTool = _activeTool;

  _syncRuntime();
  _applyCompactToDOM(!!_current.compactMode);
  emit('toolbar-settings:changed', {
    changed: ['init'],
    settings: _current,
    activeTool: _activeTool
  });
  return _current;
}

export function getToolbarSettings() {
  if (!_current) initToolbarSettings(null);
  return _current;
}

export function getActiveTool() { return _activeTool; }

export function getActiveToolConfig() {
  if (!_current) initToolbarSettings(null);
  return _current.tools[_activeTool] || { color: '#000000', width: 3, opacity: 1.0 };
}

export function getEraserRadius() {
  const lvl = Math.max(1, Math.min(5, state.eraserSize || 3));
  return ERASER_RADII[lvl - 1];
}

export function getToolbarSettingsForSave() {
  if (!_current) initToolbarSettings(null);
  return {
    activeTool:       _activeTool,
    tools:            JSON.parse(JSON.stringify(_current.tools)),
    text:             { ..._current.text },
    eraserSize:       _current.eraserSize,
    eraserMode:       _current.eraserMode,
    lassoMode:        _current.lassoMode,
    lassoSelectInk:   _current.lassoSelectInk,
    lassoSelectText:  _current.lassoSelectText,
    snapLines:        _current.snapLines,
    snapEndpoints:    _current.snapEndpoints !== false,
    snapMidpoints:    _current.snapMidpoints !== false,
    lineAngleOrigin:  _current.lineAngleOrigin,
    snapShapes:       _current.snapShapes,
    snapCircles:      _current.snapCircles,
    snapRectangles:   _current.snapRectangles,
    snapTriangles:    _current.snapTriangles,
    snapArrows:       _current.snapArrows,
    snapMathSymbols:  _current.snapMathSymbols,
    snapGreekLetters: _current.snapGreekLetters,
    snapNumbers:      _current.snapNumbers,
    cadEnabled:       !!_current.cadEnabled,
    cadShowDimensions: _current.cadShowDimensions !== false,
    cadAngleUnit:     normalizeAngleUnit(_current.cadAngleUnit),
    cadUnit:          normalizeCadUnit(_current.cadUnit),
    cadPageScales: { ..._current.cadPageScales },
    cadScaleDenominator: normalizeCadScaleDenominator(_current.cadScaleDenominator),
    stabilization:       _current.stabilization,
    stabilizerAlgorithm: _current.stabilizerAlgorithm,
    lazyString:          !!_current.lazyString,
    pressureSmoothing:  _current.pressureSmoothing,
    smoothing:          _current.smoothing,
    smoothingAlgorithm: _current.smoothingAlgorithm,
    compactMode:        _current.compactMode,
    recentColors: _current.recentColors.slice(),
    paperColor:      _current.paperColor,
    patternColor:    _current.patternColor,
    showMargins:     _current.showMargins !== false,
    patternSpacing:  _current.patternSpacing || 'normal',
    pageOrientation: _current.pageOrientation || 'portrait'
  };
}

export function getInitialNewNotebookToolbarSettings() {
  const lastSaved = _readLastSavedToolbarSettings();
  const base = _normalize(lastSaved || null);
  base.paperColor = null;
  base.patternColor = null;
  base.compactMode = false;
  base.cadEnabled = false;
  base.cadShowDimensions = true;
  base.cadUnit = DEFAULT_CAD_UNIT;
  base.cadAngleUnit = 'deg';
  base.cadPageScales = {};
  base.cadScaleDenominator = DEFAULT_CAD_SCALE_DENOMINATOR;
  return base;
}

export function updateToolbarSettings(partial, opts = {}) {
  if (!_current) initToolbarSettings(null);
  const before = _current;
  const beforeActive = _activeTool;
  const patch = partial ? { ...partial } : {};

  if (patch.activeTool !== undefined) {
    _activeTool = _normalizeActiveTool(patch.activeTool);
    delete patch.activeTool;
  }

  // Se il chiamante passa smoothing/stabilization a livello top-level senza aver modificato
  // esplicitamente `patch.tools[_activeTool]`, applicalo allo strumento attivo.
  if (typeof patch.smoothing === 'number' && Number.isFinite(patch.smoothing)) {
    const nextSmoothing = _clampSmoothing(patch.smoothing, _current.smoothing);
    patch.smoothing = nextSmoothing;
    const prevToolSmoothing = _current.tools?.[_activeTool]?.smoothing;
    const passedToolConf = patch.tools && patch.tools[_activeTool];
    const activeToolConf = passedToolConf || _current.tools?.[_activeTool];
    const toolSmoothingExplicitlyChanged =
      passedToolConf &&
      typeof passedToolConf.smoothing === 'number' &&
      passedToolConf.smoothing !== prevToolSmoothing;
    if (activeToolConf && !toolSmoothingExplicitlyChanged) {
      patch.tools = {
        ..._current.tools,
        ...(patch.tools || {}),
        [_activeTool]: { ...activeToolConf, smoothing: nextSmoothing }
      };
    }
  }

  if (typeof patch.stabilization === 'number' && Number.isFinite(patch.stabilization)) {
    const nextStabilization = _clampSmoothing(patch.stabilization, _current.stabilization);
    patch.stabilization = nextStabilization;
    const prevToolStab = _current.tools?.[_activeTool]?.stabilization;
    const passedToolConf = patch.tools && patch.tools[_activeTool];
    const activeToolConf = passedToolConf || _current.tools?.[_activeTool];
    const toolStabExplicitlyChanged =
      passedToolConf &&
      typeof passedToolConf.stabilization === 'number' &&
      passedToolConf.stabilization !== prevToolStab;
    if (activeToolConf && !toolStabExplicitlyChanged) {
      patch.tools = {
        ..._current.tools,
        ...(patch.tools || {}),
        [_activeTool]: { ...activeToolConf, stabilization: nextStabilization }
      };
    }
  }

  if (patch.stabilizerAlgorithm !== undefined) {
    const nextStabAlgo = normalizeStabilizerAlgorithm(patch.stabilizerAlgorithm);
    patch.stabilizerAlgorithm = nextStabAlgo;
    const prevToolStabAlgo = _current.tools?.[_activeTool]?.stabilizerAlgorithm;
    const passedToolConf = patch.tools && patch.tools[_activeTool];
    const activeToolConf = passedToolConf || _current.tools?.[_activeTool];
    const toolStabAlgoExplicitlyChanged =
      passedToolConf &&
      typeof passedToolConf.stabilizerAlgorithm === 'string' &&
      normalizeStabilizerAlgorithm(passedToolConf.stabilizerAlgorithm) !== prevToolStabAlgo;
    if (activeToolConf && !toolStabAlgoExplicitlyChanged) {
      patch.tools = {
        ..._current.tools,
        ...(patch.tools || {}),
        [_activeTool]: { ...activeToolConf, stabilizerAlgorithm: nextStabAlgo }
      };
    }
  }

  if (patch.smoothingAlgorithm !== undefined) {
    const nextAlgo = normalizeSmoothingAlgorithm(patch.smoothingAlgorithm);
    patch.smoothingAlgorithm = nextAlgo;
    const prevToolAlgo = _current.tools?.[_activeTool]?.smoothingAlgorithm;
    const passedToolConf = patch.tools && patch.tools[_activeTool];
    const activeToolConf = passedToolConf || _current.tools?.[_activeTool];
    const toolAlgoExplicitlyChanged =
      passedToolConf &&
      typeof passedToolConf.smoothingAlgorithm === 'string' &&
      normalizeSmoothingAlgorithm(passedToolConf.smoothingAlgorithm) !== prevToolAlgo;
    if (activeToolConf && !toolAlgoExplicitlyChanged) {
      patch.tools = {
        ..._current.tools,
        ...(patch.tools || {}),
        [_activeTool]: { ...activeToolConf, smoothingAlgorithm: nextAlgo }
      };
    }
  }

  if (typeof patch.lazyString === 'boolean') {
    const nextLazy = patch.lazyString;
    const prevToolLazy = !!_current.tools?.[_activeTool]?.lazyString;
    const passedToolConf = patch.tools && patch.tools[_activeTool];
    const activeToolConf = passedToolConf || _current.tools?.[_activeTool];
    const toolLazyExplicitlyChanged =
      passedToolConf &&
      typeof passedToolConf.lazyString === 'boolean' &&
      passedToolConf.lazyString !== prevToolLazy;
    if (activeToolConf && !toolLazyExplicitlyChanged) {
      patch.tools = {
        ..._current.tools,
        ...(patch.tools || {}),
        [_activeTool]: { ...activeToolConf, lazyString: nextLazy }
      };
    }
  }

  if (typeof patch.pressureSmoothing === 'number' && Number.isFinite(patch.pressureSmoothing)) {
    const nextPS = _clampSmoothing(patch.pressureSmoothing, _current.pressureSmoothing);
    patch.pressureSmoothing = nextPS;
    const prevToolPS = _current.tools?.[_activeTool]?.pressureSmoothing;
    const passedToolConf = patch.tools && patch.tools[_activeTool];
    const activeToolConf = passedToolConf || _current.tools?.[_activeTool];
    const toolPSExplicitlyChanged =
      passedToolConf &&
      typeof passedToolConf.pressureSmoothing === 'number' &&
      passedToolConf.pressureSmoothing !== prevToolPS;
    if (activeToolConf && !toolPSExplicitlyChanged) {
      patch.tools = {
        ..._current.tools,
        ...(patch.tools || {}),
        [_activeTool]: { ...activeToolConf, pressureSmoothing: nextPS }
      };
    }
  }

  const changedKeys = Object.keys(patch);
  if (changedKeys.length > 0) {
    _current = _normalize({ ..._current, ...patch, activeTool: _activeTool });
  } else {
    _current.activeTool = _activeTool;
    const activeConf = _current.tools[_activeTool];
    if (activeConf && typeof activeConf.smoothing === 'number') {
      _current.smoothing = activeConf.smoothing;
    }
    if (activeConf && typeof activeConf.smoothingAlgorithm === 'string') {
      _current.smoothingAlgorithm = normalizeSmoothingAlgorithm(activeConf.smoothingAlgorithm);
    }
    if (activeConf && typeof activeConf.stabilization === 'number') {
      _current.stabilization = activeConf.stabilization;
    }
    if (activeConf && typeof activeConf.stabilizerAlgorithm === 'string') {
      _current.stabilizerAlgorithm = normalizeStabilizerAlgorithm(activeConf.stabilizerAlgorithm);
    }
    if (activeConf && typeof activeConf.lazyString === 'boolean') {
      _current.lazyString = activeConf.lazyString;
    }
    if (activeConf && typeof activeConf.pressureSmoothing === 'number') {
      _current.pressureSmoothing = activeConf.pressureSmoothing;
    }
  }

  _syncRuntime();
  _applyCompactToDOM(!!_current.compactMode);

  if (opts.persistLast !== false) {
    _writeLastSavedToolbarSettings({ ...getToolbarSettingsForSave(), cadPageScales: {} });
  }

  if (!opts.silent) {
    emit('toolbar-settings:changed', {
      changed: changedKeys.concat(beforeActive !== _activeTool ? ['activeTool'] : []),
      settings: _current,
      activeTool: _activeTool,
      before,
      beforeActive
    });
  }
  return _current;
}

export function resetToolbarSettings() {
  _current = _normalize(null);
  _activeTool = _current.activeTool;
  _syncRuntime();
  _applyCompactToDOM(!!_current.compactMode);
  emit('toolbar-settings:changed', { changed: ['reset'], settings: _current, activeTool: _activeTool });
  return _current;
}

export function onToolbarSettingsChanged(fn) {
  return on('toolbar-settings:changed', fn);
}
