import { state } from '../../../../shared/core/state.js';
import { openModalOverlay } from '../../../../shared/ui-components/modal.js';
import { formatCadLength, normalizeCadUnit, parseCadNumberInput, UNIT_TO_MM } from '../cad-scale.js';
import { angleSuffix, fromRadians, toRadians } from '../cad-angle.js';
import { cadPageView } from '../cad-coordinates.js';
import { curveMeasurements, arcMetrics } from './page-curves.js';
import { wallGeometry } from './wall-arc.js';
import { filletFrame } from './fillet.js';
import { angleGeometry } from './page-dimensions.js';
import { calibrationGroup, prepareCadCommand } from './commands.js';
import { renderPageWalls } from './page-wall-layer.js';
import { segmentLength } from './model.js';
import { renderNetwork } from './page-verification.js';

function keypad(form, input, reading) {
  form.querySelector('.inkcad-keypad').replaceChildren();
  let replace = !reading?.partial;
  const set = text => { input.value = text; input.dispatchEvent(new Event('input')); input.focus({ preventScroll: true }); };
  input.oninput = () => { replace = false; };
  const message = form.querySelector('[data-reading]');
  message.replaceChildren();
  if (reading !== undefined) {
    message.textContent = reading?.value ? 'Verifica la misura letta prima di applicare.'
      : reading?.alternatives ? 'Lettura incerta. Scegli o digita il valore.'
        : reading?.partial ? 'Completa i decimali.' : 'Misura non letta. Digita il valore.';
    input.value = reading?.text || reading?.partial || '';
  }
  for (const text of reading?.alternatives || []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.onclick = () => { set(text); replace = true; };
    message.append(button);
  }
  for (const key of '12345⌫67890,') {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = key;
    if (key === '⌫') b.setAttribute('aria-label', 'Cancella cifra');
    b.onclick = () => {
      let text = replace && key !== '⌫' ? '' : input.value;
      replace = false;
      if (key === '⌫') text = text.slice(0, -1);
      else if (key !== ',' || !/[.,]/.test(text)) text = (!text && key === ',' ? '0' : text) + key;
      set(text);
    };
    form.querySelector('.inkcad-keypad').append(b);
  }
}

function editDiagonal(page, diagonal, reading, publish, reset) {
  const base = page.inkCad;
  const unit = normalizeCadUnit(state.cadUnit);
  const span = segmentLength(base, diagonal);
  const form = document.createElement('dialog');
  form.className = 'inkcad-prompt inkcad-measure';
  form.innerHTML = `
    <form>
      <label for="wallLength">Diagonale rilevata (${unit})</label>
      <p>Calcolata: ${formatCadLength(span / UNIT_TO_MM[unit], unit)}</p>
      <p data-reading></p>
      <input id="wallLength" type="text" inputmode="none" autocomplete="off" required>
      <select aria-label="Uso diagonale">
        <option value="1">Da compensare · peso 1</option>
        <option value="4">Da compensare · peso 4</option>
        <option value="0.25">Da compensare · peso 0,25</option>
        <option value="-1">Solo controllo · non sposta i vertici</option>
        <option value="0">Fissa · applica subito</option>
      </select>
      <div class="inkcad-keypad"></div>
      <p role="status"></p>
      <div>
        ${diagonal.id ? '<button type="button" data-remove>Elimina lettura</button>' : ''}
        <button type="button" data-cancel>Annulla</button>
        <button type="submit">Registra</button>
      </div>
    </form>`;
  const input = form.querySelector('input'), usage = form.querySelector('select');
  const display = diagonal.id ? String(diagonal.observed / UNIT_TO_MM[unit]).replace('.', ',') : '';
  input.value = display;
  usage.value = String(diagonal.weight ?? 1);
  keypad(form, input, reading);
  renderNetwork(page, base, { pair: diagonal, selected: diagonal.id });
  const modal = openModalOverlay(form, {
    id: 'inkCadLength', ariaLabel: 'Diagonale', initialFocus: input,
    onOpen: () => form.showModal(),
    onClose: () => { form.close(); reset(); }
  });
  input.select();
  function apply(op) {
    if (page !== state.pages[state.activePageIndex] || page.inkCad !== base) return modal.close();
    const tx = prepareCadCommand(base, op);
    if (tx.result.unchanged || publish(page, base, tx)) modal.close();
    else form.querySelector('[role=status]').textContent =
      'Misura non valida o incompatibile con le quote fisse. Controlla il valore e l’uso della diagonale.';
  }
  form.querySelector('[data-cancel]').onclick = () => modal.close();
  if (diagonal.id) form.querySelector('[data-remove]').onclick = () => apply({ type: 'remove', id: diagonal.id });
  form.onsubmit = e => {
    e.preventDefault();
    const { id, p1, p2 } = diagonal;
    const value = id && input.value === display ? diagonal.observed : parseCadNumberInput(input.value) * UNIT_TO_MM[unit];
    apply({ type: 'diagonal', id, p1, p2, value, weight: Number(usage.value) });
  };
  return modal;
}

export function editWall(page, { line, arc, angle, fillet, metric, reading, diagonal, reset }, publish) {
  if (diagonal) return editDiagonal(page, diagonal, reading, publish, reset);
  const base = page.inkCad;
  const unit = normalizeCadUnit(state.cadUnit), angular = state.cadAngleUnit;
  const id = arc?.id ?? line?.seg.id;
  const measures = arc ? curveMeasurements(base, arc) : [];
  const rounded = !!fillet || arc?.isFillet;
  const title = angle ? 'Angolo relativo' : rounded ? 'Raggio raccordo' : arc ? 'Parete curva' : 'Lunghezza parete';
  const suffix = angle ? angleSuffix(angular).trim() : unit;
  const group = line && !line.constraint && calibrationGroup(base, id);
  const canRemove = !angle && !fillet;
  const supports = fillet ? [fillet.segAId, fillet.segBId] : arc?.isFillet ? [arc.segA, arc.segB] : [];
  const measuredSide = supports.length && base.constraints.some(c => c.type === 'length' && supports.includes(c.seg));
  const maxRadius = fillet?.maxRadius ?? (arc?.isFillet ? filletFrame(base, arc)?.maxRadius : null);
  const form = document.createElement('dialog');
  form.className = 'inkcad-prompt inkcad-measure';
  form.innerHTML = `
    <form>
      <label for="wallLength"></label>
      ${measuredSide ? '<p>La quota rimane sul tratto diritto. Controlla in anteprima come si spostano le pareti.</p>' : ''}
      <div class="inkcad-metrics"></div>
      <p data-reading></p>
      <p data-adjusted hidden></p>
      <input id="wallLength" type="text" inputmode="none" autocomplete="off" required>
      <div class="inkcad-keypad"></div>
      ${group ? '<label class="inkcad-calibrate"><input type="checkbox">Adatta in proporzione le pareti collegate</label>' : ''}
      <p role="status"></p>
      <div>
        ${canRemove ? '<button type="button" data-remove>' + (rounded ? 'Ripristina spigolo' : 'Elimina parete') + '</button>' : ''}
        <button type="button" data-unset hidden>Togli quota</button>
        <button type="button" data-cancel>Annulla</button>
        <button type="submit">Applica</button>
      </div>
    </form>`;
  const input = form.querySelector('#wallLength');
  const status = form.querySelector('[role=status]');
  const unset = form.querySelector('[data-unset]');
  const submit = form.querySelector('[type=submit]');
  const format = mm => formatCadLength(mm / UNIT_TO_MM[unit], unit);
  const selected = angle ?? id;
  let constraint, current, display, active, preview;
  const view = cadPageView(state, page, page.wrapper.getBoundingClientRect());
  if (view) {
    const target = angle ? view.pageToScreen(angleGeometry(base, angle, view).label)
      : fillet ? view.modelToScreen(fillet.corner)
        : arc ? view.modelToScreen(wallGeometry(base, arc).handle) : view.pageToScreen(line.label);
    form.classList.add(target.x < window.innerWidth / 2 ? 'right' : 'left',
      target.y < window.innerHeight / 2 ? 'bottom' : 'top');
  }

  function numberValue() {
    if (input.value === display && reading === undefined) return current;
    const number = parseCadNumberInput(input.value);
    return angle ? toRadians(number, angular) : number * UNIT_TO_MM[unit];
  }

  // Ogni anteprima riparte dal documento salvato. Applica conferma esattamente
  // la soluzione mostrata; nessun tentativo intermedio entra nella cronologia.
  function previewCurve() {
    preview = null;
    const value = numberValue();
    if (value > 0 && Number.isFinite(value) && (!maxRadius || value <= maxRadius)) {
      const op = fillet ? { type: 'fillet', segA: fillet.segAId, segB: fillet.segBId, radius: value }
        : rounded ? { type: 'filletRadius', id: constraint?.id, value }
          : { type: active.type, arc: id, value };
      preview = prepareCadCommand(base, op);
    }
    const ok = preview?.preview || preview?.result.unchanged;
    submit.disabled = !ok;
    const draft = preview?.preview ?? base;
    renderPageWalls(page, draft, null, fillet && preview?.preview ? draft.arcs.at(-1).id : id);
    status.textContent = ok || !input.value ? '' :
      maxRadius && value > maxRadius ? 'Raggio massimo disponibile: ' + format(maxRadius) :
        fillet ? 'Raccordo incompatibile. Controlla la quota angolare e i vincoli.' :
          'Misura non compatibile. Controlla le altre quote e i vincoli.';
    if (arc && !rounded) updateMetrics(curveMeasurements(draft, draft.arcs.find(a => a.id === id)));
  }

  function updateMetrics(items) {
    for (const item of items) {
      const button = form.querySelector('[data-metric="' + item.type + '"]');
      button.textContent = arcMetrics[item.type] + ' ' + format(item.value);
    }
  }

  function choose(measure) {
    active = measure;
    current = measure?.value ?? fillet?.radius ?? angle?.value ?? line?.mm;
    constraint = measure?.constraint ?? angle ?? line?.constraint;
    const adjusted = form.querySelector('[data-adjusted]');
    adjusted.hidden = constraint?.observed == null;
    if (!adjusted.hidden) {
      current = constraint.observed;
      adjusted.textContent = 'Misura rilevata · Compensata: ' + format(constraint.value) +
        '. Se cambi la lettura, diventa una quota fissa.';
    }
    const label = arc && !rounded ? arcMetrics[measure.type] : title;
    form.querySelector('label').textContent = label + ' (' + suffix + ')';
    unset.hidden = rounded || !constraint?.id;
    for (const button of form.querySelectorAll('[data-metric]')) {
      button.setAttribute('aria-pressed', String(button.dataset.metric === measure.type));
    }
    display = String(Number((angle ? fromRadians(current, angular) :
      current / UNIT_TO_MM[unit]).toFixed(6))).replace('.', ',');
    input.value = display;
    const derived = !!measure?.derived;
    input.readOnly = submit.disabled = derived;
    form.querySelector('.inkcad-keypad').hidden = derived;
    keypad(form, input, derived ? undefined : reading);
    if (derived) {
      updateMetrics(measures);
      renderPageWalls(page, base, null, selected);
      status.textContent = 'Misura calcolata dalle altre due. Togli prima una delle quote impostate.';
    } else if (arc || fillet) previewCurve();
    else renderPageWalls(page, base, null, selected);
    input.select();
  }

  if (arc && !rounded) {
    for (const m of measures) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.metric = m.type;
      button.dataset.lock = m.constraint ? 'imposta' : m.derived ? 'calcolata' : 'libera';
      button.textContent = arcMetrics[m.type] + ' ' + format(m.value);
      button.onclick = () => { reading = undefined; choose(m); };
      form.querySelector('.inkcad-metrics').append(button);
    }
  }
  input.addEventListener('input', () => {
    if ((arc || fillet) && !input.readOnly) previewCurve();
  });
  choose(measures.find(m => m.type === metric) ?? measures.find(m => m.constraint) ?? measures[0]);
  const modal = openModalOverlay(form, {
    id: 'inkCadLength', ariaLabel: title, initialFocus: input,
    onOpen: () => form.showModal(),
    onClose: () => { form.close(); renderPageWalls(page); }
  });
  input.select();
  const apply = tx => {
    if (page !== state.pages[state.activePageIndex] || page.inkCad !== base) return modal.close();
    if (tx?.result.unchanged || publish(page, base, tx)) modal.close();
    else status.textContent = 'Modifica non compatibile con le altre quote o i vincoli.';
  };
  form.querySelector('[data-cancel]').onclick = () => modal.close();
  if (canRemove) form.querySelector('[data-remove]').onclick = () =>
    apply(prepareCadCommand(base, { type: rounded ? 'removeFillet' : arc ? 'removeArc' : 'removeLine', id }));
  unset.onclick = () => {
    if (!rounded && constraint?.id) apply(prepareCadCommand(base, { type: 'remove', id: constraint.id }));
  };
  form.onsubmit = e => {
    e.preventDefault();
    if (submit.disabled) return;
    if (arc || fillet) return apply(preview);
    const value = numberValue();
    if (!Number.isFinite(value) || value <= 0 || (angle && value >= Math.PI)) {
      status.textContent = angle ? 'Inserisci un angolo maggiore di zero e minore di ' +
        (angular === 'gon' ? '200 gon.' : '180°.') : 'Inserisci una lunghezza positiva.';
      input.focus();
      return;
    }
    const op = angle ? { type: 'angle', segA: angle.segA, segB: angle.segB, value }
      : form.querySelector('[type=checkbox]')?.checked ? { type: 'calibrateGroup', seg: id, value }
        : { type: 'length', seg: id, anchor: line.seg.p1, value };
    apply(prepareCadCommand(base, op));
  };
  return modal;
}
