import { getPoint, getSegment } from './model.js';
import { ends, refineTrial, touchesMeasures } from './refine.js';
import { commands, manualTap } from './refine-manual.js';
import { createAutoRefinement, autoMarkup } from './refine-automatic.js';
export { refineTuning } from './refine-automatic.js';

export const refineMarkup = `
  <section class="cp-survey cp-refine" data-role="refine" aria-label="Rifinitura" hidden>
    <div data-role="refineHint" role="status"></div>
    <div class="cp-actions" data-role="manualTools">
      ${Object.entries(commands).map(([key, [name]]) =>
        '<button type="button" data-refine="' + key + '">' + name + '</button>').join('')}
      <button type="button" data-role="automatic">Automatico</button>
      <button type="button" data-role="refineUndo">Annulla</button>
      <button type="button" data-role="exitRefine">Fine</button>
    </div>
    <div class="cp-actions" data-role="confirmTools" hidden>
      <button type="button" data-role="cancelEdit">Annulla</button>
      <button type="button" data-role="acceptEdit">Applica</button>
    </div>
    ${autoMarkup}
  </section>
  <div class="cp-survey cp-snap" data-role="snapMenu" hidden>
    <span data-role="snapPrompt"></span>
    <div class="cp-actions">
      <button type="button" data-role="snapJoin">Unisci</button>
      <button type="button" data-role="snapMove">Solo sposta</button>
    </div>
  </div>`;

export function createRefinement({ q, closeTuning, getSketch, svgEl, stage, commit, undo, exit, render, angleUnit }) {
  const panel = q('refine');
  let selected = null, mode = 'join';
  let review = null;
  const hint = message => { q('refineHint').textContent = message; };
  const manual = () => panel.querySelectorAll('[data-refine]');

  const automatic = createAutoRefinement({ q, getSketch, svgEl, stage, commit, render, angleUnit,
    hint, closeTuning, exit: () => { reset(); render(); } });

  function preview(selectArea) {
    reset();
    q('manualTools').hidden = true;
    automatic.preview(selectArea);
  }
  q('automatic').onclick = () => preview(false);

  function reset(next = 'join') {
    mode = next;
    selected = review = null;
    q('confirmTools').hidden = true;
    automatic.reset();
    q('manualTools').hidden = false;
    manual().forEach(b => b.setAttribute('aria-pressed', String(mode === b.dataset.refine)));
    hint(commands[mode][1]);
  }

  function edit(op) {
    selected = null;
    const trial = refineTrial(getSketch(), op);
    if (!trial) {
      hint(op.type === 'trim' ? 'Nessun taglio valido. Tocca oltre l’incrocio e controlla i vincoli.'
        : 'Operazione non compatibile. Controlla collegamenti, quote, diagonali e vincoli.');
      render();
      return;
    }
    if (touchesMeasures(getSketch(), trial)) {
      review = { draft: trial, op };
      q('manualTools').hidden = true;
      q('confirmTools').hidden = false;
      hint('Anteprima · Cambiano vertici con quote, diagonali o vincoli. Le misure sono conservate.');
      render();
      return;
    }
    finishEdit(op, trial);
  }

  q('cancelEdit').onclick = () => { reset(mode); render(); };
  q('acceptEdit').onclick = () => {
    if (!review) return;
    const { op, draft } = review;
    reset(mode);
    finishEdit(op, draft);
  };

  function finishEdit(op, trial) {
    if (!commit(trial)) return;
    if (op.type === 'separate') {
      exit('Ramo separato · Trascina il vertice con Sposta');
      return;
    }
    hint('Modifica applicata · ' + commands[mode][1]);
  }

  function tap(pt) {
    const result = manualTap(getSketch(), mode, selected, pt);
    if (result.op) return edit(result.op);
    selected = result.selected ?? null;
    hint(result.hint);
    render();
  }

  manual().forEach(btn => { btn.onclick = () => { reset(btn.dataset.refine); render(); }; });
  q('refineUndo').onclick = undo;
  q('exitRefine').onclick = () => exit();

  function draw() {
    if (panel.hidden) return;
    const s = getSketch();
    if (selected) {
      const line = getSegment(s, selected);
      if (line) {
        const [a, b] = ends(line).map(id => getPoint(s, id));
        svgEl('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: '#0ea5e9', 'stroke-width': 5 }, stage);
      } else {
        const p = getPoint(s, selected);
        svgEl('circle', { cx: p.x, cy: p.y, r: 12, stroke: '#0284c7', 'stroke-width': 3, fill: 'none' }, stage);
      }
    }
    automatic.draw();
  }

  return {
    activate(active) { panel.hidden = !active; reset(); },
    reset, preview, sync: automatic.sync, draw,
    get draft() { return review?.draft || automatic.draft; },
    get previewing() { return automatic.active || !!review; },
    get selected() { return selected; },
    down(pt) {
      if (review) return false;
      if (automatic.active) return automatic.down(pt);
      tap(pt);
      return false;
    },
    move: automatic.move, finish: automatic.finish
  };
}
