// Interazioni CAD temporanee. L'SVG segue il foglio anche durante lo zoom,
// senza disegnare sulle tile o cancellare l'inchiostro live.
import { state, viewport } from '../../../shared/core/state.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from '../../render/canvas-helpers.js';
import { pageCadScale, formatCadLength, pxToCadUnits, pointToSegmentDistance, parseCadNumberInput } from './cad-scale.js';
import {
  isStraightLineStroke, computeDimensionLineGeometry, computeDraggedDimensionOffset,
  hitTestDimensionLine, CAD_MIN_LENGTH_PX, CAD_DIM_BASE_OFFSET
} from './cad-dimensioning.js';
import { getCadLayouts } from './cad-dimension-renderer.js';

function promptBar(title, cancel) {
  const events = new AbortController();
  const bar = document.createElement('form');
  bar.className = 'cad-prompt';
  bar.setAttribute('aria-label', title);
  bar.innerHTML = `<strong></strong><span role="status"></span>
    <div class="cad-fields"></div>
    <button type="submit" class="cad-accept" hidden>Applica</button>
    <button type="button" class="cad-dismiss" aria-label="Annulla" title="Annulla">×</button>`;
  bar.querySelector('strong').textContent = title;
  const status = bar.querySelector('[role=status]');
  const fields = bar.querySelector('.cad-fields');
  const accept = bar.querySelector('.cad-accept');
  bar.querySelector('.cad-dismiss').onclick = cancel;
  const { signal } = events;
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
  }, { capture: true, signal });
  window.addEventListener('inknote:notebook-closed', cancel, { signal });
  window.addEventListener('inknote:notebook-opened', cancel, { signal });
  const rect = document.getElementById('viewport').getBoundingClientRect();
  bar.style.top = (rect.top + 16) + 'px';
  document.body.appendChild(bar);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 ' + PAGE_WIDTH + ' ' + PAGE_HEIGHT);
  svg.setAttribute('class', 'cad-target');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = `<path stroke="#0ea5e9" stroke-opacity=".48" stroke-width="8"
    stroke-linecap="round" vector-effect="non-scaling-stroke" fill="none"/>
    <g visibility="hidden"><path stroke="#0284c7" stroke-width="1" fill="none"/>
    <text font-size="10.5" font-weight="600" text-anchor="middle" dominant-baseline="central"
      stroke="white" stroke-width="4" paint-order="stroke" fill="#075985"/></g>`;
  function highlight(page, line, inputBox) {
    const a = line.points[0], b = line.points.at(-1);
    svg.firstElementChild.setAttribute('d', `M${a.x} ${a.y}L${b.x} ${b.y}`);
    page.wrapper.appendChild(svg);
    if (!inputBox) return;
    const pageRect = page.wrapper.getBoundingClientRect();
    const x = pageRect.left + inputBox.cx * pageRect.width / PAGE_WIDTH;
    const y = pageRect.top + inputBox.cy * pageRect.height / PAGE_HEIGHT;
    // Riserva spazio in entrambe le direzioni anche per la scrittura
    // dal basso verso l'alto. Non spostare i pulsanti tra due cifre.
    const steep = Math.abs(b.y - a.y) > Math.abs(b.x - a.x) * 0.3;
    const gap = steep ? 205 : 100;
    const above = y - rect.top;
    const below = rect.bottom - y;
    const top = above >= gap + 90 || above > below ? y - gap - 64 : y + gap;
    bar.style.top = Math.max(rect.top + 10, Math.min(rect.bottom - 105, top)) + 'px';
    if (rect.width >= 560) bar.style.left = Math.max(rect.left + 260, Math.min(rect.right - 260, x)) + 'px';
  }
  function preview(g, page) {
    const group = svg.lastElementChild;
    const segment = (a, b) => `M${a.x} ${a.y}L${b.x} ${b.y}`;
    group.setAttribute('visibility', 'visible');
    group.firstElementChild.setAttribute('d', segment(g.dimStart, g.dimEnd) +
      segment(g.extAStart, g.extAEnd) + segment(g.extBStart, g.extBEnd) +
      segment(g.tickA1, g.tickA2) + segment(g.tickB1, g.tickB2));
    const text = group.lastElementChild;
    text.setAttribute('transform', `translate(${g.labelX} ${g.labelY}) rotate(${g.angleRad * 180 / Math.PI})`);
    text.textContent = formatCadLength(pxToCadUnits(g.lengthPx, pageCadScale(state, page), state.cadUnit), state.cadUnit);
  }
  function dispose() {
    events.abort();
    svg.remove();
    bar.remove();
  }
  return { bar, fields, status, accept, highlight, preview, signal, dispose };
}

export function openLengthPrompt(job, inputBox, cancel, apply) {
  const ui = promptBar('Lunghezza', cancel);
  const { fields, status, accept, bar } = ui;
  ui.highlight(job.pageData, job.line, inputBox);
  fields.innerHTML = `<div class="cad-choices"></div>
    <input aria-label="Nuova lunghezza" type="text" inputmode="decimal" autocomplete="off" placeholder="Misura">
    <span></span>`;
  fields.lastElementChild.textContent = job.unit;
  const input = fields.querySelector('input');
  const choices = fields.firstElementChild;
  const valid = () => /^\d+(?:[.,]\d+)?$/.test(input.value.trim()) && parseCadNumberInput(input.value) > 0;
  input.oninput = () => { accept.disabled = !valid(); };
  input.onfocus = () => input.select();
  bar.onsubmit = e => {
    e.preventDefault();
    if (!accept.hidden && valid()) apply(parseCadNumberInput(input.value));
  };
  function writing() {
    status.textContent = 'Scrivi la misura…';
    fields.hidden = accept.hidden = true;
    input.value = '';
    choices.replaceChildren();
  }
  function suggest(result) {
    status.textContent = result?.alternatives ? 'Scegli' : result ? '' : 'Inserisci il valore';
    input.value = result?.text || '';
    for (const text of result?.alternatives || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = text;
      btn.onclick = () => { input.value = text; input.oninput(); };
      choices.appendChild(btn);
    }
    fields.hidden = accept.hidden = false;
    input.oninput();
  }
  return { writing, suggest, dispose: ui.dispose };
}

function pickLine(page, point) {
  const radius = 15 / viewport.scale;
  const label = hitTestDimensionLine(getCadLayouts(page.strokes), point, radius);
  let nearest = label?.stroke;
  let distance = label ? Math.min(radius, label.distance) : radius;
  for (const line of page.strokes) {
    if (!isStraightLineStroke(line, line.isShape ? CAD_MIN_LENGTH_PX : 24)) continue;
    const d = pointToSegmentDistance(point, line.points[0], line.points.at(-1));
    if (d < distance) {
      nearest = line;
      distance = d;
    }
  }
  return nearest;
}

export function openPlacementPrompt(cancel, save, preselected = null) {
  const ui = promptBar('Quota', cancel);
  const { bar, fields, status, accept, signal } = ui;
  status.textContent = 'Seleziona un segmento con la penna o il mouse';
  document.body.classList.add('cad-placing');
  signal.addEventListener('abort', () => document.body.classList.remove('cad-placing'), { once: true });
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = 'Rimuovi quota';
  remove.hidden = true;
  fields.appendChild(remove);
  let target = null;
  let pointer = null;

  function select(page, line) {
    const offset = line.cadDimOffset || CAD_DIM_BASE_OFFSET;
    const geom = computeDimensionLineGeometry(line, { offset });
    if (!geom) return;
    target = { page, line, geom, offset };
    ui.highlight(page, line);
    ui.preview(geom, page);
    status.textContent = 'Tocca dove posizionarla';
    accept.hidden = false;
    accept.textContent = 'Conferma';
    remove.hidden = !line.cadDimOffset;
  }
  if (preselected) select(state.pages[state.activePageIndex], preselected);
  bar.onsubmit = e => {
    e.preventDefault();
    if (target) save(target.page, target.line, target.offset);
  };
  remove.onclick = () => save(target.page, target.line, null);

  function position(point) {
    target.offset = computeDraggedDimensionOffset(target.geom, point);
    ui.preview(computeDimensionLineGeometry(target.line, { offset: target.offset }), target.page);
  }
  function handle(e) {
    if (e.pointerType === 'touch' && state.palmRejection) return;
    if (pointer && pointer.id !== e.pointerId) return;
    const wrapper = e.target?.closest?.('.page-wrapper');
    if (!wrapper) return;
    const page = state.pages[Number(wrapper.dataset.index)];
    if (page?.wrapper !== wrapper) return;
    e.stopPropagation();
    e.preventDefault();
    const r = wrapper.getBoundingClientRect();
    const point = { x: (e.clientX - r.left) * PAGE_WIDTH / r.width, y: (e.clientY - r.top) * PAGE_HEIGHT / r.height };
    if (e.type === 'pointerdown') {
      if (e.button !== 0 || (target && target.page !== page)) return;
      pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, placing: !!target };
      try { wrapper.setPointerCapture(e.pointerId); } catch { /* simulated pointer */ }
      if (!target) {
        const line = pickLine(page, point);
        if (line) select(page, line);
        else status.textContent = 'Nessun segmento qui. Tocca una linea.';
      } else position(point);
      return;
    }
    if (!target || target.page !== page) {
      if (e.type === 'pointerup') pointer = null;
      return;
    }
    if (e.type === 'pointermove') {
      if (!pointer || pointer.placing || Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y) >= 6) {
        position(point);
      }
    } else if (e.type === 'pointerup' && pointer) {
      if (pointer.placing || Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y) >= 6) {
        position(point);
        save(page, target.line, target.offset);
      }
      pointer = null;
    }
  }
  for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
    window.addEventListener(type, handle, { capture: true, signal });
  }
  window.addEventListener('pointercancel', e => {
    if (pointer?.id === e.pointerId) cancel();
  }, { capture: true, signal });
  return ui;
}

export function previewCadScale(plan, from, target, confirm, cancel) {
  const dialog = document.createElement('dialog');
  dialog.className = 'cad-scale-dialog';
  dialog.innerHTML = `<h3></h3><p></p><canvas></canvas><form method="dialog">
    <button value="cancel">Annulla</button>
    <button value="edit">Modifica misura</button>
    <button value="apply" autofocus>Adatta scala</button></form>`;
  dialog.querySelector('h3').textContent = 'Scala pagina · 1:' + String(from).replace('.', ',') +
    ' → 1:' + String(plan.to).replace('.', ',');
  dialog.querySelector('p').textContent = (target ? 'La linea supera il foglio. ' : '') +
    'Tutto il disegno CAD cambia scala. Le altre misure restano invariate. Appunti e PDF restano fermi.';
  dialog.querySelector('[value=edit]').hidden = !target;
  const canvas = dialog.querySelector('canvas');
  canvas.width = plan.width;
  canvas.height = plan.height;
  const ctx = canvas.getContext('2d');
  for (const { stroke, points } of plan.items) {
    ctx.strokeStyle = stroke === target ? '#2563eb' : '#334155';
    ctx.lineWidth = Math.max(stroke === target ? 7 : 3, stroke.size || 1);
    ctx.beginPath();
    for (const p of points) ctx.lineTo(p.x, p.y);
    ctx.stroke();
  }
  document.body.appendChild(dialog);
  dialog.onclose = () => {
    dialog.remove();
    if (dialog.returnValue === 'apply') confirm();
    else if (dialog.returnValue !== 'edit') cancel();
  };
  dialog.showModal();
  return () => { dialog.onclose = null; dialog.remove(); };
}
