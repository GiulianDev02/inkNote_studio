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
import { emit } from '../core/events.js';
import {
  DEFAULT_SETTINGS, getSettings, updateSettings, resetSettings
} from '../core/app-settings.js';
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
import {
  isInputDiagRecording,
  startInputDiag,
  stopInputDiag,
  clearInputDiag,
  getInputDiagSummary,
  exportInputDiagJSON,
  onInputDiagChange,
  createInputDiagGlobalApi
} from '../../notebook/ink-engine/input-diagnostics.js';

import settingsHtml from './settings-modal.html?raw';

let _mounted = false;
let _isOpen  = false;
let _isResetConfirmOpen = false;
let _settingsModalCtrl = null;
let _activeTab = 'appearance';
/** @type {typeof DEFAULT_SETTINGS|null} */
let _draftSnapshot = null;

const PIPE_CHECK_FIELDS = Object.freeze([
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
  ['settingPipeQuadCircleFill', 'useQuadCircleFill'],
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
  return base;
}

function _ensureModalController() {
  if (_settingsModalCtrl) return _settingsModalCtrl;
  const modal = document.getElementById('settingsModal');
  if (!modal) return null;
  _settingsModalCtrl = registerModal(modal, {
    id: 'settingsModal',
    onClose: () => {
      if (_draftSnapshot) {
        updateSettings(_draftSnapshot, { persist: true });
      }
      _draftSnapshot = null;
      _isOpen = false;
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
  _mounted = true;
}

function _setActiveSettingsTab(tabId = 'appearance') {
  const validTabs = new Set(['appearance', 'input', 'ink']);
  const nextTab = validTabs.has(tabId) ? tabId : 'appearance';
  _activeTab = nextTab;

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
  const devOptsEl = document.getElementById('showDeveloperOptionsCheck');
  const showDevOpts = s.showDeveloperOptions === true;
  if (devOptsEl) devOptsEl.checked = showDevOpts;
  _syncDeveloperOptionsVisibility(showDevOpts);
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

  _setValue('baseJitterStrengthSlider',  s.baseJitterStrength != null ? s.baseJitterStrength : DEFAULT_SETTINGS.baseJitterStrength);
  _syncBaseJitterStrengthState(pipe.enableBaseMicroJitterFilter !== false);
  _setValue('diagonalWobbleStrengthSlider', s.diagonalWobbleStrength != null ? s.diagonalWobbleStrength : DEFAULT_SETTINGS.diagonalWobbleStrength);
  _syncDiagonalWobbleStrengthState(pipe.enableDiagonalWobbleFilter === true);
  _setValue('legacySmoothingStrengthSlider', s.legacySmoothingStrength != null ? s.legacySmoothingStrength : DEFAULT_SETTINGS.legacySmoothingStrength);
  _syncLegacySmoothingStrengthState(pipe.enablePostSmoothing !== false);
  _setValue('widthSmoothingStrengthSlider', s.widthSmoothingStrength != null ? s.widthSmoothingStrength : DEFAULT_SETTINGS.widthSmoothingStrength);
  _syncWidthSmoothingStrengthState(pipe.enableWidthSmoothing !== false);
  _syncPredictionControlsState(Boolean(pipe.enablePrediction), !!s.delegatedInk);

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
}

export function openSettingsModal() {
  closeAllFloatingMenus();
  mountSettingsModal();

  if (!_isOpen) {
    const snap = getSettings();
    _draftSnapshot = {
      ...snap,
      pagesSidebar: { ...(snap.pagesSidebar || {}) },
      inkPipeline: { ...(snap.inkPipeline || {}) }
    };
    _isOpen = true;
  }

  _syncModalControlsFromSettings(getSettings());

  const platformBadge = document.getElementById('inkPlatformBadge');
  if (platformBadge) {
    const plat = state.platform.family;
    platformBadge.textContent = plat === 'ios'
      ? 'Profilo iPad / Apple Pencil'
      : (plat === 'android' ? 'Profilo Android' : 'Profilo Desktop / Surface');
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

  const winTipBox = document.getElementById('windowsTouchTipBox');
  if (winTipBox) {
    const showWinTip = Boolean(state.platform?.os === 'windows' || state.platform?.isHybrid);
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
    _draftSnapshot = null;
  }
  const ctrl = _ensureModalController();
  if (ctrl && ctrl.isOpen()) {
    ctrl.close(cancel ? 'programmatic' : 'confirm');
    return;
  }
  if (cancel && _draftSnapshot) {
    updateSettings(_draftSnapshot, { persist: true });
  }
  _draftSnapshot = null;
  _isOpen = false;
}

export function confirmSettings() {
  const s = getSettings();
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

  if (!delegatedInk) {
    clearDelegatedInkPresenter();
  }

  updateSettings({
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
    showDeveloperOptions,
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
function _syncDeveloperOptionsVisibility(enabled) {
  const show = Boolean(enabled);
  document.querySelectorAll('#settingsModal [data-dev-option]').forEach((el) => {
    el.classList.toggle('hidden', !show);
  });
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
  if (slider) slider.disabled = !enabled;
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
  const active = enabled && !overriddenByDelegatedInk;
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

function _refreshLabels() {
  const s = getSettings();
  _setText('baseJitterStrengthValue',  s.baseJitterStrength != null ? s.baseJitterStrength : DEFAULT_SETTINGS.baseJitterStrength);
  _setText('diagonalWobbleStrengthValue', s.diagonalWobbleStrength != null ? s.diagonalWobbleStrength : DEFAULT_SETTINGS.diagonalWobbleStrength);
  _setText('legacySmoothingStrengthValue', `${s.legacySmoothingStrength != null ? s.legacySmoothingStrength : DEFAULT_SETTINGS.legacySmoothingStrength}%`);
  _setText('widthSmoothingStrengthValue', `${s.widthSmoothingStrength != null ? s.widthSmoothingStrength : DEFAULT_SETTINGS.widthSmoothingStrength}%`);
  _setText('curveTensionValue',        `${Math.round((s.curveTension != null ? s.curveTension : 0.5) * 100)}%`);
  _setText('pressureSensitivityValue', s.pressureSensitivity);
  _setText('pressureLightValue',       s.pressureLight);
  _setText('pressureHeavyValue',       s.pressureHeavy);
  _setText('pressureCurveValue',       s.pressureCurve);
  _setText('pressureSpeedWeightValue', s.pressureSpeedWeight);
  _setText('scrollSensitivityValue',   s.scrollSensitivity);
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
          updateSettings({ theme: val }, { persist: false });
        } else if (groupId === 'settingUndoRedoSize') {
          updateSettings({ undoRedoSize: val }, { persist: false });
        } else if (groupId === 'settingHandedness') {
          _syncSegmentedGroup('settingHandedness', val);
          const next = updateSettings({ handedness: val === 'left' ? 'left' : 'right' }, { persist: false });
          _syncPalmRejectionCardState(next.palmRejection !== false, next.handedness);
        } else if (groupId === 'settingPagesSidebarPosition') {
          updateSettings(
            { pagesSidebar: { ...getSettings().pagesSidebar, position: val === 'right' ? 'right' : 'left' } },
            { persist: true }
          );
        }
      });
    });
  });

  document.getElementById('settingAutoHideDock')
    ?.addEventListener('change', (e) => {
      updateSettings({ autoHideDock: !!e.target.checked }, { persist: false });
    });

  document.getElementById('settingLibraryShowTextBelow')
    ?.addEventListener('change', (e) => {
      updateSettings({ libraryShowTextBelow: !!e.target.checked }, { persist: false });
    });

  document.getElementById('settingLibraryShowPagePreview')
    ?.addEventListener('change', (e) => {
      updateSettings({ libraryShowPagePreview: !!e.target.checked }, { persist: false });
    });

  document.getElementById('palmRejectionCheck')
    ?.addEventListener('change', (e) => {
      const next = updateSettings({ palmRejection: !e.target.checked }, { persist: false });
      _syncPalmRejectionCardState(next.palmRejection !== false, next.handedness);
    });

  document.getElementById('horizontalScrollLockCheck')
    ?.addEventListener('change', (e) => {
      updateSettings({ horizontalScrollLock: !!e.target.checked }, { persist: false });
    });

  document.getElementById('invertDoubleTapZoomCheck')
    ?.addEventListener('change', (e) => {
      updateSettings({ invertDoubleTapZoom: !!e.target.checked }, { persist: false });
    });

  document.getElementById('adaptivePressureCheck')
    ?.addEventListener('change', (e) => {
      updateSettings({ adaptivePressure: !!e.target.checked }, { persist: false });
    });

  document.getElementById('showPenCursorCheck')
    ?.addEventListener('change', (e) => {
      updateSettings({ showPenCursor: !!e.target.checked }, { persist: false });
    });

  document.getElementById('screenConstantWidthCheck')
    ?.addEventListener('change', (e) => {
      updateSettings({ screenConstantWidth: !!e.target.checked }, { persist: false });
    });

  document.getElementById('delegatedInkCheck')
    ?.addEventListener('change', (e) => {
      const enabled = !!e.target.checked;
      if (!enabled) clearDelegatedInkPresenter();
      const next = updateSettings({ delegatedInk: enabled }, { persist: false });
      const pipe = next.inkPipeline || DEFAULT_SETTINGS.inkPipeline || {};
      _syncPredictionControlsState(Boolean(pipe.enablePrediction), enabled);
    });

  document.getElementById('rawPointerUpdateCheck')
    ?.addEventListener('change', (e) => {
      updateSettings({ useRawPointerUpdate: !!e.target.checked }, { persist: false });
    });

  document.getElementById('showDeveloperOptionsCheck')
    ?.addEventListener('change', (e) => {
      const enabled = !!e.target.checked;
      _syncDeveloperOptionsVisibility(enabled);
      updateSettings({ showDeveloperOptions: enabled }, { persist: false });
    });

  PIPE_CHECK_FIELDS.forEach(([elId, key]) => {
    document.getElementById(elId)?.addEventListener('change', (e) => {
      const checked = !!e.target.checked;
      const curSettings = getSettings();
      if (key === 'enableBaseMicroJitterFilter') {
        _syncBaseJitterStrengthState(checked);
      } else if (key === 'enableDiagonalWobbleFilter') {
        _syncDiagonalWobbleStrengthState(checked);
      } else if (key === 'enablePostSmoothing') {
        _syncLegacySmoothingStrengthState(checked);
      } else if (key === 'enableWidthSmoothing') {
        _syncWidthSmoothingStrengthState(checked);
      } else if (key === 'enablePrediction') {
        _syncPredictionControlsState(checked, !!curSettings.delegatedInk);
      }
      const current = curSettings.inkPipeline || DEFAULT_SETTINGS.inkPipeline;
      updateSettings({
        inkPipeline: { ...current, [key]: checked }
      }, { persist: false });
    });
  });

  document.getElementById('baseJitterStrengthSlider')?.addEventListener('input', (e) => {
    const val = parseInt(e.target.value, 10);
    if (!Number.isFinite(val)) return;
    updateSettings({ baseJitterStrength: val }, { persist: false });
    _setText('baseJitterStrengthValue', val);
  });

  document.getElementById('diagonalWobbleStrengthSlider')?.addEventListener('input', (e) => {
    const val = parseInt(e.target.value, 10);
    if (!Number.isFinite(val)) return;
    updateSettings({ diagonalWobbleStrength: val }, { persist: false });
    _setText('diagonalWobbleStrengthValue', val);
  });

  document.getElementById('legacySmoothingStrengthSlider')?.addEventListener('input', (e) => {
    const val = parseInt(e.target.value, 10);
    if (!Number.isFinite(val)) return;
    updateSettings({ legacySmoothingStrength: val }, { persist: false });
    _setText('legacySmoothingStrengthValue', `${val}%`);
  });

  document.getElementById('widthSmoothingStrengthSlider')?.addEventListener('input', (e) => {
    const val = parseInt(e.target.value, 10);
    if (!Number.isFinite(val)) return;
    updateSettings({ widthSmoothingStrength: val }, { persist: false });
    _setText('widthSmoothingStrengthValue', `${val}%`);
  });

  document.getElementById('curveInterpolationSelect')?.addEventListener('change', (e) => {
    const mode = e.target.value || 'catmull-rom';
    _syncCurveTensionVisibility(mode);
    updateSettings({ curveInterpolation: mode }, { persist: false });
  });

  document.getElementById('curveTensionSlider')?.addEventListener('input', (e) => {
    const pct = parseInt(e.target.value, 10);
    const val = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) / 100 : 0.5;
    updateSettings({ curveTension: val }, { persist: false });
    _setText('curveTensionValue', `${Math.round(val * 100)}%`);
  });

  [
    'pressureSensitivitySlider',
    'pressureLightSlider',
    'pressureHeavySlider',
    'pressureCurveSlider',
    'pressureSpeedWeightSlider'
  ].forEach(id => {
    document.getElementById(id)?.addEventListener('input', () => {
      const s = getSettings();
      updateSettings({
        pressureSensitivity: _getIntValue('pressureSensitivitySlider', s.pressureSensitivity),
        pressureLight:       _getIntValue('pressureLightSlider', s.pressureLight),
        pressureHeavy:       _getIntValue('pressureHeavySlider', s.pressureHeavy),
        pressureCurve:       _getIntValue('pressureCurveSlider', s.pressureCurve),
        pressureSpeedWeight: _getIntValue('pressureSpeedWeightSlider', s.pressureSpeedWeight)
      }, { persist: false });
      _refreshLabels();
    });
  });

  document.getElementById('scrollSensitivitySlider')?.addEventListener('input', (e) => {
    updateSettings({ scrollSensitivity: parseInt(e.target.value, 10) }, { persist: false });
    _setText('scrollSensitivityValue', e.target.value);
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
    const tab = (_activeTab === 'input' || _activeTab === 'ink') ? 'filters' : 'guide';
    emit('help:open', { tab });
  });

  if (typeof window !== 'undefined' && !window.__inkDiag) {
    window.__inkDiag = createInputDiagGlobalApi();
  }
  const _syncInputDiagUI = () => {
    const toggleBtn = document.getElementById('inputDiagToggleBtn');
    const statusEl = document.getElementById('inputDiagStatusText');
    if (!toggleBtn && !statusEl) return;
    const sum = getInputDiagSummary();
    if (toggleBtn) {
      toggleBtn.textContent = sum.recording ? 'Ferma registrazione' : 'Avvia registrazione';
    }
    if (statusEl) {
      const stateLabel = sum.recording ? 'Registrazione attiva' : 'Inattiva';
      if (sum.sampleCount === 0) {
        statusEl.textContent = `${stateLabel} · 0 campioni salvati`;
      } else {
        const flatPct = Math.round(sum.flatTimestampRatio * 100);
        statusEl.textContent = `${stateLabel} · ${sum.sampleCount} campioni (${sum.strokeCount} tratti) · dt med ${sum.dtMedianMs} ms · ts piatti ${flatPct}% · inversioni ${sum.reversalsCount} · scarti preproc ${sum.preprocessDroppedCount}`;
      }
    }
  };
  document.getElementById('inputDiagToggleBtn')?.addEventListener('click', () => {
    if (isInputDiagRecording()) {
      stopInputDiag();
    } else {
      startInputDiag({ clear: false });
    }
    _syncInputDiagUI();
  });
  document.getElementById('inputDiagClearBtn')?.addEventListener('click', () => {
    clearInputDiag();
    _syncInputDiagUI();
  });
  document.getElementById('inputDiagCopyBtn')?.addEventListener('click', async () => {
    const payload = exportInputDiagJSON({ pretty: false });
    const statusEl = document.getElementById('inputDiagStatusText');
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(payload);
        if (statusEl) statusEl.textContent = `JSON copiato negli appunti (${payload.length} caratteri)`;
      } else if (statusEl) {
        statusEl.textContent = `Clipboard non disponibile: usa console window.__inkDiag.exportJSON() (${payload.length} caratteri)`;
      }
    } catch {
      if (statusEl) statusEl.textContent = `Impossibile copiare: usa console window.__inkDiag.exportJSON() (${payload.length} caratteri)`;
    }
  });
  onInputDiagChange(() => {
    if (_isOpen) _syncInputDiagUI();
  });
  _syncInputDiagUI();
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
    const next = resetSettings({ persist: false });
    _syncModalControlsFromSettings(next);
  } finally {
    _isResetConfirmOpen = false;
  }
}

function _resetPressureDefaults() {
  updateSettings({
    pressureSensitivity: DEFAULT_SETTINGS.pressureSensitivity,
    pressureLight:       DEFAULT_SETTINGS.pressureLight,
    pressureHeavy:       DEFAULT_SETTINGS.pressureHeavy,
    pressureCurve:       DEFAULT_SETTINGS.pressureCurve,
    pressureSpeedWeight: DEFAULT_SETTINGS.pressureSpeedWeight
  }, { persist: false });
  _setValue('pressureSensitivitySlider', DEFAULT_SETTINGS.pressureSensitivity);
  _setValue('pressureLightSlider',       DEFAULT_SETTINGS.pressureLight);
  _setValue('pressureHeavySlider',       DEFAULT_SETTINGS.pressureHeavy);
  _setValue('pressureCurveSlider',       DEFAULT_SETTINGS.pressureCurve);
  _setValue('pressureSpeedWeightSlider', DEFAULT_SETTINGS.pressureSpeedWeight);
  _refreshLabels();
}