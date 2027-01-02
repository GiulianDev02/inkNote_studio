import { state, viewport } from '../../../../shared/core/state.js';
import { emit } from '../../../../shared/core/events.js';
import { isAnyModalOpen } from '../../../../shared/ui-components/modal.js';
import { showToast } from '../../../../shared/ui-components/toast.js';
import { scheduleSave } from '../../../../shared/persistence/autosave.js';
import { readCadPageFields } from '../../../../shared/persistence/cad-page-format.js';
import { flushHistory, pushHistory, syncHistoryToPage } from '../../../history/history.js';
import { cadPageView } from '../cad-coordinates.js';
import { pageCadScale } from '../cad-scale.js';
import { editWall } from './page-measure-editor.js';
import { bendTarget } from './page-curves.js';
import { bendWall } from './wall-arc.js';
import { cloneSketch } from './model.js';
import { createPageQuoting } from './page-quoting.js';
import { createPageVerification } from './page-verification.js';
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

export function startWallTool(authorized, stop, profile) {
  const container = document.getElementById('canvasContainer');
  const controls = document.createElement('div');
  controls.className = 'inkcad-controls';
  controls.setAttribute('role', 'toolbar');
  controls.setAttribute('aria-label', 'Rilievo parametrico');
  controls.innerHTML = `
    <button type="button" data-mode="sketch">Schizzo</button>
    <button type="button" data-mode="survey">Ricostruisci</button>
    <button type="button" data-mode="refine">Rifinisci</button>
    <button type="button" data-mode="curves">Curve</button>
    <button type="button" data-mode="constraints">Vincoli</button>
    <button type="button" data-mode="quote">Quota</button>
    <button type="button" data-mode="verify">Verifica</button>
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
  const verification = createPageVerification(publish, setMode);

  const quoting = createPageQuoting(hint, publish, (page, hit) => {
    modal = editWall(page, hit, publish);
  }, profile, authorized, setMode);
  const usesQuoting = () => mode === 'quote' || mode === 'constraints' || mode === 'curves';

  function cancel() {
    if (!gesture) return;
    const { page, move, id } = gesture;
    gesture = null;
    if (mode === 'survey') survey.finish(true);
    if (mode === 'auto') survey.automatic.finish(true);
    if (usesQuoting()) quoting.finish(true);
    move?.finish(true);
    if (page.wrapper.hasPointerCapture(id)) page.wrapper.releasePointerCapture(id);
    if (mode !== 'auto' && !usesQuoting()) renderPageWalls(page);
  }

  function setMode(next) {
    if (state.isDrawing || !activePage()) return;
    cancel();
    if (mode === 'survey' || mode === 'auto') survey.close();
    refine.close();
    quoting.close();
    verification.close();
    mode = next;
    container.classList.toggle('inkcad-constraining', mode === 'constraints' || mode === 'curves');
    container.classList.toggle('inkcad-curves', ['move', 'curves', 'quote'].includes(mode));
    setFreeSketchInput(mode === 'sketch');
    setMouseSketch(mode === 'sketch');
    container.classList.toggle('inkcad-editing', mode !== 'sketch');
    if (mode === 'survey') {
      flushHistory();
      survey.open(activePage());
    }
    controls.querySelectorAll('[data-mode]').forEach(btn =>
      btn.setAttribute('aria-pressed', String(btn.dataset.mode === (mode === 'auto' ? 'refine' : mode))));
    if (usesQuoting()) {
      flushHistory();
      return quoting.open(activePage(), mode);
    }
    if (mode === 'auto') return survey.open(activePage(), true);
    if (mode === 'verify') {
      flushHistory();
      hint.textContent = 'Quota → Diagonale per aggiungere letture · Tocca una sigla nella tabella per localizzarla';
      return verification.open(activePage());
    }
    if (mode === 'refine') {
      flushHistory();
      refine.open(activePage());
      return;
    }
    hint.textContent = {
      sketch: 'Disegna a mano libera, poi scegli Ricostruisci',
      survey: 'Tocca per escludere · Arancione: incerto',
      draw: 'Traccia una parete · Tocca per quotare',
      move: 'Trascina un vertice o il quadratino blu dell’arco · Tocca per quotare'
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
    if (mode === 'verify') return;
    const view = cadPageView(state, page, wrapper.getBoundingClientRect());
    if (!view) return;
    const origin = client(e), radius = touch ? 18 : 12;
    const pending = { id: e.pointerId, page, previous: page.inkCad, view, origin, radius, touch,
      zoom: viewport.scale, panX: viewport.x, panY: viewport.y };
    if (usesQuoting()) {
      if (!quoting.begin(page, view, origin, radius)) return;
    } else if (mode === 'auto') {
      if (survey.page !== page || !page.inkCad) return setMode('refine');
      if (survey.automatic.picking) survey.automatic.down(view.screenToPage(origin));
    } else if (mode === 'survey') {
      if (!survey.begin(page, view.screenToPage(origin))) return;
    } else if (mode !== 'refine') {
      const base = page.inkCad ?? createInkCadDocument();
      const hit = wallHit(base, view, origin, radius, state.cadShowDimensions !== false, refine.preferred);
      const start = hit.vertex || view.screenToModel(origin);
      const vertex = hit.vertex && view.modelToScreen(hit.vertex);
      const reach = vertex ? Math.hypot(vertex.x - origin.x, vertex.y - origin.y) : radius;
      const bend = mode === 'move' && bendTarget(base, hit.arc, view, origin, reach);
      const move = mode === 'move' && !bend && hit.vertex
        ? beginVertexMove(base, start.id, refinementScale(view, radius)) : null;
      Object.assign(pending, { base, hit, start, move, bend });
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
    if (usesQuoting()) {
      if (mode === 'quote') quoting.move(view.screenToPage(pos));
      if (released) quoting.finish(false, g.moved);
      return;
    }
    if (mode === 'auto') {
      if (survey.automatic.picking) {
        survey.automatic.move(view.screenToPage(pos));
        if (released) survey.automatic.finish(false);
      } else if (released && !g.moved) survey.automatic.down(view.screenToPage(pos));
      return;
    }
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
    if (g.bend) {
      const op = g.bend.command(pos);
      if (!op) {
        renderPageWalls(page);
        if (released) showToast(g.bend.locked ? 'Curvatura bloccata: controlla raggio, freccia e tangenze.'
          : 'Per tornare alla retta usa Curve → Retta ↔ arco.', 'info');
        return;
      }
      if (!released) {
        // Durante il gesto basta la costruzione circolare. Verificare l'intero
        // sistema di vincoli una sola volta, al rilascio.
        g.curvePreview ??= cloneSketch(base);
        const ok = bendWall(g.curvePreview, op.id, op.height);
        return renderPageWalls(page, ok ? g.curvePreview : base, null, op.id);
      }
      tx = prepareCadCommand(base, op);
    } else if (move) {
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
    else if (mode === 'verify') setMode('move');
    else if (mode === 'survey' || mode === 'auto') survey.escape();
    else if (usesQuoting() && quoting.pending) quoting.reset();
    else if (usesQuoting()) setMode('move');
    else if (mode === 'refine' && refine.selected) refine.reset();
    else if (mode === 'refine') setMode('move');
    else stop();
  }, capture);
  return {
    pageChanged() {
      if (mode === 'verify' && verification.page !== activePage()) {
        return activePage() ? setMode(mode) : stop();
      }
      if (usesQuoting() && quoting.page !== activePage()) {
        modal?.close();
        return activePage() ? setMode(mode) : stop();
      }
      if (mode === 'auto' && survey.page !== activePage()) return activePage() ? setMode('refine') : stop();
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
      modal?.close();
      if (mode === 'verify') return verification.open(activePage());
      quoting.reset();
      refine.reset();
      if (mode === 'auto') setMode('refine');
      if (mode === 'survey') setMode('sketch');
    },
    updateControls() {
      survey.updateControls();
      if (mode === 'verify') return verification.open(activePage());
      if (usesQuoting()) {
        cancel();
        modal?.close();
        quoting.reset();
      }
      if (mode === 'auto') setMode('refine');
    },
    dispose() {
      listeners.abort();
      cancel();
      setFreeSketchInput(false);
      setMouseSketch(false);
      survey.dispose();
      refine.dispose();
      quoting.dispose();
      verification.dispose();
      modal?.close();
      container.classList.remove('inkcad-editing', 'inkcad-constraining', 'inkcad-curves');
      controls.remove();
    }
  };
}
