import { getPoint, getSegment } from './model.js';
import { distance, ends, nearestEdge, nearestVertex, refineTrial, touchesMeasures } from './refine.js';
import { DEFAULT_REFINE, refinePreview } from './refine-auto.js';
import { insideArea } from './survey.js';
import { angleSuffix, fromRadians } from '../cad-angle.js';

const commands = {
  join: ['Unisci', 'Tocca due vertici, oppure un vertice e la parete su cui agganciarlo'],
  separate: ['Separa', 'Tocca un nodo e poi il ramo da staccare'],
  corner: ['Spigolo', 'Tocca le due rette da tagliare o prolungare fino all’incrocio'],
  remove: ['Elimina vertice', 'Tocca il punto intermedio di due segmenti'],
  trim: ['Taglia', 'Tocca la parte di retta da togliere fino all’incrocio'],
  split: ['Spezza', 'Tocca una retta per aggiungere un vertice'],
  erase: ['Cancella', 'Tocca il segmento o l’arco da eliminare']
};
const labels = { tee: 'Giunzione a T', overlap: 'Sovrapposizione', square: 'Angolo retto',
  join: 'Unione', remove: 'Vertice superfluo', corner: 'Spigolo', erase: 'Residuo' };
const toggles = { corners: 'Spigoli', merge: 'Unioni', tees: 'Giunzioni a T', align: 'Vertici allineati',
  overlap: 'Sovrapposizioni', right: 'Angoli retti', scraps: 'Elimina residui' };
const ranges = [
  ['join', 'Unione / T', 30], ['trim', 'Taglio', 60], ['extend', 'Prolungamento', 60],
  ['short', 'Residui', 40], ['angle', 'Allineamento', 10], ['square', 'Fuori squadra', 6]
];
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
    <div data-role="autoTools" hidden>
      <div class="cp-actions">
        <button type="button" data-role="refineAll">Tutto</button>
        <button type="button" data-role="refineArea">Area</button>
        <button type="button" data-role="refineTune">Regola</button>
        <button type="button" data-role="refineBack">Annulla</button>
        <button type="button" data-role="refineApply">Applica</button>
      </div>
      <div data-role="suggestions" class="cp-suggestions"></div>
      <div data-role="refineSettings" class="cp-tuning" hidden>
        ${Object.entries(toggles).map(([key, text]) =>
          '<label><input type="checkbox" data-clean="' + key + '"> ' + text + '</label>').join('')}
        <button type="button" data-role="refineDefaults">Ripristina valori</button>
        ${ranges.map(([key, title, max]) => `<label>${title}<output></output>
          <input type="range" min="0" max="${max}" step="${max <= 10 ? 0.25 : 1}" data-clean="${key}">
        </label>`).join('')}
      </div>
    </div>
  </section>
  <div class="cp-survey cp-snap" data-role="snapMenu" hidden>
    <span data-role="snapPrompt"></span>
    <div class="cp-actions">
      <button type="button" data-role="snapJoin">Unisci</button>
      <button type="button" data-role="snapMove">Solo sposta</button>
    </div>
  </div>`;

export function createRefinement({ q, getSketch, svgEl, stage, commit, undo, exit, render, angleUnit }) {
  const panel = q('refine'), settings = { ...DEFAULT_REFINE }, excluded = new Set();
  let selected = null, mode = 'join', auto = false, area = null, picking = false, live = null, plan = null;
  let review = null;
  const hint = message => { q('refineHint').textContent = message; };
  const manual = () => panel.querySelectorAll('[data-refine]');

  function reset(next = 'join') {
    mode = next;
    selected = area = live = plan = review = null;
    q('confirmTools').hidden = true;
    picking = auto = false;
    excluded.clear();
    q('refineSettings').hidden = q('autoTools').hidden = true;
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

  function manualTap(pt) {
    const s = getSketch();
    const p = nearestVertex(s, pt, mode === 'join' ? selected : null);
    if (mode === 'remove') {
      if (p) edit({ type: mode, a: p.id });
      return;
    }
    if (mode === 'join' || mode === 'separate') {
      if (!selected) {
        if (!p) { hint('Tocca prima un vertice'); return; }
        selected = p.id;
        hint(mode === 'join' ? 'Tocca il vertice di destinazione o una retta' : 'Tocca il ramo da staccare');
        render();
        return;
      }
      if (mode === 'join' && p) { edit({ type: 'join', a: selected, b: p.id }); return; }
      const edge = nearestEdge(s, pt, mode === 'separate', e => mode !== 'join' || !ends(e).includes(selected));
      if (edge) edit({ type: mode === 'join' ? 'tee' : mode, a: selected, b: edge.id });
      else { reset(mode); render(); }
      return;
    }
    const edge = nearestEdge(s, pt, mode === 'erase', e => e.id !== selected);
    if (!edge) { reset(mode); render(); return; }
    if (mode === 'corner' && !selected) {
      selected = edge.id;
      hint('Tocca la seconda retta');
      render();
    } else edit({ type: mode, a: selected || edge.id, b: selected ? edge.id : null, point: pt });
  }

  function sync() {
    panel.querySelectorAll('[data-clean]').forEach(input => {
      const key = input.dataset.clean, v = settings[key];
      if (input.type === 'checkbox') { input.checked = v; return; }
      input.value = v;
      const unit = angleUnit();
      const text = ['angle', 'square'].includes(key)
        ? Number(fromRadians(v * Math.PI / 180, unit).toFixed(2)).toLocaleString('it-IT') + angleSuffix(unit)
        : v + ' px';
      input.previousElementSibling.value = text;
      input.setAttribute('aria-valuetext', text);
    });
  }

  function toggle(key) {
    if (!excluded.delete(key)) excluded.add(key);
    refresh();
  }

  function refresh() {
    const s = getSketch();
    plan = picking ? null : refinePreview(s, settings, excluded, p => !area || insideArea(p, area));
    q('refineAll').setAttribute('aria-pressed', String(!picking && !area));
    q('refineArea').setAttribute('aria-pressed', String(picking || !!area));
    q('refineApply').disabled = !plan?.count;
    const list = q('suggestions');
    list.replaceChildren();
    if (picking) hint('Circonda i vertici da rifinire');
    else if (!plan.draft) hint('Correzioni incompatibili: modifica le soglie o le esclusioni');
    else if (!plan.list.length) hint('Nessuna correzione in questa zona · Prova Regola o Tutto');
    else {
      const locked = plan.list.filter(o => o.blocked).length;
      hint(plan.count + ' da applicare · ' + locked + ' protette · Tocca un numero per includere o escludere');
    }
    for (const [i, op] of (plan?.list || []).entries()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = (i + 1) + ' · ' + labels[op.type] + (op.blocked ? ' (vincoli)' : '');
      button.disabled = op.blocked;
      button.setAttribute('aria-pressed', String(!op.blocked && !excluded.has(op.key)));
      button.onclick = () => toggle(op.key);
      list.append(button);
    }
    render();
  }

  function preview(selectArea) {
    reset();
    auto = true;
    picking = selectArea;
    q('manualTools').hidden = true;
    q('autoTools').hidden = false;
    sync();
    refresh();
  }

  manual().forEach(btn => { btn.onclick = () => { reset(btn.dataset.refine); render(); }; });
  q('automatic').onclick = q('refineAll').onclick = () => preview(false);
  q('refineArea').onclick = () => preview(true);
  q('refineTune').onclick = () => { q('refineSettings').hidden = !q('refineSettings').hidden; };
  q('refineDefaults').onclick = () => { Object.assign(settings, DEFAULT_REFINE); sync(); refresh(); };
  panel.querySelectorAll('[data-clean]').forEach(input => {
    input.oninput = () => {
      settings[input.dataset.clean] = input.type === 'checkbox' ? input.checked : input.valueAsNumber;
      sync();
      refresh();
    };
  });
  q('refineApply').onclick = () => {
    if (!plan?.count || !plan.draft || live) return;
    const { draft, count } = plan;
    reset();
    if (commit(draft)) hint('Correzioni applicate: ' + count + ' · Annulla le ripristina in un passo');
  };
  q('refineBack').onclick = () => { reset(); render(); };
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
    if (live || area) svgEl('polyline', { points: (live || [...area, area[0]]).map(p => p.x + ',' + p.y).join(' '),
      fill: '#0284c70a', stroke: '#0284c7', 'stroke-width': 2, 'stroke-dasharray': '5 4' }, stage);
    for (const [i, op] of (plan?.list || []).entries()) {
      const { x, y } = op.point;
      const color = op.blocked ? '#b45309' : excluded.has(op.key) ? '#64748b' : '#047857';
      svgEl('circle', { cx: x, cy: y, r: 11, fill: color, stroke: 'white', 'stroke-width': 2 }, stage);
      svgEl('text', { x, y: y + 4, 'text-anchor': 'middle', 'font-size': 11,
        'font-weight': 700, fill: 'white' }, stage).textContent = i + 1;
    }
  }

  return {
    activate(active) { panel.hidden = !active; reset(); },
    reset, preview, sync, draw,
    get draft() { return review?.draft || plan?.draft; },
    get previewing() { return auto || !!review; },
    get selected() { return selected; },
    down(pt) {
      if (review) return false;
      if (!auto) manualTap(pt);
      else if (picking) { live = [pt]; return true; }
      else {
        const op = plan.list.filter(o => !o.blocked && distance(pt, o.point) <= 17)
          .sort((a, b) => distance(pt, a.point) - distance(pt, b.point))[0];
        if (op) toggle(op.key);
      }
      return false;
    },
    move(pt) {
      if (live && distance(live.at(-1), pt) > 2) { live.push(pt); render(); }
    },
    finish(cancel) {
      if (!cancel && live?.length >= 3) { area = live; picking = false; }
      live = null;
      refresh();
    }
  };
}
