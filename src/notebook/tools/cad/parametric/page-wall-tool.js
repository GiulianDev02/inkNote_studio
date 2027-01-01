import { state, viewport } from '../../../../shared/core/state.js';
import { emit } from '../../../../shared/core/events.js';
import { openModalOverlay, isAnyModalOpen } from '../../../../shared/ui-components/modal.js';
import { showToast } from '../../../../shared/ui-components/toast.js';
import { scheduleSave } from '../../../../shared/persistence/autosave.js';
import { readCadPageFields } from '../../../../shared/persistence/cad-page-format.js';
import { flushHistory, pushHistory, syncHistoryToPage } from '../../../history/history.js';
import { cadPageView } from '../cad-coordinates.js';
import { formatCadLength, normalizeCadUnit, pageCadScale, parseCadNumberInput, UNIT_TO_MM } from '../cad-scale.js';
import { beginVertexMove, prepareCadCommand } from './commands.js';
import { createInkCadDocument } from './inkcad.js';
import { renderPageWalls, wallHit } from './page-wall-layer.js';
import { createPageSurvey } from './page-survey.js';
import { createPageRefinement, moveMarker } from './page-refine.js';
import { refinementScale } from './refine-manual.js';
import { setFreeSketchInput } from '../../../toolbar/toolbar-settings.js';
import { setMouseSketch } from '../../../../shared/core/app-settings.js';
import { viewportCompositor } from '../../../editor/viewport-compositor.js';
import { invalidateSpatialIndex } from '../../../ink-engine/spatial-index.js';
import { syncPageTileMetaStrokesRef } from '../../../render/tiles/tile-cache.js';

const client = e => ({ x: e.clientX, y: e.clientY });
const activePage = () => state.pages[state.activePageIndex];

function editWall(page, { line, arc }, publish) {
  const base = page.inkCad;
  const unit = normalizeCadUnit(state.cadUnit);
  const id = arc?.id ?? line.seg.id;
  const form = document.createElement('dialog');
  form.className = 'inkcad-prompt';
  form.innerHTML = `
    <form>
      ${arc ? '<strong>Parete curva</strong><p data-radius></p>' : `
        <label for="wallLength">Lunghezza parete (${unit})</label>
        <input id="wallLength" type="text" inputmode="decimal" autocomplete="off" required>`}
      <p role="status"></p>
      <div>
        <button type="button" data-remove>Elimina parete</button>
        <button type="button" data-cancel>Annulla</button>
        ${arc ? '' : '<button type="submit">Applica</button>'}
      </div>
    </form>`;
  const input = form.querySelector('input');
  if (arc) form.querySelector('[data-radius]').textContent = 'Raggio stimato: ' + formatCadLength(arc.r / UNIT_TO_MM[unit], unit);
  else input.value = String(Number((line.mm / UNIT_TO_MM[unit]).toFixed(6))).replace('.', ',');
  renderPageWalls(page, base, null, id);
  const modal = openModalOverlay(form, {
    id: 'inkCadLength', ariaLabel: arc ? 'Parete curva' : 'Quota parete', initialFocus: input || form.querySelector('[data-cancel]'),
    onOpen: () => form.showModal(),
    onClose: () => { form.close(); renderPageWalls(page); }
  });
  input?.select();
  const status = form.querySelector('p');
  const apply = op => {
    if (page !== activePage() || page.inkCad !== base) return modal.close();
    const tx = prepareCadCommand(base, op);
    if (tx.result.unchanged || publish(page, base, tx)) modal.close();
    else status.textContent = 'Modifica non compatibile con le altre quote.';
  };
  form.querySelector('[data-cancel]').onclick = () => modal.close();
  form.querySelector('[data-remove]').onclick = () => apply({ type: arc ? 'removeArc' : 'removeLine', id });
  form.onsubmit = e => {
    e.preventDefault();
    if (!input) return;
    const value = parseCadNumberInput(input.value) * UNIT_TO_MM[unit];
    if (!Number.isFinite(value) || value <= 0) {
      status.textContent = 'Inserisci una lunghezza positiva.';
      input.focus();
      return;
    }
    apply({ type: 'length', seg: id, anchor: line.seg.p1, value });
  };
  return modal;
}

export function startWallTool(authorized, stop) {
  const container = document.getElementById('canvasContainer');
  const controls = document.createElement('div');
  controls.className = 'inkcad-controls';
  controls.setAttribute('role', 'toolbar');
  controls.setAttribute('aria-label', 'Rilievo parametrico');
  controls.innerHTML = `
    <button type="button" data-mode="sketch">Schizzo</button>
    <button type="button" data-mode="survey">Ricostruisci</button>
    <button type="button" data-mode="refine">Rifinisci</button>
    <button type="button" data-mode="draw">Linea</button>
    <button type="button" data-mode="move">Sposta</button>
    <span role="status"></span>
    <button type="button" data-done>Fine</button>`;
  document.getElementById('viewport').before(controls);
  const listeners = new AbortController();
  const capture = { signal: listeners.signal, capture: true };
  let mode, gesture = null, modal = null;
  const survey = createPageSurvey(controls, publish, setMode);
  const hint = controls.querySelector('span');
  const refine = createPageRefinement(hint, publish, setMode);

  function cancel() {
    if (!gesture) return;
    const { page, move, id } = gesture;
    gesture = null;
    if (mode === 'survey') survey.finish(true);
    move?.finish(true);
    if (page.wrapper.hasPointerCapture(id)) page.wrapper.releasePointerCapture(id);
    renderPageWalls(page);
  }

  function setMode(next) {
    if (state.isDrawing || !activePage()) return;
    cancel();
    if (mode === 'survey') survey.close();
    refine.close();
    mode = next;
    setFreeSketchInput(mode === 'sketch');
    setMouseSketch(mode === 'sketch');
    container.classList.toggle('inkcad-editing', mode !== 'sketch');
    if (mode === 'survey') {
      flushHistory();
      survey.open(activePage());
    }
    controls.querySelectorAll('[data-mode]').forEach(btn =>
      btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode)));
    if (mode === 'refine') {
      flushHistory();
      refine.open(activePage());
      return;
    }
    hint.textContent = {
      sketch: 'Disegna a mano libera, poi scegli Ricostruisci',
      survey: 'Tocca per escludere · Arancione: incerto',
      draw: 'Traccia una parete · Tocca per quotare',
      move: 'Trascina un vertice · Tocca per quotare'
    }[mode];
  }
  setMode('sketch');
  controls.querySelectorAll('[data-mode]').forEach(btn => { btn.onclick = () => setMode(btn.dataset.mode); });
  controls.querySelector('[data-done]').onclick = stop;

  function publish(page, base, tx, { strokes, join = false } = {}) {
    if (!authorized() || activePage() !== page || (page.inkCad && page.inkCad !== base)) return false;
    const result = tx?.commit(base, join);
    if (!result) return false;
    let doc;
    try {
      doc = result.after.points.length ? readCadPageFields({ inkCad: result.after }).inkCad : null;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return false;
    }
    flushHistory();
    page.inkCad = doc;
    if (strokes) {
      page.strokes = strokes;
      invalidateSpatialIndex(page);
      syncPageTileMetaStrokesRef(page, strokes);
      viewportCompositor.invalidateAndRender(page);
    }
    pushHistory({ immediate: true });
    renderPageWalls(page);
    scheduleSave({ pageId: page.pageId });
    return true;
  }

  function down(e) {
    if (mode === 'sketch') return; // Il normale dispatcher di InkNote gestisce la penna.
    const wrapper = e.target.closest('.page-wrapper');
    if (!wrapper || e.target.closest('.cad-scale-marker')) return;
    e.stopPropagation();
    if (gesture && gesture.id !== e.pointerId) {
      if (gesture.touch) cancel();
      return;
    }
    if (e.button !== 0 || state.isDrawing || viewport.isPinching || viewport.isPanning ||
        viewport.activePointers.size > 1 || isAnyModalOpen()) return;
    const touch = e.pointerType === 'touch';
    if (touch && (!state.fingerWriting || !viewport.activePointers.has(e.pointerId))) return;
    if (!authorized()) return stop();
    const page = state.pages[Number(wrapper.dataset.index)];
    if (!page || page.wrapper !== wrapper) return;
    e.preventDefault();
    if (page !== activePage()) {
      state.activePageIndex = page.index;
      syncHistoryToPage();
      emit('editor:page-count-changed');
    }
    const view = cadPageView(state, page, wrapper.getBoundingClientRect());
    if (!view) return;
    const origin = client(e), radius = touch ? 18 : 12;
    const pending = { id: e.pointerId, page, previous: page.inkCad, view, origin, radius, touch,
      zoom: viewport.scale, panX: viewport.x, panY: viewport.y };
    if (mode === 'survey') {
      if (!survey.begin(page, view.screenToPage(origin))) return;
    } else if (mode !== 'refine') {
      const base = page.inkCad ?? createInkCadDocument();
      const hit = wallHit(base, view, origin, radius, state.cadShowDimensions !== false, refine.preferred);
      const start = hit.vertex || view.screenToModel(origin);
      const move = mode === 'move' && hit.vertex ? beginVertexMove(base, start.id, refinementScale(view, radius)) : null;
      Object.assign(pending, { base, hit, start, move });
    }
    gesture = pending;
    wrapper.setPointerCapture(e.pointerId);
  }

  function track(e) {
    if (mode === 'sketch') return;
    e.stopPropagation();
    const g = gesture;
    if (!g || g.id !== e.pointerId) return;
    const { page, base, origin, view, start, move } = g;
    if (page !== activePage() || page.inkCad !== g.previous || viewport.isPinching ||
        viewport.scale !== g.zoom || viewport.x !== g.panX || viewport.y !== g.panY ||
        pageCadScale(state, page) !== view.denominator ||
        viewport.activePointers.size > 1 || !authorized()) return cancel();
    const pos = client(e);
    const released = e.type === 'pointerup';
    const dragged = Math.hypot(pos.x - origin.x, pos.y - origin.y) >= 5;
    if (dragged) g.moved = true;
    if (released) gesture = null;
    if (mode === 'survey') {
      survey.move(view.screenToPage(pos));
      if (released) survey.finish(false);
      return;
    }
    if (mode === 'refine') {
      if (released && !g.moved) refine.tap(page, view, origin, g.radius);
      return;
    }
    if (!dragged) {
      renderPageWalls(page);
      if (released) {
        move?.finish(true);
        if (!g.moved && (g.hit.line || g.hit.arc)) modal = editWall(page, g.hit, publish);
      }
      return;
    }
    let tx;
    if (move) {
      const target = view.screenToModel(pos), from = view.screenToModel(origin);
      const result = move.move({ x: start.x + target.x - from.x, y: start.y + target.y - from.y });
      if (!released) {
        const doc = result.converged ? move.preview : base;
        const marker = moveMarker(view, doc, start.id, move.snap);
        return renderPageWalls(page, doc, null, null, marker);
      }
      tx = move.finish();
      refine.reset();
      if (tx?.preview && tx.snap) return refine.chooseSnap(page, base, tx, view);
    } else if (mode === 'draw') {
      const end = wallHit(base, view, pos, g.radius).vertex || view.screenToModel(pos);
      if (!released) return renderPageWalls(page, base, { start, end });
      if (start.id && (end.id === start.id || base.segments.some(s =>
        (s.p1 === start.id && s.p2 === end.id) || (s.p1 === end.id && s.p2 === start.id)))) {
        return renderPageWalls(page);
      }
      tx = prepareCadCommand(base, { type: 'line', start, end });
    } else return;
    if (!publish(page, base, tx)) {
      renderPageWalls(page);
      showToast('Posizione non valida o incompatibile con le quote.', 'warning');
    }
  }

  // Il viewport valuta penna, palmo e navigazione prima del foglio. Solo
  // il mouse primario è riservato prima del pan desktop. Il dispatcher
  // dell'inchiostro non riceve mai lo stesso gesto.
  document.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button === 0 && container.contains(e.target)) down(e);
  }, capture);
  container.addEventListener('pointerdown', down, capture);
  container.addEventListener('pointermove', track, capture);
  container.addEventListener('pointerup', track, capture);
  container.addEventListener('pointercancel', e => { if (gesture?.id === e.pointerId) cancel(); }, capture);
  container.addEventListener('lostpointercapture', e => { if (gesture?.id === e.pointerId) cancel(); }, capture);
  window.addEventListener('blur', cancel, capture);
  window.addEventListener('inknote:pages-changed', cancel, capture);
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || isAnyModalOpen()) return;
    e.preventDefault();
    if (gesture) cancel();
    else if (mode === 'survey') survey.escape();
    else if (mode === 'refine' && refine.selected) refine.reset();
    else if (mode === 'refine') setMode('move');
    else stop();
  }, capture);
  return {
    pageChanged() {
      if (refine.page && refine.page !== activePage()) {
        cancel();
        if (mode === 'refine' && activePage()) refine.open(activePage());
        else refine.close();
      }
      if (mode === 'survey' && survey.page !== activePage()) {
        cancel();
        if (activePage()) survey.open(activePage());
        else stop();
      }
    },
    resetPreview() {
      cancel();
      refine.reset();
      if (mode === 'survey') setMode('sketch');
    },
    updateControls: survey.updateControls,
    dispose() {
      listeners.abort();
      cancel();
      setFreeSketchInput(false);
      setMouseSketch(false);
      survey.dispose();
      refine.dispose();
      modal?.close();
      container.classList.remove('inkcad-editing');
      controls.remove();
    }
  };
}
