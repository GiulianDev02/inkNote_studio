import { flushHistory, pushHistory, syncHistoryToPage } from '../../history/history.js';
/**
 * @module notebook/tools/cad/cad-calibration
 *
 * Flusso interattivo "Calibra scala da segmento":
 *   1. Se è già selezionato 1 tratto col lazo, usa subito quel segmento.
 *   2. Altrimenti entra in modalità cattura:
 *      - trascina tra due punti per disegnare un segmento di riferimento live, oppure
 *      - tocca/clicca una linea già presente sul foglio.
 *   3. Apre una modale compatta per inserire la misura reale (es. "4,50 m"),
 *      mostra il rapporto 1:N risultante (con eventuale suggerimento di scala standard)
 *      e aggiorna scala della pagina e unità del quaderno senza deformare tratti o PDF.
 */

import './cad-calibration.css';
import { state } from '../../../shared/core/state.js';
import { BASE_CSS_PX_PER_MM } from '../../../shared/core/platform.js';
import { emit } from '../../../shared/core/events.js';
import { showToast } from '../../../shared/ui-components/toast.js';
import { roundRect } from '../../render/canvas-helpers.js';
import {
  clearOverlay,
  markOverlayDirty,
  beginViewportLivePageTransform,
  endViewportLivePageTransform
} from '../../render/canvas-overlay.js';
import { updateToolbarSettings } from '../../toolbar/toolbar-settings.js';
import { scheduleSave } from '../../../shared/persistence/autosave.js';
import {
  pageCadScale,
  calibrateDenominatorFromSegmentPx,
  extractLineLengthFromStroke,
  findNearestStandardScale,
  findNearestStrokeSegment,
  formatCadLength,
  formatCadScaleRatio,
  formatItalianNumber,
  isStandardCadScale,
  normalizeCadScaleDenominator,
  normalizeCadUnit,
  parseCadNumberInput,
  pxToCadUnits
} from './cad-scale.js';

const TAP_MAX_MOVE_PX = 8;
const MIN_CALIBRATION_PX = 8;

let _active = false;
let _pointerId = null;
let _activePage = null;
let _startPt = null;
let _endPt = null;
let _bannerEl = null;
let _modalEl = null;
let _currentSegmentPx = 0;
let _currentSegmentSource = 'drawn';
let _escapeBound = false;

export function isCadCalibrationActive() {
  return _active;
}

function _onKeyDown(e) {
  if (e.key === 'Escape') {
    if (_modalEl && !_modalEl.classList.contains('hidden')) {
      e.preventDefault();
      e.stopPropagation();
      _closeModal();
      return;
    }
    if (_active) {
      e.preventDefault();
      e.stopPropagation();
      cancelCadCalibration();
    }
  }
}

function _ensureKeyListener() {
  if (_escapeBound || typeof document === 'undefined') return;
  document.addEventListener('keydown', _onKeyDown, true);
  _escapeBound = true;
}

function _ensureBanner() {
  if (_bannerEl || typeof document === 'undefined') return _bannerEl;
  const el = document.createElement('div');
  el.id = 'cadCalibrationBanner';
  el.className = 'cad-cal-banner hidden';
  el.setAttribute('role', 'status');
  el.innerHTML = `
    <span class="cad-cal-banner-dot" aria-hidden="true"></span>
    <span class="cad-cal-banner-text">Traccia un segmento noto o tocca una linea esistente</span>
    <button type="button" class="cad-cal-banner-cancel" id="cadCalBannerCancelBtn">Annulla</button>
  `;
  document.body.appendChild(el);
  el.querySelector('#cadCalBannerCancelBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    cancelCadCalibration();
  });
  _bannerEl = el;
  return _bannerEl;
}

function _ensureModal() {
  if (_modalEl || typeof document === 'undefined') return _modalEl;
  const backdrop = document.createElement('div');
  backdrop.id = 'cadCalibrationModal';
  backdrop.className = 'cad-cal-backdrop hidden';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'cadCalDialogTitle');
  backdrop.innerHTML = `
    <form class="cad-cal-dialog" id="cadCalForm" novalidate>
      <div class="cad-cal-header">
        <h3 id="cadCalDialogTitle" class="cad-cal-title">Calibra scala</h3>
        <button type="button" class="popover-close-btn" id="cadCalCloseBtn" aria-label="Chiudi calibrazione">×</button>
      </div>
      <p class="cad-cal-subtitle">Ricalcola tutte le misure della pagina senza spostare il disegno o il PDF.</p>
      <div class="cad-cal-measured">
        <span id="cadCalSourceLabel">Segmento misurato</span>
        <strong id="cadCalMeasuredValue">—</strong>
      </div>
      <label class="cad-cal-field-label" for="cadCalLengthInput">Quanto misura nella realtà?</label>
      <div class="cad-cal-input-row">
        <input id="cadCalLengthInput" class="cad-cal-input" type="text" inputmode="decimal" autocomplete="off" placeholder="es. 4,50" />
        <select id="cadCalUnitSelect" class="cad-cal-unit-select" aria-label="Unità di misura">
          <option value="m">m</option>
          <option value="cm">cm</option>
          <option value="mm">mm</option>
        </select>
      </div>
      <div id="cadCalPreview" class="cad-cal-preview">
        <span>Scala calcolata</span>
        <strong id="cadCalComputedScale">—</strong>
      </div>
      <button type="button" id="cadCalSnapStandardBtn" class="cad-cal-snap-btn hidden"></button>
      <div class="cad-cal-actions">
        <button type="button" id="cadCalCancelBtn" class="cad-cal-btn cad-cal-btn--ghost">Annulla</button>
        <button type="submit" id="cadCalApplyBtn" class="cad-cal-btn cad-cal-btn--primary" disabled>Applica scala</button>
      </div>
    </form>
  `;
  document.body.appendChild(backdrop);

  const closeHandler = (e) => {
    e?.stopPropagation();
    _closeModal();
  };
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeHandler(e);
  });
  backdrop.querySelector('#cadCalCloseBtn')?.addEventListener('click', closeHandler);
  backdrop.querySelector('#cadCalCancelBtn')?.addEventListener('click', closeHandler);

  const input = backdrop.querySelector('#cadCalLengthInput');
  const unitSel = backdrop.querySelector('#cadCalUnitSelect');
  const snapBtn = backdrop.querySelector('#cadCalSnapStandardBtn');
  const form = backdrop.querySelector('#cadCalForm');

  input?.addEventListener('input', () => _updateModalPreview());
  unitSel?.addEventListener('change', () => _updateModalPreview());
  snapBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const targetScale = Number(snapBtn.dataset.scale);
    const unit = normalizeCadUnit(unitSel?.value);
    if (!Number.isFinite(targetScale) || targetScale <= 0) return;
    _applyCalibratedScale(targetScale, unit);
  });
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = parseCadNumberInput(input?.value || '');
    const unit = normalizeCadUnit(unitSel?.value);
    const denom = calibrateDenominatorFromSegmentPx(_currentSegmentPx, val, unit);
    if (denom === null) return;
    _applyCalibratedScale(denom, unit);
  });

  _modalEl = backdrop;
  return _modalEl;
}

function _applyCalibratedScale(denominator, unit) {
  const safeDenom = normalizeCadScaleDenominator(denominator);
  const safeUnit = normalizeCadUnit(unit);
  const page = _activePage || state.pages[state.activePageIndex];
  if (!page || !state.pages.includes(page)) return _closeModal();
  flushHistory();
  if (state.pages[state.activePageIndex] !== page) {
    state.activePageIndex = state.pages.indexOf(page);
    syncHistoryToPage();
    emit('editor:page-count-changed');
  }
  updateToolbarSettings({
    cadEnabled: true,
    cadUnit: safeUnit,
    cadPageScales: { ...state.cadPageScales, [page.pageId]: safeDenom }
  });
  pushHistory({ immediate: true });
  scheduleSave({ pageId: page.pageId });
  _closeModal();
  showToast(`Scala impostata: ${formatCadScaleRatio(safeDenom)} (${safeUnit})`, 'success');
}

function _updateModalPreview() {
  if (!_modalEl) return;
  const input = _modalEl.querySelector('#cadCalLengthInput');
  const unitSel = _modalEl.querySelector('#cadCalUnitSelect');
  const preview = _modalEl.querySelector('#cadCalPreview');
  const computedEl = _modalEl.querySelector('#cadCalComputedScale');
  const snapBtn = _modalEl.querySelector('#cadCalSnapStandardBtn');
  const applyBtn = _modalEl.querySelector('#cadCalApplyBtn');

  const rawText = (input?.value || '').trim();
  const unit = normalizeCadUnit(unitSel?.value);
  const realVal = parseCadNumberInput(rawText);

  if (!rawText) {
    preview?.classList.remove('is-invalid');
    if (computedEl) computedEl.textContent = '—';
    if (applyBtn) applyBtn.disabled = true;
    snapBtn?.classList.add('hidden');
    return;
  }

  const denom = calibrateDenominatorFromSegmentPx(_currentSegmentPx, realVal, unit);
  if (denom === null) {
    preview?.classList.add('is-invalid');
    if (computedEl) computedEl.textContent = 'Valore non valido';
    if (applyBtn) applyBtn.disabled = true;
    snapBtn?.classList.add('hidden');
    return;
  }

  preview?.classList.remove('is-invalid');
  if (computedEl) computedEl.textContent = formatCadScaleRatio(denom);
  if (applyBtn) applyBtn.disabled = false;

  if (snapBtn && !isStandardCadScale(denom)) {
    const nearest = findNearestStandardScale(denom);
    const snapLabel = formatCadScaleRatio(nearest.scale);
    if (nearest.relativeError <= 0.18 && snapLabel !== formatCadScaleRatio(denom)) {
      snapBtn.dataset.scale = String(nearest.scale);
      snapBtn.textContent = `Arrotonda a scala standard ${snapLabel}`;
      snapBtn.classList.remove('hidden');
    } else {
      snapBtn.classList.add('hidden');
    }
  } else {
    snapBtn?.classList.add('hidden');
  }
}

function _openCalibrationModal(lengthPx, source = 'drawn') {
  _ensureKeyListener();
  const modal = _ensureModal();
  if (!modal) return;
  _currentSegmentPx = lengthPx;
  _currentSegmentSource = source;

  const unit = normalizeCadUnit(state.cadUnit);
  const paperMm = lengthPx / BASE_CSS_PX_PER_MM;

  const srcLabel = modal.querySelector('#cadCalSourceLabel');
  const measuredEl = modal.querySelector('#cadCalMeasuredValue');
  const input = modal.querySelector('#cadCalLengthInput');
  const unitSel = modal.querySelector('#cadCalUnitSelect');

  if (srcLabel) {
    srcLabel.textContent = source === 'selected'
      ? 'Linea selezionata'
      : (source === 'picked' ? 'Linea esistente' : 'Segmento tracciato');
  }
  if (measuredEl) {
    measuredEl.textContent = `${formatItalianNumber(paperMm, 1, false)} mm · ${Math.round(lengthPx)} px`;
  }
  if (unitSel) unitSel.value = unit;
  if (input) {
    const suggested = pxToCadUnits(lengthPx, pageCadScale(state, _activePage || undefined), unit);
    const decimals = unit === 'm' ? 2 : (unit === 'cm' ? 1 : 0);
    input.value = formatItalianNumber(suggested, decimals, false);
  }

  modal.classList.remove('hidden');
  _updateModalPreview();

  setTimeout(() => {
    input?.focus();
    input?.select();
  }, 10);
}

function _closeModal() {
  if (_modalEl) {
    _modalEl.classList.add('hidden');
  }
  _clearSegmentOverlay();
}

function _clearSegmentOverlay() {
  if (_activePage) {
    clearOverlay(_activePage);
  }
  _startPt = null;
  _endPt = null;
  _pointerId = null;
  _activePage = null;
}

function _renderCalibrationOverlay(pageData, startPt, endPt) {
  if (!pageData || !startPt || !endPt) return;
  clearOverlay(pageData);
  const tx = beginViewportLivePageTransform(pageData);
  if (!tx || !tx.ctx) return;
  const ctx = tx.ctx;
  const scale = tx.sx || 1;
  const invScale = 1 / Math.max(0.25, scale);
  const dx = endPt.x - startPt.x;
  const dy = endPt.y - startPt.y;
  const len = Math.hypot(dx, dy);

  ctx.save();
  // Alone chiaro per leggibilità su temi chiari e scuri
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.lineWidth = Math.max(2.5, 4.5 * invScale);
  ctx.setLineDash([7 * invScale, 5 * invScale]);
  ctx.beginPath();
  ctx.moveTo(startPt.x, startPt.y);
  ctx.lineTo(endPt.x, endPt.y);
  ctx.stroke();

  ctx.strokeStyle = '#0284c7';
  ctx.lineWidth = Math.max(1.5, 2.2 * invScale);
  ctx.stroke();
  ctx.setLineDash([]);

  // Tacche sugli estremi
  const r = Math.max(3.5, 5.5 * invScale);
  for (const pt of [startPt, endPt]) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fillStyle = '#0284c7';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.2, 2 * invScale);
    ctx.stroke();
  }

  // Badge distanza live
  if (len >= 4) {
    const unit = normalizeCadUnit(state.cadUnit);
    const paperMm = len / BASE_CSS_PX_PER_MM;
    const realText = formatCadLength(pxToCadUnits(len, pageCadScale(state, _activePage || undefined), unit), unit);
    const label = state.cadEnabled
      ? `${realText} (${formatItalianNumber(paperMm, 1, false)} mm)`
      : `${formatItalianNumber(paperMm, 1, false)} mm · ${Math.round(len)} px`;
    const fontSize = Math.max(10, Math.min(13, 12 * invScale));
    ctx.font = `600 ${fontSize}px Inter, system-ui, sans-serif`;
    const textW = ctx.measureText(label).width;
    const padX = 8 * invScale;
    const badgeW = textW + padX * 2;
    const badgeH = 22 * invScale;
    const midX = (startPt.x + endPt.x) / 2;
    const midY = (startPt.y + endPt.y) / 2;
    const bx = midX - badgeW / 2;
    const by = midY - badgeH - 12 * invScale;

    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
    ctx.lineWidth = Math.max(1, 1.2 * invScale);
    roundRect(ctx, bx, by, badgeW, badgeH, 6 * invScale);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, midX, by + badgeH / 2 + 0.5 * invScale);
  }

  ctx.restore();
  endViewportLivePageTransform(tx);
  markOverlayDirty(pageData);
}

/**
 * Avvia la calibrazione scala:
 * - se è già selezionato 1 solo tratto dal lazo con lunghezza valida, apre subito la modale.
 * - altrimenti attiva la cattura interattiva su pagina (trascina o tocca una linea).
 */
export function startCadCalibration() {
  _ensureKeyListener();
  emit('editor:dock-drawing-hidden', { hidden: false });

  // Controllo rapido: 1 tratto già selezionato col lazo
  if (Array.isArray(state.selectedStrokes) && state.selectedStrokes.length === 1) {
    const info = extractLineLengthFromStroke(state.selectedStrokes[0], MIN_CALIBRATION_PX);
    if (info) {
      _openCalibrationModal(info.lengthPx, 'selected');
      return 'modal';
    }
  }

  _active = true;
  document.body?.classList.add('cad-calibrating');
  const banner = _ensureBanner();
  banner?.classList.remove('hidden');
  return 'capture';
}

export function cancelCadCalibration() {
  if (!_active && !_startPt) return;
  _active = false;
  document.body?.classList.remove('cad-calibrating');
  _bannerEl?.classList.add('hidden');
  _clearSegmentOverlay();
}

export function handleCadCalibrationPointerDown(e, pageData, point) {
  if (!_active || !pageData || !point) return false;
  if (e.pointerType === 'mouse' && e.button !== 0) return false;
  _pointerId = e.pointerId;
  _activePage = pageData;
  _startPt = { x: point.x, y: point.y };
  _endPt = { x: point.x, y: point.y };
  try { pageData.wrapper.setPointerCapture(e.pointerId); } catch {}
  return true;
}

export function handleCadCalibrationPointerMove(e, pageData, point) {
  if (!_active || e.pointerId !== _pointerId || !_startPt || !pageData || !point) return false;
  _endPt = { x: point.x, y: point.y };
  _renderCalibrationOverlay(pageData, _startPt, _endPt);
  return true;
}

export function handleCadCalibrationPointerUp(e, pageData, point) {
  if (!_active || e.pointerId !== _pointerId) return false;
  try { pageData?.wrapper?.releasePointerCapture(e.pointerId); } catch {}

  const startPt = _startPt;
  const endPt = point ? { x: point.x, y: point.y } : _endPt;
  const targetPage = pageData || _activePage;

  if (!startPt || !endPt || !targetPage) {
    cancelCadCalibration();
    return true;
  }

  const dragLen = Math.hypot(endPt.x - startPt.x, endPt.y - startPt.y);

  // Tap breve: cerca una linea esistente vicina al tocco
  if (dragLen < TAP_MAX_MOVE_PX) {
    const picked = findNearestStrokeSegment(targetPage.strokes, startPt, 20);
    if (!picked) {
      _clearSegmentOverlay();
      showToast('Nessuna linea trovata qui. Trascina un segmento oppure tocca una linea.', 'info');
      return true;
    }
    _active = false;
    document.body?.classList.remove('cad-calibrating');
    _bannerEl?.classList.add('hidden');
    _activePage = targetPage;
    _renderCalibrationOverlay(targetPage, picked.startPt, picked.endPt);
    _openCalibrationModal(picked.lengthPx, 'picked');
    return true;
  }

  if (dragLen < MIN_CALIBRATION_PX) {
    _clearSegmentOverlay();
    showToast('Segmento troppo corto. Traccia una linea un po\' più lunga.', 'info');
    return true;
  }

  _active = false;
  document.body?.classList.remove('cad-calibrating');
  _bannerEl?.classList.add('hidden');
  _activePage = targetPage;
  _renderCalibrationOverlay(targetPage, startPt, endPt);
  _openCalibrationModal(dragLen, 'drawn');
  return true;
}

export function handleCadCalibrationPointerCancel(e, pageData) {
  if (!_active || (e && _pointerId !== null && e.pointerId !== _pointerId)) return false;
  try { pageData?.wrapper?.releasePointerCapture(e.pointerId); } catch {}
  _clearSegmentOverlay();
  return true;
}
