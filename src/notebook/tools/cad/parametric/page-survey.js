import { state, viewport } from '../../../../shared/core/state.js';
import { showToast } from '../../../../shared/ui-components/toast.js';
import { cadPageSpace } from '../cad-coordinates.js';
import { createSurvey, surveyMarkup, surveyTuning } from './survey.js';
import { createTuningPanel, tuningMarkup } from './tuning-panel.js';
import { prepareReconstruction, sketchSource } from './page-reconstruction.js';
import { createAutoRefinement, autoMarkup, refineTuning } from './refine-automatic.js';
import { prepareCadCommand } from './commands.js';
import { renderPageWalls } from './page-wall-layer.js';
import './page-survey.css';

export function svgEl(tag, attrs, parent) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  parent?.append(node);
  return node;
}

// Riusa lo stesso selettore, la stessa anteprima e Regola della demo.
// Nessuna copia dell'inchiostro viene disegnata o salvata come pagina autonoma.
export function createPageSurvey(header, publish, setMode) {
  const root = document.createElement('div');
  root.className = 'inkcad-survey';
  root.innerHTML = surveyMarkup + '<section data-role="refine" hidden>' + autoMarkup +
    '</section>' + tuningMarkup(surveyTuning + refineTuning);
  const q = key => root.querySelector('[data-role="' + key + '"]');
  q('all').title = 'Tutti i tratti di penna e matita della pagina';
  q('all').setAttribute('aria-label', 'Tutto il foglio');
  document.getElementById('viewport').after(root);
  const stage = svgEl('svg', { class: 'inkcad-preview', width: '100%', height: '100%', 'aria-hidden': 'true' });
  const tuning = createTuningPanel(root, q, header);
  let page, source, displayed;
  const automatic = createAutoRefinement({
    q, stage, svgEl, render, closeTuning: tuning.close, exit: () => setMode('refine'),
    getSketch: () => source, angleUnit: () => state.cadAngleUnit,
    space: () => cadPageSpace(state, page), hitRadius: () => 17 / viewport.scale,
    hint: text => { header.querySelector('span').textContent = text; },
    commit(draft) {
      if (page?.inkCad === source && publish(page, source,
        prepareCadCommand(source, { type: 'applyPreview', draft }))) return true;
      showToast('Anteprima non più valida. Ripeti la rifinitura.', 'warning');
      setMode('refine');
      return false;
    }
  });
  const survey = createSurvey({
    q, stage, svgEl, notebook: true,
    getAngleUnit: () => state.cadAngleUnit,
    hitRadius: () => 15 / viewport.scale,
    render,
    exit: () => setMode('sketch'),
    apply(proposal, remainder) {
      if (!page || page !== state.pages[state.activePageIndex]) return;
      const edit = prepareReconstruction(page, source, proposal, remainder, cadPageSpace(state, page));
      if (!edit || !publish(page, edit.base, edit.tx, { strokes: edit.strokes })) {
        showToast('Conversione non riuscita. Schizzo invariato: ripeti la selezione.', 'warning');
        open(page);
        return;
      }
      setMode('move');
    }
  });

  function render() {
    stage.replaceChildren();
    if (automatic.active) {
      // Durante il gesto Area ridisegnare solo il contorno, non l’intera pianta.
      const doc = automatic.draft ?? source;
      if (displayed !== doc) {
        renderPageWalls(page, doc);
        displayed = doc;
        page.wrapper.append(stage);
      }
      automatic.draw();
      return;
    }
    survey.draw();
  }

  function close() {
    if (automatic.active) {
      automatic.reset();
      q('refine').hidden = true;
      renderPageWalls(page);
    }
    tuning.close();
    survey.finish(true);
    survey.activate(false);
    survey.ink = [];
    stage.replaceChildren();
    stage.remove();
    page = source = displayed = null;
  }

  function open(target, auto = false) {
    close();
    page = target;
    if (auto) {
      source = target.inkCad;
      if (!source) return setMode('refine');
      q('refine').hidden = false;
      automatic.preview(false);
      return;
    }
    source = sketchSource(page);
    survey.ink = source.ink;
    page.wrapper.append(stage);
    survey.activate(true);
  }

  return {
    open, close,
    automatic,
    get page() { return page; },
    begin(target, pt) {
      if (page !== target) open(target);
      return survey.begin(pt, true);
    },
    move(pt) { survey.move(pt); survey.drawLive(); },
    finish(cancel) {
      survey.finish(cancel);
      if (cancel) render();
    },
    escape() {
      if (tuning.open) tuning.close();
      else if (automatic.active) setMode('refine');
      else setMode('sketch');
    },
    updateControls: survey.updateControls,
    dispose() { close(); root.remove(); }
  };
}
