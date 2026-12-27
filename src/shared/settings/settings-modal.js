// ============================================================
// SETTINGS MODULE — si autogestisce (markup + binding + stato)
//
// NOTA v2: rimosso backdrop-blur dal markup per evitare il
// flicker dei canvas delle pagine durante lo scroll del modal.
// Inoltre applichiamo un "paint containment" via classe CSS
// (vedi style.css → #settingsModal) per isolare il repaint
// del modal dal resto della pagina.
//
// NOTA sidebar pagine: il select "settingPagesSidebarPosition"
// aggiorna `pagesSidebar.position` in app-settings. La sidebar
// (feature/pages-sidebar) sottoscrive `settings:changed` e si
// riposiziona automaticamente senza rebuild.
// ============================================================

import { state } from '../core/state.js';
import { emit, on } from '../core/events.js';
import {
  DEFAULT_SETTINGS, getSettings, updateSettings
} from '../core/app-settings.js';
import { isWorkerOffscreenSupported } from '../../notebook/render/canvas-factory.js';
import { closeAllFloatingMenus } from '../ui-components/floating-menu.js';
import { registerModal } from '../ui-components/modal.js';
import { showConfirmDialog } from '../ui-components/confirm-dialog.js';
import {
  getPWAInstallState,
  onPWAStatusChanged,
  resolveSettingsInstallPresentation,
  triggerPWAInstall
} from '../pwa/pwa.js';
import {
  isAppFullscreen,
  toggleAppFullscreen,
  onAppFullscreenChange
} from '../core/fullscreen.js';
import {
  isDelegatedInkSupported,
  clearDelegatedInkPresenter
} from '../../notebook/render/delegated-ink.js';
import { isRawPointerUpdateSupported } from '../../notebook/tools/raw-pointer-helpers.js';
import { getPenCapabilities } from '../../notebook/platform/profiles/index.js';
import { syncViewportLiveCanvasMode } from '../../notebook/render/canvas-overlay.js';
import { normalizeInkFillMode } from '../../notebook/tools/filters/pipeline-config.js';
import { bindWritingDiagnostics } from './writing-diagnostics.js';

let refreshDiagnostics;

import settingsHtml from './settings-modal.html?raw';

let _mounted = false;
let _isOpen  = false;
let _isResetConfirmOpen = false;
let _settingsModalCtrl = null;
let _activeTab = 'appearance';
// I controlli conservano la bozza. Solo il tema ha un'anteprima globale.
let _previewTheme = null;
let _resetPending = false;

function _discardDraft() {
  if (_previewTheme !== null) updateSettings({ theme: _previewTheme }, { persist: true });
  _previewTheme = null;
  _resetPending = false;
  _isOpen = false;
}

function syncLegacyControls() {
  const controls = document.getElementById('legacyLiveControls');
  if (!controls) return;
  const active = document.getElementById('settingLegacyLive')?.checked === true;
  controls.hidden = !active;
  controls.disabled = !active;
}

const PIPE_CHECK_FIELDS = Object.freeze([
  ['settingLegacyLive', 'useLegacyLiveFilters'],
  ['settingPipeDedup', 'enableDedup'],
  ['settingPipeCentroidMerge', 'enableCentroidMerge'],
  ['settingPipeBaseJitter', 'enableBaseMicroJitterFilter'],
  ['settingPipeFoldbackGuard', 'enableLiveFoldbackGuard'],
  ['settingPipeExtendedFoldback', 'enableExtendedFoldbackGuard'],
  ['settingPipeLandingFix', 'enableLandingFix'],
  ['settingPipeDecoupleZoom', 'decoupleZoom'],
  ['settingPipeDiagonalWobble', 'enableDiagonalWobbleFilter'],
  ['settingPipeTiltSmooth', 'enableTiltSmoothing'],
  ['settingPipePrediction', 'enablePrediction'],
  ['settingPipeHoverPrediction', 'enableHoverPrediction'],
  ['settingPipeZoomOutPostSmooth', 'enableZoomOutPostSmoothing'],
  ['settingPipePostSmooth', 'enablePostSmoothing'],
  ['settingPipePostCompaction', 'enablePostCompaction'],
  ['settingPipeWidthSmooth', 'enableWidthSmoothing'],
  ['settingPipeSpeedWidth', 'enableSpeedWidthModulation'],
  ['settingPipeDirectionalNib', 'enableDirectionalNib'],
  ['settingPipeLivePenTail', 'enableLivePenTailRedraw'],
  ['settingPipeDynamicEntryTaper', 'enableDynamicEntryTaper'],
  ['settingPipeDisableVisualFilters', 'disableVisualFilters']
]);

function _readInkPipelineFromModal(fallback = null) {
  const base = { ...(DEFAULT_SETTINGS.inkPipeline || {}), ...(fallback || {}) };
  for (let i = 0; i < PIPE_CHECK_FIELDS.length; i++) {
    const [elId, key] = PIPE_CHECK_FIELDS[i];
    const el = document.getElementById(elId);
    if (el) base[key] = !!el.checked;
  }
  const fillModeEl = document.getElementById('settingPipeInkFillMode');
  if (fillModeEl) {
    const mode = normalizeInkFillMode(fillModeEl.value);
    base.inkFillMode = mode;
    base.useQuadCircleFill = mode === 'quadCircle';
  }
  return base;
}

function _ensureModalController() {
  if (_settingsModalCtrl) return _settingsModalCtrl;
  const modal = document.getElementById('settingsModal');
  if (!modal) return null;
  _settingsModalCtrl = registerModal(modal, {
    id: 'settingsModal',
    onClose: () => {
      _discardDraft();
    }
  });
  return _settingsModalCtrl;
}

export function mountSettingsModal() {
  if (_mounted || document.getElementById('settingsModal')) {
    _ensureModalController();
    _mounted = true;
    return;
  }
  document.body.insertAdjacentHTML('beforeend', settingsHtml);
  _ensureModalController();
  _bindAll();
  on('settings:changed', ({ changed, settings }) => {
    if (changed.includes('delegatedInk') && !settings.delegatedInk) clearDelegatedInkPresenter();
    if (changed.includes('useDesynchronizedLiveCanvas')) syncViewportLiveCanvasMode();
  });
  _mounted = true;
}

function _setActiveSettingsTab(tabId = 'appearance') {
  const validTabs = new Set(['appearance', 'input', 'calibration', 'advanced']);
  const nextTab = validTabs.has(tabId) ? tabId : 'appearance';
  _activeTab = nextTab;
  if (nextTab === 'advanced' || nextTab === 'input') {
    _syncDeveloperOptionsVisibility(document.getElementById('showDeveloperOptionsCheck')?.checked);
  }

  document.querySelectorAll('#settingsModal [data-settings-tab]').forEach((btn) => {
    const isActive = btn.dataset.settingsTab === nextTab;
    btn.classList.toggle('is-active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
  });

  document.querySelectorAll('#settingsModal [data-settings-panel]').forEach((panel) => {
    const isVisible = panel.dataset.settingsPanel === nextTab;
    panel.classList.toggle('hidden', !isVisible);
  });

  const body = document.querySelector('#settingsModal .overflow-y-auto');
  if (body) body.scrollTop = 0;
  if (_diagnosticsVisible()) refreshDiagnostics?.();
  emit('settings:tab-changed', { tab: nextTab });
}

function _syncSegmentedGroup(groupId, value) {
  const input = document.getElementById(groupId);
  if (input && value != null) input.value = String(value);
  const group = document.querySelector(`#settingsModal [data-seg-group="${groupId}"]`);
  if (!group) return;
  group.querySelectorAll('[data-seg-value]').forEach((btn) => {
    const active = btn.dataset.segValue === String(value);
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-checked', String(active));
  });
}

function _syncSettingsPwaCard() {
  const btn = document.getElementById('settingsPwaInstallBtn');
  const desc = document.getElementById('settingsPwaStatusDesc');
  if (!btn || !desc) return;

  const ui = resolveSettingsInstallPresentation(getPWAInstallState());
  btn.textContent = ui.label;
  btn.disabled = ui.disabled;
  desc.textContent = ui.description;

  btn.classList.remove(
    'bg-indigo-600', 'hover:bg-indigo-700', 'text-white', 'shadow-sm',
    'bg-white', 'dark:bg-slate-800', 'text-slate-700', 'dark:text-slate-200',
    'border', 'border-slate-300', 'dark:border-slate-600', 'hover:bg-slate-100', 'dark:hover:bg-slate-700',
    'bg-emerald-100', 'dark:bg-emerald-900/40', 'text-emerald-700', 'dark:text-emerald-300'
  );

  if (ui.tone === 'installed') {
    btn.classList.add('bg-emerald-100', 'dark:bg-emerald-900/40', 'text-emerald-700', 'dark:text-emerald-300');
  } else if (ui.tone === 'primary') {
    btn.classList.add('bg-indigo-600', 'hover:bg-indigo-700', 'text-white');
  } else {
    btn.classList.add(
      'bg-white', 'dark:bg-slate-800', 'text-slate-700', 'dark:text-slate-200',
      'border', 'border-slate-300', 'dark:border-slate-600', 'hover:bg-slate-100', 'dark:hover:bg-slate-700'
    );
  }
}

function _syncSettingsFullscreenCard(active = isAppFullscreen()) {
  const btn = document.getElementById('settingsFullscreenBtn');
  const lbl = document.getElementById('settingsFullscreenBtnLabel');
  const desc = document.getElementById('settingsFullscreenDesc');
  const exp = document.getElementById('settingsFullscreenIconExpand');
  const red = document.getElementById('settingsFullscreenIconReduce');

  if (btn) {
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.classList.remove(
      'bg-indigo-600', 'hover:bg-indigo-700', 'text-white',
      'bg-white', 'dark:bg-slate-800', 'text-slate-700', 'dark:text-slate-200',
      'border', 'border-slate-300', 'dark:border-slate-600', 'hover:bg-slate-100', 'dark:hover:bg-slate-700'
    );
    if (active) {
      btn.classList.add('bg-indigo-600', 'hover:bg-indigo-700', 'text-white');
    } else {
      btn.classList.add(
        'bg-white', 'dark:bg-slate-800', 'text-slate-700', 'dark:text-slate-200',
        'border', 'border-slate-300', 'dark:border-slate-600', 'hover:bg-slate-100', 'dark:hover:bg-slate-700'
      );
    }
  }
  if (lbl) lbl.textContent = active ? 'Esci' : 'Attiva';
  if (desc) {
    desc.textContent = active
      ? 'Schermo intero attivo. Tocca Esci per ripristinare la vista normale.'
      : 'Espandi lo spazio di lavoro nascondendo le barre di sistema.';
  }
  if (exp) exp.style.display = active ? 'none' : '';
  if (red) red.style.display = active ? '' : 'none';
}

function _syncModalControlsFromSettings(s) {
  _syncSegmentedGroup('settingTheme', s.theme);
  _syncSegmentedGroup('settingPrintTheme', s.printTheme);
  _syncSegmentedGroup('settingHandedness', s.handedness);
  _syncSegmentedGroup('settingDockSize', s.dockSize);
  _syncSegmentedGroup('settingUndoRedoSize', s.undoRedoSize);
  _syncSegmentedGroup('settingPagesSidebarPosition', s.pagesSidebar?.position || 'left');

  const autoHideEl = document.getElementById('settingAutoHideDock');
  if (autoHideEl) autoHideEl.checked = !!s.autoHideDock;
  const libTextEl = document.getElementById('settingLibraryShowTextBelow');
  if (libTextEl) libTextEl.checked = !!s.libraryShowTextBelow;
  const libPreviewEl = document.getElementById('settingLibraryShowPagePreview');
  if (libPreviewEl) libPreviewEl.checked = !!s.libraryShowPagePreview;
  const fingerEl = document.getElementById('palmRejectionCheck');
  if (fingerEl) fingerEl.checked = s.palmRejection === false;
  _syncPalmRejectionCardState(
    s.palmRejection !== false,
    s.handedness || DEFAULT_SETTINGS.handedness
  );
  const hLockEl = document.getElementById('horizontalScrollLockCheck');
  if (hLockEl) hLockEl.checked = s.horizontalScrollLock !== false;
  const invDtzEl = document.getElementById('invertDoubleTapZoomCheck');
  if (invDtzEl) invDtzEl.checked = s.invertDoubleTapZoom === true;
  const adaptiveEl = document.getElementById('adaptivePressureCheck');
  if (adaptiveEl) adaptiveEl.checked = s.adaptivePressure !== false;
  const showPenCursorEl = document.getElementById('showPenCursorCheck');
  if (showPenCursorEl) showPenCursorEl.checked = s.showPenCursor !== false;
  const screenConstWidthEl = document.getElementById('screenConstantWidthCheck');
  if (screenConstWidthEl) screenConstWidthEl.checked = !!s.screenConstantWidth;
  const delegatedInkEl = document.getElementById('delegatedInkCheck');
  if (delegatedInkEl) delegatedInkEl.checked = !!s.delegatedInk;
  const rawPtrEl = document.getElementById('rawPointerUpdateCheck');
  if (rawPtrEl) rawPtrEl.checked = !!s.useRawPointerUpdate;
  const deferGraphics = document.getElementById('deferGraphicsDuringInkCheck');
  if (deferGraphics) {
    const supported = isWorkerOffscreenSupported();
    deferGraphics.disabled = !supported;
    deferGraphics.checked = supported && s.deferGraphicsDuringInk === true;
    const hint = document.getElementById('deferGraphicsDuringInkHint');
    if (hint) hint.textContent = supported ? '' : 'Disegno in background non supportato su questo dispositivo.';
  }
  const desyncLiveEl = document.getElementById('desynchronizedLiveCanvasCheck');
  if (desyncLiveEl) desyncLiveEl.checked = s.useDesynchronizedLiveCanvas !== false;
  const devOptsEl = document.getElementById('showDeveloperOptionsCheck');
  const showDevOpts = s.showDeveloperOptions === true;
  if (devOptsEl) devOptsEl.checked = showDevOpts;
  const pipe = s.inkPipeline || DEFAULT_SETTINGS.inkPipeline || {};
  for (let i = 0; i < PIPE_CHECK_FIELDS.length; i++) {
    const [elId, key] = PIPE_CHECK_FIELDS[i];
    const el = document.getElementById(elId);
    if (el) {
      el.checked = pipe[key] !== undefined
        ? Boolean(pipe[key])
        : Boolean(DEFAULT_SETTINGS.inkPipeline?.[key]);
    }
  }
  const fillModeEl = document.getElementById('settingPipeInkFillMode');
  if (fillModeEl) {
    fillModeEl.value = normalizeInkFillMode(pipe.inkFillMode, pipe.useQuadCircleFill);
  }

  syncLegacyControls();
  _setValue('baseJitterStrengthSlider',  s.baseJitterStrength != null ? s.baseJitterStrength : DEFAULT_SETTINGS.baseJitterStrength);
  _syncBaseJitterStrengthState(pipe.enableBaseMicroJitterFilter !== false);
  _setValue('diagonalWobbleStrengthSlider', s.diagonalWobbleStrength != null ? s.diagonalWobbleStrength : DEFAULT_SETTINGS.diagonalWobbleStrength);
  _setValue('legacySmoothingStrengthSlider', s.legacySmoothingStrength != null ? s.legacySmoothingStrength : DEFAULT_SETTINGS.legacySmoothingStrength);
  _syncLegacySmoothingStrengthState(pipe.enablePostSmoothing !== false);
  _setValue('widthSmoothingStrengthSlider', s.widthSmoothingStrength != null ? s.widthSmoothingStrength : DEFAULT_SETTINGS.widthSmoothingStrength);
  _syncWidthSmoothingStrengthState(pipe.enableWidthSmoothing !== false);
  _syncDeveloperOptionsVisibility(showDevOpts);

  _setValue('curveInterpolationSelect',  s.curveInterpolation || 'catmull-rom');
  _setValue('curveTensionSlider',        Math.round((s.curveTension != null ? s.curveTension : 0.5) * 100));
  _syncCurveTensionVisibility(s.curveInterpolation || 'catmull-rom');

  _setValue('pressureSensitivitySlider', s.pressureSensitivity);
  _setValue('pressureLightSlider',       s.pressureLight);
  _setValue('pressureHeavySlider',       s.pressureHeavy);
  _setValue('pressureCurveSlider',       s.pressureCurve);
  _setValue('pressureSpeedWeightSlider', s.pressureSpeedWeight);
  _setValue('scrollSensitivitySlider',   s.scrollSensitivity);

  _refreshLabels();
  if (_activeTab === 'calibration') emit('settings:pressure-preview');
}

export function openSettingsModal() {
  closeAllFloatingMenus();
  mountSettingsModal();

  if (_isOpen) return;
  _isOpen = true;
  _syncModalControlsFromSettings(getSettings());

  const platformBadge = document.getElementById('inkPlatformBadge');
  if (platformBadge) {
    const plat = state.platform.family;
    platformBadge.textContent = plat === 'ios'
      ? 'Profilo iPad / Apple Pencil'
      : (plat === 'android' ? 'Profilo Android' : 'Profilo desktop');
  }

  const delegatedHint = document.getElementById('delegatedInkSupportHint');
  if (delegatedHint) {
    delegatedHint.textContent = isDelegatedInkSupported()
      ? 'Supportato su questo browser/dispositivo. Quando attivo, sostituisce la predizione software per penna e stilografica.'
      : 'Non supportato da questo browser/dispositivo: resterà attiva la predizione software dell\'app.';
  }

  const rawPtrHint = document.getElementById('rawPointerUpdateSupportHint');
  if (rawPtrHint) {
    rawPtrHint.textContent = isRawPointerUpdateSupported()
      ? 'Supportato su questo browser/dispositivo. Quando spento, la scrittura resta sul solo pointermove + VSync.'
      : 'Non supportato da questo browser/dispositivo: resterà attivo solo pointermove + VSync.';
  }

  const desyncHint = document.getElementById('desynchronizedLiveCanvasHint');
  if (desyncHint) {
    const canDesync = state.platform?.family === 'desktop' && !state.platform?.isSafari;
    const desyncLiveEl = document.getElementById('desynchronizedLiveCanvasCheck');
    if (desyncLiveEl) desyncLiveEl.disabled = !canDesync;
    desyncHint.textContent = canDesync
      ? 'Disponibile su questo dispositivo. La modifica ricrea il canvas live al salvataggio.'
      : 'Non utilizzato su questo browser/dispositivo: resta attiva la modalità standard sincronizzata.';
  }

  const winTipBox = document.getElementById('windowsTouchTipBox');
  if (winTipBox) {
    const showWinTip = state.platform?.os === 'windows';
    winTipBox.classList.toggle('hidden', !showWinTip);
  }

  _syncSettingsFullscreenCard();
  _syncSettingsPwaCard();
  _setActiveSettingsTab(_activeTab);

  const ctrl = _ensureModalController();
  const modal = document.getElementById('settingsModal');
  if (!modal || !ctrl) return;
  ctrl.open();
  const body = modal.querySelector('.overflow-y-auto');
  if (body) body.scrollTop = 0;
  emit('settings:modal-opened');
}

export function closeSettingsModal({ cancel = true } = {}) {
  if (!cancel) {
    _previewTheme = null;
  }
  const ctrl = _ensureModalController();
  if (ctrl && ctrl.isOpen()) {
    ctrl.close(cancel ? 'programmatic' : 'confirm');
    return;
  }
  _discardDraft();
}

export function confirmSettings() {
  const s = _resetPending ? DEFAULT_SETTINGS : getSettings();
  const theme        = _getValue('settingTheme')      ?? s.theme;
  const printTheme   = _getValue('settingPrintTheme') ?? s.printTheme;
  const handedness   = _getValue('settingHandedness') || s.handedness;
  const dockSize     = _getValue('settingDockSize')     ?? s.dockSize;
  const undoRedoSize = _getValue('settingUndoRedoSize') ?? s.undoRedoSize;
  const sidebarPos   = _getValue('settingPagesSidebarPosition') === 'right' ? 'right' : 'left';
  const autoHideEl   = document.getElementById('settingAutoHideDock');
  const autoHideDock = autoHideEl ? !!autoHideEl.checked : !!s.autoHideDock;
  const libTextEl    = document.getElementById('settingLibraryShowTextBelow');
  const libraryShowTextBelow = libTextEl ? !!libTextEl.checked : !!s.libraryShowTextBelow;
  const libPreviewEl = document.getElementById('settingLibraryShowPagePreview');
  const libraryShowPagePreview = libPreviewEl ? !!libPreviewEl.checked : !!s.libraryShowPagePreview;
  const fingerEl     = document.getElementById('palmRejectionCheck');
  const palmRejection = fingerEl ? !fingerEl.checked : s.palmRejection;
  const hLockEl      = document.getElementById('horizontalScrollLockCheck');
  const horizontalScrollLock = hLockEl ? !!hLockEl.checked : s.horizontalScrollLock !== false;
  const invDtzEl     = document.getElementById('invertDoubleTapZoomCheck');
  const invertDoubleTapZoom = invDtzEl ? !!invDtzEl.checked : s.invertDoubleTapZoom === true;
  const adaptiveEl   = document.getElementById('adaptivePressureCheck');
  const adaptivePressure = adaptiveEl ? !!adaptiveEl.checked : s.adaptivePressure !== false;
  const showPenCursorEl = document.getElementById('showPenCursorCheck');
  const showPenCursor = showPenCursorEl ? !!showPenCursorEl.checked : s.showPenCursor !== false;
  const screenConstWidthEl = document.getElementById('screenConstantWidthCheck');
  const screenConstantWidth = screenConstWidthEl ? !!screenConstWidthEl.checked : !!s.screenConstantWidth;
  const delegatedInkEl = document.getElementById('delegatedInkCheck');
  const delegatedInk = delegatedInkEl ? !!delegatedInkEl.checked : !!s.delegatedInk;
  const rawPtrEl = document.getElementById('rawPointerUpdateCheck');
  const useRawPointerUpdate = rawPtrEl ? !!rawPtrEl.checked : !!s.useRawPointerUpdate;
  const desyncLiveEl = document.getElementById('desynchronizedLiveCanvasCheck');
  const useDesynchronizedLiveCanvas = desyncLiveEl ? !!desyncLiveEl.checked : s.useDesynchronizedLiveCanvas !== false;
  const devOptsEl = document.getElementById('showDeveloperOptionsCheck');
  const showDeveloperOptions = devOptsEl ? !!devOptsEl.checked : s.showDeveloperOptions === true;
  const inkPipeline  = _readInkPipelineFromModal(s.inkPipeline);

  const baseJitterStrength     = _getIntValue('baseJitterStrengthSlider', s.baseJitterStrength);
  const diagonalWobbleStrength = _getIntValue('diagonalWobbleStrengthSlider', s.diagonalWobbleStrength);
  const legacySmoothingStrength = _getIntValue('legacySmoothingStrengthSlider', s.legacySmoothingStrength);
  const widthSmoothingStrength = _getIntValue('widthSmoothingStrengthSlider', s.widthSmoothingStrength);
  const curveInterpolation     = _getValue('curveInterpolationSelect') || s.curveInterpolation || 'catmull-rom';
  const curveTensionPct        = _getIntValue('curveTensionSlider', Math.round((s.curveTension != null ? s.curveTension : 0.5) * 100));
  const curveTension           = Math.round(Math.max(0, Math.min(100, curveTensionPct))) / 100;

  const pressureSensitivity = _getIntValue('pressureSensitivitySlider', s.pressureSensitivity);
  const pressureLight       = _getIntValue('pressureLightSlider', s.pressureLight);
  const pressureHeavy       = _getIntValue('pressureHeavySlider', s.pressureHeavy);
  const pressureCurve       = _getIntValue('pressureCurveSlider', s.pressureCurve);
  const pressureSpeedWeight = _getIntValue('pressureSpeedWeightSlider', s.pressureSpeedWeight);

  updateSettings({
    ...(_resetPending ? DEFAULT_SETTINGS : {}),
    scrollSensitivity: _getIntValue('scrollSensitivitySlider', s.scrollSensitivity),
    theme,
    printTheme,
    handedness,
    dockSize,
    undoRedoSize,
    pagesSidebar: { ...s.pagesSidebar, position: sidebarPos },
    autoHideDock,
    libraryShowTextBelow,
    libraryShowPagePreview,
    palmRejection,
    horizontalScrollLock,
    invertDoubleTapZoom,
    adaptivePressure,
    showPenCursor,
    screenConstantWidth,
    delegatedInk,
    useRawPointerUpdate,
    useDesynchronizedLiveCanvas,
    showDeveloperOptions,
    deferGraphicsDuringInk: showDeveloperOptions &&
      document.getElementById('deferGraphicsDuringInkCheck')?.matches(':enabled:checked') === true,
    curveInterpolation,
    curveTension,
    baseJitterStrength,
    diagonalWobbleStrength,
    legacySmoothingStrength,
    widthSmoothingStrength,
    inkPipeline,
    pressureSensitivity,
    pressureLight,
    pressureHeavy,
    pressureCurve,
    pressureSpeedWeight
  }, { persist: true });

  closeSettingsModal({ cancel: false });
}

// ------------------------------------------------------------
// HELPERS
// ------------------------------------------------------------
function _setValue(id, v) { const el = document.getElementById(id); if (el) el.value = v; }
function _getValue(id)    { const el = document.getElementById(id); return el ? el.value : null; }
function _getIntValue(id, fallback) {
  const raw = _getValue(id);
  const n = raw != null ? parseInt(raw, 10) : NaN;
  return Number.isFinite(n) ? n : fallback;
}
function _setText(id, v)  { const el = document.getElementById(id); if (el) el.innerText = v; }
// Keep the saved switch position even when its parent is temporarily off.
function _syncDependentFilters() {
  for (const [parent, child] of [
    ['settingPipeDedup', 'settingPipeCentroidMerge'],
    ['settingPipeFoldbackGuard', 'settingPipeExtendedFoldback']
  ]) {
    const control = document.getElementById(child);
    if (control) control.disabled = !!control.closest('[data-unavailable]') || !document.getElementById(parent)?.checked;
  }
}

function _diagnosticsVisible() {
  const group = document.getElementById('developerOptions');
  return _isOpen && _activeTab === 'advanced' && state.settings?.showDeveloperOptions === true &&
    group?.open && !group.classList.contains('hidden') && document.getElementById('writingDiagnostics')?.open;
}

// Keep supported user preferences in Input. Only move the unavailable
// controls into the developer view, retaining their values and listeners.
const inputPositions = new WeakMap();

// A hidden flag keeps its saved value. Capability discovery can change after the
// first pen contact, so recheck when opening the panel. Never gate input here.
export function getSettingsCapabilities() {
  const { family, os, viewportClass } = state.platform || {};
  const caps = getPenCapabilities();
  const fast = family === 'ios' || caps.refreshTier === 'promotion' ||
    (family !== 'desktop' && caps.pointerMedianDtMs > 0 && caps.pointerMedianDtMs <= 9.5);
  return {
    phone: viewportClass === 'phone',
    landing: family === 'ios' || family === 'android',
    diagonal: family === 'desktop' && os === 'windows',
    raw: isRawPointerUpdateSupported(),
    delegated: isDelegatedInkSupported(),
    hover: caps.hoverSupported,
    fast,
    worker: isWorkerOffscreenSupported(),
    desync: family === 'desktop' && !state.platform?.isSafari
  };
}

function _syncDeveloperOptionsVisibility(enabled) {
  const show = Boolean(enabled);
  const available = getSettingsCapabilities();
  const group = document.getElementById('developerOptions');
  if (show && group.classList.contains('hidden')) group.open = true;
  group.classList.toggle('hidden', !show);
  const allowRecording = show && state.settings?.showDeveloperOptions === true;
  const controls = document.getElementById('diagnosticsControls');
  controls.hidden = controls.disabled = !allowRecording;
  document.getElementById('diagnosticsSaveHint').hidden = allowRecording;
  const unavailable = document.getElementById('unsupportedInputOptions');
  document.querySelectorAll('#settingsModal [data-pen-feature]').forEach((row) => {
    const key = row.dataset.penFeature;
    const supported = available[key];
    if (row.hasAttribute('data-input-option')) {
      if (!supported && !inputPositions.has(row)) {
        const anchor = document.createComment(key);
        row.before(anchor);
        inputPositions.set(row, anchor);
        unavailable.appendChild(row);
      } else if (supported && inputPositions.has(row)) {
        inputPositions.get(row).replaceWith(row);
        inputPositions.delete(row);
      }
    }
    row.toggleAttribute('data-unavailable', !supported);
    row.querySelectorAll('input').forEach(input => { input.disabled = !supported; });
    const label = row.querySelector('input')?.closest('label')?.querySelector('span');
    if (!label || key === 'raw' || key === 'delegated') return;
    let hint = label.querySelector('.ink-feature-hint');
    if (!supported && show) {
      if (!hint) {
        hint = document.createElement('span');
        hint.className = 'ink-feature-hint';
        label.appendChild(hint);
      }
      hint.textContent = key === 'hover' ? 'Avvicinamento dello stilo non rilevato.'
        : key === 'fast' ? 'Alta frequenza non rilevata.'
        : key === 'diagonal' ? 'Consigliata solo per stilo Windows MPP.'
        : 'Non disponibile su questo dispositivo.';
    } else hint?.remove();
  });
  _syncDependentFilters();
  _syncDiagonalWobbleStrengthState(document.getElementById('settingPipeDiagonalWobble')?.checked);
  _syncPredictionControlsState(document.getElementById('settingPipePrediction')?.checked,
    document.getElementById('delegatedInkCheck')?.checked);
}
function _syncCurveTensionVisibility(mode) {
  const row = document.getElementById('curveTensionRow');
  if (row) row.classList.toggle('hidden', mode !== 'cardinal');
}
function _syncBaseJitterStrengthState(enabled) {
  const row = document.getElementById('baseJitterStrengthRow');
  const slider = document.getElementById('baseJitterStrengthSlider');
  if (row) row.classList.toggle('opacity-50', !enabled);
  if (slider) slider.disabled = !enabled;
}
function _syncDiagonalWobbleStrengthState(enabled) {
  const row = document.getElementById('diagonalWobbleStrengthRow');
  const slider = document.getElementById('diagonalWobbleStrengthSlider');
  if (row) row.classList.toggle('opacity-50', !enabled);
  if (slider) slider.disabled = !enabled || !!slider.closest('[data-unavailable]');
}
function _syncLegacySmoothingStrengthState(enabled) {
  const row = document.getElementById('legacySmoothingStrengthRow');
  const slider = document.getElementById('legacySmoothingStrengthSlider');
  if (row) row.classList.toggle('opacity-50', !enabled);
  if (slider) slider.disabled = !enabled;
}
function _syncWidthSmoothingStrengthState(enabled) {
  const row = document.getElementById('widthSmoothingStrengthRow');
  const slider = document.getElementById('widthSmoothingStrengthSlider');
  if (row) row.classList.toggle('opacity-50', !enabled);
  if (slider) slider.disabled = !enabled;
}
function _syncPalmRejectionCardState(enabled, handedness = 'right') {
  const card = document.getElementById('palmRejectionOptionsCard');
  const hint = document.getElementById('palmRejectionStatusHint');
  if (card) {
    card.classList.toggle('opacity-55', !enabled);
  }
  if (hint) {
    const cornerLabel = handedness === 'left' ? 'basso-sinistra (Mancino)' : 'basso-destra (Destro)';
    if (!enabled) {
      hint.textContent = 'Con «Scrittura con il dito» attiva puoi scrivere con 1 dito e navigare con 2 dita; il blocco automatico quando la penna è appoggiata o vicina resta attivo.';
    } else {
      hint.textContent = `Zona con sensibilità aumentata: ${cornerLabel} — impostata dalla preferenza «Mano Dominante» in Aspetto.`;
    }
  }
}
function _syncHoverPredictionState(enabled, { overriddenByDelegatedInk = false } = {}) {
  const row = document.getElementById('settingPipeHoverPredictionRow');
  const cb = document.getElementById('settingPipeHoverPrediction');
  const desc = document.getElementById('settingPipeHoverPredictionDesc');
  const active = enabled && !overriddenByDelegatedInk && !row?.hasAttribute('data-unavailable');
  if (row) {
    row.classList.toggle('opacity-50', !active);
    row.classList.toggle('cursor-not-allowed', !active);
    row.classList.toggle('cursor-pointer', active);
  }
  if (cb) cb.disabled = !active;
  if (desc) {
    if (overriddenByDelegatedInk) {
      desc.textContent = 'Sospesa per penna e stilografica perché è attivo «Inchiostro delegato di sistema» (la tua scelta resta salvata).';
    } else if (enabled) {
      desc.textContent = 'Usa la traiettoria in avvicinamento prima del tocco per anticipare l\'attacco (solo anteprima, mai salvata).';
    } else {
      desc.textContent = 'Disattivata perché dipende da "Predizione punta a schermo" (la tua scelta resta salvata).';
    }
  }
}

function _syncPredictionControlsState(predictionEnabled, delegatedInkEnabled = false) {
  const overriddenByDelegatedInk = Boolean(delegatedInkEnabled && isDelegatedInkSupported());
  const predRow = document.getElementById('settingPipePredictionRow');
  const predCb = document.getElementById('settingPipePrediction');
  const predDesc = document.getElementById('settingPipePredictionDesc');
  if (predRow) {
    predRow.classList.toggle('opacity-50', overriddenByDelegatedInk);
    predRow.classList.toggle('cursor-not-allowed', overriddenByDelegatedInk);
    predRow.classList.toggle('cursor-pointer', !overriddenByDelegatedInk);
  }
  if (predCb) predCb.disabled = overriddenByDelegatedInk;
  if (predDesc) {
    predDesc.textContent = overriddenByDelegatedInk
      ? 'Sospesa automaticamente per penna e stilografica perché è attivo «Inchiostro delegato di sistema» (la tua scelta resta salvata e torna attiva con la matita o disattivandolo).'
      : 'Anticipa graficamente i prossimi millimetri per ridurre la latenza percepita (solo anteprima).';
  }
  _syncHoverPredictionState(predictionEnabled, { overriddenByDelegatedInk });
}

const PRESSURE_FIELDS = ['pressureSensitivity', 'pressureLight', 'pressureHeavy', 'pressureCurve'];

function _refreshLabels() {
  for (const key of [...PRESSURE_FIELDS, 'pressureSpeedWeight', 'baseJitterStrength', 'diagonalWobbleStrength', 'scrollSensitivity']) {
    _setText(key + 'Value', _getIntValue(key + 'Slider', DEFAULT_SETTINGS[key]));
  }
  for (const key of ['legacySmoothingStrength', 'widthSmoothingStrength', 'curveTension']) {
    _setText(key + 'Value', _getIntValue(key + 'Slider', 0) + '%');
  }
}

function _previewSelectedTheme(theme) {
  _previewTheme ??= getSettings().theme;
  updateSettings({ theme }, { persist: false });
}

// ------------------------------------------------------------
// BINDING
// ------------------------------------------------------------
let _bound = false;

function _bindAll() {
  if (_bound) return;
  _bound = true;

  document.querySelectorAll('#settingsModal [data-settings-tab]').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      _setActiveSettingsTab(tabBtn.dataset.settingsTab);
    });
  });

  document.querySelectorAll('#settingsModal [data-seg-group]').forEach((groupEl) => {
    const groupId = groupEl.dataset.segGroup;
    groupEl.querySelectorAll('[data-seg-value]').forEach((segBtn) => {
      segBtn.addEventListener('click', () => {
        const val = segBtn.dataset.segValue;
        _syncSegmentedGroup(groupId, val);
        if (groupId === 'settingTheme') {
          _previewSelectedTheme(val);
        } else if (groupId === 'settingHandedness') {
          _syncPalmRejectionCardState(!document.getElementById('palmRejectionCheck')?.checked, val);
        }
      });
    });
  });

  document.getElementById('palmRejectionCheck')?.addEventListener('change', (e) => {
    _syncPalmRejectionCardState(!e.target.checked, _getValue('settingHandedness'));
  });

  function syncPrediction() {
    _syncPredictionControlsState(
      !!document.getElementById('settingPipePrediction')?.checked,
      !!document.getElementById('delegatedInkCheck')?.checked
    );
  }
  document.getElementById('delegatedInkCheck')?.addEventListener('change', syncPrediction);

  document.getElementById('showDeveloperOptionsCheck')
    ?.addEventListener('change', (e) => {
      const enabled = !!e.target.checked;
      _syncDeveloperOptionsVisibility(enabled);
    });

  PIPE_CHECK_FIELDS.forEach(([elId, key]) => {
    document.getElementById(elId)?.addEventListener('change', (e) => {
      const checked = !!e.target.checked;
      if (key === 'useLegacyLiveFilters') syncLegacyControls();
      if (key === 'enableDedup' || key === 'enableLiveFoldbackGuard') {
        _syncDependentFilters();
      } else if (key === 'enableBaseMicroJitterFilter') {
        _syncBaseJitterStrengthState(checked);
      } else if (key === 'enableDiagonalWobbleFilter') {
        _syncDiagonalWobbleStrengthState(checked);
      } else if (key === 'enablePostSmoothing') {
        _syncLegacySmoothingStrengthState(checked);
      } else if (key === 'enableWidthSmoothing') {
        _syncWidthSmoothingStrengthState(checked);
      } else if (key === 'enablePrediction') {
        syncPrediction();
      }
    });
  });

  for (const key of [...PRESSURE_FIELDS, 'pressureSpeedWeight', 'baseJitterStrength', 'diagonalWobbleStrength',
    'legacySmoothingStrength', 'widthSmoothingStrength', 'curveTension', 'scrollSensitivity']) {
    document.getElementById(key + 'Slider')?.addEventListener('input', _refreshLabels);
  }

  document.querySelector('[data-settings-panel="calibration"]')?.addEventListener('input', () => {
    emit('settings:pressure-preview');
  });

  document.getElementById('curveInterpolationSelect')?.addEventListener('change', (e) => {
    const mode = e.target.value || 'catmull-rom';
    _syncCurveTensionVisibility(mode);
  });

  document.getElementById('settingsFullscreenBtn')?.addEventListener('click', () => {
    const next = toggleAppFullscreen();
    _syncSettingsFullscreenCard(next);
    setTimeout(() => window.dispatchEvent(new Event('resize')), 50);
  });

  onAppFullscreenChange((active) => {
    if (_isOpen) _syncSettingsFullscreenCard(active);
  });

  document.getElementById('settingsPwaInstallBtn')?.addEventListener('click', async () => {
    await triggerPWAInstall({ allowBrowserGuide: true });
    _syncSettingsPwaCard();
  });

  onPWAStatusChanged(() => {
    if (_isOpen) _syncSettingsPwaCard();
  });

  document.getElementById('resetSettingsBtn')  ?.addEventListener('click', _resetAllSettings);
  document.getElementById('confirmSettingsBtn')?.addEventListener('click', confirmSettings);
  document.getElementById('cancelSettingsBtn') ?.addEventListener('click', () => closeSettingsModal());
  document.getElementById('closeSettingsBtn')  ?.addEventListener('click', () => closeSettingsModal());
  document.getElementById('resetPressureBtn')  ?.addEventListener('click', _resetPressureDefaults);
  document.getElementById('settingsHelpBtn')   ?.addEventListener('click', () => {
    const tab = ['input', 'calibration', 'advanced'].includes(_activeTab) ? 'filters' : 'guide';
    emit('help:open', { tab });
  });

  refreshDiagnostics = bindWritingDiagnostics(_diagnosticsVisible);
  for (const id of ['developerOptions', 'writingDiagnostics']) {
    document.getElementById(id).addEventListener('toggle', () => {
      if (_diagnosticsVisible()) refreshDiagnostics();
    });
  }
}

async function _resetAllSettings() {
  if (_isResetConfirmOpen) return;
  _isResetConfirmOpen = true;
  try {
    const confirmed = await showConfirmDialog({
      title: 'Ripristinare tutte le impostazioni?',
      message: 'Tutti i parametri di aspetto, input e pressione torneranno ai valori predefiniti. Potrai comunque annullare finché non premi Salva.',
      confirmText: 'Ripristina',
      cancelText: 'Annulla',
      danger: true,
      zIndexClass: 'z-[120]'
    });
    if (!confirmed || !_isOpen) return;
    _resetPending = true;
    _previewSelectedTheme(DEFAULT_SETTINGS.theme);
    _syncModalControlsFromSettings(DEFAULT_SETTINGS);
  } finally {
    _isResetConfirmOpen = false;
  }
}

function _resetPressureDefaults() {
  document.getElementById('adaptivePressureCheck').checked = DEFAULT_SETTINGS.adaptivePressure;
  for (const key of PRESSURE_FIELDS) _setValue(key + 'Slider', DEFAULT_SETTINGS[key]);
  _refreshLabels();
  emit('settings:pressure-preview');
}