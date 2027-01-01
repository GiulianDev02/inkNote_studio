/**
 * @module core/app-settings
 *
 * STORE IMPOSTAZIONI GLOBALI (cross-notebook).
 *
 * Persistenza: localStorage, chiave `inknote_settings` separata per account.
 * Contiene: theme, printTheme, handedness, dockSize, pressure*,
 *           scrollSensitivity, palmRejection,
 *           mainMenuOrder, mainMenuHidden (personalizzazione mainbar).
 *
 * NOTA palmRejection / fingerWriting:
 *   La preferenza salvata è `palmRejection` (storico).
 *   `state.fingerWriting` è il derivato (`!palmRejection`) usato
 *   da gestures.js per decidere se 1 dito disegna o fa pan.
 *
 * @see core/types.js  — AppSettings
 * @see features/toolbar/toolbar-settings.js
 */

import { profileKey } from './profile-scope.js';
import { state } from './state.js';
import { emit, on } from './events.js';
import {
  DEFAULT_INK_PIPELINE_CONFIG,
  DEFAULT_WIDTH_SMOOTHING_STRENGTH,
  normalizeInkPipelineConfig,
  normalizeWidthSmoothingStrength
} from '../../notebook/tools/filters/pipeline-config.js';
import {
  DEFAULT_BASE_JITTER_STRENGTH,
  normalizeBaseJitterStrength
} from '../../notebook/tools/filters/base-jitter-filter.js';
import {
  DEFAULT_DIAGONAL_WOBBLE_STRENGTH,
  normalizeDiagonalWobbleStrength
} from '../../notebook/tools/filters/diagonal-wobble-filter.js';
import {
  DEFAULT_LEGACY_SMOOTHING_STRENGTH,
  normalizeLegacySmoothingStrength
} from '../../notebook/tools/filters/post-smoothing.js';
import {
  DEFAULT_CURVE_INTERPOLATION,
  DEFAULT_CURVE_TENSION,
  normalizeCurveInterpolation,
  normalizeCurveTension
} from '../../notebook/render/stroke-geometry.js';

export const SETTINGS_STORAGE_KEY = 'inknote_settings';
const THEME_STORAGE_KEY = 'inknote_theme';

/** Menu validi per la mainbar (allineato a toolbar.js). */
export const MAIN_MENU_IDS = ['writing', 'text', 'selection', 'shapes', 'cad', 'page'];

/** Strumenti di scrittura ordinabili nel dock (ordine default: Penna -> Matita -> Stilografica -> Evidenziatore). */
export const WRITING_TOOL_IDS = ['marker', 'pencil', 'pen', 'highlighter'];

export const DEFAULT_SETTINGS = {
  theme: 'auto',
  printTheme: 'light',
  handedness: 'right',
  dockSize: 'medium',
  undoRedoSize: 'medium',
  pressureSensitivity: 50,
  pressureLight: 14,
  pressureHeavy: 340,
  pressureCurve: 34,
  pressureSpeedWeight: 20,
  adaptivePressure: true,
  scrollSensitivity: 50,
  palmRejection: true,
  horizontalScrollLock: true,
  invertDoubleTapZoom: false,
  zoomLocked: false,
  showPenCursor: true,
  screenConstantWidth: false,
  delegatedInk: false,
  useRawPointerUpdate: false,
  useDesynchronizedLiveCanvas: true,
  curveInterpolation: DEFAULT_CURVE_INTERPOLATION,
  curveTension: DEFAULT_CURVE_TENSION,
  baseJitterStrength: DEFAULT_BASE_JITTER_STRENGTH,
  diagonalWobbleStrength: DEFAULT_DIAGONAL_WOBBLE_STRENGTH,
  legacySmoothingStrength: DEFAULT_LEGACY_SMOOTHING_STRENGTH,
  widthSmoothingStrength: DEFAULT_WIDTH_SMOOTHING_STRENGTH,
  autoHideDock: false,
  showDeveloperOptions: false,
  deferGraphicsDuringInk: false,
  inkPipeline: { ...DEFAULT_INK_PIPELINE_CONFIG },

  // Sidebar pagine (thumbnails, drag, delete)
  // open:    se true, la sidebar viene mostrata al boot
  // position: 'left' | 'right'
  pagesSidebar: {
    open: false,
    position: 'left'
  },

  // Personalizzazione mainbar e ordine strumenti scrittura (gestite da toolbar.js)
  mainMenuOrder:     ['writing', 'text', 'selection', 'shapes', 'cad', 'page'],
  mainMenuHidden:    [],  // max 3 (min 3 visibili)
  writingToolsOrder: ['marker', 'pencil', 'pen', 'highlighter'],

  // Preferenze libreria (ordinamento, filtro preferiti, vista, dimensione card & testo sotto cover)
  librarySortBy: 'updatedAt', // 'updatedAt' | 'createdAt' | 'title' | 'pageCount'
  librarySortDir: 'desc',     // 'asc' | 'desc'
  libraryOnlyFavorites: false,
  libraryViewMode: 'grid',    // 'grid' | 'list'
  libraryCardSize: 'medium',  // 'small' | 'medium' | 'large'
  libraryShowTextBelow: true,
  libraryShowPagePreview: false
};

/** @type {typeof DEFAULT_SETTINGS|null} */
let _current = null;
let _hasUnpersistedPreview = false;

function _settingsValuesEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (a == null || b == null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!_settingsValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!_settingsValuesEqual(a[k], b[k])) return false;
  }
  return true;
}

export function normalizeUndoRedoSize(size) {
  return (size === 'small' || size === 'large') ? size : 'medium';
}

export function normalizeLibraryCardSize(size) {
  return (size === 'small' || size === 'large') ? size : 'medium';
}

// ------------------------------------------------------------
// Normalizzazione
// ------------------------------------------------------------
export function normalizeSettings(raw) {
  const out = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  out.undoRedoSize = normalizeUndoRedoSize(out.undoRedoSize);

  // mainMenuOrder: array con tutte le voci, senza duplicati/invalidi
  const seen = new Set();
  const order = [];
  for (const m of (Array.isArray(out.mainMenuOrder) ? out.mainMenuOrder : [])) {
    if (MAIN_MENU_IDS.includes(m) && !seen.has(m)) {
      order.push(m);
      seen.add(m);
    }
  }
  for (const m of MAIN_MENU_IDS) {
    if (!seen.has(m)) order.push(m);
  }
  out.mainMenuOrder = order;

  // writingToolsOrder: array con i 4 strumenti scrittura, senza duplicati/invalidi
  const seenTools = new Set();
  const toolOrder = [];
  for (const t of (Array.isArray(out.writingToolsOrder) ? out.writingToolsOrder : [])) {
    if (WRITING_TOOL_IDS.includes(t) && !seenTools.has(t)) {
      toolOrder.push(t);
      seenTools.add(t);
    }
  }
  for (const t of WRITING_TOOL_IDS) {
    if (!seenTools.has(t)) toolOrder.push(t);
  }
  out.writingToolsOrder = toolOrder;

  // mainMenuHidden: array di nomi validi, min 3 visibili
  const maxHidden = Math.max(0, MAIN_MENU_IDS.length - 3);
  const hiddenSet = new Set();
  for (const m of (Array.isArray(out.mainMenuHidden) ? out.mainMenuHidden : [])) {
    if (MAIN_MENU_IDS.includes(m) && !hiddenSet.has(m)) hiddenSet.add(m);
  }
  if (hiddenSet.size > maxHidden) {
    const limited = [...hiddenSet].slice(0, maxHidden);
    hiddenSet.clear();
    limited.forEach(m => hiddenSet.add(m));
  }
  out.mainMenuHidden = [...hiddenSet];

  // pagesSidebar: normalizza
  const ps = out.pagesSidebar || {};
  out.pagesSidebar = {
    open: !!ps.open,
    position: ps.position === 'right' ? 'right' : 'left'
  };

  out.autoHideDock = !!out.autoHideDock;
  out.showDeveloperOptions = out.showDeveloperOptions === true;
  out.deferGraphicsDuringInk = out.showDeveloperOptions && out.deferGraphicsDuringInk === true;
  if ('palmRejectionLevel' in out) delete out.palmRejectionLevel;
  out.horizontalScrollLock = out.horizontalScrollLock !== false;
  out.invertDoubleTapZoom = out.invertDoubleTapZoom === true;
  out.zoomLocked = !!out.zoomLocked;
  out.showPenCursor = out.showPenCursor !== false;
  out.screenConstantWidth = !!out.screenConstantWidth;
  out.delegatedInk = !!out.delegatedInk;
  out.useRawPointerUpdate = !!out.useRawPointerUpdate;
  out.useDesynchronizedLiveCanvas = out.useDesynchronizedLiveCanvas !== false;
  const rawPipe = (raw && typeof raw.inkPipeline === 'object' && raw.inkPipeline) ? raw.inkPipeline : null;
  const legacySplineOff = rawPipe && rawPipe.enableSplineCurves === false && raw?.curveInterpolation === undefined;
  out.curveInterpolation = normalizeCurveInterpolation(legacySplineOff ? 'linear' : out.curveInterpolation);
  out.curveTension = normalizeCurveTension(out.curveTension);
  out.baseJitterStrength = normalizeBaseJitterStrength(out.baseJitterStrength);
  out.diagonalWobbleStrength = normalizeDiagonalWobbleStrength(out.diagonalWobbleStrength);
  out.legacySmoothingStrength = normalizeLegacySmoothingStrength(out.legacySmoothingStrength);
  out.widthSmoothingStrength = normalizeWidthSmoothingStrength(out.widthSmoothingStrength);
  out.adaptivePressure = out.adaptivePressure !== false;
  out.inkPipeline = normalizeInkPipelineConfig(out.inkPipeline);
  if (!out.showDeveloperOptions) {
    out.inkPipeline.useLegacyLiveFilters = false;
    out.inkPipeline.disableVisualFilters = false;
  }

  const validSorts = ['updatedAt', 'createdAt', 'title', 'pageCount'];
  if (!validSorts.includes(out.librarySortBy)) out.librarySortBy = 'updatedAt';
  out.librarySortDir = out.librarySortDir === 'asc' ? 'asc' : 'desc';
  out.libraryOnlyFavorites = !!out.libraryOnlyFavorites;
  out.libraryViewMode = out.libraryViewMode === 'list' ? 'list' : 'grid';
  out.libraryCardSize = normalizeLibraryCardSize(out.libraryCardSize);
  out.libraryShowTextBelow = !!out.libraryShowTextBelow;
  out.libraryShowPagePreview = !!out.libraryShowPagePreview;

  const clampNum = (v, min, max, fallback) =>
    (typeof v === 'number' && Number.isFinite(v)) ? Math.max(min, Math.min(max, v)) : fallback;

  out.pressureSensitivity = clampNum(out.pressureSensitivity, 0, 100, DEFAULT_SETTINGS.pressureSensitivity);
  out.pressureLight       = clampNum(out.pressureLight,       0, 100, DEFAULT_SETTINGS.pressureLight);
  out.pressureHeavy       = clampNum(out.pressureHeavy,       100, 500, DEFAULT_SETTINGS.pressureHeavy);
  out.pressureCurve       = clampNum(out.pressureCurve,       0, 100, DEFAULT_SETTINGS.pressureCurve);
  out.pressureSpeedWeight = clampNum(out.pressureSpeedWeight, 0, 100, DEFAULT_SETTINGS.pressureSpeedWeight);

  if (out.pressureSensitivity === 50 &&
      out.pressureHeavy === 340 &&
      out.pressureSpeedWeight === 20 &&
      ((out.pressureLight === 10 && out.pressureCurve === 60) ||
       (out.pressureLight === 18 && out.pressureCurve === 42) ||
       (out.pressureLight === 32 && out.pressureCurve === 14))) {
    out.pressureLight = DEFAULT_SETTINGS.pressureLight;
    out.pressureCurve = DEFAULT_SETTINGS.pressureCurve;
  }

  return out;
}

// ------------------------------------------------------------
// Persistenza
// ------------------------------------------------------------
function _normalizeTheme(value) {
  return (value === 'dark' || value === 'light' || value === 'auto') ? value : null;
}

function _readAppTheme() {
  try {
    return _normalizeTheme(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return null;
  }
}

function _writeAppTheme(theme) {
  const valid = _normalizeTheme(theme) || DEFAULT_SETTINGS.theme;
  try { localStorage.setItem(THEME_STORAGE_KEY, valid); } catch {}
}

function _readFromStorage({ applyAppTheme = true } = {}) {
  try {
    const raw = localStorage.getItem(profileKey(SETTINGS_STORAGE_KEY));
    const settings = normalizeSettings(raw ? JSON.parse(raw) : null);
    if (applyAppTheme) {
      const appTheme = _readAppTheme();
      if (appTheme) settings.theme = appTheme;
    }
    return settings;
  } catch {
    const settings = normalizeSettings(null);
    if (applyAppTheme) {
      const appTheme = _readAppTheme();
      if (appTheme) settings.theme = appTheme;
    }
    return settings;
  }
}

function _writeToStorage({ writeTheme = false } = {}) {
  try { localStorage.setItem(profileKey(SETTINGS_STORAGE_KEY), JSON.stringify(_current)); } catch {}
  if (writeTheme || _readAppTheme() === null) {
    _writeAppTheme(_current.theme);
  }
  _hasUnpersistedPreview = false;
}

// ------------------------------------------------------------
// Derivazioni
// ------------------------------------------------------------
function _computeIsDark(settings) {
  if (settings.theme === 'dark')  return true;
  if (settings.theme === 'light') return false;
  return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

// Sul desktop senza touch il tasto primario può disegnare nello strumento
// temporaneo. Non scrivere nelle preferenze e non cambiare il gesto sul tablet.
let mouseSketch = false;
export function setMouseSketch(enabled) {
  mouseSketch = enabled;
  _syncPointerMode(getSettings());
}

function _syncPointerMode(settings) {
  const mouseOnly = state.platform?.isDesktop && !state.platform.hasTouch;
  state.palmRejection = !(mouseSketch && mouseOnly) && settings.palmRejection !== false;
  // Derivato: fingerWriting è l'inverso di palmRejection.
  // Letto da gestures.js e dispatcher.js per decidere chi disegna.
  state.fingerWriting = !state.palmRejection;
}

function _syncRuntime(settings) {
  state.isDarkMode    = _computeIsDark(settings);
  _syncPointerMode(settings);
  state.horizontalScrollLock = settings.horizontalScrollLock !== false;
  state.zoomLocked = !!settings.zoomLocked;
  state.settings      = Object.freeze({ ...settings });
}

// ------------------------------------------------------------
// Applicazione effetti DOM
// ------------------------------------------------------------
function _applyThemeToDOM(isDark) {
  document.documentElement?.classList?.toggle('dark', isDark);
  document.body?.classList?.toggle('dark', isDark);
  const themeMeta = document.querySelector?.('meta[name="theme-color"]');
  if (themeMeta) themeMeta.setAttribute('content', isDark ? '#1E2025' : '#F7F7F8');
  const statusBarMeta = document.querySelector?.('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (statusBarMeta) statusBarMeta.setAttribute('content', isDark ? 'black-translucent' : 'default');
  // L'icona sole/luna in #themeToggleBtn è gestita via CSS
  // (regole body.dark #themeToggleBtn .theme-icon-* in toolbar.css).
  // Non serve cambiare innerHTML del bottone.
}

function _applyHandednessToDOM(handedness) {
  document.body.classList.toggle('handed-left', handedness === 'left');
}

function _applyDockSizeToDOM(dockSize) {
  const size = (dockSize === 'small' || dockSize === 'large') ? dockSize : 'medium';
  document.body.dataset.dockSize = size;
}

function _applyUndoRedoSizeToDOM(undoRedoSize) {
  document.body.dataset.undoRedoSize = normalizeUndoRedoSize(undoRedoSize);
}

// ------------------------------------------------------------
// API pubblica
// ------------------------------------------------------------

export function initSettings() {
  if (_current) return _current;

  _current = _readFromStorage();
  _syncRuntime(_current);
  _applyThemeToDOM(state.isDarkMode);
  _applyHandednessToDOM(_current.handedness);
  _applyDockSizeToDOM(_current.dockSize);
  _applyUndoRedoSizeToDOM(_current.undoRedoSize);

  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (_current.theme !== 'auto') return;
      const wasDark = state.isDarkMode;
      state.isDarkMode = _computeIsDark(_current);
      if (wasDark !== state.isDarkMode) {
        _applyThemeToDOM(state.isDarkMode);
        emit('settings:changed', {
          changed: ['theme.effective'],
          settings: _current,
          before: _current
        });
      }
    });
  }

  return _current;
}

export function getSettings() {
  if (!_current) initSettings();
  return _current;
}

// Replace the entire profile. Do not retain unknown keys from another owner.
// The visual app theme lives globally in `inknote_theme` so login/switch never flashes.
export function reloadAccountSettings() {
  _hasUnpersistedPreview = false;
  const appTheme = _readAppTheme();
  const next = _readFromStorage({ applyAppTheme: false });
  if (appTheme) {
    next.theme = appTheme;
  } else if (next.theme === 'dark' || next.theme === 'light') {
    // One-time migration for users upgrading from account-scoped theme storage
    _writeAppTheme(next.theme);
  }
  return updateSettings(next, { replace: true, persist: false });
}

export function updateSettings(partial, opts = {}) {
  if (!_current) initSettings();

  const before = _current;
  const next = normalizeSettings(opts.replace ? partial : { ..._current, ...partial });
  const partialKeys = Object.keys(partial || {});
  const changed = [];
  for (let i = 0; i < partialKeys.length; i++) {
    const k = partialKeys[i];
    if (!_settingsValuesEqual(before[k], next[k])) {
      changed.push(k);
    }
  }
  const themeChanged = changed.includes('theme');
  // A manual restore must fail before changing the UI if storage is full.
  if (opts.requireStorage) {
    const key = profileKey(SETTINGS_STORAGE_KEY);
    const prevProfileRaw = localStorage.getItem(key);
    localStorage.setItem(key, JSON.stringify(next));
    try {
      if (themeChanged || _readAppTheme() !== next.theme) {
        localStorage.setItem(THEME_STORAGE_KEY, _normalizeTheme(next.theme) || DEFAULT_SETTINGS.theme);
      }
    } catch (err) {
      if (prevProfileRaw === null) localStorage.removeItem(key);
      else localStorage.setItem(key, prevProfileRaw);
      throw err;
    }
    _hasUnpersistedPreview = false;
  }
  _current = next;

  const wasDark = state.isDarkMode;
  _syncRuntime(_current);
  const effectiveThemeChanged = wasDark !== state.isDarkMode;

  const shouldPersist = opts.persist !== false;
  if (opts.requireStorage || opts.replace) {
    _hasUnpersistedPreview = false;
  } else if (shouldPersist) {
    if (changed.length > 0 || _hasUnpersistedPreview) {
      _writeToStorage({ writeTheme: themeChanged || _readAppTheme() !== _current.theme });
    }
  } else if (changed.length > 0) {
    _hasUnpersistedPreview = true;
  }

  if (changed.length === 0 && !effectiveThemeChanged) {
    return _current;
  }

  if (changed.includes('theme') || effectiveThemeChanged) _applyThemeToDOM(state.isDarkMode);
  if (changed.includes('handedness'))                     _applyHandednessToDOM(_current.handedness);
  if (changed.includes('dockSize'))                       _applyDockSizeToDOM(_current.dockSize);
  if (changed.includes('undoRedoSize'))                   _applyUndoRedoSizeToDOM(_current.undoRedoSize);

  if (!opts.silent) {
    const emittedChanged = effectiveThemeChanged && !changed.includes('theme') && !changed.includes('theme.effective')
      ? [...changed, 'theme.effective']
      : changed;
    emit('settings:changed', { changed: emittedChanged, settings: _current, before });
  }
  return _current;
}

export function resetSettings(opts = {}) {
  return updateSettings({ ...DEFAULT_SETTINGS }, opts);
}

export function onSettingsChanged(fn) {
  return on('settings:changed', fn);
}

export function getScrollSensitivity() {
  const s = _current || getSettings();
  const v = (typeof s.scrollSensitivity === 'number') ? s.scrollSensitivity : 50;
  return Math.max(0.2, v / 50);
}
