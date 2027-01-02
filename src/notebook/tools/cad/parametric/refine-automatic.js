import { distance } from './refine.js';
import { DEFAULT_REFINE, refinePreview } from './refine-auto.js';
import { insideArea } from './survey.js';
import { angleSuffix, fromRadians } from '../cad-angle.js';

const labels = { tee: 'Giunzione a T', overlap: 'Sovrapposizione', square: 'Angolo retto',
  join: 'Unione', remove: 'Vertice superfluo', corner: 'Spigolo', erase: 'Residuo' };
const toggles = { corners: 'Spigoli', merge: 'Unioni', tees: 'Giunzioni a T', align: 'Vertici allineati',
  overlap: 'Sovrapposizioni', right: 'Angoli retti', scraps: 'Elimina residui' };
const ranges = [
  ['join', 'Unione / T', 30], ['trim', 'Taglio', 60], ['extend', 'Prolungamento', 60],
  ['short', 'Residui', 40], ['angle', 'Allineamento', 10], ['square', 'Fuori squadra', 6]
];
export const refineTuning = `
      <div data-role="refineSettings" class="cp-tuning" hidden>
        ${Object.entries(toggles).map(([key, text]) =>
          '<label><input type="checkbox" data-clean="' + key + '"> ' + text + '</label>').join('')}
        <button type="button" data-role="refineDefaults">Ripristina valori</button>
        ${ranges.map(([key, title, max]) => `<label>${title}<output></output>
          <input type="range" min="0" max="${max}" step="${max <= 10 ? 0.25 : 1}" data-clean="${key}">
        </label>`).join('')}
      </div>`;

export const autoMarkup = `
    <div data-role="autoTools" hidden>
      <div class="cp-actions">
        <button type="button" data-role="refineAll">Tutto</button>
        <button type="button" data-role="refineArea">Area</button>
        <button type="button" data-role="refineTune">Regola</button>
        <button type="button" data-role="refineBack">Annulla</button>
        <button type="button" data-role="refineApply">Applica</button>
      </div>
      <div data-role="suggestions" class="cp-suggestions"></div>
    </div>`;

// Le interazioni usano coordinate del foglio; solo il solver lavora in mm.
export function createAutoRefinement({ q, getSketch, svgEl, stage, commit, render, angleUnit,
  hint, closeTuning, exit, space = () => null, hitRadius = () => 17 }) {
  const settings = { ...DEFAULT_REFINE }, excluded = new Set();
  const tuning = q('refineSettings');
  let active = false, area = null, picking = false, live = null, plan = null;

  function reset() {
    area = live = plan = null;
    picking = active = false;
    excluded.clear();
    closeTuning();
    q('autoTools').hidden = true;
  }

  function sync() {
    tuning.querySelectorAll('[data-clean]').forEach(input => {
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
    const view = space();
    const project = p => view ? view.modelToPage(p) : p;
    plan = picking ? null : refinePreview(s, { ...settings, mmPerPagePx: view?.mmPerPagePx ?? 1 },
      excluded, p => !area || insideArea(project(p), area));
    if (plan && view) plan.list = plan.list.map(op => ({ ...op, point: project(op.point) }));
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
    active = true;
    picking = selectArea;
    q('autoTools').hidden = false;
    sync();
    refresh();
  }

  q('refineAll').onclick = () => preview(false);
  q('refineArea').onclick = () => preview(true);
  q('refineDefaults').onclick = () => { Object.assign(settings, DEFAULT_REFINE); sync(); refresh(); };
  tuning.querySelectorAll('[data-clean]').forEach(input => {
    input.oninput = () => {
      settings[input.dataset.clean] = input.type === 'checkbox' ? input.checked : input.valueAsNumber;
      sync();
      refresh();
    };
  });
  q('refineApply').onclick = () => {
    if (!plan?.count || !plan.draft || live) return;
    const { draft, count } = plan;
    if (!commit(draft)) return;
    exit();
    hint('Correzioni applicate: ' + count + ' · Annulla le ripristina in un passo');
  };
  q('refineBack').onclick = exit;

  function draw() {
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
    reset, preview, sync, draw,
    get active() { return active; },
    get picking() { return picking; },
    get draft() { return plan?.draft; },
    down(pt) {
      if (picking) { live = [pt]; return true; }
      if (!plan) return false;
      const op = plan.list.filter(o => !o.blocked && distance(pt, o.point) <= hitRadius())
        .sort((a, b) => distance(pt, a.point) - distance(pt, b.point))[0];
      if (op) toggle(op.key);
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
