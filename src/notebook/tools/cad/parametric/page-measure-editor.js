import { state } from '../../../../shared/core/state.js';
import { openModalOverlay } from '../../../../shared/ui-components/modal.js';
import { formatCadLength, normalizeCadUnit, parseCadNumberInput, UNIT_TO_MM } from '../cad-scale.js';
import { angleSuffix, fromRadians, toRadians } from '../cad-angle.js';
import { cadPageView } from '../cad-coordinates.js';
import { angleGeometry } from './page-dimensions.js';
import { calibrationGroup, prepareCadCommand } from './commands.js';
import { renderPageWalls } from './page-wall-layer.js';

function keypad(form, input, reading) {
  let replace = !reading?.partial;
  const set = text => { input.value = text; input.focus({ preventScroll: true }); };
  input.oninput = () => { replace = false; };
  const message = form.querySelector('[data-reading]');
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

export function editWall(page, { line, arc, angle, reading }, publish) {
  const base = page.inkCad;
  const unit = normalizeCadUnit(state.cadUnit), angular = state.cadAngleUnit;
  const id = arc?.id ?? line?.seg.id;
  const title = angle ? 'Angolo relativo (' + angleSuffix(angular).trim() + ')'
    : arc ? 'Parete curva' : 'Lunghezza parete (' + unit + ')';
  const constraint = angle ?? line?.constraint;
  const group = line && !line.constraint && calibrationGroup(base, id);
  const form = document.createElement('dialog');
  form.className = 'inkcad-prompt inkcad-measure';
  form.innerHTML = `
    <form>
      ${arc ? '<strong>Parete curva</strong><p data-radius></p>' : `
        <label for="wallLength">${title}</label>
        <p data-reading></p>
        <input id="wallLength" type="text" inputmode="none" autocomplete="off" required>
        <div class="inkcad-keypad"></div>
        ${group ? '<label class="inkcad-calibrate"><input type="checkbox">Adatta in proporzione le pareti collegate</label>' : ''}`}
      <p role="status"></p>
      <div>
        ${!angle ? '<button type="button" data-remove>Elimina parete</button>' : ''}
        ${constraint?.id ? '<button type="button" data-unset>Togli quota</button>' : ''}
        <button type="button" data-cancel>Annulla</button>
        ${arc ? '' : '<button type="submit">Applica</button>'}
      </div>
    </form>`;
  const input = form.querySelector('#wallLength');
  const current = angle ? angle.value : line?.mm;
  const display = arc ? '' : String(Number((angle ? fromRadians(current, angular) :
    current / UNIT_TO_MM[unit]).toFixed(6))).replace('.', ',');
  if (arc) form.querySelector('[data-radius]').textContent = 'Raggio stimato: ' + formatCadLength(arc.r / UNIT_TO_MM[unit], unit);
  else {
    input.value = display;
    keypad(form, input, reading);
  }
  renderPageWalls(page, base, null, angle ?? id);
  // Lascia visibile la parete da verificare sul lato opposto al tastierino.
  const view = cadPageView(state, page, page.wrapper.getBoundingClientRect());
  if (view && !arc) {
    const target = view.pageToScreen(angle ? angleGeometry(base, angle, view).label : line.label);
    form.classList.add(target.x < window.innerWidth / 2 ? 'right' : 'left',
      target.y < window.innerHeight / 2 ? 'bottom' : 'top');
  }
  const modal = openModalOverlay(form, {
    id: 'inkCadLength', ariaLabel: title, initialFocus: input || form.querySelector('[data-cancel]'),
    onOpen: () => form.showModal(),
    onClose: () => { form.close(); renderPageWalls(page); }
  });
  input?.select();
  const status = form.querySelector('[role=status]');
  const apply = op => {
    if (page !== state.pages[state.activePageIndex] || page.inkCad !== base) return modal.close();
    const tx = prepareCadCommand(base, op);
    if (tx.result.unchanged || publish(page, base, tx)) modal.close();
    else status.textContent = 'Modifica non compatibile con le altre quote o i vincoli.';
  };
  form.querySelector('[data-cancel]').onclick = () => modal.close();
  if (!angle) form.querySelector('[data-remove]').onclick = () => apply({ type: arc ? 'removeArc' : 'removeLine', id });
  if (constraint?.id) form.querySelector('[data-unset]').onclick = () => apply({ type: 'remove', id: constraint.id });
  form.onsubmit = e => {
    e.preventDefault();
    if (!input) return;
    const number = parseCadNumberInput(input.value);
    const value = input.value === display && reading === undefined ? current
      : angle ? toRadians(number, angular) : number * UNIT_TO_MM[unit];
    if (!Number.isFinite(value) || value <= 0 || (angle && value >= Math.PI)) {
      status.textContent = angle ? 'Inserisci un angolo maggiore di zero e minore di ' +
        (angular === 'gon' ? '200 gon.' : '180°.') : 'Inserisci una lunghezza positiva.';
      input.focus();
      return;
    }
    if (angle) apply({ type: 'angle', segA: angle.segA, segB: angle.segB, value });
    else if (form.querySelector('[type=checkbox]')?.checked) apply({ type: 'calibrateGroup', seg: id, value });
    else apply({ type: 'length', seg: id, anchor: line.seg.p1, value });
  };
  return modal;
}
