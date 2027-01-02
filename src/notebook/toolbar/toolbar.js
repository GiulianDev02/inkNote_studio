/**
 * @module features/toolbar/toolbar
 *
 * FEATURE TOOLBAR v2.3 — mainbar + dock contestuali + colori foglio
 *                          + drag&drop mainbar (long-press)
 *                          + stile tratto (solid/dashed/dotted/dash-dot).
 *
 * Interazione mainbar:
 *   - Long-press (450ms) su un .main-menu-btn → drag mode
 *   - Trascina orizzontale → riordina
 *   - Trascina giù (sotto la mainbar) → nasconde (con regole min 3 + no attivo)
 *   - Le modalità nascoste appaiono nel menu ⋯ con bottoni "Mostra X"
 *
 * NOTA drag: i listener pointermove/up sono su document (non sul bottone)
 * e NON usiamo setPointerCapture. Motivo: durante il drag, per riordinare
 * chiamiamo insertBefore(), che rimuove e reinserisce il nodo nel DOM.
 * La spec Pointer Events dice che rimuovere un elemento con pointer capture
 * attivo lo rilascia automaticamente → i pointermove successivi non
 * arriverebbero più al bottone e il drag si bloccherebbe dopo il primo move.
 * Con i listener su document il capture non serve e il drag resta stabile.
 */

import './toolbar.css';
import toolbarHtml from './toolbar.html?raw';

import { state, authState } from '../../shared/core/state.js';
import { features } from '../../shared/auth/app-features.js';
import { on, emit } from '../../shared/core/events.js';
import { showToast } from '../../shared/ui-components/toast.js';
import { refreshWallLayers } from '../tools/cad/parametric/page-wall-layer.js';
import {
  updateSettings, getSettings, onSettingsChanged, MAIN_MENU_IDS, WRITING_TOOL_IDS
} from '../../shared/core/app-settings.js';
import {
  getToolbarSettings, getActiveTool, getActiveToolConfig,
  updateToolbarSettings, STROKE_STYLES,
  onToolbarSettingsChanged
} from './toolbar-settings.js';
import { normalizeSmoothingAlgorithm } from '../tools/filters/post-smoothing.js';
import { normalizeStabilizerAlgorithm } from '../tools/filters/live-stabilizer.js';
import {
  PENCIL_HARDNESS_GRADES,
  DEFAULT_PENCIL_HARDNESS,
  normalizePencilHardness
} from '../../shared/core/stylus-data.js';
import {
  RECENT_COLORS_MAX,
  normalizeHexColor,
  pushRecentColor,
  colorsEqual
} from './color-palette.js';
import { createColorPopoverController } from './color-popover.js';
import {
  changeBackgroundPattern,
  changePatternSpacing,
  changePageOrientation,
  insertPageAt,
  duplicatePage,
  applyPageStyleToAll,
  clearCurrentPage
} from '../editor/pages.js';
import { pushHistory, flushHistory, syncHistoryToPage } from '../history/history.js';
import {
  openSymbolCalibrationModal,
  updateCalibrateSymbolsBadge
} from '../tools/shapes/symbol-calibration-modal.js';
import {
  pageCadScale,
  CAD_STANDARD_SCALES,
  computePageAreaCad,
  formatCadScaleRatio,
  formatItalianNumber,
  normalizeCadScaleDenominator,
  normalizeCadUnit,
  parseCadNumberInput
} from '../tools/cad/cad-scale.js';
import { getActiveUserSymbolProfile, finalizePendingShape } from '../tools/shapes/shapes.js';
import { requestCadScale, startCadPlacement, cancelPendingCadDimension } from '../tools/cad/cad-dimension-controller.js';
import {
  startCadCalibration,
  cancelCadCalibration
} from '../tools/cad/cad-calibration.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from '../render/canvas-helpers.js';
import { scheduleSave } from '../../shared/persistence/autosave.js';
import { viewportCompositor } from '../editor/viewport-compositor.js';
import { setCanvasCursor } from '../tools/pointer-utils.js';
import { getDefaultPaperColors } from '../render/paper-pattern-spec.js';
import {
  clearSelection, hasLassoSelection, hasLassoClipboard,
  copySelection, cutSelection, pasteSelection, duplicateSelection, deleteSelection
} from '../tools/selection/lazo.js';
import {
  getActiveTextStyle, getActiveTextBox, applyTextStylePatch,
  applyListPrefixToActiveText,
  editSelectedTextBox, deleteSelectedTextBox, clearTextBoxSelection,
  refocusActiveTextEditorIfEditing, refreshActiveTextEditorTheme
} from '../tools/text.js';
import { clearLaserOverlay } from '../tools/laser.js';
import {
  createDockAutoHideController,
  DEFAULT_WRITING_INACTIVITY_MS,
  resolveSecondaryToolbarMenuAction,
  shouldKeepSecondaryToolbarCollapsedOnAutoHide
} from './dock-autohide.js';
import {
  createHoverPreviewChannel,
  isHoverPreviewPointerEvent,
  shouldAllowHoverPreviewAfterStroke,
  resolveConfigPopoverTargetTool,
  resolveToolToActivateOnPopoverEdit,
  canAutoCloseHoverPopover
} from './toolbar-hover-preview.js';
import { getDefaultCanvasCursorForTool } from '../tools/pen-cursor-helpers.js';
import { syncBodyInkCursorClass } from '../tools/pen-cursor.js';
import {
  initAppFullscreenSync,
  toggleAppFullscreen,
  onAppFullscreenChange
} from '../../shared/core/fullscreen.js';
import {
  createFloatingMenu,
  closeAllFloatingMenus,
  registerExternalMenuCloser,
  isFloatingMenuOpen
} from '../../shared/ui-components/floating-menu.js';
import {
  computeFloatingMenuPosition,
  getVisualViewportRect
} from '../../shared/ui-components/floating-menu-position.js';
import { createHorizontalLongPressReorder } from '../../shared/ui-components/horizontal-drag-reorder.js';
import './tool-dock.js';

let _mounted = false;
let _hintShownThisSession = false;

// ============================================================
// MENU CONTESTUALE (runtime-only)
// ============================================================
let _submenuSwitchTimer = null;
const MENU_SWITCH_ORDER = { writing: 0, text: 1, selection: 2, shapes: 3, cad: 4, page: 5 };

function _syncQuickPopoverBodyClass() {
  if (typeof document === 'undefined' || !document.body) return;
  const open = isShapesPopoverOpen() || isCadPopoverOpen() || isPagePopoverOpen();
  const wasOpen = document.body.classList.contains('quick-popover-open');
  document.body.classList.toggle('quick-popover-open', open);
  if (open !== wasOpen) {
    emit('toolbar:quick-popover-changed', { open });
  }
}

function _markSubmenuSwitching(durationMs = 220) {
  if (typeof document === 'undefined' || !document.body) return;
  document.body.classList.add('submenu-switching');
  if (_submenuSwitchTimer) clearTimeout(_submenuSwitchTimer);
  _submenuSwitchTimer = setTimeout(() => {
    document.body.classList.remove('submenu-switching');
    _submenuSwitchTimer = null;
  }, durationMs);
}

function _getCurrentlyOpenMenuKey() {
  if (isShapesPopoverOpen()) return 'shapes';
  if (isCadPopoverOpen()) return 'cad';
  if (isPagePopoverOpen()) return 'page';
  if (!_secondaryCollapsed && !document.body.classList.contains('secondary-toolbar-collapsed')) {
    return _previewMainMenu || _mainMenu;
  }
  return null;
}

function _triggerSubmenuEnter(el, targetKey, fromKey = null) {
  if (!el) return;
  const fromIdx = fromKey && fromKey in MENU_SWITCH_ORDER ? MENU_SWITCH_ORDER[fromKey] : -1;
  const toIdx = targetKey && targetKey in MENU_SWITCH_ORDER ? MENU_SWITCH_ORDER[targetKey] : -1;
  const isSwitch = fromKey !== null && fromKey !== targetKey && fromIdx >= 0 && toIdx >= 0;
  el.classList.remove('submenu-enter', 'submenu-enter-left', 'submenu-enter-right');
  // Force reflow so switching directly between menus restarts the subtle transition cleanly.
  void el.offsetWidth;
  if (isSwitch) {
    el.classList.add(toIdx > fromIdx ? 'submenu-enter-right' : 'submenu-enter-left');
  } else {
    el.classList.add('submenu-enter');
  }
  if (el._submenuEnterTimer) clearTimeout(el._submenuEnterTimer);
  el._submenuEnterTimer = setTimeout(() => {
    el.classList.remove('submenu-enter', 'submenu-enter-left', 'submenu-enter-right');
    el._submenuEnterTimer = null;
  }, 220);
}

/** @type {'writing'|'text'|'selection'} */
let _mainMenu = 'writing';
let _secondaryCollapsed = false;
let _toolConfigOpenFor = null;
let _previewMainMenu = null;
let _previewToolConfigFor = null;
let _previewQuickPopover = null;
let _lastHoverPointerType = 'mouse';
let _toolPopoverPointerDown = false;
let _toolPopoverSelectOpen = false;
let _quickPopoverPointerDown = false;
let _modeHoverRestoreState = null;
let _hoverWindowListenersAttached = false;
let _lastCanvasPenUpAt = 0;

function _shouldPinOnClick() {
  if (!state.settings?.autoHideDock) return true;
  return _lastHoverPointerType !== 'mouse' && _lastHoverPointerType !== 'pen';
}

function _shouldDefaultCollapseAutoHide() {
  return shouldKeepSecondaryToolbarCollapsedOnAutoHide({
    autoHideDock: !!state.settings?.autoHideDock,
    fingerWriting: !!state.fingerWriting
  });
}

function _hasActiveColorInputInQuickPopover() {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement;
  if (!active || active.tagName !== 'INPUT' || active.type !== 'color') return false;
  const pagePop = document.getElementById('pagePopover');
  return Boolean(pagePop && pagePop.contains(active));
}

function _syncHoverPreviewBodyClasses() {
  if (typeof document === 'undefined' || !document.body) return;
  document.body.classList.toggle('dock-hover-preview', Boolean(_previewMainMenu));
  document.body.classList.toggle(
    'dock-popover-hover-preview',
    Boolean(_previewToolConfigFor || _previewQuickPopover)
  );
}

const _dockAutoHide = createDockAutoHideController({
  inactivityDelayMs: DEFAULT_WRITING_INACTIVITY_MS,
  enabled: false,
  onVisibilityChange: (hidden) => {
    if (hidden) {
      _cancelAllHoverPreviews();
      closeAllEditorMenus();
    }
    document.body.classList.toggle('dock-auto-hidden', hidden);
    _syncMainMenuButtonsUI();
    emit('toolbar:menu-changed', { menu: _mainMenu, collapsed: _secondaryCollapsed || hidden });
  }
});

const WRITING_TOOLS = ['pen', 'pencil', 'marker', 'highlighter'];
const STATIONERY_TOOLS = ['marker', 'pencil', 'pen', 'highlighter', 'eraser'];
const STYLE_CAPABLE_TOOLS = ['pen', 'pencil', 'marker'];
const SECONDARY_MODES = ['writing', 'text', 'selection'];
const TOOL_LABELS = {
  marker: 'Penna',
  pencil: 'Matita',
  pen: 'Stilografica',
  highlighter: 'Evidenziatore',
  eraser: 'Gomma'
};
let _lastWritingTool = 'marker';

const MENU_TO_DEFAULT_TOOL = {
  writing:   null,
  text:      'text',
  selection: 'lasso',
  shapes:    null,
  cad:       null,
  page:      null
};

const MENU_META = {
  writing: {
    label: 'Scrittura',
    svg: '<svg class="ui-menu-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/></svg>'
  },
  text: {
    label: 'Testo',
    svg: '<svg class="ui-menu-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" x2="15" y1="20" y2="20"/><line x1="12" x2="12" y1="4" y2="20"/></svg>'
  },
  selection: {
    label: 'Selezione',
    svg: '<svg class="ui-menu-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 22a5 5 0 0 1-2-4"/><path d="M3.3 14A6.8 6.8 0 0 1 2 10c0-4.4 4.5-8 10-8s10 3.6 10 8-4.5 8-10 8a12 12 0 0 1-5-1"/><path d="M5 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"/></svg>'
  },
  shapes: {
    label: 'Forme',
    svg: '<svg class="ui-menu-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z"/><rect x="3" y="14" width="7" height="7" rx="1"/><circle cx="17.5" cy="17.5" r="3.5"/></svg>'
  },
  cad: {
    label: 'CAD',
    svg: '<svg class="ui-menu-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.3 8.7 8.7 21.3c-1 1-2.5 1-3.4 0l-2.6-2.6c-1-1-1-2.5 0-3.4L15.3 2.7c1-1 2.5-1 3.4 0l2.6 2.6c1 1 1 2.5 0 3.4Z"/><path d="m7.5 10.5 2 2"/><path d="m10.5 7.5 2 2"/><path d="m13.5 4.5 2 2"/><path d="m4.5 13.5 2 2"/></svg>'
  },
  page: {
    label: 'Foglio',
    svg: '<svg class="ui-menu-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>'
  }
};

// ============================================================
// MOUNT
// ============================================================

export function mountToolbar() {
  if (_mounted || document.getElementById('mainHeader')) {
    _mounted = true;
    return;
  }
  const mount = document.getElementById('toolbarMount');
  if (!mount) return;
  mount.insertAdjacentHTML('beforebegin', toolbarHtml);
  mount.remove();
  _setupColorPopover();
  _setupMenuOverflow();
  _setupToolConfigPopover();
  _setupShapesPopover();
  _setupCadPopover();
  on('cad:scale-updated', () => {
    if (hasLassoSelection()) clearSelection();
    refreshWallLayers();
    wallTool?.updateControls();
    applyCadControlsToUI();
  });
  on('editor:page-count-changed', () => {
    wallTool?.pageChanged();
    if (isCadPopoverOpen()) applyCadControlsToUI();
  });
  on('cad:open-scale', page => {
    if (!state.pages.includes(page) || state.isDrawing) return;
    if (page !== state.pages[state.activePageIndex]) {
      flushHistory();
      if (hasLassoSelection()) clearSelection();
      state.activePageIndex = state.pages.indexOf(page);
      syncHistoryToPage();
      emit('editor:page-count-changed');
    }
    showCadPopover();
  });
  _setupPagePopover();
  registerExternalMenuCloser('colorPopover', hideColorPickerPopover, {
    isOpen: () => _colorPopover.isOpen(),
    containsTarget: (target) => _colorPopover.containsTarget(target)
  });
  registerExternalMenuCloser('toolConfigPopover', hideToolConfigPopover, {
    isOpen: isToolConfigPopoverOpen,
    containsTarget: (target) => {
      const popover = document.getElementById('toolConfigPopover');
      const activeTrigger = _toolConfigOpenFor
        ? document.getElementById(`btnTool-${_toolConfigOpenFor}`)
        : null;
      return Boolean((popover && popover.contains(target)) || (activeTrigger && activeTrigger.contains(target)));
    }
  });
  const isMainMenuTrigger = (target) => Boolean(
    target && typeof target.closest === 'function' && target.closest('#mainMenuBar .main-menu-btn')
  );
  registerExternalMenuCloser('shapesPopover', hideShapesPopover, {
    isOpen: isShapesPopoverOpen,
    containsTarget: (target) => Boolean(
      document.getElementById('shapesPopover')?.contains(target) ||
      isMainMenuTrigger(target)
    )
  });
  registerExternalMenuCloser('cadPopover', hideCadPopover, {
    isOpen: isCadPopoverOpen,
    containsTarget: (target) => Boolean(
      document.getElementById('cadPopover')?.contains(target) ||
      isMainMenuTrigger(target)
    )
  });
  registerExternalMenuCloser('pagePopover', hidePagePopover, {
    isOpen: isPagePopoverOpen,
    containsTarget: (target) => Boolean(
      document.getElementById('pagePopover')?.contains(target) ||
      isMainMenuTrigger(target)
    )
  });
  _setupDockButtons();
  _setupSecondaryToolbarScrollCues();
  _setupUtilityModeButtons();
  _setupHoverPreview();
  _setupMainMenuDrag();
  _setupWritingToolsDrag();
  _setMainMenu('writing', { silent: true });
  applyMainMenuOrderToUI();
  applyWritingToolsOrderToUI();
  _syncToolColorDots();
  _refreshSecondaryScrollCues();
  _dockAutoHide.setEnabled(!!getSettings().autoHideDock && !_shouldDefaultCollapseAutoHide());
  if (_shouldDefaultCollapseAutoHide()) {
    _secondaryCollapsed = true;
    _applyMenuToDOM();
    _syncMainMenuButtonsUI();
  }

  onSettingsChanged(({ changed }) => {
    if (changed.includes('mainMenuOrder') || changed.includes('mainMenuHidden')) {
      applyMainMenuOrderToUI();
      if (_toolbarMenuCtrl?.isOpen()) _renderOverflowMenu();
    }
    if (changed.includes('writingToolsOrder')) {
      applyWritingToolsOrderToUI();
    }
    if (changed.includes('theme') || changed.includes('theme.effective')) {
      applyPageColorsToUI();
      _syncToolColorDots();
      refreshActiveTextEditorTheme();
    }
    if (changed.includes('autoHideDock') || changed.includes('palmRejection')) {
      _cancelAllHoverPreviews();
      _secondaryCollapsed = _shouldDefaultCollapseAutoHide();
      setDockDrawingHidden(false, { immediate: true });
      _applyMenuToDOM();
      _syncMainMenuButtonsUI();
    }
  });

  onToolbarSettingsChanged(({ changed }) => {
    if (changed.some(k => ['init', 'reset', 'activeTool'].includes(k)) ||
        (changed.includes('cadEnabled') && !state.cadEnabled)) stopWallTool();
    if (changed.includes('init') || changed.includes('reset')) {
      applyCadControlsToUI();
      _syncToolbarModeToActiveTool();
      return;
    }
    if (changed.includes('text')) {
      applyTextControlsToUI();
    }
    if (changed.includes('lassoMode') || changed.includes('lassoSelectInk') || changed.includes('lassoSelectText')) {
      applyLassoControlsToUI();
    }
    if (changed.includes('snapLines') || changed.includes('lineAngleOrigin')) {
      applySnapTogglesToUI();
    }
    if (
      changed.includes('cadEnabled') ||
      changed.includes('cadShowDimensions') ||
      changed.includes('cadUnit') || changed.includes('cadAngleUnit') ||
      changed.includes('cadPageScales') || changed.includes('cadScaleDenominator')
    ) {
      applyCadControlsToUI();
      refreshWallLayers();
      wallTool?.updateControls();
      viewportCompositor.renderNow({ reason: 'cadSettings' });
    }
    if (changed.includes('showMargins')) {
      applyPageMarginsToUI();
    }
    if (changed.includes('patternSpacing')) {
      applyPageSpacingToUI();
    }
    if (changed.includes('pageOrientation')) {
      applyPageOrientationToUI();
      applyCadControlsToUI();
    }
  });

  window.addEventListener('inknote:text-selection-changed', () => {
    applyTextControlsToUI();
  });

  window.addEventListener('inknote:selection-changed', (e) => {
    if (e.detail && e.detail.activateLasso && state.activeTool !== 'lasso') {
      _activateLassoKeepingSelection();
    } else {
      applyLassoControlsToUI();
    }
  });

  window.addEventListener('blur', () => {
    _cancelAllHoverPreviews();
    _secondaryCollapsed = _shouldDefaultCollapseAutoHide();
    setDockDrawingHidden(false, { immediate: true });
    _applyMenuToDOM();
    _syncMainMenuButtonsUI();
  });

  on('history:restore', (detail) => {
    wallTool?.resetPreview();
    if (detail && (
      'paperColor' in detail ||
      'patternColor' in detail ||
      'showMargins' in detail ||
      'patternSpacing' in detail ||
      'pageOrientation' in detail
    )) {
      const patch = {};
      if ('paperColor' in detail) patch.paperColor = detail.paperColor ?? null;
      if ('patternColor' in detail) patch.patternColor = detail.patternColor ?? null;
      if ('showMargins' in detail) patch.showMargins = detail.showMargins !== false;
      if ('patternSpacing' in detail) patch.patternSpacing = detail.patternSpacing || 'normal';
      if ('pageOrientation' in detail) patch.pageOrientation = detail.pageOrientation || 'portrait';
      updateToolbarSettings(patch, { silent: true });
      if (detail.cadScale) applyCadControlsToUI();
    }
    applyBgPatternToUI();
    applyPageColorsToUI();
    applyPageMarginsToUI();
    applyPageSpacingToUI();
    applyPageOrientationToUI();
    refreshActiveTextEditorTheme();
  });

  window.addEventListener('inknote:notebook-opened', () => {
    setUtilityMode(null, { silent: true });
    applyBgPatternToUI();
    applyPageColorsToUI();
    applyPageMarginsToUI();
    applyPageSpacingToUI();
    applyPageOrientationToUI();
    applyTextControlsToUI();
  });

  on('ink:color-used', ({ color, tool }) => {
    if (!color) return;
    _colorPopover.clearPendingRecent(color);
    saveRecentColor(color, tool);
  });

  features.subscribe('cloud.share', syncSendMenuAuthState);

  on('editor:page-count-changed', () => {
    refreshPageCounter();
  });

  on('editor:dock-drawing-hidden', ({ hidden, immediate } = {}) => {
    setDockDrawingHidden(!!hidden, { immediate: !!immediate });
  });

  _mounted = true;
}

export function refreshPageCounter() {
  const el = document.getElementById('pageCounterText');
  if (el) el.innerText = `Pagina ${state.activePageIndex + 1} di ${state.pages.length}`;
}

// ============================================================
// PERSONALIZZAZIONE MAINBAR (ordine + nascosti)
// ============================================================

export function applyMainMenuOrderToUI() {
  const mainBar = document.getElementById('mainMenuBar');
  if (!mainBar) return;

  const s = getSettings();
  const order  = s.mainMenuOrder  || MAIN_MENU_IDS;
  const hidden = new Set(s.mainMenuHidden || []);

  order.forEach(menu => {
    const btn = document.getElementById(`menuBtn-${menu}`);
    if (!btn) return;
    const shouldShow = !hidden.has(menu) || menu === _mainMenu;
    btn.style.display = shouldShow ? '' : 'none';
    mainBar.appendChild(btn);
  });
  _refreshSecondaryScrollCues();
}

export function applyWritingToolsOrderToUI() {
  const group = document.getElementById('writingToolsGroup');
  if (!group) return;

  const s = getSettings();
  const order = s.writingToolsOrder || WRITING_TOOL_IDS;
  order.forEach(tool => {
    const btn = document.getElementById(`btnTool-${tool}`);
    if (btn) group.appendChild(btn);
  });
}

// --- Drag & drop su mainbar e strumenti scrittura (unificati) ---

const DRAG_LONG_PRESS_MS = 450;
const DRAG_MOVE_CANCEL_PX = 10;
const DRAG_HIDE_THRESHOLD_PX = 40;

let _toolHintShownThisSession = false;

function _setupMainMenuDrag() {
  const mainBar = document.getElementById('mainMenuBar');
  if (!mainBar) return;

  createHorizontalLongPressReorder({
    container: mainBar,
    scrollContainer: mainBar.closest('.header-center-scroll'),
    itemSelector: '.main-menu-btn',
    bodyDragClass: 'menu-dragging',
    longPressMs: DRAG_LONG_PRESS_MS,
    moveCancelPx: DRAG_MOVE_CANCEL_PX,
    dropOutsideThresholdPx: DRAG_HIDE_THRESHOLD_PX,
    capturePointer: false,
    onDragStart: () => {
      _cancelAllHoverPreviews();
      closeAllEditorMenus();
      if (!_hintShownThisSession) {
        _hintShownThisSession = true;
        showToast('Trascina per riordinare, giù per nascondere', '↔️');
      }
    },
    onCommit: (orderedEls) => {
      const newOrder = orderedEls.map(b => b.dataset.menu).filter(Boolean);
      const current = getSettings().mainMenuOrder || [];
      if (newOrder.join('|') === current.join('|')) return;
      updateSettings({ mainMenuOrder: newOrder }, { persist: true });
    },
    onDropOutside: (btn) => {
      _tryHideMenu(btn.dataset.menu);
    }
  });
}

function _setupWritingToolsDrag() {
  const group = document.getElementById('writingToolsGroup');
  if (!group) return;

  createHorizontalLongPressReorder({
    container: group,
    scrollContainer: group.closest('.secondary-toolbar-scroll'),
    itemSelector: '.dock-tool-btn',
    bodyDragClass: 'tool-dragging',
    longPressMs: DRAG_LONG_PRESS_MS,
    moveCancelPx: DRAG_MOVE_CANCEL_PX,
    capturePointer: false,
    canDragItem: (btn) => !!btn.dataset.tool,
    onDragStart: () => {
      _cancelAllHoverPreviews();
      hideToolConfigPopover();
      if (!_toolHintShownThisSession) {
        _toolHintShownThisSession = true;
        showToast('Trascina orizzontalmente per riordinare gli strumenti', '↔️');
      }
    },
    onCommit: (orderedEls) => {
      const newOrder = orderedEls.map(b => b.dataset.tool).filter(Boolean);
      const current = getSettings().writingToolsOrder || [];
      if (newOrder.join('|') === current.join('|')) return;
      updateSettings({ writingToolsOrder: newOrder }, { persist: true });
    }
  });
}

function _tryHideMenu(menu) {
  if (!MENU_META[menu]) return;
  const s = getSettings();
  const order = s.mainMenuOrder || MAIN_MENU_IDS;
  const hidden = new Set(s.mainMenuHidden || []);

  if (menu === _mainMenu) {
    showToast('La modalità attiva non può essere nascosta', '🔒');
    return;
  }
  if (hidden.has(menu)) return;

  const visibleCount = order.filter(m => !hidden.has(m)).length;
  if (visibleCount <= 3) {
    showToast('Devi tenere almeno 3 modalità visibili', '⚠️');
    return;
  }

  hidden.add(menu);
  updateSettings({ mainMenuHidden: [...hidden] }, { persist: true });
}

// ============================================================
// MENU CONTESTUALE
// ============================================================

export function setMainMenu(menu, opts = {}) {
  _setMainMenu(menu, opts);
}

/**
 * Gestisce la visibilità del dock durante la scrittura (autoHideDock) tramite
 * buffer a stati (`idle` → `writing` → `buffering` → `idle`).
 * Il dock riappare solo se l'attività di scrittura resta inattiva in modo
 * continuativo, oppure subito passando `{ immediate: true }`.
 */
export function setDockDrawingHidden(hidden, { immediate = false } = {}) {
  const autoHideEnabled = !!state.settings?.autoHideDock;
  const strictHoverOnly = _shouldDefaultCollapseAutoHide();
  _dockAutoHide.setEnabled(autoHideEnabled && !strictHoverOnly);

  if (strictHoverOnly) {
    if (hidden) {
      _cancelAllHoverPreviews();
      closeAllEditorMenus();
      if (!_secondaryCollapsed) {
        _secondaryCollapsed = true;
        _applyMenuToDOM();
        _syncMainMenuButtonsUI();
      }
    }
    _dockAutoHide.revealNow();
    return;
  }

  if (hidden && autoHideEnabled) {
    _dockAutoHide.beginWriting();
    return;
  }

  if (immediate || !autoHideEnabled) {
    _dockAutoHide.revealNow();
    return;
  }

  _dockAutoHide.endWriting();
}

const TOOL_TO_MENU = {
  pen: 'writing',
  pencil: 'writing',
  marker: 'writing',
  highlighter: 'writing',
  eraser: 'writing',
  text: 'text',
  lasso: 'selection'
};

function _syncPageCursorsForActiveTool() {
  const nextCursor = getDefaultCanvasCursorForTool(state.activeTool, {
    penEraserActive: !!state._penEraserActive,
    showPenCursor: state.settings?.showPenCursor !== false,
    utilityMode: state.utilityMode || null
  });
  syncBodyInkCursorClass();
  state.pages.forEach(p => {
    if (p) setCanvasCursor(p, nextCursor);
  });
}

function _setupUtilityModeButtons() {
  document.getElementById('utilityBtn-hand')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const next = state.utilityMode === 'hand' ? null : 'hand';
    setUtilityMode(next);
  });
  document.getElementById('utilityBtn-laser')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const next = state.utilityMode === 'laser' ? null : 'laser';
    setUtilityMode(next);
  });
  applyUtilityModeToUI();
}

export function applyUtilityModeToUI() {
  const mode = state.utilityMode === 'hand' || state.utilityMode === 'laser'
    ? state.utilityMode
    : null;
  const handBtn = document.getElementById('utilityBtn-hand');
  const laserBtn = document.getElementById('utilityBtn-laser');
  if (handBtn) {
    handBtn.classList.toggle('active', mode === 'hand');
    handBtn.setAttribute('aria-pressed', mode === 'hand' ? 'true' : 'false');
  }
  if (laserBtn) {
    laserBtn.classList.toggle('active', mode === 'laser');
    laserBtn.setAttribute('aria-pressed', mode === 'laser' ? 'true' : 'false');
  }
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('hand-mode', mode === 'hand');
    document.body.classList.toggle('laser-mode', mode === 'laser');
    if (mode !== 'hand') {
      document.body.classList.remove('hand-mode-panning');
    }
  }
}

export function setUtilityMode(mode, { silent = false } = {}) {
  if (mode) stopWallTool();
  const next = mode === 'hand' || mode === 'laser' ? mode : null;
  const prev = state.utilityMode || null;
  if (prev === next && !silent) {
    applyUtilityModeToUI();
    return;
  }
  if (prev === 'laser' && next !== 'laser') {
    clearLaserOverlay();
  }
  if (next && !silent) {
    cancelPendingCadDimension();
    closeAllEditorMenus();
    if (state.activeTool === 'text') clearTextBoxSelection();
    if (state.activeTool === 'lasso') clearSelection({ dismissPinnedPaste: true });
    setDockDrawingHidden(false, { immediate: true });
  }
  state.utilityMode = next;
  applyUtilityModeToUI();
  _syncPageCursorsForActiveTool();
}

function _syncMainMenuButtonsUI() {
  const shapesOpen = isShapesPopoverOpen();
  const cadOpen = isCadPopoverOpen();
  const pageOpen = isPagePopoverOpen();
  const highlightedMenu = shapesOpen ? 'shapes' : (cadOpen ? 'cad' : (pageOpen ? 'page' : _mainMenu));
  const row2Open = Boolean(_previewMainMenu) || (!_secondaryCollapsed && !_dockAutoHide.isHidden());

  document.querySelectorAll('.main-menu-btn').forEach(btn => {
    const menu = btn.dataset.menu;
    btn.classList.toggle('active', menu === highlightedMenu);
    btn.classList.toggle('hover-preview', menu === _previewMainMenu || menu === _previewQuickPopover);
    if (SECONDARY_MODES.includes(menu)) {
      const expanded = (_previewMainMenu ? menu === _previewMainMenu : menu === _mainMenu) && row2Open;
      btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    }
  });
  document.getElementById('menuBtn-shapes')?.setAttribute('aria-expanded', shapesOpen ? 'true' : 'false');
  document.getElementById('menuBtn-cad')?.setAttribute('aria-expanded', cadOpen ? 'true' : 'false');
  document.getElementById('menuBtn-page')?.setAttribute('aria-expanded', pageOpen ? 'true' : 'false');
}

function _syncToolButtonsPreviewUI() {
  document.querySelectorAll('.tool-btn--stationery').forEach(btn => {
    btn.classList.toggle('hover-preview', btn.dataset.tool === _previewToolConfigFor);
  });
}

function _isHoverPreviewEligible(e) {
  const isDragging =
    typeof document !== 'undefined' &&
    document.body &&
    (document.body.classList.contains('menu-dragging') ||
     document.body.classList.contains('tool-dragging'));
  if (!isHoverPreviewPointerEvent(e, {
    enabled: !!state.settings?.autoHideDock,
    isDragging
  })) {
    return false;
  }
  return shouldAllowHoverPreviewAfterStroke({
    pointerType: e.pointerType,
    nowMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    lastStrokeEndMs: _lastCanvasPenUpAt
  });
}

const _modeHoverPreview = createHoverPreviewChannel({
  closeAfterCommitOnLeave: true,
  canAutoClose: () =>
    _toolHoverPreview.getPointerZone() === 'none' &&
    !isToolConfigPopoverOpen() &&
    !isAnyEditorPopoverOpen(),
  onPreview: (menu) => {
    if (!SECONDARY_MODES.includes(menu)) return;
    if (_modeHoverRestoreState === null) {
      _modeHoverRestoreState = {
        collapsed: _secondaryCollapsed,
        autoHidden: _dockAutoHide.isHidden()
      };
    }
    _quickPopoverHoverPreview.dismissNow();
    _toolHoverPreview.dismissNow();
    closeAllEditorMenus();
    _previewMainMenu = menu;
    _syncHoverPreviewBodyClasses();
    _applyMenuToDOM();
    _syncMainMenuButtonsUI();
  },
  onCommit: (menu) => {
    _commitMainMenuFromHover(menu);
  },
  onDismiss: () => {
    _modeHoverRestoreState = null;
    _previewMainMenu = null;
    _syncHoverPreviewBodyClasses();
    _applyMenuToDOM();
    _syncMainMenuButtonsUI();
  },
  onCommitLeave: () => {
    const restore = _modeHoverRestoreState;
    _modeHoverRestoreState = null;
    _previewMainMenu = null;
    _syncHoverPreviewBodyClasses();
    if (restore?.collapsed || state.settings?.autoHideDock) {
      _secondaryCollapsed = true;
    } else if (restore?.autoHidden && state.settings?.autoHideDock) {
      _dockAutoHide.beginWriting();
      _dockAutoHide.endWriting();
    }
    _applyMenuToDOM();
    _syncMainMenuButtonsUI();
  }
});

const _quickPopoverHoverPreview = createHoverPreviewChannel({
  closeAfterCommitOnLeave: true,
  canAutoClose: () => !_quickPopoverPointerDown && !_hasActiveColorInputInQuickPopover(),
  onPreview: (menu) => {
    _modeHoverPreview.dismissNow();
    _toolHoverPreview.dismissNow();
    _previewQuickPopover = menu;
    _syncHoverPreviewBodyClasses();
    if (menu === 'shapes') showShapesPopover({ preview: true });
    else if (menu === 'cad') showCadPopover({ preview: true });
    else if (menu === 'page') showPagePopover({ preview: true });
  },
  onCommit: () => {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
    setDockDrawingHidden(false, { immediate: true });
    _syncMainMenuButtonsUI();
  },
  onDismiss: (menu) => {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
    if (menu === 'shapes') hideShapesPopover();
    else if (menu === 'cad') hideCadPopover();
    else if (menu === 'page') hidePagePopover();
  },
  onCommitLeave: (menu) => {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
    if (menu === 'shapes') hideShapesPopover();
    else if (menu === 'cad') hideCadPopover();
    else if (menu === 'page') hidePagePopover();
  }
});

const _toolHoverPreview = createHoverPreviewChannel({
  closeAfterCommitOnLeave: true,
  canAutoClose: () => canAutoCloseHoverPopover({
    pointerDown: _toolPopoverPointerDown,
    selectOpen: _toolPopoverSelectOpen
  }),
  onPreview: (toolName) => {
    if (!STATIONERY_TOOLS.includes(toolName)) return;
    _quickPopoverHoverPreview.dismissNow();
    _previewToolConfigFor = toolName;
    _syncHoverPreviewBodyClasses();
    showToolConfigPopover(toolName, document.getElementById(`btnTool-${toolName}`), { preview: true });
    _syncToolButtonsPreviewUI();
  },
  onCommit: () => {
    _previewToolConfigFor = null;
    _syncHoverPreviewBodyClasses();
    if (_modeHoverPreview.isPreviewing()) {
      const previewMenu = _previewMainMenu || _mainMenu;
      _commitMainMenuFromHover(previewMenu, { keepMenus: 'toolConfigPopover' });
      _modeHoverPreview.markCommitted(previewMenu, { pin: false });
    }
    setDockDrawingHidden(false, { immediate: true });
    if (_secondaryCollapsed) {
      _secondaryCollapsed = false;
    }
    _applyMenuToDOM();
    applyMainMenuOrderToUI();
    _syncMainMenuButtonsUI();
    _syncToolButtonsPreviewUI();
    _repositionToolConfigPopover();
  },
  onDismiss: () => {
    _previewToolConfigFor = null;
    _syncHoverPreviewBodyClasses();
    hideToolConfigPopover();
    _syncToolButtonsPreviewUI();
  },
  onCommitLeave: () => {
    _previewToolConfigFor = null;
    _syncHoverPreviewBodyClasses();
    hideToolConfigPopover();
    _syncToolButtonsPreviewUI();
  }
});

function _cancelAllHoverPreviews() {
  _toolPopoverPointerDown = false;
  _toolPopoverSelectOpen = false;
  _quickPopoverPointerDown = false;
  _modeHoverRestoreState = null;
  _toolHoverPreview.dismissNow();
  _quickPopoverHoverPreview.dismissNow();
  _modeHoverPreview.dismissNow();
  _previewMainMenu = null;
  _previewToolConfigFor = null;
  _previewQuickPopover = null;
  _syncHoverPreviewBodyClasses();
  _syncToolButtonsPreviewUI();
  _syncMainMenuButtonsUI();
}

function _commitMainMenuFromHover(menu, { keepMenus = null } = {}) {
  if (!SECONDARY_MODES.includes(menu)) return;
  const prevPreviewMenu = _previewMainMenu;
  const wasHiddenOrCollapsed = _secondaryCollapsed || _dockAutoHide.isHidden();
  _previewMainMenu = menu;
  _syncHoverPreviewBodyClasses();
  setDockDrawingHidden(false, { immediate: true });
  closeAllEditorMenus({ keep: keepMenus });

  _secondaryCollapsed = false;

  _applyMenuToDOM();
  applyMainMenuOrderToUI();
  _syncMainMenuButtonsUI();

  if (menu !== prevPreviewMenu || wasHiddenOrCollapsed) {
    applyActiveToolToUI();
    applySnapTogglesToUI();
    applyEraserLevelToUI();
    applyStrokeStyleToUI();
    applyTextControlsToUI();
    applyLassoControlsToUI();
    _syncPageCursorsForActiveTool();
  }
}

function _setupHoverPreview() {
  if (!_hoverWindowListenersAttached && typeof window !== 'undefined' && typeof document !== 'undefined') {
    _hoverWindowListenersAttached = true;
    document.addEventListener('pointerdown', (e) => {
      if (e && e.pointerType) {
        _lastHoverPointerType = e.pointerType;
      }
    }, true);
    const handlePointerRelease = (e) => {
      if (e && (e.pointerType === 'pen' || e.pointerType === 'eraser')) {
        const insideToolbar = e.target?.closest?.(
          '#mainHeader, #secondaryToolbar, #toolConfigPopover, #shapesPopover, #cadPopover, #pagePopover, #colorPickerPopover, #toolbarMenuPanel'
        );
        if (!insideToolbar) {
          _lastCanvasPenUpAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        }
      }
      if (_toolPopoverPointerDown) {
        _toolPopoverPointerDown = false;
        _toolHoverPreview.scheduleCloseCheck();
      }
      if (_quickPopoverPointerDown) {
        _quickPopoverPointerDown = false;
        _quickPopoverHoverPreview.scheduleCloseCheck();
      }
    };
    window.addEventListener('pointerup', handlePointerRelease, true);
    window.addEventListener('pointercancel', handlePointerRelease, true);
  }

  const secondaryToolbar = document.getElementById('secondaryToolbar');
  const toolConfigPopover = document.getElementById('toolConfigPopover');
  const shapesPopover = document.getElementById('shapesPopover');
  const cadPopover = document.getElementById('cadPopover');
  const pagePopover = document.getElementById('pagePopover');

  document.querySelectorAll('.main-menu-btn').forEach(btn => {
    const menu = btn.dataset.menu;
    if (!menu) return;
    const channel = SECONDARY_MODES.includes(menu)
      ? _modeHoverPreview
      : ((menu === 'shapes' || menu === 'cad' || menu === 'page') ? _quickPopoverHoverPreview : null);
    if (!channel) return;

    const handleEnterOrMove = (e) => {
      if (!_isHoverPreviewEligible(e)) return;
      if (
        channel === _modeHoverPreview &&
        menu === _mainMenu &&
        !_previewMainMenu &&
        !_secondaryCollapsed &&
        !_dockAutoHide.isHidden() &&
        !_modeHoverPreview.isPreviewing()
      ) {
        const shouldPin = _modeHoverRestoreState === null;
        _modeHoverPreview.markCommitted(menu, { inTrigger: true, pin: shouldPin });
        return;
      }
      channel.enterTrigger(menu);
    };
    btn.addEventListener('pointerenter', handleEnterOrMove);
    btn.addEventListener('pointermove', handleEnterOrMove);
    btn.addEventListener('pointerleave', (e) => {
      if (e && e.pointerType === 'touch') return;
      channel.leaveTrigger(menu);
    });
  });

  if (secondaryToolbar) {
    const handleRow2EnterOrMove = (e) => {
      if (!_isHoverPreviewEligible(e)) return;
      _modeHoverPreview.enterTarget();
    };
    secondaryToolbar.addEventListener('pointerenter', handleRow2EnterOrMove);
    secondaryToolbar.addEventListener('pointermove', handleRow2EnterOrMove);
    secondaryToolbar.addEventListener('pointerleave', (e) => {
      if (e && e.pointerType === 'touch') return;
      _modeHoverPreview.leaveTarget();
    });
    secondaryToolbar.addEventListener('transitionend', (e) => {
      if (e.propertyName === 'transform') {
        repositionEditorPopovers();
      }
    });
  }

  document.querySelectorAll('.tool-btn--stationery').forEach(btn => {
    const toolName = btn.dataset.tool;
    if (!toolName) return;
    const handleToolEnterOrMove = (e) => {
      if (!_isHoverPreviewEligible(e)) return;
      _toolHoverPreview.enterTrigger(toolName);
    };
    btn.addEventListener('pointerenter', handleToolEnterOrMove);
    btn.addEventListener('pointermove', handleToolEnterOrMove);
    btn.addEventListener('pointerleave', (e) => {
      if (e && e.pointerType === 'touch') return;
      _toolHoverPreview.leaveTrigger(toolName);
    });
  });

  if (toolConfigPopover) {
    const handleToolPopEnterOrMove = (e) => {
      const isDragReentry = _toolPopoverPointerDown && (e.pointerType === 'mouse' || e.pointerType === 'pen');
      if (!_isHoverPreviewEligible(e) && !isDragReentry) return;
      _toolHoverPreview.enterTarget();
    };
    toolConfigPopover.addEventListener('pointerenter', handleToolPopEnterOrMove);
    toolConfigPopover.addEventListener('pointermove', handleToolPopEnterOrMove);
    toolConfigPopover.addEventListener('pointerdown', (e) => {
      if (e && (e.pointerType === 'mouse' || e.pointerType === 'pen')) {
        _toolPopoverPointerDown = true;
      }
      if (_toolHoverPreview.isPreviewing()) {
        _toolHoverPreview.enterTarget();
      }
    });
    toolConfigPopover.addEventListener('pointerleave', (e) => {
      if (e && e.pointerType === 'touch') return;
      _toolHoverPreview.leaveTarget();
    });
  }

  if (shapesPopover) {
    const handleShapesEnterOrMove = (e) => {
      const isDragReentry = _quickPopoverPointerDown && (e.pointerType === 'mouse' || e.pointerType === 'pen');
      if (!_isHoverPreviewEligible(e) && !isDragReentry) return;
      if (_quickPopoverHoverPreview.getActiveKey() === 'shapes') {
        _quickPopoverHoverPreview.enterTarget();
      }
    };
    shapesPopover.addEventListener('pointerenter', handleShapesEnterOrMove);
    shapesPopover.addEventListener('pointermove', handleShapesEnterOrMove);
    shapesPopover.addEventListener('pointerdown', (e) => {
      if (e && (e.pointerType === 'mouse' || e.pointerType === 'pen')) {
        _quickPopoverPointerDown = true;
      }
      if (_quickPopoverHoverPreview.isPreviewing() && _quickPopoverHoverPreview.getActiveKey() === 'shapes') {
        _quickPopoverHoverPreview.enterTarget();
      }
    });
    shapesPopover.addEventListener('pointerleave', (e) => {
      if (e && e.pointerType === 'touch') return;
      if (_quickPopoverHoverPreview.getActiveKey() === 'shapes') {
        _quickPopoverHoverPreview.leaveTarget();
      }
    });
  }

  if (pagePopover) {
    const handlePageEnterOrMove = (e) => {
      const isDragReentry = _quickPopoverPointerDown && (e.pointerType === 'mouse' || e.pointerType === 'pen');
      if (!_isHoverPreviewEligible(e) && !isDragReentry) return;
      if (_quickPopoverHoverPreview.getActiveKey() === 'page') {
        _quickPopoverHoverPreview.enterTarget();
      }
    };
    pagePopover.addEventListener('pointerenter', handlePageEnterOrMove);
    pagePopover.addEventListener('pointermove', handlePageEnterOrMove);
    pagePopover.addEventListener('pointerdown', (e) => {
      if (e && (e.pointerType === 'mouse' || e.pointerType === 'pen')) {
        _quickPopoverPointerDown = true;
      }
      if (_quickPopoverHoverPreview.isPreviewing() && _quickPopoverHoverPreview.getActiveKey() === 'page') {
        _quickPopoverHoverPreview.enterTarget();
      }
    });
    pagePopover.addEventListener('pointerleave', (e) => {
      if (e && e.pointerType === 'touch') return;
      if (_quickPopoverHoverPreview.getActiveKey() === 'page') {
        _quickPopoverHoverPreview.leaveTarget();
      }
    });
  }

  if (cadPopover) {
    const handleCadEnterOrMove = (e) => {
      const isDragReentry = _quickPopoverPointerDown && (e.pointerType === 'mouse' || e.pointerType === 'pen');
      if (!_isHoverPreviewEligible(e) && !isDragReentry) return;
      if (_quickPopoverHoverPreview.getActiveKey() === 'cad') {
        _quickPopoverHoverPreview.enterTarget();
      }
    };
    cadPopover.addEventListener('pointerenter', handleCadEnterOrMove);
    cadPopover.addEventListener('pointermove', handleCadEnterOrMove);
    cadPopover.addEventListener('pointerdown', (e) => {
      if (e && (e.pointerType === 'mouse' || e.pointerType === 'pen')) {
        _quickPopoverPointerDown = true;
      }
      if (_quickPopoverHoverPreview.isPreviewing() && _quickPopoverHoverPreview.getActiveKey() === 'cad') {
        _quickPopoverHoverPreview.enterTarget();
      }
    });
    cadPopover.addEventListener('pointerleave', (e) => {
      if (e && e.pointerType === 'touch') return;
      if (_quickPopoverHoverPreview.getActiveKey() === 'cad') {
        _quickPopoverHoverPreview.leaveTarget();
      }
    });
  }
}

function _syncToolbarModeToActiveTool() {
  if (WRITING_TOOLS.includes(state.activeTool)) {
    _lastWritingTool = state.activeTool;
  }
  _cancelAllHoverPreviews();
  _mainMenu = TOOL_TO_MENU[state.activeTool] || 'writing';
  _secondaryCollapsed = _shouldDefaultCollapseAutoHide();
  setDockDrawingHidden(false, { immediate: true });
  closeAllEditorMenus();
  _applyMenuToDOM();
  applyMainMenuOrderToUI();
  _syncMainMenuButtonsUI();

  applyActiveToolToUI();
  applySnapTogglesToUI();
  applyEraserLevelToUI();
  applyStrokeStyleToUI();
  applyTextControlsToUI();
  applyLassoControlsToUI();
  applyPageColorsToUI();
  renderRecentColors();
  _syncPageCursorsForActiveTool();
}

function _activateLassoKeepingSelection() {
  if (state.activeTool === 'text') {
    clearTextBoxSelection();
  }
  _cancelAllHoverPreviews();
  closeAllEditorMenus();
  updateToolbarSettings({ activeTool: 'lasso' });
  _mainMenu = 'selection';
  _secondaryCollapsed = _shouldDefaultCollapseAutoHide();
  setDockDrawingHidden(false, { immediate: true });
  _applyMenuToDOM();
  applyMainMenuOrderToUI();
  _syncMainMenuButtonsUI();

  applyActiveToolToUI();
  applyEraserLevelToUI();
  applyStrokeStyleToUI();
  applyTextControlsToUI();
  applyLassoControlsToUI();
  _syncPageCursorsForActiveTool();

  document.dispatchEvent(new CustomEvent('inknote:tool-changed', { detail: { tool: 'lasso' } }));
}

function _setMainMenu(menu, opts = {}) {
  if (!MAIN_MENU_IDS.includes(menu)) return;
  if (!opts.silent && menu !== 'cad' && menu !== 'page') stopWallTool();

  if (opts.silent) {
    if (SECONDARY_MODES.includes(menu)) {
      _mainMenu = menu;
      _secondaryCollapsed = false;
    }
    _applyMenuToDOM();
    applyMainMenuOrderToUI();
    _syncMainMenuButtonsUI();
    return;
  }

  const action = resolveSecondaryToolbarMenuAction({
    clickedMenu: menu,
    currentMainMenu: _mainMenu,
    isCollapsed: _secondaryCollapsed,
    isAutoHidden: _dockAutoHide.isHidden(),
    hasQuickPopoverOpen: isShapesPopoverOpen() || isCadPopoverOpen() || isPagePopoverOpen()
  });

  if (action.kind === 'popover') {
    _modeHoverPreview.dismissNow();
    _toolHoverPreview.dismissNow();
    if (action.revealAutoHide) {
      setDockDrawingHidden(false, { immediate: true });
    }
    // Forme, CAD e Foglio sono popover rapidi a discesa: non alterano Riga 2 né lo strumento attivo
    if (menu === 'shapes') toggleShapesPopover();
    else if (menu === 'cad') toggleCadPopover();
    else if (menu === 'page') togglePagePopover();
    return;
  }

  const openKeyBefore = _getCurrentlyOpenMenuKey();
  const switchingFromQuickPopover = openKeyBefore === 'shapes' || openKeyBefore === 'cad' || openKeyBefore === 'page';

  _previewMainMenu = null;
  _quickPopoverHoverPreview.dismissNow();
  _toolHoverPreview.dismissNow();
  _syncHoverPreviewBodyClasses();

  const pinMenu = _shouldPinOnClick();
  if (action.nextCollapsed) {
    _modeHoverRestoreState = null;
    _modeHoverPreview.suppressUntilLeave(menu);
  } else {
    _modeHoverRestoreState = (!pinMenu && _shouldDefaultCollapseAutoHide())
      ? { collapsed: true, autoHidden: false }
      : null;
    _modeHoverPreview.markCommitted(menu, { inTrigger: true, pin: pinMenu });
  }

  if (action.revealAutoHide) {
    setDockDrawingHidden(false, { immediate: true });
  }

  const prevMenu = _mainMenu;
  if (state.utilityMode) {
    setUtilityMode(null, { silent: true });
  }
  if (switchingFromQuickPopover) {
    _markSubmenuSwitching(220);
  }
  cancelPendingCadDimension();
  closeAllEditorMenus();
  _syncQuickPopoverBodyClass();

  _mainMenu = action.nextMainMenu;
  _secondaryCollapsed = action.nextCollapsed;

  if (_mainMenu !== prevMenu) {
    const defaultTool = _mainMenu === 'writing' ? _lastWritingTool : MENU_TO_DEFAULT_TOOL[_mainMenu];
    if (defaultTool && state.activeTool !== defaultTool) {
      if (state.activeTool === 'text' && defaultTool !== 'text') {
        clearTextBoxSelection();
      }
      if (state.activeTool === 'lasso' && defaultTool !== 'lasso') {
        clearSelection({ dismissPinnedPaste: true });
      }
      updateToolbarSettings({ activeTool: defaultTool });
    }
  }

  _applyMenuToDOM();
  applyMainMenuOrderToUI();
  _syncMainMenuButtonsUI();

  if (!_secondaryCollapsed && openKeyBefore !== _mainMenu) {
    const sec = document.getElementById('secondaryToolbar');
    const panel = document.getElementById(`secondaryPanel-${_mainMenu}`);
    _triggerSubmenuEnter(switchingFromQuickPopover ? sec : (panel || sec), _mainMenu, openKeyBefore);
  }

  applyActiveToolToUI();
  applySnapTogglesToUI();
  applyEraserLevelToUI();
  applyStrokeStyleToUI();
  applyTextControlsToUI();
  applyLassoControlsToUI();
  _syncPageCursorsForActiveTool();
}

function _applyMenuToDOM() {
  const displayMenu = _previewMainMenu || _mainMenu;
  const panels = {
    writing:   document.getElementById('secondaryPanel-writing'),
    text:      document.getElementById('secondaryPanel-text'),
    selection: document.getElementById('secondaryPanel-selection')
  };
  for (const [name, el] of Object.entries(panels)) {
    if (!el) continue;
    el.classList.toggle('hidden', name !== displayMenu);
  }
  document.body.classList.toggle('secondary-toolbar-collapsed', _secondaryCollapsed);
  _refreshSecondaryScrollCues();
  emit('toolbar:menu-changed', {
    menu: displayMenu,
    collapsed: !_previewMainMenu && (_secondaryCollapsed || _dockAutoHide.isHidden())
  });
}

const _secondaryScrollUpdaters = [];
let _secondaryScrollResizeObserver = null;

function _refreshSecondaryScrollCues() {
  if (_secondaryScrollUpdaters.length === 0) return;
  const run = () => {
    for (const fn of _secondaryScrollUpdaters) fn();
  };
  run();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(run);
  }
}

function _setupSecondaryToolbarScrollCues() {
  if (_secondaryScrollUpdaters.length > 0) return;

  const header = document.getElementById('mainHeader');
  const headerCenter = document.getElementById('headerCenter');
  const sec = document.getElementById('secondaryToolbar');

  const targets = [];
  if (headerCenter) {
    headerCenter.querySelectorAll('.header-center-scroll').forEach((el) => {
      targets.push({ el, variant: 'header', label: 'menu' });
    });
  }
  if (sec) {
    sec.querySelectorAll('.secondary-toolbar-scroll').forEach((el) => {
      targets.push({ el, variant: 'secondary', label: 'strumenti' });
    });
  }
  if (!targets.length) return;

  const makeChevronBtn = (dir, label) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `secondary-scroll-cue secondary-scroll-cue--${dir}`;
    btn.setAttribute('aria-label', dir === 'prev' ? `Scorri ${label} a sinistra` : `Scorri ${label} a destra`);
    btn.innerHTML = dir === 'prev'
      ? '<svg class="w-3.5 h-3.5 pointer-events-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>'
      : '<svg class="w-3.5 h-3.5 pointer-events-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
    return btn;
  };

  if (typeof ResizeObserver !== 'undefined') {
    _secondaryScrollResizeObserver = new ResizeObserver(() => _refreshSecondaryScrollCues());
    if (header) _secondaryScrollResizeObserver.observe(header);
    if (headerCenter) _secondaryScrollResizeObserver.observe(headerCenter);
    if (sec) _secondaryScrollResizeObserver.observe(sec);
  }

  targets.forEach(({ el: scrollEl, variant, label }) => {
    if (scrollEl.parentElement?.classList.contains('secondary-scroll-shell')) return;
    const shell = document.createElement('div');
    shell.className = variant === 'header'
      ? 'secondary-scroll-shell secondary-scroll-shell--header'
      : 'secondary-scroll-shell';
    scrollEl.parentNode.insertBefore(shell, scrollEl);
    const prevBtn = makeChevronBtn('prev', label);
    const nextBtn = makeChevronBtn('next', label);
    shell.appendChild(prevBtn);
    shell.appendChild(scrollEl);
    shell.appendChild(nextBtn);

    const update = () => {
      const overflow = scrollEl.scrollWidth - scrollEl.clientWidth;
      const hasLeft = overflow > 2 && scrollEl.scrollLeft > 2;
      const hasRight = overflow > 2 && scrollEl.scrollLeft < overflow - 2;
      shell.classList.toggle('has-overflow-left', hasLeft);
      shell.classList.toggle('has-overflow-right', hasRight);
    };

    prevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      scrollEl.scrollBy({ left: -140, behavior: 'smooth' });
    });
    nextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      scrollEl.scrollBy({ left: 140, behavior: 'smooth' });
    });

    scrollEl.addEventListener('scroll', update, { passive: true });
    _secondaryScrollUpdaters.push(update);
    if (_secondaryScrollResizeObserver) {
      _secondaryScrollResizeObserver.observe(scrollEl);
    }
  });

  window.addEventListener('resize', _refreshSecondaryScrollCues, { passive: true });
  _refreshSecondaryScrollCues();
}

// ============================================================
// TOOL
// ============================================================

export function setTool(toolName, opts = {}) {
  stopWallTool();
  const keepMenus = opts?.keepMenus || null;
  if (state.activeTool === 'text' && toolName !== 'text') {
    clearTextBoxSelection();
  }
  if (keepMenus !== 'toolConfigPopover') {
    if (opts?.suppressToolHover) {
      _toolHoverPreview.suppressUntilLeave(toolName);
    } else {
      _toolHoverPreview.resetIdle();
    }
    _previewToolConfigFor = null;
  }
  _quickPopoverHoverPreview.dismissNow();
  _previewMainMenu = null;
  _syncHoverPreviewBodyClasses();

  if (state.utilityMode) {
    setUtilityMode(null, { silent: true });
  }
  cancelPendingCadDimension();
  closeAllEditorMenus({ keep: keepMenus });
  updateToolbarSettings({ activeTool: toolName });
  clearSelection({ dismissPinnedPaste: toolName !== 'lasso' });

  let nextMenu = _mainMenu;
  if (WRITING_TOOLS.includes(toolName) || toolName === 'eraser') {
    if (WRITING_TOOLS.includes(toolName)) {
      _lastWritingTool = toolName;
    }
    nextMenu = 'writing';
  } else if (toolName === 'text') {
    nextMenu = 'text';
  } else if (toolName === 'lasso') {
    nextMenu = 'selection';
  }

  const hasActiveModeHover = _modeHoverRestoreState !== null;
  if (keepMenus === 'toolConfigPopover' && hasActiveModeHover) {
    _modeHoverPreview.markCommitted(nextMenu, { pin: false });
  } else if (hasActiveModeHover && _modeHoverPreview.isCommitted()) {
    _modeHoverPreview.markCommitted(nextMenu, { pin: _modeHoverPreview.isPinned() });
  } else {
    _modeHoverRestoreState = null;
    _modeHoverPreview.resetIdle({ keepSuppressed: true });
  }

  if (keepMenus === 'toolConfigPopover' || hasActiveModeHover) {
    _secondaryCollapsed = false;
  } else if (nextMenu !== _mainMenu && !_shouldDefaultCollapseAutoHide()) {
    _secondaryCollapsed = false;
  }
  _mainMenu = nextMenu;

  setDockDrawingHidden(false, { immediate: true });
  _applyMenuToDOM();
  applyMainMenuOrderToUI();
  _syncMainMenuButtonsUI();

  applyActiveToolToUI();
  applyEraserLevelToUI();
  applyStrokeStyleToUI();
  applyCumulativeOverlapToUI();
  applyPencilHardnessToUI();
  applyTextControlsToUI();
  applyLassoControlsToUI();
  _syncPageCursorsForActiveTool();

  document.dispatchEvent(new CustomEvent('inknote:tool-changed', { detail: { tool: toolName } }));
}

function _getReadableToolDotColor(hex, isDark) {
  if (!isDark || typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) return hex;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return lum < 0.12 ? '#e5e7eb' : hex;
}

function _syncWidthPresetButtons(widthVal) {
  const num = Number(widthVal);
  document.querySelectorAll('#toolConfigPopover .width-preset-btn').forEach(btn => {
    const preset = Number(btn.dataset.widthPreset);
    const active = Number.isFinite(num) && preset === num;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

function _syncToolColorDots() {
  const settings = getToolbarSettings();
  const isDark = !!state.isDarkMode;
  WRITING_TOOLS.forEach(name => {
    const btn = document.getElementById(`btnTool-${name}`);
    if (!btn) return;
    const hex = normalizeHexColor(settings.tools?.[name]?.color, '#000000');
    btn.style.setProperty('--tool-ink-color', hex);
    btn.style.setProperty('--tool-ink-dot-bg', _getReadableToolDotColor(hex, isDark));
  });
}

function _syncToolConfigPopoverControls(toolName) {
  if (!WRITING_TOOLS.includes(toolName)) return;
  const settings = getToolbarSettings();
  const conf = settings.tools?.[toolName] || getActiveToolConfig();

  const widthSlider = document.getElementById('strokeWidthSlider');
  const widthLabel  = document.getElementById('strokeWidthValue');
  if (widthSlider) widthSlider.value = conf.width;
  if (widthLabel)  widthLabel.innerText = conf.width;
  _syncWidthPresetButtons(conf.width);

  const opacityVal = conf.opacity != null ? conf.opacity : 1.0;
  const opacityPct = Math.round(opacityVal * 100);
  const toolOpacitySlider = document.getElementById('toolOpacitySlider');
  const opacityEl = document.getElementById('opacityValue');
  if (toolOpacitySlider) toolOpacitySlider.value = String(opacityPct);
  if (opacityEl) opacityEl.innerText = `${opacityPct}%`;

  const stabilizationVal = typeof conf.stabilization === 'number'
    ? conf.stabilization
    : (settings.stabilization ?? 30);
  const stabilizationSlider = document.getElementById('stabilizationSlider');
  const stabilizationLabel  = document.getElementById('stabilizationValue');
  if (stabilizationSlider) stabilizationSlider.value = String(stabilizationVal);
  if (stabilizationLabel)  stabilizationLabel.innerText = String(stabilizationVal);

  const stabilizerAlgo = normalizeStabilizerAlgorithm(conf.stabilizerAlgorithm ?? settings.stabilizerAlgorithm);
  const stabilizerAlgoSelect = document.getElementById('stabilizerAlgoSelect');
  if (stabilizerAlgoSelect) stabilizerAlgoSelect.value = stabilizerAlgo;

  const lazyVal = typeof conf.lazyString === 'boolean' ? conf.lazyString : !!settings.lazyString;
  const lazyToggle = document.getElementById('lazyStringToggle');
  if (lazyToggle) lazyToggle.checked = !!lazyVal;
  syncLazyStringToggleState(stabilizerAlgo);

  const pressureSmoothingVal = typeof conf.pressureSmoothing === 'number'
    ? conf.pressureSmoothing
    : (settings.pressureSmoothing ?? 0);
  const pressureSmoothingSlider = document.getElementById('pressureSmoothingSlider');
  const pressureSmoothingLabel  = document.getElementById('pressureSmoothingValue');
  if (pressureSmoothingSlider) pressureSmoothingSlider.value = String(pressureSmoothingVal);
  if (pressureSmoothingLabel)  pressureSmoothingLabel.innerText = String(pressureSmoothingVal);

  const smoothingVal = typeof conf.smoothing === 'number'
    ? conf.smoothing
    : (settings.smoothing ?? 50);
  const smoothingSlider = document.getElementById('smoothingSlider');
  const smoothingLabel  = document.getElementById('smoothingValue');
  if (smoothingSlider) smoothingSlider.value = String(smoothingVal);
  if (smoothingLabel)  smoothingLabel.innerText = String(smoothingVal);

  const smoothingAlgo = normalizeSmoothingAlgorithm(conf.smoothingAlgorithm ?? settings.smoothingAlgorithm);
  const smoothingAlgoSelect = document.getElementById('smoothingAlgoSelect');
  if (smoothingAlgoSelect) smoothingAlgoSelect.value = smoothingAlgo;

  applyStrokeStyleToUI(toolName);
  applyCumulativeOverlapToUI(toolName);
  applyPencilHardnessToUI(toolName);
}

export function applyActiveToolToUI() {
  if (WRITING_TOOLS.includes(state.activeTool)) {
    _lastWritingTool = state.activeTool;
  }
  document.querySelectorAll('.tool-btn').forEach(btn => {
    btn.classList.remove('active', 'bg-white', 'dark:bg-slate-700', 'text-indigo-600', 'dark:text-indigo-300', 'shadow-sm');
  });
  const activeBtn = document.getElementById(`btnTool-${state.activeTool}`);
  if (activeBtn) {
    activeBtn.classList.add('active');
  }

  _syncToolColorDots();
  _syncWritingColorPaletteUI();

  if (state.activeTool === 'eraser' || state.activeTool === 'lasso' || state.activeTool === 'text') {
    if (_toolConfigOpenFor && WRITING_TOOLS.includes(_toolConfigOpenFor)) {
      _syncToolConfigPopoverControls(_toolConfigOpenFor);
    }
    return;
  }

  const conf = getActiveToolConfig();
  const opacityVal = conf.opacity != null ? conf.opacity : 1.0;
  const opacityPct = Math.round(opacityVal * 100);
  const popOpacitySlider = document.getElementById('popoverOpacitySlider');
  const popOpacityEl = document.getElementById('popoverOpacityValue');
  if (popOpacitySlider) popOpacitySlider.value = String(opacityPct);
  if (popOpacityEl) popOpacityEl.innerText = `${opacityPct}%`;

  const popoverTool = (_toolConfigOpenFor && WRITING_TOOLS.includes(_toolConfigOpenFor))
    ? _toolConfigOpenFor
    : state.activeTool;
  _syncToolConfigPopoverControls(popoverTool);
}

// ============================================================
// STILE TRATTO (solid/dashed/dotted/dash-dot)
// ============================================================

function _getToolForConfigUpdate() {
  return resolveConfigPopoverTargetTool({
    openForTool: _toolConfigOpenFor,
    activeTool: getActiveTool(),
    writingTools: WRITING_TOOLS
  });
}

function _activateToolFromConfigPopover() {
  const nextTool = resolveToolToActivateOnPopoverEdit({
    openForTool: _toolConfigOpenFor,
    activeTool: getActiveTool(),
    stationeryTools: STATIONERY_TOOLS
  });
  if (nextTool) {
    setTool(nextTool, { keepMenus: 'toolConfigPopover' });
  }
}

export function updateStrokeStyle(style) {
  if (!STROKE_STYLES.includes(style)) return;
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools[toolName];
  if (!tool) return;
  updateToolbarSettings({
    tools: { ...current.tools, [toolName]: { ...tool, style } }
  });
  _activateToolFromConfigPopover();
  applyStrokeStyleToUI(toolName);
}

export function applyStrokeStyleToUI(targetTool = null) {
  const toolName = targetTool || (
    _toolConfigOpenFor && WRITING_TOOLS.includes(_toolConfigOpenFor)
      ? _toolConfigOpenFor
      : state.activeTool
  );
  const row = document.getElementById('strokeStyleRow');
  const isStyleCapable = STYLE_CAPABLE_TOOLS.includes(toolName);

  // Highlighter, eraser, lasso: niente stile tratto
  if (row) row.style.display = isStyleCapable ? '' : 'none';
  if (!isStyleCapable) return;

  const settings = getToolbarSettings();
  const conf = settings.tools?.[toolName] || getActiveToolConfig();
  const style = conf.style || 'solid';
  document.querySelectorAll('.stroke-style-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.style === style);
  });
}

const OVERLAP_CAPABLE_TOOLS = ['highlighter'];

export function updateCumulativeOverlap(enabled) {
  const nextVal = !!enabled;
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  if (!OVERLAP_CAPABLE_TOOLS.includes(toolName)) return;
  const tool = current.tools?.[toolName];
  if (!tool) return;
  updateToolbarSettings({
    tools: { ...current.tools, [toolName]: { ...tool, cumulativeOverlap: nextVal } }
  });
  _activateToolFromConfigPopover();
  applyCumulativeOverlapToUI(toolName);
}

export function applyCumulativeOverlapToUI(targetTool = null) {
  const toolName = targetTool || (
    _toolConfigOpenFor && WRITING_TOOLS.includes(_toolConfigOpenFor)
      ? _toolConfigOpenFor
      : state.activeTool
  );
  const row = document.getElementById('cumulativeOverlapRow');
  const isCapable = OVERLAP_CAPABLE_TOOLS.includes(toolName);
  if (row) {
    row.classList.toggle('hidden', !isCapable);
    row.style.display = isCapable ? '' : 'none';
  }
  if (!isCapable) return;
  const settings = getToolbarSettings();
  const conf = settings.tools?.[toolName] || getActiveToolConfig();
  const toggle = document.getElementById('cumulativeOverlapToggle');
  if (toggle) toggle.checked = Boolean(conf.cumulativeOverlap);
}

const HARDNESS_CAPABLE_TOOLS = ['pencil'];

export function updatePencilHardness(val) {
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  if (!HARDNESS_CAPABLE_TOOLS.includes(toolName)) return;
  const tool = current.tools?.[toolName];
  if (!tool) return;
  let nextGrade = DEFAULT_PENCIL_HARDNESS;
  if (typeof val === 'string' && PENCIL_HARDNESS_GRADES.includes(val.trim().toUpperCase())) {
    nextGrade = val.trim().toUpperCase();
  } else {
    const idx = Math.max(0, Math.min(PENCIL_HARDNESS_GRADES.length - 1, Math.round(Number(val))));
    nextGrade = Number.isFinite(idx) ? (PENCIL_HARDNESS_GRADES[idx] || DEFAULT_PENCIL_HARDNESS) : DEFAULT_PENCIL_HARDNESS;
  }
  updateToolbarSettings({
    tools: { ...current.tools, [toolName]: { ...tool, hardness: nextGrade } }
  });
  _activateToolFromConfigPopover();
  applyPencilHardnessToUI(toolName);
}

export function applyPencilHardnessToUI(targetTool = null) {
  const toolName = targetTool || (
    _toolConfigOpenFor && WRITING_TOOLS.includes(_toolConfigOpenFor)
      ? _toolConfigOpenFor
      : state.activeTool
  );
  const row = document.getElementById('pencilHardnessRow');
  const isCapable = HARDNESS_CAPABLE_TOOLS.includes(toolName);
  if (row) {
    row.classList.toggle('hidden', !isCapable);
    row.style.display = isCapable ? '' : 'none';
  }
  if (!isCapable) return;
  const settings = getToolbarSettings();
  const conf = settings.tools?.[toolName] || getActiveToolConfig();
  const grade = normalizePencilHardness(conf.hardness);
  const idx = Math.max(0, PENCIL_HARDNESS_GRADES.indexOf(grade));
  const slider = document.getElementById('pencilHardnessSlider');
  const label = document.getElementById('pencilHardnessValue');
  if (slider) slider.value = String(idx);
  if (label) label.innerText = grade;
}

// ============================================================
// COLORS
// ============================================================

function _getWritingToolForPalette() {
  if (WRITING_TOOLS.includes(state.activeTool)) return state.activeTool;
  return WRITING_TOOLS.includes(_lastWritingTool) ? _lastWritingTool : 'marker';
}

function _getWritingToolConfigForPalette() {
  const settings = getToolbarSettings();
  const toolName = _getWritingToolForPalette();
  return settings.tools?.[toolName] || getActiveToolConfig();
}

function _syncWritingColorPaletteUI() {
  const isEraser = state.activeTool === 'eraser';
  const palette = document.getElementById('colorPalette');
  if (palette) {
    palette.classList.toggle('is-eraser-inert', isEraser);
    palette.setAttribute('aria-disabled', isEraser ? 'true' : 'false');
  }

  const conf = _getWritingToolConfigForPalette();
  const activeHex = normalizeHexColor(conf.color, '#000000');

  let matchedPresetOrRecent = false;
  document.querySelectorAll('#colorPalette .color-swatch').forEach(el => {
    const match = !isEraser && colorsEqual(el.dataset.color, activeHex);
    el.classList.toggle('ring-2', match);
    el.classList.toggle('ring-indigo-600', match);
    el.classList.toggle('ring-offset-1', match);
    el.classList.toggle('ring-offset-white', match);
    el.classList.toggle('dark:ring-offset-slate-900', match);
    if (match) matchedPresetOrRecent = true;
  });

  document.querySelectorAll('#recentColorsContainer .recent-color-swatch').forEach(el => {
    const match = !isEraser && colorsEqual(el.dataset.color, activeHex);
    el.classList.toggle('ring-2', match);
    el.classList.toggle('ring-indigo-600', match);
    el.classList.toggle('ring-offset-1', match);
    el.classList.toggle('ring-offset-white', match);
    el.classList.toggle('dark:ring-offset-slate-900', match);
    if (match) matchedPresetOrRecent = true;
  });

  const trigger = document.getElementById('customColorPicker');
  const inner = document.getElementById('customColorPickerInner');
  if (inner) {
    inner.style.backgroundColor = activeHex;
  }
  if (trigger) {
    trigger.style.setProperty('--custom-color-value', activeHex);
    const highlightCustom = !isEraser && !matchedPresetOrRecent;
    trigger.classList.toggle('ring-2', highlightCustom);
    trigger.classList.toggle('ring-indigo-600', highlightCustom);
    trigger.classList.toggle('ring-offset-1', highlightCustom);
    trigger.classList.toggle('ring-offset-white', highlightCustom);
    trigger.classList.toggle('dark:ring-offset-slate-900', highlightCustom);
    trigger.disabled = isEraser;
  }
}

export function saveRecentColor(colorHex, toolName = null) {
  const current = getToolbarSettings();
  const tool = toolName || _getWritingToolForPalette();
  const nextRecent = pushRecentColor(current.recentColors, colorHex, {
    max: RECENT_COLORS_MAX,
    toolName: tool
  });
  const prevRecent = Array.isArray(current.recentColors) ? current.recentColors : [];
  const same =
    nextRecent.length === prevRecent.length &&
    nextRecent.every((c, idx) => colorsEqual(c, prevRecent[idx]));
  if (same) return;

  updateToolbarSettings({ recentColors: nextRecent });
  renderRecentColors();
}

export function renderRecentColors() {
  const recent = getToolbarSettings().recentColors || [];

  const container = document.getElementById('recentColorsContainer');
  if (container) {
    if (recent.length === 0) {
      container.classList.add('hidden');
      container.classList.remove('flex');
      container.innerHTML = '';
    } else {
      container.classList.remove('hidden');
      container.classList.add('flex');
      container.innerHTML = '';
      const sep = document.createElement('div');
      sep.className = 'w-px h-4 bg-slate-300 dark:bg-slate-600 mx-0.5 shrink-0';
      container.appendChild(sep);
      recent.forEach(color => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.color = color;
        btn.className = 'recent-color-swatch ui-dock-swatch rounded-full border-2 border-white dark:border-slate-800 cursor-pointer transition hover:scale-110 shrink-0';
        btn.style.backgroundColor = color;
        btn.title = color.toUpperCase();
        btn.setAttribute('aria-label', `Colore recente ${color.toUpperCase()}`);
        btn.addEventListener('click', () => {
          if (state.activeTool === 'eraser') return;
          _colorPopover.clearPendingRecent();
          selectColor(color, btn, { commitRecent: false });
        });
        container.appendChild(btn);
      });
    }
  }

  _colorPopover.renderRecentSwatches(recent);
  _syncWritingColorPaletteUI();
}

export function selectColor(colorHex, _element = null, opts = {}) {
  const norm = normalizeHexColor(colorHex);
  if (!norm) return;

  if (state.activeTool === 'eraser' || state.activeTool === 'lasso' || state.activeTool === 'text') {
    setTool(_getWritingToolForPalette());
  }
  const current = getToolbarSettings();
  const toolName = getActiveTool();
  const tool = current.tools[toolName];
  if (!tool) return;

  updateToolbarSettings({
    tools: { ...current.tools, [toolName]: { ...tool, color: norm } }
  });

  _syncToolColorDots();

  if (opts.commitRecent === true) {
    saveRecentColor(norm, toolName);
  } else {
    _syncWritingColorPaletteUI();
  }

  if (opts.syncHsv !== false) {
    _colorPopover.syncFromExternalHex(norm);
  } else {
    _colorPopover.refreshPreview();
    _colorPopover.syncSwatchHighlights(norm);
  }
}

export function updateStrokeWidth(val) {
  const width = parseInt(val, 10);
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools[toolName];
  if (!tool) return;
  updateToolbarSettings({
    tools: { ...current.tools, [toolName]: { ...tool, width } }
  });
  _activateToolFromConfigPopover();
  const label = document.getElementById('strokeWidthValue');
  if (label) label.innerText = width;
  _syncWidthPresetButtons(width);
}

export function updateOpacity(val) {
  const raw = parseInt(val, 10);
  const opacity = Math.max(0.1, Math.min(1.0, raw / 100));
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools[toolName];
  if (!tool) return;
  updateToolbarSettings({
    tools: { ...current.tools, [toolName]: { ...tool, opacity } }
  });
  _activateToolFromConfigPopover();
  _colorPopover.refreshPreview();
  const pct = Math.round(opacity * 100);
  const opacityEl = document.getElementById('opacityValue');
  const toolOpacitySlider = document.getElementById('toolOpacitySlider');
  const popOpacityEl = document.getElementById('popoverOpacityValue');
  const popOpacitySlider = document.getElementById('popoverOpacitySlider');
  if (opacityEl) opacityEl.innerText = `${pct}%`;
  if (toolOpacitySlider) toolOpacitySlider.value = String(pct);
  if (popOpacityEl) popOpacityEl.innerText = `${pct}%`;
  if (popOpacitySlider) popOpacitySlider.value = String(pct);
}

// ============================================================
// SNAP TOGGLES
// ============================================================

export function toggleSnapLines() {
  const next = !getToolbarSettings().snapLines;
  updateToolbarSettings({ snapLines: next });
  applySnapTogglesToUI();
}

export function toggleSnapCircles() {
  const next = !getToolbarSettings().snapCircles;
  updateToolbarSettings({ snapCircles: next });
  applySnapTogglesToUI();
}

export function toggleSnapRectangles() {
  const next = !getToolbarSettings().snapRectangles;
  updateToolbarSettings({ snapRectangles: next });
  applySnapTogglesToUI();
}

export function toggleSnapTriangles() {
  const next = !getToolbarSettings().snapTriangles;
  updateToolbarSettings({ snapTriangles: next });
  applySnapTogglesToUI();
}

export function toggleSnapArrows() {
  const next = !getToolbarSettings().snapArrows;
  updateToolbarSettings({ snapArrows: next });
  applySnapTogglesToUI();
}

export function toggleSnapMathSymbols() {
  const next = !getToolbarSettings().snapMathSymbols;
  updateToolbarSettings({ snapMathSymbols: next });
  applySnapTogglesToUI();
}

export function toggleSnapGreekLetters() {
  const next = !getToolbarSettings().snapGreekLetters;
  updateToolbarSettings({ snapGreekLetters: next });
  applySnapTogglesToUI();
}

export function toggleSnapNumbers() {
  const next = !getToolbarSettings().snapNumbers;
  updateToolbarSettings({ snapNumbers: next });
  applySnapTogglesToUI();
}

export function toggleSnapEndpoints() {
  const next = !(getToolbarSettings().snapEndpoints !== false);
  updateToolbarSettings({ snapEndpoints: next });
  applySnapTogglesToUI();
}

export function toggleSnapMidpoints() {
  const next = !(getToolbarSettings().snapMidpoints !== false);
  updateToolbarSettings({ snapMidpoints: next });
  applySnapTogglesToUI();
}

export function setLineAngleOrigin(origin) {
  const next = origin === 'y' ? 'y' : 'x';
  if (getToolbarSettings().lineAngleOrigin === next) return;
  updateToolbarSettings({ lineAngleOrigin: next });
  applySnapTogglesToUI();
}

export function applySnapTogglesToUI() {
  const s = getToolbarSettings();
  const linesEl = document.getElementById('snapLinesToggle');
  const circlesEl = document.getElementById('snapCirclesToggle');
  const rectsEl = document.getElementById('snapRectanglesToggle');
  const trianglesEl = document.getElementById('snapTrianglesToggle');
  const arrowsEl = document.getElementById('snapArrowsToggle');
  const mathEl = document.getElementById('snapMathSymbolsToggle');
  const greekEl = document.getElementById('snapGreekLettersToggle');
  const numbersEl = document.getElementById('snapNumbersToggle');
  const endpointsEl = document.getElementById('snapEndpointsToggle');
  const midpointsEl = document.getElementById('snapMidpointsToggle');
  if (linesEl)     linesEl.checked     = s.snapLines !== false;
  if (circlesEl)   circlesEl.checked   = s.snapCircles !== false;
  if (rectsEl)     rectsEl.checked     = s.snapRectangles !== false;
  if (trianglesEl) trianglesEl.checked = s.snapTriangles !== false;
  if (arrowsEl)    arrowsEl.checked    = s.snapArrows !== false;
  if (mathEl)      mathEl.checked      = s.snapMathSymbols === true;
  if (greekEl)     greekEl.checked     = s.snapGreekLetters === true;
  if (numbersEl)   numbersEl.checked   = s.snapNumbers === true;
  if (endpointsEl) endpointsEl.checked = s.snapEndpoints !== false;
  if (midpointsEl) midpointsEl.checked = s.snapMidpoints !== false;

  const angleOrigin = s.lineAngleOrigin === 'y' ? 'y' : 'x';
  document.querySelectorAll('.line-angle-origin-btn').forEach(btn => {
    const isActive = btn.dataset.angleOrigin === angleOrigin;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  });
  updateCalibrateSymbolsBadge();
}

// ============================================================
// STABILIZATION & SMOOTHING (indipendenti per strumento di scrittura)
// ============================================================

export function updateStabilization(val) {
  const parsed = parseInt(val, 10);
  const intVal = Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 30;
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools?.[toolName];
  if (tool) {
    updateToolbarSettings({
      stabilization: intVal,
      tools: { ...current.tools, [toolName]: { ...tool, stabilization: intVal } }
    });
  } else {
    updateToolbarSettings({ stabilization: intVal });
  }
  _activateToolFromConfigPopover();
  const label = document.getElementById('stabilizationValue');
  if (label) label.innerText = intVal;
}

export function updateLazyString(enabled) {
  const nextLazy = !!enabled;
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools?.[toolName];
  if (tool) {
    updateToolbarSettings({
      lazyString: nextLazy,
      tools: { ...current.tools, [toolName]: { ...tool, lazyString: nextLazy } }
    });
  } else {
    updateToolbarSettings({ lazyString: nextLazy });
  }
  _activateToolFromConfigPopover();
  const toggle = document.getElementById('lazyStringToggle');
  if (toggle) toggle.checked = nextLazy;
}

export function updatePressureSmoothing(val) {
  const parsed = parseInt(val, 10);
  const intVal = Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 0;
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools?.[toolName];
  if (tool) {
    updateToolbarSettings({
      pressureSmoothing: intVal,
      tools: { ...current.tools, [toolName]: { ...tool, pressureSmoothing: intVal } }
    });
  } else {
    updateToolbarSettings({ pressureSmoothing: intVal });
  }
  _activateToolFromConfigPopover();
  const label = document.getElementById('pressureSmoothingValue');
  if (label) label.innerText = intVal;
}

export function updateSmoothing(val) {
  const parsed = parseInt(val, 10);
  const intVal = Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 50;
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools?.[toolName];
  if (tool) {
    updateToolbarSettings({
      smoothing: intVal,
      tools: { ...current.tools, [toolName]: { ...tool, smoothing: intVal } }
    });
  } else {
    updateToolbarSettings({ smoothing: intVal });
  }
  _activateToolFromConfigPopover();
  const label = document.getElementById('smoothingValue');
  if (label) label.innerText = intVal;
}

export function syncLazyStringToggleState(stabilizerAlgo) {
  const lazyToggle = document.getElementById('lazyStringToggle');
  if (!lazyToggle) return;
  const disabled = normalizeStabilizerAlgorithm(stabilizerAlgo) === 'spring';
  lazyToggle.disabled = disabled;
  lazyToggle.setAttribute('aria-disabled', disabled ? 'true' : 'false');
  const label = lazyToggle.closest('label');
  if (label) {
    label.classList.toggle('opacity-50', disabled);
    label.classList.toggle('cursor-not-allowed', disabled);
    if (disabled) {
      if (!label.dataset.defaultTitle) {
        label.dataset.defaultTitle = label.getAttribute('title') || '';
      }
      label.setAttribute('title', 'Disponibile solo con One Euro 2D (non usato da Massa-molla)');
    } else if (label.dataset.defaultTitle !== undefined) {
      label.setAttribute('title', label.dataset.defaultTitle);
    }
  }
}

export function updateStabilizerAlgorithm(algo) {
  const nextAlgo = normalizeStabilizerAlgorithm(algo);
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools?.[toolName];
  if (tool) {
    updateToolbarSettings({
      stabilizerAlgorithm: nextAlgo,
      tools: { ...current.tools, [toolName]: { ...tool, stabilizerAlgorithm: nextAlgo } }
    });
  } else {
    updateToolbarSettings({ stabilizerAlgorithm: nextAlgo });
  }
  _activateToolFromConfigPopover();
  const select = document.getElementById('stabilizerAlgoSelect');
  if (select) select.value = nextAlgo;
  syncLazyStringToggleState(nextAlgo);
}

export function updateSmoothingAlgorithm(algo) {
  const nextAlgo = normalizeSmoothingAlgorithm(algo);
  const current = getToolbarSettings();
  const toolName = _getToolForConfigUpdate();
  const tool = current.tools?.[toolName];
  if (tool) {
    updateToolbarSettings({
      smoothingAlgorithm: nextAlgo,
      tools: { ...current.tools, [toolName]: { ...tool, smoothingAlgorithm: nextAlgo } }
    });
  } else {
    updateToolbarSettings({ smoothingAlgorithm: nextAlgo });
  }
  _activateToolFromConfigPopover();
  const select = document.getElementById('smoothingAlgoSelect');
  if (select) select.value = nextAlgo;
}

// ============================================================
// ERASER
// ============================================================

export function applyEraserLevelToUI() {
  const lvl = state.eraserSize || 3;
  document.querySelectorAll('.eraser-level-btn').forEach(btn => {
    const isActive = parseInt(btn.dataset.eraserLevel) === lvl;
    btn.classList.toggle('active', isActive);
  });
  const modeEl = document.getElementById('eraserModeSelect');
  if (modeEl) modeEl.value = getToolbarSettings().eraserMode || 'stroke';
}

export function selectEraserLevel(level) {
  const n = Math.max(1, Math.min(5, level));
  updateToolbarSettings({ eraserSize: n });
  _activateToolFromConfigPopover();
  applyEraserLevelToUI();
}

export function updateEraserMode(mode) {
  const next = mode === 'point' ? 'point' : 'stroke';
  updateToolbarSettings({ eraserMode: next });
  _activateToolFromConfigPopover();
  applyEraserLevelToUI();
}

// ============================================================
// POPOVER CONFIGURAZIONE STRUMENTO (#toolConfigPopover)
// ============================================================

function _positionAnchoredPopover(popover, trigger, fallbackWidth, fallbackHeight, { belowSecondary = false } = {}) {
  if (!popover || !trigger) return;
  const r = trigger.getBoundingClientRect();
  if (!r || (r.width === 0 && r.height === 0)) return;
  let anchorRect = r;
  if (belowSecondary) {
    const sec = document.getElementById('secondaryToolbar');
    const header = document.getElementById('mainHeader');
    const secHidden = document.body.classList.contains('dock-auto-hidden') ||
      document.body.classList.contains('secondary-toolbar-collapsed');
    if (sec && !secHidden) {
      const sr = sec.getBoundingClientRect();
      if (sr.height > 0 && sr.bottom > r.bottom) {
        anchorRect = {
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: sr.bottom,
          width: r.width,
          height: sr.bottom - r.top
        };
      }
    } else if (header) {
      const hr = header.getBoundingClientRect();
      if (hr.height > 0 && hr.bottom > r.bottom) {
        anchorRect = {
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: hr.bottom,
          width: r.width,
          height: hr.bottom - r.top
        };
      }
    }
  }
  const vpRect = getVisualViewportRect();
  const isNarrow = vpRect.width <= 640;
  const gap = 8;
  const margin = isNarrow ? 12 : 8;
  const availHeight = Math.max(120, Math.floor((vpRect.top + vpRect.height) - (anchorRect.bottom + gap) - margin));
  popover.style.maxHeight = `${availHeight}px`;
  popover.style.overflowY = 'auto';
  const menuWidth = popover.offsetWidth || fallbackWidth;
  const naturalHeight = popover.offsetHeight || fallbackHeight;
  const clampedHeight = Math.min(naturalHeight, availHeight);
  const pos = computeFloatingMenuPosition({
    triggerRect: anchorRect,
    menuWidth,
    menuHeight: clampedHeight,
    viewportRect: vpRect,
    align: 'center',
    gap,
    margin
  });
  let left = pos.left;
  if (belowSecondary && isNarrow) {
    const centeredLeft = Math.round(vpRect.left + (vpRect.width - menuWidth) / 2);
    left = Math.max(vpRect.left + margin, Math.min(centeredLeft, vpRect.left + vpRect.width - menuWidth - margin));
  }
  popover.style.left = `${left}px`;
  popover.style.top = `${Math.max(anchorRect.bottom + gap, pos.top)}px`;
}

function _setupToolConfigPopover() {
  const popover = document.getElementById('toolConfigPopover');
  if (!popover) return;

  document.getElementById('closeToolConfigBtn')
    ?.addEventListener('click', (e) => {
      e.stopPropagation();
      hideToolConfigPopover();
    });

  popover.querySelectorAll('.width-preset-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const val = parseInt(btn.dataset.widthPreset || '', 10);
      if (!Number.isFinite(val)) return;
      const slider = document.getElementById('strokeWidthSlider');
      if (slider) slider.value = String(val);
      updateStrokeWidth(val);
    });
  });

  document.getElementById('toolConfigAdvancedDetails')
    ?.addEventListener('toggle', () => {
      _repositionToolConfigPopover();
    });

  const bindHoverSafeSelect = (selectEl) => {
    if (!selectEl) return;
    const markSelectOpen = () => {
      _toolPopoverSelectOpen = true;
    };
    const markSelectClosed = () => {
      if (!_toolPopoverSelectOpen) return;
      _toolPopoverSelectOpen = false;
      _toolHoverPreview.scheduleCloseCheck();
    };
    selectEl.addEventListener('pointerdown', markSelectOpen);
    selectEl.addEventListener('mousedown', markSelectOpen);
    selectEl.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'F4') {
        markSelectOpen();
      } else if (e.key === 'Escape') {
        markSelectClosed();
      }
    });
    selectEl.addEventListener('change', markSelectClosed);
    selectEl.addEventListener('blur', markSelectClosed);
  };
  bindHoverSafeSelect(document.getElementById('eraserModeSelect'));
  bindHoverSafeSelect(document.getElementById('stabilizerAlgoSelect'));
  bindHoverSafeSelect(document.getElementById('smoothingAlgoSelect'));
}

export function isToolConfigPopoverOpen() {
  const popover = document.getElementById('toolConfigPopover');
  return Boolean(popover && !popover.classList.contains('hidden'));
}

export function showToolConfigPopover(toolName, triggerEl = null, { preview = false } = {}) {
  const popover = document.getElementById('toolConfigPopover');
  const trigger = triggerEl || document.getElementById(`btnTool-${toolName}`);
  if (!popover || !trigger || !STATIONERY_TOOLS.includes(toolName)) return;

  closeAllEditorMenus({ keep: 'toolConfigPopover' });
  _toolConfigOpenFor = toolName;
  if (!preview) {
    _previewToolConfigFor = null;
    _syncHoverPreviewBodyClasses();
    _toolHoverPreview.markCommitted(toolName, { inTrigger: true, pin: _shouldPinOnClick() });
  }

  const titleEl = document.getElementById('toolConfigTitle');
  if (titleEl) titleEl.textContent = TOOL_LABELS[toolName] || 'Strumento';

  const isEraser = toolName === 'eraser';
  document.getElementById('toolConfigStrokeSection')?.classList.toggle('hidden', isEraser);
  document.getElementById('toolConfigEraserSection')?.classList.toggle('hidden', !isEraser);

  if (isEraser) {
    applyEraserLevelToUI();
  } else {
    _syncToolConfigPopoverControls(toolName);
  }

  popover.classList.remove('hidden');
  document.querySelectorAll('.tool-btn--stationery').forEach(btn => {
    btn.setAttribute('aria-expanded', btn.dataset.tool === toolName ? 'true' : 'false');
  });
  _syncToolButtonsPreviewUI();

  _positionAnchoredPopover(popover, trigger, 252, isEraser ? 210 : 290);
}

export function hideToolConfigPopover() {
  const popover = document.getElementById('toolConfigPopover');
  if (popover) popover.classList.add('hidden');
  _toolPopoverPointerDown = false;
  _toolPopoverSelectOpen = false;
  _toolConfigOpenFor = null;
  _previewToolConfigFor = null;
  _toolHoverPreview.resetIdle({ keepSuppressed: true });
  _syncHoverPreviewBodyClasses();
  document.querySelectorAll('.tool-btn--stationery').forEach(btn => {
    btn.setAttribute('aria-expanded', 'false');
  });
  _syncToolButtonsPreviewUI();
  _modeHoverPreview.scheduleCloseCheck();
}

export function toggleToolConfigPopover(toolName, triggerEl = null) {
  if (isToolConfigPopoverOpen() && _toolConfigOpenFor === toolName) {
    hideToolConfigPopover();
  } else {
    showToolConfigPopover(toolName, triggerEl);
  }
}

function _repositionToolConfigPopover() {
  if (!isToolConfigPopoverOpen() || !_toolConfigOpenFor) return;
  const popover = document.getElementById('toolConfigPopover');
  const trigger = document.getElementById(`btnTool-${_toolConfigOpenFor}`);
  _positionAnchoredPopover(popover, trigger, 252, _toolConfigOpenFor === 'eraser' ? 210 : 290);
}

// ============================================================
// POPOVER FORME (#shapesPopover) — dropdown rapido da "Forme"
// ============================================================

function _setupShapesPopover() {
  const popover = document.getElementById('shapesPopover');
  if (!popover) return;

  document.getElementById('closeShapesPopoverBtn')
    ?.addEventListener('click', (e) => {
      e.stopPropagation();
      hideShapesPopover();
    });
}

export function isShapesPopoverOpen() {
  const popover = document.getElementById('shapesPopover');
  return Boolean(popover && !popover.classList.contains('hidden'));
}

export function showShapesPopover({ preview = false } = {}) {
  const popover = document.getElementById('shapesPopover');
  const trigger = document.getElementById('menuBtn-shapes');
  if (!popover || !trigger) return;

  const openKeyBefore = _getCurrentlyOpenMenuKey();
  applySnapTogglesToUI();
  // Reveal target popover and lock quick-popover-open BEFORE closing sibling menus so
  // the underlying dock can never restore or flash for a single frame during swaps.
  popover.classList.remove('hidden');
  _syncQuickPopoverBodyClass();
  closeAllEditorMenus({ keep: 'shapesPopover' });
  if (!_secondaryCollapsed) {
    _secondaryCollapsed = true;
    _applyMenuToDOM();
  }
  if (!preview) {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
    _quickPopoverHoverPreview.markCommitted('shapes', { inTrigger: true, pin: _shouldPinOnClick() });
  }
  _syncMainMenuButtonsUI();
  _positionAnchoredPopover(popover, trigger, 312, 260, { belowSecondary: true });
  if (openKeyBefore !== 'shapes') {
    _triggerSubmenuEnter(popover, 'shapes', openKeyBefore);
  }
}

export function hideShapesPopover() {
  const popover = document.getElementById('shapesPopover');
  if (!popover || popover.classList.contains('hidden')) return;
  popover.classList.add('hidden');
  _syncQuickPopoverBodyClass();
  if (_quickPopoverHoverPreview.getActiveKey() === 'shapes') {
    _quickPopoverPointerDown = false;
  }
  if (_previewQuickPopover === 'shapes') {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
  }
  if (_quickPopoverHoverPreview.getActiveKey() === 'shapes') {
    _quickPopoverHoverPreview.resetIdle({ keepSuppressed: true });
  }
  _syncMainMenuButtonsUI();
  if (!isCadPopoverOpen() && !isPagePopoverOpen()) {
    _modeHoverPreview.scheduleCloseCheck();
  }
}

export function toggleShapesPopover() {
  if (isShapesPopoverOpen()) {
    if (_quickPopoverHoverPreview.isPreviewing() && _quickPopoverHoverPreview.getActiveKey() === 'shapes') {
      _quickPopoverHoverPreview.markCommitted('shapes', { inTrigger: true, pin: _shouldPinOnClick() });
      _previewQuickPopover = null;
      _syncHoverPreviewBodyClasses();
      setDockDrawingHidden(false, { immediate: true });
      _syncMainMenuButtonsUI();
      return;
    }
    _quickPopoverHoverPreview.suppressUntilLeave('shapes');
    hideShapesPopover();
  } else {
    showShapesPopover();
  }
}

function _repositionShapesPopover() {
  if (!isShapesPopoverOpen()) return;
  const popover = document.getElementById('shapesPopover');
  const trigger = document.getElementById('menuBtn-shapes');
  _positionAnchoredPopover(popover, trigger, 312, 260, { belowSecondary: true });
}

// ============================================================
// POPOVER CAD (#cadPopover) — scala per pagina e calibrazione
// ============================================================

export function applyCadControlsToUI() {
  const enabled = Boolean(state.cadEnabled);
  const showDims = state.cadShowDimensions !== false;
  const unit = normalizeCadUnit(state.cadUnit);
  const denom = normalizeCadScaleDenominator(pageCadScale(state));

  // A menu can be closed while the drawing mode remains enabled.
  const button = document.getElementById('menuBtn-cad');
  if (button) {
    button.classList.toggle('cad-enabled', enabled);
    button.title = enabled ? 'CAD attivo · Impostazioni e scala' : 'CAD e scala';
    button.setAttribute('aria-label', enabled ? 'CAD attivo, apri impostazioni' : 'CAD disattivato, apri impostazioni');
  }

  const toggle = document.getElementById('cadEnabledToggle');
  if (toggle) toggle.checked = enabled;

  const dimsToggle = document.getElementById('cadShowDimensionsToggle');
  if (dimsToggle) dimsToggle.checked = showDims;

  document.querySelectorAll('.cad-unit-btn').forEach((btn) => {
    const isActive = btn.dataset.cadUnit === unit;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  });

  document.querySelectorAll('[data-cad-angle]').forEach(btn => {
    const active = btn.dataset.cadAngle === state.cadAngleUnit;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  const badge = document.getElementById('cadCurrentScaleBadge');
  if (badge) badge.textContent = formatCadScaleRatio(denom);

  document.querySelectorAll('.cad-scale-btn').forEach((btn) => {
    const preset = Number(btn.dataset.cadScale);
    const isActive = Math.abs(preset - denom) < 0.005;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  });

  const customInput = document.getElementById('cadCustomScaleInput');
  if (customInput && document.activeElement !== customInput) {
    const isInt = Math.abs(denom - Math.round(denom)) < 0.005;
    customInput.value = isInt ? String(Math.round(denom)) : formatItalianNumber(denom, 2, true);
  }

  const applyBtn = document.getElementById('cadApplyScaleBtn');
  if (applyBtn) {
    const parsed = customInput ? parseCadNumberInput(customInput.value) : NaN;
    const isValid = Number.isFinite(parsed) && parsed > 0;
    const changed = isValid && Math.abs(normalizeCadScaleDenominator(parsed) - denom) >= 0.005;
    applyBtn.disabled = !changed;
  }

  const areaEl = document.getElementById('cadSheetAreaValue');
  if (areaEl) {
    const info = computePageAreaCad(PAGE_WIDTH, PAGE_HEIGHT, denom, unit);
    areaEl.textContent = `≈ ${info.label}`;
  }
}

let wallTool = null;
export function stopWallTool() {
  if (!wallTool) return false;
  wallTool.dispose();
  wallTool = null;
  document.getElementById('cadWallBtn')?.setAttribute('aria-pressed', 'false');
  return true;
}

function setCadDemoVisible(visible) {
  const section = document.getElementById('cadParametricDemoSection');
  if (!section) return;
  section.hidden = !visible;
  document.getElementById('cadWallBtn').disabled = !visible;
  document.getElementById('cadParametricDemoBtn').disabled = !visible;
  _repositionCadPopover();
}

function _setupCadPopover() {
  const popover = document.getElementById('cadPopover');
  if (!popover) return;

  document.getElementById('closeCadPopoverBtn')
    ?.addEventListener('click', (e) => {
      e.stopPropagation();
      hideCadPopover();
    });

  document.getElementById('cadEnabledToggle')
    ?.addEventListener('change', (e) => {
      e.stopPropagation();
      const next = !!e.target.checked;
      updateToolbarSettings({ cadEnabled: next });
      scheduleSave({ markDirty: false });
      applyCadControlsToUI();
    });

  document.getElementById('cadShowDimensionsToggle')
    ?.addEventListener('change', (e) => {
      e.stopPropagation();
      const next = !!e.target.checked;
      updateToolbarSettings({ cadShowDimensions: next });
      scheduleSave({ markDirty: false });
      applyCadControlsToUI();
    });

  popover.querySelectorAll('.cad-unit-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextUnit = normalizeCadUnit(btn.dataset.cadUnit);
      if (state.cadUnit === nextUnit) return;
      updateToolbarSettings({ cadUnit: nextUnit });
      scheduleSave({ markDirty: false });
      applyCadControlsToUI();
    });
  });

  popover.querySelectorAll('[data-cad-angle]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      if (state.cadAngleUnit === btn.dataset.cadAngle) return;
      updateToolbarSettings({ cadAngleUnit: btn.dataset.cadAngle });
      scheduleSave({ markDirty: false });
    });
  });

  popover.querySelectorAll('.cad-scale-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const preset = Number(btn.dataset.cadScale);
      if (!CAD_STANDARD_SCALES.includes(preset)) return;
      requestCadScale(preset);
      applyCadControlsToUI();
    });
  });

  const customInput = document.getElementById('cadCustomScaleInput');
  const applyScaleBtn = document.getElementById('cadApplyScaleBtn');
  let _skipCustomScaleBlur = false;

  const syncApplyScaleState = () => {
    if (!applyScaleBtn || !customInput) return;
    const parsed = parseCadNumberInput(customInput.value);
    const isValid = Number.isFinite(parsed) && parsed > 0;
    const changed = isValid && Math.abs(normalizeCadScaleDenominator(parsed) - pageCadScale(state)) >= 0.005;
    applyScaleBtn.disabled = !changed;
  };

  const commitCustomScale = () => {
    if (!customInput) return;
    const parsed = parseCadNumberInput(customInput.value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      applyCadControlsToUI();
      return;
    }
    const safeDenom = normalizeCadScaleDenominator(parsed);
    requestCadScale(safeDenom);
    applyCadControlsToUI();
  };

  customInput?.addEventListener('input', syncApplyScaleState);
  customInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      _skipCustomScaleBlur = true;
      commitCustomScale();
      customInput.blur();
      _skipCustomScaleBlur = false;
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      _skipCustomScaleBlur = true;
      customInput.value = String(pageCadScale(state));
      syncApplyScaleState();
      customInput.blur();
      _skipCustomScaleBlur = false;
    }
  });
  customInput?.addEventListener('blur', () => {
    if (!_skipCustomScaleBlur) commitCustomScale();
    _quickPopoverHoverPreview.scheduleCloseCheck();
  });

  applyScaleBtn?.addEventListener('pointerdown', (e) => {
    // Evita il blur anticipato dell'input su touch/mouse prima del click esplicito.
    e.preventDefault();
  });
  applyScaleBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    _skipCustomScaleBlur = true;
    commitCustomScale();
    customInput?.blur();
    _skipCustomScaleBlur = false;
  });

  document.getElementById('cadPlaceBtn')?.addEventListener('click', e => {
    stopWallTool();
    e.stopPropagation();
    hideCadPopover();
    cancelCadCalibration();
    if (state.utilityMode) setUtilityMode(null);
    const selected = state.selectedStrokes.length === 1 ? state.selectedStrokes[0] : null;
    if (hasLassoSelection()) clearSelection();
    updateToolbarSettings({ cadEnabled: true, cadShowDimensions: true });
    scheduleSave({ markDirty: false });
    startCadPlacement(selected);
  });

  document.getElementById('cadCalibrateBtn')
    ?.addEventListener('click', (e) => {
      e.stopPropagation();
      hideCadPopover();
      cancelPendingCadDimension();
      stopWallTool();
      startCadCalibration();
    });

  let closeBetaDemo = null;
  window.addEventListener('inknote:notebook-closed', stopWallTool);
  document.getElementById('cadWallBtn').addEventListener('click', async e => {
    e.stopPropagation();
    hideCadPopover();
    if (stopWallTool()) return;
    const authorized = features.ticket('cad.parametric');
    const page = state.pages[state.activePageIndex];
    if (!authorized || !page) return;
    const { startWallTool } = await import('../tools/cad/parametric/page-wall-tool.js');
    if (!authorized() || page !== state.pages[state.activePageIndex] || wallTool || state.isDrawing) return;
    if (state.pendingShape) finalizePendingShape();
    cancelPendingCadDimension();
    cancelCadCalibration();
    if (state.utilityMode) setUtilityMode(null);
    if (hasLassoSelection()) clearSelection();
    if (state.editingTextBoxId || state.selectedTextBoxId) clearTextBoxSelection();
    if (!state.cadEnabled) updateToolbarSettings({ cadEnabled: true });
    if (!['pen', 'marker', 'pencil'].includes(state.activeTool)) {
      setTool(['pen', 'marker', 'pencil'].includes(_lastWritingTool) ? _lastWritingTool : 'pen');
    }
    wallTool = startWallTool(authorized, stopWallTool, getActiveUserSymbolProfile);
    document.getElementById('cadWallBtn').setAttribute('aria-pressed', 'true');
  });
  features.subscribe('cad.parametric', (allowed, { confirmed }) => {
    setCadDemoVisible(allowed);
    // Non perdere il rilievo aperto per una semplice interruzione di rete.
    if (!allowed && confirmed) {
      stopWallTool();
      closeBetaDemo?.();
      closeBetaDemo = null;
    }
  });
  document.getElementById('cadParametricDemoBtn')
    ?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const authorized = features.ticket('cad.parametric');
      if (!authorized) return;
      const { openParametricDemoOverlay, closeParametricDemoOverlay } = await import('../tools/cad/parametric/demo-overlay.js');
      if (!authorized()) return;
      closeBetaDemo = closeParametricDemoOverlay;
      stopWallTool();
      hideCadPopover();
      cancelPendingCadDimension();
      cancelCadCalibration();
      const saveUnit = patch => {
        updateToolbarSettings(patch);
        scheduleSave({ markDirty: false });
      };
      openParametricDemoOverlay(state.cadAngleUnit, cadAngleUnit => saveUnit({ cadAngleUnit }), {
        authorized,
        lengthUnit: state.cadUnit,
        onLengthUnit: cadUnit => saveUnit({ cadUnit }),
        platform: state.platform,
        profile: getActiveUserSymbolProfile
      });
    });

  applyCadControlsToUI();
}

export function isCadPopoverOpen() {
  const popover = document.getElementById('cadPopover');
  return Boolean(popover && !popover.classList.contains('hidden'));
}

export function showCadPopover({ preview = false } = {}) {
  const popover = document.getElementById('cadPopover');
  const trigger = document.getElementById('menuBtn-cad');
  if (!popover || !trigger) return;
  features.request('cad.parametric');

  const openKeyBefore = _getCurrentlyOpenMenuKey();
  applyCadControlsToUI();
  popover.classList.remove('hidden');
  _syncQuickPopoverBodyClass();
  closeAllEditorMenus({ keep: 'cadPopover' });
  if (!_secondaryCollapsed) {
    _secondaryCollapsed = true;
    _applyMenuToDOM();
  }
  if (!preview) {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
    _quickPopoverHoverPreview.markCommitted('cad', { inTrigger: true, pin: _shouldPinOnClick() });
  }
  _syncMainMenuButtonsUI();
  _positionAnchoredPopover(popover, trigger, 312, 320, { belowSecondary: true });
  if (openKeyBefore !== 'cad') {
    _triggerSubmenuEnter(popover, 'cad', openKeyBefore);
  }
}

export function hideCadPopover() {
  const popover = document.getElementById('cadPopover');
  if (!popover || popover.classList.contains('hidden')) return;
  popover.classList.add('hidden');
  _syncQuickPopoverBodyClass();
  if (_quickPopoverHoverPreview.getActiveKey() === 'cad') {
    _quickPopoverPointerDown = false;
  }
  if (_previewQuickPopover === 'cad') {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
  }
  if (_quickPopoverHoverPreview.getActiveKey() === 'cad') {
    _quickPopoverHoverPreview.resetIdle({ keepSuppressed: true });
  }
  _syncMainMenuButtonsUI();
  if (!isShapesPopoverOpen() && !isPagePopoverOpen()) {
    _modeHoverPreview.scheduleCloseCheck();
  }
}

export function toggleCadPopover() {
  if (isCadPopoverOpen()) {
    if (_quickPopoverHoverPreview.isPreviewing() && _quickPopoverHoverPreview.getActiveKey() === 'cad') {
      _quickPopoverHoverPreview.markCommitted('cad', { inTrigger: true, pin: _shouldPinOnClick() });
      _previewQuickPopover = null;
      _syncHoverPreviewBodyClasses();
      setDockDrawingHidden(false, { immediate: true });
      _syncMainMenuButtonsUI();
      return;
    }
    _quickPopoverHoverPreview.suppressUntilLeave('cad');
    hideCadPopover();
  } else {
    cancelCadCalibration();
    cancelPendingCadDimension();
    showCadPopover();
  }
}

function _repositionCadPopover() {
  if (!isCadPopoverOpen()) return;
  const popover = document.getElementById('cadPopover');
  const trigger = document.getElementById('menuBtn-cad');
  _positionAnchoredPopover(popover, trigger, 312, 320, { belowSecondary: true });
}

// ============================================================
// PAGE POPOVER (Foglio) — dropdown rapido ancorato a "Foglio"
// ============================================================

function _setupPagePopover() {
  const popover = document.getElementById('pagePopover');
  if (!popover) return;

  document.getElementById('closePagePopoverBtn')
    ?.addEventListener('click', (e) => {
      e.stopPropagation();
      hidePagePopover();
    });

  document.querySelectorAll('.page-pattern-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      changeBackgroundPattern(btn.dataset.pattern);
      _setActivePatternButton(btn.dataset.pattern);
    });
  });

  document.querySelectorAll('.page-spacing-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const spacing = btn.dataset.spacing || 'normal';
      changePatternSpacing(spacing);
      applyPageSpacingToUI();
    });
  });

  document.querySelectorAll('.page-orientation-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const orientation = btn.dataset.orientation || 'portrait';
      changePageOrientation(orientation);
      applyPageOrientationToUI();
    });
  });

  document.getElementById('pageActionInsertBeforeBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    insertPageAt(state.activePageIndex);
    hidePagePopover();
  });

  document.getElementById('pageActionInsertAfterBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    insertPageAt(state.activePageIndex + 1);
    hidePagePopover();
  });

  document.getElementById('pageActionDuplicateBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    duplicatePage(state.activePageIndex);
    hidePagePopover();
  });

  document.getElementById('pageActionClearBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    hidePagePopover();
    clearCurrentPage();
  });

  document.getElementById('pageActionApplyAllBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    applyPageStyleToAll();
    hidePagePopover();
  });

  const paperColorInput = document.getElementById('pagePaperColorInput');
  paperColorInput?.addEventListener('input', (e) => updatePaperColor(e.target.value));
  paperColorInput?.addEventListener('blur', () => _quickPopoverHoverPreview.scheduleCloseCheck());

  const patternColorInput = document.getElementById('pagePatternColorInput');
  patternColorInput?.addEventListener('input', (e) => updatePatternColor(e.target.value));
  patternColorInput?.addEventListener('blur', () => _quickPopoverHoverPreview.scheduleCloseCheck());

  document.getElementById('pageColorsResetBtn')
    ?.addEventListener('click', (e) => {
      e.stopPropagation();
      resetPageColors();
    });

  const showMarginsInput = document.getElementById('pageShowMarginsInput');
  showMarginsInput?.addEventListener('change', (e) => {
    e.stopPropagation();
    updateShowMargins(!!e.target.checked);
  });
}

export function isPagePopoverOpen() {
  const popover = document.getElementById('pagePopover');
  return Boolean(popover && !popover.classList.contains('hidden'));
}

export function updatePaperColor(hex) {
  const color = (typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex)) ? hex.toLowerCase() : null;
  if ((state.paperColor || null) === color) return;
  updateToolbarSettings({ paperColor: color });
  _redrawAllPagesThrottled();
  pushHistory();
  scheduleSave({ markDirty: false });
}

export function updatePatternColor(hex) {
  const color = (typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex)) ? hex.toLowerCase() : null;
  if ((state.patternColor || null) === color) return;
  updateToolbarSettings({ patternColor: color });
  _redrawAllPagesThrottled();
  pushHistory();
  scheduleSave({ markDirty: false });
}

export function resetPageColors() {
  const hadCustom = state.paperColor !== null || state.patternColor !== null;
  updateToolbarSettings({ paperColor: null, patternColor: null });
  applyPageColorsToUI();
  _redrawAllPagesThrottled();
  if (hadCustom) {
    pushHistory();
    scheduleSave({ markDirty: false });
  }
}

export function updateShowMargins(visible) {
  const next = !!visible;
  if ((state.showMargins !== false) === next) return;
  updateToolbarSettings({ showMargins: next });
  applyPageMarginsToUI();
  _redrawAllPagesThrottled();
  pushHistory();
  scheduleSave({ markDirty: false });
}

export function applyPageMarginsToUI() {
  const marginsInput = document.getElementById('pageShowMarginsInput');
  if (marginsInput) {
    marginsInput.checked = state.showMargins !== false;
  }
}

export function applyPageColorsToUI() {
  const paperInput   = document.getElementById('pagePaperColorInput');
  const patternInput = document.getElementById('pagePatternColorInput');
  if (!paperInput || !patternInput) return;

  const defaults = getDefaultPaperColors(!!state.isDarkMode);
  paperInput.value   = state.paperColor   || defaults.paper;
  patternInput.value = state.patternColor || defaults.line;
}

let _redrawRaf = null;
function _redrawAllPagesThrottled() {
  if (_redrawRaf !== null) return;
  _redrawRaf = requestAnimationFrame(() => {
    _redrawRaf = null;
    viewportCompositor.renderNow();
  });
}

export function showPagePopover({ preview = false } = {}) {
  const popover = document.getElementById('pagePopover');
  const trigger = document.getElementById('menuBtn-page');
  if (!popover || !trigger) return;

  const openKeyBefore = _getCurrentlyOpenMenuKey();
  _setActivePatternButton(state.bgPattern);
  applyPageColorsToUI();
  applyPageMarginsToUI();
  applyPageSpacingToUI();
  applyPageOrientationToUI();
  // Reveal target popover and lock quick-popover-open BEFORE closing sibling menus so
  // the underlying dock can never restore or flash for a single frame during swaps.
  popover.classList.remove('hidden');
  _syncQuickPopoverBodyClass();
  closeAllEditorMenus({ keep: 'pagePopover' });
  if (!_secondaryCollapsed) {
    _secondaryCollapsed = true;
    _applyMenuToDOM();
  }
  if (!preview) {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
    _quickPopoverHoverPreview.markCommitted('page', { inTrigger: true, pin: _shouldPinOnClick() });
  }
  _syncMainMenuButtonsUI();
  _positionAnchoredPopover(popover, trigger, 312, 480, { belowSecondary: true });
  if (openKeyBefore !== 'page') {
    _triggerSubmenuEnter(popover, 'page', openKeyBefore);
  }
}

export function hidePagePopover() {
  const popover = document.getElementById('pagePopover');
  if (!popover || popover.classList.contains('hidden')) return;
  popover.classList.add('hidden');
  _syncQuickPopoverBodyClass();
  if (_quickPopoverHoverPreview.getActiveKey() === 'page') {
    _quickPopoverPointerDown = false;
  }
  if (_previewQuickPopover === 'page') {
    _previewQuickPopover = null;
    _syncHoverPreviewBodyClasses();
  }
  if (_quickPopoverHoverPreview.getActiveKey() === 'page') {
    _quickPopoverHoverPreview.resetIdle({ keepSuppressed: true });
  }
  _syncMainMenuButtonsUI();
  if (!isShapesPopoverOpen() && !isCadPopoverOpen()) {
    _modeHoverPreview.scheduleCloseCheck();
  }
}

export function togglePagePopover() {
  if (isPagePopoverOpen()) {
    if (_quickPopoverHoverPreview.isPreviewing() && _quickPopoverHoverPreview.getActiveKey() === 'page') {
      _quickPopoverHoverPreview.markCommitted('page', { inTrigger: true, pin: _shouldPinOnClick() });
      _previewQuickPopover = null;
      _syncHoverPreviewBodyClasses();
      setDockDrawingHidden(false, { immediate: true });
      _syncMainMenuButtonsUI();
      return;
    }
    _quickPopoverHoverPreview.suppressUntilLeave('page');
    hidePagePopover();
  } else {
    showPagePopover();
  }
}

function _repositionPagePopover() {
  if (!isPagePopoverOpen()) return;
  const popover = document.getElementById('pagePopover');
  const trigger = document.getElementById('menuBtn-page');
  _positionAnchoredPopover(popover, trigger, 312, 480, { belowSecondary: true });
}

function _setActivePatternButton(pattern) {
  document.querySelectorAll('.page-pattern-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.pattern === pattern);
  });
}

export function applyPageSpacingToUI() {
  const spacing = state.patternSpacing === 'tight' || state.patternSpacing === 'wide'
    ? state.patternSpacing
    : 'normal';
  document.querySelectorAll('.page-spacing-btn').forEach(btn => {
    const active = btn.dataset.spacing === spacing;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

export function applyPageOrientationToUI() {
  const orient = state.pageOrientation === 'landscape' ? 'landscape' : 'portrait';
  document.querySelectorAll('.page-orientation-btn').forEach(btn => {
    const active = btn.dataset.orientation === orient;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

export function applyBgPatternToUI() {
  _setActivePatternButton(state.bgPattern);
  applyPageSpacingToUI();
  applyPageOrientationToUI();
}

// ============================================================
// MENU ⋯ (overflow) — delegato al componente globale <ink-menu>
// ============================================================

let _toolbarMenuCtrl = null;

export function syncSendMenuAuthState() {
  const btn = document.getElementById('sendNotebookFromMenu');
  if (!btn) return;
  const hint = document.getElementById('sendNotebookAuthHint');
  const canSend = features.canUse('cloud.share');
  const reason = !authState.user ? 'Accedi con Google per attivare questa voce'
    : features.canUse('cloud.account') ? 'Verifica l’email del tuo account per inviare'
      : 'Attendi l’apertura della tua libreria';
  btn.classList.toggle('ui-menu-item--accent', canSend);
  btn.classList.toggle('ui-menu-item--auth-locked', !canSend);
  btn.title = canSend ? 'Invia questo quaderno a un amico' : reason;
  if (hint) {
    hint.classList.toggle('hidden', canSend);
    if (!canSend) hint.textContent = reason;
  }
}

function _setupMenuOverflow() {
  const btn = document.getElementById('toolbarMenuBtn');
  const panel = document.getElementById('toolbarMenuPanel');
  if (!btn || !panel) return;

  _toolbarMenuCtrl = createFloatingMenu({
    id: 'toolbarMenu',
    panel,
    trigger: btn,
    align: 'end',
    gap: 6,
    bindTriggerClick: true,
    onOpen: _renderOverflowMenu
  });
  syncSendMenuAuthState();
}

export function closeAllEditorMenus({ keep = null } = {}) {
  closeAllFloatingMenus({ exceptId: keep });
}

export function closeToolbarMenu() {
  _toolbarMenuCtrl?.close();
}

function _renderOverflowMenu() {
  syncSendMenuAuthState();

  const panel = document.getElementById('toolbarMenuPanel');
  if (!panel) return;

  panel.querySelector('#hiddenMenusSection')?.remove();

  const s = getSettings();
  const order  = s.mainMenuOrder  || MAIN_MENU_IDS;
  const hidden = s.mainMenuHidden || [];
  if (hidden.length === 0) return;

  const section = document.createElement('div');
  section.id = 'hiddenMenusSection';
  section.className = 'ui-menu-section';
  section.innerHTML = '<div class="ui-menu-section-title">Modalità nascoste</div>';

  const hiddenOrdered = order.filter(m => hidden.includes(m));
  hiddenOrdered.forEach(menu => {
    const meta = MENU_META[menu];
    if (!meta) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ui-menu-item';
    btn.setAttribute('role', 'menuitem');
    btn.dataset.menu = menu;
    btn.innerHTML = `${meta.svg}<span>Mostra ${meta.label}</span>`;
    btn.addEventListener('click', () => {
      _tryShowMenu(menu);
      _renderOverflowMenu();
      _toolbarMenuCtrl?.reposition();
      if (getSettings().mainMenuHidden.length === 0) closeToolbarMenu();
    });
    section.appendChild(btn);
  });

  panel.appendChild(section);
}

function _tryShowMenu(menu) {
  const s = getSettings();
  const hidden = new Set(s.mainMenuHidden || []);
  if (!hidden.has(menu)) return;
  hidden.delete(menu);
  updateSettings({ mainMenuHidden: [...hidden] }, { persist: true });
}

// ============================================================
// DOCK BUTTONS
// ============================================================

function _setupDockButtons() {
  STATIONERY_TOOLS.forEach(name => {
    const btn = document.getElementById(`btnTool-${name}`);
    if (!btn) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.activeTool === name) {
        if (_toolHoverPreview.isPreviewing() && _toolHoverPreview.getActiveKey() === name) {
          _toolHoverPreview.markCommitted(name, { inTrigger: true, pin: _shouldPinOnClick() });
          _previewToolConfigFor = null;
          _syncHoverPreviewBodyClasses();
          setDockDrawingHidden(false, { immediate: true });
          _syncToolButtonsPreviewUI();
          return;
        }
        const wasOpenForTool = isToolConfigPopoverOpen() && _toolConfigOpenFor === name;
        toggleToolConfigPopover(name, btn);
        if (wasOpenForTool) {
          _toolHoverPreview.suppressUntilLeave(name);
        }
      } else {
        setTool(name, { suppressToolHover: true });
      }
    });
  });

  document.querySelectorAll('.eraser-level-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const lvl = parseInt(btn.dataset.eraserLevel);
      if (lvl >= 1 && lvl <= 5) selectEraserLevel(lvl);
    });
  });

  document.getElementById('snapLinesToggle')
    ?.addEventListener('change', toggleSnapLines);
  document.getElementById('snapCirclesToggle')
    ?.addEventListener('change', toggleSnapCircles);
  document.getElementById('snapRectanglesToggle')
    ?.addEventListener('change', toggleSnapRectangles);
  document.getElementById('snapTrianglesToggle')
    ?.addEventListener('change', toggleSnapTriangles);
  document.getElementById('snapArrowsToggle')
    ?.addEventListener('change', toggleSnapArrows);
  document.getElementById('snapMathSymbolsToggle')
    ?.addEventListener('change', toggleSnapMathSymbols);
  document.getElementById('snapGreekLettersToggle')
    ?.addEventListener('change', toggleSnapGreekLetters);
  document.getElementById('snapNumbersToggle')
    ?.addEventListener('change', toggleSnapNumbers);
  document.getElementById('openSymbolCalibrationBtn')
    ?.addEventListener('click', (e) => {
      e.stopPropagation();
      const pop = document.getElementById('shapesPopover');
      if (pop) pop.classList.add('hidden');
      openSymbolCalibrationModal();
    });
  document.getElementById('snapEndpointsToggle')
    ?.addEventListener('change', toggleSnapEndpoints);
  document.getElementById('snapMidpointsToggle')
    ?.addEventListener('change', toggleSnapMidpoints);
  document.querySelectorAll('.line-angle-origin-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      setLineAngleOrigin(btn.dataset.angleOrigin);
    });
  });

  // Stile tratto
  document.querySelectorAll('.stroke-style-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      updateStrokeStyle(btn.dataset.style);
    });
  });

  _setupTextDockControls();
  _setupSelectionDockControls();
}

// ============================================================
// DOCK TESTO (#secondaryPanel-text)
// ============================================================

const TEXT_SIZE_PRESETS = [12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 60];

function _setupTextDockControls() {
  const dock = document.getElementById('secondaryPanel-text');
  if (!dock) return;

  // Evita che i click sui pulsanti rubino il focus durante la digitazione
  dock.addEventListener('pointerdown', (e) => {
    const tag = e.target && e.target.tagName;
    if (tag !== 'SELECT' && tag !== 'OPTION' && tag !== 'INPUT') {
      e.preventDefault();
    }
  });

  document.getElementById('textFontSelect')?.addEventListener('change', (e) => {
    applyTextStylePatch({ fontFamily: e.target.value });
    refocusActiveTextEditorIfEditing();
  });

  document.getElementById('textSizeSelect')?.addEventListener('change', (e) => {
    const val = parseInt(e.target.value, 10);
    if (!Number.isNaN(val)) applyTextStylePatch({ fontSize: val });
    refocusActiveTextEditorIfEditing();
  });

  document.getElementById('textSizeDecBtn')?.addEventListener('click', () => {
    const cur = getActiveTextStyle().fontSize || 18;
    const next = Math.max(10, cur - 2);
    applyTextStylePatch({ fontSize: next });
  });

  document.getElementById('textSizeIncBtn')?.addEventListener('click', () => {
    const cur = getActiveTextStyle().fontSize || 18;
    const next = Math.min(72, cur + 2);
    applyTextStylePatch({ fontSize: next });
  });

  document.getElementById('textBoldBtn')?.addEventListener('click', () => {
    const cur = getActiveTextStyle();
    applyTextStylePatch({ bold: !cur.bold });
  });

  document.getElementById('textItalicBtn')?.addEventListener('click', () => {
    const cur = getActiveTextStyle();
    applyTextStylePatch({ italic: !cur.italic });
  });

  document.getElementById('textUnderlineBtn')?.addEventListener('click', () => {
    const cur = getActiveTextStyle();
    applyTextStylePatch({ underline: !cur.underline });
  });

  document.getElementById('textStrikeBtn')?.addEventListener('click', () => {
    const cur = getActiveTextStyle();
    applyTextStylePatch({ strikethrough: !cur.strikethrough });
  });

  let _lastHighlightColor = '#fef08a';
  document.getElementById('textHighlightBtn')?.addEventListener('click', () => {
    const cur = getActiveTextStyle();
    if (cur.highlightColor) {
      _lastHighlightColor = cur.highlightColor;
      applyTextStylePatch({ highlightColor: null });
    } else {
      const picker = document.getElementById('textHighlightColorPicker');
      const nextColor = (picker && /^#[0-9a-fA-F]{6}$/.test(picker.value))
        ? picker.value.toLowerCase()
        : _lastHighlightColor;
      _lastHighlightColor = nextColor;
      applyTextStylePatch({ highlightColor: nextColor });
    }
  });

  document.getElementById('textHighlightColorPicker')?.addEventListener('input', (e) => {
    const val = (e.target.value || '').toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(val)) {
      _lastHighlightColor = val;
      applyTextStylePatch({ highlightColor: val });
    }
  });

  dock.querySelectorAll('.text-align-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      applyTextStylePatch({ align: btn.dataset.align });
    });
  });

  document.getElementById('textBulletListBtn')?.addEventListener('click', () => {
    applyListPrefixToActiveText('bullet');
    refocusActiveTextEditorIfEditing();
  });

  document.getElementById('textNumberListBtn')?.addEventListener('click', () => {
    applyListPrefixToActiveText('number');
    refocusActiveTextEditorIfEditing();
  });

  document.getElementById('textLineHeightSelect')?.addEventListener('change', (e) => {
    const val = parseFloat(e.target.value);
    if (Number.isFinite(val)) applyTextStylePatch({ lineHeight: val });
    refocusActiveTextEditorIfEditing();
  });

  dock.querySelectorAll('.text-color-swatch').forEach(swatch => {
    swatch.addEventListener('click', () => {
      applyTextStylePatch({ color: swatch.dataset.color });
    });
  });

  document.getElementById('textCustomColorPicker')?.addEventListener('input', (e) => {
    applyTextStylePatch({ color: e.target.value });
  });

  document.getElementById('textEditBtn')?.addEventListener('click', () => {
    editSelectedTextBox();
  });

  document.getElementById('textDeleteBtn')?.addEventListener('click', () => {
    deleteSelectedTextBox();
  });

  applyTextControlsToUI();
}

export function applyTextControlsToUI() {
  const style = getActiveTextStyle();
  const fontSel = document.getElementById('textFontSelect');
  if (fontSel) fontSel.value = style.fontFamily || 'sans';

  const sizeSel = document.getElementById('textSizeSelect');
  if (sizeSel) {
    const sz = Math.round(style.fontSize || 18);
    if (!TEXT_SIZE_PRESETS.includes(sz)) {
      let customOpt = sizeSel.querySelector('option[data-custom="1"]');
      if (!customOpt) {
        customOpt = document.createElement('option');
        customOpt.dataset.custom = '1';
        sizeSel.appendChild(customOpt);
      }
      customOpt.value = String(sz);
      customOpt.textContent = String(sz);
    }
    sizeSel.value = String(sz);
  }

  const boldBtn = document.getElementById('textBoldBtn');
  if (boldBtn) {
    boldBtn.classList.toggle('active', !!style.bold);
    boldBtn.setAttribute('aria-pressed', style.bold ? 'true' : 'false');
  }
  const italicBtn = document.getElementById('textItalicBtn');
  if (italicBtn) {
    italicBtn.classList.toggle('active', !!style.italic);
    italicBtn.setAttribute('aria-pressed', style.italic ? 'true' : 'false');
  }
  const underlineBtn = document.getElementById('textUnderlineBtn');
  if (underlineBtn) {
    underlineBtn.classList.toggle('active', !!style.underline);
    underlineBtn.setAttribute('aria-pressed', style.underline ? 'true' : 'false');
  }
  const strikeBtn = document.getElementById('textStrikeBtn');
  if (strikeBtn) {
    strikeBtn.classList.toggle('active', !!style.strikethrough);
    strikeBtn.setAttribute('aria-pressed', style.strikethrough ? 'true' : 'false');
  }

  const hlBtn = document.getElementById('textHighlightBtn');
  const hlBar = document.getElementById('textHighlightBar');
  const hlDot = document.getElementById('textHighlightChipDot');
  const hlPicker = document.getElementById('textHighlightColorPicker');
  const activeHl = style.highlightColor || null;
  if (hlBtn) {
    hlBtn.classList.toggle('active', !!activeHl);
    hlBtn.setAttribute('aria-pressed', activeHl ? 'true' : 'false');
  }
  if (activeHl) {
    if (hlBar) hlBar.style.backgroundColor = activeHl;
    if (hlDot) hlDot.style.backgroundColor = activeHl;
    if (hlPicker) hlPicker.value = activeHl;
  }

  const lhSel = document.getElementById('textLineHeightSelect');
  if (lhSel) {
    const lh = Number(style.lineHeight) || 1.35;
    lhSel.value = String(lh);
  }

  document.querySelectorAll('.text-align-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.align === (style.align || 'left'));
  });

  const colorLower = (style.color || '#000000').toLowerCase();
  document.querySelectorAll('.text-color-swatch').forEach(el => {
    const match = (el.dataset.color || '').toLowerCase() === colorLower;
    el.classList.toggle('ring-2', match);
    el.classList.toggle('ring-indigo-600', match);
    el.classList.toggle('ring-offset-1', match);
    el.classList.toggle('ring-offset-white', match);
    el.classList.toggle('dark:ring-offset-slate-900', match);
    el.classList.remove('ring-indigo-500', 'scale-105');
  });

  const customColor = document.getElementById('textCustomColorPicker');
  const activeColor = style.color || '#000000';
  if (customColor) customColor.value = activeColor;
  const customTrigger = document.getElementById('textCustomColorPickerTrigger');
  if (customTrigger) customTrigger.style.setProperty('--custom-color-value', activeColor);
  const customInner = document.getElementById('textCustomColorPickerInner');
  if (customInner) customInner.style.backgroundColor = activeColor;

  const activeBox = getActiveTextBox();
  const hasBox = !!(activeBox && activeBox.textBox);
  const editBtn = document.getElementById('textEditBtn');
  const delBtn = document.getElementById('textDeleteBtn');
  if (editBtn) editBtn.disabled = !hasBox || !!state.editingTextBoxId;
  if (delBtn) delBtn.disabled = !hasBox;
}

// ============================================================
// DOCK SELEZIONE (#secondaryPanel-selection)
// ============================================================

function _setupSelectionDockControls() {
  const dock = document.getElementById('secondaryPanel-selection');
  if (!dock) return;

  dock.querySelectorAll('.lasso-mode-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const mode = btn.dataset.lassoMode === 'rect' ? 'rect' : 'freehand';
      updateToolbarSettings({ lassoMode: mode });
      if (state.activeTool !== 'lasso') {
        setTool('lasso');
      } else {
        applyLassoControlsToUI();
      }
    });
  });

  document.getElementById('lassoFilterInk')?.addEventListener('change', (e) => {
    const nextInk = !!e.target.checked;
    if (!nextInk && state.lassoSelectText === false) {
      updateToolbarSettings({ lassoSelectInk: false, lassoSelectText: true });
    } else {
      updateToolbarSettings({ lassoSelectInk: nextInk });
    }
    applyLassoControlsToUI();
  });

  document.getElementById('lassoFilterText')?.addEventListener('change', (e) => {
    const nextText = !!e.target.checked;
    if (!nextText && state.lassoSelectInk === false) {
      updateToolbarSettings({ lassoSelectInk: true, lassoSelectText: false });
    } else {
      updateToolbarSettings({ lassoSelectText: nextText });
    }
    applyLassoControlsToUI();
  });

  document.getElementById('lassoCopyBtn')?.addEventListener('click', () => copySelection());
  document.getElementById('lassoCutBtn')?.addEventListener('click', () => cutSelection());
  document.getElementById('lassoPasteBtn')?.addEventListener('click', () => pasteSelection());
  document.getElementById('lassoDuplicateBtn')?.addEventListener('click', () => duplicateSelection());
  document.getElementById('lassoDeleteBtn')?.addEventListener('click', () => deleteSelection());

  applyLassoControlsToUI();
}

export function applyLassoControlsToUI() {
  const mode = state.lassoMode === 'rect' ? 'rect' : 'freehand';
  document.querySelectorAll('.lasso-mode-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.lassoMode === mode);
  });

  const inkEl = document.getElementById('lassoFilterInk');
  const textEl = document.getElementById('lassoFilterText');
  if (inkEl) inkEl.checked = state.lassoSelectInk !== false;
  if (textEl) textEl.checked = state.lassoSelectText !== false;

  const hasSel = hasLassoSelection();
  const hasClip = hasLassoClipboard();

  const copyBtn = document.getElementById('lassoCopyBtn');
  const cutBtn = document.getElementById('lassoCutBtn');
  const pasteBtn = document.getElementById('lassoPasteBtn');
  const dupBtn = document.getElementById('lassoDuplicateBtn');
  const delBtn = document.getElementById('lassoDeleteBtn');

  if (copyBtn) copyBtn.disabled = !hasSel;
  if (cutBtn) cutBtn.disabled = !hasSel;
  if (dupBtn) dupBtn.disabled = !hasSel;
  if (delBtn) delBtn.disabled = !hasSel;
  if (pasteBtn) pasteBtn.disabled = !hasClip;
}

// ============================================================
// COLOR PICKER POPOVER (delegato a color-popover.js)
// ============================================================

const _colorPopover = createColorPopoverController({
  getWritingToolForPalette: _getWritingToolForPalette,
  getWritingToolConfigForPalette: _getWritingToolConfigForPalette,
  getRecentColors: () => getToolbarSettings().recentColors || [],
  selectColor,
  updateOpacity,
  saveRecentColor,
  closeAllEditorMenus
});

export function repositionEditorPopovers() {
  _colorPopover.reposition();
  _repositionToolConfigPopover();
  _repositionShapesPopover();
  _repositionCadPopover();
  _repositionPagePopover();
}

export function isAnyEditorPopoverOpen() {
  return isToolConfigPopoverOpen() || isShapesPopoverOpen() || isCadPopoverOpen() || isPagePopoverOpen() || _colorPopover.isOpen() || isFloatingMenuOpen();
}

export function hideColorPickerPopover() {
  _colorPopover.hide();
  _modeHoverPreview.scheduleCloseCheck();
}

function _setupColorPopover() {
  _colorPopover.setup();
}

// ============================================================
// COMPACT / THEME
// ============================================================

let _compactFullscreenSynced = false;
let _compactResizeTimer = null;

function _scheduleCompactResize() {
  if (_compactResizeTimer !== null) clearTimeout(_compactResizeTimer);
  _compactResizeTimer = setTimeout(() => {
    _compactResizeTimer = null;
    window.dispatchEvent(new Event('resize'));
  }, 50);
}

export function toggleCompactMode() {
  initCompactFullscreenSync();
  const next = toggleAppFullscreen();
  if (state.compactMode !== next) {
    updateToolbarSettings({ compactMode: next });
    _scheduleCompactResize();
  }
}

export function initCompactFullscreenSync() {
  if (_compactFullscreenSynced) return;
  _compactFullscreenSynced = true;
  initAppFullscreenSync();
  onAppFullscreenChange((active) => {
    if (state.compactMode !== active) {
      updateToolbarSettings({ compactMode: active });
      _scheduleCompactResize();
    }
  });
}
