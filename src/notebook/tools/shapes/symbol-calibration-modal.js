/**
 * @module notebook/tools/shapes/symbol-calibration-modal
 *
 * Modale «Calibra scrittura…» per addestrare e gestire in locale i 39 simboli
 * riconoscibili (10 cifre + 17 lettere greche + 12 simboli matematici, inclusa `⇒`).
 *
 * - Tab «Calibra»: selezione diretta dalla griglia dei simboli, pad multi-tratto (1–3 tratti),
 *   scelta per singolo simbolo tra «Aggiungi» e «Sostituisci», fino a 10 esempi per cifra e 4 per gli altri simboli.
 * - Tab «Gestisci salvati»: anteprime vettoriali dei campioni salvati, cambio modalità
 *   immediato, rimozione singolo campione/simbolo e ripristino completo inline.
 * - Privacy: tutto resta in `localStorage` su questo dispositivo.
 */

import './symbol-calibration-modal.css';
import { appendPadSamples } from './recognition-ink.js';
import {
  USER_CALIBRATABLE_SYMBOLS,
  MAX_SAMPLES_PER_SYMBOL, MAX_DIGIT_SAMPLES, maxSamplesForSymbol, isSimilarDigitSample,
  MAX_STROKES_PER_SAMPLE,
  SAMPLE_POINTS_PER_STROKE,
  getCalibratableSymbolMeta,
  getUserSymbolRenderPrefs,
  setUserSymbolRenderPrefs,
  countCalibratedSymbols,
  upsertUserSymbolSample,
  setUserSymbolMode,
  removeUserSymbolSample,
  removeUserSymbol,
  saveUserSymbolProfile,
  clearUserSymbolProfile
} from './user-symbol-profile.js';
import { TEXT_FONTS } from '../../render/text-box-render.js';
import {
  getActiveUserSymbolProfile,
  setActiveUserSymbolProfile
} from './shapes.js';

const FONT_OPTIONS = Object.freeze([
  { id: 'serif', label: 'Serif' },
  { id: 'sans', label: 'Sans' },
  { id: 'mono', label: 'Mono' },
  { id: 'hand', label: 'Mano' }
]);

const STROKE_COLORS = ['#2563eb', '#059669', '#d97706'];
const GREEK_SYMBOLS = USER_CALIBRATABLE_SYMBOLS.filter((s) => s.category === 'greek');
const MATH_SYMBOLS = USER_CALIBRATABLE_SYMBOLS.filter((s) => s.category === 'math');
const NUMBER_SYMBOLS = USER_CALIBRATABLE_SYMBOLS.filter((s) => s.category === 'number');

let _root = null;
let _activeTab = 'calibrate';
let _selectedId = USER_CALIBRATABLE_SYMBOLS[0].id;
const _draftModeBySymbol = new Map();
let _draftStrokes = [];
let _drawingStroke = null;
let _activePointerId = null;
let _canvasEl = null;
let _feedbackText = '';
let _feedbackTimer = null;
let _confirmResetArmed = false;

export function updateCalibrateSymbolsBadge() {
  const badge = document.getElementById('calibrateSymbolsBadge');
  if (!badge) return;
  const count = countCalibratedSymbols(getActiveUserSymbolProfile());
  badge.textContent = count > 0 ? `${count} salvat${count === 1 ? 'o' : 'i'}` : 'Locale';
}

function _getSymbolEntry(profile, symbolId) {
  return profile?.symbols?.[symbolId] || null;
}

function _getEffectiveMode(profile, symbolId) {
  const existing = _getSymbolEntry(profile, symbolId);
  if (existing) return existing.mode === 'replace' ? 'replace' : 'add';
  return _draftModeBySymbol.get(symbolId) === 'replace' ? 'replace' : 'add';
}

function _persistProfile(nextProfile) {
  const saved = saveUserSymbolProfile(nextProfile);
  setActiveUserSymbolProfile(saved);
  updateCalibrateSymbolsBadge();
  return saved;
}

function _showFeedback(msg) {
  _feedbackText = msg;
  if (_feedbackTimer) clearTimeout(_feedbackTimer);
  const el = _root?.querySelector('.symcal-feedback');
  if (el) el.textContent = msg;
  _feedbackTimer = setTimeout(() => {
    _feedbackText = '';
    const node = _root?.querySelector('.symcal-feedback');
    if (node) node.textContent = '';
  }, 2400);
}

function _buildSampleSvg(sample) {
  const paths = [];
  const strokes = Array.isArray(sample?.strokes) ? sample.strokes : [];
  for (let s = 0; s < strokes.length; s++) {
    const flat = strokes[s];
    if (!Array.isArray(flat) || flat.length < 4) continue;
    const cmds = [];
    for (let i = 0; i < SAMPLE_POINTS_PER_STROKE && i * 2 + 1 < flat.length; i++) {
      const x = 50 + flat[i * 2] * 78;
      const y = 50 + flat[i * 2 + 1] * 78;
      cmds.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
    }
    const color = STROKE_COLORS[s % STROKE_COLORS.length];
    paths.push(`<path d="${cmds.join(' ')}" fill="none" stroke="${color}" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round"/>`);
  }
  return `<svg viewBox="0 0 100 100" aria-hidden="true">${paths.join('')}</svg>`;
}

function _drawPadCanvas() {
  if (!_canvasEl) return;
  const rect = _canvasEl.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const targetW = Math.round(rect.width * dpr);
  const targetH = Math.round(rect.height * dpr);
  if (_canvasEl.width !== targetW || _canvasEl.height !== targetH) {
    _canvasEl.width = targetW;
    _canvasEl.height = targetH;
  }
  const ctx = _canvasEl.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  const allStrokes = _drawingStroke ? [..._draftStrokes, _drawingStroke] : _draftStrokes;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 4;

  for (let s = 0; s < allStrokes.length; s++) {
    const pts = allStrokes[s];
    if (!pts || pts.length < 2) continue;
    ctx.strokeStyle = STROKE_COLORS[s % STROKE_COLORS.length];
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.stroke();
  }

  const placeholder = _root?.querySelector('.symcal-canvas-placeholder');
  if (placeholder) {
    placeholder.style.display = allStrokes.length === 0 ? 'flex' : 'none';
  }
  const saveBtn = _root?.querySelector('[data-action="save-sample"]');
  if (saveBtn) saveBtn.disabled = _draftStrokes.length === 0;
  const undoBtn = _root?.querySelector('[data-action="undo-stroke"]');
  if (undoBtn) undoBtn.disabled = _draftStrokes.length === 0;
  const clearBtn = _root?.querySelector('[data-action="clear-pad"]');
  if (clearBtn) clearBtn.disabled = _draftStrokes.length === 0;
}

function _getCanvasPoint(e) {
  if (!_canvasEl) return { x: 0, y: 0 };
  const rect = _canvasEl.getBoundingClientRect();
  return {
    x: e.clientX - rect.left,
    y: e.clientY - rect.top
  };
}

function _attachPadEvents() {
  _canvasEl = _root?.querySelector('#symcalPadCanvas') || null;
  if (!_canvasEl) return;

  _canvasEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (_draftStrokes.length >= MAX_STROKES_PER_SAMPLE) {
      _showFeedback(`Massimo ${MAX_STROKES_PER_SAMPLE} tratti per campione`);
      return;
    }
    e.preventDefault();
    _activePointerId = e.pointerId;
    try { _canvasEl.setPointerCapture(e.pointerId); } catch {}
    _drawingStroke = [_getCanvasPoint(e)];
    _drawPadCanvas();
  });

  function append(e) {
    if (appendPadSamples(_drawingStroke, e, _canvasEl.getBoundingClientRect())) return true;
    _drawingStroke = null;
    _activePointerId = null;
    _showFeedback('Tratto troppo lungo. Riprova.');
    _drawPadCanvas();
    return false;
  }
  _canvasEl.addEventListener('pointermove', (e) => {
    if (!_drawingStroke || e.pointerId !== _activePointerId) return;
    e.preventDefault();
    const length = _drawingStroke.length;
    if (append(e) && _drawingStroke.length !== length) _drawPadCanvas();
  });
  const finishStroke = (e) => {
    if (!_drawingStroke || e.pointerId !== _activePointerId) return;
    if (e.type === 'pointerup' && append(e) && _drawingStroke.length >= 2) {
      _draftStrokes.push(_drawingStroke);
    }
    _drawingStroke = null;
    _activePointerId = null;
    try { _canvasEl.releasePointerCapture(e.pointerId); } catch {}
    _drawPadCanvas();
  };

  _canvasEl.addEventListener('pointerup', finishStroke);
  _canvasEl.addEventListener('pointercancel', finishStroke);
  _canvasEl.addEventListener('lostpointercapture', finishStroke);

  requestAnimationFrame(_drawPadCanvas);
}

function _escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function _renderSymbolButton(meta, profile, glyphFontCss) {
  const entry = _getSymbolEntry(profile, meta.id);
  const count = entry?.samples?.length || 0;
  const isSelected = meta.id === _selectedId;
  const isReplace = entry?.mode === 'replace';
  const aria = `${meta.label} (${meta.symbol}), ${count} su ${maxSamplesForSymbol(meta.id)} campioni${isReplace ? ', modalità sostituisci' : ''}`;
  return `
    <button
      type="button"
      class="symcal-symbol-btn${count > 0 ? ' has-samples' : ''}"
      data-action="select-symbol"
      data-symbol-id="${meta.id}"
      aria-pressed="${isSelected ? 'true' : 'false'}"
      aria-label="${_escapeHtml(aria)}"
      title="${_escapeHtml(meta.label)}"
    >
      ${isReplace ? '<span class="symcal-mode-dot" title="Sostituisce il riconoscimento integrato"></span>' : ''}
      <span class="symcal-symbol-glyph" style="font-family:${_escapeHtml(glyphFontCss)}">${meta.symbol}</span>
      <span class="symcal-symbol-count">${count}/${maxSamplesForSymbol(meta.id)}</span>
    </button>
  `;
}

function _renderCalibrateBody(profile) {
  const meta = getCalibratableSymbolMeta(_selectedId) || USER_CALIBRATABLE_SYMBOLS[0];
  const entry = _getSymbolEntry(profile, meta.id);
  const sampleCount = entry?.samples?.length || 0;
  const mode = _getEffectiveMode(profile, meta.id);
  const renderPrefs = getUserSymbolRenderPrefs(profile);
  const glyphFontCss = TEXT_FONTS[renderPrefs.fontFamily] || TEXT_FONTS.serif;
  const modeDesc = mode === 'replace'
    ? 'Usa solo i tuoi campioni ed esclude il riconoscimento integrato di questo simbolo.'
    : meta.category === 'number'
      ? 'Adatta la rete alla tua grafia su questo dispositivo, anche per le quote CAD.'
      : 'Mantiene il riconoscimento integrato e aggiunge anche i tuoi campioni.';

  return `
    <div class="symcal-calib-layout">
      <div>
        <div class="symcal-grid-head">
          <div class="symcal-group-label">Lettere greche (${GREEK_SYMBOLS.length})</div>
          <span class="symcal-step-info">${countCalibratedSymbols(profile)}/${USER_CALIBRATABLE_SYMBOLS.length} calibrati</span>
        </div>
        <div class="symcal-symbol-grid">
          ${GREEK_SYMBOLS.map((s) => _renderSymbolButton(s, profile, glyphFontCss)).join('')}
        </div>

        <div class="symcal-group-label">Simboli matematici (${MATH_SYMBOLS.length})</div>
        <div class="symcal-symbol-grid">
          ${MATH_SYMBOLS.map((s) => _renderSymbolButton(s, profile, glyphFontCss)).join('')}
        </div>

        <div class="symcal-group-label">Numeri (${NUMBER_SYMBOLS.length})</div>
        <div class="symcal-symbol-grid">
          ${NUMBER_SYMBOLS.map((s) => _renderSymbolButton(s, profile, glyphFontCss)).join('')}
        </div>
      </div>

      <div class="symcal-pad-col">
        <div class="symcal-active-head">
          <div class="symcal-active-id">
            <span class="symcal-big-glyph" style="font-family:${_escapeHtml(glyphFontCss)}" aria-hidden="true">${meta.symbol}</span>
            <div>
              <div class="symcal-active-name">${_escapeHtml(meta.label)} · ${sampleCount}/${maxSamplesForSymbol(meta.id)}</div>
              <div class="symcal-active-hint">${_escapeHtml(meta.hint)}</div>
              ${sampleCount >= maxSamplesForSymbol(meta.id)
                ? '<div class="symcal-active-hint">Il prossimo esempio sostituirà il più vecchio.</div>'
                : meta.category === 'number'
                  ? '<div class="symcal-active-hint">Prova 4–6 esempi diversi. Ripetere la stessa forma può favorirla troppo.</div>'
                  : ''}
            </div>
          </div>
        </div>

        <div class="symcal-mode-row">
          <div class="symcal-seg" role="group" aria-label="Comportamento per ${_escapeHtml(meta.label)}">
            <button type="button" class="symcal-seg-btn" data-action="set-mode" data-mode="add" aria-pressed="${mode === 'add'}">Aggiungi</button>
            <button type="button" class="symcal-seg-btn" data-action="set-mode" data-mode="replace" aria-pressed="${mode === 'replace'}">Sostituisci</button>
          </div>
          <span class="symcal-step-info">Max ${MAX_STROKES_PER_SAMPLE} tratti per esempio</span>
        </div>
        <div class="symcal-mode-desc">${_escapeHtml(modeDesc)}</div>

        <div class="symcal-canvas-wrap">
          <canvas id="symcalPadCanvas" class="symcal-canvas" data-testid="symcal-pad-canvas" aria-label="Area di disegno per ${_escapeHtml(meta.label)}"></canvas>
          <div class="symcal-canvas-placeholder">Disegna qui «${meta.symbol}» (${meta.defaultMaxStrokes === 1 ? '1 tratto' : `fino a ${meta.defaultMaxStrokes} tratti`})</div>
        </div>

        <div class="symcal-pad-actions">
          <div class="symcal-btn-group">
            <button type="button" class="symcal-btn" data-action="undo-stroke" ${_draftStrokes.length === 0 ? 'disabled' : ''}>Annulla tratto</button>
            <button type="button" class="symcal-btn" data-action="clear-pad" ${_draftStrokes.length === 0 ? 'disabled' : ''}>Pulisci</button>
          </div>
          <button type="button" class="symcal-btn symcal-btn--primary" data-action="save-sample" ${_draftStrokes.length === 0 ? 'disabled' : ''}>Salva campione</button>
        </div>

        <div class="symcal-feedback" role="status" aria-live="polite">${_escapeHtml(_feedbackText)}</div>
      </div>
    </div>
  `;
}

function _renderManageBody(profile) {
  const entries = USER_CALIBRATABLE_SYMBOLS
    .map((meta) => ({ meta, entry: _getSymbolEntry(profile, meta.id) }))
    .filter((item) => item.entry && item.entry.samples.length > 0);

  if (entries.length === 0) {
    return `
      <div class="symcal-empty">
        Nessun simbolo calibrato al momento.<br>
        In <strong>Calibra</strong> puoi salvare fino a ${MAX_DIGIT_SAMPLES} esempi per cifra e ${MAX_SAMPLES_PER_SYMBOL} per lettera greca o simbolo matematico.
      </div>
    `;
  }

  return `
    <div class="symcal-manage-top">
      <span class="symcal-step-info">${entries.length} simbol${entries.length === 1 ? 'o salvato' : 'i salvati'} solo su questo dispositivo</span>
      <button
        type="button"
        class="symcal-btn symcal-btn--danger"
        data-action="reset-all"
      >${_confirmResetArmed ? 'Conferma ripristino completo' : 'Ripristina tutto'}</button>
    </div>

    <div class="symcal-manage-list">
      ${entries.map(({ meta, entry }) => `
        <div class="symcal-manage-card" data-symbol-card="${meta.id}">
          <div class="symcal-manage-meta">
            <span class="symcal-big-glyph" aria-hidden="true">${meta.symbol}</span>
            <div>
              <div class="symcal-active-name">${_escapeHtml(meta.label)}</div>
              <div class="symcal-active-hint">${entry.samples.length}/${maxSamplesForSymbol(meta.id)} campioni · ${meta.category === 'greek' ? 'Greca' : (meta.category === 'number' ? 'Numero' : 'Matematica')}</div>
            </div>
          </div>

          <div class="symcal-samples-row">
            ${entry.samples.map((sample, sIdx) => `
              <div class="symcal-sample-thumb" title="Campione ${sIdx + 1} (${sample.strokeCount} tratt${sample.strokeCount === 1 ? 'o' : 'i'})">
                ${_buildSampleSvg(sample)}
                <button
                  type="button"
                  class="symcal-sample-del"
                  data-action="delete-sample"
                  data-symbol-id="${meta.id}"
                  data-sample-index="${sIdx}"
                  aria-label="Elimina campione ${sIdx + 1} di ${_escapeHtml(meta.label)}"
                >×</button>
              </div>
            `).join('')}
          </div>

          <div class="symcal-manage-actions">
            <div class="symcal-seg" role="group" aria-label="Modalità salvata per ${_escapeHtml(meta.label)}">
              <button type="button" class="symcal-seg-btn" data-action="manage-mode" data-symbol-id="${meta.id}" data-mode="add" aria-pressed="${entry.mode !== 'replace'}">Aggiungi</button>
              <button type="button" class="symcal-seg-btn" data-action="manage-mode" data-symbol-id="${meta.id}" data-mode="replace" aria-pressed="${entry.mode === 'replace'}">Sostituisci</button>
            </div>
            <button
              type="button"
              class="symcal-btn symcal-btn--danger"
              data-action="delete-symbol"
              data-symbol-id="${meta.id}"
              aria-label="Rimuovi tutti i campioni di ${_escapeHtml(meta.label)}"
            >Rimuovi</button>
          </div>
        </div>
      `).join('')}
    </div>
  `;
}

function _renderModal() {
  if (!_root) return;
  const profile = getActiveUserSymbolProfile();
  const savedCount = countCalibratedSymbols(profile);
  const renderPrefs = getUserSymbolRenderPrefs(profile);
  const isTextOutput = renderPrefs.outputMode === 'text';

  _root.innerHTML = `
    <div class="symcal-dialog" role="dialog" aria-modal="true" aria-labelledby="symcalTitle">
      <div class="symcal-header">
        <div>
          <h2 id="symcalTitle" class="symcal-title">Calibra scrittura</h2>
          <p class="symcal-subtitle">Personalizza il riconoscimento delle 17 lettere greche, dei 12 simboli matematici (inclusa ⇒) e dei numeri (0–9).</p>
        </div>
        <button type="button" class="symcal-close" data-action="close" aria-label="Chiudi finestra calibrazione">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
        </button>
      </div>

      <div class="symcal-tabs-bar">
        <div class="symcal-tabs" role="tablist" aria-label="Sezioni calibrazione">
          <button type="button" role="tab" class="symcal-tab" data-action="tab" data-tab="calibrate" aria-selected="${_activeTab === 'calibrate'}">Calibra</button>
          <button type="button" role="tab" class="symcal-tab" data-action="tab" data-tab="manage" aria-selected="${_activeTab === 'manage'}">Gestisci salvati (${savedCount})</button>
        </div>
        <div class="symcal-privacy">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
          <span>I campioni restano su questo dispositivo. Formato e font si possono sincronizzare.</span>
        </div>
      </div>

      <div class="symcal-output-bar">
        <div class="symcal-output-group">
          <span class="symcal-output-label">Resa sul foglio</span>
          <div class="symcal-seg" role="group" aria-label="Resa dei simboli riconosciuti">
            <button type="button" class="symcal-seg-btn" data-action="set-output-mode" data-output-mode="text" aria-pressed="${isTextOutput}">Testo tipografico</button>
            <button type="button" class="symcal-seg-btn" data-action="set-output-mode" data-output-mode="vector" aria-pressed="${!isTextOutput}">Tratto vettoriale</button>
          </div>
        </div>
        <div class="symcal-output-group${isTextOutput ? '' : ' is-disabled'}">
          <span class="symcal-output-label">Font simboli</span>
          <div class="symcal-seg" role="group" aria-label="Font predefinito per i simboli">
            ${FONT_OPTIONS.map((f) => `
              <button
                type="button"
                class="symcal-seg-btn"
                data-action="set-font-family"
                data-font-family="${f.id}"
                aria-pressed="${renderPrefs.fontFamily === f.id}"
                ${isTextOutput ? '' : 'disabled'}
              >${f.label}</button>
            `).join('')}
          </div>
        </div>
      </div>

      <div class="symcal-body">
        ${_activeTab === 'calibrate' ? _renderCalibrateBody(profile) : _renderManageBody(profile)}
        <p class="symcal-active-hint">Rete per cifre addestrata su UCI PenDigits · Alpaydin e Alimoglu (1996) · DOI 10.24432/C5MG6K · CC BY 4.0</p>
      </div>
    </div>
  `;

  if (_activeTab === 'calibrate') {
    _attachPadEvents();
  }
}

function _handleClick(e) {
  if (e.target === _root) {
    closeSymbolCalibrationModal();
    return;
  }
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;

  if (action === 'close') {
    closeSymbolCalibrationModal();
    return;
  }
  if (action === 'tab') {
    _activeTab = btn.dataset.tab === 'manage' ? 'manage' : 'calibrate';
    _confirmResetArmed = false;
    _drawingStroke = null;
    _renderModal();
    return;
  }
  if (action === 'set-output-mode') {
    const outputMode = btn.dataset.outputMode === 'vector' ? 'vector' : 'text';
    _persistProfile(setUserSymbolRenderPrefs(getActiveUserSymbolProfile(), { outputMode }));
    _renderModal();
    return;
  }
  if (action === 'set-font-family') {
    const fontFamily = btn.dataset.fontFamily;
    _persistProfile(setUserSymbolRenderPrefs(getActiveUserSymbolProfile(), { fontFamily }));
    _renderModal();
    return;
  }
  if (action === 'select-symbol') {
    _selectedId = btn.dataset.symbolId;
    _draftStrokes = [];
    _drawingStroke = null;
    _renderModal();
    return;
  }
  if (action === 'set-mode') {
    const mode = btn.dataset.mode === 'replace' ? 'replace' : 'add';
    _draftModeBySymbol.set(_selectedId, mode);
    const profile = getActiveUserSymbolProfile();
    if (_getSymbolEntry(profile, _selectedId)) {
      _persistProfile(setUserSymbolMode(profile, _selectedId, mode));
    }
    _renderModal();
    return;
  }
  if (action === 'undo-stroke') {
    if (_draftStrokes.length > 0) {
      _draftStrokes.pop();
      _drawPadCanvas();
    }
    return;
  }
  if (action === 'clear-pad') {
    _draftStrokes = [];
    _drawingStroke = null;
    _drawPadCanvas();
    return;
  }
  if (action === 'save-sample') {
    if (_draftStrokes.length === 0) return;
    const profile = getActiveUserSymbolProfile();
    const mode = _getEffectiveMode(profile, _selectedId);
    const similar = isSimilarDigitSample(profile, _selectedId, _draftStrokes);
    const updated = upsertUserSymbolSample(profile, _selectedId, _draftStrokes, mode);
    _persistProfile(updated);
    const savedMeta = getCalibratableSymbolMeta(_selectedId);
    const newCount = updated.symbols[_selectedId]?.samples?.length || 0;
    _draftStrokes = [];
    _drawingStroke = null;
    _renderModal();
    _showFeedback(`Salvato «${savedMeta?.symbol || ''}» (${newCount}/${maxSamplesForSymbol(_selectedId)})${similar ? ' · Esempio molto simile. Prova una variante.' : ''}`);
    return;
  }
  if (action === 'manage-mode') {
    const symId = btn.dataset.symbolId;
    const mode = btn.dataset.mode === 'replace' ? 'replace' : 'add';
    _persistProfile(setUserSymbolMode(getActiveUserSymbolProfile(), symId, mode));
    _renderModal();
    return;
  }
  if (action === 'delete-sample') {
    const symId = btn.dataset.symbolId;
    const sIdx = Number(btn.dataset.sampleIndex);
    _persistProfile(removeUserSymbolSample(getActiveUserSymbolProfile(), symId, sIdx));
    _renderModal();
    return;
  }
  if (action === 'delete-symbol') {
    const symId = btn.dataset.symbolId;
    _persistProfile(removeUserSymbol(getActiveUserSymbolProfile(), symId));
    _renderModal();
    return;
  }
  if (action === 'reset-all') {
    if (!_confirmResetArmed) {
      _confirmResetArmed = true;
      _renderModal();
      return;
    }
    _confirmResetArmed = false;
    setActiveUserSymbolProfile(clearUserSymbolProfile({
      preserveRenderPrefs: true,
      currentProfile: getActiveUserSymbolProfile()
    }));
    updateCalibrateSymbolsBadge();
    _renderModal();
  }
}

function _handleKeyDown(e) {
  if (e.key === 'Escape') {
    closeSymbolCalibrationModal();
  }
}

export function openSymbolCalibrationModal() {
  if (!_root) {
    _root = document.createElement('div');
    _root.className = 'symcal-backdrop';
    _root.id = 'symbolCalibrationBackdrop';
    _root.addEventListener('click', _handleClick);
    document.body.appendChild(_root);
  }
  _confirmResetArmed = false;
  _feedbackText = '';
  _draftStrokes = [];
  _drawingStroke = null;
  document.addEventListener('keydown', _handleKeyDown);
  _renderModal();
}

export function closeSymbolCalibrationModal() {
  document.removeEventListener('keydown', _handleKeyDown);
  if (_feedbackTimer) {
    clearTimeout(_feedbackTimer);
    _feedbackTimer = null;
  }
  if (_root) {
    _root.remove();
    _root = null;
  }
  _canvasEl = null;
  _drawingStroke = null;
  _activePointerId = null;
  _draftStrokes = [];
}

export function resetSymbolCalibrationSession() {
  closeSymbolCalibrationModal();
  _draftModeBySymbol.clear();
  _selectedId = USER_CALIBRATABLE_SYMBOLS[0].id;
  _activeTab = 'calibrate';
  _feedbackText = '';
  setActiveUserSymbolProfile(null);
  updateCalibrateSymbolsBadge();
}
