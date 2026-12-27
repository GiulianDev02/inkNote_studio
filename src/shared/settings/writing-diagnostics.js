import { state, viewport } from '../core/state.js';
import { DEFAULT_SETTINGS } from '../core/app-settings.js';
import { on } from '../core/events.js';
import { getToolbarSettingsForSave } from '../../notebook/toolbar/toolbar-settings.js';
import { isRawPointerUpdateSupported } from '../../notebook/tools/raw-pointer-helpers.js';
import { isDelegatedInkSupported } from '../../notebook/render/delegated-ink.js';
import { saveExportFile } from '../platform/desktop-bridge.js';
import { RELEASE_INFO } from '../release/release-info.js';
import { getStartupDevicePerfTier } from '../../notebook/platform/profiles/index.js';
import { getThumbnailCachePixels } from '../persistence/thumbnail-service.js';
import { computeVisiblePageSubRect } from '../../notebook/editor/viewport-compositor-helpers.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from '../../notebook/render/canvas-helpers.js';
import { readLiveCanvasAttributes } from '../../notebook/render/canvas-overlay.js';
import { measurePointMemory } from '../../notebook/ink-engine/ink-memory.js';
import { getTileCacheStats } from '../../notebook/render/tiles/tile-cache.js';
import { getPageOverviewCacheStats } from '../../notebook/render/tiles/page-overview-cache.js';
import {
  activeInkTiming, startInputDiag, stopInputDiag, clearInputDiag, getInputDiagSummary,
  getInkPerformanceSummary, exportInputDiagJSON, onInputDiagChange, createInputDiagGlobalApi
} from '../../notebook/ink-engine/input-diagnostics.js';

const metrics = {
  softwareMs: 'Latenza software', inputMs: 'Input', captureMs: 'Acquisizione',
  bufferMs: 'Attesa', preprocessMs: 'Preparazione', filterMs: 'Filtri live',
  renderMs: 'Disegno', predictionMs: 'Predizione', frameMs: 'Intervallo frame'
};
const fmt = (v, digits = 1) => Number.isFinite(v) ? v.toFixed(digits).replace('.', ',') : '—';

export function bindWritingDiagnostics(isVisible) {
  const el = id => document.getElementById('inputDiag' + id);
  const hud = document.createElement('div');
  hud.id = 'inkPerformanceHud';
  hud.hidden = true;
  hud.setAttribute('aria-hidden', 'true');
  document.body.appendChild(hud);
  const rows = Object.entries(metrics).map(([key, label]) => {
    const row = el('Metrics').insertRow();
    row.insertCell().textContent = label;
    const cells = ['mean', 'median', 'p95'].map(stat => ({ stat, cell: row.insertCell() }));
    return { key, cells };
  });

  function captureSettings(reason) {
    const timeline = activeInkTiming()?.timeline;
    if (!timeline) return;
    const app = {};
    for (const key of Object.keys(DEFAULT_SETTINGS)) app[key] = state.settings?.[key] ?? DEFAULT_SETTINGS[key];
    timeline.configure(reason, {
      app, toolbar: state.pages?.length ? getToolbarSettingsForSave() : null,
      scale: viewport.scale, dark: state.isDarkMode, paperPattern: state.bgPattern,
      hud: el('HudToggle').checked
    });
  }
  // Mounting the modal precedes initSettings. Only expose the recording
  // controls once developer mode is saved, never while editing a draft.
  let api;
  function syncDeveloperMode() {
    if (state.settings?.showDeveloperOptions) {
      api ??= createInputDiagGlobalApi();
      window.__inkDiag ??= api;
      return;
    }
    if (api && window.__inkDiag === api) delete window.__inkDiag;
    el('HudToggle').checked = false;
    if (activeInkTiming()) stopInputDiag();
    hud.hidden = true;
  }
  on('settings:profile-switch', () => {
    el('HudToggle').checked = false;
    hud.hidden = true;
    if (activeInkTiming()) stopInputDiag();
    clearInputDiag();
    el('Feedback').textContent = '';
  });
  queueMicrotask(syncDeveloperMode);
  on('settings:changed', ({ changed } = {}) => {
    if (changed?.includes('showDeveloperOptions')) syncDeveloperMode();
    captureSettings('settings');
  });
  on('toolbar-settings:changed', () => captureSettings('toolbar'));

  let exporting = false;
  function refresh() {
    const raw = getInputDiagSummary();
    const perf = getInkPerformanceSummary();
    const count = perf?.softwareMs?.count || 0;
    el('State').textContent = raw.recording ? 'In registrazione' : 'Inattiva';
    el('State').dataset.active = String(raw.recording);
    el('ToggleBtn').textContent = raw.recording ? 'Ferma registrazione'
      : raw.sampleCount || raw.eraserBatches || count ? 'Riprendi registrazione' : 'Avvia registrazione';
    el('Count').textContent = count + (count === 1 ? ' aggiornamento' : ' aggiornamenti');
    for (const { key, cells } of rows) {
      for (const { stat, cell } of cells) cell.textContent = fmt(perf?.[key]?.[stat], 2);
    }
    const tier = getStartupDevicePerfTier();
    el('System').textContent = [
      fmt(perf?.fps, 0) + ' FPS', 'Penna ' + fmt(perf?.penHz, 0) + ' Hz',
      'Frame persi ≈ ' + fmt(perf?.estimatedMissedFrames, 0),
      'Cache grafica ≈ ' + fmt(perf?.cacheMiB) + ' MiB', 'Profilo ' + tier
    ].join(' · ');
    el('StatusText').textContent = raw.sampleCount
      ? [raw.sampleCount + ' campioni', raw.strokeCount + (raw.strokeCount === 1 ? ' tratto' : ' tratti'),
        'Intervallo mediano ' + fmt(raw.dtMedianMs, 2) + ' ms',
        'Timestamp ripetuti ' + fmt(100 * raw.flatTimestampRatio) + '%',
        raw.reversalsCount + ' inversioni', raw.preprocessDroppedCount + ' scarti'].join(' · ')
      : 'Nessun campione registrato';
    if (raw.eraserBatches) {
      const prefix = raw.sampleCount ? el('StatusText').textContent + ' · ' : '';
      el('StatusText').textContent = prefix + 'Aggiornamenti gomma ' + raw.eraserBatches;
    }
    const empty = !raw.sampleCount && !raw.eraserBatches && !count;
    el('CopyBtn').disabled = el('ExportBtn').disabled = exporting || empty;
    el('ClearBtn').disabled = el('ToggleBtn').disabled = exporting;
  }

  let raf = null;
  let timer = null;
  let lastCount = -1;
  function sampleFrame(ts) {
    const timing = activeInkTiming();
    raf = null;
    if (!timing) return;
    const drawing = Boolean(state.isDrawing && state.currentStroke && !document.hidden);
    timing.frame(ts, drawing, performance.now());
    const config = timing.timeline.current;
    if (drawing && !(config || timing.context).liveCanvas) {
      const attrs = readLiveCanvasAttributes();
      if (attrs) {
        timing.context.liveCanvas = attrs;
        if (config) config.liveCanvas = attrs;
      }
    }
    timing.timeline.recoveryFrame(ts);
    if (drawing || timing.timeline.recovery) raf = requestAnimationFrame(sampleFrame);
  }

  function tick() {
    const timing = activeInkTiming();
    if (timing) {
      const tiles = getTileCacheStats().totalPixels;
      const overviews = getPageOverviewCacheStats().totalPixels;
      timing.cache(tiles + overviews);
      const samples = timing.memory.samples;
      const at = Math.round(performance.now());
      const pageIndex = state.activePageIndex;
      if (!state.isDrawing && !state.currentStroke && !document.hidden && state.pages?.[pageIndex] &&
          (!samples.length || at - samples[samples.length - 1].at >= 1500)) {
        const canvas = document.getElementById('viewportCompositorCanvas');
        const page = state.pages[pageIndex];
        const visible = computeVisiblePageSubRect(page.wrapper?.getBoundingClientRect?.(),
          document.getElementById('viewport')?.getBoundingClientRect?.(), PAGE_WIDTH, PAGE_HEIGHT);
        samples.push({ at, pageIndex, scale: viewport.scale, ...measurePointMemory(page, visible),
          tilePixels: tiles, overviewPixels: overviews, thumbnailPixels: getThumbnailCachePixels(),
          viewportPixels: canvas ? canvas.width * canvas.height : 0,
          estimatedJsHeapBytes: performance.memory?.usedJSHeapSize ?? null });
        if (samples.length > 120) samples.shift();
      }
    }
    hud.hidden = !timing || !el('HudToggle').checked || isVisible() || !state.pages?.length;
    if (!hud.hidden) {
      // Keep HUD work bounded independently of recording duration.
      const perf = timing.summary(120);
      hud.textContent = [
        'REC  ·  ' + timing.context.tier + '  ·  ' + fmt(perf.fps, 0) + ' FPS',
        'Software ' + fmt(perf.softwareMs?.mean) + ' ms  P95 ' + fmt(perf.softwareMs?.p95) + ' ms',
        'Input ' + fmt(perf.inputMs?.mean) + '  Attesa ' + fmt(perf.bufferMs?.mean) + ' ms',
        'Filtri ' + fmt(perf.filterMs?.mean) + '  Disegno ' + fmt(perf.renderMs?.mean) + ' ms',
        'Penna ' + fmt(perf.penHz, 0) + ' Hz  Persi ≈ ' + fmt(perf.estimatedMissedFrames, 0),
        'Cache ≈ ' + fmt(perf.cacheMiB) + ' MiB'
      ].join('\n');
    }
    if (isVisible() && timing && timing.updates.total !== lastCount) {
      lastCount = timing.updates.total;
      refresh();
    }
  }

  onInputDiagChange(({ recording }, reason) => {
    const timing = activeInkTiming();
    if (recording && !state.settings?.showDeveloperOptions) {
      stopInputDiag();
      return;
    }
    if (recording && !timing.context.version) {
      timing.context = {
        version: RELEASE_INFO.version, startedAt: new Date().toISOString(),
        tier: getStartupDevicePerfTier(), platform: state.platform?.family,
        os: state.platform?.os, viewportClass: state.platform?.viewportClass,
        physicalDensityRatio: state.platform?.physicalDensityRatio,
        hardwareConcurrency: navigator.hardwareConcurrency ?? null,
        deviceMemoryGiB: navigator.deviceMemory ?? null,
        screenCssPx: [window.screen.width, window.screen.height],
        rawPointerSupported: isRawPointerUpdateSupported(),
        delegatedInkSupported: isDelegatedInkSupported(),
        dpr: window.devicePixelRatio, rawPointerRequested: !!state.settings?.useRawPointerUpdate,
        delegatedInkRequested: !!state.settings?.delegatedInk,
        desynchronizedLiveRequested: state.settings?.useDesynchronizedLiveCanvas !== false
      };
    }
    if (recording && reason !== 'stroke') captureSettings(reason);
    if (recording && raf === null && state.isDrawing) raf = requestAnimationFrame(sampleFrame);
    if (recording && timer === null) {
      timer = setInterval(tick, 500);
      tick();
    } else if (!recording) {
      cancelAnimationFrame(raf);
      clearInterval(timer);
      timer = raf = null;
      hud.hidden = true;
      if (isVisible()) refresh();
    }
  });
  document.addEventListener('visibilitychange', () => {
    const clock = activeInkTiming();
    if (!clock) return;
    clock.resetPending();
    clock.timeline.recovery = null;
  });
  el('HudToggle').addEventListener('change', () => captureSettings('hud'));
  el('HudToggle').addEventListener('change', tick);
  el('ToggleBtn').addEventListener('click', () => {
    el('Feedback').textContent = '';
    if (activeInkTiming()) stopInputDiag();
    else if (state.settings?.showDeveloperOptions) startInputDiag({ clear: false });
    if (activeInkTiming()) refresh();
  });
  el('ClearBtn').addEventListener('click', () => {
    clearInputDiag();
    el('Feedback').textContent = 'Dati cancellati';
    hud.hidden = true;
    refresh();
  });
  el('CopyBtn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(exportInputDiagJSON());
      el('Feedback').textContent = 'JSON copiato negli appunti';
    } catch {
      el('Feedback').textContent = 'Appunti non disponibili. Usa Esporta JSON.';
    }
  });
  el('ExportBtn').addEventListener('click', async () => {
    if (exporting) return;
    exporting = true;
    const feedback = el('Feedback');
    feedback.textContent = 'Salvataggio del JSON in corso…';
    el('ExportBtn').disabled = el('CopyBtn').disabled = true;
    el('ClearBtn').disabled = el('ToggleBtn').disabled = true;
    try {
      const file = 'inknote-diagnostica-' + new Date().toISOString().replaceAll(':', '-') + '.json';
      const result = await saveExportFile(new TextEncoder().encode(exportInputDiagJSON()), file, {
        mimeType: 'application/json', extensions: ['json'], filterName: 'JSON'
      });
      if (result.cancelled) {
        feedback.textContent = 'Esportazione annullata.';
      } else if (result.saved && result.via === 'tauri') {
        const name = result.path?.split(/[\\/]/).pop() || file;
        feedback.textContent = 'JSON salvato correttamente · ' + name;
      } else if (result.saved && result.via === 'browser') {
        feedback.textContent = 'JSON inviato al browser. Verifica il file nei download · ' + file;
      } else {
        feedback.textContent = 'Salvataggio non confermato. Controlla la cartella di destinazione.';
      }
    } catch {
      feedback.textContent = 'Esportazione non riuscita. Riprova o usa Copia JSON.';
    } finally {
      exporting = false;
      refresh();
    }
  });
  return refresh;
}
