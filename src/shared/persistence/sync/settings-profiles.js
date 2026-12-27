import { MAIN_MENU_IDS, normalizeSettings } from '../../core/app-settings.js';
import { getUserSymbolRenderPrefs } from '../../../notebook/tools/shapes/user-symbol-profile.js';

// Opt in each new preference explicitly. Never serialize the application store,
// a notebook, the calibration profile or the runtime diagnostic state.
const GENERAL = [
  'theme', 'printTheme', 'handedness', 'mainMenuOrder', 'mainMenuHidden',
  'writingToolsOrder', 'librarySortBy', 'librarySortDir', 'libraryViewMode',
  'libraryCardSize', 'libraryShowTextBelow', 'libraryShowPagePreview'
];
const DEVICE = [
  'dockSize', 'undoRedoSize', 'autoHideDock', 'pressureSensitivity', 'pressureLight',
  'pressureHeavy', 'pressureCurve', 'pressureSpeedWeight', 'adaptivePressure',
  'scrollSensitivity', 'palmRejection', 'horizontalScrollLock', 'invertDoubleTapZoom',
  'showPenCursor', 'screenConstantWidth', 'delegatedInk', 'useRawPointerUpdate',
  'useDesynchronizedLiveCanvas', 'curveInterpolation', 'curveTension',
  'baseJitterStrength', 'diagonalWobbleStrength', 'legacySmoothingStrength',
  'widthSmoothingStrength', 'showDeveloperOptions', 'deferGraphicsDuringInk'
];
const PIPE = [
  'useLegacyLiveFilters', 'enableDedup', 'enableCentroidMerge', 'enableBaseMicroJitterFilter',
  'enableLandingFix', 'decoupleZoom', 'enableLiveFoldbackGuard', 'enableExtendedFoldbackGuard',
  'enableDiagonalWobbleFilter', 'enableTiltSmoothing', 'enablePrediction', 'enableHoverPrediction',
  'enablePostSmoothing', 'enableZoomOutPostSmoothing', 'enablePostCompaction',
  'enableWidthSmoothing', 'enableSpeedWidthModulation', 'enableDirectionalNib',
  'enableLivePenTailRedraw', 'inkFillMode', 'enableDynamicEntryTaper'
];
const platformNames = {
  ipados: 'iPad', ios: 'iPhone', windows: 'Windows', macos: 'Mac', android: 'Android',
  linux: 'Linux', unknown: 'Dispositivo'
};
export function platformLabel(os) {
  return Object.hasOwn(platformNames, os) ? platformNames[os] : platformNames.unknown;
}

export function validDeviceId(id) {
  return typeof id === 'string' && /^device_[a-f0-9]{32}$/.test(id);
}

export function makeDeviceId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return 'device_' + Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
}

export function deviceName(input) {
  const name = typeof input === 'string' ? input.trim().replace(/\s+/gu, ' ') : '';
  if (!name || name.length > 48 || /[\p{Cc}\p{Cf}]/u.test(name)) {
    throw new Error('Inserisci un nome da 1 a 48 caratteri.');
  }
  return name;
}

const select = (source, keys) => Object.fromEntries(keys.map(k => [k, source[k]]));
const sizes = ['small', 'medium', 'large'];

export function snapshotSettings(raw, renderPrefs) {
  const s = normalizeSettings(raw);
  return {
    general: {
      ...select(s, GENERAL),
      theme: ['dark', 'light', 'auto'].includes(s.theme) ? s.theme : 'auto',
      printTheme: s.printTheme === 'dark' ? 'dark' : 'light',
      handedness: s.handedness === 'left' ? 'left' : 'right',
      sidebarPosition: s.pagesSidebar.position,
      renderPrefs: getUserSymbolRenderPrefs({ renderPrefs })
    },
    device: {
      ...select(s, DEVICE),
      dockSize: sizes.includes(s.dockSize) ? s.dockSize : 'medium',
      scrollSensitivity: Number.isFinite(s.scrollSensitivity) ? Math.min(100, Math.max(0, s.scrollSensitivity)) : 50,
      inkPipeline: select(s.inkPipeline, PIPE)
    }
  };
}

function sameShape(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  return Object.keys(a).length === Object.keys(b).length &&
    Object.keys(b).every(k => Object.hasOwn(a, k) && sameShape(a[k], b[k]));
}

// Round-trip through the allowlist. Reject malformed or future payloads instead
// of turning a partial record into a factory reset.
export function readProfileValues(kind, values) {
  if (values && typeof values === 'object' && (kind === 'general' || kind === 'device')) {
    // Schema 1 before CAD. Migrate only a complete permutation of the five
    // old entries, keeping their relative order and all hidden choices.
    if (kind === 'general' && Array.isArray(values.mainMenuOrder) && values.mainMenuOrder.length === 5) {
      const legacy = MAIN_MENU_IDS.filter(id => id !== 'cad');
      const { mainMenuOrder, mainMenuHidden } = values;
      if (legacy.every(id => mainMenuOrder.includes(id)) &&
          Array.isArray(mainMenuHidden) && mainMenuHidden.length <= 2 &&
          mainMenuHidden.every(id => legacy.includes(id))) {
        const order = [...mainMenuOrder];
        order.splice(order.indexOf('page'), 0, 'cad');
        values = { ...values, mainMenuOrder: order };
      }
    }
    const clean = snapshotSettings({
      ...values, pagesSidebar: { position: values.sidebarPosition }
    }, values.renderPrefs)[kind];
    if (sameShape(values, clean)) return clean;
  }
  throw new Error('Profilo incompleto o incompatibile. Nessuna impostazione modificata.');
}

export function planRestore(current, selection, capabilities) {
  const patch = {};
  let renderPrefs = null;
  const skipped = [];
  if (selection.general) {
    const g = readProfileValues('general', selection.general);
    Object.assign(patch, select(g, GENERAL), {
      pagesSidebar: { ...current.pagesSidebar, position: g.sidebarPosition }
    });
    renderPrefs = g.renderPrefs;
  }
  if (selection.device) {
    const d = readProfileValues('device', selection.device);
    Object.assign(patch, d);
    const pipe = { ...d.inkPipeline, disableVisualFilters: false };
    patch.inkPipeline = pipe;
    for (const [key, feature] of [
      ['invertDoubleTapZoom', 'phone'], ['showPenCursor', 'hover'],
      ['delegatedInk', 'delegated'], ['useRawPointerUpdate', 'raw'],
      ['useDesynchronizedLiveCanvas', 'desync'], ['deferGraphicsDuringInk', 'worker'],
      ['diagonalWobbleStrength', 'diagonal']
    ]) {
      if (!capabilities[feature]) {
        if (patch[key] !== current[key]) skipped.push(key);
        delete patch[key];
      }
    }
    for (const [key, feature] of [
      ['enableDiagonalWobbleFilter', 'diagonal'], ['enableHoverPrediction', 'hover'],
      ['enableLandingFix', 'landing'], ['enableLiveFoldbackGuard', 'fast'],
      ['enableExtendedFoldbackGuard', 'fast']
    ]) {
      if (!capabilities[feature]) {
        if (pipe[key] !== current.inkPipeline[key]) skipped.push(key);
        pipe[key] = current.inkPipeline[key];
      }
    }
  }
  return { patch, renderPrefs, skipped };
}
