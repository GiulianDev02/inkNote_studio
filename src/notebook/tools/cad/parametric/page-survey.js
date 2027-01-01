import { state, viewport } from '../../../../shared/core/state.js';
import { showToast } from '../../../../shared/ui-components/toast.js';
import { cadPageSpace } from '../cad-coordinates.js';
import { createSurvey, surveyMarkup, surveyTuning } from './survey.js';
import { createTuningPanel, tuningMarkup } from './tuning-panel.js';
import { prepareReconstruction, sketchSource } from './page-reconstruction.js';
import './page-survey.css';

function svgEl(tag, attrs, parent) {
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
  root.innerHTML = surveyMarkup + tuningMarkup(surveyTuning);
  const q = key => root.querySelector('[data-role="' + key + '"]');
  q('all').title = 'Tutti i tratti di penna e matita della pagina';
  q('all').setAttribute('aria-label', 'Tutto il foglio');
  document.getElementById('viewport').after(root);
  const stage = svgEl('svg', { class: 'inkcad-preview', width: '100%', height: '100%', 'aria-hidden': 'true' });
  const tuning = createTuningPanel(root, q, header);
  let page, source;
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
    survey.draw();
  }

  function close() {
    tuning.close();
    survey.finish(true);
    survey.activate(false);
    survey.ink = [];
    stage.replaceChildren();
    stage.remove();
    page = source = null;
  }

  function open(target) {
    close();
    page = target;
    source = sketchSource(page);
    survey.ink = source.ink;
    page.wrapper.append(stage);
    survey.activate(true);
  }

  return {
    open, close,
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
      else setMode('sketch');
    },
    updateControls: survey.updateControls,
    dispose() { close(); root.remove(); }
  };
}
